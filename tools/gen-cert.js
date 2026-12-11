/* 用 openssl 產生自簽憑證（選用：讓區網連線也能用 https，啟用「分享」與離線安裝） */
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = path.join(__dirname, '..', 'server', 'certs');
fs.mkdirSync(dir, { recursive: true });
const ips = [];
for (const addrs of Object.values(os.networkInterfaces())) {
  for (const a of addrs || []) if ((a.family === 'IPv4' || a.family === 4) && !a.internal) ips.push(a.address);
}
const san = ['DNS:localhost', 'IP:127.0.0.1', ...ips.map(ip => `IP:${ip}`)].join(',');
// 找 openssl：PATH → Git for Windows 內建
const candidates = ['openssl',
  'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
  'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe',
  'C:\\Program Files (x86)\\Git\\usr\\bin\\openssl.exe'];
const openssl = candidates.find(c => {
  try { execFileSync(c, ['version'], { stdio: 'ignore' }); return true; } catch { return false; }
});
try {
  if (!openssl) throw new Error('no openssl');
  execFileSync(openssl, [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '825',
    '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'),
    '-subj', '/CN=PDF Scanner LAN', '-addext', `subjectAltName=${san}`,
  ], { stdio: 'inherit', env: { ...process.env, MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' } });
  console.log(`\n✓ 已產生 ${dir}\\cert.pem 與 key.pem（${san}）`);
  console.log('重新執行 npm start 後即會同時啟動 HTTPS。手機首次開啟需接受「不安全」警告。');
} catch (e) {
  console.error('✗ 找不到 openssl。可安裝 Git for Windows（內含 openssl）後再執行。');
  process.exit(1);
}
