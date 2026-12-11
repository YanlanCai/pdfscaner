/* 產生 App 圖示 PNG（不需任何套件）：node tools/make-icons.js */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CRC_TABLE = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// 以 0~1 座標描述圖形，回傳該點顏色 [r,g,b,a] 或 null
function inRoundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r), cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
function inRect(x, y, x0, y0, x1, y1) { return x >= x0 && x <= x1 && y >= y0 && y <= y1; }

function shade(x, y, maskable) {
  const bgR = maskable ? 0 : 0.2;
  const inBg = maskable ? true : inRoundRect(x, y, 0, 0, 1, 1, bgR);
  if (!inBg) return null;
  // 縮放內容（maskable 需留安全區）
  const k = maskable ? 0.72 : 0.86;
  const u = (x - 0.5) / k + 0.5, v = (y - 0.5) / k + 0.5;
  const t = y;
  let col = [14 + (56 - 14) * (1 - t), 165 + (189 - 165) * (1 - t), 233 + (248 - 233) * (1 - t), 255];

  // 掃描框角
  const L = 0.17, W = 0.055, a = 0.1, b = 0.9;
  const corner =
    (inRect(u, v, a, a, a + L, a + W) || inRect(u, v, a, a, a + W, a + L)) ||
    (inRect(u, v, b - L, a, b, a + W) || inRect(u, v, b - W, a, b, a + L)) ||
    (inRect(u, v, a, b - W, a + L, b) || inRect(u, v, a, b - L, a + W, b)) ||
    (inRect(u, v, b - L, b - W, b, b) || inRect(u, v, b - W, b - L, b, b));
  if (corner) return [255, 255, 255, 255];

  // 紙張（右上折角）
  const px0 = 0.27, py0 = 0.2, px1 = 0.73, py1 = 0.8, fold = 0.13;
  if (inRoundRect(u, v, px0, py0, px1, py1, 0.03)) {
    const fa = u - (px1 - fold), fc = v - py0;
    if (fa > 0 && fc < fold && fa > fc) return col; // 折角切掉的部分
    if (fa > 0 && fc < fold) return [186, 230, 253, 255]; // 折角
    // 文字線條
    const lines = [0.42, 0.52, 0.62];
    for (let i = 0; i < lines.length; i++) {
      const lx1 = i === 2 ? 0.55 : 0.64;
      if (inRoundRect(u, v, 0.36, lines[i] - 0.022, lx1, lines[i] + 0.022, 0.02)) return [14, 116, 144, 255];
    }
    return [255, 255, 255, 255];
  }
  return col;
}

function render(size, maskable) {
  const buf = Buffer.alloc(size * size * 4);
  const SS = 4;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const c = shade((x + (sx + 0.5) / SS) / size, (y + (sy + 0.5) / SS) / size, maskable);
      if (c) { r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3]; }
    }
    const o = (y * size + x) * 4;
    if (a) { buf[o] = r / a; buf[o + 1] = g / a; buf[o + 2] = b / a; }
    buf[o + 3] = a / (SS * SS);
  }
  return png(size, buf);
}

const out = path.join(__dirname, '..', 'app', 'icons');
fs.mkdirSync(out, { recursive: true });
for (const [name, size, maskable] of [
  ['icon-192.png', 192, false], ['icon-512.png', 512, false],
  ['icon-maskable-512.png', 512, true], ['icon-180.png', 180, true],
]) {
  fs.writeFileSync(path.join(out, name), render(size, maskable));
  console.log('已產生', name);
}
