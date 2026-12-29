import {
  CaveReverb,
  FRAME_MS,
  FRAME_SAMPLES,
  LimiterSoftClip,
  UnderwaterFilter,
  clamp,
  computeDistanceGain,
  computeStereoPan,
  stereoFloatToPcm16Buffer,
} from "../dsp/audio-dsp.js";
import {
  DEFAULT_MIXER_CONFIG,
  type DummySpeakerState,
  type MixerStats,
  type PlayerState,
  type RuntimeConfig,
  type VoiceMuteState,
  makePairKey,
} from "../types.js";

export const SILENCE_OPUS = Buffer.from([0xf8, 0xff, 0xfe]);
const RING_CAPACITY = 10; // 200ms 相当
const TARGET_PREBUFFER_FRAMES = 2; // 40ms ジッター吸収
const DELAY_RING_CAPACITY = 60; // 最大 1200ms の防具立てデバッグ遅延
const SILENCE_CUTOFF_GAIN = 0.001;
const SILENCE_FRAMES_ON_END = 5;
const MAX_REVERB_TAIL_FRAMES = 60; // 1.2s 自然減衰
const SOFT_OCCLUSION_GAIN = 0.6; // 回り込みあり（柱・衝立・角越し）の音量係数
const SOFT_OCCLUSION_CUTOFF_HZ = 1300; // 回り込みあり時の軽めのこもり音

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
  delayRing: Float32Array[];
  delayHasAudio: boolean[];
  delayWriteIdx: number;
  delayedFrame: Float32Array;
  delayedHasAudio: boolean;
  filter: UnderwaterFilter;
  dummyFilter: UnderwaterFilter;
  processedFrame: Float32Array;
  processedDummyFrame: Float32Array;
  hasActiveAudio: boolean;
  isUnderwater: boolean;
}

interface ListenerState {
  userId: string;
  sink: ListenerSink;
  speakerGains: Map<string, number>;
  wallFilters: Map<string, UnderwaterFilter>;
  filterL: UnderwaterFilter;
  filterR: UnderwaterFilter;
  reverb: CaveReverb;
  limiter: LimiterSoftClip;
  wallScratch: Float32Array;
  sumLeft: Float32Array;
  sumRight: Float32Array;
  outPcm: Buffer;
  isSpeaking: boolean;
  silenceFramesSent: number;
  reverbTailFrames: number;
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

function makeWallFilter(config: RuntimeConfig): UnderwaterFilter {
  return new UnderwaterFilter({
    wetCutoffHz: config.wallMuffleCutoffHz,
    q: 0.707,
    wetGainDb: 0,
    hysteresisMs: 0,
    smoothTauMs: config.filterSmoothMs,
  });
}

function distance3D(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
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
    dummy?: DummySpeakerState | null;
    occludedPairs?: ReadonlySet<string>;
    softOccludedPairs?: ReadonlySet<string>;
    mcMutedUniqueIds?: ReadonlySet<string>;
    micVolumes?: ReadonlyMap<string, number>;
    listenerVolumes?: ReadonlyMap<string, ReadonlyMap<string, number>>;
  };

  constructor(
    getStateFn: () => {
      players: readonly PlayerState[];
      links: ReadonlyMap<string, string>;
      muteStates: ReadonlyMap<string, VoiceMuteState>;
      dummy?: DummySpeakerState | null;
      occludedPairs?: ReadonlySet<string>;
      softOccludedPairs?: ReadonlySet<string>;
      mcMutedUniqueIds?: ReadonlySet<string>;
      micVolumes?: ReadonlyMap<string, number>;
      listenerVolumes?: ReadonlyMap<string, ReadonlyMap<string, number>>;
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
      speaker.dummyFilter.updateParams(filterPatch);
    }
    const wallFilterPatch = {
      wetCutoffHz: this.config.wallMuffleCutoffHz,
      smoothTauMs: this.config.filterSmoothMs,
    };
    for (const listener of this.listeners.values()) {
      listener.filterL.updateParams(filterPatch);
      listener.filterR.updateParams(filterPatch);
      for (const wf of listener.wallFilters.values()) {
        wf.updateParams(wallFilterPatch);
      }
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
      wallFilters: new Map(),
      filterL: makeFilter(this.config),
      filterR: makeFilter(this.config),
      reverb: new CaveReverb(),
      limiter: new LimiterSoftClip(),
      wallScratch: new Float32Array(FRAME_SAMPLES),
      sumLeft: new Float32Array(FRAME_SAMPLES),
      sumRight: new Float32Array(FRAME_SAMPLES),
      outPcm: Buffer.alloc(FRAME_SAMPLES * 4),
      isSpeaking: false,
      silenceFramesSent: 0,
      reverbTailFrames: 0,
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
      other.speakerGains.delete(`dummy:${userId}`);
      other.wallFilters.delete(userId);
      other.wallFilters.delete(`dummy:${userId}`);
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
        delayRing: Array.from(
          { length: DELAY_RING_CAPACITY },
          () => new Float32Array(FRAME_SAMPLES),
        ),
        delayHasAudio: Array.from({ length: DELAY_RING_CAPACITY }, () => false),
        delayWriteIdx: 0,
        delayedFrame: new Float32Array(FRAME_SAMPLES),
        delayedHasAudio: false,
        filter: makeFilter(this.config),
        dummyFilter: makeFilter(this.config),
        processedFrame: new Float32Array(FRAME_SAMPLES),
        processedDummyFrame: new Float32Array(FRAME_SAMPLES),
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
      const {
        players,
        links,
        muteStates,
        dummy,
        occludedPairs,
        softOccludedPairs,
        mcMutedUniqueIds,
        micVolumes,
        listenerVolumes,
      } = this.getStateFn();
      this.mixSingleTick(
        players,
        links,
        muteStates,
        dummy ?? null,
        occludedPairs,
        softOccludedPairs,
        mcMutedUniqueIds,
        micVolumes,
        listenerVolumes,
      );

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

  mixSingleTick(
    players: readonly PlayerState[],
    links: ReadonlyMap<string, string>,
    muteStates: ReadonlyMap<string, VoiceMuteState>,
    dummy: DummySpeakerState | null = null,
    occludedPairs?: ReadonlySet<string>,
    softOccludedPairs?: ReadonlySet<string>,
    mcMutedUniqueIds?: ReadonlySet<string>,
    micVolumes?: ReadonlyMap<string, number>,
    listenerVolumes?: ReadonlyMap<string, ReadonlyMap<string, number>>,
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

    const delayFrames = clamp(
      Math.round(this.config.dummyEchoDelayMs / FRAME_MS),
      2,
      DELAY_RING_CAPACITY - 1,
    );

    // 1. 各話し手のフレームを取り出し、遅延リング＆水中フィルタを更新
    let activeCount = 0;
    for (const speaker of this.speakers.values()) {
      const player = resolvePlayer(speaker.userId);
      const isMcMuted = Boolean(player && mcMutedUniqueIds?.has(player.uniqueId));
      speaker.isUnderwater = player?.isUnderwater ?? false;

      if (!speaker.started && speaker.bufferedCount >= TARGET_PREBUFFER_FRAMES) {
        speaker.started = true;
      }

      if (speaker.started && speaker.bufferedCount > 0) {
        const frame = speaker.ring[speaker.readIdx];
        speaker.readIdx = (speaker.readIdx + 1) % RING_CAPACITY;
        speaker.bufferedCount--;
        if (isMcMuted) {
          speaker.processedFrame.fill(0);
          speaker.hasActiveAudio = false;
        } else {
          speaker.processedFrame.set(frame);
          speaker.hasActiveAudio = true;
          activeCount++;
        }
      } else {
        if (speaker.bufferedCount === 0) {
          speaker.started = false;
        }
        speaker.processedFrame.fill(0);
        speaker.hasActiveAudio = false;
      }

      // 防具立て1人デバッグ用の遅延リングへ書き込み、delayFrames 前のフレームを取り出す
      speaker.delayRing[speaker.delayWriteIdx].set(speaker.processedFrame);
      speaker.delayHasAudio[speaker.delayWriteIdx] = speaker.hasActiveAudio;
      const delayReadIdx =
        (speaker.delayWriteIdx - delayFrames + DELAY_RING_CAPACITY) %
        DELAY_RING_CAPACITY;
      speaker.delayedFrame.set(speaker.delayRing[delayReadIdx]);
      speaker.delayedHasAudio = speaker.delayHasAudio[delayReadIdx];
      speaker.delayWriteIdx = (speaker.delayWriteIdx + 1) % DELAY_RING_CAPACITY;

      speaker.processedDummyFrame.set(speaker.delayedFrame);
      speaker.dummyFilter.processBlockInPlace(
        speaker.processedDummyFrame,
        dummy?.isUnderwater ?? false,
        FRAME_MS,
      );

      // 話し手側の水中フィルタ（通常マルチ用）
      speaker.filter.processBlockInPlace(
        speaker.processedFrame,
        speaker.isUnderwater,
        FRAME_MS,
      );
    }
    this.activeSpeakers = activeCount;

    const gainAlpha = 1 - Math.exp(-FRAME_MS / Math.max(1, this.config.gainSmoothMs));

    // 2. 聞き手ごとに周囲の話し手（＋防具立てデバッグ音源）をミックス
    for (const listener of this.listeners.values()) {
      const muteState = muteStates.get(listener.userId);
      if (muteState?.selfDeaf || muteState?.serverDeaf) {
        listener.reverbTailFrames = 0;
        this.emitSilenceIfNeeded(listener);
        continue;
      }

      const listenerPlayer = resolvePlayer(listener.userId);
      listener.sumLeft.fill(0);
      listener.sumRight.fill(0);
      let listenerHasAudio = false;
      let anyAudibleSpeakerInCave = false;

      for (const speaker of this.speakers.values()) {
        const isSelf = speaker.userId === listener.userId;

        if (isSelf) {
          // 1人デバッグ（防具立てが話していると仮定）
          if (this.config.dummySpeakerMode && dummy && listenerPlayer) {
            const dummyKey = `dummy:${speaker.userId}`;
            let targetGain = 0;
            let panL = 1;
            let panR = 1;
            let dummyOcclusion: "clear" | "soft" | "hard" = "clear";

            if (dummy.dimension === listenerPlayer.dimension) {
              const dist = distance3D(listenerPlayer.position, dummy.position);
              targetGain = computeDistanceGain(
                dist,
                this.config.minDistance,
                this.config.maxDistance,
              );
              if (mcMutedUniqueIds?.has(listenerPlayer.uniqueId)) {
                targetGain = 0;
              } else {
                const micVol = clamp(
                  micVolumes?.get(listenerPlayer.uniqueId) ?? 1,
                  0,
                  2,
                );
                targetGain *= micVol;
                if (this.config.wallOcclusionEnabled) {
                  const key = makePairKey(listenerPlayer.uniqueId, dummy.uniqueId);
                  if (occludedPairs?.has(key)) {
                    dummyOcclusion = "hard";
                    targetGain *= clamp(this.config.wallOcclusionGain, 0, 1);
                  } else if (softOccludedPairs?.has(key)) {
                    dummyOcclusion = "soft";
                    targetGain *= SOFT_OCCLUSION_GAIN;
                  }
                }
              }
              const pan = computeStereoPan(
                listenerPlayer.position,
                listenerPlayer.yRot,
                dummy.position,
                this.config.panStrength,
              );
              panL = pan.left;
              panR = pan.right;
            }

            const prevGain = listener.speakerGains.get(dummyKey) ?? 0;
            const nextGain = prevGain + (targetGain - prevGain) * gainAlpha;
            listener.speakerGains.set(
              dummyKey,
              nextGain < SILENCE_CUTOFF_GAIN && targetGain === 0 ? 0 : nextGain,
            );

            if (
              speaker.delayedHasAudio &&
              (prevGain >= SILENCE_CUTOFF_GAIN || nextGain >= SILENCE_CUTOFF_GAIN)
            ) {
              listenerHasAudio = true;
              if (dummy.inCave) anyAudibleSpeakerInCave = true;
              let src = speaker.processedDummyFrame;
              const wantDummyMuffle =
                (dummyOcclusion === "hard" && this.config.wallMuffleEnabled) ||
                dummyOcclusion === "soft";
              if (wantDummyMuffle || listener.wallFilters.has(dummyKey)) {
                let wf = listener.wallFilters.get(dummyKey);
                if (!wf) {
                  wf = makeWallFilter(this.config);
                  listener.wallFilters.set(dummyKey, wf);
                }
                wf.updateParams({
                  wetCutoffHz:
                    dummyOcclusion === "soft"
                      ? SOFT_OCCLUSION_CUTOFF_HZ
                      : this.config.wallMuffleCutoffHz,
                });
                if (wantDummyMuffle || wf.isActive || wf.currentCutoffHz < 17500) {
                  listener.wallScratch.set(src);
                  wf.processBlockInPlace(listener.wallScratch, wantDummyMuffle, FRAME_MS);
                  src = listener.wallScratch;
                }
              }
              const deltaGain = nextGain - prevGain;
              for (let i = 0; i < FRAME_SAMPLES; i++) {
                const g = prevGain + (deltaGain * i) / FRAME_SAMPLES;
                const s = src[i] * g;
                listener.sumLeft[i] += s * panL;
                listener.sumRight[i] += s * panR;
              }
            }
          }

          if (!this.config.selfEchoDebug) continue;
        }

        let targetGain = 0;
        let panL = 1;
        let panR = 1;
        let speakerInCave = false;
        let speakerOcclusion: "clear" | "soft" | "hard" = "clear";

        if (isSelf && this.config.selfEchoDebug) {
          if (listenerPlayer && mcMutedUniqueIds?.has(listenerPlayer.uniqueId)) {
            targetGain = 0;
          } else {
            targetGain = listenerPlayer
              ? clamp(micVolumes?.get(listenerPlayer.uniqueId) ?? 1, 0, 2)
              : 1.0;
          }
          speakerInCave = listenerPlayer?.inCave ?? false;
        } else if (listenerPlayer) {
          const speakerPlayer = resolvePlayer(speaker.userId);
          if (speakerPlayer && speakerPlayer.dimension === listenerPlayer.dimension) {
            const dist = distance3D(listenerPlayer.position, speakerPlayer.position);
            targetGain = computeDistanceGain(
              dist,
              this.config.minDistance,
              this.config.maxDistance,
            );
            if (mcMutedUniqueIds?.has(speakerPlayer.uniqueId)) {
              targetGain = 0;
            } else {
              const micVol = clamp(micVolumes?.get(speakerPlayer.uniqueId) ?? 1, 0, 2);
              const perListenerVol = clamp(
                listenerVolumes?.get(listenerPlayer.uniqueId)?.get(speakerPlayer.uniqueId) ?? 1,
                0,
                2,
              );
              targetGain *= micVol * perListenerVol;
              if (this.config.wallOcclusionEnabled) {
                const key = makePairKey(listenerPlayer.uniqueId, speakerPlayer.uniqueId);
                if (occludedPairs?.has(key)) {
                  speakerOcclusion = "hard";
                  targetGain *= clamp(this.config.wallOcclusionGain, 0, 1);
                } else if (softOccludedPairs?.has(key)) {
                  speakerOcclusion = "soft";
                  targetGain *= SOFT_OCCLUSION_GAIN;
                }
              }
            }
            const pan = computeStereoPan(
              listenerPlayer.position,
              listenerPlayer.yRot,
              speakerPlayer.position,
              this.config.panStrength,
            );
            panL = pan.left;
            panR = pan.right;
            speakerInCave = speakerPlayer.inCave;
          }
        }

        const prevGain = listener.speakerGains.get(speaker.userId) ?? 0;
        const nextGain = prevGain + (targetGain - prevGain) * gainAlpha;
        listener.speakerGains.set(
          speaker.userId,
          nextGain < SILENCE_CUTOFF_GAIN && targetGain === 0 ? 0 : nextGain,
        );

        if (!speaker.hasActiveAudio) continue;
        if (prevGain < SILENCE_CUTOFF_GAIN && nextGain < SILENCE_CUTOFF_GAIN) {
          continue;
        }

        listenerHasAudio = true;
        if (speakerInCave) anyAudibleSpeakerInCave = true;
        let src = speaker.processedFrame;
        const wantSpeakerMuffle =
          (speakerOcclusion === "hard" && this.config.wallMuffleEnabled) ||
          speakerOcclusion === "soft";
        if (wantSpeakerMuffle || listener.wallFilters.has(speaker.userId)) {
          let wf = listener.wallFilters.get(speaker.userId);
          if (!wf) {
            wf = makeWallFilter(this.config);
            listener.wallFilters.set(speaker.userId, wf);
          }
          wf.updateParams({
            wetCutoffHz:
              speakerOcclusion === "soft"
                ? SOFT_OCCLUSION_CUTOFF_HZ
                : this.config.wallMuffleCutoffHz,
          });
          if (wantSpeakerMuffle || wf.isActive || wf.currentCutoffHz < 17500) {
            listener.wallScratch.set(src);
            wf.processBlockInPlace(listener.wallScratch, wantSpeakerMuffle, FRAME_MS);
            src = listener.wallScratch;
          }
        }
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

      // 洞窟リバーブ（どちらか洞窟なら標準、両方洞窟なら強め、forceCaveReverb で常時テスト可能）
      const listenerInCave = listenerPlayer?.inCave ?? false;
      let targetCaveWet = 0;
      if (this.config.forceCaveReverb) {
        targetCaveWet = this.config.caveReverbWet;
      } else if (listenerInCave && anyAudibleSpeakerInCave) {
        targetCaveWet = Math.min(0.8, this.config.caveReverbWet * 1.25);
      } else if (listenerInCave || anyAudibleSpeakerInCave) {
        targetCaveWet = this.config.caveReverbWet;
      }

      const peakWet = listener.reverb.processStereoInPlace(
        listener.sumLeft,
        listener.sumRight,
        targetCaveWet,
        FRAME_MS,
      );

      if (listenerHasAudio) {
        listener.reverbTailFrames = targetCaveWet > 0.01 ? MAX_REVERB_TAIL_FRAMES : 0;
      } else if (listener.reverbTailFrames > 0 && peakWet > 0.001) {
        listener.reverbTailFrames--;
        listenerHasAudio = true;
      } else {
        listener.reverbTailFrames = 0;
      }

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
