# AI Usage｜AI 用量與 Agent 小本本（Chrome Extension）

顯示 AI 服務用量與重置倒數，在 muse.ai / claude.ai 頁面放 agent 讀得到的小本本面板。雲端同步以 Cloudflare 為主（Worker + D1），HackMD 額度頁匯入為選用進階功能。目前版本 **v20261231.1**。

## 主要功能

- **用量顯示與倒數**：Popup 與頁面面板顯示已使用／剩餘百分比、重置時間與重置倒數。
- **頁面偵測自動更新 icon**：在支援的 AI 服務頁面偵測到用量時，自動把偵測到的用量寫入紀錄並更新 icon（badge）數字。
- **雲端同步（Cloudflare 為主，api.aipm.tw）**：用 Google 登入連接雲端（一次性登入碼交換 device token），用量用 `GET /v1/usage/latest` / `POST /v1/usage` 自動同步；同一筆以 `source_updated_at` 較新者為準（circle model），背景排程依設定的間隔或每日時間節流更新。
- **Agent 小本本（strings）**：本機字串逐筆與雲端 `GET /v1/strings` / `PUT /v1/strings/:key` 合併，同一 key 以 `updated_at` 較新者為準。
- **Agent 提示詞面板**：在 muse.ai / claude.ai 注入用量 JSON 與可複製的提示詞；agent 依提示詞查詢用量、寫入雲端（Write token）、發布公開用量頁。
- **公開用量頁**：用 username 發布 `https://muse.aipm.tw/{username}` 公開頁（到期自動下架，發布前需確認）。
- **HackMD 匯入（選用）**：進階設定中可指定 HackMD 公開額度頁，於未連接雲端或手動匯入時抓取；相關 host permission 為 optional。
- **WebMCP**：支援 WebMCP 的頁面註冊 `get_ai_usage`、`get_agent_prompt`、`write_agent_string` 三個 tools。

## 隱私

不紀錄對話內容、不讀取私人訊息。本機資料存在 `chrome.storage.local`；連接雲端後用量與字串同步到你的雲端帳號，device token 只在本機保存、伺服器僅存 SHA-256 雜湊。詳見 [privacy.html](privacy.html)。

## 安裝（開發／載入未封裝）

1. 下載這個 repo。
2. 開 Chrome → `chrome://extensions` → 開啟「開發人員模式」→「載入未封裝項目」→ 選取本目錄。
3. 開啟 Popup，用 Google 登入連接雲端即可開始自動同步；不連接時手動紀錄與小本本照常可用。HackMD 匯入為選用，網址由使用者自行設定（預設為佔位符）。

## 設計與授權

- Manifest V3，需要 `storage`、`alarms` 權限；host permissions 限 muse.ai / claude.ai / chatgpt.com / gemini.google.com 與雲端 API，HackMD 為 optional。
- 後端為 [trinity-if/aipm-api](https://github.com/trinity-if/aipm-api)（Cloudflare Worker + D1）。
- 非官方工具，與 Meta、Google 無關，未獲其背書。

## 測試

```bash
node tests/run-tests.js
```

覆蓋：circle model 合併、排程解析、背景節流、雲端註冊／同步／401 處理、公開頁發布（含一次性模式）、manifest 版本與權限檢查。

## 版本歷史

- **v20261231.1**（2026-12-31）：偵測用量時自動更新紀錄與 icon；公開頁改沙盒 iframe；雲端為主、HackMD 降為選用匯入；多項背景節流與同步修正。
- **v20261230.x**：Cloudflare-first 架構（circle model、一次性登入碼、公開頁功能）。
- **0.4.x**：接上雲端小本本（手動同步）、HackMD 為主要用量來源。
