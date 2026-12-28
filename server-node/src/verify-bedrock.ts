import "dotenv/config";
import os from "node:os";
import readline from "node:readline";
import {
  BedrockWsBridge,
  type ConnectedInfo,
  type DisconnectedInfo,
} from "./bedrock/ws-server.js";
import { dimensionName, type PlayerState } from "./types.js";

const host = process.env.MC_WS_HOST?.trim() || "0.0.0.0";
const port = Number(process.env.MC_WS_PORT || "19131");
const debug = process.env.DEBUG_WS === "1";

function getLanAddresses(): string[] {
  const interfaces = os.networkInterfaces();
  const ips: string[] = [];
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === "IPv4" && !entry.internal) {
        ips.push(entry.address);
      }
    }
  }
  return ips;
}

async function main(): Promise<void> {
  const bridge = new BedrockWsBridge({ host, port, debug });

  let lastPrintAt = 0;
  bridge.on("connected", (info: ConnectedInfo) => {
    console.log(
      `\n[MC] ワールドから接続されました！(from=${info.remoteAddress}, subprotocol=${info.subprotocol || "none"})`,
    );
    console.log("[MC] 0.8秒後に list コマンドで疎通テストを行います...");
  });
  bridge.on("warning", (msg: string) => {
    console.warn(`[MC 警告] ${msg}`);
  });
  bridge.on("probe", (result: { ok: boolean; players?: string[]; error?: string }) => {
    if (result.ok) {
      console.log(
        `[MC 疎通OK] list 応答成功 (${result.players?.join(", ") || "プレイヤーなし"})。座標・水中ポーリングを開始します。`,
      );
    } else {
      console.error(`[MC 疎通NG] list 失敗: ${result.error}`);
    }
  });
  bridge.on("wsError", (msg: string) => {
    console.error(`[MC WSエラー] ${msg}`);
  });
  bridge.on("debug", (msg: string) => {
    console.log(`[MC DEBUG] ${msg}`);
  });
  bridge.on("disconnected", (info: DisconnectedInfo) => {
    console.log(
      `\n[MC] ワールドとの接続が切れました (code=${info.code}, reason="${info.reason}", lastCmd=${info.lastSentCommand ?? "none"})`,
    );
  });
  bridge.on("players", (players: PlayerState[]) => {
    const now = Date.now();
    if (now - lastPrintAt < 1000) return;
    lastPrintAt = now;
    if (players.length === 0) {
      console.log("[MC] プレイヤーなし");
      return;
    }
    const lines = players.map((p) => {
      const uw = p.isUnderwater ? " [水中]" : "";
      return `  - ${p.name}: (${p.position.x.toFixed(1)}, ${p.position.y.toFixed(1)}, ${p.position.z.toFixed(1)}) yaw=${p.yRot.toFixed(0)}° ${dimensionName(p.dimension)}${uw}`;
    });
    console.log(`[MC] ${players.length}人:\n${lines.join("\n")}`);
  });

  await bridge.start();
  console.log("=== Minecraft Bedrock /wsserver 検証サーバー起動 ===");
  console.log(`待受: ${host}:${port} (DEBUG_WS=${debug ? "1" : "0"})`);
  console.log("\nマイクラ側（チートON / 「暗号化された WebSocket を要求する」OFF）で実行:");
  console.log(`  PC 同じ端末なら: /wsserver localhost:${port}`);
  for (const ip of getLanAddresses()) {
    console.log(`  LAN 別端末なら : /wsserver ${ip}:${port}`);
  }
  console.log("\n操作コマンド: mute <プレイヤー名> / cmd <コマンド> / quit\n");

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (trimmed === "quit" || trimmed === "exit") {
      rl.close();
      await bridge.stop();
      process.exit(0);
    }
    if (trimmed.startsWith("mute ")) {
      const name = trimmed.slice(5).trim();
      if (!name) return;
      try {
        await bridge.sendMuteActionbar(name, "🔇 MUTED");
        console.log(`[MC] ${name} の actionbar へミュート表示を送信しました。`);
      } catch (err) {
        console.error("[MC] actionbar 送信失敗:", err instanceof Error ? err.message : err);
      }
      return;
    }
    if (trimmed.startsWith("cmd ")) {
      const cmd = trimmed.slice(4).trim();
      if (!cmd) return;
      try {
        const res = await bridge.sendCommand(cmd);
        console.log("[MC コマンド応答]", JSON.stringify(res));
      } catch (err) {
        console.error("[MC コマンド失敗]", err instanceof Error ? err.message : err);
      }
      return;
    }
    console.log("コマンド: mute <プレイヤー名> / cmd <コマンド> / quit");
  });

  process.on("SIGINT", async () => {
    rl.close();
    await bridge.stop();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error("起動失敗:", err);
  process.exit(1);
});
