import type { Vec3 } from "../types.js";

export const SAMPLE_RATE = 48000;
export const FRAME_SAMPLES = 960; // 20ms @ 48kHz
export const FRAME_MS = 20;

export function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * 距離減衰カーブ:
 * - d <= minDist: 1.0
 * - d >= maxDist: 0.0
 * - 中間: (minDist / d) * cos^2(t * PI / 2), 0.6 * maxDist 以降を滑らかに 0 へ落とす
 */
export function computeDistanceGain(
  distance: number,
  minDist = 3,
  maxDist = 24,
): number {
  if (distance <= minDist) return 1.0;
  if (distance >= maxDist) return 0.0;

  const base = minDist / distance;
  const fadeStart = 0.6 * maxDist;
  if (distance <= fadeStart) {
    return base;
  }
  const t = clamp((distance - fadeStart) / (maxDist - fadeStart), 0, 1);
  const cosVal = Math.cos(t * Math.PI * 0.5);
  return base * cosVal * cosVal;
}

/**
 * Bedrock の yRot (度数法) から左右等パワーパンを計算する。
 * 正面 (pan = 0) のとき { left: 1, right: 1 } を維持するため √2 で正規化。
 */
export function computeStereoPan(
  listenerPos: Vec3,
  listenerYawDeg: number,
  speakerPos: Vec3,
  maxPan = 0.85,
): { left: number; right: number } {
  const dx = speakerPos.x - listenerPos.x;
  const dz = speakerPos.z - listenerPos.z;
  const h = Math.hypot(dx, dz);
  if (h < 1e-6) {
    return { left: 1, right: 1 };
  }

  const psi = (listenerYawDeg * Math.PI) / 180;
  // Bedrock yaw: forward = (-sin ψ, cos ψ), right = (-cos ψ, -sin ψ)
  const fx = -Math.sin(psi);
  const fz = Math.cos(psi);
  const rx = -Math.cos(psi);
  const rz = -Math.sin(psi);
  const dotRight = (dx * rx + dz * rz) / h;
  const dotForward = (dx * fx + dz * fz) / h;
  const pan = clamp(dotRight * Math.min(1, h) * maxPan, -maxPan, maxPan);
  const gains = panToStereoGains(pan);

  // 真後ろにいる時はわずかに音量を下げて前後感をつける（正面=1.0、真後ろ=0.85）
  const backShadow = dotForward < 0 ? 1 + 0.15 * dotForward : 1.0;
  return {
    left: gains.left * backShadow,
    right: gains.right * backShadow,
  };
}

export function panToStereoGains(pan: number): { left: number; right: number } {
  const clamped = clamp(pan, -1, 1);
  const angle = ((clamped + 1) * Math.PI) / 4;
  return {
    left: Math.cos(angle) * Math.SQRT2,
    right: Math.sin(angle) * Math.SQRT2,
  };
}

/**
 * 水中こもり音用 2次 RBJ Biquad ローパスフィルタ。
 * - 150ms ヒステリシスで水面のパタパタ切替を防止
 * - log(cutoffHz) と補正ゲインを 32 サンプル単位で滑らかにランプしてクリック音を防止
 */
export class UnderwaterFilter {
  private readonly sampleRate: number;
  private readonly dryCutoffHz: number;
  private wetCutoffHz: number;
  private q: number;
  private wetGainLinear: number;
  private hysteresisMs: number;
  private smoothTauMs: number;

  private active = false;
  private pendingState = false;
  private pendingMs = 0;

  private logFc: number;
  private currentGain: number = 1.0;

  // Biquad coefficients & DF2T state
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private z1 = 0;
  private z2 = 0;

  constructor(options?: {
    sampleRate?: number;
    dryCutoffHz?: number;
    wetCutoffHz?: number;
    q?: number;
    wetGainDb?: number;
    hysteresisMs?: number;
    smoothTauMs?: number;
  }) {
    this.sampleRate = options?.sampleRate ?? SAMPLE_RATE;
    this.dryCutoffHz = options?.dryCutoffHz ?? 18000;
    this.wetCutoffHz = options?.wetCutoffHz ?? 500;
    this.q = options?.q ?? 0.707;
    const wetGainDb = options?.wetGainDb ?? 0;
    this.wetGainLinear = Math.pow(10, wetGainDb / 20);
    this.hysteresisMs = options?.hysteresisMs ?? 150;
    this.smoothTauMs = options?.smoothTauMs ?? 80;
    this.logFc = Math.log(this.dryCutoffHz);
    this.updateCoefficients(this.dryCutoffHz);
  }

  updateParams(params: {
    wetCutoffHz?: number;
    q?: number;
    wetGainDb?: number;
    hysteresisMs?: number;
    smoothTauMs?: number;
  }): void {
    if (params.wetCutoffHz !== undefined) this.wetCutoffHz = params.wetCutoffHz;
    if (params.q !== undefined) this.q = params.q;
    if (params.wetGainDb !== undefined) {
      this.wetGainLinear = Math.pow(10, params.wetGainDb / 20);
    }
    if (params.hysteresisMs !== undefined) this.hysteresisMs = params.hysteresisMs;
    if (params.smoothTauMs !== undefined) this.smoothTauMs = params.smoothTauMs;
  }

  get isActive(): boolean {
    return this.active;
  }

  get currentCutoffHz(): number {
    return Math.exp(this.logFc);
  }

  private updateCoefficients(fc: number): void {
    const safeFc = clamp(fc, 80, this.sampleRate * 0.45);
    const omega = (2 * Math.PI * safeFc) / this.sampleRate;
    const cosW = Math.cos(omega);
    const sinW = Math.sin(omega);
    const alpha = sinW / (2 * this.q);
    const a0 = 1 + alpha;
    this.b0 = (1 - cosW) / 2 / a0;
    this.b1 = (1 - cosW) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cosW) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  private advanceHysteresis(rawUnderwater: boolean, dtMs: number): void {
    if (rawUnderwater === this.active) {
      this.pendingState = this.active;
      this.pendingMs = 0;
      return;
    }
    if (rawUnderwater !== this.pendingState) {
      this.pendingState = rawUnderwater;
      this.pendingMs = dtMs;
    } else {
      this.pendingMs += dtMs;
    }
    if (this.pendingMs >= this.hysteresisMs) {
      this.active = rawUnderwater;
      this.pendingMs = 0;
    }
  }

  processBlockInPlace(
    mono: Float32Array,
    rawUnderwater: boolean,
    dtMs: number = FRAME_MS,
  ): void {
    this.advanceHysteresis(rawUnderwater, dtMs);

    const targetLogFc = Math.log(this.active ? this.wetCutoffHz : this.dryCutoffHz);
    const targetGain = this.active ? this.wetGainLinear : 1.0;

    const subBlock = 32;
    const subBlockMs = (subBlock / this.sampleRate) * 1000;
    const alpha = 1 - Math.exp(-subBlockMs / Math.max(1, this.smoothTauMs));

    for (let i = 0; i < mono.length; i += subBlock) {
      this.logFc += (targetLogFc - this.logFc) * alpha;
      this.currentGain += (targetGain - this.currentGain) * alpha;
      this.updateCoefficients(Math.exp(this.logFc));

      const end = Math.min(i + subBlock, mono.length);
      for (let j = i; j < end; j++) {
        const x = mono[j] * this.currentGain;
        const y = this.b0 * x + this.z1;
        this.z1 = this.b1 * x - this.a1 * y + this.z2;
        this.z2 = this.b2 * x - this.a2 * y;
        mono[j] = y;
      }
    }
  }
}

/**
 * 複数人発話時の音割れ防止:
 * ピークリミッター (-2.5 dBFS ≈ 0.750) → ソフトクリップ (0.85 超過分を tanh で圧縮)
 */
export class LimiterSoftClip {
  private readonly threshold: number;
  private readonly attackCoeff: number;
  private readonly releaseCoeff: number;
  private readonly clipStart: number;
  private envelope = 0;

  constructor(options?: {
    sampleRate?: number;
    thresholdDb?: number;
    attackMs?: number;
    releaseMs?: number;
    clipStart?: number;
  }) {
    const sampleRate = options?.sampleRate ?? SAMPLE_RATE;
    const thresholdDb = options?.thresholdDb ?? -2.5;
    this.threshold = Math.pow(10, thresholdDb / 20);
    const attackMs = options?.attackMs ?? 1;
    const releaseMs = options?.releaseMs ?? 100;
    this.attackCoeff = Math.exp(-1 / ((attackMs / 1000) * sampleRate));
    this.releaseCoeff = Math.exp(-1 / ((releaseMs / 1000) * sampleRate));
    this.clipStart = options?.clipStart ?? 0.85;
  }

  private softClip(x: number): number {
    const abs = Math.abs(x);
    if (abs <= this.clipStart) return x;
    const headroom = 1 - this.clipStart;
    const compressed =
      this.clipStart + headroom * Math.tanh((abs - this.clipStart) / headroom);
    return x < 0 ? -compressed : compressed;
  }

  processStereoInPlace(left: Float32Array, right: Float32Array): void {
    const len = Math.min(left.length, right.length);
    for (let i = 0; i < len; i++) {
      const peak = Math.max(Math.abs(left[i]), Math.abs(right[i]));
      const coeff = peak > this.envelope ? this.attackCoeff : this.releaseCoeff;
      this.envelope = coeff * this.envelope + (1 - coeff) * peak;

      const gain =
        this.envelope > this.threshold ? this.threshold / this.envelope : 1.0;

      left[i] = this.softClip(left[i] * gain);
      right[i] = this.softClip(right[i] * gain);
    }
  }
}

class DampedComb {
  private readonly buffer: Float32Array;
  private idx = 0;
  private filterStore = 0;

  constructor(
    length: number,
    private readonly feedback: number,
    private readonly damping: number,
  ) {
    this.buffer = new Float32Array(length);
  }

  process(input: number): number {
    const out = this.buffer[this.idx];
    this.filterStore = out * (1 - this.damping) + this.filterStore * this.damping;
    this.buffer[this.idx] = input + this.filterStore * this.feedback;
    this.idx++;
    if (this.idx >= this.buffer.length) this.idx = 0;
    return out;
  }
}

class AllPassFilter {
  private readonly buffer: Float32Array;
  private idx = 0;

  constructor(
    length: number,
    private readonly feedback: number,
  ) {
    this.buffer = new Float32Array(length);
  }

  process(input: number): number {
    const bufOut = this.buffer[this.idx];
    const out = -input + bufOut;
    this.buffer[this.idx] = input + bufOut * this.feedback;
    this.idx++;
    if (this.idx >= this.buffer.length) this.idx = 0;
    return out;
  }
}

/**
 * 洞窟の反響（残響・エコー）を再現するステレオ Schroeder/Freeverb リバーブ。
 * ゼロアロケーション・300ms スムーズ wet ランプで切替時のノイズを防止する。
 */
export class CaveReverb {
  private readonly combsL: DampedComb[];
  private readonly combsR: DampedComb[];
  private readonly allpassL: AllPassFilter[];
  private readonly allpassR: AllPassFilter[];
  private readonly smoothTauMs: number;
  private currentWet = 0;

  constructor(options?: {
    feedback?: number;
    damping?: number;
    smoothTauMs?: number;
  }) {
    const fb = options?.feedback ?? 0.82;
    const damp = options?.damping ?? 0.35;
    this.smoothTauMs = options?.smoothTauMs ?? 300;

    this.combsL = [1557, 1617, 1491, 1422].map((n) => new DampedComb(n, fb, damp));
    this.combsR = [1580, 1640, 1514, 1445].map((n) => new DampedComb(n, fb, damp));
    this.allpassL = [225, 556].map((n) => new AllPassFilter(n, 0.5));
    this.allpassR = [248, 579].map((n) => new AllPassFilter(n, 0.5));
  }

  get wetLevel(): number {
    return this.currentWet;
  }

  /**
   * ステレオバッファをその場でリバーブ加工し、出力された残響成分のピーク振幅を返す。
   */
  processStereoInPlace(
    left: Float32Array,
    right: Float32Array,
    targetWet: number,
    dtMs: number = FRAME_MS,
  ): number {
    const clampedTarget = clamp(targetWet, 0, 0.8);
    const alpha = 1 - Math.exp(-dtMs / Math.max(1, this.smoothTauMs));
    const startWet = this.currentWet;
    const endWet = startWet + (clampedTarget - startWet) * alpha;
    this.currentWet = endWet < 0.0005 && clampedTarget === 0 ? 0 : endWet;

    const len = Math.min(left.length, right.length);
    let peakWet = 0;

    for (let i = 0; i < len; i++) {
      const wet = startWet + ((this.currentWet - startWet) * i) / len;
      const monoIn = (left[i] + right[i]) * 0.5 * 0.25;

      let outL = 0;
      let outR = 0;
      for (let c = 0; c < this.combsL.length; c++) {
        outL += this.combsL[c].process(monoIn);
        outR += this.combsR[c].process(monoIn);
      }
      for (let a = 0; a < this.allpassL.length; a++) {
        outL = this.allpassL[a].process(outL);
        outR = this.allpassR[a].process(outR);
      }

      const wetL = outL * wet;
      const wetR = outR * wet;
      const absWet = Math.max(Math.abs(wetL), Math.abs(wetR));
      if (absWet > peakWet) peakWet = absWet;

      const dry = 1 - wet * 0.25;
      left[i] = left[i] * dry + wetL;
      right[i] = right[i] * dry + wetR;
    }

    return peakWet;
  }
}

export function pcm16StereoToMonoFloat(pcm: Buffer, out: Float32Array): number {
  const frames = Math.min(out.length, Math.floor(pcm.length / 4));
  for (let i = 0; i < frames; i++) {
    const l = pcm.readInt16LE(i * 4) / 32768;
    const r = pcm.readInt16LE(i * 4 + 2) / 32768;
    out[i] = (l + r) * 0.5;
  }
  for (let i = frames; i < out.length; i++) {
    out[i] = 0;
  }
  return frames;
}

export function stereoFloatToPcm16Buffer(
  left: Float32Array,
  right: Float32Array,
  out: Buffer,
): void {
  const frames = Math.min(left.length, right.length, Math.floor(out.length / 4));
  for (let i = 0; i < frames; i++) {
    const l = clamp(left[i], -1, 1);
    const r = clamp(right[i], -1, 1);
    out.writeInt16LE(Math.round(l * 32767), i * 4);
    out.writeInt16LE(Math.round(r * 32767), i * 4 + 2);
  }
}
