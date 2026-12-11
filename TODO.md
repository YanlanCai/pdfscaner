# 後續待辦（週末繼續）

> 最後更新：2026-12-11
> 線上版：https://yanlancai.github.io/pdfscaner/
> 儲存庫：https://github.com/YanlanCai/pdfscaner

## 目前狀態

| 項目 | 狀態 |
|---|---|
| PWA 手機端（拍照、相簿、自動裁切校正、濾鏡、PDF、分享） | ✅ 完成，已在電腦 Chrome 模擬手機尺寸測試 |
| 內建即時相機（getUserMedia、連拍、閃光燈） | ✅ 完成，僅以 Chrome「模擬相機」測試過 |
| 電腦接收端（QR Code 配對、區網上傳） | ✅ 完成，已在本機端對端測試 |
| GitHub Pages 自動部署 | ✅ 推送 `main` 時自動部署 `app/` |
| **實體手機測試** | ❌ 尚未完成（最優先） |

## 🔴 優先：實體手機驗證

上次回報：手機上**無法開啟相機**。已修正（commit `dff3d2c`），但尚未在實機確認。

- [ ] iPhone Safari：開啟線上版 → 按拍照鍵 → 允許相機權限 → 內建相機是否出現畫面
- [ ] Android Chrome：同上
- [ ] 從 LINE 點連結開啟：上方是否出現黃色提示、「用外部瀏覽器開啟」是否有效
- [ ] 「系統相機」按鈕（取景畫面右下）是否能叫出手機原生相機
- [ ] 「相簿」是否能多選照片
- [ ] 加入主畫面（PWA 安裝）後，從主畫面開啟相機是否正常（iOS 主畫面模式的相機權限行為不同）
- [ ] 拍真實文件，檢查自動偵測四角的準確度（白紙放深色桌面 / 淺色桌面 / 有陰影）
- [ ] 產生 PDF → 「分享」到 LINE、Email、雲端硬碟是否正常
- [ ] 若仍失敗：記下**手機型號、瀏覽器、畫面上的錯誤訊息**（新版會顯示失敗原因）

## 🟡 電腦接收端（區網傳檔）實測

- [ ] 在家用電腦執行 `npm start`（或 `node server/server.js --port 8090 --open`）
- [ ] 手機掃 QR Code 開啟 → 自動配對（右上角電腦圖示出現綠點）
- [ ] 傳送 PDF 到電腦，確認 `received/` 收到檔案、接收頁面即時更新
- [ ] Windows 防火牆是否需要允許 Node.js「私人網路」
- [ ] 區網 http 連線下無法用「分享」和內建相機 → 試 `npm run gen-cert` 啟用 HTTPS（自簽憑證）是否可接受

## 🟢 可能的改進

### 掃描品質
- [ ] 邊緣偵測改用邊緣/輪廓演算法（目前是亮度二值化 + 最大連通區），提升淺色桌面上的準確度
- [ ] 內建相機即時顯示偵測到的文件框（取景時就看得到四角）
- [ ] 文件穩定時自動拍照
- [ ] 用 `ImageCapture.takePhoto()` 取得比影片畫格更高的解析度（Android Chrome 支援）

### 功能
- [ ] 縮圖拖曳排序（目前只能在編輯器用「前移/後移」）
- [ ] 一次套用效果到全部頁面
- [ ] 匯入既有 PDF 再追加頁面
- [ ] OCR 文字辨識（可搜尋 PDF），可考慮 Tesseract.js（需評估檔案大小）
- [ ] PDF 密碼保護
- [ ] 多份文件管理（目前只有一份草稿）

### 傳到電腦
- [ ] 線上版（https）無法直接傳到區網 http 電腦（瀏覽器混合內容限制）。可評估：
  - 電腦端改用 HTTPS + 受信任憑證（例如 mkcert）
  - 或 WebRTC 點對點傳輸（需信令伺服器）
- [ ] 電腦接收端打包成單一執行檔（免裝 Node.js），例如 `node --experimental-sea-config`

### 維護
- [ ] GitHub Actions 警告 Node.js 20 即將淘汰：更新 `.github/workflows/pages.yml` 中的 actions 版本（checkout、configure-pages、upload-pages-artifact、deploy-pages）
- [ ] 加入自動化測試（PDF 結構、QR Code 解碼、邊緣偵測）

## 在家接續開發

```powershell
git clone https://github.com/YanlanCai/pdfscaner.git
cd pdfscaner
node server/server.js --port 8090 --open
```

- 需要 Node.js 18 以上，**沒有任何 npm 相依套件**，不需 `npm install`
- 手機測試修改後的版本：手機與電腦連同一個 Wi‑Fi，掃描接收頁面的 QR Code（注意區網是 http，內建相機與分享需 https → 用線上版或 `npm run gen-cert`）
- 修改 `app/` 後推送到 `main` 即自動部署線上版；若手機仍是舊版，關閉頁面重開（Service Worker 為網路優先）
- 有改 `app/` 的檔案清單時，記得同步更新 `app/sw.js` 的 `ASSETS` 並升級 `CACHE` 版本號

## 備註

- 公司電腦的 8080 埠被其他程式佔用，測試時改用 8090 / 8095 等埠
- 配對碼存在 `server/.token`（已在 `.gitignore`），刪除後重啟會換新碼
