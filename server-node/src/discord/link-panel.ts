import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";

export const PANEL_BTN_SELF_LINK = "be_pvc:btn:self_link";
export const PANEL_BTN_PROXY_LINK = "be_pvc:btn:proxy_link";
export const PANEL_MODAL_SELF_LINK = "be_pvc:modal:self_link";
export const PANEL_MODAL_PROXY_LINK = "be_pvc:modal:proxy_link";
export const PANEL_INPUT_MC_NAME = "mc_name";
export const PANEL_INPUT_TARGET_DISCORD_ID = "target_discord_id";
export const PANEL_EMBED_TITLE = "🎮 マイクラ近接VC 接続・紐づけパネル";

export function sanitizeVoiceChannelName(
  raw: string,
  fallback = "player-vc",
): string {
  const cleaned = raw
    .replace(/\s+/g, " ")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > 100 ? cleaned.slice(0, 100) : cleaned;
}

export function extractDiscordUserId(input: string): string | null {
  const trimmed = input.trim();
  const mentionMatch = /^<@!?(\d{15,22})>$/.exec(trimmed);
  if (mentionMatch) return mentionMatch[1];
  if (/^\d{15,22}$/.test(trimmed)) return trimmed;
  return null;
}

export function canUseProxyLink(
  permissions: { has(bit: bigint): boolean } | null | undefined,
): boolean {
  if (!permissions) return false;
  return (
    permissions.has(PermissionFlagsBits.Administrator) ||
    permissions.has(PermissionFlagsBits.MoveMembers)
  );
}

export function buildLinkPanelPayload(options: {
  mcConnected: boolean;
  mcWsPort: number;
  isPrivateVc: boolean;
  mcName?: string | null;
}) {
  const statusLines: string[] = [];
  if (options.isPrivateVc) {
    statusLines.push(
      options.mcName
        ? `紐づけ済み: **${options.mcName}**`
        : "紐づけ状態: **未紐づけ**（下のボタンから登録すると、このVCの名前も自動でマイクラIDに変わります）",
    );
    statusLines.push(
      options.mcConnected
        ? "マイクラ接続: **接続中**"
        : "マイクラ接続: **未接続**（ホストが `/wsserver` で接続してください）",
    );
  } else {
    statusLines.push(
      "この **振り分けVC** に入ると、あなた専用の **マイクラID名の個別VC** が自動で作られて移動します。",
    );
    statusLines.push(
      "個別VCとマイクラの両方から 10 秒以上いなくなると、個別VCは自動で削除されます。",
    );
  }

  const embed = new EmbedBuilder()
    .setTitle(PANEL_EMBED_TITLE)
    .setColor(options.mcConnected ? 0x2ecc71 : 0x5865f2)
    .setDescription(
      [
        ...statusLines,
        "",
        "**接続手順**",
        "1. 下の **「本人紐づけ」** ボタンでマイクラ統合版の ID を登録する",
        `2. ホストがマイクラのチャットで \`/wsserver localhost:${options.mcWsPort}\` を実行する（別端末・Switch等はPC/VPSのIPまたは\`wss://\`）`,
        "3. 振り分けVCに入るだけで通話スタート！",
      ].join("\n"),
    )
    .setFooter({ text: "代理紐づけはサーバー管理者 / メンバー移動権限がある人のみ使えます" });

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(PANEL_BTN_SELF_LINK)
      .setLabel("本人紐づけ")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(PANEL_BTN_PROXY_LINK)
      .setLabel("代理紐づけ（管理者）")
      .setStyle(ButtonStyle.Secondary),
  );

  return { embeds: [embed], components: [row] };
}

export function buildSelfLinkModal(): ModalBuilder {
  const input = new TextInputBuilder()
    .setCustomId(PANEL_INPUT_MC_NAME)
    .setLabel("マイクラ統合版のID（ゲーマータグ）")
    .setPlaceholder("例: kakijun071792")
    .setStyle(TextInputStyle.Short)
    .setMinLength(1)
    .setMaxLength(32)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(PANEL_MODAL_SELF_LINK)
    .setTitle("本人紐づけ")
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
}

export function buildProxyLinkModal(): ModalBuilder {
  const discordIdInput = new TextInputBuilder()
    .setCustomId(PANEL_INPUT_TARGET_DISCORD_ID)
    .setLabel("相手の Discord ID（メンション形式でもOK）")
    .setPlaceholder("例: 1419282514610094110")
    .setStyle(TextInputStyle.Short)
    .setMinLength(15)
    .setMaxLength(30)
    .setRequired(true);

  const mcNameInput = new TextInputBuilder()
    .setCustomId(PANEL_INPUT_MC_NAME)
    .setLabel("相手のマイクラ統合版のID")
    .setPlaceholder("例: Steve")
    .setStyle(TextInputStyle.Short)
    .setMinLength(1)
    .setMaxLength(32)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(PANEL_MODAL_PROXY_LINK)
    .setTitle("代理紐づけ（管理者）")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(discordIdInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(mcNameInput),
    );
}
