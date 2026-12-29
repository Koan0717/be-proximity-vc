import { ItemStack, system, world } from "@minecraft/server";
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
 * インベントリ内のミュート/解除アイテムを現在の状態に揃える。
 */
function syncMuteItemsInInventory(player, muted) {
  const fromId = muted ? ITEM_MIC_MUTE : ITEM_MIC_UNMUTE;
  const toId = muted ? ITEM_MIC_UNMUTE : ITEM_MIC_MUTE;
  try {
    const inv = player.getComponent("minecraft:inventory");
    const container = inv?.container;
    if (!container) return;
    for (let i = 0; i < container.size; i++) {
      const item = container.getItem(i);
      if (item && item.typeId === fromId) {
        container.setItem(i, new ItemStack(toId, item.amount));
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
        if (current && (current.typeId === ITEM_MIC_MUTE || current.typeId === ITEM_MIC_UNMUTE)) {
          container.setItem(preferredSlot, new ItemStack(targetId, 1));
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
  try {
    player.onScreenDisplay.setActionBar(msg);
  } catch {
    // ignore
  }
}

function giveVcItems(player) {
  try {
    const inv = player.getComponent("minecraft:inventory");
    const container = inv?.container;
    if (!container) return;

    const muted = player.hasTag(MUTED_TAG);
    const micItemId = muted ? ITEM_MIC_UNMUTE : ITEM_MIC_MUTE;

    let hasSettings = false;
    let hasMicItem = false;
    for (let i = 0; i < container.size; i++) {
      const item = container.getItem(i);
      if (!item) continue;
      if (item.typeId === ITEM_SETTINGS) hasSettings = true;
      if (item.typeId === ITEM_MIC_MUTE || item.typeId === ITEM_MIC_UNMUTE) hasMicItem = true;
    }

    if (!hasSettings) container.addItem(new ItemStack(ITEM_SETTINGS, 1));
    if (!hasMicItem) container.addItem(new ItemStack(micItemId, 1));
    player.onScreenDisplay.setActionBar("§b[VC] 設定・ミュートアイテムを付与しました");
  } catch {
    // ignore
  }
}

async function openMicVolumeForm(player) {
  const current = micVolumes.get(player.id) ?? 100;
  const form = new ModalFormData()
    .title("自分のマイク音量")
    .slider("マイク音量 (%)", 0, 200, 10, current);

  const res = await form.show(player);
  if (res.canceled) return;
  const value = Number(res.formValues?.[0] ?? 100);
  const clamped = Math.max(0, Math.min(200, Math.round(value / 10) * 10));
  micVolumes.set(player.id, clamped);
  syncPlayerVolumeScores(player);
  player.onScreenDisplay.setActionBar(`§a[VC] 自分のマイク音量: ${clamped}%`);
}

async function openPlayerVolumeList(player) {
  const others = world.getAllPlayers().filter((p) => p.id !== player.id);
  if (others.length === 0) {
    const info = new ActionFormData()
      .title("プレイヤーごとの音量")
      .body("現在ワールド内に他のプレイヤーがいません。")
      .button("戻る");
    await info.show(player);
    await openSettingsMenu(player);
    return;
  }

  const perSpeaker = listenerPlayerVolumes.get(player.id) ?? new Map();
  const form = new ActionFormData()
    .title("プレイヤーごとの音量")
    .body("音量を調整するプレイヤーを選んでください。");

  for (const target of others) {
    const pct = perSpeaker.get(target.id) ?? 100;
    form.button(`${target.name}  (${pct}%)`);
  }
  form.button("戻る");

  const res = await form.show(player);
  if (res.canceled || res.selection === undefined) return;
  if (res.selection >= others.length) {
    await openSettingsMenu(player);
    return;
  }

  const target = others[res.selection];
  const current = perSpeaker.get(target.id) ?? 100;
  const sliderForm = new ModalFormData()
    .title(`${target.name} の音量`)
    .slider("聞こえる音量 (%)", 0, 200, 10, current);

  const sliderRes = await sliderForm.show(player);
  if (sliderRes.canceled) return;

  const value = Number(sliderRes.formValues?.[0] ?? 100);
  const clamped = Math.max(0, Math.min(200, Math.round(value / 10) * 10));
  if (!listenerPlayerVolumes.has(player.id)) {
    listenerPlayerVolumes.set(player.id, new Map());
  }
  listenerPlayerVolumes.get(player.id).set(target.id, clamped);
  syncPlayerVolumeScores(player);
  player.onScreenDisplay.setActionBar(`§a[VC] ${target.name} の音量: ${clamped}%`);
}

async function openSettingsMenu(player) {
  const muted = player.hasTag(MUTED_TAG);
  const micPct = micVolumes.get(player.id) ?? 100;
  const form = new ActionFormData()
    .title("VC 設定")
    .body(
      `マイク状態: ${muted ? "§cミュート中" : "§aON"}\n` +
        `自分のマイク音量: ${micPct}%`,
    )
    .button("自分のマイク音量")
    .button("プレイヤーごとの音量")
    .button(muted ? "マイクミュートを解除" : "マイクをミュートにする")
    .button("音量設定をリセット (100%)");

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
      player.onScreenDisplay.setActionBar("§b[VC] 音量設定をすべて 100% に戻しました");
      break;
    default:
      break;
  }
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

// コマンド起動 (/scriptevent pvc:settings, pvc:give, pvc:mute, pvc:unmute)
system.afterEvents.scriptEventReceive.subscribe((ev) => {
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
        giveVcItems(player);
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

system.runInterval(() => {
  try {
    updateWallOcclusionTags();
  } catch {
    // 次周期で再試行
  }
}, CHECK_INTERVAL_TICKS);
