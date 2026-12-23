# AI Usage 後端（Cloudflare Workers + D1）

定位：aipm.tw 工具群共用後端，AI Usage 是第一個工具。
選 Cloudflare 的理由：全球節點、免維護伺服器、免費額度夠 150 付費用戶起步、部署一條指令。
exe.dev 留給個人營運頁 MVP 這類完整應用。

## 資料模型
- users：id（muse_id UUID）、email、plan、credits、created_at
- tokens：id、user_id、kind（read/write）、token_hash、revoked_at
- strings：id、user_id、key、value、updated_at（agent 小本本）
- usage_records：id、user_id、provider、used_percent、remaining_percent、reset_at、recorded_at

## API 草案
- POST /v1/register → 建立 muse_id 與 read/write token（token 只回傳一次，資料庫存雜湊）
- GET /v1/strings（read token）
- PUT /v1/strings/:key（write token）
- GET /v1/strings/search?q=（read token，之後接 RAG）
- POST /v1/usage（write token）
- GET /v1/usage/latest（read token）
- POST /v1/credits/topup（金流 webhook，儲值）

## 部署（需要 Trinity 的 Cloudflare 帳號）
1. npm i -g wrangler && wrangler login
2. wrangler d1 create aipm-db
3. wrangler d1 execute aipm-db --file=schema.sql --remote
4. wrangler deploy
自訂網域建議 api.aipm.tw。
