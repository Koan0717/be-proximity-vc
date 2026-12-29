import {
  ChannelType,
  Client,
  GatewayIntentBits,
  type Guild,
  type Interaction,
  MessageFlags,
  OverwriteType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type VoiceBasedChannel,
  type VoiceState,
} from "discord.js";
import type { BedrockWsBridge } from "../bedrock/ws-server.js";
import type { MuteSyncManager } from "../bedrock/mute-sync.js";
import type { ServerConfig } from "../config.js";
import type { ProximityMixer } from "../mixer/proximity-mixer.js";
import type { LinkStore } from "../store/link-store.js";
import type { RelaySlotStatus, VoiceMuteState } from "../types.js";
import {
  PANEL_BTN_PROXY_LINK,
  PANEL_BTN_SELF_LINK,
  PANEL_EMBED_TITLE,
  PANEL_INPUT_MC_NAME,
  PANEL_INPUT_TARGET_DISCORD_ID,
  PANEL_MODAL_PROXY_LINK,
  PANEL_MODAL_SELF_LINK,
  buildLinkPanelPayload,
  buildProxyLinkModal,
  buildSelfLinkModal,
  canUseProxyLink,
  extractDiscordUserId,
  sanitizeVoiceChannelName,
} from "./link-panel.js";
import { RelayBot } from "./relay-bot.js";

const ABSENT_DELETE_GRACE_MS = 10_000;
const MAX_RENAME_COUNT = 2;

export interface LobbyVoiceStateLike {
  id: string;
  channelId: string | null;
}

/**
 * GuildMembers Intent が無くても voiceStates.cache から振り分け VC 在室者を漏れなく抽出する。
 */
export function collectLobbyVoiceStates<T extends LobbyVoiceStateLike>(
  voiceStates: Iterable<T>,
  lobbyVcId: string,
): T[] {
  const result: T[] = [];
  for (const vs of voiceStates) {
    if (vs.channelId === lobbyVcId) {
      result.push(vs);
    }
  }
  return result;
}

export function buildPrivateVcOverwrites(
  everyoneRoleId: string,
  userId: string,
  botIds: string[],
) {
  return [
    {
      id: everyoneRoleId,
      type: OverwriteType.Role,
      deny: [PermissionFlagsBits.Connect],
    },
    {
      id: userId,
      type: OverwriteType.Member,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.Connect,
        PermissionFlagsBits.Speak,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
      ],
    },
    ...botIds.map((botId) => ({
      id: botId,
      type: OverwriteType.Member,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.Connect,
        PermissionFlagsBits.Speak,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageChannels,
      ],
    })),
  ];
}

interface PoolSlot {
  index: number;
  bot: RelayBot;
  channelId: string;
  channelName: string;
  isDynamic: boolean;
  assignedUserId: string | null;
  userInVc: boolean;
  bothAbsentSince: number | null;
  renameCount: number;
}

export class CoordinatorBot {
  private readonly config: ServerConfig;
  private readonly linkStore: LinkStore;
  private readonly mixer: ProximityMixer;
  private readonly muteSync: MuteSyncManager;
  private readonly bedrock: BedrockWsBridge;

  private readonly client: Client;
  private readonly relayBots: RelayBot[] = [];
  private readonly slots: PoolSlot[] = [];
  private readonly userToSlot = new Map<string, PoolSlot>();
  private readonly lobbyRetryBlockedUntil = new Map<string, number>();
  private readonly admittingUsers = new Set<string>();

  private restChain: Promise<void> = Promise.resolve();
  private cleanupTimer: NodeJS.Timeout | null = null;
  private guild: Guild | null = null;
  private lobbyChannelName = "";
  private privateParentId: string | null = null;
  private stopped = false;

  constructor(deps: {
    config: ServerConfig;
    linkStore: LinkStore;
    mixer: ProximityMixer;
    muteSync: MuteSyncManager;
    bedrock: BedrockWsBridge;
  }) {
    this.config = deps.config;
    this.linkStore = deps.linkStore;
    this.mixer = deps.mixer;
    this.muteSync = deps.muteSync;
    this.bedrock = deps.bedrock;

    this.client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
    });
  }

  /**
   * 規約対策としてすべての Discord REST 操作を司令Bot 1体の FIFO キューに集約する。
   */
  private enqueueRest<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.restChain.then(fn, fn);
    this.restChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  getLobbyInfo(): { guildId: string; lobbyVcId: string; lobbyVcName: string } {
    return {
      guildId: this.config.guildId,
      lobbyVcId: this.config.lobbyVcId,
      lobbyVcName: this.lobbyChannelName,
    };
  }

  getSlots(): RelaySlotStatus[] {
    return this.slots.map((slot) => ({
      index: slot.index,
      botId: slot.bot.botId,
      botTag: slot.bot.botTag,
      channelId: slot.channelId,
      channelName: slot.channelName,
      assignedUserId: slot.assignedUserId,
      connected: slot.bot.isConnected,
    }));
  }

  async start(): Promise<void> {
    this.client.on("error", (err) => {
      console.error("[Coordinator] Discord Client エラー:", err.message);
    });
    this.client.on("interactionCreate", (interaction) => {
      void this.handleInteraction(interaction).catch((err) => {
        console.error(
          "[Coordinator] interaction 処理エラー:",
          err instanceof Error ? err.message : err,
        );
      });
    });
    this.client.on("voiceStateUpdate", (oldState, newState) => {
      void this.handleVoiceStateUpdate(oldState, newState).catch((err) => {
        console.error(
          "[Coordinator] voiceStateUpdate 処理エラー:",
          err instanceof Error ? err.message : err,
        );
      });
    });

    await this.client.login(this.config.coordinatorToken);
    await new Promise<void>((resolve) => {
      if (this.client.isReady()) return resolve();
      this.client.once("clientReady", () => resolve());
    });

    this.guild = await this.client.guilds.fetch(this.config.guildId);
    console.log(`[Coordinator] ログイン成功: ${this.client.user?.tag}`);

    for (const token of this.config.relayTokens) {
      const reuseCoordinator =
        this.config.coordinatorAsRelay && token === this.config.coordinatorToken;
      const relay = reuseCoordinator
        ? new RelayBot({ existingClient: this.client })
        : new RelayBot({ token });
      await relay.login();
      this.relayBots.push(relay);
      const idx = this.relayBots.length;
      console.log(
        `[Relay] Bot #${idx} オンライン: ${relay.botTag || relay.botId} (id=${relay.botId}${reuseCoordinator ? ", 司令兼用" : ""})`,
      );
      const joined = await relay.isInGuild(this.config.guildId);
      if (!joined) {
        console.warn(
          `[Relay 警告] Bot #${idx} (${relay.botTag || relay.botId}) はまだこのサーバーに未参加です。アプリの「招待」ボタンから参加させてください。`,
        );
      }
    }

    await this.enqueueRest(() => this.setupVcPoolAndLobby());
    await this.enqueueRest(() => this.registerSlashCommands());
    await this.enqueueRest(() => this.ensureLobbyPanel());

    this.cleanupTimer = setInterval(() => {
      void this.sweepAbsentSlots().catch((err) => {
        console.error(
          "[Coordinator] sweep 処理エラー:",
          err instanceof Error ? err.message : err,
        );
      });
    }, 1000);

    // 起動時点で振り分け VC にすでにいるユーザーを voiceStates.cache から取り込む
    await this.admitLobbyMembers("startup");
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }

    const activeSlots = [...this.slots];
    this.slots.length = 0;
    this.userToSlot.clear();

    for (const slot of activeSlots) {
      if (slot.assignedUserId) {
        this.mixer.unregisterListener(slot.assignedUserId);
      }
      slot.bot.detach();
      if (slot.isDynamic && slot.channelId && this.guild) {
        try {
          const ch = this.guild.channels.cache.get(slot.channelId);
          if (ch) {
            await ch.delete("be-proximity-vc 停止による個別VC削除");
          }
        } catch {
          // 既に削除済みなら無視
        }
      }
    }

    for (const relay of this.relayBots) {
      await relay.destroy();
    }
    this.relayBots.length = 0;
    await this.client.destroy();
  }

  /**
   * 紐付け完了・更新時に、現在開いている個別 VC があればマイクラ ID へリネームする。
   */
  async onUserLinked(discordUserId: string, mcName: string): Promise<void> {
    const slot = this.userToSlot.get(discordUserId);
    if (!slot || !slot.isDynamic || !slot.channelId || !this.guild) return;

    const desiredName = sanitizeVoiceChannelName(mcName);
    if (slot.channelName === desiredName) return;
    if (slot.renameCount >= MAX_RENAME_COUNT) {
      console.warn(
        `[Coordinator] リネーム上限に達したためスキップしました (${slot.channelName} -> ${desiredName})`,
      );
      return;
    }

    slot.bothAbsentSince = null;
    await this.enqueueRest(async () => {
      if (!this.guild || !slot.channelId) return;
      const ch = this.guild.channels.cache.get(slot.channelId);
      if (!ch || !ch.isVoiceBased()) return;
      try {
        await ch.setName(desiredName, "be-proximity-vc マイクラID紐付け反映");
        slot.channelName = desiredName;
        slot.renameCount++;
        console.log(`[Coordinator] 個別VC名を更新: -> ${desiredName}`);
      } catch (err) {
        console.warn(
          "[Coordinator] 個別VC名変更失敗:",
          err instanceof Error ? err.message : err,
        );
      }
    });
  }

  private async setupVcPoolAndLobby(): Promise<void> {
    if (!this.guild) return;
    await this.guild.channels.fetch();

    const lobbyChannel = this.guild.channels.cache.get(this.config.lobbyVcId);
    if (!lobbyChannel || lobbyChannel.type !== ChannelType.GuildVoice) {
      throw new Error(
        `DISCORD_LOBBY_VC_ID (${this.config.lobbyVcId}) のボイスチャンネルが見つかりません。`,
      );
    }

    this.lobbyChannelName = lobbyChannel.name;
    this.privateParentId =
      this.config.privateCategoryId ?? lobbyChannel.parentId ?? null;

    if (this.config.privateVcIds.length > 0) {
      // 明示的に既存 VC が指定されている場合は固定プールとして使う
      for (
        let i = 0;
        i < Math.min(this.relayBots.length, this.config.privateVcIds.length);
        i++
      ) {
        const ch = this.guild.channels.cache.get(this.config.privateVcIds[i]);
        if (!ch || !ch.isVoiceBased()) {
          throw new Error(
            `個別VC (${this.config.privateVcIds[i]}) が見つかりません。`,
          );
        }
        const bot = this.relayBots[i];
        await ch.permissionOverwrites.edit(
          this.guild.roles.everyone.id,
          { Connect: false },
          { type: OverwriteType.Role },
        );
        await ch.permissionOverwrites.edit(
          bot.botId,
          {
            ViewChannel: true,
            Connect: true,
            Speak: true,
            SendMessages: true,
            EmbedLinks: true,
            ReadMessageHistory: true,
          },
          { type: OverwriteType.Member },
        );
        this.slots.push({
          index: i,
          bot,
          channelId: ch.id,
          channelName: ch.name,
          isDynamic: false,
          assignedUserId: null,
          userInVc: false,
          bothAbsentSince: null,
          renameCount: 0,
        });
      }
      console.log(
        `[Coordinator] 固定個別VCプール準備完了: ${this.slots.length}枠`,
      );
      return;
    }

    // デフォルト: 起動時は空の VC を作らず、振り分け VC に入ったらマイクラ名で 1 つずつ作成
    for (let i = 0; i < this.relayBots.length; i++) {
      this.slots.push({
        index: i,
        bot: this.relayBots[i],
        channelId: "",
        channelName: "",
        isDynamic: true,
        assignedUserId: null,
        userInVc: false,
        bothAbsentSince: null,
        renameCount: 0,
      });
    }
    console.log(
      `[Coordinator] 動的個別VCモード準備完了: 最大 ${this.slots.length}人同時通話（入室時にマイクラID名で自動作成）`,
    );
  }

  private async ensureLobbyPanel(): Promise<void> {
    if (!this.guild) return;
    const lobby = this.guild.channels.cache.get(this.config.lobbyVcId);
    if (!lobby || lobby.type !== ChannelType.GuildVoice) return;

    const payload = buildLinkPanelPayload({
      mcConnected: this.bedrock.isConnected,
      mcWsPort: this.config.mcWsPort,
      isPrivateVc: false,
    });

    try {
      const recent = await lobby.messages.fetch({ limit: 15 });
      const existing = recent.find(
        (m) =>
          m.author.id === this.client.user?.id &&
          m.embeds.some((e) => e.title === PANEL_EMBED_TITLE),
      );
      if (existing) {
        await existing.edit(payload);
        console.log("[Coordinator] 振り分けVCの接続・紐づけパネルを更新しました");
      } else {
        await lobby.send(payload);
        console.log("[Coordinator] 振り分けVCのテキストチャットにパネルを投稿しました");
      }
    } catch (err) {
      console.warn(
        "[Coordinator] 振り分けVCにパネルを投稿できませんでした（Botに「メッセージを送信」「埋め込みリンク」「メッセージ履歴を読む」権限があるか確認してください）:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  private async postPrivateVcPanel(
    channel: VoiceBasedChannel,
    mcName: string | null,
  ): Promise<void> {
    const payload = buildLinkPanelPayload({
      mcConnected: this.bedrock.isConnected,
      mcWsPort: this.config.mcWsPort,
      isPrivateVc: true,
      mcName,
    });
    try {
      await channel.send(payload);
    } catch (err) {
      console.warn(
        "[Coordinator] 個別VCに案内パネルを投稿できませんでした:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  private async registerSlashCommands(): Promise<void> {
    if (!this.guild) return;
    const commands = [
      new SlashCommandBuilder()
        .setName("link")
        .setDescription("自分の Discord アカウントとマイクラのプレイヤー名を紐付けます")
        .addStringOption((opt) =>
          opt
            .setName("name")
            .setDescription("マイクラ統合版のプレイヤー名（ゲーマータグ）")
            .setRequired(true),
        ),
      new SlashCommandBuilder()
        .setName("unlink")
        .setDescription("マイクラのプレイヤー名との紐付けを解除します"),
      new SlashCommandBuilder()
        .setName("vc-status")
        .setDescription("近接VCの接続・紐付け状況を確認します"),
      new SlashCommandBuilder()
        .setName("vc-panel")
        .setDescription("このチャンネルに接続・紐づけパネルを設置します（管理者用）"),
    ].map((c) => c.toJSON());

    await this.guild.commands.set(commands);
    console.log(
      "[Coordinator] スラッシュコマンド登録完了 (/link, /unlink, /vc-status, /vc-panel)",
    );
  }

  private async handleInteraction(interaction: Interaction): Promise<void> {
    if (interaction.guildId !== this.config.guildId) return;

    // 1. パネルのボタン押下
    if (interaction.isButton()) {
      if (interaction.customId === PANEL_BTN_SELF_LINK) {
        await interaction.showModal(buildSelfLinkModal());
        return;
      }
      if (interaction.customId === PANEL_BTN_PROXY_LINK) {
        if (!canUseProxyLink(interaction.memberPermissions)) {
          await interaction.reply({
            content:
              "「代理紐づけ」はサーバー管理者、または「メンバーを移動」権限を持つ人だけ使えます。",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        await interaction.showModal(buildProxyLinkModal());
        return;
      }
      return;
    }

    // 2. 紐づけモーダル送信
    if (interaction.isModalSubmit()) {
      if (interaction.customId === PANEL_MODAL_SELF_LINK) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const mcName = interaction.fields.getTextInputValue(PANEL_INPUT_MC_NAME).trim();
        if (!mcName) {
          await interaction.editReply("マイクラのIDを入力してください。");
          return;
        }
        await this.linkStore.setLink(interaction.user.id, mcName);
        await this.onUserLinked(interaction.user.id, mcName);
        await interaction.editReply(
          `本人紐づけ完了: **${mcName}**\n${this.bedrock.isConnected ? "そのまま近接VCで通話できます！" : "ホストが `/wsserver` で接続すると通話が連動します。"}`,
        );
        return;
      }

      if (interaction.customId === PANEL_MODAL_PROXY_LINK) {
        if (!canUseProxyLink(interaction.memberPermissions)) {
          await interaction.reply({
            content: "権限がありません。",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const rawTarget = interaction.fields
          .getTextInputValue(PANEL_INPUT_TARGET_DISCORD_ID)
          .trim();
        const targetId = extractDiscordUserId(rawTarget);
        const mcName = interaction.fields.getTextInputValue(PANEL_INPUT_MC_NAME).trim();
        if (!targetId) {
          await interaction.editReply(
            "相手の Discord ID が正しくありません（数字のID、または `<@ID>` 形式で入力してください）。",
          );
          return;
        }
        if (!mcName) {
          await interaction.editReply("マイクラのIDを入力してください。");
          return;
        }
        await this.linkStore.setLink(targetId, mcName);
        await this.onUserLinked(targetId, mcName);
        await interaction.editReply(
          `代理紐づけ完了: <@${targetId}> (\`${targetId}\`) ↔ **${mcName}**`,
        );
        return;
      }
      return;
    }

    // 3. スラッシュコマンド
    if (!interaction.isChatInputCommand()) return;

    if (interaction.commandName === "link") {
      const mcName = interaction.options.getString("name", true).trim();
      if (!mcName) {
        await interaction.reply({
          content: "プレイヤー名を入力してください。",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await this.linkStore.setLink(interaction.user.id, mcName);
      await this.onUserLinked(interaction.user.id, mcName);
      await interaction.reply({
        content: `紐付け完了: **${mcName}**\n振り分け VC に入ると自動でマイクラID名の個別 VC を作って移動します。`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (interaction.commandName === "unlink") {
      const removed = await this.linkStore.unlink(interaction.user.id);
      await interaction.reply({
        content: removed
          ? "マイクラの紐付けを解除しました。"
          : "まだ紐付けされていません。",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (interaction.commandName === "vc-status") {
      const mcName = this.linkStore.getMcName(interaction.user.id) ?? "未紐付け";
      const used = this.slots.filter((s) => s.assignedUserId !== null).length;
      const mcStatus = this.bedrock.isConnected ? "接続中" : "未接続";
      await interaction.reply({
        content: [
          `マイクラ連携名: **${mcName}**`,
          `個別VC枠: **${used} / ${this.slots.length}** 使用中`,
          `マイクラワールド: **${mcStatus}** (${this.bedrock.latestPlayers.length}人検出)`,
        ].join("\n"),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (interaction.commandName === "vc-panel") {
      if (!canUseProxyLink(interaction.memberPermissions)) {
        await interaction.reply({
          content: "このコマンドは管理者またはメンバー移動権限を持つ人だけ使えます。",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const payload = buildLinkPanelPayload({
        mcConnected: this.bedrock.isConnected,
        mcWsPort: this.config.mcWsPort,
        isPrivateVc: false,
      });
      const ch = interaction.channel;
      if (ch && ch.isSendable()) {
        await ch.send(payload);
        await interaction.reply({
          content: "接続・紐づけパネルを設置しました。",
          flags: MessageFlags.Ephemeral,
        });
      } else {
        await interaction.reply({
          content: "このチャンネルには送信できません。",
          flags: MessageFlags.Ephemeral,
        });
      }
    }
  }

  private async handleVoiceStateUpdate(
    oldState: VoiceState,
    newState: VoiceState,
  ): Promise<void> {
    if (this.stopped) return;
    if (newState.guild.id !== this.config.guildId) return;
    const member = newState.member ?? oldState.member;
    if (member?.user.bot) return;

    const userId = newState.id;
    const muteState: VoiceMuteState = {
      selfMute: Boolean(newState.selfMute),
      selfDeaf: Boolean(newState.selfDeaf),
      serverMute: Boolean(newState.serverMute),
      serverDeaf: Boolean(newState.serverDeaf),
    };
    await this.muteSync.updateMuteState(userId, muteState);

    const newChannelId = newState.channelId;
    const oldChannelId = oldState.channelId;
    if (newChannelId === oldChannelId) return;

    console.log(
      `[Coordinator] VC移動検出: ${oldChannelId ?? "なし"} -> ${newChannelId ?? "退出"} (振り分けVC=${this.config.lobbyVcId})`,
    );

    // 1. 振り分け VC に入ったら個別 VC を作成（または既存を再利用）して自動移動
    if (newChannelId === this.config.lobbyVcId) {
      if (this.admittingUsers.has(userId)) return;
      this.lobbyRetryBlockedUntil.delete(userId);
      this.admittingUsers.add(userId);
      try {
        await this.assignUserToSlot(userId, newState);
      } finally {
        this.admittingUsers.delete(userId);
      }
      return;
    }

    const slot = this.userToSlot.get(userId);
    if (!slot) return;

    // 2. 自分の既存個別 VC に戻ってきた場合（削除猶予中）
    if (newChannelId === slot.channelId && slot.channelId) {
      slot.userInVc = true;
      slot.bothAbsentSince = null;
      this.mixer.registerListener(userId, slot.bot);
      try {
        await slot.bot.attachToChannel(
          this.config.guildId,
          slot.channelId,
          userId,
          (speakerId, monoFrame) => {
            this.mixer.pushSpeakerFrame(speakerId, monoFrame);
          },
        );
      } catch (err) {
        console.warn(
          `[Coordinator] 個別VC再接続失敗 (user=${userId}):`,
          err instanceof Error ? err.message : err,
        );
      }
      return;
    }

    // 3. 個別 VC から抜けた → 音声中継だけ即時停止。VC削除は「マイクラにも10秒不在」で sweep が行う
    if (oldChannelId === slot.channelId && newChannelId !== slot.channelId) {
      slot.userInVc = false;
      this.mixer.unregisterListener(userId);
      slot.bot.detach();
    }
  }

  private async assignUserToSlot(
    userId: string,
    voiceState: VoiceState,
  ): Promise<void> {
    if (!this.guild || this.stopped) return;

    const existing = this.userToSlot.get(userId);
    const slot =
      existing ?? this.slots.find((s) => s.assignedUserId === null) ?? null;

    if (!slot) {
      console.warn(
        `[Coordinator] 空きBot枠がありません (上限 ${this.slots.length}人): user=${userId}`,
      );
      return;
    }

    slot.assignedUserId = userId;
    slot.userInVc = true;
    slot.bothAbsentSince = null;
    this.userToSlot.set(userId, slot);

    const linkedMcName = this.linkStore.getMcName(userId) ?? null;

    try {
      await this.enqueueRest(async () => {
        if (!this.guild) return;
        const member =
          voiceState.member ?? (await this.guild.members.fetch(userId));

        if (slot.isDynamic && !slot.channelId) {
          const desiredName = linkedMcName
            ? sanitizeVoiceChannelName(linkedMcName)
            : sanitizeVoiceChannelName(`未連携-${member.displayName}`, "未連携-vc");

          const botIds = Array.from(
            new Set([
              ...(this.client.user?.id ? [this.client.user.id] : []),
              ...this.relayBots.map((b) => b.botId),
            ]),
          );

          const created = await this.guild.channels.create({
            name: desiredName,
            type: ChannelType.GuildVoice,
            parent: this.privateParentId ?? undefined,
            permissionOverwrites: buildPrivateVcOverwrites(
              this.guild.roles.everyone.id,
              userId,
              botIds,
            ),
            reason: "be-proximity-vc 個別VC作成",
          });
          slot.channelId = created.id;
          slot.channelName = created.name;
          slot.renameCount = 0;
          console.log(
            `[Coordinator] 個別VCを作成: ${created.name} (${created.id})`,
          );

          if (!linkedMcName || !this.bedrock.isConnected) {
            await this.postPrivateVcPanel(created, linkedMcName);
          }
        } else {
          const ch = this.guild.channels.cache.get(slot.channelId);
          if (ch && ch.isVoiceBased()) {
            await ch.permissionOverwrites.edit(
              userId,
              {
                ViewChannel: true,
                Connect: true,
                Speak: true,
                SendMessages: true,
                ReadMessageHistory: true,
              },
              { type: OverwriteType.Member },
            );
            if (!linkedMcName || !this.bedrock.isConnected) {
              await this.postPrivateVcPanel(ch, linkedMcName);
            }
          }
        }

        if (member.voice.channelId !== slot.channelId) {
          await member.voice.setChannel(
            slot.channelId,
            "be-proximity-vc 自動移動",
          );
        }
      });

      this.mixer.registerListener(userId, slot.bot);
      await slot.bot.attachToChannel(
        this.config.guildId,
        slot.channelId,
        userId,
        (speakerId, monoFrame) => {
          this.mixer.pushSpeakerFrame(speakerId, monoFrame);
        },
      );

      this.lobbyRetryBlockedUntil.delete(userId);
      console.log(
        `[Coordinator] 割当完了: user=${userId} -> ${slot.channelName} (bot=${slot.bot.botId})`,
      );
    } catch (err) {
      this.lobbyRetryBlockedUntil.set(userId, Date.now() + 15_000);
      console.error(
        `[Coordinator] 個別VC割当エラー (user=${userId}):`,
        err instanceof Error ? err.message : err,
      );
      await this.releaseAndCleanupSlot(userId);
    }
  }

  private async admitLobbyMembers(source: "startup" | "sweep"): Promise<void> {
    if (!this.guild || this.stopped) return;

    if (source === "startup") {
      const cacheCount = this.guild.voiceStates.cache.size;
      console.log(
        `[Coordinator] 振り分けVC監視開始: 「${this.lobbyChannelName}」 (id=${this.config.lobbyVcId}, voiceStates=${cacheCount})`,
      );
      if (cacheCount > 0) {
        const otherChannels = new Set<string>();
        for (const vs of this.guild.voiceStates.cache.values()) {
          if (vs.channelId && vs.channelId !== this.config.lobbyVcId) {
            const ch = this.guild.channels.cache.get(vs.channelId);
            otherChannels.add(`${ch?.name ?? "不明"}(${vs.channelId})`);
          }
        }
        if (otherChannels.size > 0) {
          console.log(
            `[Coordinator] 他のVCに在室中のユーザーあり: ${Array.from(otherChannels).join(", ")}`,
          );
        }
      }
    }

    const hasFreeSlot = this.slots.some((s) => s.assignedUserId === null);
    if (!hasFreeSlot) return;

    const lobbyStates = collectLobbyVoiceStates(
      this.guild.voiceStates.cache.values(),
      this.config.lobbyVcId,
    );
    const now = Date.now();
    const candidates = lobbyStates.filter((vs) => {
      if (this.userToSlot.has(vs.id)) return false;
      if (this.admittingUsers.has(vs.id)) return false;
      const blockedUntil = this.lobbyRetryBlockedUntil.get(vs.id) ?? 0;
      return now >= blockedUntil;
    });
    if (candidates.length === 0) return;

    console.log(
      `[Coordinator] 振り分けVC「${this.lobbyChannelName}」の入室者を取り込みます (${source}, ${candidates.length}件)`,
    );

    for (const vs of candidates) {
      if (this.stopped) return;
      if (!this.slots.some((s) => s.assignedUserId === null)) return;
      this.admittingUsers.add(vs.id);
      try {
        const member = vs.member ?? (await this.guild.members.fetch(vs.id));
        if (member.user.bot) continue;
        await this.muteSync.updateMuteState(member.id, {
          selfMute: Boolean(vs.selfMute),
          selfDeaf: Boolean(vs.selfDeaf),
          serverMute: Boolean(vs.serverMute),
          serverDeaf: Boolean(vs.serverDeaf),
        });
        await this.assignUserToSlot(member.id, vs);
      } catch (err) {
        this.lobbyRetryBlockedUntil.set(vs.id, Date.now() + 15_000);
        console.warn(
          `[Coordinator] 入室者取り込み失敗 (user=${vs.id}):`,
          err instanceof Error ? err.message : err,
        );
      } finally {
        this.admittingUsers.delete(vs.id);
      }
    }
  }

  private async sweepAbsentSlots(): Promise<void> {
    if (this.stopped) return;
    const now = Date.now();
    const toDelete: string[] = [];

    for (const slot of this.slots) {
      const userId = slot.assignedUserId;
      if (!userId) continue;

      const mcName = this.linkStore.getMcName(userId);
      const inMc =
        this.bedrock.isConnected &&
        mcName !== undefined &&
        this.bedrock.latestPlayers.some(
          (p) => p.name.toLowerCase() === mcName.toLowerCase(),
        );

      if (slot.userInVc || inMc) {
        slot.bothAbsentSince = null;
        continue;
      }

      slot.bothAbsentSince ??= now;
      if (now - slot.bothAbsentSince >= ABSENT_DELETE_GRACE_MS) {
        toDelete.push(userId);
      }
    }

    for (const userId of toDelete) {
      await this.releaseAndCleanupSlot(userId);
    }

    if (this.slots.some((s) => s.assignedUserId === null)) {
      await this.admitLobbyMembers("sweep");
    }
  }

  private async releaseAndCleanupSlot(userId: string): Promise<void> {
    const slot = this.userToSlot.get(userId);
    if (!slot) return;

    this.userToSlot.delete(userId);
    const channelId = slot.channelId;
    const oldName = slot.channelName;

    slot.assignedUserId = null;
    slot.userInVc = false;
    slot.bothAbsentSince = null;
    slot.renameCount = 0;

    this.mixer.unregisterListener(userId);
    slot.bot.detach();

    if (slot.isDynamic) {
      slot.channelId = "";
      slot.channelName = "";
      if (channelId) {
        await this.enqueueRest(async () => {
          if (!this.guild) return;
          const ch = this.guild.channels.cache.get(channelId);
          if (!ch) return;
          try {
            await ch.delete("be-proximity-vc VC・マイクラ両方不在のため自動削除");
            console.log(`[Coordinator] 個別VCを自動削除: ${oldName}`);
          } catch {
            // 既に削除済みなら無視
          }
        });
      }
      return;
    }

    await this.enqueueRest(async () => {
      if (!this.guild || !channelId) return;
      const ch = this.guild.channels.cache.get(channelId);
      if (ch && ch.isVoiceBased()) {
        try {
          await ch.permissionOverwrites.delete(userId);
        } catch {
          // 既に削除済みなら無視
        }
      }
    });
    console.log(`[Coordinator] 枠解放: user=${userId} <- ${oldName}`);
  }

  /**
   * マイクラ内の近接テキストが届いた相手の個別 VC テキストチャットへ転送する。
   */
  async forwardProximityTextToDiscord(
    senderName: string,
    recipientNames: string[],
    message: string,
  ): Promise<void> {
    if (!this.guild || this.stopped || recipientNames.length === 0) return;

    const targetLower = new Set(recipientNames.map((n) => n.toLowerCase()));
    const linkMap = this.linkStore.getLinkMap();
    const channelIds = new Set<string>();
    for (const [discordId, mcName] of linkMap.entries()) {
      if (!targetLower.has(mcName.toLowerCase())) continue;
      const slot = this.userToSlot.get(discordId);
      if (slot && slot.channelId) {
        channelIds.add(slot.channelId);
      }
    }
    if (channelIds.size === 0) return;

    const safeMessage = message.replace(/[\r\n]+/g, " ").trim().slice(0, 200);
    if (!safeMessage) return;

    const content = `💬 **[近接テキスト]** **${senderName}**: ${safeMessage}`;
    for (const channelId of channelIds) {
      await this.enqueueRest(async () => {
        if (!this.guild) return;
        const ch = this.guild.channels.cache.get(channelId);
        if (!ch || !ch.isVoiceBased()) return;
        try {
          await ch.send({ content, allowedMentions: { parse: [] } });
        } catch (err) {
          console.warn(
            "[Coordinator] 近接テキストの Discord 転送失敗:",
            err instanceof Error ? err.message : err,
          );
        }
      });
    }
  }
}
