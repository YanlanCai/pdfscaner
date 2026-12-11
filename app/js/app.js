/* 掃描 PDF —— 主程式 */
(function () {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  const QUALITY = {
    small: { maxSide: 1240, q: 0.6 },
    normal: { maxSide: 1800, q: 0.8 },
    high: { maxSide: 2400, q: 0.92 },
  };
  const FILTER_NAMES = { color: '原色', enhance: '增強', gray: '灰階', bw: '黑白' };

  const settings = Object.assign(
    { pageSize: 'a4', quality: 'normal', defaultFilter: 'enhance' },
    JSON.parse(localStorage.getItem('settings') || '{}')
  );
  const saveSettings = () => localStorage.setItem('settings', JSON.stringify(settings));

  let pages = [];
  const thumbUrls = new Map();
  let lastPdf = null;

  // ───────────────────────── 共用 UI ─────────────────────────
  let toastTimer = 0;
  function toast(msg, isErr) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.toggle('err', !!isErr);
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), isErr ? 4200 : 2600);
  }
  function busy(text) {
    if (text === false) { $('#busy').hidden = true; return; }
    $('#busyText').textContent = text || '處理中…';
    $('#busy').hidden = false;
  }
  const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const fmtSize = (b) => b < 1024 * 1024 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1024 / 1024).toFixed(2)} MB`;
  const clone = (o) => JSON.parse(JSON.stringify(o));

  function openSheet(el) { el.hidden = false; }
  function closeSheet(el) { el.hidden = true; }
  $$('.sheet-backdrop').forEach(bd => {
    bd.addEventListener('click', (e) => { if (e.target === bd) closeSheet(bd); });
  });

  // ───────────────────────── 頁面清單 ─────────────────────────
  function thumbUrl(page) {
    let u = thumbUrls.get(page.id);
    if (!u || u.blob !== page.thumb) {
      if (u) URL.revokeObjectURL(u.url);
      u = { blob: page.thumb, url: URL.createObjectURL(page.thumb) };
      thumbUrls.set(page.id, u);
    }
    return u.url;
  }

  function renderList() {
    const list = $('#pages');
    list.innerHTML = '';
    pages.forEach((p, i) => {
      const li = document.createElement('li');
      li.className = 'page-card';
      li.dataset.index = i;
      const img = document.createElement('img');
      img.alt = `第 ${i + 1} 頁`;
      img.src = thumbUrl(p);
      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = i + 1;
      li.append(img, num);
      list.appendChild(li);
    });
    // 清掉已刪除頁面的縮圖網址
    for (const [id, u] of thumbUrls) {
      if (!pages.some(p => p.id === id)) { URL.revokeObjectURL(u.url); thumbUrls.delete(id); }
    }
    $('#empty').hidden = pages.length > 0;
    $('#pageCount').textContent = pages.length;
    $('#btnExport').disabled = pages.length === 0;
  }

  $('#pages').addEventListener('click', (e) => {
    const li = e.target.closest('.page-card');
    if (li) openEditor(Number(li.dataset.index));
  });

  async function persistOrder() {
    pages.forEach((p, i) => { p.order = i; });
    await PageStore.putMany(pages);
  }

  /** 依 page 的參數產生處理後影像與縮圖 */
  async function renderPage(page, srcCanvas) {
    const src = srcCanvas || await Scan.blobToCanvas(page.src);
    const out = Scan.process(src, page, 2400);
    page.out = await Scan.canvasToBlob(out, 0.9);
    page.outW = out.width;
    page.outH = out.height;
    page.thumb = await Scan.canvasToBlob(Scan.scaleCanvas(out, 420), 0.8);
  }

  // ───────────────────────── 新增照片 ─────────────────────────
  // 相簿與「系統相機」使用 <label for> 原生觸發；拍照按鈕開啟內建相機
  $('#btnCamera').addEventListener('click', openCamera);
  $('#camInput').addEventListener('change', onFiles);
  $('#galleryInput').addEventListener('change', onFiles);

  async function onFiles(e) {
    const files = Array.from(e.target.files || []).filter(f => !f.type || f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|gif|bmp)$/i.test(f.name));
    e.target.value = '';
    if (!files.length) return;
    if (!$('#camera').hidden) await closeCamera(true);
    await addFiles(files);
  }

  /** 由 canvas 建立一頁（偵測邊緣、處理、儲存），回傳 page */
  async function createPage(canvas) {
    const detected = Scan.detectCorners(canvas);
    const corners = detected || Scan.FULL_CORNERS();
    // 找不到文件邊緣且色彩豐富 → 多半是一般照片，保留原色
    const filter = !detected && Scan.isColorful(canvas) ? 'color' : settings.defaultFilter;
    const page = {
      id: uid(),
      order: pages.length,
      src: await Scan.canvasToBlob(canvas, 0.92),
      srcW: canvas.width,
      srcH: canvas.height,
      corners,
      filter,
      rotation: 0,
      created: Date.now(),
    };
    await renderPage(page, canvas);
    await PageStore.put(page);
    pages.push(page);
    return page;
  }

  function afterAdded(ok) {
    renderList();
    if (ok) {
      toast(ok > 1 ? `已加入 ${ok} 頁，點縮圖可調整裁切與效果` : '已加入，點縮圖可調整裁切與效果');
      requestAnimationFrame(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }));
    }
  }

  async function addFiles(files) {
    let ok = 0;
    for (let i = 0; i < files.length; i++) {
      busy(files.length > 1 ? `處理照片 ${i + 1} / ${files.length}…` : '處理照片…');
      await nextFrame();
      try {
        await createPage(await Scan.loadImage(files[i], 3000));
        ok++;
      } catch (err) {
        console.error(err);
        toast(`第 ${i + 1} 張照片無法處理：${err.message || err}`, true);
      }
    }
    busy(false);
    afterAdded(ok);
  }

  // ───────────────────────── 內建相機 ─────────────────────────
  const cam = { stream: null, track: null, queue: Promise.resolve(), pending: 0, shots: 0, torch: false, thumbUrl: '' };
  const camVideo = $('#camVideo');

  function camStatus(text) { $('#camStatus').textContent = text; }
  function camError(text) {
    $('#camErrorText').textContent = text;
    $('#camError').hidden = false;
    $('#camShutter').disabled = true;
    camStatus('');
  }

  async function startStream() {
    const tries = [
      { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
      { facingMode: { ideal: 'environment' } },
      true,
    ];
    let lastErr;
    for (const video of tries) {
      try { return await navigator.mediaDevices.getUserMedia({ video, audio: false }); } catch (err) {
        lastErr = err;
        // 權限被拒或硬體問題不需再降級重試
        if (err.name === 'NotAllowedError' || err.name === 'SecurityError' || err.name === 'NotReadableError') break;
      }
    }
    throw lastErr;
  }

  async function openCamera() {
    Object.assign(cam, { shots: 0, torch: false });
    $('#camCount').textContent = '0';
    $('#camThumb').hidden = true;
    $('#camError').hidden = true;
    $('#camTorch').hidden = true;
    $('#camTorch').classList.remove('on');
    $('#camShutter').disabled = true;
    $('#camera').hidden = false;
    document.body.style.overflow = 'hidden';

    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      camError(window.isSecureContext ? '此瀏覽器不支援內建相機，請改用系統相機拍照。'
        : '目前不是 https 連線，瀏覽器不允許使用內建相機，請改用系統相機拍照。');
      return;
    }
    camStatus('開啟相機中…');
    try {
      cam.stream = await startStream();
      if ($('#camera').hidden) { stopStream(); return; } // 等待權限時使用者已關閉
      cam.track = cam.stream.getVideoTracks()[0];
      camVideo.srcObject = cam.stream;
      await camVideo.play().catch(() => {});
      const caps = cam.track.getCapabilities ? cam.track.getCapabilities() : {};
      $('#camTorch').hidden = !caps.torch;
      if (caps.focusMode && caps.focusMode.includes('continuous')) {
        cam.track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
      }
      $('#camShutter').disabled = false;
      camStatus('對準文件，按下快門（可連續拍多頁）');
    } catch (err) {
      console.error(err);
      const msg = {
        NotAllowedError: '相機權限被拒絕。請到瀏覽器（或手機設定）允許此網站使用相機，或改用系統相機拍照。',
        SecurityError: '瀏覽器不允許此頁面使用相機，請改用系統相機拍照。',
        NotFoundError: '找不到相機裝置。',
        NotReadableError: '相機正被其他 App 使用中，請關閉其他使用相機的 App 後再試。',
      }[err.name] || `無法開啟相機（${err.name || ''} ${err.message || ''}），請改用系統相機拍照。`;
      camError(msg);
    }
  }

  function stopStream() {
    if (cam.stream) cam.stream.getTracks().forEach(t => t.stop());
    cam.stream = null;
    cam.track = null;
    camVideo.srcObject = null;
  }

  async function closeCamera(silent) {
    stopStream();
    $('#camera').hidden = true;
    document.body.style.overflow = '';
    if (cam.pending) {
      busy('處理剛拍的照片…');
      await cam.queue;
      busy(false);
    }
    if (!silent) afterAdded(cam.shots); else renderList();
    cam.shots = 0;
  }

  $('#camClose').addEventListener('click', () => closeCamera());
  $('#camDone').addEventListener('click', () => closeCamera());

  $('#camTorch').addEventListener('click', async () => {
    if (!cam.track) return;
    try {
      cam.torch = !cam.torch;
      await cam.track.applyConstraints({ advanced: [{ torch: cam.torch }] });
      $('#camTorch').classList.toggle('on', cam.torch);
    } catch { cam.torch = false; toast('此裝置無法開啟閃光燈', true); }
  });

  $('#camShutter').addEventListener('click', () => {
    const w = camVideo.videoWidth, h = camVideo.videoHeight;
    if (!w || !h) return toast('相機尚未就緒', true);
    const s = Math.min(1, 3000 / Math.max(w, h));
    const canvas = Scan.makeCanvas(w * s, h * s);
    canvas.getContext('2d').drawImage(camVideo, 0, 0, canvas.width, canvas.height);
    // 快門效果
    const fl = $('#camFlash');
    fl.classList.add('on');
    requestAnimationFrame(() => requestAnimationFrame(() => fl.classList.remove('on')));
    if (navigator.vibrate) navigator.vibrate(30);

    cam.pending++;
    camStatus(`處理中…（${cam.pending}）`);
    cam.queue = cam.queue
      .then(() => createPage(canvas))
      .then((page) => {
        cam.shots++;
        $('#camCount').textContent = cam.shots;
        if (cam.thumbUrl) URL.revokeObjectURL(cam.thumbUrl);
        cam.thumbUrl = URL.createObjectURL(page.thumb);
        $('#camThumb').src = cam.thumbUrl;
        $('#camThumb').hidden = false;
      })
      .catch((err) => { console.error(err); toast(`照片處理失敗：${err.message}`, true); })
      .finally(() => {
        cam.pending--;
        if (!$('#camera').hidden) camStatus(cam.pending ? `處理中…（${cam.pending}）` : `已拍 ${cam.shots} 頁，繼續拍或點左下完成`);
      });
  });

  // 切到背景時關閉相機串流，回來時重新開啟
  document.addEventListener('visibilitychange', () => {
    if ($('#camera').hidden || !$('#camError').hidden) return;
    if (document.hidden) stopStream();
    else if (!cam.stream) {
      startStream().then((st) => {
        cam.stream = st; cam.track = st.getVideoTracks()[0];
        camVideo.srcObject = st; camVideo.play().catch(() => {});
      }).catch(err => camError(`無法重新開啟相機：${err.message}`));
    }
  });

  // ───────────────────────── App 內建瀏覽器提示 ─────────────────────────
  function checkInAppBrowser() {
    const ua = navigator.userAgent;
    const name = /\bLine\//i.test(ua) ? 'LINE' : /FBAN|FBAV|FB_IAB|FBIOS/i.test(ua) ? 'Facebook'
      : /Instagram/i.test(ua) ? 'Instagram' : /MicroMessenger/i.test(ua) ? '微信' : null;
    if (!name) return;
    $('#inappBanner').hidden = false;
    if (name === 'LINE') {
      const u = new URL(location.href);
      u.searchParams.set('openExternalBrowser', '1');
      $('#inappOpen').href = u.toString();
      $('#inappOpen').hidden = false;
      $('#inappText').textContent = '目前在 LINE 內建瀏覽器中，相機與分享可能無法使用，建議改用手機瀏覽器開啟。';
    } else {
      $('#inappText').textContent = `目前在 ${name} 內建瀏覽器中，相機與分享可能無法使用。請點右上角「⋯」選擇「在瀏覽器中開啟」。`;
    }
  }

  $('#btnClear').addEventListener('click', async () => {
    if (!pages.length) return toast('目前沒有頁面');
    if (!confirm(`確定要清除全部 ${pages.length} 頁嗎？`)) return;
    await PageStore.clear();
    pages = [];
    renderList();
    toast('已清除');
  });

  // ───────────────────────── 編輯器 ─────────────────────────
  const ed = {
    index: -1, page: null, corners: null, filter: 'enhance', rotation: 0,
    srcUrl: '', srcCanvas: null, tab: 'crop', active: -1, previewTimer: 0, previewSeq: 0,
  };
  const cropBox = $('#cropBox'), cropImg = $('#cropImg'), handles = $$('.handle');
  const loupe = $('#loupe'), lctx = loupe.getContext('2d');

  function openEditor(index) {
    const page = pages[index];
    if (!page) return;
    Object.assign(ed, {
      index, page, corners: clone(page.corners), filter: page.filter, rotation: page.rotation,
      srcCanvas: null, active: -1,
    });
    if (ed.srcUrl) URL.revokeObjectURL(ed.srcUrl);
    ed.srcUrl = URL.createObjectURL(page.src);
    cropImg.src = ed.srcUrl;
    updateEditorTitle();
    $('#editor').hidden = false;
    document.body.style.overflow = 'hidden';
    document.body.classList.add('editing');
    setTab('crop');
    updateFilterChips();
  }

  function closeEditor() {
    $('#editor').hidden = true;
    document.body.style.overflow = '';
    document.body.classList.remove('editing');
    ed.page = null;
    ed.srcCanvas = null;
    if (ed.srcUrl) { URL.revokeObjectURL(ed.srcUrl); ed.srcUrl = ''; }
  }

  function updateEditorTitle() {
    $('#edTitle').textContent = `第 ${ed.index + 1} / ${pages.length} 頁`;
    $('#edPrev').disabled = ed.index <= 0;
    $('#edNext').disabled = ed.index >= pages.length - 1;
  }

  function updateFilterChips() {
    $$('.chip.filter').forEach(c => c.classList.toggle('on', c.dataset.filter === ed.filter));
  }

  function setTab(tab) {
    ed.tab = tab;
    $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
    $('#cropWrap').hidden = tab !== 'crop';
    $('#cropTools').hidden = tab !== 'crop';
    $('#fxWrap').hidden = tab !== 'fx';
    $('#fxTools').hidden = tab !== 'fx';
    if (tab === 'crop') requestAnimationFrame(layoutCrop);
    else schedulePreview(0);
  }
  $$('.tab').forEach(t => t.addEventListener('click', () => setTab(t.dataset.tab)));

  function layoutCrop() {
    if (!ed.page || ed.tab !== 'crop') return;
    const wrap = $('#cropWrap');
    const pad = 22;
    const aw = wrap.clientWidth - pad * 2, ah = wrap.clientHeight - pad * 2;
    if (aw <= 0 || ah <= 0) return;
    const s = Math.min(aw / ed.page.srcW, ah / ed.page.srcH);
    cropBox.style.width = `${Math.round(ed.page.srcW * s)}px`;
    cropBox.style.height = `${Math.round(ed.page.srcH * s)}px`;
    drawCrop();
  }
  window.addEventListener('resize', () => { layoutCrop(); });

  function drawCrop() {
    const w = cropBox.clientWidth, h = cropBox.clientHeight;
    const svg = $('#cropSvg');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    const pts = ed.corners.map(p => [p.x * w, p.y * h]);
    $('#cropPoly').setAttribute('points', pts.map(p => p.join(',')).join(' '));
    $('#cropShade').setAttribute('d', `M0,0H${w}V${h}H0Z M${pts.map(p => p.join(',')).join(' L')}Z`);
    handles.forEach((hd, i) => {
      hd.style.left = `${pts[i][0]}px`;
      hd.style.top = `${pts[i][1]}px`;
      hd.classList.toggle('active', i === ed.active);
    });
  }

  function drawLoupe(i) {
    const p = ed.corners[i];
    const w = cropBox.clientWidth, h = cropBox.clientHeight;
    const nw = cropImg.naturalWidth || ed.page.srcW, nh = cropImg.naturalHeight || ed.page.srcH;
    const displayScale = w / nw;
    const zoom = 2.5;
    const regionCss = 120 / zoom; // 放大鏡顯示的區域（以顯示像素計）
    const region = regionCss / displayScale; // 原圖像素
    const cx = p.x * nw, cy = p.y * nh;
    lctx.fillStyle = '#000';
    lctx.fillRect(0, 0, 240, 240);
    lctx.drawImage(cropImg, cx - region / 2, cy - region / 2, region, region, 0, 0, 240, 240);
    lctx.strokeStyle = '#38bdf8';
    lctx.lineWidth = 2;
    lctx.beginPath();
    lctx.moveTo(120, 96); lctx.lineTo(120, 144);
    lctx.moveTo(96, 120); lctx.lineTo(144, 120);
    lctx.stroke();

    const wrapRect = $('#cropWrap').getBoundingClientRect();
    const boxRect = cropBox.getBoundingClientRect();
    const hx = boxRect.left - wrapRect.left + p.x * w;
    const hy = boxRect.top - wrapRect.top + p.y * h;
    let top = hy - 160;
    if (top < 4) top = hy + 40;
    let left = hx - 60;
    left = Math.max(4, Math.min(wrapRect.width - 124, left));
    loupe.style.left = `${left}px`;
    loupe.style.top = `${top}px`;
    loupe.hidden = false;
  }

  handles.forEach((hd) => {
    hd.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      ed.active = Number(hd.dataset.i);
      hd.setPointerCapture(e.pointerId);
      drawCrop();
      drawLoupe(ed.active);
    });
    hd.addEventListener('pointermove', (e) => {
      if (ed.active !== Number(hd.dataset.i)) return;
      const r = cropBox.getBoundingClientRect();
      const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
      ed.corners[ed.active] = { x, y };
      drawCrop();
      drawLoupe(ed.active);
    });
    const end = () => { ed.active = -1; loupe.hidden = true; drawCrop(); };
    hd.addEventListener('pointerup', end);
    hd.addEventListener('pointercancel', end);
  });

  cropImg.addEventListener('load', () => requestAnimationFrame(layoutCrop));

  async function ensureSrcCanvas() {
    if (!ed.srcCanvas) ed.srcCanvas = await Scan.blobToCanvas(ed.page.src);
    return ed.srcCanvas;
  }

  function schedulePreview(delay = 120) {
    clearTimeout(ed.previewTimer);
    $('#fxBusy').hidden = false;
    ed.previewTimer = setTimeout(renderPreview, delay);
  }

  async function renderPreview() {
    if (!ed.page) return;
    const seq = ++ed.previewSeq;
    try {
      await nextFrame();
      const src = await ensureSrcCanvas();
      if (seq !== ed.previewSeq || !ed.page) return;
      const wrap = $('#fxWrap');
      const maxSide = Math.min(1400, Math.max(wrap.clientWidth, wrap.clientHeight) * (window.devicePixelRatio || 1));
      const out = Scan.process(src, { corners: ed.corners, filter: ed.filter, rotation: ed.rotation }, maxSide);
      if (seq !== ed.previewSeq) return;
      const c = $('#fxCanvas');
      c.width = out.width;
      c.height = out.height;
      c.getContext('2d').drawImage(out, 0, 0);
    } catch (err) {
      console.error(err);
      toast(`預覽失敗：${err.message}`, true);
    } finally {
      if (seq === ed.previewSeq) $('#fxBusy').hidden = true;
    }
  }

  $$('.chip.filter').forEach(c => c.addEventListener('click', () => {
    ed.filter = c.dataset.filter;
    updateFilterChips();
    schedulePreview(0);
  }));

  $('#edFull').addEventListener('click', () => { ed.corners = Scan.FULL_CORNERS(); drawCrop(); });
  $('#edAuto').addEventListener('click', async () => {
    const src = await ensureSrcCanvas();
    const c = Scan.detectCorners(src);
    if (c) { ed.corners = c; drawCrop(); toast('已自動偵測文件邊緣'); }
    else toast('偵測不到明顯的文件邊緣，請手動拖曳四個角', true);
  });

  const rotateBy = (d) => {
    ed.rotation = (ed.rotation + d + 4) % 4;
    if (ed.tab !== 'fx') setTab('fx'); else schedulePreview(0);
  };
  $('#edRotL').addEventListener('click', () => rotateBy(-1));
  $('#edRotR').addEventListener('click', () => rotateBy(1));

  async function movePage(delta) {
    const to = ed.index + delta;
    if (to < 0 || to >= pages.length) return;
    const [p] = pages.splice(ed.index, 1);
    pages.splice(to, 0, p);
    ed.index = to;
    await persistOrder();
    renderList();
    updateEditorTitle();
    toast(`已移到第 ${to + 1} 頁`);
  }
  $('#edPrev').addEventListener('click', () => movePage(-1));
  $('#edNext').addEventListener('click', () => movePage(1));

  $('#edDelete').addEventListener('click', async () => {
    if (!confirm('確定刪除這一頁？')) return;
    const p = pages[ed.index];
    pages.splice(ed.index, 1);
    await PageStore.remove(p.id);
    await persistOrder();
    closeEditor();
    renderList();
    toast('已刪除');
  });

  $('#edCancel').addEventListener('click', closeEditor);

  $('#edDone').addEventListener('click', async () => {
    const p = ed.page;
    if (!p) return closeEditor();
    const changed = JSON.stringify(p.corners) !== JSON.stringify(ed.corners) ||
      p.filter !== ed.filter || p.rotation !== ed.rotation;
    if (!changed) return closeEditor();
    busy('套用中…');
    await nextFrame();
    try {
      p.corners = clone(ed.corners);
      p.filter = ed.filter;
      p.rotation = ed.rotation;
      await renderPage(p, await ensureSrcCanvas());
      await PageStore.put(p);
      if (settings.defaultFilter !== ed.filter) {
        settings.defaultFilter = ed.filter;
        saveSettings();
      }
      closeEditor();
      renderList();
      toast(`已套用（${FILTER_NAMES[p.filter]}），新拍的照片也會預設使用此效果`);
    } catch (err) {
      console.error(err);
      toast(`套用失敗：${err.message}`, true);
    } finally {
      busy(false);
    }
  });

  // ───────────────────────── 匯出 PDF ─────────────────────────
  function defaultName() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `掃描_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
  }

  function setupSeg(id, key) {
    const seg = $(id);
    const sync = () => seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === settings[key]));
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      settings[key] = b.dataset.v;
      saveSettings();
      sync();
    });
    sync();
  }
  setupSeg('#segSize', 'pageSize');
  setupSeg('#segQuality', 'quality');

  $('#btnExport').addEventListener('click', () => {
    if (!pages.length) return;
    $('#fileName').value = defaultName();
    $('#exportForm').hidden = false;
    $('#exportResult').hidden = true;
    openSheet($('#exportSheet'));
  });
  $('#btnExportBack').addEventListener('click', () => {
    $('#exportForm').hidden = false;
    $('#exportResult').hidden = true;
  });

  function safeFileName(name) {
    const n = (name || '').trim().replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120);
    return (n || defaultName()) + '.pdf';
  }

  $('#btnMakePdf').addEventListener('click', async () => {
    const name = safeFileName($('#fileName').value);
    const qcfg = QUALITY[settings.quality] || QUALITY.normal;
    try {
      const data = [];
      for (let i = 0; i < pages.length; i++) {
        busy(`產生 PDF：第 ${i + 1} / ${pages.length} 頁…`);
        await nextFrame();
        const p = pages[i];
        let blob = p.out, w = p.outW, h = p.outH;
        if (settings.quality !== 'high' || Math.max(w, h) > qcfg.maxSide) {
          const c = Scan.scaleCanvas(await Scan.blobToCanvas(p.out), qcfg.maxSide);
          blob = await Scan.canvasToBlob(c, qcfg.q);
          w = c.width; h = c.height;
        }
        data.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), width: w, height: h });
      }
      busy('組合 PDF…');
      await nextFrame();
      const pdf = PDF.buildPdf(data, { pageSize: settings.pageSize, title: name.replace(/\.pdf$/i, '') });
      lastPdf = { blob: pdf, name, file: new File([pdf], name, { type: 'application/pdf' }) };
      $('#resName').textContent = name;
      $('#resMeta').textContent = `${pages.length} 頁 · ${fmtSize(pdf.size)}`;
      const canShare = !!(navigator.canShare && navigator.canShare({ files: [lastPdf.file] }));
      $('#actShare').disabled = !canShare;
      $('#shareHint').hidden = canShare;
      $('#shareHint').textContent = canShare ? '' :
        '此瀏覽器無法直接分享檔案（需 https 或較新的瀏覽器）。可改用「下載儲存」或「傳到電腦」。';
      $('#exportForm').hidden = true;
      $('#exportResult').hidden = false;
    } catch (err) {
      console.error(err);
      toast(`產生 PDF 失敗：${err.message}`, true);
    } finally {
      busy(false);
    }
  });

  $('#actShare').addEventListener('click', async () => {
    if (!lastPdf) return;
    try {
      await navigator.share({ files: [lastPdf.file], title: lastPdf.name });
    } catch (err) {
      if (err.name !== 'AbortError') toast(`分享失敗：${err.message}`, true);
    }
  });

  $('#actSave').addEventListener('click', () => {
    if (!lastPdf) return;
    const url = URL.createObjectURL(lastPdf.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = lastPdf.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    toast('已開始下載');
  });

  $('#actView').addEventListener('click', () => {
    if (!lastPdf) return;
    const url = URL.createObjectURL(lastPdf.blob);
    const w = window.open(url, '_blank');
    if (!w) location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  });

  $('#actSend').addEventListener('click', async () => {
    if (!lastPdf) return;
    const r = getReceiver();
    if (!r) {
      toast('請先設定電腦接收端', true);
      openConnect();
      return;
    }
    try {
      await uploadPdf(r, lastPdf);
      toast(`已傳送到電腦：${lastPdf.name}`);
    } catch (err) {
      toast(`傳送失敗：${err.message}`, true);
      setDot(false);
    }
  });

  function uploadPdf(r, pdf) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const url = `${r.origin}/api/upload?token=${encodeURIComponent(r.token)}&name=${encodeURIComponent(pdf.name)}`;
      xhr.open('POST', url);
      xhr.setRequestHeader('Content-Type', 'application/pdf');
      xhr.timeout = 120000;
      busy('傳送到電腦… 0%');
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) busy(`傳送到電腦… ${Math.round(e.loaded / e.total * 100)}%`);
      };
      xhr.onload = () => {
        busy(false);
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else if (xhr.status === 401 || xhr.status === 403) reject(new Error('配對碼錯誤，請重新掃描電腦上的 QR Code'));
        else reject(new Error(`電腦回應錯誤 ${xhr.status}`));
      };
      xhr.onerror = () => { busy(false); reject(new Error(mixedContentHint(r) || '無法連線到電腦，請確認接收程式已啟動且在同一個 Wi‑Fi')); };
      xhr.ontimeout = () => { busy(false); reject(new Error('連線逾時')); };
      xhr.send(pdf.blob);
    });
  }

  // ───────────────────────── 傳到電腦（接收端設定） ─────────────────────────
  function getReceiver() {
    try { return JSON.parse(localStorage.getItem('receiver') || 'null'); } catch { return null; }
  }
  function setReceiver(r) {
    if (r) localStorage.setItem('receiver', JSON.stringify(r));
    else localStorage.removeItem('receiver');
  }
  function setDot(on) { $('#connectDot').classList.toggle('on', !!on); }

  function mixedContentHint(r) {
    if (location.protocol === 'https:' && r.origin.startsWith('http:')) {
      return '瀏覽器阻擋從 https 頁面傳送到 http 電腦位址。請用手機掃描電腦上的 QR Code 開啟本 App 後再傳送。';
    }
    return '';
  }

  function parseReceiverUrl(text) {
    let u;
    try { u = new URL(text.trim()); } catch { throw new Error('網址格式不正確'); }
    const token = u.searchParams.get('token');
    if (!token) throw new Error('網址中缺少 token（配對碼）');
    return { origin: u.origin, token };
  }

  async function pingReceiver(r) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    try {
      const res = await fetch(`${r.origin}/api/info?token=${encodeURIComponent(r.token)}`, { signal: ctrl.signal, cache: 'no-store' });
      if (res.status === 401 || res.status === 403) throw new Error('配對碼錯誤');
      if (!res.ok) throw new Error(`回應錯誤 ${res.status}`);
      return await res.json();
    } catch (err) {
      if (err.name === 'AbortError') throw new Error('連線逾時');
      if (err instanceof TypeError) throw new Error(mixedContentHint(r) || '無法連線');
      throw err;
    } finally {
      clearTimeout(t);
    }
  }

  function showConnStatus(text, cls) {
    const el = $('#connStatus');
    el.textContent = text;
    el.className = `conn-status ${cls || ''}`;
  }

  async function refreshConn(showInSheet) {
    const r = getReceiver();
    if (!r) { setDot(false); if (showInSheet) showConnStatus('尚未設定電腦接收端'); return; }
    if (showInSheet) showConnStatus(`連線中：${r.origin}…`);
    try {
      const info = await pingReceiver(r);
      setDot(true);
      if (showInSheet) showConnStatus(`✓ 已連線：${info.name || r.origin}`, 'ok');
    } catch (err) {
      setDot(false);
      if (showInSheet) showConnStatus(`✗ ${r.origin}：${err.message}`, 'err');
    }
  }

  function openConnect() {
    const r = getReceiver();
    $('#connUrl').value = r ? `${r.origin}/?token=${r.token}` : '';
    openSheet($('#connectSheet'));
    refreshConn(true);
  }
  $('#btnConnect').addEventListener('click', openConnect);

  $('#btnConnSave').addEventListener('click', async () => {
    let r;
    try { r = parseReceiverUrl($('#connUrl').value); } catch (err) { showConnStatus(err.message, 'err'); return; }
    showConnStatus(`連線中：${r.origin}…`);
    try {
      const info = await pingReceiver(r);
      setReceiver(r);
      setDot(true);
      showConnStatus(`✓ 已連線並儲存：${info.name || r.origin}`, 'ok');
      toast('已設定電腦接收端');
    } catch (err) {
      showConnStatus(`✗ ${err.message}`, 'err');
    }
  });
  $('#btnConnForget').addEventListener('click', () => {
    setReceiver(null);
    setDot(false);
    $('#connUrl').value = '';
    showConnStatus('已清除設定');
  });

  /** 若從電腦接收端的 QR Code 開啟（網址帶 token），自動配對 */
  function autoPairFromUrl() {
    const params = new URLSearchParams(location.search);
    const token = params.get('token');
    if (!token) return false;
    setReceiver({ origin: location.origin, token });
    params.delete('token');
    const q = params.toString();
    history.replaceState(null, '', location.pathname + (q ? `?${q}` : '') + location.hash);
    return true;
  }

  // ───────────────────────── 啟動 ─────────────────────────
  async function init() {
    checkInAppBrowser();
    const paired = autoPairFromUrl();
    try {
      pages = await PageStore.all();
    } catch (err) {
      console.error(err);
      toast('無法讀取已儲存的頁面', true);
    }
    renderList();
    refreshConn(false).then(() => {
      if (paired) toast($('#connectDot').classList.contains('on') ? '✓ 已與電腦配對，產生 PDF 後可直接傳到電腦' : '已儲存電腦位址，但目前無法連線', !$('#connectDot').classList.contains('on'));
    });

    if ('serviceWorker' in navigator && window.isSecureContext) {
      navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW 註冊失敗', err));
    }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }

  // 供測試使用
  window.__app = { addFiles, openCamera, closeCamera, get pages() { return pages; } };

  init();
})();
