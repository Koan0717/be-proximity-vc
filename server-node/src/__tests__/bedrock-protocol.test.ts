import assert from "node:assert/strict";
import test from "node:test";
import {
  BEDROCK_COMMAND_VERSION,
  DUMMY_NAME,
  DUMMY_TAG,
  buildActionbarCommand,
  buildCaveCommands,
  buildClearDummyCommands,
  buildQueryDummyCommands,
  buildQueryTargetForPlayerCommand,
  buildSpawnDummyCommands,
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
  assert.ok(cmds[1].includes(DUMMY_TAG));
  assert.ok(cmds.some((c) => c.includes("anchored eyes") && c.includes("^ ^ ^ water")));
  assert.ok(cmds.some((c) => c.includes("anchored eyes") && c.includes("^ ^ ^ flowing_water")));
  assert.ok(cmds.includes("querytarget @a[tag=uw]"));
  assert.ok(cmds.includes(`querytarget @e[type=armor_stand,tag=${DUMMY_TAG},tag=uw]`));
});

test("dummy and cave command builders generate valid Bedrock commands", () => {
  const spawn = buildSpawnDummyCommands('Al"ice');
  assert.equal(spawn[0], `kill @e[type=armor_stand,tag=${DUMMY_TAG}]`);
  assert.ok(spawn[1].includes(`summon armor_stand "${DUMMY_NAME}" ~ ~ ~`));
  assert.ok(spawn[1].includes('execute as "Al\\"ice"'));
  assert.ok(spawn[2].includes(`add ${DUMMY_TAG}`));

  assert.deepEqual(buildClearDummyCommands(), [
    `kill @e[type=armor_stand,tag=${DUMMY_TAG}]`,
  ]);
  const query = buildQueryDummyCommands();
  assert.ok(query[0].includes(`name="${DUMMY_NAME}"`));
  assert.ok(query[1].includes(`tag=${DUMMY_TAG}`));

  const cave = buildCaveCommands();
  assert.ok(cave.includes("tag @a remove cave_roof"));
  assert.ok(cave.includes("querytarget @a[tag=cave_roof,tag=cave_wall]"));
  assert.ok(cave.includes(`querytarget @e[type=armor_stand,tag=${DUMMY_TAG},tag=cave_roof,tag=cave_wall]`));
});

test("command builders escape quotes and newlines", () => {
  assert.equal(buildQueryTargetForPlayerCommand('Al"ice'), 'querytarget "Al\\"ice"');
  assert.equal(buildActionbarCommand('Al"ice', "🔇\nMUTED"), 'title "Al\\"ice" actionbar 🔇 MUTED');
});
