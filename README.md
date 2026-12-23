# AI Usage｜Chrome Extension 0.3.4

把 AI 用量做成你和 agent 都讀得到的工具：工具列徽章看剩餘 %，muse.ai 面板放筆記與提示詞，支援 WebMCP 的 agent 可以直接呼叫。

## 免費版流程圖

先以 Muse 為例：AI Agent 定期排程發布資訊到 HackMD，Extension 再去 HackMD 抓取。若抓取或解析有問題，Extension 產生修復提示詞，呼叫 AI 判斷格式與內容，調整後重新發布，形成修復迴圈。

```mermaid
flowchart TD
    A[AI Agent<br/>以 Muse 為例] -->|定期排程<br/>每天早上 8 點| B[查詢目前用量<br/>每週 % / 重置 / 額外 token]
    B --> C[發布到 HackMD 公開額度頁<br/>quota-json 區塊]
    C --> D[AI Usage Extension<br/>依設定時間抓取公開頁]
    D --> E{解析成功？}
    E -->|成功| F[徽章 / Popup / 面板<br/>顯示剩餘 % 與倒數]
    E -->|失敗| G[產生修復提示詞<br/>含錯誤訊息與正確格式]
    G --> H[呼叫 AI Agent 判斷<br/>格式與內容問題]
    H -->|調整後重新發布| C
    F --> I[WebMCP tools<br/>agent 直接呼叫用量與小本本]
```

## 免費版架構圖

```mermaid
flowchart LR
    subgraph Agent[AI Agent 層]
        A1[Muse 排程任務]
        A2[修復判斷]
    end
    subgraph Publish[發布層]
        B1[HackMD 公開額度頁<br/>免費 API 400 次/月]
        B2[HackMD 公開討論頁]
    end
    subgraph Ext[Chrome Extension]
        C1[Background<br/>定時抓取與解析]
        C2[Popup 與徽章]
        C3[筆記/提示詞面板]
        C4[字串小本本與本機 token]
        C5[WebMCP tools]
    end
    A1 -->|API 更新 quota-json<br/>約 30 次/月| B1
    C1 -->|抓公開頁<br/>不耗 API 額度| B1
    C1 --> C2
    C1 --> C3
    C4 --> C3
    C1 --> C5
    C1 -.->|解析失敗時<br/>修復提示詞| A2
    A2 -.->|修正格式與內容| B1
```

公開頁面：https://trinity-if.github.io/chrome-ext-ai-usage/

## 免費版（推薦）

- HackMD 免費版 API 額度 **400 次／月**；agent 每天更新額度頁一次，一個月約 30 次，遠低於上限。
- Extension 抓公開頁，不需要 HackMD token，不消耗 API 額度。
- 本機功能全開：徽章、popup、重置倒數、字串小本本、筆記／提示詞面板、WebMCP tools、匯出 JSON。

## 付費功能（等待許願中）

雲端紀錄庫 API（read / write token 跨裝置讀寫）、團隊共用帳本、歷史分析與額度警示。等待許願中：想要什麼功能就留言許願。先用免費版。

## 公開討論

歡迎任何人留言：https://hackmd.io/@Trinity-if/SyCsHs_WQx
也可以在 GitHub 開 issue。

## 它做什麼

- 背景依設定抓 HackMD 公開頁（每 15 分鐘、1 小時、2 小時、6 小時、8 小時，或每天固定時間，預設每 15 分鐘） `https://hackmd.io/@your-account/your-quota-note`，解析頁面裡的 `quota-json`。
- Popup 顯示已使用 %、0% → 100% 進度條、剩餘 %、重置倒數、額外 token、狀態燈與建議。
- 工具列圖示徽章顯示已用 %（用量），例如 `85%`。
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

## 社群

Discord AIPM.tw：https://discord.gg/HMNWvk3UG（許願功能、討論定價、分享 agent 用法）

## 手動安裝更新（覆蓋更新）

固定用同一個資料夾：把新版 zip 解壓覆蓋到原本載入的資料夾，再到 chrome://extensions 按重新整理。不要解壓到新資料夾重新載入，那會變成新的 Extension、設定不會跟著走。Chrome Web Store 版會自動更新。
