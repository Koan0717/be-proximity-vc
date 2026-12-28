import assert from "node:assert/strict";
import test from "node:test";
import {
  BEDROCK_COMMAND_VERSION,
  buildActionbarCommand,
  buildQueryTargetForPlayerCommand,
  buildUnderwaterCommands,
  createCommandRequest,
  parseListPlayers,
  parseQueryTargetDetails,
  parseTestforVictims,
} from "../bedrock/protocol.js";

test("createCommandRequest builds valid Bedrock payload", () => {
  const req = createCommandRequest("querytarget @a", "req-123");
  assert.equal(req.header.messagePurpose, "commandRequest");
  assert.equal(req.header.messageType, "commandRequest");
  assert.equal(req.header.requestId, "req-123");
  assert.equal(req.header.version, 1);
  assert.equal(req.body.version, BEDROCK_COMMAND_VERSION);
  assert.equal(req.body.commandLine, "querytarget @a");
  assert.equal(req.body.origin.type, "player");
});

test("parseQueryTargetDetails accepts JSON string and parsed array", () => {
  const sample = [
    { uniqueId: "-4294967295", position: { x: 10.5, y: 64, z: -3.2 }, yRot: 90, dimension: 0 },
  ];
  const fromString = parseQueryTargetDetails(JSON.stringify(sample));
  const fromArray = parseQueryTargetDetails(sample);

  assert.deepEqual(fromString, [
    { uniqueId: "-4294967295", position: { x: 10.5, y: 64, z: -3.2 }, yRot: 90, dimension: 0 },
  ]);
  assert.deepEqual(fromArray, fromString);
  assert.deepEqual(parseQueryTargetDetails("not-json"), []);
});

test("parseListPlayers handles players field and statusMessage", () => {
  assert.deepEqual(parseListPlayers({ players: "Alice, Bob" }), ["Alice", "Bob"]);
  assert.deepEqual(parseListPlayers({ players: ["Alice", "Carol"] }), ["Alice", "Carol"]);
  assert.deepEqual(
    parseListPlayers({ statusMessage: "There are 2/10 players online:\nAlice, Dave" }),
    ["Alice", "Dave"],
  );
  assert.deepEqual(
    parseListPlayers({ statusMessage: "There are 0/10 players online:" }),
    [],
  );
});

test("parseTestforVictims handles matches and non-zero statusCode", () => {
  assert.deepEqual(parseTestforVictims({ statusCode: 0, victim: ["Alice"] }), ["Alice"]);
  assert.deepEqual(parseTestforVictims({ statusCode: 0, victim: "Alice, Bob" }), ["Alice", "Bob"]);
  assert.deepEqual(parseTestforVictims({ statusCode: -2147352576, victim: ["Alice"] }), []);
});

test("buildUnderwaterCommands removes uw tag first and uses anchored eyes", () => {
  const cmds = buildUnderwaterCommands();
  assert.equal(cmds[0], "tag @a remove uw");
  assert.ok(cmds[1].includes("anchored eyes"));
  assert.ok(cmds[1].includes("^ ^ ^ water"));
  assert.ok(cmds[2].includes("anchored eyes"));
  assert.ok(cmds[2].includes("^ ^ ^ flowing_water"));
  assert.equal(cmds[3], "querytarget @a[tag=uw]");
});

test("command builders escape quotes and newlines", () => {
  assert.equal(buildQueryTargetForPlayerCommand('Al"ice'), 'querytarget "Al\\"ice"');
  assert.equal(buildActionbarCommand('Al"ice', "🔇\nMUTED"), 'title "Al\\"ice" actionbar 🔇 MUTED');
});
