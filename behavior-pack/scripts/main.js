import { system, world } from "@minecraft/server";

const ACTIVE_TAG = "pvc_bp_active";
const DUMMY_TAG = "be_pvc_dummy";
const SLOT_PREFIX = "pvc_slot_";
const BLOCKED_PREFIX = "pvc_blk_";
const SOFT_PREFIX = "pvc_soft_";

const CHECK_INTERVAL_TICKS = 5; // 約 250ms 周期
const MAX_OCCLUSION_DISTANCE = 28; // server-node のデフォルト maxDistance (24m) より少し広め
const DIFFRACTION_SIDE_OFFSET = 1.8; // 柱・低い壁・角を回り込む横/上オフセット
const DIFFRACTION_DOWN_OFFSET = 1.2; // 床側の隙間を見るオフセット

const EXACT_PASSABLE_IDS = new Set([
  "air",
  "cave_air",
  "void_air",
  "structure_void",
  "light_block",
  "water",
  "flowing_water",
  "lava",
  "flowing_lava",
  "short_grass",
  "tall_grass",
  "grass",
  "fern",
  "large_fern",
  "deadbush",
  "seagrass",
  "tall_seagrass",
  "kelp",
  "vine",
  "glow_lichen",
  "hanging_roots",
  "spore_blossom",
  "moss_carpet",
  "pink_petals",
  "bamboo",
  "sugar_cane",
  "sweet_berry_bush",
  "torch",
  "redstone_torch",
  "soul_torch",
  "lantern",
  "soul_lantern",
  "chain",
  "end_rod",
  "flower_pot",
  "lever",
  "tripwire",
  "tripwire_hook",
  "redstone_wire",
  "ladder",
  "scaffolding",
  "web",
  "cobweb",
  "snow_layer",
  "iron_bars",
  "wheat",
  "carrots",
  "potatoes",
  "beetroots",
  "torchflower",
  "pitcher_plant",
  "crimson_roots",
  "warped_roots",
  "nether_sprouts",
  "lily_pad",
  "poppy",
  "dandelion",
  "blue_orchid",
  "allium",
  "azure_bluet",
  "red_tulip",
  "orange_tulip",
  "white_tulip",
  "pink_tulip",
  "oxeye_daisy",
  "cornflower",
  "lily_of_the_valley",
  "wither_rose",
  "sunflower",
  "lilac",
  "rose_bush",
  "peony",
  "red_mushroom",
  "brown_mushroom",
  "crimson_fungus",
  "warped_fungus",
]);

const PASSABLE_SUBSTRINGS = [
  "glass", // glass, glass_pane, stained_glass, tinted_glass など
  "sapling",
  "carpet",
  "candle",
  "sign",
  "banner",
  "button",
  "pressure_plate",
  "rail",
  "amethyst_bud",
  "amethyst_cluster",
  "fence_gate", // フェンスゲートは隙間がある想定で透過
  "fence", // フェンスも音が通る透過扱い
];

function stripNamespace(typeId) {
  return typeId.startsWith("minecraft:") ? typeId.slice(10) : typeId;
}

function isDoorOrTrapdoor(id) {
  return (
    id === "wooden_door" ||
    id === "iron_door" ||
    id === "trapdoor" ||
    id.endsWith("_door") ||
    id.endsWith("_trapdoor")
  );
}

/**
 * 音を遮らない透過ブロックかを判定する。
 * 開いている扉/トラップドアは透過、閉じている扉/トラップドアは遮蔽扱い。
 */
function isPassableBlock(block) {
  if (!block) return true;
  if (block.isAir || block.isLiquid) return true;

  const id = stripNamespace(block.typeId);
  if (EXACT_PASSABLE_IDS.has(id)) return true;

  if (isDoorOrTrapdoor(id)) {
    try {
      const openBit = block.permutation.getState("open_bit");
      return Boolean(openBit);
    } catch {
      return false;
    }
  }

  for (const sub of PASSABLE_SUBSTRINGS) {
    if (id.includes(sub)) return true;
  }

  return false;
}

function isBlockPassableAt(dimension, x, y, z) {
  try {
    const block = dimension.getBlock({
      x: Math.floor(x),
      y: Math.floor(y),
      z: Math.floor(z),
    });
    return isPassableBlock(block);
  } catch {
    return true;
  }
}

/**
 * 2点間の線分上に遮蔽ブロック（非透過ブロック）があるかを判定する。
 */
function isSegmentBlocked(dimension, a, b, skipStart = true, skipEnd = true) {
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
  const steps = Math.max(1, Math.ceil(dist * 2));

  const visited = new Set();
  if (skipStart) visited.add(`${startX},${startY},${startZ}`);
  if (skipEnd) visited.add(`${endX},${endY},${endZ}`);

  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const bx = Math.floor(a.x + dx * t);
    const by = Math.floor(a.y + dy * t);
    const bz = Math.floor(a.z + dz * t);
    const key = `${bx},${by},${bz}`;
    if (visited.has(key)) continue;
    visited.add(key);

    if (!isBlockPassableAt(dimension, bx, by, bz)) {
      return true;
    }
  }

  return false;
}

/**
 * 遮蔽度を3段階で判定する:
 * - "clear": 2人の目線の直線がそのまま通る
 * - "soft" : 直線は遮られるが、上下左右の迂回ルートが空いている（柱・衝立・壁の角など）
 * - "hard" : 直線も迂回ルートも塞がっている（大きな壁・密閉された部屋）
 */
function classifyOcclusion(dimension, a, b) {
  if (!isSegmentBlocked(dimension, a, b, true, true)) {
    return "clear";
  }

  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const horiz = Math.hypot(dx, dz);
  const rx = horiz > 1e-4 ? -dz / horiz : 1;
  const rz = horiz > 1e-4 ? dx / horiz : 0;

  const mid = {
    x: (a.x + b.x) * 0.5,
    y: (a.y + b.y) * 0.5,
    z: (a.z + b.z) * 0.5,
  };

  const detours = [
    // 天井側（低い壁の上を越える）
    { x: mid.x, y: mid.y + DIFFRACTION_SIDE_OFFSET, z: mid.z },
    // 床側（下が開いている壁）
    { x: mid.x, y: mid.y - DIFFRACTION_DOWN_OFFSET, z: mid.z },
    // 左右（柱・衝立・角を回り込む）
    {
      x: mid.x + rx * DIFFRACTION_SIDE_OFFSET,
      y: mid.y,
      z: mid.z + rz * DIFFRACTION_SIDE_OFFSET,
    },
    {
      x: mid.x - rx * DIFFRACTION_SIDE_OFFSET,
      y: mid.y,
      z: mid.z - rz * DIFFRACTION_SIDE_OFFSET,
    },
  ];

  for (const d of detours) {
    if (!isBlockPassableAt(dimension, d.x, d.y, d.z)) continue;
    if (
      !isSegmentBlocked(dimension, a, d, true, false) &&
      !isSegmentBlocked(dimension, d, b, false, true)
    ) {
      return "soft";
    }
  }

  return "hard";
}

function clearPvcTags(entity) {
  for (const tag of entity.getTags()) {
    if (
      tag.startsWith(SLOT_PREFIX) ||
      tag.startsWith(BLOCKED_PREFIX) ||
      tag.startsWith(SOFT_PREFIX)
    ) {
      entity.removeTag(tag);
    }
  }
}

function collectTargets() {
  const players = world.getAllPlayers();
  const targets = players.map((p) => ({ entity: p, isPlayer: true }));

  for (const dimId of ["overworld", "nether", "the_end"]) {
    try {
      const dim = world.getDimension(dimId);
      const dummies = dim.getEntities({ type: "minecraft:armor_stand", tags: [DUMMY_TAG] });
      for (const d of dummies) {
        targets.push({ entity: d, isPlayer: false });
      }
    } catch {
      // ignore
    }
  }

  targets.sort((a, b) => a.entity.id.localeCompare(b.entity.id));
  return targets;
}

function updateWallOcclusionTags() {
  const targets = collectTargets();
  if (targets.length === 0) return;

  for (let i = 0; i < targets.length; i++) {
    const { entity, isPlayer } = targets[i];
    clearPvcTags(entity);
    if (isPlayer && !entity.hasTag(ACTIVE_TAG)) {
      entity.addTag(ACTIVE_TAG);
    }
    entity.addTag(`${SLOT_PREFIX}${i}`);
  }

  for (let i = 0; i < targets.length; i++) {
    const a = targets[i].entity;
    const dimA = a.dimension;
    let headA;
    try {
      headA = a.getHeadLocation();
    } catch {
      continue;
    }

    for (let j = i + 1; j < targets.length; j++) {
      const b = targets[j].entity;
      if (b.dimension.id !== dimA.id) continue;

      let headB;
      try {
        headB = b.getHeadLocation();
      } catch {
        continue;
      }

      const dist = Math.hypot(
        headA.x - headB.x,
        headA.y - headB.y,
        headA.z - headB.z,
      );
      if (dist < 1 || dist > MAX_OCCLUSION_DISTANCE) continue;

      const level = classifyOcclusion(dimA, headA, headB);
      if (level === "hard") {
        b.addTag(`${BLOCKED_PREFIX}${i}`);
      } else if (level === "soft") {
        b.addTag(`${SOFT_PREFIX}${i}`);
      }
    }
  }
}

system.runInterval(() => {
  try {
    updateWallOcclusionTags();
  } catch {
    // 次周期で再試行
  }
}, CHECK_INTERVAL_TICKS);
