import "dotenv/config";
import readline from "node:readline";
import { ManagementApiServer } from "./api/management-api.js";
import { MuteSyncManager } from "./bedrock/mute-sync.js";
import {
  BedrockWsBridge,
  type ConnectedInfo,
  type DisconnectedInfo,
} from "./bedrock/ws-server.js";
import { loadServerConfig } from "./config.js";
import { CoordinatorBot } from "./discord/coordinator-bot.js";
import { ProximityMixer } from "./mixer/proximity-mixer.js";
import { LinkStore } from "./store/link-store.js";
import type { BridgeSnapshot } from "./types.js";

async function main(): Promise<void> {
  const config = loadServerConfig();
  const linkStore = new LinkStore(config.dataDir);
  await linkStore.load();

  const bedrock = new BedrockWsBridge({
    host: config.mcWsHost,
    port: config.mcWsPort,
    debug: config.mcDebug,
  });
  const muteSync = new MuteSyncManager(bedrock, linkStore);
  const mixer = new ProximityMixer(() => ({
    players: bedrock.latestPlayers,
    links: linkStore.getLinkMap(),
    muteStates: muteSync.getMuteStates(),
  }));

  const coordinator = new CoordinatorBot({
    config,
    linkStore,
    mixer,
    muteSync,
    bedrock,
  });

  const getSnapshot = (): BridgeSnapshot => ({
    engine: "node",
    mcConnected: bedrock.isConnected,
    players: bedrock.latestPlayers,
    slots: coordinator.getSlots(),
    links: linkStore.getAllLinks(),
    muteStates: muteSync.getAllMuteStates(),
    config: mixer.getConfig(),
    stats: mixer.getStats(),
    updatedAt: Date.now(),
  });

  const api = new ManagementApiServer({
    host: config.apiHost,
    port: config.apiPort,
    authToken: config.apiAuthToken,
    getSnapshot,
    updateConfig: (patch) => mixer.updateConfig(patch),
    setLink: (discordId, mcName) => linkStore.setLink(discordId, mcName),
    deleteLink: (discordId) => linkStore.unlink(discordId),
  });

  bedrock.on("connected", (info: ConnectedInfo) => {
    console.log(
      `[MC] ワールド接続 (from=${info.remoteAddress}, subprotocol=${info.subprotocol || "none"})`,
    );
  });
  bedrock.on("warning", (msg: string) => console.warn(`[MC 警告] ${msg}`));
  bedrock.on("probe", (res: { ok: boolean; players?: string[]; error?: string }) => {
    if (res.ok) {
      console.log(
        `[MC] 疎通OK (${res.players?.join(", ") || "プレイヤーなし"})`,
      );
    } else {
      console.error(`[MC] 疎通NG: ${res.error}`);
    }
  });
  const prevUnderwater = new Map<string, boolean>();
  bedrock.on("players", (players) => {
    for (const p of players) {
      const prev = prevUnderwater.get(p.uniqueId);
      if (prev !== p.isUnderwater) {
        prevUnderwater.set(p.uniqueId, p.isUnderwater);
        if (prev !== undefined) {
          console.log(
            `[MC 水中] ${p.name}: ${p.isUnderwater ? "水中に入りました" : "水から出ました"}`,
          );
        }
      }
    }
  });
  bedrock.on("debug", (msg: string) => console.warn(`[MC DEBUG] ${msg}`));
  bedrock.on("disconnected", (info: DisconnectedInfo) => {
    prevUnderwater.clear();
    console.log(
      `[MC] 切断 (code=${info.code}, reason="${info.reason}", lastCmd=${info.lastSentCommand ?? "none"})`,
    );
  });

  console.log("=== be-proximity-vc Node.js サーバー起動 ===");
  await bedrock.start();
  await api.start();
  await coordinator.start();
  mixer.start();
  muteSync.start();

  console.log(`マイクラ /wsserver 待受: ${config.mcWsHost}:${config.mcWsPort}`);
  console.log(`管理 API 待受: http://${config.apiHost}:${api.port}/api/status`);
  console.log(
    "操作コマンド: status / link <discordId> <mcName> / echo on|off / dist <min> <max> / uw <Hz> / quit\n",
  );

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log("\n終了しています...");
    muteSync.stop();
    mixer.stop();
    await coordinator.stop();
    await api.stop();
    await bedrock.stop();
  };

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    if (trimmed === "quit" || trimmed === "exit") {
      rl.close();
      await shutdown();
      process.exit(0);
    }
    if (trimmed === "status") {
      const snap = getSnapshot();
      const used = snap.slots.filter((s) => s.assignedUserId !== null).length;
      const pList = snap.players
        .map((p) => `${p.name}${p.isUnderwater ? "[水中]" : ""}`)
        .join(", ");
      console.log(
        `[Status] MC=${snap.mcConnected ? "接続中" : "未接続"} (${snap.players.length}人: ${pList || "なし"}) | VC枠=${used}/${snap.slots.length} | ticks=${snap.stats.tickCount} | speakers=${snap.stats.activeSpeakers} | dist=${snap.config.minDistance}-${snap.config.maxDistance}m | uw=${snap.config.underwaterCutoffHz}Hz | echo=${snap.config.selfEchoDebug}`,
      );
      return;
    }
    if (trimmed.startsWith("link ")) {
      const parts = trimmed.split(/\s+/);
      if (parts.length < 3) {
        console.log("例: link 123456789012345678 Steve");
        return;
      }
      const discordId = parts[1];
      const mcName = parts.slice(2).join(" ");
      await linkStore.setLink(discordId, mcName);
      console.log(`[Link] ${discordId} <-> ${mcName}`);
      return;
    }
    if (trimmed === "echo on" || trimmed === "echo off") {
      const on = trimmed === "echo on";
      mixer.updateConfig({ selfEchoDebug: on });
      console.log(`[Mixer] 1人テスト用 selfEchoDebug: ${on ? "ON" : "OFF"}`);
      return;
    }
    if (trimmed.startsWith("dist ")) {
      const parts = trimmed.split(/\s+/);
      const minD = Number(parts[1]);
      const maxD = Number(parts[2]);
      if (!Number.isFinite(minD) || !Number.isFinite(maxD) || maxD <= minD || minD < 0) {
        console.log("例: dist 3 24");
        return;
      }
      mixer.updateConfig({ minDistance: minD, maxDistance: maxD });
      console.log(`[Mixer] 距離設定を更新: ${minD}m 〜 ${maxD}m`);
      return;
    }
    if (trimmed.startsWith("uw ")) {
      const hz = Number(trimmed.slice(3).trim());
      if (!Number.isFinite(hz) || hz < 200 || hz > 4000) {
        console.log("例: uw 500 (200〜4000Hz)");
        return;
      }
      mixer.updateConfig({ underwaterCutoffHz: hz });
      console.log(`[Mixer] 水中カットオフ周波数を更新: ${hz}Hz`);
      return;
    }
    console.log(
      "コマンド: status / link <discordId> <mcName> / echo on|off / dist <min> <max> / uw <Hz> / quit",
    );
  });

  process.on("SIGINT", async () => {
    rl.close();
    await shutdown();
    process.exit(0);
  });
  process.on("SIGTERM", async () => {
    rl.close();
    await shutdown();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error("起動失敗:", err instanceof Error ? err.message : err);
  process.exit(1);
});
