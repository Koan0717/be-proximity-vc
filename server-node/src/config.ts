export interface ServerConfig {
  guildId: string;
  coordinatorToken: string;
  coordinatorAsRelay: boolean;
  relayTokens: string[];
  lobbyVcId: string;
  privateCategoryId: string | null;
  privateVcIds: string[];
  mcWsHost: string;
  mcWsPort: number;
  mcDebug: boolean;
  apiHost: string;
  apiPort: number;
  apiAuthToken: string;
  dataDir: string;
}

function splitCsv(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return (
    normalized === "127.0.0.1" ||
    normalized === "localhost" ||
    normalized === "::1"
  );
}

function parsePort(raw: string | undefined, fallback: number, name: string): number {
  const value = raw?.trim() ? Number(raw.trim()) : fallback;
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${name} は 1〜65535 の整数で指定してください。`);
  }
  return value;
}

export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const guildId = env.DISCORD_GUILD_ID?.trim() ?? "";
  if (!guildId) {
    throw new Error("DISCORD_GUILD_ID が未設定です。.env を確認してください。");
  }

  const coordinatorToken =
    env.DISCORD_COORDINATOR_TOKEN?.trim() || env.DISCORD_TOKEN?.trim() || "";
  if (!coordinatorToken) {
    throw new Error(
      "DISCORD_COORDINATOR_TOKEN（または DISCORD_TOKEN）が未設定です。.env を確認してください。",
    );
  }

  const lobbyVcId =
    env.DISCORD_LOBBY_VC_ID?.trim() || env.DISCORD_VOICE_CHANNEL_ID?.trim() || "";
  if (!lobbyVcId) {
    throw new Error(
      "DISCORD_LOBBY_VC_ID（または DISCORD_VOICE_CHANNEL_ID）が未設定です。.env を確認してください。",
    );
  }

  const coordinatorAsRelay =
    (env.COORDINATOR_AS_RELAY?.trim().toLowerCase() ?? "true") !== "false";

  const extraTokens = splitCsv(env.DISCORD_RELAY_TOKENS);
  const tokenSet = new Set<string>();
  const relayTokens: string[] = [];

  if (coordinatorAsRelay) {
    tokenSet.add(coordinatorToken);
    relayTokens.push(coordinatorToken);
  }
  for (const token of extraTokens) {
    if (tokenSet.has(token)) continue;
    tokenSet.add(token);
    relayTokens.push(token);
  }

  if (relayTokens.length === 0) {
    throw new Error(
      "中継用 Bot が 0 体です。COORDINATOR_AS_RELAY=true にするか、DISCORD_RELAY_TOKENS にトークンを設定してください。",
    );
  }

  const apiHost = env.API_HOST?.trim() || "127.0.0.1";
  const apiAuthToken = env.API_AUTH_TOKEN?.trim() || "";
  if (!isLoopbackHost(apiHost) && !apiAuthToken) {
    throw new Error(
      "API_HOST をローカル以外（リモート公開）にする場合は API_AUTH_TOKEN が必須です。",
    );
  }

  return {
    guildId,
    coordinatorToken,
    coordinatorAsRelay,
    relayTokens,
    lobbyVcId,
    privateCategoryId: env.DISCORD_PRIVATE_CATEGORY_ID?.trim() || null,
    privateVcIds: splitCsv(env.DISCORD_PRIVATE_VC_IDS),
    mcWsHost: env.MC_WS_HOST?.trim() || "0.0.0.0",
    mcWsPort: parsePort(env.MC_WS_PORT, 19131, "MC_WS_PORT"),
    mcDebug: env.DEBUG_WS?.trim() === "1",
    apiHost,
    apiPort: parsePort(env.API_PORT, 8787, "API_PORT"),
    apiAuthToken,
    dataDir: env.DATA_DIR?.trim() || "./data",
  };
}
