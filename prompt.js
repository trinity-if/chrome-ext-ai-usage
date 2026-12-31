// Shared prompt template filling for popup and content script.
const AIPM_DEFAULT_PROMPT = [
  "這是我的 AI 用量與筆記，請先讀完再幫我做事。",
  "",
  "用量：已使用 {used_percent}%，剩餘 {remaining_percent}%，重置時間 {reset_at}，額外 token 剩餘 {extra_tokens}。",
  "用量來源：api.aipm.tw（雲端最新用量 GET /v1/usage/latest）",
  "",
  "我的字串紀錄：",
  "{strings}",
  "",
  "請依剩餘額度判斷：現在適合排大任務，還是省著用？",
  "做完後，請把重要結論整理成一筆字串紀錄交回給我，格式 key: value。"
].join("\n");

function aipmFillPrompt(template, usage, strings, hackmdUrl) {
  const u = usage || {};
  const stringLines = (strings && strings.length)
    ? strings.map((s) => "- " + s.key + ": " + s.value).join("\n")
    : "- （還沒有字串紀錄）";
  const extra = u.extra_tokens_remaining != null
    ? (u.extra_tokens_remaining >= 1e8 ? Math.round(u.extra_tokens_remaining / 1e8) + " 億" : String(u.extra_tokens_remaining))
    : "未知";
  const values = {
    used_percent: u.used_percent != null ? String(u.used_percent) : "未知",
    remaining_percent: u.remaining_percent != null ? String(u.remaining_percent) : "未知",
    reset_at: u.reset_at || "未知",
    extra_tokens: extra,
    strings: stringLines,
    hackmd_url: hackmdUrl || "",
    today: new Date().toISOString().slice(0, 10)
  };
  return String(template || AIPM_DEFAULT_PROMPT).replace(/\{(\w+)\}/g, (m, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] : m
  );
}

// Instructions that let an AI agent publish a usage page / custom HTML page via the public page API.
function aipmPublicPageApiLines(opts) {
  const o = opts || {};
  const cloud = o.cloud || {};
  const apiBase = cloud.api_base || "https://api.aipm.tw";
  const writeToken = cloud.write_token || o.writeToken || "";
  const username = o.username ? String(o.username).trim() : "";
  const publicUrl = o.publicUrl || (username ? "https://muse.aipm.tw/" + username : null);
  const publicLine = username
    ? "目前已設定 username：" + username + "，公開網址：" + (publicUrl || "https://muse.aipm.tw/" + username)
    : "目前尚未取得 username（下面用 {username} 佔位）：請先用下方的設定 username API 幫我設定（或提醒我先在擴充功能設定 username），設定後公開網址是 https://muse.aipm.tw/{username}。";
  return [
    "公開頁 API（讓你自己發布我的 AI 用量頁或自訂 HTML 頁）：",
    "- " + publicLine,
    "- 設定 username：" + apiBase + "/v1/username",
    "  方法 PUT，Header：Authorization: Bearer <write_token>、Content-Type: application/json",
    "  body：{\"username\":\"3–30 字小寫英數、_、-，第一字元須為英數\"}",
    "- 發布頁面：" + apiBase + "/v1/pages",
    "  方法 POST，Header：Authorization: Bearer <write_token>、Content-Type: application/json",
    "  body：{\"title\":\"頁面標題（最多 120 字）\",\"html\":\"<!doctype html>...完整 HTML 內容...\",\"ttl_days\":7}",
    "  上面 <write_token> 就是你的雲端 Write token（已附在上方雲端資訊）。發布成功會回傳 { ok, url, expires_at }，公開連結 url 就是 https://muse.aipm.tw/" + (username || "{username}") + "。",
    "  預設暫存 7 天（ttl_days 最長 30 天），到期會自動下架，需要長期展示就要定期重新發布。",
    "- 安全提醒：write token 只給可信的 agent 使用，不要公開分享，也不要把 token 寫進公開頁 HTML、公開文件或公開連結。"
  ];
}

// Full agent prompt copied by the popup (local notebook + usage + optional cloud APIs).
function aipmBuildAgentPrompt(opts) {
  const o = opts || {};
  const u = o.usage;
  const tokens = o.tokens || {};
  const hackmdUrl = o.hackmdUrl || "https://hackmd.io/@your-account/your-quota-note";
  const lines = [
    "你是我授權的 AI agent。請用下面的資訊幫我判讀 AI 用量，並把重要結論寫成字串紀錄交回給我。",
    "",
    "用量來源：api.aipm.tw 雲端（最新用量 GET /v1/usage/latest）；HackMD 額度頁僅為選用匯入：" + hackmdUrl,
    "Read token：" + (tokens.read || ""),
    "Write token：" + (tokens.write || ""),
    u ? "目前用量：已使用 " + u.used_percent + "%，剩餘 " + u.remaining_percent + "%，重置時間 " + u.reset_at : "目前用量：尚未抓取"
  ];
  if (o.cloud) {
    const apiBase = o.cloud.api_base || "https://api.aipm.tw";
    lines.push(
      "",
      "雲端小本本 API：" + apiBase,
      "aipm_id：" + o.cloud.aipm_id,
      "雲端 Read token：" + (o.cloud.read_token || ""),
      "雲端 Write token：" + (o.cloud.write_token || ""),
      "讀小本本：GET /v1/strings（Authorization: Bearer 雲端 Read token）",
      "寫小本本：PUT /v1/strings/{key}，JSON body {\"value\": \"...\"}（Authorization: Bearer 雲端 Write token）",
      "最新用量：GET /v1/usage/latest（Authorization: Bearer 雲端 Read token）",
      "寫入用量：POST /v1/usage（Authorization: Bearer 雲端 Write token），JSON body {\"provider\":\"Muse\",\"used_percent\":15,\"remaining_percent\":85,\"reset_at\":\"ISO 時間\"}",
      "",
      ...aipmPublicPageApiLines(o)
    );
  }
  lines.push("", "請先讀雲端最新用量（GET /v1/usage/latest），再告訴我：現在適合排大任務，還是省著用？下一步做什麼最好？查到新用量時，也請用 write token 寫入 POST /v1/usage 更新我的紀錄。");
  return lines.join("\n");
}
