# AI Usage｜Chrome Extension 0.3.3

把 AI 用量做成你和 agent 都讀得到的工具：工具列徽章看剩餘 %，muse.ai 面板放筆記與提示詞，支援 WebMCP 的 agent 可以直接呼叫。

```mermaid
flowchart LR
    A[AI 用量<br/>每週 % / 重置 / 額外 token] --> B[Agent 每天更新一次<br/>HackMD 公開額度頁]
    B --> C[AI Usage Extension<br/>依設定時間抓公開頁]
    C --> D[工具列徽章<br/>剩餘 %]
    C --> E[Popup<br/>進度條與重置倒數]
    C --> F[muse.ai 面板<br/>筆記與提示詞]
    C --> G[WebMCP tools<br/>agent 直接呼叫]
    C -.-> H[付費功能開發中<br/>雲端紀錄庫 / 團隊帳本 / 警示]
```

## 免費版（推薦）

- HackMD 免費版 API 額度 **400 次／月**；agent 每天更新額度頁一次，一個月約 30 次，遠低於上限。
- Extension 抓公開頁，不需要 HackMD token，不消耗 API 額度。
- 本機功能全開：徽章、popup、重置倒數、字串小本本、筆記／提示詞面板、WebMCP tools、匯出 JSON。

## 付費功能（開發中）

雲端紀錄庫 API（read / write token 跨裝置讀寫）、團隊共用帳本、歷史分析與額度警示。還沒上線，先用免費版。

## 公開討論

歡迎任何人留言：https://hackmd.io/@Trinity-if/SyCsHs_WQx
也可以在 GitHub 開 issue。

## 它做什麼

- 背景依設定抓 HackMD 公開頁（每 15 分鐘、1 小時、2 小時、6 小時、8 小時，或每天固定時間，預設每 15 分鐘） `https://hackmd.io/@your-account/your-quota-note`，解析頁面裡的 `quota-json`。
- Popup 顯示已使用 %、0% → 100% 進度條、剩餘 %、重置倒數、額外 token、狀態燈與建議。
- 工具列圖示徽章顯示剩餘 %，例如 `85%`。
- 手動紀錄：拉滑桿存一筆用量。
- Agent 小本本：用 key 寫入字串紀錄。
- 筆記／提示詞面板：在 muse.ai / claude.ai 頁面右下角顯示用量與填好的提示詞，agent 讀得到；可一鍵複製或填入輸入框，範本可在 popup 編輯，支援 {used_percent}、{remaining_percent}、{reset_at}、{strings} 等佔位符。頁面同時注入 application/json 資料（#aipm-usage-data），網頁也可用 read token 透過 externally_connectable 抓取。若瀏覽器支援 WebMCP（document.modelContext，Chrome origin trial 或 testing flag），還會註冊 get_ai_usage、get_agent_prompt、write_agent_string 三個 tools 給 agent 直接呼叫；不支援時自動退回面板與 JSON。
- Read / Write Token：本機產生，附「複製給 Agent 的提示詞」。
- 匯出 JSON：用量、歷史與字串紀錄。
- 在 Muse / Claude / ChatGPT / Gemini 頁面若看到明確的 usage 百分比，會存成候選值，在 popup 提醒確認；不讀對話內容。

## 安裝（開發者模式）

1. 解壓縮 zip，得到 `chrome-ext-ai-usage` 資料夾。
2. Chrome 開 `chrome://extensions`。
3. 右上角開啟「開發人員模式」。
4. 按「載入未封裝項目」，選 `chrome-ext-ai-usage` 資料夾。
5. 把 AI Usage 釘在工具列，點開看用量。安裝後會立刻抓一次，之後依「抓取時間設定」自動抓。

## 設定

Popup 最下方可以改 HackMD 公開頁網址。頁面裡要有 `quota-json` 區塊，格式參考 HackMD「Muse 用量額度」。

## 邊界

- 只抓公開頁，不需要 HackMD token。
- Token 目前是本機版，用來跑通流程；雲端版會改成雜湊儲存、可撤銷、可到期。
- 不紀錄對話內容，不繞過任何用量限制。

## 下一步

- 0.1：自己連用七天，確認自動抓取與徽章真的有用。
- 1：雲端紀錄庫 API，agent 用 read / write token 真的讀寫。
- 10：多家 AI usage 帳本、點子收件匣、個人營運頁即時區塊。
- 100：Pro / Team 訂閱。

## 隱私（public repo 注意）

- 程式碼不含任何金鑰、token 或個人資料；read / write token 在使用者瀏覽器本機隨機產生，只存在 chrome.storage.local。
- 預設 HackMD 網址是範例佔位符，請在 popup 改成你自己的公開額度頁；不要把私人筆記網址或 token 提交到公開 repo。
- popup 的「複製 agent 提示詞」會包含你的 read / write token，只貼給你信任的 agent，不要公開分享。
- Extension 只抓你設定的公開頁，不讀取對話內容；用量、歷史與字串紀錄都只存在本機。

> 非官方工具，與 Meta、Google 無關，未獲其背書。Muse、Chrome 為其各自所有者的商標，本專案僅以描述用途的方式提及。
