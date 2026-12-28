import {
  FRAME_MS,
  FRAME_SAMPLES,
  LimiterSoftClip,
  UnderwaterFilter,
  computeDistanceGain,
  computeStereoPan,
  stereoFloatToPcm16Buffer,
} from "../dsp/audio-dsp.js";
import {
  DEFAULT_MIXER_CONFIG,
  type MixerStats,
  type PlayerState,
  type RuntimeConfig,
  type VoiceMuteState,
} from "../types.js";

export const SILENCE_OPUS = Buffer.from([0xf8, 0xff, 0xfe]);
const RING_CAPACITY = 10; // 200ms 相当
const TARGET_PREBUFFER_FRAMES = 2; // 40ms ジッター吸収
const SILENCE_CUTOFF_GAIN = 0.001;
const SILENCE_FRAMES_ON_END = 5;

export interface ListenerSink {
  sendOpusPacket(opus: Buffer): void;
  setSpeaking(speaking: boolean): void;
  encodePcm(pcm16Stereo: Buffer): Buffer;
}

interface SpeakerState {
  userId: string;
  ring: Float32Array[];
  readIdx: number;
  writeIdx: number;
  bufferedCount: number;
  started: boolean;
  filter: UnderwaterFilter;
  processedFrame: Float32Array;
  hasActiveAudio: boolean;
  isUnderwater: boolean;
}

interface ListenerState {
  userId: string;
  sink: ListenerSink;
  speakerGains: Map<string, number>;
  filterL: UnderwaterFilter;
  filterR: UnderwaterFilter;
  limiter: LimiterSoftClip;
  sumLeft: Float32Array;
  sumRight: Float32Array;
  outPcm: Buffer;
  isSpeaking: boolean;
  silenceFramesSent: number;
}

function makeFilter(config: RuntimeConfig): UnderwaterFilter {
  return new UnderwaterFilter({
    wetCutoffHz: config.underwaterCutoffHz,
    q: config.underwaterQ,
    wetGainDb: config.underwaterGainDb,
    hysteresisMs: config.underwaterHysteresisMs,
    smoothTauMs: config.filterSmoothMs,
  });
}

function distance3D(a: PlayerState, b: PlayerState): number {
  const dx = a.position.x - b.position.x;
  const dy = a.position.y - b.position.y;
  const dz = a.position.z - b.position.z;
  return Math.hypot(dx, dy, dz);
}

export class ProximityMixer {
  private config: RuntimeConfig;
  private readonly speakers = new Map<string, SpeakerState>();
  private readonly listeners = new Map<string, ListenerState>();

  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private nextTickNs = 0n;

  private tickCount = 0;
  private activeSpeakers = 0;
  private encodeErrors = 0;

  private getStateFn: () => {
    players: readonly PlayerState[];
    links: ReadonlyMap<string, string>;
    muteStates: ReadonlyMap<string, VoiceMuteState>;
  };

  constructor(
    getStateFn: () => {
      players: readonly PlayerState[];
      links: ReadonlyMap<string, string>;
      muteStates: ReadonlyMap<string, VoiceMuteState>;
    },
    initialConfig: Partial<RuntimeConfig> = {},
  ) {
    this.getStateFn = getStateFn;
    this.config = {
      ...DEFAULT_MIXER_CONFIG,
      selfEchoDebug: false,
      ...initialConfig,
    };
  }

  getConfig(): RuntimeConfig {
    return { ...this.config };
  }

  updateConfig(patch: Partial<RuntimeConfig>): RuntimeConfig {
    this.config = { ...this.config, ...patch };
    const filterPatch = {
      wetCutoffHz: this.config.underwaterCutoffHz,
      q: this.config.underwaterQ,
      wetGainDb: this.config.underwaterGainDb,
      hysteresisMs: this.config.underwaterHysteresisMs,
      smoothTauMs: this.config.filterSmoothMs,
    };
    for (const speaker of this.speakers.values()) {
      speaker.filter.updateParams(filterPatch);
    }
    for (const listener of this.listeners.values()) {
      listener.filterL.updateParams(filterPatch);
      listener.filterR.updateParams(filterPatch);
    }
    return this.getConfig();
  }

  getStats(): MixerStats {
    return {
      tickCount: this.tickCount,
      activeSpeakers: this.activeSpeakers,
      activeListeners: this.listeners.size,
      encodeErrors: this.encodeErrors,
    };
  }

  registerListener(userId: string, sink: ListenerSink): void {
    this.listeners.set(userId, {
      userId,
      sink,
      speakerGains: new Map(),
      filterL: makeFilter(this.config),
      filterR: makeFilter(this.config),
      limiter: new LimiterSoftClip(),
      sumLeft: new Float32Array(FRAME_SAMPLES),
      sumRight: new Float32Array(FRAME_SAMPLES),
      outPcm: Buffer.alloc(FRAME_SAMPLES * 4),
      isSpeaking: false,
      silenceFramesSent: 0,
    });
  }

  unregisterListener(userId: string): void {
    const listener = this.listeners.get(userId);
    if (listener?.isSpeaking) {
      try {
        listener.sink.setSpeaking(false);
      } catch {
        // ignore
      }
    }
    this.listeners.delete(userId);
    this.speakers.delete(userId);
    for (const other of this.listeners.values()) {
      other.speakerGains.delete(userId);
    }
  }

  pushSpeakerFrame(userId: string, monoFrame: Float32Array): void {
    let speaker = this.speakers.get(userId);
    if (!speaker) {
      speaker = {
        userId,
        ring: Array.from({ length: RING_CAPACITY }, () => new Float32Array(FRAME_SAMPLES)),
        readIdx: 0,
        writeIdx: 0,
        bufferedCount: 0,
        started: false,
        filter: makeFilter(this.config),
        processedFrame: new Float32Array(FRAME_SAMPLES),
        hasActiveAudio: false,
        isUnderwater: false,
      };
      this.speakers.set(userId, speaker);
    }

    const slot = speaker.ring[speaker.writeIdx];
    const copyLen = Math.min(monoFrame.length, FRAME_SAMPLES);
    slot.set(copyLen === monoFrame.length ? monoFrame : monoFrame.subarray(0, copyLen));
    if (copyLen < FRAME_SAMPLES) {
      slot.fill(0, copyLen);
    }

    speaker.writeIdx = (speaker.writeIdx + 1) % RING_CAPACITY;
    if (speaker.bufferedCount === RING_CAPACITY) {
      // 溢れたら最も古いフレームを捨てる
      speaker.readIdx = (speaker.readIdx + 1) % RING_CAPACITY;
    } else {
      speaker.bufferedCount++;
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const frameNs = BigInt(FRAME_MS) * 1_000_000n;
    this.nextTickNs = process.hrtime.bigint() + frameNs;
    const loop = () => {
      if (!this.running) return;
      const { players, links, muteStates } = this.getStateFn();
      this.mixSingleTick(players, links, muteStates);

      this.nextTickNs += frameNs;
      const now = process.hrtime.bigint();
      let waitMs = Number(this.nextTickNs - now) / 1_000_000;
      if (waitMs < -100) {
        this.nextTickNs = now + frameNs;
        waitMs = FRAME_MS;
      }
      this.timer = setTimeout(loop, Math.max(0, waitMs));
    };
    this.timer = setTimeout(loop, FRAME_MS);
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /**
   * 1ティック（20ms / 960サンプル）分の音声ミックスを実行する。
   * 単体テストから直接呼び出せるように純粋な状態更新メソッドとして分離。
   */
  mixSingleTick(
    players: readonly PlayerState[],
    links: ReadonlyMap<string, string>,
    muteStates: ReadonlyMap<string, VoiceMuteState>,
  ): void {
    this.tickCount++;
    const playerByLowerName = new Map<string, PlayerState>();
    for (const p of players) {
      playerByLowerName.set(p.name.toLowerCase(), p);
    }

    const resolvePlayer = (userId: string): PlayerState | undefined => {
      const mcName = links.get(userId);
      if (!mcName) return undefined;
      return playerByLowerName.get(mcName.toLowerCase());
    };

    // 1. 各話し手のフレームを取り出し、話し手側の水中フィルタを1回だけ適用
    let activeCount = 0;
    for (const speaker of this.speakers.values()) {
      const player = resolvePlayer(speaker.userId);
      speaker.isUnderwater = player?.isUnderwater ?? false;

      if (!speaker.started && speaker.bufferedCount >= TARGET_PREBUFFER_FRAMES) {
        speaker.started = true;
      }

      if (speaker.started && speaker.bufferedCount > 0) {
        speaker.processedFrame.set(speaker.ring[speaker.readIdx]);
        speaker.readIdx = (speaker.readIdx + 1) % RING_CAPACITY;
        speaker.bufferedCount--;
        speaker.hasActiveAudio = true;
        activeCount++;
      } else {
        if (speaker.bufferedCount === 0) {
          speaker.started = false;
        }
        speaker.processedFrame.fill(0);
        speaker.hasActiveAudio = false;
      }

      // フィルタのヒステリシス・ランプ状態を毎フレーム進める
      speaker.filter.processBlockInPlace(
        speaker.processedFrame,
        speaker.isUnderwater,
        FRAME_MS,
      );
    }
    this.activeSpeakers = activeCount;

    const gainAlpha = 1 - Math.exp(-FRAME_MS / Math.max(1, this.config.gainSmoothMs));

    // 2. 聞き手ごとに周囲の話し手の音声をミックスして送信
    for (const listener of this.listeners.values()) {
      const muteState = muteStates.get(listener.userId);
      if (muteState?.selfDeaf || muteState?.serverDeaf) {
        this.emitSilenceIfNeeded(listener);
        continue;
      }

      const listenerPlayer = resolvePlayer(listener.userId);
      listener.sumLeft.fill(0);
      listener.sumRight.fill(0);
      let listenerHasAudio = false;

      for (const speaker of this.speakers.values()) {
        const isSelf = speaker.userId === listener.userId;
        if (isSelf && !this.config.selfEchoDebug) continue;

        let targetGain = 0;
        let panL = 1;
        let panR = 1;

        if (isSelf && this.config.selfEchoDebug) {
          targetGain = 1.0;
        } else if (listenerPlayer) {
          const speakerPlayer = resolvePlayer(speaker.userId);
          if (speakerPlayer && speakerPlayer.dimension === listenerPlayer.dimension) {
            const dist = distance3D(listenerPlayer, speakerPlayer);
            targetGain = computeDistanceGain(
              dist,
              this.config.minDistance,
              this.config.maxDistance,
            );
            const pan = computeStereoPan(
              listenerPlayer.position,
              listenerPlayer.yRot,
              speakerPlayer.position,
            );
            panL = pan.left;
            panR = pan.right;
          }
        }

        const prevGain = listener.speakerGains.get(speaker.userId) ?? 0;
        const nextGain = prevGain + (targetGain - prevGain) * gainAlpha;
        listener.speakerGains.set(speaker.userId, nextGain < SILENCE_CUTOFF_GAIN && targetGain === 0 ? 0 : nextGain);

        if (!speaker.hasActiveAudio) continue;
        if (prevGain < SILENCE_CUTOFF_GAIN && nextGain < SILENCE_CUTOFF_GAIN) {
          continue;
        }

        listenerHasAudio = true;
        const src = speaker.processedFrame;
        const sumL = listener.sumLeft;
        const sumR = listener.sumRight;
        const deltaGain = nextGain - prevGain;
        for (let i = 0; i < FRAME_SAMPLES; i++) {
          const g = prevGain + (deltaGain * i) / FRAME_SAMPLES;
          const s = src[i] * g;
          sumL[i] += s * panL;
          sumR[i] += s * panR;
        }
      }

      // 聞き手側の水中フィルタ（ステレオ維持・両方水中なら自然に4次でこもる）
      const listenerUnderwater = listenerPlayer?.isUnderwater ?? false;
      listener.filterL.processBlockInPlace(listener.sumLeft, listenerUnderwater, FRAME_MS);
      listener.filterR.processBlockInPlace(listener.sumRight, listenerUnderwater, FRAME_MS);

      if (!listenerHasAudio) {
        this.emitSilenceIfNeeded(listener);
        continue;
      }

      if (!listener.isSpeaking) {
        listener.sink.setSpeaking(true);
        listener.isSpeaking = true;
        listener.silenceFramesSent = 0;
      }

      listener.limiter.processStereoInPlace(listener.sumLeft, listener.sumRight);
      stereoFloatToPcm16Buffer(listener.sumLeft, listener.sumRight, listener.outPcm);
      try {
        const opus = listener.sink.encodePcm(listener.outPcm);
        listener.sink.sendOpusPacket(opus);
      } catch {
        this.encodeErrors++;
      }
    }
  }

  private emitSilenceIfNeeded(listener: ListenerState): void {
    if (!listener.isSpeaking) return;
    listener.sink.sendOpusPacket(SILENCE_OPUS);
    listener.silenceFramesSent++;
    if (listener.silenceFramesSent >= SILENCE_FRAMES_ON_END) {
      listener.sink.setSpeaking(false);
      listener.isSpeaking = false;
      listener.silenceFramesSent = 0;
    }
  }
}
