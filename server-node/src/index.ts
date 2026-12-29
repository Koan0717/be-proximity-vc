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

  let mixerRef: ProximityMixer | null = null;
  const bedrock = new BedrockWsBridge({
    host: config.mcWsHost,
    port: config.mcWsPort,
    debug: config.mcDebug,
    isWallOcclusionEnabled: () => mixerRef?.getConfig().wallOcclusionEnabled ?? true,
    getMaxDistance: () => mixerRef?.getConfig().maxDistance ?? 24,
    getProximityTextConfig: () => {
      const c = mixerRef?.getConfig();
      return {
        enabled: c?.proximityTextEnabled ?? true,
        muteOnly: c?.proximityTextMuteOnly ?? true,
        maxDistance: c?.proximityTextMaxDistance ?? 24,
        wallOcclusion: c?.proximityTextWallOcclusion ?? true,
        showDistance: c?.proximityTextShowDistance ?? true,
        showActionbar: c?.proximityTextShowActionbar ?? false,
        forwardDiscord: c?.proximityTextForwardDiscord ?? false,
      };
    },
  });
  const muteSync = new MuteSyncManager(bedrock, linkStore);
  const mixer = new ProximityMixer(() => ({
    players: bedrock.latestPlayers,
    links: linkStore.getLinkMap(),
    muteStates: muteSync.getMuteStates(),
    dummy: bedrock.latestDummy,
    occludedPairs: bedrock.latestOccludedPairs,
    softOccludedPairs: bedrock.latestSoftOccludedPairs,
    mcMutedUniqueIds: bedrock.latestMcMutedUniqueIds,
    micVolumes: bedrock.latestMicVolumes,
    listenerVolumes: bedrock.latestListenerVolumes,
  }));
  mixerRef = mixer;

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
    ...coordinator.getLobbyInfo(),
    players: bedrock.latestPlayers,
    dummy: bedrock.latestDummy,
    slots: coordinator.getSlots(),
    links: linkStore.getAllLinks(),
    muteStates: muteSync.getAllMuteStates(),
    config: mixer.getConfig(),
    stats: mixer.getStats(),
    updatedAt: Date.now(),
  });

  const spawnDummyForPlayer = async (requestedName?: string): Promise<string> => {
    const targetName = requestedName || bedrock.latestPlayers[0]?.name;
    if (!targetName) {
      throw new Error("マイクラにプレイヤーが検出されていません。先に /wsserver で接続してください。");
    }
    await bedrock.spawnDebugDummy(targetName);
    mixer.updateConfig({ dummySpeakerMode: true, selfEchoDebug: false });
    console.log(`[Debug] 防具立て (VC_TEST) を ${targetName} の位置に召喚しました。`);
    return targetName;
  };

  const clearDummy = async (): Promise<void> => {
    await bedrock.clearDebugDummy();
    mixer.updateConfig({ dummySpeakerMode: false });
    console.log("[Debug] 防具立て (VC_TEST) を削除しました。");
  };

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

  const api = new ManagementApiServer({
    host: config.apiHost,
    port: config.apiPort,
    authToken: config.apiAuthToken,
    getSnapshot,
    updateConfig: (patch) => {
      const updated = mixer.updateConfig(patch);
      if (Object.keys(patch).some((k) => k.startsWith("proximityText"))) {
        void bedrock.syncProximityTextConfig();
      }
      return updated;
    },
    setLink: async (discordId, mcName) => {
      await linkStore.setLink(discordId, mcName);
      void coordinator.onUserLinked(discordId, mcName);
    },
    deleteLink: (discordId) => linkStore.unlink(discordId),
    spawnDummy: spawnDummyForPlayer,
    clearDummy,
    requestShutdown: async () => {
      await shutdown();
      process.exit(0);
    },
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
      void muteSync.syncAllMuteTags();
    } else {
      console.error(`[MC] 疎通NG: ${res.error}`);
    }
  });
  bedrock.on(
    "proximityText",
    (item: { senderName: string; recipientNames: string[]; message: string }) => {
      void coordinator.forwardProximityTextToDiscord(
        item.senderName,
        item.recipientNames,
        item.message,
      );
    },
  );
  const prevUnderwater = new Map<string, boolean>();
  const prevCave = new Map<string, boolean>();
  bedrock.on("players", (players) => {
    for (const p of players) {
      const prevUw = prevUnderwater.get(p.uniqueId);
      if (prevUw !== p.isUnderwater) {
        prevUnderwater.set(p.uniqueId, p.isUnderwater);
        if (prevUw !== undefined) {
          console.log(
            `[MC 水中] ${p.name}: ${p.isUnderwater ? "水中に入りました" : "水から出ました"}`,
          );
        }
      }
      const prevCv = prevCave.get(p.uniqueId);
      if (prevCv !== p.inCave) {
        prevCave.set(p.uniqueId, p.inCave);
        if (prevCv !== undefined) {
          console.log(
            `[MC 洞窟] ${p.name}: ${p.inCave ? "洞窟に入りました" : "洞窟から出ました"}`,
          );
        }
      }
    }
  });
  bedrock.on("debug", (msg: string) => console.warn(`[MC DEBUG] ${msg}`));
  bedrock.on("disconnected", (info: DisconnectedInfo) => {
    prevUnderwater.clear();
    prevCave.clear();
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
    "操作コマンド: status / link <discordId> <mcName> / dummy spawn [name] / dummy clear / echo on|off / wall on|off / dist <min> <max> / uw <Hz> / cave <0..0.8> / pan <0..1> / quit\n",
  );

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
        .map(
          (p) =>
            `${p.name}${p.isUnderwater ? "[水中]" : ""}${p.inCave ? "[洞窟]" : ""}`,
        )
        .join(", ");
      const dInfo = snap.dummy
        ? `on (${snap.dummy.position.x.toFixed(1)}, ${snap.dummy.position.y.toFixed(1)}, ${snap.dummy.position.z.toFixed(1)})`
        : "off";
      console.log(
        `[Status] MC=${snap.mcConnected ? "接続中" : "未接続"} (${snap.players.length}人: ${pList || "なし"}) | dummy=${dInfo} | VC枠=${used}/${snap.slots.length} | dist=${snap.config.minDistance}-${snap.config.maxDistance}m | pan=${snap.config.panStrength} | uw=${snap.config.underwaterCutoffHz}Hz | cave=${snap.config.caveReverbWet}`,
      );
      return;
    }
    if (trimmed === "dummy spawn" || trimmed.startsWith("dummy spawn ")) {
      const name = trimmed.slice("dummy spawn".length).trim() || undefined;
      try {
        await spawnDummyForPlayer(name);
      } catch (err) {
        console.error("[Debug]", err instanceof Error ? err.message : err);
      }
      return;
    }
    if (trimmed === "dummy clear") {
      await clearDummy();
      return;
    }
    if (trimmed.startsWith("cave ")) {
      const wet = Number(trimmed.slice(5).trim());
      if (!Number.isFinite(wet) || wet < 0 || wet > 0.8) {
        console.log("例: cave 0.4 (0〜0.8)");
        return;
      }
      mixer.updateConfig({ caveReverbWet: wet });
      console.log(`[Mixer] 洞窟リバーブを更新: ${wet}`);
      return;
    }
    if (trimmed.startsWith("pan ")) {
      const pan = Number(trimmed.slice(4).trim());
      if (!Number.isFinite(pan) || pan < 0 || pan > 1) {
        console.log("例: pan 0.85 (0〜1)");
        return;
      }
      mixer.updateConfig({ panStrength: pan });
      console.log(`[Mixer] 立体パン強さを更新: ${pan}`);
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
      void coordinator.onUserLinked(discordId, mcName);
      console.log(`[Link] ${discordId} <-> ${mcName}`);
      return;
    }
    if (trimmed === "echo on" || trimmed === "echo off") {
      const on = trimmed === "echo on";
      mixer.updateConfig({ selfEchoDebug: on });
      console.log(`[Mixer] 1人テスト用 selfEchoDebug: ${on ? "ON" : "OFF"}`);
      return;
    }
    if (trimmed === "wall on" || trimmed === "wall off") {
      const on = trimmed === "wall on";
      mixer.updateConfig({ wallOcclusionEnabled: on });
      console.log(`[Mixer] 壁遮蔽 (wallOcclusionEnabled): ${on ? "ON" : "OFF"}`);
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
