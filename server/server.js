#!/usr/bin/env node
/*
 * 掃描 PDF —— 電腦接收端（不需安裝任何套件）
 *  - 在區網提供手機 App（http://電腦IP:8080/）
 *  - 接收手機傳來的 PDF，存到 received/ 資料夾
 *  - 電腦瀏覽器開 http://localhost:8080/receiver 顯示配對 QR Code 與已收檔案
 *
 * 用法：node server/server.js [--port 8080] [--dir 路徑] [--open]
 * 若 server/certs/ 內有 cert.pem 與 key.pem，另外在 port+363（預設 8443）啟動 HTTPS。
 */
'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { exec } = require('child_process');
const QR = require('../app/js/qr.js');

// ───────── 參數 ─────────
const args = process.argv.slice(2);
const argVal = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const PORT = Number(argVal('--port', process.env.PORT || 8080));
const HTTPS_PORT = Number(argVal('--https-port', process.env.HTTPS_PORT || PORT + 363));
const ROOT = path.resolve(__dirname, '..');
const APP_DIR = path.join(ROOT, 'app');
const RECV_DIR = path.resolve(argVal('--dir', process.env.RECEIVE_DIR || path.join(ROOT, 'received')));
const CERT_DIR = path.join(__dirname, 'certs');
const TOKEN_FILE = path.join(__dirname, '.token');
const MAX_UPLOAD = 300 * 1024 * 1024;

fs.mkdirSync(RECV_DIR, { recursive: true });

// 配對碼：保存在檔案中，重開伺服器後手機不需重新配對
let TOKEN = process.env.TOKEN;
if (!TOKEN) {
  try { TOKEN = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch { /* 首次執行 */ }
  if (!TOKEN || TOKEN.length < 8) {
    TOKEN = crypto.randomBytes(9).toString('base64url');
    fs.writeFileSync(TOKEN_FILE, TOKEN);
  }
}

// ───────── 區網 IP ─────────
// 用 UDP「連線」(不會真的送出封包) 找出系統預設路由所使用的本機 IP
let primaryIp = null;
function detectPrimaryIp() {
  return new Promise((resolve) => {
    const sock = require('dgram').createSocket('udp4');
    const done = (ip) => { try { sock.close(); } catch { /* ignore */ } resolve(ip); };
    sock.on('error', () => done(null));
    try {
      sock.connect(53, '8.8.8.8', () => { try { done(sock.address().address); } catch { done(null); } });
    } catch { done(null); }
    setTimeout(() => done(null), 1500);
  });
}

function lanAddresses() {
  const list = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal) continue;
      const virtual = /vEthernet|VirtualBox|VMware|Hyper-V|WSL|docker|br-|veth|utun|Loopback|Tailscale|ZeroTier/i.test(name);
      const priv = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address);
      const vboxDefault = /^192\.168\.56\./.test(a.address);
      const score = (a.address === primaryIp ? 10 : 0) + (priv ? 2 : 0) + (virtual || vboxDefault ? -3 : 0);
      list.push({ name, address: a.address, score });
    }
  }
  return list.sort((x, y) => y.score - x.score);
}

// ───────── 工具 ─────────
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.pdf': 'application/pdf',
};

function isLocal(req) {
  const ip = req.socket.remoteAddress || '';
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function tokenOk(url) {
  const t = url.searchParams.get('token') || '';
  const a = Buffer.from(t), b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function safeName(name) {
  let n = path.basename(String(name || '')).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  n = n.replace(/^\.+/, '').slice(0, 150);
  if (!n) n = `掃描_${Date.now()}`;
  if (!/\.pdf$/i.test(n)) n += '.pdf';
  return n;
}

function uniquePath(dir, name) {
  const ext = path.extname(name), base = name.slice(0, -ext.length);
  let p = path.join(dir, name), i = 2;
  while (fs.existsSync(p)) p = path.join(dir, `${base} (${i++})${ext}`);
  return p;
}

function listFiles() {
  return fs.readdirSync(RECV_DIR)
    .filter(f => /\.pdf$/i.test(f))
    .map(f => {
      const st = fs.statSync(path.join(RECV_DIR, f));
      return { name: f, size: st.size, time: st.mtimeMs };
    })
    .sort((a, b) => b.time - a.time);
}

function serveStatic(res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('找不到檔案'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(file).pipe(res);
  });
}

function openInOS(target) {
  const cmd = process.platform === 'win32' ? `start "" "${target}"`
    : process.platform === 'darwin' ? `open "${target}"` : `xdg-open "${target}"`;
  exec(cmd, () => {});
}

let clients = []; // SSE：通知接收頁有新檔案
function notify(file) {
  const msg = `data: ${JSON.stringify(file)}\n\n`;
  clients.forEach(c => c.write(msg));
}

function phoneUrls(proto, port) {
  return lanAddresses().map(a => ({ ...a, url: `${proto}://${a.address}:${port}/?token=${TOKEN}` }));
}

// ───────── 請求處理 ─────────
function handler(proto) {
  return (req, res) => {
    const url = new URL(req.url, `${proto}://${req.headers.host || 'localhost'}`);
    const p = decodeURIComponent(url.pathname);
    cors(res);
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

    // 手機用 API
    if (p === '/api/info') {
      if (!tokenOk(url)) return sendJson(res, 401, { ok: false, error: '配對碼錯誤' });
      return sendJson(res, 200, { ok: true, name: `${os.hostname()}（${RECV_DIR}）` });
    }

    if (p === '/api/upload' && req.method === 'POST') {
      if (!tokenOk(url)) return sendJson(res, 401, { ok: false, error: '配對碼錯誤' });
      const len = Number(req.headers['content-length'] || 0);
      if (len > MAX_UPLOAD) return sendJson(res, 413, { ok: false, error: '檔案過大' });
      const name = safeName(url.searchParams.get('name'));
      const target = uniquePath(RECV_DIR, name);
      const tmp = `${target}.part`;
      const out = fs.createWriteStream(tmp);
      let size = 0, header = Buffer.alloc(0), aborted = false;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (header.length < 5) header = Buffer.concat([header, chunk]).subarray(0, 5);
        if (size > MAX_UPLOAD && !aborted) {
          aborted = true;
          sendJson(res, 413, { ok: false, error: '檔案過大' });
          req.destroy();
          out.destroy();
          fs.unlink(tmp, () => {});
        }
      });
      req.pipe(out);
      out.on('finish', () => {
        if (aborted) return;
        if (header.toString('latin1') !== '%PDF-') {
          fs.unlink(tmp, () => {});
          return sendJson(res, 400, { ok: false, error: '不是 PDF 檔' });
        }
        fs.renameSync(tmp, target);
        const file = { name: path.basename(target), size, time: Date.now() };
        console.log(`📄 收到：${file.name}（${(size / 1024).toFixed(0)} KB）來自 ${req.socket.remoteAddress}`);
        notify(file);
        sendJson(res, 200, { ok: true, ...file });
      });
      out.on('error', (err) => { if (!aborted) sendJson(res, 500, { ok: false, error: err.message }); });
      return;
    }

    // 以下僅限本機（電腦本身）存取
    if (p === '/receiver' || p.startsWith('/api/local/') || p.startsWith('/files/')) {
      if (!isLocal(req)) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('僅限電腦本機開啟'); }
      if (p === '/receiver') return serveStatic(res, path.join(APP_DIR, 'receiver.html'));
      if (p === '/api/local/state') {
        return sendJson(res, 200, {
          token: TOKEN, dir: RECV_DIR, host: os.hostname(),
          urls: phoneUrls('http', PORT),
          httpsUrls: httpsServer ? phoneUrls('https', HTTPS_PORT) : [],
          files: listFiles(),
        });
      }
      if (p === '/api/local/qr') {
        const text = url.searchParams.get('text') || '';
        res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
        return res.end(QR.toSvg(text, { border: 3 }));
      }
      if (p === '/api/local/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write(': connected\n\n');
        clients.push(res);
        const ping = setInterval(() => res.write(': ping\n\n'), 25000);
        req.on('close', () => { clearInterval(ping); clients = clients.filter(c => c !== res); });
        return;
      }
      if (p === '/api/local/open-folder' && req.method === 'POST') {
        openInOS(RECV_DIR);
        return sendJson(res, 200, { ok: true });
      }
      if (p === '/api/local/open-file' && req.method === 'POST') {
        const f = path.join(RECV_DIR, path.basename(url.searchParams.get('name') || ''));
        if (fs.existsSync(f)) openInOS(f);
        return sendJson(res, 200, { ok: true });
      }
      if (p.startsWith('/files/')) return serveStatic(res, path.join(RECV_DIR, path.basename(p.slice(7))));
      return sendJson(res, 404, { ok: false });
    }

    // 靜態檔：手機 App
    let rel = p === '/' ? '/index.html' : p;
    const file = path.normalize(path.join(APP_DIR, rel));
    if (!file.startsWith(APP_DIR) || path.basename(file) === 'receiver.html') {
      res.writeHead(404); return res.end();
    }
    serveStatic(res, file);
  };
}

// ───────── 啟動 ─────────
const httpServer = http.createServer(handler('http'));
let httpsServer = null;
const certFile = path.join(CERT_DIR, 'cert.pem'), keyFile = path.join(CERT_DIR, 'key.pem');
if (fs.existsSync(certFile) && fs.existsSync(keyFile)) {
  httpsServer = https.createServer({ cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) }, handler('https'));
}

httpServer.on('error', (err) => {
  if (err.code === 'EADDRINUSE') console.error(`✗ Port ${PORT} 已被佔用，請改用：node server/server.js --port 8090`);
  else console.error(err);
  process.exit(1);
});

detectPrimaryIp().then((ip) => { primaryIp = ip; httpServer.listen(PORT, '0.0.0.0', onListening); });

function onListening() {
  const urls = phoneUrls('http', PORT);
  console.log('\n══════════ 掃描 PDF 電腦接收端 ══════════');
  console.log(`📁 接收資料夾：${RECV_DIR}`);
  console.log(`🖥  電腦管理頁：http://localhost:${PORT}/receiver`);
  if (urls.length) {
    console.log('\n📱 用手機相機掃描下方 QR Code（手機需連同一個 Wi‑Fi）：\n');
    console.log(QR.toTerminal(urls[0].url, 2));
    console.log(`\n   ${urls[0].url}`);
    urls.slice(1).forEach(u => console.log(`   其他網路（${u.name}）：${u.url}`));
  } else {
    console.log('⚠ 找不到區網 IP，請確認電腦已連上網路');
  }
  console.log('\n（按 Ctrl+C 結束）\n');
  if (args.includes('--open')) openInOS(`http://localhost:${PORT}/receiver`);
}

if (httpsServer) {
  httpsServer.listen(HTTPS_PORT, '0.0.0.0', () => {
    console.log(`🔒 HTTPS 已啟動：port ${HTTPS_PORT}（自簽憑證，手機首次開啟需接受警告）`);
  });
}
