import { randomUUID } from "node:crypto";
import type { Vec3 } from "../types.js";

export interface BedrockCommandRequest {
  header: {
    version: number;
    requestId: string;
    messagePurpose: "commandRequest";
    messageType: "commandRequest";
  };
  body: {
    version: number;
    commandLine: string;
    origin: {
      type: "player";
    };
  };
}

export interface BedrockCommandResponse {
  header?: {
    requestId?: string;
    messagePurpose?: string;
  };
  body?: Record<string, unknown>;
}

export interface QueryTargetEntry {
  uniqueId: string;
  position: Vec3;
  yRot: number;
  dimension: number;
}

export const BEDROCK_COMMAND_VERSION = 42;
export const DUMMY_TAG = "be_pvc_dummy";
export const DUMMY_NAME = "VC_TEST";

export function createCommandRequest(
  commandLine: string,
  requestId: string = randomUUID(),
): BedrockCommandRequest {
  return {
    header: {
      version: 1,
      requestId,
      messagePurpose: "commandRequest",
      messageType: "commandRequest",
    },
    body: {
      version: BEDROCK_COMMAND_VERSION,
      commandLine,
      origin: {
        type: "player",
      },
    },
  };
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : fallback;
}

export function parseQueryTargetDetails(details: unknown): QueryTargetEntry[] {
  let raw: unknown = details;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      raw = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];

  const entries: QueryTargetEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const uniqueIdRaw = obj.uniqueId;
    if (uniqueIdRaw === undefined || uniqueIdRaw === null) continue;
    const posObj =
      obj.position && typeof obj.position === "object"
        ? (obj.position as Record<string, unknown>)
        : null;
    if (!posObj) continue;

    entries.push({
      uniqueId: String(uniqueIdRaw),
      position: {
        x: toFiniteNumber(posObj.x),
        y: toFiniteNumber(posObj.y),
        z: toFiniteNumber(posObj.z),
      },
      yRot: toFiniteNumber(obj.yRot),
      dimension: toFiniteNumber(obj.dimension),
    });
  }
  return entries;
}

function splitNameList(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function parseListPlayers(body: Record<string, unknown> | undefined): string[] {
  if (!body) return [];
  if (typeof body.players === "string") {
    return splitNameList(body.players);
  }
  if (Array.isArray(body.players)) {
    return body.players
      .map((p) => String(p).trim())
      .filter((p) => p.length > 0);
  }
  if (typeof body.statusMessage === "string") {
    // 例: "There are 2/10 players online:\nAlice, Bob"
    const lines = body.statusMessage.split(/\r?\n/);
    const lastLine = lines.at(-1)?.trim() ?? "";
    if (!lastLine || lastLine.includes(":")) return [];
    return splitNameList(lastLine);
  }
  return [];
}

export function parseTestforVictims(body: Record<string, unknown> | undefined): string[] {
  if (!body) return [];
  const statusCode = typeof body.statusCode === "number" ? body.statusCode : 0;
  if (statusCode !== 0) return [];
  const victim = body.victim;
  if (Array.isArray(victim)) {
    return victim.map((v) => String(v).trim()).filter((v) => v.length > 0);
  }
  if (typeof victim === "string") {
    return splitNameList(victim);
  }
  return [];
}

export function escapeSelectorString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * 泳ぎ・スニーク時のズレを避けるため `~ ~1.62 ~` は使わず、
 * 毎回 `tag @a remove uw` で解除してから `anchored eyes` + `^ ^ ^` で判定する。
 */
export function buildUnderwaterCommands(): string[] {
  return [
    "tag @a remove uw",
    `tag @e[type=armor_stand,tag=${DUMMY_TAG}] remove uw`,
    "execute as @a at @s anchored eyes if block ^ ^ ^ water run tag @s add uw",
    "execute as @a at @s anchored eyes if block ^ ^ ^ flowing_water run tag @s add uw",
    `execute as @e[type=armor_stand,tag=${DUMMY_TAG}] at @s anchored eyes if block ^ ^ ^ water run tag @s add uw`,
    `execute as @e[type=armor_stand,tag=${DUMMY_TAG}] at @s anchored eyes if block ^ ^ ^ flowing_water run tag @s add uw`,
    "querytarget @a[tag=uw]",
    `querytarget @e[type=armor_stand,tag=${DUMMY_TAG},tag=uw]`,
  ];
}

/**
 * 洞窟判定（天井＋左右または前後の壁、または低高度＋天井）を 1 Hz 程度で実行する。
 * 最後の 4 つの querytarget の応答を使ってプレイヤー・防具立てそれぞれの洞窟状態を判定する。
 */
export function buildCaveCommands(): string[] {
  const dummySel = `@e[type=armor_stand,tag=${DUMMY_TAG}]`;
  const roofChecks = (sel: string) => [
    `execute as ${sel} at @s unless block ~ ~3 ~ air run tag @s add cave_roof`,
    `execute as ${sel} at @s unless block ~ ~7 ~ air run tag @s add cave_roof`,
    `execute as ${sel} at @s unless block ~ ~13 ~ air run tag @s add cave_roof`,
  ];
  const wallChecks = (sel: string) => [
    `execute as ${sel} at @s unless block ~4 ~1 ~ air unless block ~-4 ~1 ~ air run tag @s add cave_wall`,
    `execute as ${sel} at @s unless block ~ ~1 ~4 air unless block ~ ~1 ~-4 air run tag @s add cave_wall`,
    `execute as ${sel} at @s unless block ~8 ~2 ~ air unless block ~-8 ~2 ~ air run tag @s add cave_wall`,
    `execute as ${sel} at @s unless block ~ ~2 ~8 air unless block ~ ~2 ~-8 air run tag @s add cave_wall`,
  ];
  return [
    "tag @a remove cave_roof",
    "tag @a remove cave_wall",
    `tag ${dummySel} remove cave_roof`,
    `tag ${dummySel} remove cave_wall`,
    ...roofChecks("@a"),
    ...wallChecks("@a"),
    ...roofChecks(dummySel),
    ...wallChecks(dummySel),
    "querytarget @a[tag=cave_roof]",
    "querytarget @a[tag=cave_roof,tag=cave_wall]",
    `querytarget @e[type=armor_stand,tag=${DUMMY_TAG},tag=cave_roof]`,
    `querytarget @e[type=armor_stand,tag=${DUMMY_TAG},tag=cave_roof,tag=cave_wall]`,
  ];
}

export function buildSpawnDummyCommands(playerName: string): string[] {
  const safeName = escapeSelectorString(playerName);
  return [
    `kill @e[type=armor_stand,tag=${DUMMY_TAG}]`,
    `execute as "${safeName}" at @s run summon armor_stand "${DUMMY_NAME}" ~ ~ ~`,
    `execute as "${safeName}" at @s run tag @e[type=armor_stand,name="${DUMMY_NAME}",c=1,r=4] add ${DUMMY_TAG}`,
  ];
}

export function buildClearDummyCommands(): string[] {
  return [`kill @e[type=armor_stand,tag=${DUMMY_TAG}]`];
}

export function buildQueryDummyCommands(): string[] {
  return [
    `tag @e[type=armor_stand,name="${DUMMY_NAME}"] add ${DUMMY_TAG}`,
    `querytarget @e[type=armor_stand,tag=${DUMMY_TAG}]`,
  ];
}

export function buildQueryTargetForPlayerCommand(playerName: string): string {
  return `querytarget "${escapeSelectorString(playerName)}"`;
}

export function buildActionbarCommand(playerName: string, text: string): string {
  const safeName = escapeSelectorString(playerName);
  const safeText = text.replace(/[\r\n]+/g, " ").trim();
  return `title "${safeName}" actionbar ${safeText}`;
}

/**
 * 2点間の線分上を通る中間ブロック座標を 0.5 ブロック刻みでサンプリングする。
 * 始点・終点のブロック自身は除外する（壁際・自身の頭ブロックによる誤遮蔽防止）。
 */
export function sampleSegmentBlocks(a: Vec3, b: Vec3): Vec3[] {
  const startX = Math.floor(a.x);
  const startY = Math.floor(a.y);
  const startZ = Math.floor(a.z);
  const endX = Math.floor(b.x);
  const endY = Math.floor(b.y);
  const endZ = Math.floor(b.z);

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const dist = Math.hypot(dx, dy, dz);
  const steps = Math.ceil(dist * 2);
  if (steps <= 1) return [];

  const blocks: Vec3[] = [];
  const seen = new Set<string>();
  seen.add(`${startX},${startY},${startZ}`);
  seen.add(`${endX},${endY},${endZ}`);

  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const bx = Math.floor(a.x + dx * t);
    const by = Math.floor(a.y + dy * t);
    const bz = Math.floor(a.z + dz * t);
    const key = `${bx},${by},${bz}`;
    if (seen.has(key)) continue;
    seen.add(key);
    blocks.push({ x: bx, y: by, z: bz });
  }
  return blocks;
}

function dimensionExecuteClause(dimension?: number): string {
  switch (dimension) {
    case 0:
      return "in overworld ";
    case 1:
      return "in nether ";
    case 2:
      return "in the_end ";
    default:
      return "";
  }
}

/**
 * 2点間がすべて air かどうかを判定する execute コマンド列を生成する。
 * statusCode === 0 が「遮蔽なし（見通しOK）」、非 0 が「壁あり（遮蔽）」。
 */
export function buildLineOfSightCommands(
  a: Vec3,
  b: Vec3,
  dimension?: number,
  chunkSize = 12,
): string[] {
  const blocks = sampleSegmentBlocks(a, b);
  if (blocks.length === 0) return [];
  const dimClause = dimensionExecuteClause(dimension);
  const safeChunkSize = Math.max(1, Math.floor(chunkSize));
  const commands: string[] = [];

  for (let i = 0; i < blocks.length; i += safeChunkSize) {
    const slice = blocks.slice(i, i + safeChunkSize);
    const checks = slice
      .map((blk) => `if block ${blk.x} ${blk.y} ${blk.z} air`)
      .join(" ");
    commands.push(`execute ${dimClause}${checks} run testfor @a[c=1]`);
  }
  return commands;
}
