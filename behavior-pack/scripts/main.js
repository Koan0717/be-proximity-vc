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
  const micPct = micVolumes.get(player.id) ?? 100;
  const form = new ActionFormData()
    .title(padCenterJa("VC 設定"))
    .body(
      `マイク状態: ${muted ? "§cミュート中§r" : "§aON§r"}\n` +
        `自分のマイク音量: ${micPct}%%`,
    )
    .button(padCenterJa("自分のマイク音量"))
    .button(padCenterJa("プレイヤーごとの音量"))
    .button(padCenterJa(muted ? "マイクミュートを解除" : "マイクをミュートにする"))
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
});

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

// コマンド起動 (/scriptevent pvc:item, pvc:item_off, pvc:settings, pvc:give, pvc:mute, pvc:unmute)
system.afterEvents.scriptEventReceive.subscribe((ev) => {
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
