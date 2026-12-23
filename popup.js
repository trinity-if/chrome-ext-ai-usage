const DEFAULT_HACKMD_URL = "https://hackmd.io/@your-account/your-quota-note";
const $ = (id) => document.getElementById(id);
let state = { usage: null, history: [], strings: [], tokens: null, hackmdUrl: DEFAULT_HACKMD_URL, detectedUsage: null, lastFetchAt: null, lastFetchError: null, schedule: { mode: 'interval', intervalMinutes: 15, dailyTime: '08:00' }, promptTemplate: null, showPanel: true };

function storageGet(keys) {
  if (globalThis.chrome && chrome.storage && chrome.storage.local) return chrome.storage.local.get(keys);
  const out = {};
  keys.forEach((k) => { try { out[k] = JSON.parse(localStorage.getItem(k)); } catch (e) {} });
  return Promise.resolve(out);
}
function storageSet(values) {
  if (globalThis.chrome && chrome.storage && chrome.storage.local) return chrome.storage.local.set(values);
  Object.entries(values).forEach(([k, v]) => localStorage.setItem(k, JSON.stringify(v)));
  return Promise.resolve();
}
function toast(text) {
  const el = $("toast");
  el.textContent = text;
  el.hidden = false;
  setTimeout(() => { el.hidden = true; }, 2200);
}
function fmtDate(iso) {
  if (!iso) return "--";
  const d = new Date(iso);
  return d.toLocaleString("zh-TW", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}
function countdownText(iso) {
  if (!iso) return "--";
  let ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "已到重置時間";
  const totalMinutes = Math.floor(ms / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  return (days ? days + " 天 " : "") + hours + " 小時 " + minutes + " 分";
}
function statusFor(remaining) {
  if (remaining == null) return "⚪";
  if (remaining > 50) return "🟢";
  if (remaining >= 20) return "🟡";
  return "🔴";
}

function errorAdvice(err) {
  const url = state.hackmdUrl || "";
  if (!url || url.includes("your-account") || url.includes("your-quota-note"))
    return "你還沒填自己的額度頁連結。點下方「開啟 muse.ai 幫我設定」，讓 agent 幫你建立 HackMD 額度頁，再把網址貼回上面的連結欄儲存。";
  const e = String(err || "").toLowerCase();
  if (e.includes("404") || e.includes("not found"))
    return "連結找不到頁面。請確認網址正確、頁面還在，且閱讀權限是「任何人有連結可讀」。改好後按「立即抓取」再試。";
  if (e.includes("quota") || e.includes("json") || e.includes("parse") || e.includes("format"))
    return "頁面抓到了，但 quota-json 格式不對。點「複製修復提示詞給 AI」，貼給你的 agent，它會判斷格式問題並重新發布。";
  if (e.includes("fetch") || e.includes("network") || e.includes("failed"))
    return "網路連不上 HackMD。先確認網路正常、HackMD 打得開，再按「立即抓取」。若一直失敗，點「複製修復提示詞給 AI」讓 agent 檢查。";
  return "先確認連結正確且頁面公開可讀，再按「立即抓取」。還是不行就點「複製修復提示詞給 AI」，讓 agent 判斷問題並修好。";
}

function render() {
  const u = state.usage;
  const used = u ? u.used_percent : null;
  const remaining = u ? u.remaining_percent : null;
  $("provider").textContent = u ? (u.provider || "Muse") + " 用量" : "Muse 用量";
  $("plan").textContent = u ? (u.plan || "") : "";
  $("usedPercent").textContent = used == null ? "--" : used;
  $("remainingPercent").textContent = remaining == null ? "--%" : remaining + "%";
  $("resetAt").textContent = u ? fmtDate(u.reset_at) : "--";
  $("countdown").textContent = u ? countdownText(u.reset_at) : "--";
  $("extraTokens").textContent = u && u.extra_tokens_remaining != null
    ? (u.extra_tokens_remaining >= 1e8 ? Math.round(u.extra_tokens_remaining / 1e8) + " 億" : u.extra_tokens_remaining.toLocaleString())
    : "--";
  $("statusLight").textContent = statusFor(remaining);
  $("suggestion").textContent = u && u.suggestions && u.suggestions[0] ? u.suggestions[0] : "";
  requestAnimationFrame(() => { $("barFill").style.width = (used == null ? 0 : Math.max(0, Math.min(100, used))) + "%"; });
  const sched = state.schedule || { mode: "interval", intervalMinutes: 15, dailyTime: "08:00" };
  const schedLabel = sched.mode === "daily" ? "每天 " + sched.dailyTime : (sched.intervalMinutes < 60 ? "每 " + sched.intervalMinutes + " 分鐘" : "每 " + (sched.intervalMinutes / 60) + " 小時");
  $("fetchInfo").textContent = state.lastFetchError
    ? "上次抓取失敗：" + state.lastFetchError + "（" + schedLabel + "會再試）"
    : schedLabel + "自動抓 HackMD 公開頁" + (state.lastFetchAt ? "｜上次 " + fmtDate(state.lastFetchAt) : "");
  $("scheduleMode").value = sched.mode === "daily" ? "daily" : String(sched.intervalMinutes);
  $("dailyTime").value = sched.dailyTime || "08:00";
  $("dailyRow").hidden = $("scheduleMode").value !== "daily";
  $("scheduleInfo").textContent = "目前設定：" + schedLabel + "抓一次";
  const showError = !!state.lastFetchError || !state.hackmdUrl || state.hackmdUrl.includes("your-account");
  $("errorBox").hidden = !showError;
  if (showError) $("errorAdvice").textContent = errorAdvice(state.lastFetchError);
  $("hackmdUrl").value = state.hackmdUrl || DEFAULT_HACKMD_URL;
  if (state.detectedUsage) {
    $("detected").hidden = false;
    $("detected").textContent = "在 " + state.detectedUsage.provider + " 偵測到約已使用 " + state.detectedUsage.used_percent + "%，確認後可用手動紀錄存一筆。";
  } else {
    $("detected").hidden = true;
  }
  $("stringList").innerHTML = (state.strings || []).slice().reverse().slice(0, 8).map((s) =>
    "<li><span class=\"key\">" + escapeHtml(s.key) + "</span> " + escapeHtml(s.value) + "<br><span class=\"muted\">" + fmtDate(s.updated_at) + "</span></li>"
  ).join("") || "<li class=\"muted\">還沒有字串紀錄</li>";
  $("historyList").innerHTML = (state.history || []).slice().reverse().slice(0, 6).map((h) =>
    "<li>已用 " + h.used_percent + "%｜剩 " + h.remaining_percent + "%｜重置 " + fmtDate(h.reset_at) + "<br><span class=\"muted\">抓取 " + fmtDate(h.fetched_at) + "</span></li>"
  ).join("") || "<li class=\"muted\">還沒有歷史紀錄</li>";
  if (document.activeElement !== $("promptTemplate")) {
    $("promptTemplate").value = state.promptTemplate || AIPM_DEFAULT_PROMPT;
  }
  $("showPanel").checked = state.showPanel !== false;
  if (state.tokens) {
    $("readToken").value = state.tokens.read || "";
    $("writeToken").value = state.tokens.write || "";
  }
}
function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
async function load() {
  const data = await storageGet(["usage", "history", "strings", "tokens", "hackmdUrl", "detectedUsage", "lastFetchAt", "lastFetchError", "schedule", "promptTemplate", "showPanel"]);
  state = { ...state, ...data };
  if (!state.tokens) await makeTokens(false);
  render();
}
function randomToken(prefix) {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return prefix + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
async function makeTokens(announce = true) {
  state.tokens = { read: randomToken("aipm_read_"), write: randomToken("aipm_write_"), created_at: new Date().toISOString() };
  await storageSet({ tokens: state.tokens });
  render();
  if (announce) toast("已重新產生 token，舊的作廢");
}
async function copyText(text, message) {
  await navigator.clipboard.writeText(text);
  toast(message || "已複製");
}


const SETUP_PROMPT = [
  "請幫我設定 AI Usage Chrome Extension 的額度頁，我沒有 HackMD CLI，請你全程代勞：",
  "1. 查詢我目前的 Muse 用量額度（已用 %、剩餘 %、重置時間、額外 token）。",
  "2. 在我的 HackMD 建立一頁「Muse 用量額度」，閱讀權限設為任何人有連結可讀（guest），只有我可編輯。",
  "3. 頁面裡放一個 quota-json 區塊，格式如下，數字填我目前的真實額度：",
  "<!-- quota-json:start -->",
  "```json",
  "{\"schema\":\"aipm.muse-quota.v1\",\"provider\":\"Muse\",\"plan\":\"free\",\"weekly\":{\"used_percent\":15,\"remaining_percent\":85,\"reset_at\":\"2026-12-24T15:42:00+08:00\"},\"extra_tokens\":{\"used_percent\":0,\"remaining\":31000000000},\"updated_at\":\"2026-12-23T09:00:00+08:00\"}",
  "```",
  "<!-- quota-json:end -->",
  "4. 排程每天早上 08:00（我的時區）自動查詢額度並更新同一頁的 quota-json。",
  "5. 完成後把 HackMD 頁面網址給我，我要貼回 AI Usage Extension 的「HackMD 公開頁」欄位。",
  "HackMD 免費 API 每月 400 次，每天更新約 30 次就夠了。"
].join("\n");
$("setupBtn").addEventListener("click", () => {
  chrome.tabs.create({ url: "https://muse.ai/?prompt=" + encodeURIComponent(SETUP_PROMPT) });
});
$("setupBtn2").addEventListener("click", () => {
  chrome.tabs.create({ url: "https://muse.ai/?prompt=" + encodeURIComponent(SETUP_PROMPT) });
});
$("setupCopyBtn").addEventListener("click", () => copyText(SETUP_PROMPT, "設定提示詞已複製"));

$("refreshBtn").addEventListener("click", async () => {
  $("refreshBtn").textContent = "抓取中…";
  try {
    if (globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage) {
      const result = await chrome.runtime.sendMessage({ type: "refresh-usage" });
      toast(result && result.ok ? "已更新用量" : "抓取失敗：" + (result && result.error || "未知錯誤"));
    } else {
      toast("預覽模式無法背景抓取，請在 Chrome 裡使用");
    }
  } finally {
    $("refreshBtn").textContent = "立即抓取";
    await load();
  }
});
$("repairBtn").addEventListener("click", async () => {
  const prompt = [
    "請幫我檢查並修復 HackMD 額度頁，讓 AI Usage Extension 能正確抓取。",
    "HackMD 公開頁：" + state.hackmdUrl,
    "Extension 上次抓取錯誤：" + (state.lastFetchError || "（目前沒有錯誤，請檢查格式是否仍正確）"),
    "請判斷格式與內容問題，調整後重新發布。頁面必須包含 quota-json 區塊，格式如下：",
    "<!-- quota-json:start -->",
    "```json",
    JSON.stringify({schema:"aipm.muse-quota.v1",provider:"Muse",plan:"free",weekly:{used_percent:15,remaining_percent:85,reset_at:"2026-12-24T15:42:00+08:00"},extra_tokens:{used_percent:0,remaining:31000000000},updated_at:new Date().toISOString()}, null, 2),
    "```",
    "<!-- quota-json:end -->",
    "修復後請回報：問題是什麼、改了什麼、新的已用/剩餘百分比與重置時間。"
  ].join("\n");
  await copyText(prompt, "修復提示詞已複製，貼給你的 AI Agent");
});
$("manualRange").addEventListener("input", (e) => { $("manualValue").textContent = e.target.value + "%"; });
$("manualSave").addEventListener("click", async () => {
  const used = parseInt($("manualRange").value, 10);
  const resetValue = $("manualReset").value;
  const record = {
    provider: "Muse", plan: state.usage ? state.usage.plan : "free",
    used_percent: used, remaining_percent: 100 - used,
    reset_at: resetValue ? new Date(resetValue).toISOString() : (state.usage ? state.usage.reset_at : null),
    extra_tokens_remaining: state.usage ? state.usage.extra_tokens_remaining : null,
    suggestions: [], source_updated_at: null,
    fetched_at: new Date().toISOString(), source: "manual", reason: "manual"
  };
  state.usage = record;
  state.history = [...(state.history || []), record].slice(-200);
  await storageSet({ usage: state.usage, history: state.history });
  render();
  toast("已存一筆手動紀錄");
});
$("stringSave").addEventListener("click", async () => {
  const key = $("stringKey").value.trim();
  const value = $("stringValue").value.trim();
  if (!key || !value) { toast("key 和內容都要填"); return; }
  const item = { schema: "aipm.string.v1", key, value, tags: [], updated_at: new Date().toISOString(), written_by: "user" };
  state.strings = [...(state.strings || []).filter((s) => s.key !== key), item];
  await storageSet({ strings: state.strings });
  $("stringValue").value = "";
  render();
  toast("字串已寫入小本本");
});
$("tokenBtn").addEventListener("click", () => makeTokens(true));
document.querySelectorAll("[data-copy]").forEach((btn) => {
  btn.addEventListener("click", () => copyText($(btn.dataset.copy).value, "token 已複製"));
});
$("promptBtn").addEventListener("click", async () => {
  const u = state.usage;
  const prompt = [
    "你是我授權的 AI agent。請用下面的資訊幫我判讀 AI 用量，並把重要結論寫成字串紀錄交回給我。",
    "",
    "HackMD 公開額度頁：" + (state.hackmdUrl || DEFAULT_HACKMD_URL),
    "Read token：" + (state.tokens ? state.tokens.read : ""),
    "Write token：" + (state.tokens ? state.tokens.write : ""),
    u ? "目前用量：已使用 " + u.used_percent + "%，剩餘 " + u.remaining_percent + "%，重置時間 " + u.reset_at : "目前用量：尚未抓取",
    "",
    "請先讀額度頁的 quota-json，再告訴我：現在適合排大任務，還是省著用？下一步做什麼最好？"
  ].join("\n");
  await copyText(prompt, "給 Agent 的提示詞已複製");
});
$("urlSave").addEventListener("click", async () => {
  state.hackmdUrl = $("hackmdUrl").value.trim() || DEFAULT_HACKMD_URL;
  await storageSet({ hackmdUrl: state.hackmdUrl });
  toast("HackMD 公開頁已儲存，之後依抓取時間設定抓這一頁");
});
$("exportBtn").addEventListener("click", () => {
  const payload = { schema: "aipm.usage-export.v1", exported_at: new Date().toISOString(), usage: state.usage, history: state.history, strings: state.strings };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "chrome-ext-ai-usage.json";
  a.click();
  URL.revokeObjectURL(a.href);
});

load();
setInterval(() => { if (state.usage) $("countdown").textContent = countdownText(state.usage.reset_at); }, 30000);

$("scheduleMode").addEventListener("change", (e) => {
  $("dailyRow").hidden = e.target.value !== "daily";
});
$("scheduleSave").addEventListener("click", async () => {
  const modeValue = $("scheduleMode").value;
  const schedule = modeValue === "daily"
    ? { mode: "daily", intervalMinutes: 15, dailyTime: $("dailyTime").value || "08:00" }
    : { mode: "interval", intervalMinutes: parseInt(modeValue, 10), dailyTime: $("dailyTime").value || "08:00" };
  state.schedule = schedule;
  await storageSet({ schedule });
  if (globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage) {
    const result = await chrome.runtime.sendMessage({ type: "update-schedule", schedule });
    toast(result && result.ok ? "已設定：" + result.label + "抓一次" : "設定已儲存");
  } else {
    toast("設定已儲存（預覽模式）");
  }
  render();
});

$("promptSave").addEventListener("click", async () => {
  state.promptTemplate = $("promptTemplate").value;
  state.showPanel = $("showPanel").checked;
  await storageSet({ promptTemplate: state.promptTemplate, showPanel: state.showPanel });
  toast("筆記已儲存，muse.ai 面板會同步更新");
});
$("showPanel").addEventListener("change", async (e) => {
  state.showPanel = e.target.checked;
  await storageSet({ showPanel: state.showPanel });
});
$("promptCopyFilled").addEventListener("click", async () => {
  const filled = aipmFillPrompt($("promptTemplate").value, state.usage, state.strings, state.hackmdUrl || DEFAULT_HACKMD_URL);
  await copyText(filled, "填好的提示詞已複製");
});
