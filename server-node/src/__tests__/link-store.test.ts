import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LinkStore } from "../store/link-store.js";

test("LinkStore persists links, handles case-insensitive reassignment, and unlinks", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "be-pvc-links-"));
  try {
    const store = new LinkStore(dir);
    await store.load();
    await store.setLink("111", "Steve");
    await store.setLink("222", "Alex");
    assert.equal(store.getMcName("111"), "Steve");
    assert.equal(store.getDiscordUserId("steve"), "111");

    // 同じマイクラ名を別 Discord ID に紐付けると旧紐付けは外れる
    await store.setLink("333", "STEVE");
    assert.equal(store.getMcName("111"), undefined);
    assert.equal(store.getMcName("333"), "STEVE");
    assert.equal(store.getDiscordUserId("steve"), "333");

    // 別インスタンスで再読み込みできること
    const reloaded = new LinkStore(dir);
    await reloaded.load();
    assert.deepEqual(reloaded.getAllLinks(), {
      "222": "Alex",
      "333": "STEVE",
    });

    assert.equal(await reloaded.unlink("222"), true);
    assert.equal(await reloaded.unlink("999"), false);
    assert.deepEqual(reloaded.getAllLinks(), { "333": "STEVE" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
