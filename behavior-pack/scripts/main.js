import {
  CommandPermissionLevel,
  CustomCommandParamType,
  CustomCommandStatus,
  EquipmentSlot,
  ItemLockMode,
  ItemStack,
  system,
  world,
} from "@minecraft/server";
import { ActionFormData, ModalFormData } from "@minecraft/server-ui";

const ACTIVE_TAG = "pvc_bp_active";
const DUMMY_TAG = "be_pvc_dummy";
const MUTED_TAG = "pvc_muted";
const DISCORD_MUTED_TAG = "pvc_dc_muted";
const CAVE_TAG = "pvc_cave";
const PROXIMITY_TEXT_CFG_PROP = "pvc_text_cfg";
const PROXIMITY_TEXT_OBJ = "pvc_ptx";
const PROXIMITY_TEXT_COOLDOWN_MS = 1000;
const PROXIMITY_TEXT_MAX_LEN = 140;
const SLOT_PREFIX = "pvc_slot_";
const BLOCKED_PREFIX = "pvc_blk_";
const SOFT_PREFIX = "pvc_soft_";

const ITEM_SETTINGS = "pvc:settings";
const ITEM_MIC_MUTE = "pvc:mic_mute";
const ITEM_MIC_UNMUTE = "pvc:mic_unmute";

const SCORE_MIC_OBJ = "pvc_mic";
const SCORE_VOL_PREFIX = "pvc_v_";

const CHECK_INTERVAL_TICKS = 5; // 約 250ms 周期
const AUTO_GIVE_PROP = "pvc_auto_give_items";
const ITEM_ENSURE_INTERVAL_TICKS = 20; // 約 1s 周期
const MISSING_GRACE_STRIKES = 3; // 約 3s 連続欠損で再配布（ドラッグ移動中の増殖防止）
const FULL_INV_NOTIFY_COOLDOWN_MS = 10000;
const MAX_OCCLUSION_DISTANCE = 28; // server-node のデフォルト maxDistance (24m) より少し広め
const DIFFRACTION_SIDE_OFFSET = 1.8; // 柱・低い壁・角を回り込む横/上オフセット
const DIFFRACTION_DOWN_OFFSET = 1.2; // 床側の隙間を見るオフセット

// プレイヤー個別の音量設定メモリ（ワールド参加中保持）
// micVolumes: Map<playerId, percent (0..200)>
const micVolumes = new Map();
// listenerPlayerVolumes: Map<listenerId, Map<speakerId, percent (0..200)>>
const listenerPlayerVolumes = new Map();
// 最新の entity.id -> slot インデックス
let latestSlotByEntityId = new Map();
// アイテム欠損連続カウント・インベントリ満杯通知クールダウン
const missingSettingsStrikes = new Map();
const missingMicStrikes = new Map();
const fullInvNotifyAt = new Map();
const lastProximityTextAt = new Map();
let proximityTextSeq = 0;
let cavePollCounter = 0;

const DEFAULT_PROXIMITY_TEXT_CONFIG = {
  enabled: true,
  muteOnly: true,
  maxDistance: 24,
  wallOcclusion: true,
  showDistance: true,
  showActionbar: false,
  forwardDiscord: false,
};

function loadProximityTextConfig() {
  try {
    const raw = world.getDynamicProperty(PROXIMITY_TEXT_CFG_PROP);
    if (typeof raw !== "string" || !raw) {
      return { ...DEFAULT_PROXIMITY_TEXT_CONFIG };
    }
    const p = JSON.parse(raw);
    return {
      enabled: p.en !== undefined ? Boolean(p.en) : Boolean(p.enabled ?? true),
      muteOnly: p.mo !== undefined ? Boolean(p.mo) : Boolean(p.muteOnly ?? true),
      maxDistance: Math.max(
        3,
        Math.min(100, Number(p.d ?? p.maxDistance ?? 24) || 24),
      ),
      wallOcclusion:
        p.wo !== undefined ? Boolean(p.wo) : Boolean(p.wallOcclusion ?? true),
      showDistance:
        p.sd !== undefined ? Boolean(p.sd) : Boolean(p.showDistance ?? true),
      showActionbar:
        p.ab !== undefined ? Boolean(p.ab) : Boolean(p.showActionbar ?? false),
      forwardDiscord:
        p.fd !== undefined ? Boolean(p.fd) : Boolean(p.forwardDiscord ?? false),
    };
  } catch {
    return { ...DEFAULT_PROXIMITY_TEXT_CONFIG };
  }
}

let proximityTextConfig = loadProximityTextConfig();

function applyProximityTextConfigJson(jsonText) {
  try {
    const p = JSON.parse(String(jsonText ?? "").trim());
    if (!p || typeof p !== "object") return false;
    proximityTextConfig = {
      enabled:
        p.en !== undefined
          ? Boolean(p.en)
          : p.enabled !== undefined
            ? Boolean(p.enabled)
            : proximityTextConfig.enabled,
      muteOnly:
        p.mo !== undefined
          ? Boolean(p.mo)
          : p.muteOnly !== undefined
            ? Boolean(p.muteOnly)
            : proximityTextConfig.muteOnly,
      maxDistance: Math.max(
        3,
        Math.min(
          100,
          Number(p.d ?? p.maxDistance ?? proximityTextConfig.maxDistance) || 24,
        ),
      ),
      wallOcclusion:
        p.wo !== undefined
          ? Boolean(p.wo)
          : p.wallOcclusion !== undefined
            ? Boolean(p.wallOcclusion)
            : proximityTextConfig.wallOcclusion,
      showDistance:
        p.sd !== undefined
          ? Boolean(p.sd)
          : p.showDistance !== undefined
            ? Boolean(p.showDistance)
            : proximityTextConfig.showDistance,
      showActionbar:
        p.ab !== undefined
          ? Boolean(p.ab)
          : p.showActionbar !== undefined
            ? Boolean(p.showActionbar)
            : proximityTextConfig.showActionbar,
      forwardDiscord:
        p.fd !== undefined
          ? Boolean(p.fd)
          : p.forwardDiscord !== undefined
            ? Boolean(p.forwardDiscord)
            : proximityTextConfig.forwardDiscord,
    };
    world.setDynamicProperty(
      PROXIMITY_TEXT_CFG_PROP,
      JSON.stringify(proximityTextConfig),
    );
    return true;
  } catch {
    return false;
  }
}

const B64_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** QuickJS 互換の純粋 JS UTF-8 -> Base64URL エンコーダ */
function utf8ToBase64Url(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }

  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += B64_CHARS[(triplet >> 18) & 0x3f];
    out += B64_CHARS[(triplet >> 12) & 0x3f];
    if (has1) out += B64_CHARS[(triplet >> 6) & 0x3f];
    if (has2) out += B64_CHARS[triplet & 0x3f];
  }
  return out;
}

function setProximityTextEnabled(enabled) {
  proximityTextConfig = {
    ...proximityTextConfig,
    enabled: Boolean(enabled),
  };
  try {
    world.setDynamicProperty(
      PROXIMITY_TEXT_CFG_PROP,
      JSON.stringify(proximityTextConfig),
    );
  } catch {
    // ignore
  }
}

function isPlayerMutedForText(player) {
  return player.hasTag(MUTED_TAG) || player.hasTag(DISCORD_MUTED_TAG);
}

function enqueueProximityTextForDiscord(senderName, recipientNames, message) {
  if (!proximityTextConfig.forwardDiscord || recipientNames.length === 0) return;
  try {
    const obj = getOrCreateObjective(PROXIMITY_TEXT_OBJ);
    const participants = obj.getParticipants();
    if (participants.length > 8) {
      for (let i = 0; i < participants.length - 8; i++) {
        try {
          obj.removeParticipant(participants[i]);
        } catch {
          // ignore
        }
      }
    }
    proximityTextSeq += 1;
    const payload = JSON.stringify({
      s: senderName,
      r: recipientNames,
      m: message.slice(0, 100),
    });
    const token = `#pvc_tx_${proximityTextSeq}_${utf8ToBase64Url(payload)}`;
    obj.setScore(token, proximityTextSeq);
  } catch {
    // ignore
  }
}

function sendProximityText(sender, rawMessage) {
  const cleanMsg = String(rawMessage ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/§/g, "")
    .trim()
    .slice(0, PROXIMITY_TEXT_MAX_LEN);

  if (!cleanMsg) {
    sender.sendMessage({
      rawtext: [{ text: "§e[近接テキスト] 送るメッセージを入力してください。" }],
    });
    return false;
  }

  if (!proximityTextConfig.enabled) {
    sender.sendMessage({
      rawtext: [
        { text: "§e[近接テキスト] 現在オフになっています（アプリ設定で有効にできます）。" },
      ],
    });
    return false;
  }

  if (proximityTextConfig.muteOnly && !isPlayerMutedForText(sender)) {
    sender.sendMessage({
      rawtext: [
        {
          text: "§e[近接テキスト] ミュート中（Discord またはマイクラ内）のみ送信できます。",
        },
      ],
    });
    return false;
  }

  const now = Date.now();
  const lastAt = lastProximityTextAt.get(sender.id) ?? 0;
  if (now - lastAt < PROXIMITY_TEXT_COOLDOWN_MS) {
    sender.sendMessage({
      rawtext: [{ text: "§e[近接テキスト] 少し待ってから送ってください。" }],
    });
    return false;
  }
  lastProximityTextAt.set(sender.id, now);

  let senderHead;
  try {
    senderHead = sender.getHeadLocation();
  } catch {
    return false;
  }

  const maxDist = proximityTextConfig.maxDistance;
  const recipients = [];
  for (const target of world.getAllPlayers()) {
    if (target.id === sender.id) continue;
    if (target.dimension.id !== sender.dimension.id) continue;
    let targetHead;
    try {
      targetHead = target.getHeadLocation();
    } catch {
      continue;
    }
    const dist = Math.hypot(
      targetHead.x - senderHead.x,
      targetHead.y - senderHead.y,
      targetHead.z - senderHead.z,
    );
    if (dist > maxDist) continue;

    let occlusion = "clear";
    if (proximityTextConfig.wallOcclusion && dist >= 1) {
      occlusion = classifyOcclusion(sender.dimension, senderHead, targetHead);
      if (occlusion === "hard") continue;
    }

    recipients.push({ player: target, dist, occlusion });
  }

  for (const { player: target, dist, occlusion } of recipients) {
    const ratio = dist / Math.max(1, maxDist);
    const bodyColor =
      occlusion === "soft" || ratio > 0.7 ? "§7" : ratio > 0.4 ? "§f" : "§f";
    const prefix = proximityTextConfig.showDistance
      ? `§b[近接 ${Math.round(dist)}m] §r`
      : "§b[近接] §r";
    const line = `${prefix}${sender.name}: ${bodyColor}${cleanMsg}`;
    target.sendMessage({ rawtext: [{ text: line }] });
    if (proximityTextConfig.showActionbar) {
      showActionBar(target, line);
    }
  }

  if (recipients.length > 0) {
    const echo = `§b[近接 → ${recipients.length}人] §r${sender.name}: §f${cleanMsg}`;
    sender.sendMessage({ rawtext: [{ text: echo }] });
    enqueueProximityTextForDiscord(
      sender.name,
      recipients.map((x) => x.player.name),
      cleanMsg,
    );
    return true;
  }

  // 1人テスト（防具立て）チェック
  let dummyNote = "近くにプレイヤーがいません";
  try {
    const dummies = sender.dimension.getEntities({
      type: "minecraft:armor_stand",
      tags: [DUMMY_TAG],
    });
    if (dummies.length > 0) {
      const dummyHead = dummies[0].getHeadLocation();
      const dDist = Math.hypot(
        dummyHead.x - senderHead.x,
        dummyHead.y - senderHead.y,
        dummyHead.z - senderHead.z,
      );
      if (dDist <= maxDist) {
        const occ =
          proximityTextConfig.wallOcclusion && dDist >= 1
            ? classifyOcclusion(sender.dimension, senderHead, dummyHead)
            : "clear";
        dummyNote =
          occ === "hard"
            ? `防具立て ${Math.round(dDist)}m（壁で遮断）`
            : `防具立て ${Math.round(dDist)}m（到達OK）`;
      } else {
        dummyNote = `防具立て ${Math.round(dDist)}m（範囲外）`;
      }
    }
  } catch {
    // ignore
  }
  sender.sendMessage({
    rawtext: [{ text: `§7[近接 → ${dummyNote}] §r${sender.name}: §f${cleanMsg}` }],
  });
  return true;
}

async function openProximityTextForm(player) {
  if (!proximityTextConfig.enabled) {
    showActionBar(player, "§e[近接テキスト] 現在オフになっています");
    return;
  }
  if (proximityTextConfig.muteOnly && !isPlayerMutedForText(player)) {
    showActionBar(
      player,
      "§e[近接テキスト] ミュート中のみ送信できます",
    );
    return;
  }

  const form = new ModalFormData()
    .title(padCenterJa("近接テキスト送信"))
    .textField(
      `近くの人へ送るメッセージ (${Math.round(proximityTextConfig.maxDistance)}m以内)`,
      "ここにメッセージを入力",
      { defaultValue: "" },
    );

  const res = await form.show(player);
  if (res.canceled) return;
  const msg = String(res.formValues?.[0] ?? "");
  sendProximityText(player, msg);
}

const NATURAL_CAVE_EXACT = new Set([
  "stone",
  "deepslate",
  "tuff",
  "granite",
  "diorite",
  "andesite",
  "calcite",
  "dripstone_block",
  "pointed_dripstone",
  "netherrack",
  "basalt",
  "blackstone",
  "end_stone",
  "amethyst_block",
  "budding_amethyst",
  "smooth_basalt",
  "sculk",
  "moss_block",
]);

const NATURAL_TERRAIN_EXTRA = new Set([
  "dirt",
  "coarse_dirt",
  "rooted_dirt",
  "grass_block",
  "gravel",
  "sand",
  "red_sand",
  "sandstone",
  "red_sandstone",
  "clay",
  "snow",
  "ice",
  "packed_ice",
  "blue_ice",
  "soul_sand",
  "soul_soil",
  "magma",
]);

const BUILDING_SUBSTRINGS = [
  "planks",
  "log",
  "wood",
  "stripped_",
  "cobblestone",
  "brick",
  "polished_",
  "smooth_stone",
  "stairs",
  "slab",
  "glass",
  "concrete",
  "wool",
  "terracotta",
  "quartz",
  "bookshelf",
  "door",
  "trapdoor",
  "carpet",
  "bed",
  "chest",
  "barrel",
  "crafting_table",
  "furnace",
  "smoker",
  "blast_furnace",
  "copper_block",
  "cut_copper",
  "iron_block",
  "gold_block",
  "diamond_block",
  "emerald_block",
];

const CAVE_HORIZONTAL_DIRS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

function isNaturalCaveBlock(id) {
  return NATURAL_CAVE_EXACT.has(id) || id.endsWith("_ore");
}

function isNaturalTerrainBlock(id) {
  return isNaturalCaveBlock(id) || NATURAL_TERRAIN_EXTRA.has(id);
}

function isBuildingBlock(id) {
  for (const sub of BUILDING_SUBSTRINGS) {
    if (id.includes(sub)) return true;
  }
  return false;
}

/**
 * 天然の洞窟かどうかを判定する。
 * 頭上 1〜16m の最初に当たった天井が天然岩かつ 2 ブロック以上の厚みがあり、
 * 周囲 8 方向の壁に建築ブロックがほとんど無く天然岩が多い場合のみ true を返す。
 */
function classifyNaturalCave(entity) {
  let head;
  let dim;
  try {
    head = entity.getHeadLocation();
    dim = entity.dimension;
  } catch {
    return false;
  }

  const bx = Math.floor(head.x);
  const by = Math.floor(head.y);
  const bz = Math.floor(head.z);

  let roofY = null;
  let roofId = "";
  for (let dy = 1; dy <= 16; dy++) {
    try {
      const blk = dim.getBlock({ x: bx, y: by + dy, z: bz });
      if (!blk || isPassableBlock(blk)) continue;
      roofY = by + dy;
      roofId = stripNamespace(blk.typeId);
      break;
    } catch {
      return false;
    }
  }

  if (roofY === null) return false;
  if (isBuildingBlock(roofId) || !isNaturalCaveBlock(roofId)) return false;

  // 屋根の厚み確認（1 枚屋根の焼き石ハウスを除外）
  let thickTerrainCount = 0;
  for (let t = 1; t <= 3; t++) {
    try {
      const above = dim.getBlock({ x: bx, y: roofY + t, z: bz });
      if (!above || isPassableBlock(above)) continue;
      if (isNaturalTerrainBlock(stripNamespace(above.typeId))) {
        thickTerrainCount += 1;
      }
    } catch {
      break;
    }
  }
  if (thickTerrainCount < 2) return false;

  // 水平 8 方向で天然岩と建築ブロックをカウント
  let naturalHits = 0;
  let buildingHits = 0;
  for (const [dx, dz] of CAVE_HORIZONTAL_DIRS) {
    for (let dist = 1; dist <= 14; dist++) {
      try {
        const blk = dim.getBlock({
          x: bx + dx * dist,
          y: by,
          z: bz + dz * dist,
        });
        if (!blk || isPassableBlock(blk)) continue;
        const id = stripNamespace(blk.typeId);
        if (isBuildingBlock(id)) {
          buildingHits += 1;
        } else if (isNaturalCaveBlock(id)) {
          naturalHits += 1;
        }
        break;
      } catch {
        break;
      }
    }
  }

  if (buildingHits >= 2) return false;
  if (dim.id === "minecraft:nether" && buildingHits === 0) return true;
  return naturalHits >= 3;
}

/**
 * Bedrock 日本語フォントの幅計算ズレで左に寄る見た目を補正するため、
 * タイトル・ボタン・アクションバーの先頭に半角スペースを付与する。
 */
function padCenterJa(text) {
  const raw = String(text);
  const plain = raw.replace(/§./g, "");
  let cjkCount = 0;
  let asciiCount = 0;
  for (const ch of plain) {
    if (/[^\x00-\x7F]/.test(ch)) {
      cjkCount += 1;
    } else {
      asciiCount += 1;
    }
  }
  const pad = Math.min(20, Math.round(cjkCount * 1.15 + asciiCount * 0.45));
  return `${" ".repeat(pad)}${raw}`;
}

function showActionBar(player, msg) {
  try {
    player.onScreenDisplay.setActionBar({
      rawtext: [{ text: padCenterJa(msg) }],
    });
  } catch {
    // ignore
  }
}

function createLockedVcItem(typeId, amount = 1) {
  const stack = new ItemStack(typeId, amount);
  stack.lockMode = ItemLockMode.inventory;
  stack.keepOnDeath = true;
  return stack;
}

function isLockedVcItem(item) {
  return item.lockMode === ItemLockMode.inventory && item.keepOnDeath === true;
}

function isAutoGiveEnabled() {
  try {
    return Boolean(world.getDynamicProperty(AUTO_GIVE_PROP));
  } catch {
    return false;
  }
}

function setAutoGiveEnabled(enabled) {
  try {
    world.setDynamicProperty(AUTO_GIVE_PROP, Boolean(enabled));
  } catch {
    // ignore
  }
}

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

function getOrCreateObjective(name) {
  let obj = world.scoreboard.getObjective(name);
  if (!obj) {
    obj = world.scoreboard.addObjective(name, name);
  }
  return obj;
}

function syncPlayerVolumeScores(player) {
  try {
    const micObj = getOrCreateObjective(SCORE_MIC_OBJ);
    const micPct = micVolumes.get(player.id) ?? 100;
    micObj.setScore(player, micPct);

    const perSpeaker = listenerPlayerVolumes.get(player.id);
    if (!perSpeaker || perSpeaker.size === 0) return;

    for (const [speakerId, pct] of perSpeaker.entries()) {
      const slot = latestSlotByEntityId.get(speakerId);
      if (slot === undefined) continue;
      const obj = getOrCreateObjective(`${SCORE_VOL_PREFIX}${slot}`);
      obj.setScore(player, pct);
    }
  } catch {
    // ignore
  }
}

function resetPlayerVolumeScores(player) {
  micVolumes.set(player.id, 100);
  listenerPlayerVolumes.delete(player.id);
  try {
    const micObj = getOrCreateObjective(SCORE_MIC_OBJ);
    micObj.setScore(player, 100);
    for (const obj of world.scoreboard.getObjectives()) {
      if (obj.id.startsWith(SCORE_VOL_PREFIX)) {
        try {
          obj.removeParticipant(player);
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
}

function updateWallOcclusionTags() {
  const targets = collectTargets();
  if (targets.length === 0) return;

  const nextSlots = new Map();
  let slotChanged = false;

  for (let i = 0; i < targets.length; i++) {
    const { entity, isPlayer } = targets[i];
    nextSlots.set(entity.id, i);
    if (latestSlotByEntityId.get(entity.id) !== i) {
      slotChanged = true;
    }

    clearPvcTags(entity);
    if (isPlayer && !entity.hasTag(ACTIVE_TAG)) {
      entity.addTag(ACTIVE_TAG);
    }
    entity.addTag(`${SLOT_PREFIX}${i}`);
  }

  latestSlotByEntityId = nextSlots;

  // スロット番号が変わった場合、各プレイヤーの個別音量スコアを再同期
  if (slotChanged) {
    for (const p of world.getAllPlayers()) {
      syncPlayerVolumeScores(p);
    }
  }

  // 約 1 秒ごと（4 tick サイクルに 1 回）に天然洞窟判定タグを更新
  cavePollCounter = (cavePollCounter + 1) % 4;
  if (cavePollCounter === 0) {
    for (const { entity } of targets) {
      const inCave = classifyNaturalCave(entity);
      const hadTag = entity.hasTag(CAVE_TAG);
      if (inCave && !hadTag) {
        entity.addTag(CAVE_TAG);
      } else if (!inCave && hadTag) {
        entity.removeTag(CAVE_TAG);
      }
    }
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

/**
 * インベントリ・オフハンド内のミュート/解除アイテムを現在の状態とロック設定に揃える。
 */
function syncMuteItemsInInventory(player, muted) {
  const fromId = muted ? ITEM_MIC_MUTE : ITEM_MIC_UNMUTE;
  const toId = muted ? ITEM_MIC_UNMUTE : ITEM_MIC_MUTE;
  try {
    const inv = player.getComponent("minecraft:inventory");
    const container = inv?.container;
    if (container) {
      for (let i = 0; i < container.size; i++) {
        const item = container.getItem(i);
        if (!item) continue;
        if (item.typeId === fromId) {
          container.setItem(i, createLockedVcItem(toId, item.amount));
        } else if (item.typeId === toId && !isLockedVcItem(item)) {
          container.setItem(i, createLockedVcItem(toId, item.amount));
        }
      }
    }
  } catch {
    // ignore
  }

  try {
    const equippable = player.getComponent("minecraft:equippable");
    const offhand = equippable?.getEquipment(EquipmentSlot.Offhand);
    if (offhand) {
      if (offhand.typeId === fromId) {
        equippable.setEquipment(
          EquipmentSlot.Offhand,
          createLockedVcItem(toId, offhand.amount),
        );
      } else if (offhand.typeId === toId && !isLockedVcItem(offhand)) {
        equippable.setEquipment(
          EquipmentSlot.Offhand,
          createLockedVcItem(toId, offhand.amount),
        );
      }
    }
  } catch {
    // ignore
  }
}

function setPlayerMuted(player, muted, preferredSlot = undefined) {
  if (muted) {
    player.addTag(MUTED_TAG);
  } else {
    player.removeTag(MUTED_TAG);
  }

  // 使用した手持ちスロットを優先して差し替え
  if (preferredSlot !== undefined) {
    try {
      const inv = player.getComponent("minecraft:inventory");
      const container = inv?.container;
      if (container) {
        const current = container.getItem(preferredSlot);
        const targetId = muted ? ITEM_MIC_UNMUTE : ITEM_MIC_MUTE;
        if (
          current &&
          (current.typeId === ITEM_MIC_MUTE || current.typeId === ITEM_MIC_UNMUTE)
        ) {
          container.setItem(preferredSlot, createLockedVcItem(targetId, 1));
        }
      }
    } catch {
      // ignore
    }
  }

  syncMuteItemsInInventory(player, muted);

  const msg = muted
    ? "§c[VC] マイクをミュートにしました"
    : "§a[VC] マイクミュートを解除しました";
  showActionBar(player, msg);
}

/**
 * メインインベントリ・オフハンド・カーソル保持中を走査し、
 * 所持状況の判定と、既存VCアイテムへのロック・状態同期を行う。
 */
function inspectAndUpgradePlayerVcItems(player) {
  const muted = player.hasTag(MUTED_TAG);
  const micItemId = muted ? ITEM_MIC_UNMUTE : ITEM_MIC_MUTE;
  let hasSettings = false;
  let hasMicItem = false;

  let container;
  try {
    const inv = player.getComponent("minecraft:inventory");
    container = inv?.container;
    if (container) {
      for (let i = 0; i < container.size; i++) {
        const item = container.getItem(i);
        if (!item) continue;
        if (item.typeId === ITEM_SETTINGS) {
          hasSettings = true;
          if (!isLockedVcItem(item)) {
            container.setItem(i, createLockedVcItem(ITEM_SETTINGS, item.amount));
          }
        } else if (
          item.typeId === ITEM_MIC_MUTE ||
          item.typeId === ITEM_MIC_UNMUTE
        ) {
          hasMicItem = true;
          if (item.typeId !== micItemId || !isLockedVcItem(item)) {
            container.setItem(i, createLockedVcItem(micItemId, item.amount));
          }
        }
      }
    }
  } catch {
    // ignore
  }

  try {
    const equippable = player.getComponent("minecraft:equippable");
    const offhand = equippable?.getEquipment(EquipmentSlot.Offhand);
    if (offhand) {
      if (offhand.typeId === ITEM_SETTINGS) {
        hasSettings = true;
        if (!isLockedVcItem(offhand)) {
          equippable.setEquipment(
            EquipmentSlot.Offhand,
            createLockedVcItem(ITEM_SETTINGS, offhand.amount),
          );
        }
      } else if (
        offhand.typeId === ITEM_MIC_MUTE ||
        offhand.typeId === ITEM_MIC_UNMUTE
      ) {
        hasMicItem = true;
        if (offhand.typeId !== micItemId || !isLockedVcItem(offhand)) {
          equippable.setEquipment(
            EquipmentSlot.Offhand,
            createLockedVcItem(micItemId, offhand.amount),
          );
        }
      }
    }
  } catch {
    // ignore
  }

  // カーソル保持中は読み取りのみ（ドラッグ移動中の増殖を防ぐ）
  try {
    const cursor = player.getComponent("minecraft:cursor_inventory");
    const cursorItem = cursor?.item;
    if (cursorItem) {
      if (cursorItem.typeId === ITEM_SETTINGS) {
        hasSettings = true;
      } else if (
        cursorItem.typeId === ITEM_MIC_MUTE ||
        cursorItem.typeId === ITEM_MIC_UNMUTE
      ) {
        hasMicItem = true;
      }
    }
  } catch {
    // ignore
  }

  return { container, micItemId, hasSettings, hasMicItem };
}

function notifyInventoryFull(player) {
  const now = Date.now();
  const lastAt = fullInvNotifyAt.get(player.id) ?? 0;
  if (now - lastAt < FULL_INV_NOTIFY_COOLDOWN_MS) return;
  fullInvNotifyAt.set(player.id, now);
  showActionBar(
    player,
    "§e[VC] インベントリに空きがないためVCアイテムを配布できません",
  );
}

function ensureVcItemsForPlayer(
  player,
  { immediate = false, notifyOnGive = false } = {},
) {
  const { container, micItemId, hasSettings, hasMicItem } =
    inspectAndUpgradePlayerVcItems(player);
  if (!container) return false;

  let needSettings = false;
  if (hasSettings) {
    missingSettingsStrikes.delete(player.id);
  } else {
    const strikes = (missingSettingsStrikes.get(player.id) ?? 0) + 1;
    missingSettingsStrikes.set(player.id, strikes);
    if (immediate || strikes >= MISSING_GRACE_STRIKES) {
      needSettings = true;
    }
  }

  let needMic = false;
  if (hasMicItem) {
    missingMicStrikes.delete(player.id);
  } else {
    const strikes = (missingMicStrikes.get(player.id) ?? 0) + 1;
    missingMicStrikes.set(player.id, strikes);
    if (immediate || strikes >= MISSING_GRACE_STRIKES) {
      needMic = true;
    }
  }

  if (!needSettings && !needMic) return false;

  let gaveCount = 0;
  let blockedByFull = false;

  try {
    if (needSettings) {
      if (container.emptySlotsCount > 0) {
        const leftover = container.addItem(createLockedVcItem(ITEM_SETTINGS, 1));
        if (!leftover) {
          missingSettingsStrikes.delete(player.id);
          gaveCount += 1;
        } else {
          blockedByFull = true;
        }
      } else {
        blockedByFull = true;
      }
    }

    if (needMic) {
      if (container.emptySlotsCount > 0) {
        const leftover = container.addItem(createLockedVcItem(micItemId, 1));
        if (!leftover) {
          missingMicStrikes.delete(player.id);
          gaveCount += 1;
        } else {
          blockedByFull = true;
        }
      } else {
        blockedByFull = true;
      }
    }
  } catch {
    return false;
  }

  if (blockedByFull) {
    notifyInventoryFull(player);
  }
  if (gaveCount > 0 && notifyOnGive) {
    showActionBar(player, "§b[VC] 設定・ミュートアイテムを配布しました");
  }
  return gaveCount > 0;
}

function distributeVcItemsToAllPlayers(enableAutoGive = true) {
  if (enableAutoGive) {
    setAutoGiveEnabled(true);
  }
  let distributedPlayers = 0;
  for (const player of world.getAllPlayers()) {
    if (ensureVcItemsForPlayer(player, { immediate: true, notifyOnGive: true })) {
      distributedPlayers += 1;
    }
  }
  return distributedPlayers;
}

async function openMicVolumeForm(player) {
  const current = micVolumes.get(player.id) ?? 100;
  const form = new ModalFormData()
    .title(padCenterJa("自分のマイク音量"))
    .slider("マイク音量 (%%)", 0, 200, {
      valueStep: 10,
      defaultValue: current,
    });

  const res = await form.show(player);
  if (res.canceled) return;
  const value = Number(res.formValues?.[0] ?? 100);
  const clamped = Math.max(0, Math.min(200, Math.round(value / 10) * 10));
  micVolumes.set(player.id, clamped);
  syncPlayerVolumeScores(player);
  showActionBar(player, `§a[VC] 自分のマイク音量: ${clamped}%`);
}

async function openPlayerVolumeList(player) {
  const others = world.getAllPlayers().filter((p) => p.id !== player.id);
  if (others.length === 0) {
    const info = new ActionFormData()
      .title(padCenterJa("プレイヤーごとの音量"))
      .body("現在ワールド内に他のプレイヤーがいません。")
      .button(padCenterJa("戻る"));
    await info.show(player);
    await openSettingsMenu(player);
    return;
  }

  const perSpeaker = listenerPlayerVolumes.get(player.id) ?? new Map();
  const form = new ActionFormData()
    .title(padCenterJa("プレイヤーごとの音量"))
    .body("音量を調整するプレイヤーを選んでください。");

  for (const target of others) {
    const pct = perSpeaker.get(target.id) ?? 100;
    form.button(padCenterJa(`${target.name}  (${pct}%%)`));
  }
  form.button(padCenterJa("戻る"));

  const res = await form.show(player);
  if (res.canceled || res.selection === undefined) return;
  if (res.selection >= others.length) {
    await openSettingsMenu(player);
    return;
  }

  const target = others[res.selection];
  const current = perSpeaker.get(target.id) ?? 100;
  const sliderForm = new ModalFormData()
    .title(padCenterJa(`${target.name} の音量`))
    .slider("聞こえる音量 (%%)", 0, 200, {
      valueStep: 10,
      defaultValue: current,
    });

  const sliderRes = await sliderForm.show(player);
  if (sliderRes.canceled) return;

  const value = Number(sliderRes.formValues?.[0] ?? 100);
  const clamped = Math.max(0, Math.min(200, Math.round(value / 10) * 10));
  if (!listenerPlayerVolumes.has(player.id)) {
    listenerPlayerVolumes.set(player.id, new Map());
  }
  listenerPlayerVolumes.get(player.id).set(target.id, clamped);
  syncPlayerVolumeScores(player);
  showActionBar(player, `§a[VC] ${target.name} の音量: ${clamped}%`);
}

async function openSettingsMenu(player) {
  const muted = player.hasTag(MUTED_TAG);
  const textMuted = isPlayerMutedForText(player);
  const micPct = micVolumes.get(player.id) ?? 100;
  const textBtnLabel = !proximityTextConfig.enabled
    ? "近接テキスト (OFF)"
    : proximityTextConfig.muteOnly && !textMuted
      ? "近接テキストを送る (ミュート時)"
      : "近接テキストを送る";
  const form = new ActionFormData()
    .title(padCenterJa("VC 設定"))
    .body(
      `マイク状態: ${textMuted ? "§cミュート中§r" : "§aON§r"}\n` +
        `自分のマイク音量: ${micPct}%%`,
    )
    .button(padCenterJa("自分のマイク音量"))
    .button(padCenterJa("プレイヤーごとの音量"))
    .button(padCenterJa(muted ? "マイクミュートを解除" : "マイクをミュートにする"))
    .button(padCenterJa(textBtnLabel))
    .button(padCenterJa("音量設定をリセット (100%%)"));

  const res = await form.show(player);
  if (res.canceled || res.selection === undefined) return;

  switch (res.selection) {
    case 0:
      await openMicVolumeForm(player);
      break;
    case 1:
      await openPlayerVolumeList(player);
      break;
    case 2:
      setPlayerMuted(player, !muted);
      break;
    case 3:
      await openProximityTextForm(player);
      break;
    case 4:
      resetPlayerVolumeScores(player);
      showActionBar(player, "§b[VC] 音量設定をすべて 100% に戻しました");
      break;
    default:
      break;
  }
}

// カスタムコマンド登録 (/vc item, /vc item off, /vc settings, /vc mute, /vc unmute)
system.beforeEvents.startup.subscribe((ev) => {
  const registry = ev.customCommandRegistry;
  registry.registerEnum("pvc:vc_action", [
    "item",
    "item_off",
    "text",
    "text_off",
    "settings",
    "mute",
    "unmute",
  ]);
  registry.registerEnum("pvc:vc_toggle", ["on", "off"]);

  registry.registerCommand(
    {
      name: "pvc:vc",
      description: "VC設定アイテムの配布・自動復旧や設定操作を行います。",
      permissionLevel: CommandPermissionLevel.GameDirectors,
      mandatoryParameters: [
        { name: "pvc:vc_action", type: CustomCommandParamType.Enum },
      ],
      optionalParameters: [
        { name: "pvc:vc_toggle", type: CustomCommandParamType.Enum },
      ],
    },
    (origin, action, toggle) => {
      if (action === "item" && toggle !== "off") {
        system.run(() => {
          distributeVcItemsToAllPlayers(true);
        });
        return {
          status: CustomCommandStatus.Success,
          message:
            "[VC] 全員へロック付きVCアイテムを配布し、自動復旧を有効にしました。",
        };
      }

      if (action === "item_off" || (action === "item" && toggle === "off")) {
        system.run(() => {
          setAutoGiveEnabled(false);
        });
        return {
          status: CustomCommandStatus.Success,
          message: "[VC] VCアイテムの自動復旧を停止しました。",
        };
      }

      if (action === "text" && toggle !== "off") {
        const sourcePlayer =
          origin.sourceEntity?.typeId === "minecraft:player"
            ? origin.sourceEntity
            : origin.initiator?.typeId === "minecraft:player"
              ? origin.initiator
              : null;
        system.run(() => {
          setProximityTextEnabled(true);
          if (sourcePlayer) {
            showActionBar(sourcePlayer, "§a[VC] 近接テキストをONにしました");
          }
        });
        return {
          status: CustomCommandStatus.Success,
          message: "[VC] 近接テキストをONにしました。",
        };
      }

      if (action === "text_off" || (action === "text" && toggle === "off")) {
        const sourcePlayer =
          origin.sourceEntity?.typeId === "minecraft:player"
            ? origin.sourceEntity
            : origin.initiator?.typeId === "minecraft:player"
              ? origin.initiator
              : null;
        system.run(() => {
          setProximityTextEnabled(false);
          if (sourcePlayer) {
            showActionBar(sourcePlayer, "§e[VC] 近接テキストをOFFにしました");
          }
        });
        return {
          status: CustomCommandStatus.Success,
          message: "[VC] 近接テキストをOFFにしました。",
        };
      }

      const entity = origin.sourceEntity ?? origin.initiator;
      if (!entity || entity.typeId !== "minecraft:player") {
        return {
          status: CustomCommandStatus.Failure,
          message: "[VC] このサブコマンドはプレイヤーから実行してください。",
        };
      }

      if (action === "settings") {
        system.run(() => {
          void openSettingsMenu(entity);
        });
        return {
          status: CustomCommandStatus.Success,
          message: "[VC] 設定画面を開きました。",
        };
      }

      if (action === "mute") {
        system.run(() => {
          setPlayerMuted(entity, true);
        });
        return {
          status: CustomCommandStatus.Success,
          message: "[VC] マイクをミュートにしました。",
        };
      }

      if (action === "unmute") {
        system.run(() => {
          setPlayerMuted(entity, false);
        });
        return {
          status: CustomCommandStatus.Success,
          message: "[VC] マイクミュートを解除しました。",
        };
      }

      return {
        status: CustomCommandStatus.Failure,
        message: "[VC] 不明なサブコマンドです。",
      };
    },
  );

  // ミュート専用・近接テキストコマンド (/t <文章>) - 全プレイヤー利用可能
  registry.registerCommand(
    {
      name: "pvc:t",
      description: "ミュート中に近くのプレイヤーだけへテキストメッセージを送ります。",
      permissionLevel: CommandPermissionLevel.Any,
      mandatoryParameters: [
        { name: "message", type: CustomCommandParamType.String },
      ],
      optionalParameters: [
        { name: "part2", type: CustomCommandParamType.String },
        { name: "part3", type: CustomCommandParamType.String },
        { name: "part4", type: CustomCommandParamType.String },
      ],
    },
    (origin, message, part2, part3, part4) => {
      const entity = origin.sourceEntity ?? origin.initiator;
      if (!entity || entity.typeId !== "minecraft:player") {
        return {
          status: CustomCommandStatus.Failure,
          message: "[近接テキスト] プレイヤーから実行してください。",
        };
      }
      const fullMsg = [message, part2, part3, part4]
        .filter((v) => typeof v === "string" && v.trim().length > 0)
        .join(" ");
      system.run(() => {
        sendProximityText(entity, fullMsg);
      });
      return {
        status: CustomCommandStatus.Success,
      };
    },
  );
});

// 通常チャット連動（近接テキスト ON かつ対象プレイヤーなら全体チャットをキャンセルして近接配信、OFF なら通常の全体チャット）
if (world.beforeEvents?.chatSend) {
  world.beforeEvents.chatSend.subscribe((ev) => {
    if (!proximityTextConfig.enabled) return;
    const sender = ev.sender;
    if (!sender) return;
    if (proximityTextConfig.muteOnly && !isPlayerMutedForText(sender)) return;
    const msg = String(ev.message ?? "").trim();
    if (!msg) return;
    ev.cancel = true;
    system.run(() => {
      sendProximityText(sender, msg);
    });
  });
}

// アイテム使用イベント（歯車設定・ミュート/解除切り替え）
world.afterEvents.itemUse.subscribe((ev) => {
  const player = ev.source;
  const item = ev.itemStack;
  if (!player || !item) return;

  if (item.typeId === ITEM_SETTINGS) {
    system.run(() => {
      void openSettingsMenu(player);
    });
  } else if (item.typeId === ITEM_MIC_MUTE) {
    system.run(() => {
      setPlayerMuted(player, true, player.selectedSlotIndex);
    });
  } else if (item.typeId === ITEM_MIC_UNMUTE) {
    system.run(() => {
      setPlayerMuted(player, false, player.selectedSlotIndex);
    });
  }
});

// コマンド起動 (/scriptevent pvc:cfg, pvc:item, pvc:item_off, pvc:text_on, pvc:text_off, pvc:settings, pvc:give, pvc:mute, pvc:unmute)
system.afterEvents.scriptEventReceive.subscribe((ev) => {
  if (ev.id === "pvc:cfg") {
    applyProximityTextConfigJson(ev.message);
    return;
  }
  if (ev.id === "pvc:text_on") {
    system.run(() => {
      setProximityTextEnabled(true);
    });
    return;
  }
  if (ev.id === "pvc:text_off") {
    system.run(() => {
      setProximityTextEnabled(false);
    });
    return;
  }
  if (ev.id === "pvc:item") {
    system.run(() => {
      distributeVcItemsToAllPlayers(true);
    });
    return;
  }
  if (ev.id === "pvc:item_off") {
    system.run(() => {
      setAutoGiveEnabled(false);
    });
    return;
  }

  const entity = ev.sourceEntity;
  if (!entity || entity.typeId !== "minecraft:player") return;
  const player = entity;

  switch (ev.id) {
    case "pvc:settings":
      system.run(() => {
        void openSettingsMenu(player);
      });
      break;
    case "pvc:give":
      system.run(() => {
        ensureVcItemsForPlayer(player, { immediate: true, notifyOnGive: true });
      });
      break;
    case "pvc:mute":
      system.run(() => {
        setPlayerMuted(player, true);
      });
      break;
    case "pvc:unmute":
      system.run(() => {
        setPlayerMuted(player, false);
      });
      break;
    default:
      break;
  }
});

// 自動復旧フック（参加・リスポーン時 & 定期チェック）
world.afterEvents.playerSpawn.subscribe((ev) => {
  if (!isAutoGiveEnabled()) return;
  const player = ev.player;
  system.runTimeout(() => {
    try {
      ensureVcItemsForPlayer(player, { immediate: true, notifyOnGive: true });
    } catch {
      // ignore
    }
  }, 10);
});

world.afterEvents.playerLeave.subscribe((ev) => {
  missingSettingsStrikes.delete(ev.playerId);
  missingMicStrikes.delete(ev.playerId);
  fullInvNotifyAt.delete(ev.playerId);
  lastProximityTextAt.delete(ev.playerId);
});

system.runInterval(() => {
  if (!isAutoGiveEnabled()) return;
  try {
    for (const player of world.getAllPlayers()) {
      ensureVcItemsForPlayer(player, { immediate: false, notifyOnGive: true });
    }
  } catch {
    // 次周期で再試行
  }
}, ITEM_ENSURE_INTERVAL_TICKS);

system.runInterval(() => {
  try {
    updateWallOcclusionTags();
  } catch {
    // 次周期で再試行
  }
}, CHECK_INTERVAL_TICKS);
