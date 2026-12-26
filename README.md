# 台股輪動雷達與技術分析網頁（GitHub 零成本版）

這是一個 **\$0 零金鑰、純靜態、全年自動更新** 的台股情資與技術分析網頁：
- **GitHub Actions** 每天兩次（台灣時間 `07:30` 美股後、`15:30` 台股盤後）自動抓取 Yahoo Finance 歷史 K 線、證交所三大法人籌碼、公開財經/科技 RSS 新聞，並算出 13 大族群熱度雷達與技術評分。
- **GitHub Pages** 免費發布純靜態網頁，手機與電腦隨時可開，無後端伺服器、無 API Key 外洩風險。
- **AI 輔助分析**：提供「**一鍵複製完整分析提示詞**」，貼給免費版 Gemini 或 ChatGPT 即可獲得深度評估與輪動推演。
- **個人自選與收藏**：只存於您自己的瀏覽器 `localStorage`（支援匯出/匯入 JSON），公開網址也不會洩漏您的個人清單。

---

## 超白話 GitHub 上傳啟用教學（免打指令）

### 步驟 1：建立公開 Repository
1. 登入 [GitHub](https://github.com/) → 點右上角 `+` → **New repository**。
2. 名稱填入例如 `tw-stock-radar`。
3. 選擇 **Public**（公開；完全不含任何金鑰或個資，且享免費無限 GitHub Actions 額度與免費 Pages）。
4. 點 **Create repository**。

### 步驟 2：上傳專案檔案（純網頁拖曳或 Git）
- **使用 Git 指令（最完整，可保留隱藏資料夾 `.github/`）**：
  ```bash
  cd tw-stock-radar
  git init
  git add .
  git commit -m "init: tw-stock-radar"
  git branch -M main
  git remote add origin https://github.com/你的帳號/tw-stock-radar.git
  git push -u origin main
  ```
- **若不想打指令**：可使用 **GitHub Desktop** 免費桌面版，選 `File → Add Local Repository` 選取此資料夾，再按 `Publish repository` 即可自動把包含 `.github/workflows/update-data.yml` 在內的所有檔案完整上傳！
  > 注意：網頁直接拖曳通常無法上傳 `.github` 隱藏資料夾，若用純網頁上傳，請在 GitHub 頁面手動點 `Add file → Create new file`，檔名輸入 `.github/workflows/update-data.yml` 並貼上檔案內容。

### 步驟 3：開啟 GitHub Pages
1. 進入 Repo → **Settings** → 左側 **Pages**。
2. **Source** 選 `Deploy from a branch`。
3. **Branch** 選 `main`，資料夾選 **`/docs`**，按 **Save**。
4. 等待 1–2 分鐘，上方會出現專屬網址：`https://你的帳號.github.io/tw-stock-radar/`。

### 步驟 4：開啟 Actions 寫入權限並手動跑第一次
1. 進入 Repo → **Settings** → 左側 **Actions → General**。
2. 滑到最下方 **Workflow permissions**，選 **`Read and write permissions`**，按 **Save**。
3. 進入上方 **Actions** 分頁 → 左側點 **Update Market Data** → 右側點 **Run workflow** → 確認執行。
4. 約 1–2 分鐘跑完後，網站就會換上最新的真實盤後股價、三大法人籌碼、RSS 新聞與 13 族群熱度！之後每天 `07:30` 與 `15:30` 會全自動更新。

---

## 如何自訂想追的族群或股票？
直接在 GitHub 網頁點開 `config/themes.json` → 點右上角鉛筆圖示編輯 → 增減關鍵字或代表股代號（台股上市加 `.TW`、上櫃加 `.TWO`）→ 按 **Commit changes**，下次排程就會自動納入計算！

---

## 本機預覽方式
網頁採用相對路徑讀取 `docs/data/latest.json`，若想在電腦本機預覽 `docs/` 資料夾，可直接用 VS Code 的 **Live Server** 擴充套件打開 `docs/index.html`（若直接雙擊 `file://`，瀏覽器安全性限制會擋下 `fetch('data/latest.json')`）。

> **免責聲明**：本專案提供的技術評分、支撐壓力與族群輪動指標僅供研究與資訊整理參考，不構成任何投資建議。
