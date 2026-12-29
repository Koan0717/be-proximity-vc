import assert from "node:assert/strict";
import test from "node:test";
import { collectLobbyVoiceStates } from "../discord/coordinator-bot.js";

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
