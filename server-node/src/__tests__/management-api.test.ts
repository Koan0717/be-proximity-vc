import assert from "node:assert/strict";
import test from "node:test";
import { ManagementApiServer } from "../api/management-api.js";
import { DEFAULT_MIXER_CONFIG, type RuntimeConfig } from "../types.js";

test("ManagementApiServer enforces auth, validates config, and manages links", async () => {
  let config: RuntimeConfig = { ...DEFAULT_MIXER_CONFIG, selfEchoDebug: false };
  const links: Record<string, string> = {};
  let shutdownCalled = false;

  const api = new ManagementApiServer({
    host: "127.0.0.1",
    port: 0,
    authToken: "secret-test-key",
    getSnapshot: () => ({
      engine: "node",
      mcConnected: true,
      players: [],
      dummy: null,
      slots: [],
      links: { ...links },
      muteStates: {},
      config: { ...config },
      stats: { tickCount: 10, activeSpeakers: 0, activeListeners: 0, encodeErrors: 0 },
      updatedAt: 1,
    }),
    updateConfig: (patch) => {
      config = { ...config, ...patch };
      return { ...config };
    },
    setLink: async (id, mcName) => {
      links[id] = mcName;
    },
    deleteLink: async (id) => {
      const exists = id in links;
      delete links[id];
      return exists;
    },
    spawnDummy: async (name) => name ?? "Steve",
    clearDummy: async () => undefined,
    requestShutdown: async () => {
      shutdownCalled = true;
    },
  });

  await api.start();
  const base = `http://127.0.0.1:${api.port}`;
  const authHeaders = {
    Authorization: "Bearer secret-test-key",
    "Content-Type": "application/json",
  };

  try {
    // health は認証なしでも応答
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, engine: "node" });

    // status は認証必須
    const unauth = await fetch(`${base}/api/status`);
    assert.equal(unauth.status, 401);

    const status = await fetch(`${base}/api/status`, { headers: authHeaders });
    assert.equal(status.status, 200);
    const snap = (await status.json()) as { engine: string; mcConnected: boolean };
    assert.equal(snap.engine, "node");
    assert.equal(snap.mcConnected, true);

    // 不正な config は 400
    const badCfg = await fetch(`${base}/api/config`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ minDistance: 20, maxDistance: 10 }),
    });
    assert.equal(badCfg.status, 400);

    // 正常な config 更新
    const okCfg = await fetch(`${base}/api/config`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ minDistance: 4, maxDistance: 30, underwaterCutoffHz: 750 }),
    });
    assert.equal(okCfg.status, 200);
    assert.equal(config.minDistance, 4);
    assert.equal(config.maxDistance, 30);
    assert.equal(config.underwaterCutoffHz, 750);

    // 近接テキスト設定の正常更新 & 範囲外バリデーション
    const okPtx = await fetch(`${base}/api/config`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({
        proximityTextEnabled: true,
        proximityTextMuteOnly: false,
        proximityTextMaxDistance: 32,
        proximityTextWallOcclusion: false,
        proximityTextShowDistance: false,
        proximityTextShowActionbar: true,
        proximityTextForwardDiscord: true,
      }),
    });
    assert.equal(okPtx.status, 200);
    assert.equal(config.proximityTextMaxDistance, 32);
    assert.equal(config.proximityTextMuteOnly, false);
    assert.equal(config.proximityTextForwardDiscord, true);

    const badPtx = await fetch(`${base}/api/config`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ proximityTextMaxDistance: 1 }),
    });
    assert.equal(badPtx.status, 400);

    // links 追加・削除
    const putLink = await fetch(`${base}/api/links/12345`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ mcName: "Steve" }),
    });
    assert.equal(putLink.status, 200);
    assert.equal(links["12345"], "Steve");

    const delLink = await fetch(`${base}/api/links/12345`, {
      method: "DELETE",
      headers: authHeaders,
    });
    assert.equal(delLink.status, 200);
    assert.equal(links["12345"], undefined);

    // dummy spawn/clear endpoints
    const spawnRes = await fetch(`${base}/api/debug/dummy/spawn`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ playerName: "Alex" }),
    });
    assert.equal(spawnRes.status, 200);
    assert.deepEqual(await spawnRes.json(), { ok: true, playerName: "Alex" });

    const clearRes = await fetch(`${base}/api/debug/dummy/clear`, {
      method: "POST",
      headers: authHeaders,
    });
    assert.equal(clearRes.status, 200);
    assert.deepEqual(await clearRes.json(), { ok: true });

    // shutdown は認証必須
    const unauthShutdown = await fetch(`${base}/api/control/shutdown`, {
      method: "POST",
    });
    assert.equal(unauthShutdown.status, 401);
    assert.equal(shutdownCalled, false);

    const okShutdown = await fetch(`${base}/api/control/shutdown`, {
      method: "POST",
      headers: authHeaders,
    });
    assert.equal(okShutdown.status, 200);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(shutdownCalled, true);
  } finally {
    await api.stop();
  }
});
