import {
  ChannelType,
  Client,
  GatewayIntentBits,
  type Guild,
  type Interaction,
  MessageFlags,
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
import { RelayBot } from "./relay-bot.js";

interface PoolSlot {
  index: number;
  bot: RelayBot;
  channelId: string;
  channelName: string;
  assignedUserId: string | null;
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

  private restChain: Promise<void> = Promise.resolve();
  private guild: Guild | null = null;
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

  getSlots(): RelaySlotStatus[] {
    return this.slots.map((slot) => ({
      index: slot.index,
      botId: slot.bot.botId,
      channelId: slot.channelId,
      channelName: slot.channelName,
      assignedUserId: slot.assignedUserId,
      connected: slot.bot.isConnected,
    }));
  }

  async start(): Promise<void> {
    this.client.on("interactionCreate", (interaction) => {
      void this.handleInteraction(interaction);
    });
    this.client.on("voiceStateUpdate", (oldState, newState) => {
      void this.handleVoiceStateUpdate(oldState, newState);
    });

    await this.client.login(this.config.coordinatorToken);
    await new Promise<void>((resolve) => {
      if (this.client.isReady()) return resolve();
      this.client.once("clientReady", () => resolve());
    });

    this.guild = await this.client.guilds.fetch(this.config.guildId);
    console.log(`[Coordinator] ログイン成功: ${this.client.user?.tag}`);

    // 中継Botの起動（COORDINATOR_AS_RELAY=true なら Slot 0 は司令BotのClientを再利用）
    for (const token of this.config.relayTokens) {
      const reuseCoordinator =
        this.config.coordinatorAsRelay && token === this.config.coordinatorToken;
      const relay = reuseCoordinator
        ? new RelayBot({ existingClient: this.client })
        : new RelayBot({ token });
      await relay.login();
      this.relayBots.push(relay);
      console.log(
        `[Relay] Bot #${this.relayBots.length} 準備完了 (id=${relay.botId}${reuseCoordinator ? ", coordinator兼用" : ""})`,
      );
    }

    await this.enqueueRest(() => this.ensurePrivateVcPool());
    await this.enqueueRest(() => this.registerSlashCommands());

    // 起動時点でロビーにすでにいるユーザーを取り込む
    const lobby = this.guild.channels.cache.get(this.config.lobbyVcId);
    if (lobby && lobby.isVoiceBased()) {
      for (const member of lobby.members.values()) {
        if (member.user.bot) continue;
        await this.assignUserToSlot(member.id, member.voice);
      }
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const slot of this.slots) {
      if (slot.assignedUserId) {
        this.mixer.unregisterListener(slot.assignedUserId);
      }
      slot.bot.detach();
    }
    this.slots.length = 0;
    this.userToSlot.clear();

    for (const relay of this.relayBots) {
      await relay.destroy();
    }
    this.relayBots.length = 0;
    await this.client.destroy();
  }

  private async ensurePrivateVcPool(): Promise<void> {
    if (!this.guild) return;
    await this.guild.channels.fetch();

    const lobbyChannel = this.guild.channels.cache.get(this.config.lobbyVcId);
    if (!lobbyChannel || lobbyChannel.type !== ChannelType.GuildVoice) {
      throw new Error(
        `DISCORD_LOBBY_VC_ID (${this.config.lobbyVcId}) のボイスチャンネルが見つかりません。`,
      );
    }

    const parentId = this.config.privateCategoryId ?? lobbyChannel.parentId ?? null;
    const needed = this.relayBots.length;
    const allRelayBotIds = this.relayBots.map((b) => b.botId);

    const resolvedChannels: VoiceBasedChannel[] = [];
    if (this.config.privateVcIds.length > 0) {
      for (let i = 0; i < Math.min(needed, this.config.privateVcIds.length); i++) {
        const ch = this.guild.channels.cache.get(this.config.privateVcIds[i]);
        if (!ch || !ch.isVoiceBased()) {
          throw new Error(`個別VC (${this.config.privateVcIds[i]}) が見つかりません。`);
        }
        resolvedChannels.push(ch);
      }
    }

    // 足りない分は同じカテゴリ内の be-vc-1..N を探すか新規作成して使い回す
    for (let i = resolvedChannels.length; i < needed; i++) {
      const targetName = `be-vc-${i + 1}`;
      const existing = this.guild.channels.cache.find(
        (ch) =>
          ch.type === ChannelType.GuildVoice &&
          ch.name === targetName &&
          (parentId ? ch.parentId === parentId : true),
      );
      if (existing && existing.isVoiceBased()) {
        resolvedChannels.push(existing);
        continue;
      }

      const permissionOverwrites = [
        {
          id: this.guild.roles.everyone.id,
          deny: [PermissionFlagsBits.Connect],
        },
        ...allRelayBotIds.map((botId) => ({
          id: botId,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.Connect,
            PermissionFlagsBits.Speak,
          ],
        })),
      ];

      const created = await this.guild.channels.create({
        name: targetName,
        type: ChannelType.GuildVoice,
        parent: parentId ?? undefined,
        permissionOverwrites,
        reason: "be-proximity-vc 個別VCプール作成",
      });
      resolvedChannels.push(created);
      console.log(`[Coordinator] 個別VCを作成しました: ${created.name} (${created.id})`);
    }

    // 既存VCにもRelay Botの入室・発言権限を確実に付ける
    for (let i = 0; i < resolvedChannels.length; i++) {
      const ch = resolvedChannels[i];
      const bot = this.relayBots[i];
      if (!bot) break;

      await ch.permissionOverwrites.edit(this.guild.roles.everyone.id, {
        Connect: false,
      });
      await ch.permissionOverwrites.edit(bot.botId, {
        ViewChannel: true,
        Connect: true,
        Speak: true,
      });

      this.slots.push({
        index: i,
        bot,
        channelId: ch.id,
        channelName: ch.name,
        assignedUserId: null,
      });
    }

    console.log(
      `[Coordinator] 個別VCプール準備完了: ${this.slots.length}枠 (同時接続上限 ${this.slots.length}人)`,
    );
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
    ].map((c) => c.toJSON());

    await this.guild.commands.set(commands);
    console.log("[Coordinator] スラッシュコマンド登録完了 (/link, /unlink, /vc-status)");
  }

  private async handleInteraction(interaction: Interaction): Promise<void> {
    if (!interaction.isChatInputCommand()) return;
    if (interaction.guildId !== this.config.guildId) return;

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
      await interaction.reply({
        content: `紐付け完了: **${mcName}**\nロビー VC に入ると自動で個別 VC へ移動します。`,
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
          `個別VCプール: **${used} / ${this.slots.length}** 使用中`,
          `マイクラワールド: **${mcStatus}** (${this.bedrock.latestPlayers.length}人検出)`,
        ].join("\n"),
        flags: MessageFlags.Ephemeral,
      });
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

    // 1. ロビー VC に入ったら空き個別 VC へ自動移動
    if (newChannelId === this.config.lobbyVcId) {
      await this.assignUserToSlot(userId, newState);
      return;
    }

    // 2. 割り当て済みの個別 VC から抜けたら枠を解放
    const slot = this.userToSlot.get(userId);
    if (slot && newChannelId !== slot.channelId) {
      await this.releaseUserSlot(userId);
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
        `[Coordinator] 空き個別VCがありません (上限 ${this.slots.length}人): user=${userId}`,
      );
      return;
    }

    slot.assignedUserId = userId;
    this.userToSlot.set(userId, slot);

    try {
      await this.enqueueRest(async () => {
        if (!this.guild) return;
        const ch = this.guild.channels.cache.get(slot.channelId);
        if (ch && ch.isVoiceBased()) {
          await ch.permissionOverwrites.edit(userId, {
            ViewChannel: true,
            Connect: true,
            Speak: true,
          });
        }
        const member = voiceState.member ?? (await this.guild.members.fetch(userId));
        if (member.voice.channelId !== slot.channelId) {
          await member.voice.setChannel(slot.channelId, "be-proximity-vc 自動移動");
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

      console.log(
        `[Coordinator] 割当完了: user=${userId} -> ${slot.channelName} (bot=${slot.bot.botId})`,
      );
    } catch (err) {
      console.error(
        `[Coordinator] 個別VC割当エラー (user=${userId}):`,
        err instanceof Error ? err.message : err,
      );
      await this.releaseUserSlot(userId);
    }
  }

  private async releaseUserSlot(userId: string): Promise<void> {
    const slot = this.userToSlot.get(userId);
    if (!slot) return;

    this.userToSlot.delete(userId);
    slot.assignedUserId = null;
    this.mixer.unregisterListener(userId);
    slot.bot.detach();

    await this.enqueueRest(async () => {
      if (!this.guild) return;
      const ch = this.guild.channels.cache.get(slot.channelId);
      if (ch && ch.isVoiceBased()) {
        try {
          await ch.permissionOverwrites.delete(userId);
        } catch {
          // 既に削除済み・退出済みなら無視
        }
      }
    });

    console.log(`[Coordinator] 枠解放: user=${userId} <- ${slot.channelName}`);
  }
}
