import { createRequire } from "node:module";
import type { Readable } from "node:stream";
import { Client, GatewayIntentBits, type Guild } from "discord.js";
import {
  EndBehaviorType,
  type VoiceConnection,
  VoiceConnectionStatus,
  entersState,
  joinVoiceChannel,
} from "@discordjs/voice";
import {
  FRAME_SAMPLES,
  SAMPLE_RATE,
  pcm16StereoToMonoFloat,
} from "../dsp/audio-dsp.js";
import type { ListenerSink } from "../mixer/proximity-mixer.js";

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

function extractOpusBuffer(packet: unknown): Buffer | null {
  if (Buffer.isBuffer(packet)) return packet;
  if (packet && typeof packet === "object" && "payload" in packet) {
    const payload = (packet as { payload: unknown }).payload;
    if (Buffer.isBuffer(payload)) return payload;
  }
  return null;
}

export class RelayBot implements ListenerSink {
  private readonly token: string | null;
  private readonly ownClient: boolean;
  private client: Client;
  private botIdValue = "";

  private readonly decoder = new OpusEncoder(SAMPLE_RATE, 2);
  private readonly encoder = new OpusEncoder(SAMPLE_RATE, 2);
  private readonly decodeMono = new Float32Array(FRAME_SAMPLES);

  private connection: VoiceConnection | null = null;
  private activeStream: Readable | null = null;
  private activeChannelId: string | null = null;
  private activeUserId: string | null = null;
  private isSpeaking = false;

  constructor(options: { token?: string; existingClient?: Client }) {
    if (options.existingClient) {
      this.client = options.existingClient;
      this.token = null;
      this.ownClient = false;
      this.botIdValue = options.existingClient.user?.id ?? "";
    } else if (options.token) {
      this.token = options.token;
      this.ownClient = true;
      this.client = new Client({
        intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
      });
    } else {
      throw new Error("RelayBot requires either token or existingClient");
    }
  }

  get botId(): string {
    return this.botIdValue || this.client.user?.id || "";
  }

  get botTag(): string {
    return this.client.user?.tag ?? "";
  }

  async isInGuild(guildId: string): Promise<boolean> {
    if (this.client.guilds.cache.has(guildId)) return true;
    try {
      await this.client.guilds.fetch(guildId);
      return true;
    } catch {
      return false;
    }
  }

  get isConnected(): boolean {
    return (
      this.connection !== null &&
      this.connection.state.status === VoiceConnectionStatus.Ready
    );
  }

  get channelId(): string | null {
    return this.activeChannelId;
  }

  get userId(): string | null {
    return this.activeUserId;
  }

  async login(): Promise<void> {
    if (!this.ownClient) {
      this.botIdValue = this.client.user?.id ?? "";
      return;
    }
    if (!this.token) {
      throw new Error("RelayBot token is missing");
    }
    await this.client.login(this.token);
    await new Promise<void>((resolve) => {
      if (this.client.isReady()) return resolve();
      this.client.once("clientReady", () => resolve());
    });
    this.botIdValue = this.client.user?.id ?? "";
  }

  async attachToChannel(
    guildId: string,
    channelId: string,
    targetUserId: string,
    onMonoFrame: (userId: string, mono: Float32Array) => void,
  ): Promise<void> {
    this.detach();

    const guild: Guild = await this.client.guilds.fetch(guildId);
    const botId = this.botId;
    if (!botId) {
      throw new Error("RelayBot is not logged in");
    }

    const connection = joinVoiceChannel({
      channelId,
      guildId,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: false, // 必須: true だと Discord から音声を受信できない
      selfMute: false,
      group: botId, // 1プロセス複数Clientでの接続衝突防止
      daveEncryption: true,
    });

    connection.on("error", (err) => {
      console.error(`[RelayBot ${botId}] Voice エラー: ${err.message}`);
    });

    this.connection = connection;
    this.activeChannelId = channelId;
    this.activeUserId = targetUserId;

    await entersState(connection, VoiceConnectionStatus.Ready, 15_000);

    // 待機中に detach された場合は中断
    if (this.connection !== connection) {
      connection.destroy();
      return;
    }

    const stream = connection.receiver.subscribe(targetUserId, {
      end: { behavior: EndBehaviorType.Manual },
    });
    this.activeStream = stream;

    stream.on("data", (rawPacket: unknown) => {
      if (this.connection !== connection) return;
      const opus = extractOpusBuffer(rawPacket);
      if (!opus) return;
      try {
        const pcm = this.decoder.decode(opus);
        pcm16StereoToMonoFloat(pcm, this.decodeMono);
        onMonoFrame(targetUserId, this.decodeMono);
      } catch {
        // 破損パケットやキー切替直後のフレームはスキップ
      }
    });

    stream.on("error", () => {
      // detach 時に掃除する
    });
  }

  detach(): void {
    if (this.activeStream) {
      this.activeStream.removeAllListeners("data");
      this.activeStream.destroy();
      this.activeStream = null;
    }
    if (this.connection) {
      try {
        if (this.isSpeaking) {
          this.connection.setSpeaking(false);
        }
        this.connection.destroy();
      } catch {
        // ignore
      }
      this.connection = null;
    }
    this.isSpeaking = false;
    this.activeChannelId = null;
    this.activeUserId = null;
  }

  encodePcm(pcm16Stereo: Buffer): Buffer {
    return this.encoder.encode(pcm16Stereo);
  }

  sendOpusPacket(opus: Buffer): void {
    if (!this.connection) return;
    if (this.connection.state.status !== VoiceConnectionStatus.Ready) return;
    try {
      this.connection.playOpusPacket(opus);
    } catch {
      // ignore transient send error
    }
  }

  setSpeaking(speaking: boolean): void {
    if (!this.connection) return;
    if (this.connection.state.status !== VoiceConnectionStatus.Ready) return;
    try {
      this.connection.setSpeaking(speaking);
      this.isSpeaking = speaking;
    } catch {
      // ignore
    }
  }

  async destroy(): Promise<void> {
    this.detach();
    if (this.ownClient) {
      await this.client.destroy();
    }
  }
}
