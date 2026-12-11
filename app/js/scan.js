/*
 * 掃描影像處理：文件邊緣偵測、透視校正、濾鏡、旋轉
 * 角點以 0~1 的比例座標表示：[tl, tr, br, bl]，每點 {x, y}
 */
(function (root) {
  'use strict';

  const FULL_CORNERS = () => [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
  const INSET_CORNERS = (d = 0.04) => [{ x: d, y: d }, { x: 1 - d, y: d }, { x: 1 - d, y: 1 - d }, { x: d, y: 1 - d }];

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  /** 讀取圖片檔並縮到長邊 maxSide，回傳 canvas（自動套用 EXIF 方向） */
  async function loadImage(file, maxSide = 3000) {
    let src;
    try {
      src = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch (e) {
      src = await new Promise((resolve, reject) => {
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('無法讀取圖片')); };
        img.src = url;
      });
    }
    const w = src.width, h = src.height;
    const s = Math.min(1, maxSide / Math.max(w, h));
    const c = makeCanvas(w * s, h * s);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, c.width, c.height);
    if (src.close) src.close();
    return c;
  }

  function toGray(data, n) {
    const g = new Uint8ClampedArray(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
    return g;
  }

  function boxBlur(src, w, h, r) {
    const tmp = new Float32Array(w * h), out = new Uint8ClampedArray(w * h);
    const k = r * 2 + 1;
    for (let y = 0; y < h; y++) {
      let acc = 0;
      for (let x = -r; x <= r; x++) acc += src[y * w + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) {
        tmp[y * w + x] = acc / k;
        acc += src[y * w + Math.min(w - 1, x + r + 1)] - src[y * w + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = acc / k;
        acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
      }
    }
    return out;
  }

  function otsu(gray) {
    const hist = new Array(256).fill(0);
    for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
    const total = gray.length;
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = 0, thr = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (!wB) continue;
      const wF = total - wB;
      if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; thr = t; }
    }
    return thr;
  }

  /**
   * 自動偵測文件四角：縮小 → 灰階 → 模糊 → Otsu 二值化 → 找最大亮色連通區
   * → 取極值點（x+y 最小/最大、x−y 最小/最大）作為四角。偵測失敗回傳 null。
   */
  function detectCorners(canvas) {
    const S = 360;
    const s = Math.min(1, S / Math.max(canvas.width, canvas.height));
    const w = Math.max(8, Math.round(canvas.width * s)), h = Math.max(8, Math.round(canvas.height * s));
    const small = makeCanvas(w, h);
    const sctx = small.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(canvas, 0, 0, w, h);
    const { data } = sctx.getImageData(0, 0, w, h);
    const gray = boxBlur(toGray(data, w * h), w, h, 2);
    const thr = otsu(gray);

    const tryMask = (bright) => {
      const mask = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) mask[i] = bright ? (gray[i] > thr ? 1 : 0) : (gray[i] <= thr ? 1 : 0);
      // 找最大連通區
      const label = new Int32Array(w * h);
      const stack = new Int32Array(w * h);
      let bestId = 0, bestSize = 0, id = 0;
      for (let i = 0; i < w * h; i++) {
        if (!mask[i] || label[i]) continue;
        id++;
        let sp = 0, size = 0;
        stack[sp++] = i; label[i] = id;
        while (sp) {
          const p = stack[--sp]; size++;
          const x = p % w, y = (p / w) | 0;
          if (x > 0 && mask[p - 1] && !label[p - 1]) { label[p - 1] = id; stack[sp++] = p - 1; }
          if (x < w - 1 && mask[p + 1] && !label[p + 1]) { label[p + 1] = id; stack[sp++] = p + 1; }
          if (y > 0 && mask[p - w] && !label[p - w]) { label[p - w] = id; stack[sp++] = p - w; }
          if (y < h - 1 && mask[p + w] && !label[p + w]) { label[p + w] = id; stack[sp++] = p + w; }
        }
        if (size > bestSize) { bestSize = size; bestId = id; }
      }
      const ratio = bestSize / (w * h);
      if (ratio < 0.12 || ratio > 0.97) return null;
      // 若區域幾乎碰到全部四邊，代表是背景而非文件
      let touch = 0;
      const edge = { t: false, b: false, l: false, r: false };
      for (let x = 0; x < w; x++) { if (label[x] === bestId) edge.t = true; if (label[(h - 1) * w + x] === bestId) edge.b = true; }
      for (let y = 0; y < h; y++) { if (label[y * w] === bestId) edge.l = true; if (label[y * w + w - 1] === bestId) edge.r = true; }
      touch = edge.t + edge.b + edge.l + edge.r;
      if (touch >= 3) return null;

      let tl = null, tr = null, br = null, bl = null;
      let minS = Infinity, maxS = -Infinity, minD = Infinity, maxD = -Infinity;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (label[y * w + x] !== bestId) continue;
        const sm = x + y, df = x - y;
        if (sm < minS) { minS = sm; tl = { x, y }; }
        if (sm > maxS) { maxS = sm; br = { x, y }; }
        if (df > maxD) { maxD = df; tr = { x, y }; }
        if (df < minD) { minD = df; bl = { x, y }; }
      }
      const quad = [tl, tr, br, bl].map(p => ({ x: (p.x + 0.5) / w, y: (p.y + 0.5) / h }));
      // 面積檢查（鞋帶公式）
      let area = 0;
      for (let i = 0; i < 4; i++) {
        const a = quad[i], b = quad[(i + 1) % 4];
        area += a.x * b.y - b.x * a.y;
      }
      area = Math.abs(area) / 2;
      if (area < 0.1) return null;
      // 必須是凸四邊形（各邊外積同號）
      let sign = 0;
      for (let i = 0; i < 4; i++) {
        const p0 = quad[i], p1 = quad[(i + 1) % 4], p2 = quad[(i + 2) % 4];
        const cr = (p1.x - p0.x) * (p2.y - p1.y) - (p1.y - p0.y) * (p2.x - p1.x);
        const sg = Math.sign(cr);
        if (!sg || (sign && sg !== sign)) return null;
        sign = sg;
      }
      // 文件應大致填滿四邊形：連通區面積 / 四邊形面積
      const fill = ratio / area;
      if (fill < 0.85 || fill > 1.15) return null;
      return { quad, score: ratio };
    };

    const r = tryMask(true) || tryMask(false);
    return r ? r.quad : null;
  }

  /** 解 8x8 線性系統，求把單位矩形映射到四邊形的單應性矩陣 */
  function homography(srcPts, dstPts) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const { x, y } = srcPts[i], { x: u, y: v } = dstPts[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    const n = 8;
    for (let col = 0; col < n; col++) {
      let piv = col;
      for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
      [A[col], A[piv]] = [A[piv], A[col]]; [b[col], b[piv]] = [b[piv], b[col]];
      const d = A[col][col];
      if (Math.abs(d) < 1e-12) throw new Error('角點無效');
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const f = A[r][col] / d;
        if (!f) continue;
        for (let c = col; c < n; c++) A[r][c] -= f * A[col][c];
        b[r] -= f * b[col];
      }
    }
    const h = b.map((v, i) => v / A[i][i]);
    return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  }

  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  /** 透視校正，輸出長邊不超過 maxSide 的 canvas */
  function warp(srcCanvas, corners, maxSide) {
    const W = srcCanvas.width, H = srcCanvas.height;
    const pts = corners.map(p => ({ x: p.x * W, y: p.y * H }));
    const isFull = corners.every((p, i) => {
      const f = FULL_CORNERS()[i];
      return Math.abs(p.x - f.x) < 1e-3 && Math.abs(p.y - f.y) < 1e-3;
    });

    let outW = Math.max(dist(pts[0], pts[1]), dist(pts[3], pts[2]));
    let outH = Math.max(dist(pts[0], pts[3]), dist(pts[1], pts[2]));
    const s = Math.min(1, maxSide / Math.max(outW, outH));
    outW = Math.max(1, Math.round(outW * s));
    outH = Math.max(1, Math.round(outH * s));
    const out = makeCanvas(outW, outH);
    const octx = out.getContext('2d', { willReadFrequently: true });

    if (isFull) {
      octx.imageSmoothingQuality = 'high';
      octx.drawImage(srcCanvas, 0, 0, outW, outH);
      return out;
    }

    // 若輸出比來源小很多，先縮小來源以減少取樣鋸齒與運算量
    let src = srcCanvas, sx = 1;
    const ratio = Math.max(outW, outH) / Math.max(dist(pts[0], pts[2]), 1);
    if (ratio < 0.5) {
      sx = Math.max(ratio * 1.5, 0.05);
      src = makeCanvas(W * sx, H * sx);
      const c = src.getContext('2d');
      c.imageSmoothingQuality = 'high';
      c.drawImage(srcCanvas, 0, 0, src.width, src.height);
    }
    const sw = src.width, sh = src.height;
    const sdata = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sw, sh).data;
    const kx = sw / W, ky = sh / H;
    const dstPts = pts.map(p => ({ x: p.x * kx, y: p.y * ky }));
    const Hm = homography(
      [{ x: 0, y: 0 }, { x: outW, y: 0 }, { x: outW, y: outH }, { x: 0, y: outH }],
      dstPts
    );

    const img = octx.createImageData(outW, outH);
    const d = img.data;
    let o = 0;
    for (let y = 0; y < outH; y++) {
      const yy = y + 0.5;
      for (let x = 0; x < outW; x++, o += 4) {
        const xx = x + 0.5;
        const den = Hm[6] * xx + Hm[7] * yy + 1;
        let u = (Hm[0] * xx + Hm[1] * yy + Hm[2]) / den - 0.5;
        let v = (Hm[3] * xx + Hm[4] * yy + Hm[5]) / den - 0.5;
        if (u < 0) u = 0; else if (u > sw - 1) u = sw - 1;
        if (v < 0) v = 0; else if (v > sh - 1) v = sh - 1;
        const x0 = u | 0, y0 = v | 0;
        const x1 = x0 + 1 < sw ? x0 + 1 : x0, y1 = y0 + 1 < sh ? y0 + 1 : y0;
        const fx = u - x0, fy = v - y0;
        const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4, i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
        d[o] = sdata[i00] * w00 + sdata[i10] * w10 + sdata[i01] * w01 + sdata[i11] * w11;
        d[o + 1] = sdata[i00 + 1] * w00 + sdata[i10 + 1] * w10 + sdata[i01 + 1] * w01 + sdata[i11 + 1] * w11;
        d[o + 2] = sdata[i00 + 2] * w00 + sdata[i10 + 2] * w10 + sdata[i01 + 2] * w01 + sdata[i11 + 2] * w11;
        d[o + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);
    return out;
  }

  function percentiles(gray, lo, hi) {
    const hist = new Uint32Array(256);
    for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
    const n = gray.length;
    let acc = 0, pLo = 0, pHi = 255;
    for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= n * lo) { pLo = i; break; } }
    acc = 0;
    for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc >= n * (1 - hi)) { pHi = i; break; } }
    if (pHi - pLo < 30) { pLo = Math.max(0, pLo - 15); pHi = Math.min(255, pHi + 15); }
    return [pLo, pHi];
  }

  /**
   * 光線均勻化：估計每個色版的「紙張背景」亮度（分塊平均 → 最大值濾波去掉文字 → 模糊 → 雙線性放大），
   * 再以 像素 / 背景 正規化。可去除陰影、光線漸層與紙張偏色（等同白平衡）。
   */
  function normalizeIllumination(d, w, h) {
    const bs = Math.max(8, Math.ceil(Math.max(w, h) / 40));
    const gw = Math.ceil(w / bs), gh = Math.ceil(h / bs);
    const grids = [new Float32Array(gw * gh), new Float32Array(gw * gh), new Float32Array(gw * gh)];
    const counts = new Float32Array(gw * gh);
    const lumMean = new Float32Array(gw * gh), lumCnt = new Float32Array(gw * gh);
    const lum = (o) => d[o] * 0.3 + d[o + 1] * 0.59 + d[o + 2] * 0.11;
    // 第一輪：每塊平均亮度
    for (let y = 0; y < h; y++) {
      const gy = (y / bs) | 0;
      for (let x = 0; x < w; x++) {
        const gi = gy * gw + ((x / bs) | 0);
        lumMean[gi] += lum((y * w + x) * 4); lumCnt[gi]++;
      }
    }
    for (let i = 0; i < lumMean.length; i++) lumMean[i] /= lumCnt[i];
    // 第二輪：只用比平均亮的像素（紙張）估計背景色
    for (let y = 0; y < h; y++) {
      const gy = (y / bs) | 0;
      for (let x = 0; x < w; x++) {
        const gi = gy * gw + ((x / bs) | 0), o = (y * w + x) * 4;
        if (lum(o) < lumMean[gi]) continue;
        grids[0][gi] += d[o]; grids[1][gi] += d[o + 1]; grids[2][gi] += d[o + 2];
        counts[gi]++;
      }
    }
    const filt = (src, fn) => {
      const out = new Float32Array(gw * gh);
      for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
        let acc = fn === 'min' ? Infinity : 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= gw || yy >= gh) continue;
          const v = src[yy * gw + xx];
          if (fn === 'max') { if (v > acc) acc = v; } else if (fn === 'min') { if (v < acc) acc = v; } else { acc += v; n++; }
        }
        out[y * gw + x] = fn === 'mean' ? acc / n : acc;
      }
      return out;
    };
    const bg = grids.map(g => {
      for (let i = 0; i < g.length; i++) g[i] = counts[i] ? g[i] / counts[i] : 128;
      // 閉運算（膨脹後侵蝕）：去除文字但不讓亮區擴張進陰影，再平滑
      let r = filt(filt(g, 'max'), 'min');
      return filt(r, 'mean');
    });
    for (let y = 0; y < h; y++) {
      let fy = (y + 0.5) / bs - 0.5; if (fy < 0) fy = 0; if (fy > gh - 1) fy = gh - 1;
      const y0 = fy | 0, y1 = Math.min(gh - 1, y0 + 1), ty = fy - y0;
      for (let x = 0; x < w; x++) {
        let fx = (x + 0.5) / bs - 0.5; if (fx < 0) fx = 0; if (fx > gw - 1) fx = gw - 1;
        const x0 = fx | 0, x1 = Math.min(gw - 1, x0 + 1), tx = fx - x0;
        const o = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) {
          const g = bg[c];
          const b = (g[y0 * gw + x0] * (1 - tx) + g[y0 * gw + x1] * tx) * (1 - ty) +
            (g[y1 * gw + x0] * (1 - tx) + g[y1 * gw + x1] * tx) * ty;
          d[o + c] = d[o + c] * 245 / Math.max(b, 24);
        }
      }
    }
  }

  /** 濾鏡：color 原色、enhance 增強、gray 灰階、bw 黑白 */
  function applyFilter(canvas, filter) {
    if (filter === 'color' || !filter) return canvas;
    const w = canvas.width, h = canvas.height, n = w * h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;

    if (filter === 'bw') {
      // Bradley 自適應二值化（積分影像）
      const gray = toGray(d, n);
      const integral = new Float64Array((w + 1) * (h + 1));
      for (let y = 1; y <= h; y++) {
        let row = 0;
        for (let x = 1; x <= w; x++) {
          row += gray[(y - 1) * w + (x - 1)];
          integral[y * (w + 1) + x] = integral[(y - 1) * (w + 1) + x] + row;
        }
      }
      const r = Math.max(8, Math.round(Math.max(w, h) / 32));
      const T = 0.12;
      for (let y = 0; y < h; y++) {
        const y1 = Math.max(0, y - r), y2 = Math.min(h, y + r + 1);
        for (let x = 0; x < w; x++) {
          const x1 = Math.max(0, x - r), x2 = Math.min(w, x + r + 1);
          const count = (x2 - x1) * (y2 - y1);
          const sum = integral[y2 * (w + 1) + x2] - integral[y1 * (w + 1) + x2] - integral[y2 * (w + 1) + x1] + integral[y1 * (w + 1) + x1];
          const v = gray[y * w + x] * count < sum * (1 - T) ? 0 : 255;
          const o = (y * w + x) * 4;
          d[o] = d[o + 1] = d[o + 2] = v;
        }
      }
    } else {
      normalizeIllumination(d, w, h);
      const gray = toGray(d, n);
      const [lo, hi] = percentiles(gray, 0.01, 0.9);
      const span = Math.max(1, hi - lo);
      const lut = new Uint8ClampedArray(256);
      for (let i = 0; i < 256; i++) {
        let t = (i - lo) / span;
        t = Math.min(1, Math.max(0, t));
        // 稍微壓暗中間調，讓文字更清楚、紙張更白
        lut[i] = Math.round(Math.pow(t, 1.15) * 255);
      }
      if (filter === 'gray') {
        for (let i = 0, o = 0; i < n; i++, o += 4) d[o] = d[o + 1] = d[o + 2] = lut[gray[i]];
      } else {
        // enhance：依亮度拉伸，保留色彩並略增飽和度
        for (let i = 0, o = 0; i < n; i++, o += 4) {
          const g = gray[i] || 1;
          const ng = lut[gray[i]];
          const k = ng / g;
          for (let c = 0; c < 3; c++) {
            const v = d[o + c] * k;
            d[o + c] = ng + (v - ng) * 1.2;
          }
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  function rotate(canvas, quarterTurns) {
    const q = ((quarterTurns % 4) + 4) % 4;
    if (!q) return canvas;
    const w = canvas.width, h = canvas.height;
    const out = q % 2 ? makeCanvas(h, w) : makeCanvas(w, h);
    const ctx = out.getContext('2d');
    ctx.translate(out.width / 2, out.height / 2);
    ctx.rotate(q * Math.PI / 2);
    ctx.drawImage(canvas, -w / 2, -h / 2);
    return out;
  }

  /** 完整處理流程 */
  function process(srcCanvas, { corners, filter, rotation }, maxSide = 2400) {
    let c = warp(srcCanvas, corners || FULL_CORNERS(), maxSide);
    c = applyFilter(c, filter);
    c = rotate(c, rotation || 0);
    return c;
  }

  function canvasToBlob(canvas, quality = 0.88) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('影像編碼失敗'))), 'image/jpeg', quality);
    });
  }

  function scaleCanvas(canvas, maxSide) {
    const s = Math.min(1, maxSide / Math.max(canvas.width, canvas.height));
    if (s >= 1) return canvas;
    const c = makeCanvas(canvas.width * s, canvas.height * s);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, c.width, c.height);
    return c;
  }

  async function blobToCanvas(blob) {
    const bmp = await createImageBitmap(blob);
    const c = makeCanvas(bmp.width, bmp.height);
    c.getContext('2d').drawImage(bmp, 0, 0);
    if (bmp.close) bmp.close();
    return c;
  }

  /** 是否為色彩豐富的照片（平均飽和度高）→ 非文件，建議保留原色 */
  function isColorful(canvas) {
    const s = Math.min(1, 160 / Math.max(canvas.width, canvas.height));
    const c = makeCanvas(canvas.width * s, canvas.height * s);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(canvas, 0, 0, c.width, c.height);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) {
      const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
      sum += mx ? (mx - mn) / mx : 0;
    }
    return sum / (d.length / 4) > 0.3;
  }

  root.Scan = {
    isColorful, FULL_CORNERS, INSET_CORNERS, loadImage, detectCorners, warp, applyFilter, rotate,
    process, canvasToBlob, scaleCanvas, blobToCanvas, makeCanvas,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
