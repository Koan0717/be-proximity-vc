import assert from "node:assert/strict";
import test from "node:test";
import {
  BEDROCK_COMMAND_VERSION,
  DUMMY_NAME,
  DUMMY_TAG,
  buildActionbarCommand,
  buildCaveCommands,
  buildClearDummyCommands,
  buildDiscordMuteTagCommand,
  buildLineOfSightCommands,
  buildProximityTextConfigCommand,
  buildQueryDummyCommands,
  buildQueryTargetForPlayerCommand,
  buildSpawnDummyCommands,
  buildUnderwaterCommands,
  createCommandRequest,
  parseListPlayers,
  parseProximityTextPayloads,
  parseQueryTargetDetails,
  parseTestforVictims,
  sampleSegmentBlocks,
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
  assert.ok(cave.some((c) => c.includes("if block ~ ~3 ~ stone unless block ~ ~4 ~ air")));
  assert.ok(cave.some((c) => c.includes("if block ~ ~3 ~ deepslate unless block ~ ~4 ~ air")));
  assert.ok(!cave.some((c) => c.includes("unless block ~ ~3 ~ air")));
  assert.ok(cave.includes("querytarget @a[tag=cave_roof,tag=cave_wall]"));
  assert.ok(cave.includes(`querytarget @e[type=armor_stand,tag=${DUMMY_TAG},tag=cave_roof,tag=cave_wall]`));
});

test("command builders escape quotes and newlines", () => {
  assert.equal(buildQueryTargetForPlayerCommand('Al"ice'), 'querytarget "Al\\"ice"');
  assert.equal(buildActionbarCommand('Al"ice', "🔇\nMUTED"), 'title "Al\\"ice" actionbar 🔇 MUTED');
});

test("sampleSegmentBlocks excludes endpoints and captures intermediate blocks", () => {
  assert.deepEqual(
    sampleSegmentBlocks({ x: 0.2, y: 64, z: 0.2 }, { x: 0.8, y: 64, z: 0.8 }),
    [],
  );

  const blocks = sampleSegmentBlocks({ x: 0.5, y: 64, z: 0.5 }, { x: 4.5, y: 64, z: 0.5 });
  assert.deepEqual(blocks, [
    { x: 1, y: 64, z: 0 },
    { x: 2, y: 64, z: 0 },
    { x: 3, y: 64, z: 0 },
  ]);
});

test("buildLineOfSightCommands includes dimension clause and chunks conditions", () => {
  const cmds = buildLineOfSightCommands({ x: 0, y: 64, z: 0 }, { x: 15, y: 64, z: 0 }, 1, 10);
  assert.equal(cmds.length, 2);
  assert.ok(cmds[0].startsWith("execute in nether if block "));
  assert.ok(cmds[0].endsWith(" run testfor @a[c=1]"));
});

test("proximity text protocol helpers format mute tags, configs, and decode UTF-8 payloads", () => {
  assert.equal(
    buildDiscordMuteTagCommand('Al"ice', true),
    'tag "Al\\"ice" add pvc_dc_muted',
  );
  assert.equal(
    buildDiscordMuteTagCommand("Alice", false),
    'tag "Alice" remove pvc_dc_muted',
  );

  const cfgCmd = buildProximityTextConfigCommand({
    enabled: true,
    muteOnly: true,
    maxDistance: 18.4,
    wallOcclusion: false,
    showDistance: true,
    showActionbar: true,
    forwardDiscord: false,
  });
  assert.equal(
    cfgCmd,
    'scriptevent pvc:cfg {"en":1,"mo":1,"d":18,"wo":0,"sd":1,"ab":1,"fd":0}',
  );

  const b64 = Buffer.from(
    JSON.stringify({ s: "Alice", r: ["Bob", "Carol"], m: "こんにちは！" }),
    "utf8",
  ).toString("base64url");
  const statusMsg = `Showing 2 tracked objectives:\n#pvc_tx_7_${b64}: 7\n#pvc_tx_bad_!!!: 1`;
  const parsed = parseProximityTextPayloads(statusMsg);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].seq, 7);
  assert.equal(parsed[0].senderName, "Alice");
  assert.deepEqual(parsed[0].recipientNames, ["Bob", "Carol"]);
  assert.equal(parsed[0].message, "こんにちは！");
});
