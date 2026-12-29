import assert from "node:assert/strict";
import test from "node:test";
import { FRAME_SAMPLES, SAMPLE_RATE } from "../dsp/audio-dsp.js";
import { type ListenerSink, ProximityMixer, SILENCE_OPUS } from "../mixer/proximity-mixer.js";
import { type PlayerState, type VoiceMuteState, makePairKey } from "../types.js";

function makeSine(freqHz: number, amplitude = 0.5): Float32Array {
  const buf = new Float32Array(FRAME_SAMPLES);
  for (let i = 0; i < FRAME_SAMPLES; i++) {
    buf[i] = Math.sin((2 * Math.PI * freqHz * i) / SAMPLE_RATE) * amplitude;
  }
  return buf;
}

function pcmRms(pcm: Buffer): number {
  let sum = 0;
  const count = Math.floor(pcm.length / 2);
  for (let i = 0; i < count; i++) {
    const sample = pcm.readInt16LE(i * 2) / 32768;
    sum += sample * sample;
  }
  return Math.sqrt(sum / Math.max(1, count));
}

function createFakeSink(): ListenerSink & {
  sent: Buffer[];
  encoded: Buffer[];
  speakingEvents: boolean[];
} {
  const sent: Buffer[] = [];
  const encoded: Buffer[] = [];
  const speakingEvents: boolean[] = [];
  return {
    sent,
    encoded,
    speakingEvents,
    encodePcm(pcm: Buffer): Buffer {
      const copy = Buffer.from(pcm);
      encoded.push(copy);
      return copy;
    },
    sendOpusPacket(opus: Buffer): void {
      sent.push(opus);
    },
    setSpeaking(speaking: boolean): void {
      speakingEvents.push(speaking);
    },
  };
}

function makePlayer(
  name: string,
  x: number,
  dimension = 0,
  isUnderwater = false,
  inCave = false,
): PlayerState {
  return {
    uniqueId: `uid-${name}`,
    name,
    position: { x, y: 64, z: 0 },
    yRot: 0,
    dimension,
    isUnderwater,
    inCave,
    updatedAt: 0,
  };
}

test("ProximityMixer attenuates by distance and isolates dimensions", () => {
  const links = new Map([
    ["u1", "Alice"],
    ["u2", "Bob"],
  ]);
  const mutes = new Map<string, VoiceMuteState>();
  const mixer = new ProximityMixer(
    () => ({ players: [], links, muteStates: mutes }),
    { gainSmoothMs: 1 },
  );

  const bobSink = createFakeSink();
  mixer.registerListener("u2", bobSink);

  // 近い距離 (2m)
  const nearPlayers = [makePlayer("Alice", 0), makePlayer("Bob", 2)];
  for (let i = 0; i < 6; i++) {
    mixer.pushSpeakerFrame("u1", makeSine(440));
    mixer.mixSingleTick(nearPlayers, links, mutes);
  }
  const nearRms = pcmRms(bobSink.encoded.at(-1)!);

  // 遠い距離 (12m)
  const farPlayers = [makePlayer("Alice", 0), makePlayer("Bob", 12)];
  for (let i = 0; i < 6; i++) {
    mixer.pushSpeakerFrame("u1", makeSine(440));
    mixer.mixSingleTick(farPlayers, links, mutes);
  }
  const farRms = pcmRms(bobSink.encoded.at(-1)!);
  assert.ok(nearRms > farRms * 2, `expected near (${nearRms}) > 2 * far (${farRms})`);

  // 別ディメンション（無音になり 5 回後に setSpeaking(false)）
  const splitPlayers = [makePlayer("Alice", 0, 0), makePlayer("Bob", 2, 1)];
  bobSink.sent.length = 0;
  for (let i = 0; i < 12; i++) {
    mixer.pushSpeakerFrame("u1", makeSine(440));
    mixer.mixSingleTick(splitPlayers, links, mutes);
  }
  assert.ok(bobSink.sent.some((buf) => buf.equals(SILENCE_OPUS)));
  assert.equal(bobSink.speakingEvents.at(-1), false);
});

test("ProximityMixer skips deafened listeners and supports selfEchoDebug", () => {
  const links = new Map([["u1", "Alice"]]);
  const mutes = new Map<string, VoiceMuteState>();
  const mixer = new ProximityMixer(
    () => ({ players: [], links, muteStates: mutes }),
    { selfEchoDebug: true, gainSmoothMs: 1 },
  );

  const sink = createFakeSink();
  mixer.registerListener("u1", sink);

  for (let i = 0; i < 4; i++) {
    mixer.pushSpeakerFrame("u1", makeSine(440));
    mixer.mixSingleTick([makePlayer("Alice", 0)], links, mutes);
  }
  assert.ok(sink.encoded.length > 0);
  const countBeforeDeaf = sink.encoded.length;

  mutes.set("u1", {
    selfMute: false,
    selfDeaf: true,
    serverMute: false,
    serverDeaf: false,
  });
  for (let i = 0; i < 3; i++) {
    mixer.pushSpeakerFrame("u1", makeSine(440));
    mixer.mixSingleTick([makePlayer("Alice", 0)], links, mutes);
  }
  assert.equal(sink.encoded.length, countBeforeDeaf);
});

test("ProximityMixer muffles high frequencies when speaker or listener is underwater", () => {
  const links = new Map([
    ["u1", "Alice"],
    ["u2", "Bob"],
  ]);
  const mutes = new Map<string, VoiceMuteState>();

  const runScenario = (speakerUw: boolean, listenerUw: boolean): number => {
    const mixer = new ProximityMixer(
      () => ({ players: [], links, muteStates: mutes }),
      {
        gainSmoothMs: 1,
        underwaterHysteresisMs: 0,
        filterSmoothMs: 1,
      },
    );
    const bobSink = createFakeSink();
    mixer.registerListener("u2", bobSink);
    const players = [
      makePlayer("Alice", 0, 0, speakerUw),
      makePlayer("Bob", 2, 0, listenerUw),
    ];
    for (let i = 0; i < 20; i++) {
      mixer.pushSpeakerFrame("u1", makeSine(4000));
      mixer.mixSingleTick(players, links, mutes);
    }
    return pcmRms(bobSink.encoded.at(-1)!);
  };

  const dryRms = runScenario(false, false);
  const speakerUwRms = runScenario(true, false);
  const bothUwRms = runScenario(true, true);

  assert.ok(speakerUwRms < dryRms * 0.25, `expected speakerUw (${speakerUwRms}) << dry (${dryRms})`);
  assert.ok(bothUwRms < speakerUwRms * 0.5, `expected bothUw (${bothUwRms}) < speakerUw (${speakerUwRms})`);
});

test("ProximityMixer plays delayed self voice from dummy armor stand with pan & cave tail", () => {
  const links = new Map([["u1", "Alice"]]);
  const mutes = new Map<string, VoiceMuteState>();
  const mixer = new ProximityMixer(
    () => ({ players: [], links, muteStates: mutes, dummy: null }),
    {
      dummySpeakerMode: true,
      dummyEchoDelayMs: 60, // 3フレーム遅延
      gainSmoothMs: 1,
      caveReverbWet: 0.5,
      forceCaveReverb: false,
    },
  );
  const sink = createFakeSink();
  mixer.registerListener("u1", sink);

  const player = makePlayer("Alice", 0, 0, false, false);
  // 防具立てを右方向 (-X) に配置・洞窟内扱い
  const dummyRightCave = {
    uniqueId: "dummy-1",
    name: "VC_TEST",
    position: { x: -5, y: 64, z: 0 },
    dimension: 0,
    isUnderwater: false,
    inCave: true,
    updatedAt: 0,
  };

  for (let i = 0; i < 10; i++) {
    mixer.pushSpeakerFrame("u1", makeSine(440));
    mixer.mixSingleTick([player], links, mutes, dummyRightCave);
  }
  assert.ok(sink.encoded.length > 0);
  const lastPcm = sink.encoded.at(-1)!;
  let sumL = 0;
  let sumR = 0;
  for (let i = 0; i < FRAME_SAMPLES; i++) {
    sumL += Math.abs(lastPcm.readInt16LE(i * 4));
    sumR += Math.abs(lastPcm.readInt16LE(i * 4 + 2));
  }
  assert.ok(sumR > sumL, `expected right (${sumR}) > left (${sumL}) for armor stand on right`);

  // 発話停止後も洞窟リバーブの残響テールが続くこと
  const countAfterSpeech = sink.encoded.length;
  for (let i = 0; i < 10; i++) {
    mixer.mixSingleTick([player], links, mutes, dummyRightCave);
  }
  assert.ok(sink.encoded.length > countAfterSpeech);
});

test("ProximityMixer silences or attenuates occluded pairs when wallOcclusionEnabled is true", () => {
  const links = new Map([
    ["u1", "Alice"],
    ["u2", "Bob"],
  ]);
  const mutes = new Map<string, VoiceMuteState>();
  const players = [makePlayer("Alice", 0), makePlayer("Bob", 2)];
  const occluded = new Set([makePairKey("uid-Alice", "uid-Bob")]);

  // デフォルト (wallOcclusionGain: 0) では無音になる
  const mixerSilent = new ProximityMixer(
    () => ({ players, links, muteStates: mutes, occludedPairs: occluded }),
    { gainSmoothMs: 1, wallOcclusionEnabled: true, wallOcclusionGain: 0 },
  );
  const sinkSilent = createFakeSink();
  mixerSilent.registerListener("u2", sinkSilent);
  for (let i = 0; i < 6; i++) {
    mixerSilent.pushSpeakerFrame("u1", makeSine(440));
    mixerSilent.mixSingleTick(players, links, mutes, null, occluded);
  }
  assert.equal(sinkSilent.encoded.length, 0);

  // wallOcclusionGain: 0.25 の場合は減衰して聞こえる
  const mixerMuffled = new ProximityMixer(
    () => ({ players, links, muteStates: mutes, occludedPairs: occluded }),
    { gainSmoothMs: 1, wallOcclusionEnabled: true, wallOcclusionGain: 0.25 },
  );
  const sinkMuffled = createFakeSink();
  mixerMuffled.registerListener("u2", sinkMuffled);
  for (let i = 0; i < 6; i++) {
    mixerMuffled.pushSpeakerFrame("u1", makeSine(440));
    mixerMuffled.mixSingleTick(players, links, mutes, null, occluded);
  }
  const muffledRms = pcmRms(sinkMuffled.encoded.at(-1)!);

  const mixerOpen = new ProximityMixer(
    () => ({ players, links, muteStates: mutes }),
    { gainSmoothMs: 1, wallOcclusionEnabled: false },
  );
  const sinkOpen = createFakeSink();
  mixerOpen.registerListener("u2", sinkOpen);
  for (let i = 0; i < 6; i++) {
    mixerOpen.pushSpeakerFrame("u1", makeSine(440));
    mixerOpen.mixSingleTick(players, links, mutes, null, occluded);
  }
  const openRms = pcmRms(sinkOpen.encoded.at(-1)!);
  assert.ok(muffledRms < openRms * 0.4, `expected muffled (${muffledRms}) < 0.4 * open (${openRms})`);
});

test("ProximityMixer muffles high frequencies through walls when wallMuffleEnabled is true", () => {
  const links = new Map([
    ["u1", "Alice"],
    ["u2", "Bob"],
  ]);
  const mutes = new Map<string, VoiceMuteState>();
  const players = [makePlayer("Alice", 0), makePlayer("Bob", 2)];
  const occluded = new Set([makePairKey("uid-Alice", "uid-Bob")]);

  const runWall = (muffle: boolean): number => {
    const mixer = new ProximityMixer(
      () => ({ players, links, muteStates: mutes, occludedPairs: occluded }),
      {
        gainSmoothMs: 1,
        filterSmoothMs: 1,
        wallOcclusionEnabled: true,
        wallOcclusionGain: 0.5,
        wallMuffleEnabled: muffle,
        wallMuffleCutoffHz: 500,
      },
    );
    const sink = createFakeSink();
    mixer.registerListener("u2", sink);
    for (let i = 0; i < 20; i++) {
      mixer.pushSpeakerFrame("u1", makeSine(4000));
      mixer.mixSingleTick(players, links, mutes, null, occluded);
    }
    return pcmRms(sink.encoded.at(-1)!);
  };

  const clearRms = runWall(false);
  const muffledRms = runWall(true);
  assert.ok(muffledRms < clearRms * 0.25, `expected wallMuffle (${muffledRms}) << unmuffled (${clearRms})`);
});

test("ProximityMixer applies softer attenuation and light low-pass for diffraction (soft) pairs", () => {
  const links = new Map([
    ["u1", "Alice"],
    ["u2", "Bob"],
  ]);
  const mutes = new Map<string, VoiceMuteState>();
  const players = [makePlayer("Alice", 0), makePlayer("Bob", 2)];
  const soft = new Set([makePairKey("uid-Alice", "uid-Bob")]);
  const hard = new Set([makePairKey("uid-Alice", "uid-Bob")]);

  const run = (
    occludedPairs: ReadonlySet<string> | undefined,
    softPairs: ReadonlySet<string> | undefined,
    freqHz: number,
  ): number => {
    const mixer = new ProximityMixer(
      () => ({
        players,
        links,
        muteStates: mutes,
        occludedPairs,
        softOccludedPairs: softPairs,
      }),
      {
        gainSmoothMs: 1,
        filterSmoothMs: 1,
        wallOcclusionEnabled: true,
        wallOcclusionGain: 0.2,
        wallMuffleEnabled: true,
        wallMuffleCutoffHz: 500,
      },
    );
    const sink = createFakeSink();
    mixer.registerListener("u2", sink);
    for (let i = 0; i < 20; i++) {
      mixer.pushSpeakerFrame("u1", makeSine(freqHz));
      mixer.mixSingleTick(players, links, mutes, null, occludedPairs, softPairs);
    }
    return pcmRms(sink.encoded.at(-1)!);
  };

  const clearLow = run(undefined, undefined, 400);
  const softLow = run(undefined, soft, 400);
  const hardLow = run(hard, undefined, 400);
  assert.ok(softLow < clearLow && softLow > hardLow, `expected clear (${clearLow}) > soft (${softLow}) > hard (${hardLow})`);

  const softHigh = run(undefined, soft, 4000);
  assert.ok(softHigh < softLow * 0.6, `expected soft 4kHz (${softHigh}) < 0.6 * soft 400Hz (${softLow})`);
});

test("ProximityMixer applies in-game mute, speaker mic volume, and per-player listener volume", () => {
  const links = new Map([
    ["u1", "Alice"],
    ["u2", "Bob"],
  ]);
  const mutes = new Map<string, VoiceMuteState>();
  const players = [makePlayer("Alice", 0), makePlayer("Bob", 2)];

  const run = (
    mcMuted?: ReadonlySet<string>,
    micVols?: ReadonlyMap<string, number>,
    listenerVols?: ReadonlyMap<string, ReadonlyMap<string, number>>,
  ): number => {
    const mixer = new ProximityMixer(
      () => ({ players, links, muteStates: mutes }),
      { gainSmoothMs: 1, wallOcclusionEnabled: false },
    );
    const sink = createFakeSink();
    mixer.registerListener("u2", sink);
    for (let i = 0; i < 6; i++) {
      mixer.pushSpeakerFrame("u1", makeSine(440));
      mixer.mixSingleTick(players, links, mutes, null, undefined, undefined, mcMuted, micVols, listenerVols);
    }
    return sink.encoded.length > 0 ? pcmRms(sink.encoded.at(-1)!) : 0;
  };

  const baseRms = run();
  const mutedRms = run(new Set(["uid-Alice"]));
  const quietMicRms = run(undefined, new Map([["uid-Alice", 0.5]]));
  const quietListenerRms = run(
    undefined,
    undefined,
    new Map([["uid-Bob", new Map([["uid-Alice", 0.5]])]]),
  );

  assert.equal(mutedRms, 0);
  assert.ok(quietMicRms < baseRms * 0.65 && quietMicRms > baseRms * 0.35);
  assert.ok(quietListenerRms < baseRms * 0.65 && quietListenerRms > baseRms * 0.35);
});

test("ProximityMixer enforces in-game mute and mic volume in dummySpeakerMode", () => {
  const links = new Map([["u1", "Alice"]]);
  const mutes = new Map<string, VoiceMuteState>();
  const players = [makePlayer("Alice", 0)];
  const dummy = {
    uniqueId: "uid-dummy",
    name: "VC_TEST",
    position: { x: 4, y: 64, z: 0 },
    dimension: 0,
    isUnderwater: false,
    inCave: false,
    updatedAt: 0,
  };

  const runDummy = (
    mcMuted?: ReadonlySet<string>,
    micVols?: ReadonlyMap<string, number>,
  ): number => {
    const mixer = new ProximityMixer(
      () => ({ players, links, muteStates: mutes, dummy }),
      {
        gainSmoothMs: 1,
        dummySpeakerMode: true,
        dummyEchoDelayMs: 40,
        wallOcclusionEnabled: false,
      },
    );
    const sink = createFakeSink();
    mixer.registerListener("u1", sink);
    for (let i = 0; i < 12; i++) {
      mixer.pushSpeakerFrame("u1", makeSine(440));
      mixer.mixSingleTick(players, links, mutes, dummy, undefined, undefined, mcMuted, micVols);
    }
    return sink.encoded.length > 0 ? pcmRms(sink.encoded.at(-1)!) : 0;
  };

  const baseRms = runDummy();
  const mutedRms = runDummy(new Set(["uid-Alice"]));
  const quietMicRms = runDummy(undefined, new Map([["uid-Alice", 0.5]]));

  assert.ok(baseRms > 0.01);
  assert.equal(mutedRms, 0);
  assert.ok(quietMicRms < baseRms * 0.65 && quietMicRms > baseRms * 0.35);
});
