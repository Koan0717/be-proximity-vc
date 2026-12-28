import assert from "node:assert/strict";
import test from "node:test";
import {
  CaveReverb,
  FRAME_SAMPLES,
  LimiterSoftClip,
  SAMPLE_RATE,
  UnderwaterFilter,
  computeDistanceGain,
  computeStereoPan,
} from "../dsp/audio-dsp.js";

function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / buf.length);
}

function makeSine(freqHz: number, length: number, amplitude = 0.5): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = Math.sin((2 * Math.PI * freqHz * i) / SAMPLE_RATE) * amplitude;
  }
  return out;
}

test("computeDistanceGain matches boundaries and decays monotonically", () => {
  assert.equal(computeDistanceGain(0), 1);
  assert.equal(computeDistanceGain(3), 1);
  assert.equal(computeDistanceGain(24), 0);
  assert.equal(computeDistanceGain(40), 0);

  const g6 = computeDistanceGain(6);
  const g12 = computeDistanceGain(12);
  const g18 = computeDistanceGain(18);
  assert.ok(g6 > g12 && g12 > g18 && g18 > 0);
});

test("computeStereoPan handles center, left, right, and zero distance", () => {
  const origin = { x: 0, y: 64, z: 0 };
  // 重なっている場合も NaN にならない
  assert.deepEqual(computeStereoPan(origin, 0, origin), { left: 1, right: 1 });

  // yaw = 0 は +Z 方向向き → right = (-1, 0) なので -X 側が右に聞こえる
  const rightSpeaker = computeStereoPan(origin, 0, { x: -5, y: 64, z: 0 });
  assert.ok(rightSpeaker.right > rightSpeaker.left);

  const leftSpeaker = computeStereoPan(origin, 0, { x: 5, y: 64, z: 0 });
  assert.ok(leftSpeaker.left > leftSpeaker.right);

  const frontSpeaker = computeStereoPan(origin, 0, { x: 0, y: 64, z: 5 });
  assert.ok(Math.abs(frontSpeaker.left - 1) < 1e-6);
  assert.ok(Math.abs(frontSpeaker.right - 1) < 1e-6);
});

test("UnderwaterFilter enforces hysteresis and muffles high frequencies", () => {
  const filter = new UnderwaterFilter({ hysteresisMs: 150 });
  const frame = new Float32Array(FRAME_SAMPLES);

  // 150ms 未満の一瞬の水没は無視する
  for (let i = 0; i < 6; i++) {
    frame.fill(0);
    filter.processBlockInPlace(frame, true, 20);
  }
  assert.equal(filter.isActive, false);

  // 合計 160ms 経過で ON
  frame.fill(0);
  filter.processBlockInPlace(frame, true, 40);
  assert.equal(filter.isActive, true);

  // 十分ランプさせてから 200Hz と 4000Hz の減衰比を比較
  const warm = new Float32Array(FRAME_SAMPLES);
  for (let i = 0; i < 30; i++) {
    warm.fill(0);
    filter.processBlockInPlace(warm, true, 20);
  }

  const low = makeSine(200, FRAME_SAMPLES * 4);
  const lowBefore = rms(low);
  const filterLow = new UnderwaterFilter({ hysteresisMs: 0, smoothTauMs: 1 });
  for (let i = 0; i < 30; i++) {
    const tmp = makeSine(200, FRAME_SAMPLES);
    filterLow.processBlockInPlace(tmp, true, 20);
  }
  const lowTest = makeSine(200, FRAME_SAMPLES);
  filterLow.processBlockInPlace(lowTest, true, 20);
  const lowRatio = rms(lowTest) / (lowBefore || 1);

  const highBefore = rms(makeSine(4000, FRAME_SAMPLES));
  const filterHigh = new UnderwaterFilter({ hysteresisMs: 0, smoothTauMs: 1 });
  for (let i = 0; i < 30; i++) {
    const tmp = makeSine(4000, FRAME_SAMPLES);
    filterHigh.processBlockInPlace(tmp, true, 20);
  }
  const highTest = makeSine(4000, FRAME_SAMPLES);
  filterHigh.processBlockInPlace(highTest, true, 20);
  const highRatio = rms(highTest) / highBefore;

  assert.ok(highRatio < lowRatio * 0.25, `expected high (${highRatio}) << low (${lowRatio})`);
});

test("computeStereoPan applies subtle front/back head-shadow attenuation", () => {
  const origin = { x: 0, y: 64, z: 0 };
  const front = computeStereoPan(origin, 0, { x: 0, y: 64, z: 6 });
  const back = computeStereoPan(origin, 0, { x: 0, y: 64, z: -6 });
  assert.ok(front.left > back.left);
  assert.ok(Math.abs(back.left - 0.85) < 0.01);
});

test("CaveReverb produces audible tail after impulse stops", () => {
  const reverb = new CaveReverb({ smoothTauMs: 1 });
  const left = makeSine(440, FRAME_SAMPLES, 0.8);
  const right = makeSine(440, FRAME_SAMPLES, 0.8);
  reverb.processStereoInPlace(left, right, 0.5, 20);

  let tailPeak = 0;
  for (let i = 0; i < 8; i++) {
    const sl = new Float32Array(FRAME_SAMPLES);
    const sr = new Float32Array(FRAME_SAMPLES);
    const peak = reverb.processStereoInPlace(sl, sr, 0.5, 20);
    if (peak > tailPeak) tailPeak = peak;
  }
  assert.ok(tailPeak > 0.02, `expected reverb tail > 0.02, got ${tailPeak}`);
});

test("LimiterSoftClip keeps hot signals strictly within [-1, 1]", () => {
  const limiter = new LimiterSoftClip();
  const left = new Float32Array(FRAME_SAMPLES).fill(4.0);
  const right = new Float32Array(FRAME_SAMPLES).fill(-4.0);
  limiter.processStereoInPlace(left, right);

  for (let i = 0; i < FRAME_SAMPLES; i++) {
    assert.ok(left[i] <= 1 && left[i] >= -1);
    assert.ok(right[i] <= 1 && right[i] >= -1);
  }
});
