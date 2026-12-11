/*
 * 極簡 PDF 產生器：將 JPEG 影像（DCTDecode）直接嵌入，每張影像一頁。
 * pages: [{ jpeg: Uint8Array, width, height }]
 * opts:  { pageSize: 'a4' | 'letter' | 'fit', margin: pt, title }
 */
(function (root) {
  'use strict';

  const SIZES = {
    a4: [595.28, 841.89],
    letter: [612, 792],
  };

  const enc = new TextEncoder();
  const fmt = (n) => (Math.round(n * 100) / 100).toString();

  // 標題可能含中文 → 使用 UTF-16BE 十六進位字串
  function pdfTextString(str) {
    let hex = 'FEFF';
    for (const ch of str) {
      const cp = ch.codePointAt(0);
      if (cp > 0xffff) {
        const v = cp - 0x10000;
        hex += (0xd800 + (v >> 10)).toString(16).padStart(4, '0');
        hex += (0xdc00 + (v & 0x3ff)).toString(16).padStart(4, '0');
      } else {
        hex += cp.toString(16).padStart(4, '0');
      }
    }
    return `<${hex.toUpperCase()}>`;
  }

  function pdfDate(d) {
    const p = (n) => String(n).padStart(2, '0');
    return `(D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())})`;
  }

  function buildPdf(pages, opts) {
    const o = Object.assign({ pageSize: 'a4', margin: 0, title: '掃描文件' }, opts);
    if (!pages.length) throw new Error('沒有頁面');

    const chunks = [];
    const offsets = [];
    let pos = 0;
    const write = (data) => {
      const bytes = typeof data === 'string' ? enc.encode(data) : data;
      chunks.push(bytes);
      pos += bytes.length;
    };

    // 物件編號：1 Catalog、2 Pages、3 Info，之後每頁 3 個物件（Page、Contents、Image）
    const pageObj = (i) => 4 + i * 3;
    const totalObjs = 3 + pages.length * 3;

    write('%PDF-1.4\n');
    write(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    const beginObj = (num) => { offsets[num] = pos; write(`${num} 0 obj\n`); };

    beginObj(1);
    write('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

    beginObj(2);
    const kids = pages.map((_, i) => `${pageObj(i)} 0 R`).join(' ');
    write(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>\nendobj\n`);

    beginObj(3);
    write(`<< /Title ${pdfTextString(o.title)} /Producer (PDF Scanner PWA) /CreationDate ${pdfDate(new Date())} >>\nendobj\n`);

    pages.forEach((pg, i) => {
      const landscape = pg.width > pg.height;
      let pw, ph;
      if (o.pageSize === 'fit') {
        // 以 A4 寬度為基準，高度依照片比例
        const base = landscape ? SIZES.a4[1] : SIZES.a4[0];
        pw = base;
        ph = base * pg.height / pg.width;
      } else {
        const s = SIZES[o.pageSize] || SIZES.a4;
        [pw, ph] = landscape ? [s[1], s[0]] : s;
      }
      const m = o.pageSize === 'fit' ? 0 : o.margin;
      const availW = pw - m * 2, availH = ph - m * 2;
      const scale = Math.min(availW / pg.width, availH / pg.height);
      const dw = pg.width * scale, dh = pg.height * scale;
      const dx = (pw - dw) / 2, dy = (ph - dh) / 2;

      const pNum = pageObj(i), cNum = pNum + 1, iNum = pNum + 2;

      beginObj(pNum);
      write(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(pw)} ${fmt(ph)}] ` +
        `/Resources << /XObject << /Im${i} ${iNum} 0 R >> >> /Contents ${cNum} 0 R >>\nendobj\n`);

      const content = `q ${fmt(dw)} 0 0 ${fmt(dh)} ${fmt(dx)} ${fmt(dy)} cm /Im${i} Do Q\n`;
      beginObj(cNum);
      write(`<< /Length ${enc.encode(content).length} >>\nstream\n${content}endstream\nendobj\n`);

      beginObj(iNum);
      write(`<< /Type /XObject /Subtype /Image /Width ${pg.width} /Height ${pg.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpeg.length} >>\nstream\n`);
      write(pg.jpeg);
      write('\nendstream\nendobj\n');
    });

    const xrefPos = pos;
    let xref = `xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n`;
    for (let n = 1; n <= totalObjs; n++) xref += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
    write(xref);
    write(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

    return new Blob(chunks, { type: 'application/pdf' });
  }

  const api = { buildPdf };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PDF = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
