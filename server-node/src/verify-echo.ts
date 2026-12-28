import "dotenv/config";
import readline from "node:readline";
import { createRequire } from "node:module";
import { Client, GatewayIntentBits } from "discord.js";
import {
  EndBehaviorType,
  VoiceConnectionStatus,
  entersState,
  joinVoiceChannel,
} from "@discordjs/voice";
import {
  FRAME_MS,
  FRAME_SAMPLES,
  LimiterSoftClip,
  SAMPLE_RATE,
  UnderwaterFilter,
  clamp,
  computeDistanceGain,
  panToStereoGains,
  pcm16StereoToMonoFloat,
  stereoFloatToPcm16Buffer,
} from "./dsp/audio-dsp.js";

const require = createRequire(import.meta.url);
const { OpusEncoder } = require("@discordjs/opus") as {
  OpusEncoder: new (
    sampleRate: number,
    channels: number,
  ) => {
    decode(buf: Buffer): Buffer;
    encode(buf: Buffer): Buffer;
  };
};

const SILENCE_OPUS = Buffer.from([0xf8, 0xff, 0xfe]);

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`環境変数 ${name} が未設定です。.env.example を .env にコピーして記入してください。`);
    process.exit(1);
  }
  return value;
}

function extractOpusBuffer(packet: unknown): Buffer | null {
  if (Buffer.isBuffer(packet)) return packet;
  if (packet && typeof packet === "object" && "payload" in packet) {
    const payload = (packet as { payload: unknown }).payload;
    if (Buffer.isBuffer(payload)) return payload;
  }
  return null;
}

async function main(): Promise<void> {
  const token = requireEnv("DISCORD_TOKEN");
  const guildId = requireEnv("DISCORD_GUILD_ID");
  const channelId = requireEnv("DISCORD_VOICE_CHANNEL_ID");
  const targetUserId = process.env.DISCORD_TARGET_USER_ID?.trim() || "";
  const delayMs = Math.max(40, Number(process.env.ECHO_DELAY_MS || "500"));
  const delayFrames = Math.max(2, Math.round(delayMs / FRAME_MS));

  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });

  const decoder = new OpusEncoder(SAMPLE_RATE, 2);
  const encoder = new OpusEncoder(SAMPLE_RATE, 2);
  const underwaterFilter = new UnderwaterFilter();
  const limiter = new LimiterSoftClip();

  // モノラル Float32 フレームのリング遅延バッファ
  const delayRing: Float32Array[] = Array.from(
    { length: delayFrames },
    () => new Float32Array(FRAME_SAMPLES),
  );
  const frameHasAudio: boolean[] = Array.from({ length: delayFrames }, () => false);
  let writeIdx = 0;

  // 再利用バッファ（GC 停止を防ぐ）
  const decodeMono = new Float32Array(FRAME_SAMPLES);
  const workMono = new Float32Array(FRAME_SAMPLES);
  const outLeft = new Float32Array(FRAME_SAMPLES);
  const outRight = new Float32Array(FRAME_SAMPLES);
  const outPcm = Buffer.alloc(FRAME_SAMPLES * 4);

  let underwaterOn = false;
  let simDistance = 2; // メートル（<=3m なら等倍）
  let simPan = 0; // -0.7 .. +0.7
  let smoothedGain = computeDistanceGain(simDistance);
  let activeSpeaker: string | null = null;

  let receivedPackets = 0;
  let decodeErrors = 0;
  let isSpeaking = false;
  let silenceFramesSent = 0;

  client.on("voiceStateUpdate", (oldState, newState) => {
    if (newState.guild.id !== guildId) return;
    if (newState.member?.user.bot) return;
    const changed =
      oldState.selfMute !== newState.selfMute ||
      oldState.selfDeaf !== newState.selfDeaf ||
      oldState.serverMute !== newState.serverMute ||
      oldState.serverDeaf !== newState.serverDeaf;
    if (!changed) return;
    console.log(
      `[ミュート状態] ${newState.member?.user.tag ?? newState.id}: selfMute=${newState.selfMute}, selfDeaf=${newState.selfDeaf}, serverMute=${newState.serverMute}, serverDeaf=${newState.serverDeaf}`,
    );
  });

  await client.login(token);
  await new Promise<void>((resolve) => {
    if (client.isReady()) return resolve();
    client.once("clientReady", () => resolve());
  });

  const guild = await client.guilds.fetch(guildId);
  const botId = client.user!.id;
  console.log(`[Discord] ログイン成功: ${client.user!.tag}`);

  const connection = joinVoiceChannel({
    channelId,
    guildId,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: false, // 必須: true だと音声を受信できない
    selfMute: false,
    group: botId, // 複数 Client 同居時の衝突防止
    daveEncryption: true,
  });

  connection.on("error", (err) => {
    console.error("[Voice エラー]", err.message);
  });

  await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
  console.log(`[Voice] VC 接続完了 (delay=${delayFrames * FRAME_MS}ms, DAVE=true)`);
  console.log("話しかけると約 0.5 秒遅れで自分の声が返ってきます。");
  console.log("操作コマンド: uw (水中ON/OFF) / dist <m> / pan <-0.7..0.7> / status / quit\n");

  const subscribed = new Set<string>();
  const subscribeUser = (userId: string) => {
    if (userId === botId) return;
    if (targetUserId && userId !== targetUserId) return;
    if (subscribed.has(userId)) return;
    subscribed.add(userId);
    activeSpeaker = userId;
    console.log(`[Voice] 音声受信を開始: user=${userId}`);

    const stream = connection.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.Manual },
    });

    stream.on("data", (rawPacket: unknown) => {
      const opus = extractOpusBuffer(rawPacket);
      if (!opus) return;
      receivedPackets++;
      try {
        const pcm = decoder.decode(opus);
        pcm16StereoToMonoFloat(pcm, decodeMono);
        delayRing[writeIdx].set(decodeMono);
        frameHasAudio[writeIdx] = true;
      } catch {
        decodeErrors++;
      }
    });

    stream.on("close", () => {
      subscribed.delete(userId);
      if (activeSpeaker === userId) activeSpeaker = null;
    });
  };

  connection.receiver.speaking.on("start", (userId) => {
    subscribeUser(userId);
  });
  if (targetUserId) {
    subscribeUser(targetUserId);
  }

  // Windows の setInterval(20) は粗いため hrtime.bigint() でドリフト補正
  let stopped = false;
  const frameNs = BigInt(FRAME_MS) * 1_000_000n;
  let nextTick = process.hrtime.bigint() + frameNs;
  const gainAlpha = 1 - Math.exp(-FRAME_MS / 50);

  const tick = () => {
    if (stopped) return;
    const readIdx = writeIdx;
    const hasAudio = frameHasAudio[readIdx];
    workMono.set(delayRing[readIdx]);
    frameHasAudio[readIdx] = false;
    writeIdx = (writeIdx + 1) % delayFrames;

    if (hasAudio) {
      if (!isSpeaking) {
        connection.setSpeaking(true);
        isSpeaking = true;
        silenceFramesSent = 0;
      }

      const targetGain = computeDistanceGain(simDistance);
      const prevGain = smoothedGain;
      smoothedGain += (targetGain - smoothedGain) * gainAlpha;

      underwaterFilter.processBlockInPlace(workMono, underwaterOn, FRAME_MS);
      const { left: panL, right: panR } = panToStereoGains(simPan);

      for (let i = 0; i < FRAME_SAMPLES; i++) {
        const g = prevGain + ((smoothedGain - prevGain) * i) / FRAME_SAMPLES;
        const s = workMono[i] * g;
        outLeft[i] = s * panL;
        outRight[i] = s * panR;
      }

      limiter.processStereoInPlace(outLeft, outRight);
      stereoFloatToPcm16Buffer(outLeft, outRight, outPcm);
      try {
        const encoded = encoder.encode(outPcm);
        connection.playOpusPacket(encoded);
      } catch {
        // エンコード失敗時はスキップ
      }
    } else if (isSpeaking) {
      connection.playOpusPacket(SILENCE_OPUS);
      silenceFramesSent++;
      if (silenceFramesSent >= 5) {
        connection.setSpeaking(false);
        isSpeaking = false;
      }
    }

    nextTick += frameNs;
    const now = process.hrtime.bigint();
    const waitMs = Number(nextTick - now) / 1_000_000;
    if (waitMs < -100) {
      nextTick = now + frameNs;
    }
    setTimeout(tick, Math.max(0, waitMs));
  };

  setTimeout(tick, FRAME_MS);

  const cleanup = async () => {
    if (stopped) return;
    stopped = true;
    try {
      if (isSpeaking) connection.setSpeaking(false);
      connection.destroy();
    } catch {
      // ignore
    }
    await client.destroy();
  };

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (trimmed === "quit" || trimmed === "exit") {
      rl.close();
      await cleanup();
      process.exit(0);
    }
    if (trimmed === "uw") {
      underwaterOn = !underwaterOn;
      console.log(`[DSP] 水中こもり音: ${underwaterOn ? "ON" : "OFF"}`);
      return;
    }
    if (trimmed.startsWith("dist ")) {
      const d = Number(trimmed.slice(5).trim());
      if (!Number.isFinite(d) || d < 0) {
        console.log("例: dist 12");
        return;
      }
      simDistance = d;
      console.log(
        `[DSP] 擬似距離: ${simDistance}m (目標ゲイン=${computeDistanceGain(simDistance).toFixed(3)})`,
      );
      return;
    }
    if (trimmed.startsWith("pan ")) {
      const p = Number(trimmed.slice(4).trim());
      if (!Number.isFinite(p)) {
        console.log("例: pan 0.7 / pan -0.7 / pan 0");
        return;
      }
      simPan = clamp(p, -0.7, 0.7);
      console.log(`[DSP] 左右パン: ${simPan.toFixed(2)}`);
      return;
    }
    if (trimmed === "status") {
      console.log(
        `[Status] rx=${receivedPackets}, decodeErr=${decodeErrors}, uw=${underwaterOn} (fc=${Math.round(underwaterFilter.currentCutoffHz)}Hz), dist=${simDistance}m, pan=${simPan.toFixed(2)}`,
      );
      return;
    }
    console.log("操作コマンド: uw / dist <m> / pan <-0.7..0.7> / status / quit");
  });

  process.on("SIGINT", async () => {
    rl.close();
    await cleanup();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error("起動失敗:", err);
  process.exit(1);
});
