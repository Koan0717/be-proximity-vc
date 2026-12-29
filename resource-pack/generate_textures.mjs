// 外部パッケージ不要の 16x16 ドット絵 PNG テクスチャ生成スクリプト
// 使い方: node resource-pack/generate_textures.mjs
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const itemsDir = path.join(__dirname, "textures", "items");
fs.mkdirSync(itemsDir, { recursive: true });

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0; // filter none
    rgba.copy(raw, y * (1 + width * 4) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function renderSprite(rows, palette) {
  const h = rows.length;
  const w = rows[0].length;
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ch = rows[y][x];
      const color = palette[ch] ?? [0, 0, 0, 0];
      const off = (y * w + x) * 4;
      rgba[off] = color[0];
      rgba[off + 1] = color[1];
      rgba[off + 2] = color[2];
      rgba[off + 3] = color[3];
    }
  }
  return { width: w, height: h, rgba };
}

function upscale(sprite, scale) {
  const w = sprite.width * scale;
  const h = sprite.height * scale;
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = Math.floor(x / scale);
      const sy = Math.floor(y / scale);
      const srcOff = (sy * sprite.width + sx) * 4;
      const dstOff = (y * w + x) * 4;
      rgba[dstOff] = sprite.rgba[srcOff];
      rgba[dstOff + 1] = sprite.rgba[srcOff + 1];
      rgba[dstOff + 2] = sprite.rgba[srcOff + 2];
      rgba[dstOff + 3] = sprite.rgba[srcOff + 3];
    }
  }
  return { width: w, height: h, rgba };
}

// ⚙️ 設定歯車 (16x16, 8枚歯・対称・中央丸穴・マイクラ風メタル質感)
const gearPalette = {
  ".": [0, 0, 0, 0],
  "o": [28, 34, 46, 255],     // 濃い縁取り
  "d": [100, 116, 139, 255],  // 影（右下）
  "m": [160, 174, 192, 255],  // 中間シルバー
  "l": [226, 232, 240, 255],  // ハイライト（左上）
  "w": [248, 250, 252, 255],  // 最明部
};
const gearRows = [
  "......oooo......",
  ".....olwwmo.....",
  ".ooo.olllmo.ooo.",
  ".olloolllmmomdo.",
  ".ollmllllllmdmo.",
  "..ollmmoooomdo..",
  "oollmo....omddoo",
  "olllmo....omddmo",
  "olmmmo....omddmo",
  "ooddmo....omddoo",
  "..odmmoooomdmo..",
  ".odmdddddddmdmo.",
  ".oddmmdmmddomdo.",
  ".ooo.oddddo.ooo.",
  ".....oddddo.....",
  "......oooo......",
];

// 🎤 マイクミュート用（緑＝現在マイクON、使用するとミュート）(16x16)
const micMutePalette = {
  ".": [0, 0, 0, 0],
  "o": [16, 36, 26, 255],
  "g": [46, 204, 135, 255],
  "l": [167, 243, 208, 255],
  "d": [16, 138, 88, 255],
  "s": [160, 174, 192, 255],
  "w": [226, 232, 240, 255],
  "k": [71, 85, 105, 255],
};
const micMuteRows = [
  "......oooo......",
  ".....olgggo.....",
  ".....olllgo.....",
  ".....olggdo.....",
  ".....olllgo.....",
  "..oo.olggdo.oo..",
  "..ow.odggdo.so..",
  "..ow..oooo..so..",
  "...ow..oo..so...",
  "....owwsssso....",
  "......osso......",
  "......okko......",
  "......okko......",
  "....oowwwsoo....",
  "....okkkkkko....",
  "................",
];

// 🔇 マイクミュート解除用（赤＋斜線＝現在ミュート中、使用すると解除）(16x16)
const micUnmutePalette = {
  ".": [0, 0, 0, 0],
  "o": [46, 16, 20, 255],
  "r": [239, 68, 68, 255],
  "l": [252, 165, 165, 255],
  "d": [185, 28, 28, 255],
  "s": [160, 174, 192, 255],
  "w": [226, 232, 240, 255],
  "k": [71, 85, 105, 255],
  "x": [255, 255, 255, 255],
};
const micUnmuteRows = [
  ".oo...oooo......",
  "oxro.olrrro.....",
  ".oxroolrrro.....",
  "..oxrolrrdo.....",
  "...oxrorrdo.....",
  "..ooxrrdddo.oo..",
  "..ow.oxrldo.so..",
  "..ow..oxro..so..",
  "...ow..oxro.so..",
  "....owwsorxso...",
  "......osoxro....",
  "......okkoxro...",
  "......okkooxro..",
  "....oowwws.oxro.",
  "....okkkkkk.oo..",
  "................",
];

const gear = renderSprite(gearRows, gearPalette);
const micMute = renderSprite(micMuteRows, micMutePalette);
const micUnmute = renderSprite(micUnmuteRows, micUnmutePalette);

fs.writeFileSync(path.join(itemsDir, "pvc_settings_gear.png"), encodePng(gear.width, gear.height, gear.rgba));
fs.writeFileSync(path.join(itemsDir, "pvc_mic_mute.png"), encodePng(micMute.width, micMute.height, micMute.rgba));
fs.writeFileSync(path.join(itemsDir, "pvc_mic_unmute.png"), encodePng(micUnmute.width, micUnmute.height, micUnmute.rgba));

const icon = upscale(gear, 4);
fs.writeFileSync(path.join(__dirname, "pack_icon.png"), encodePng(icon.width, icon.height, icon.rgba));

console.log("Generated textures in", itemsDir);
