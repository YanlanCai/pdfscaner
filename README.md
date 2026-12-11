# 掃描 PDF（手機照片 → PDF，可分享或傳到電腦）

在手機瀏覽器執行的 **PWA 網頁應用**，不需上架、不需安裝 App，也不依賴任何外部套件或雲端服務。

- 📷 **拍照 / 相簿多選**：直接開手機相機拍文件，或從相簿一次選多張
- 📐 **自動偵測文件邊緣 + 透視校正**：歪斜拍攝的紙張會自動拉正；可手動拖曳四個角（附放大鏡）
- ✨ **掃描效果**：原色／增強（去陰影、去偏黃、紙張變白）／灰階／黑白
- 🔄 旋轉、調整頁序、刪除頁面；關閉 App 後頁面仍保留（存在手機的 IndexedDB）
- 📄 **產生 PDF**：A4 / Letter / 依照片尺寸，三種畫質；橫式照片自動用橫式頁面
- 📤 **分享**：用手機系統分享選單傳到 LINE、Email、AirDrop、Google Drive…
- 💻 **傳到電腦**：電腦執行接收程式，手機掃 QR Code 自動配對，經區網（同一個 Wi‑Fi）直接傳到電腦資料夾
- 📴 可離線使用、可「加入主畫面」像一般 App 一樣開啟

## 快速開始（手機 + 電腦）

需求：電腦安裝 [Node.js](https://nodejs.org/) 18 以上（不需 `npm install`，沒有任何相依套件）。

```powershell
npm start
```

1. 電腦會自動開啟「電腦接收端」頁面（`http://localhost:8080/receiver`），上面有 QR Code；終端機裡也會印出 QR Code。
2. 手機連到 **跟電腦同一個 Wi‑Fi**，用手機相機掃描 QR Code，就會開啟掃描 App 並自動配對（右上角電腦圖示出現綠點）。
3. 拍照 → 點縮圖可調整裁切/效果 → 按右下「PDF」→「產生 PDF」→「傳到電腦」。
4. 收到的檔案存在專案的 `received/` 資料夾，接收頁面會即時顯示，可直接開啟。

> 第一次執行時 Windows 防火牆可能詢問是否允許 Node.js 連線，請允許「私人網路」，否則手機連不到電腦。

常用參數：

```powershell
node server/server.js --port 8090 --dir D:\掃描檔 --open
```

| 參數 | 說明 |
|---|---|
| `--port` | 埠號，預設 8080 |
| `--dir` | 接收資料夾，預設 `received/` |
| `--open` | 啟動後自動開啟接收頁面（`npm start` 已包含） |

## 只在手機上用（不需要電腦）

線上版（GitHub Pages）：**https://yanlancai.github.io/pdfscaner/**

用手機開啟後，在瀏覽器選單選「加入主畫面」即可像 App 一樣使用。推送到 `main` 分支時，`.github/workflows/pages.yml` 會自動重新部署 `app/`。也可以把 `app/` 放到其他 **HTTPS** 靜態網站空間（Netlify、Cloudflare Pages…）。在 HTTPS 下：

- 「分享」按鈕可直接叫出手機分享選單（LINE、Email、AirDrop、雲端硬碟…）
- 可離線使用

## 「分享」按鈕與 HTTPS

瀏覽器只在安全連線（HTTPS 或 localhost）下開放「分享檔案」和離線功能。用 QR Code 開啟的區網網址是 `http://`，所以：

- **傳到電腦、下載儲存、預覽**：都可以用
- **分享**：會停用並提示改用下載；若想在區網連線也能分享，可以產生自簽憑證：

```powershell
npm run gen-cert
```

再重新 `npm start`，伺服器會另外在 `8443` 埠啟動 HTTPS，接收頁面的網路選單會出現「（HTTPS）」選項。手機第一次開啟時需要接受「憑證不受信任」的警告。（需要 `openssl`，安裝 Git for Windows 就有。）

## 安全性

- 手機上傳需要配對碼（token，包含在 QR Code 網址中），保存在 `server/.token`；刪除此檔並重啟即可換新配對碼（舊手機需重新掃描）。
- 接收頁面、檔案清單與已收檔案 **只允許電腦本機** 存取，同網段的其他裝置看不到。
- 只接受 PDF 檔（檢查檔頭），檔名會清理避免路徑穿越，同名檔案自動加上 (2)、(3)。

## 專案結構

```
app/                    手機端 PWA（純靜態檔，可單獨部署）
  index.html            主畫面
  style.css
  js/app.js             介面與流程
  js/scan.js            影像處理：邊緣偵測、透視校正、光線均勻化、濾鏡
  js/pdf.js             PDF 產生器（JPEG 直接嵌入，不重新壓縮）
  js/store.js           IndexedDB 頁面儲存
  js/qr.js              QR Code 產生器（電腦端共用）
  sw.js                 Service Worker（離線快取）
  manifest.webmanifest  PWA 設定
  receiver.html         電腦接收端頁面（只由伺服器提供給本機）
server/server.js        電腦接收端伺服器（Node.js 內建模組）
tools/make-icons.js     產生 App 圖示
tools/gen-cert.js       產生自簽 HTTPS 憑證（選用）
```

## 使用小技巧

- 拍攝時讓文件與桌面有明顯對比（白紙放深色桌面），自動偵測最準。
- 偵測不到邊緣時會使用整張照片，可在「裁切」分頁拖曳四個角，或按「自動偵測」重試。
- 在編輯器選了某個效果並按「完成」，之後新拍的照片會預設使用該效果。
- 一般彩色照片（偵測不到文件）會自動保留原色。

## 瀏覽器支援

iOS Safari 15+、Android Chrome 90+ 及各大桌面瀏覽器。
