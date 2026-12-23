// Shared prompt template filling for popup and content script.
const AIPM_DEFAULT_PROMPT = [
  "這是我的 AI 用量與筆記，請先讀完再幫我做事。",
  "",
  "用量：已使用 {used_percent}%，剩餘 {remaining_percent}%，重置時間 {reset_at}，額外 token 剩餘 {extra_tokens}。",
  "額度頁：{hackmd_url}",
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
