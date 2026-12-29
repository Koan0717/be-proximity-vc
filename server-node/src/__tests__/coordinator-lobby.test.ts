import assert from "node:assert/strict";
import test from "node:test";
import { OverwriteType, PermissionOverwrites } from "discord.js";
import {
  buildPrivateVcOverwrites,
  collectLobbyVoiceStates,
} from "../discord/coordinator-bot.js";

test("collectLobbyVoiceStates extracts matching voice states even when member is null", () => {
  const states = [
    { id: "user-1", channelId: "lobby-123", member: null },
    { id: "user-2", channelId: "other-456", member: { id: "user-2" } },
    { id: "user-3", channelId: null, member: null },
    { id: "user-4", channelId: "lobby-123", member: { id: "user-4" } },
  ];

  const matched = collectLobbyVoiceStates(states, "lobby-123");
  assert.deepEqual(
    matched.map((s) => s.id),
    ["user-1", "user-4"],
  );
});

test("buildPrivateVcOverwrites resolves uncached role, user, and relay bot IDs without cache lookup errors", () => {
  const overwrites = buildPrivateVcOverwrites(
    "111111111111111111",
    "222222222222222222",
    ["333333333333333333", "444444444444444444"],
  );

  assert.equal(overwrites.length, 4);
  const resolved = overwrites.map((ow) =>
    PermissionOverwrites.resolve(ow, undefined as never),
  );
  assert.equal(resolved[0].type, OverwriteType.Role);
  assert.equal(resolved[1].type, OverwriteType.Member);
  assert.equal(resolved[2].type, OverwriteType.Member);
  assert.equal(resolved[3].type, OverwriteType.Member);
  assert.equal(resolved[3].id, "444444444444444444");
});
