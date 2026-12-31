const DEFAULT_HACKMD_URL = "https://hackmd.io/@your-account/your-quota-note";
const $ = (id) => document.getElementById(id);
let state = { usage: null, history: [], strings: [], tokens: null, hackmdUrl: DEFAULT_HACKMD_URL, detectedUsage: null, lastFetchAt: null, lastFetchError: null, schedule: { mode: 'interval', intervalMinutes: 15, dailyTime: '08:00' }, promptTemplate: null, showPanel: true, cloud: null, hackmdImportEnabled: false, autoPublishUsage: false, publicUsername: null, publicUrl: null };
let publicProfile = { username: null, url: null };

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
  const e = String(err || "").toLowerCase();
  if (!state.cloud)
    return "尚未連接雲端。請先在上方用 Google 登入連接 api.aipm.tw，之後用量會自動同步；未連接時可用手動紀錄與小本本。";
  if (e.includes("尚無用量") || e.includes("no usage"))
    return "雲端還沒有用量紀錄。點「複製修復提示詞給 AI」貼給你的 agent，它會查詢用量並寫入 api.aipm.tw；也可以先用手動紀錄存一筆。";
  if (e.includes("401") || e.includes("unauthorized") || e.includes("token"))
    return "雲端 token 可能失效。請重新用 Google 登入兌換，或匯入之前的雲端備份，再按「立即更新」。";
  if (e.includes("404") || e.includes("not found"))
    return "雲端找不到資料。請確認已連接正確帳號，並讓 agent 先寫入一筆用量（POST /v1/usage），再按「立即更新」。";
  if (e.includes("fetch") || e.includes("network") || e.includes("failed"))
    return "網路連不上 api.aipm.tw。先確認網路正常，再按「立即更新」。若一直失敗，點「複製修復提示詞給 AI」讓 agent 檢查。";
  return "先確認已連接雲端且 agent 有寫入用量，再按「立即更新」。還是不行就點「複製修復提示詞給 AI」，讓 agent 判斷問題並修好。";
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
    ? "上次更新失敗：" + state.lastFetchError + "（" + schedLabel + "會再試）"
    : state.cloud
      ? schedLabel + "自動從 api.aipm.tw 同步用量" + (state.lastFetchAt ? "｜上次 " + fmtDate(state.lastFetchAt) : "")
      : state.hackmdImportEnabled
        ? schedLabel + "自動從 HackMD 匯入用量（進階）" + (state.lastFetchAt ? "｜上次 " + fmtDate(state.lastFetchAt) : "")
        : "尚未連接雲端：連接後" + schedLabel + "自動同步用量";
  $("scheduleMode").value = sched.mode === "daily" ? "daily" : String(sched.intervalMinutes);
  $("dailyTime").value = sched.dailyTime || "08:00";
  $("dailyRow").hidden = $("scheduleMode").value !== "daily";
  $("scheduleInfo").textContent = "目前設定：" + schedLabel + "更新一次";
  const showError = !!state.lastFetchError;
  $("errorBox").hidden = !showError;
  if (showError) $("errorAdvice").textContent = errorAdvice(state.lastFetchError);
  if (document.activeElement !== $("hackmdUrl")) $("hackmdUrl").value = state.hackmdUrl || DEFAULT_HACKMD_URL;
  $("hackmdImportEnabled").checked = !!state.hackmdImportEnabled;
  if (state.detectedUsage) {
    $("detected").hidden = false;
    $("detected").textContent = "在 " + state.detectedUsage.provider + " 偵測到約已使用 " + state.detectedUsage.used_percent + "%，已自動更新用量與 icon。";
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
  const cloud = state.cloud;
  $("cloudInfo").textContent = cloud
    ? "已連接｜aipm_id：" + cloud.aipm_id + (cloud.email ? "｜" + cloud.email : "") + (cloud.last_sync_at ? "｜上次同步 " + fmtDate(cloud.last_sync_at) : "｜尚未同步")
    : "尚未連接，請在上方連接雲端。登入一次，用量與小本本會自動一起同步。";
  $("cloudGuideInfo").textContent = cloud
    ? "已連接 api.aipm.tw｜aipm_id：" + cloud.aipm_id + (cloud.email ? "｜" + cloud.email : "") + "。用量自動同步中。"
    : "尚未連接。用 Google 登入連接後，用量會自動從 api.aipm.tw 同步，不用填任何網址；未連接時手動紀錄與小本本照常可用。";
  $("cloudGuideLogin").hidden = !!cloud;
  $("cloudSyncAll").disabled = !cloud;
  $("cloudExport").disabled = !cloud;
  $("publicUsernameSave").disabled = !cloud;
  $("publicPagePublish").disabled = !cloud;
  $("publicUsagePublish").disabled = !cloud;
  $("autoPublishUsage").checked = !!state.autoPublishUsage;
  if (publicProfile.username) {
    $("publicUsernameInfo").textContent = "目前 username：@" + publicProfile.username;
    $("publicUsernameLinkRow").hidden = false;
    $("publicUsernameLink").value = publicProfile.url || "";
    if (document.activeElement !== $("publicUsernameInput") && !$("publicUsernameInput").value) {
      $("publicUsernameInput").value = publicProfile.username;
    }
  } else {
    $("publicUsernameInfo").textContent = cloud ? "尚未設定 username（設定後才能發布公開頁）" : "請先連接雲端，再設定公開頁 username";
    $("publicUsernameLinkRow").hidden = true;
    $("publicUsernameLink").value = "";
  }
}
async function refreshPublicUsername() {
  if (!state.cloud) { publicProfile = { username: null, url: null }; render(); return; }
  try {
    const info = await AIPM_CLOUD.getUsername(fetch, state.cloud);
    publicProfile = { username: info.username || null, url: info.url || null };
    state.publicUsername = publicProfile.username;
    state.publicUrl = publicProfile.url;
    await storageSet({ publicUsername: state.publicUsername, publicUrl: state.publicUrl });
  } catch (e) {
    $("publicUsernameInfo").textContent = "讀取 username 失敗：" + e.message;
    return;
  }
  render();
}
function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
async function load() {
  const data = await storageGet(["usage", "history", "strings", "tokens", "hackmdUrl", "hackmdImportEnabled", "detectedUsage", "lastFetchAt", "lastFetchError", "schedule", "promptTemplate", "showPanel", "cloud", "autoPublishUsage", "publicUsername", "publicUrl"]);
  state = { ...state, ...data };
  if (state.cloud) {
    const migrated = AIPM_CLOUD.normalizeCloud(state.cloud);
    if (JSON.stringify(migrated) !== JSON.stringify(state.cloud)) {
      state.cloud = migrated;
      await storageSet({ cloud: state.cloud });
    }
  }
  if (!state.tokens) await makeTokens(false);
  render();
  refreshPublicUsername();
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
  "請幫我設定 AI Usage Chrome Extension（雲端版，api.aipm.tw）：",
  "1. 我會先在 Extension 上方用 Google 登入連接雲端，取得 aipm_id 與裝置 token。",
  "2. 請查詢我目前的 Muse 用量額度（已用 %、剩餘 %、重置時間、額外 token）。",
  "3. 用我給你的雲端 Write token，把用量寫入 POST https://api.aipm.tw/v1/usage，JSON body：{\"provider\":\"Muse\",\"used_percent\":15,\"remaining_percent\":85,\"reset_at\":\"ISO 時間\"}（數字換成我的真實額度）。",
  "4. 排程每天早上 08:00（我的時區）自動查詢額度並用同樣方式更新一筆。",
  "5. 完成後回報已用/剩餘百分比與重置時間，我會在 Extension 按「立即更新」確認顯示。"
].join("\n");
$("setupBtn").addEventListener("click", () => {
  chrome.tabs.create({ url: "https://muse.ai/?prompt=" + encodeURIComponent(SETUP_PROMPT) });
});
$("setupBtn2").addEventListener("click", () => {
  chrome.tabs.create({ url: "https://muse.ai/?prompt=" + encodeURIComponent(SETUP_PROMPT) });
});
$("setupCopyBtn").addEventListener("click", () => copyText(SETUP_PROMPT, "設定提示詞已複製"));

$("refreshBtn").addEventListener("click", async () => {
  $("refreshBtn").textContent = "更新中…";
  try {
    if (globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage) {
      const result = await chrome.runtime.sendMessage({ type: "refresh-usage", force: true });
      toast(result && result.ok ? "已更新用量" : "更新失敗：" + (result && result.error || "未知錯誤"));
    } else {
      toast("預覽模式無法背景更新，請在 Chrome 裡使用");
    }
  } finally {
    $("refreshBtn").textContent = "立即更新";
    await load();
  }
});
$("repairBtn").addEventListener("click", async () => {
  const prompt = [
    "請幫我檢查 AI Usage Extension 的雲端用量同步（api.aipm.tw），讓它能正確顯示。",
    "Extension 上次更新錯誤：" + (state.lastFetchError || "（目前沒有錯誤，請檢查雲端是否已有最新用量）"),
    state.cloud ? "我的 aipm_id：" + state.cloud.aipm_id : "我尚未連接雲端，請先提醒我用 Google 登入連接。",
    "請依序檢查：",
    "1. 用雲端 Read token 讀 GET https://api.aipm.tw/v1/usage/latest，確認有最新一筆用量（used_percent、remaining_percent、reset_at）。",
    "2. 若沒有或太舊，查詢我目前的 Muse 用量，用雲端 Write token 寫入 POST https://api.aipm.tw/v1/usage，JSON body：{\"provider\":\"Muse\",\"used_percent\":15,\"remaining_percent\":85,\"reset_at\":\"ISO 時間\"}（數字換成真實額度）。",
    "3. 確認每天 08:00 的排程有在更新用量。",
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
  const prompt = aipmBuildAgentPrompt({
    usage: state.usage,
    hackmdUrl: state.hackmdUrl || DEFAULT_HACKMD_URL,
    tokens: state.tokens,
    cloud: state.cloud,
    username: publicProfile.username || state.publicUsername || null,
    publicUrl: publicProfile.url || state.publicUrl || null
  });
  await copyText(prompt, "給 Agent 的提示詞已複製");
});
$("urlSave").addEventListener("click", async () => {
  state.hackmdUrl = $("hackmdUrl").value.trim() || DEFAULT_HACKMD_URL;
  await storageSet({ hackmdUrl: state.hackmdUrl });
  toast("HackMD 匯入網址已儲存");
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
    toast(result && result.ok ? "已設定：" + result.label + "更新一次" : "設定已儲存");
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


// One sync for everything: push a local (manual/imported) usage first so it
// is not lost, then pull latest usage + merge/push notebook strings.
async function syncAllNow() {
  if (!state.cloud) throw new Error("尚未連接雲端");
  if (state.usage && state.usage.used_percent != null && state.usage.source_type !== "cloud") {
    try { await AIPM_CLOUD.pushUsage(fetch, state.cloud, state.usage); } catch (e) { /* pull below still runs */ }
  }
  const result = await AIPM_CLOUD.syncAll(fetch, state.cloud, state.strings || []);
  state.strings = result.strings;
  state.cloud = { ...state.cloud, last_sync_at: new Date().toISOString() };
  const patch = { strings: state.strings, cloud: state.cloud };
  if (result.usage) {
    const record = { ...result.usage, reason: "sync" };
    const history = Array.isArray(state.history) ? state.history.slice() : [];
    const last = history[history.length - 1];
    if (!last || last.source_updated_at !== record.source_updated_at || last.used_percent !== record.used_percent) {
      history.push(record);
    }
    state.usage = record;
    state.history = history.slice(-200);
    state.lastFetchAt = record.fetched_at;
    state.lastFetchError = null;
    patch.usage = state.usage;
    patch.history = state.history;
    patch.lastFetchAt = state.lastFetchAt;
    patch.lastFetchError = null;
  }
  await storageSet(patch);
  render();
  return result;
}
function syncSummary(prefix, result) {
  const usageText = result.usage ? "用量已用 " + result.usage.used_percent + "%" : "雲端尚無用量紀錄";
  return prefix + "：" + usageText + "，小本本共 " + result.strings.length + " 筆";
}

async function connectCloudQuick(btn) {
  if (btn) { btn.disabled = true; btn.textContent = "連接中…"; }
  try {
    state.cloud = await AIPM_CLOUD.register(fetch);
    await storageSet({ cloud: state.cloud });
    render();
    try {
      const result = await syncAllNow();
      toast(syncSummary("連接並同步完成", result));
    } catch (e) {
      toast("雲端連接完成，但同步失敗：" + e.message + "。可按「立即同步」重試。");
    }
    refreshPublicUsername();
  } catch (e) {
    toast("雲端連接失敗：" + e.message + "。請確認網路後再試。");
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "快速連接（免登入）"; }
    render();
  }
}
function openGoogleLogin() {
  // If already connected, pass link_aipm_id so this agent binds to the account.
  const link = state.cloud && state.cloud.aipm_id
    ? "?link_aipm_id=" + encodeURIComponent(state.cloud.aipm_id)
    : "";
  chrome.tabs.create({ url: AIPM_CLOUD.API_BASE + "/auth" + link });
  toast("已開啟登入頁，登入後把一次性 code 貼回來兌換");
}
async function exchangeLoginCode(code, btn, input) {
  if (btn) { btn.disabled = true; btn.textContent = "兌換中…"; }
  try {
    const exchanged = await AIPM_CLOUD.exchangeCode(fetch, code);
    if (state.cloud && state.cloud.aipm_id !== exchanged.aipm_id &&
        !confirm("目前已連接 aipm_id：" + state.cloud.aipm_id + "\n兌換將切換為：" + exchanged.aipm_id + "\n確定切換嗎？")) {
      toast("已取消兌換");
      return;
    }
    state.cloud = exchanged;
    await storageSet({ cloud: state.cloud });
    if (input) input.value = "";
    $("guideLoginCode").value = "";
    render();
    try {
      const result = await syncAllNow();
      toast(syncSummary("Google 登入並同步完成", result));
    } catch (e) {
      toast("Google 登入完成，但同步失敗：" + e.message + "。可按「立即同步」重試。");
    }
    refreshPublicUsername();
  } catch (e) {
    toast("兌換失敗：" + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "兌換登入"; }
    render();
  }
}
$("guideGoogleLogin").addEventListener("click", openGoogleLogin);
$("guideCloudConnect").addEventListener("click", (e) => connectCloudQuick(e.currentTarget));
$("guideExchange").addEventListener("click", (e) => exchangeLoginCode($("guideLoginCode").value, e.currentTarget, $("guideLoginCode")));
$("hackmdImportEnabled").addEventListener("change", async (e) => {
  const enabled = !!e.target.checked;
  if (enabled && globalThis.chrome && chrome.permissions && chrome.permissions.request) {
    const granted = await chrome.permissions.request({ origins: ["https://hackmd.io/*"] });
    if (!granted) {
      e.target.checked = false;
      toast("未授權 hackmd.io，HackMD 匯入未啟用");
      return;
    }
  }
  if (!enabled && globalThis.chrome && chrome.permissions && chrome.permissions.remove) {
    try { await chrome.permissions.remove({ origins: ["https://hackmd.io/*"] }); } catch (err) { /* already removed */ }
  }
  state.hackmdImportEnabled = enabled;
  await storageSet({ hackmdImportEnabled: enabled });
  toast(enabled ? "已啟用 HackMD 匯入（未連接雲端時依排程抓取）" : "已停用 HackMD 匯入");
  render();
});
$("hackmdImportBtn").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = "匯入中…";
  try {
    if (globalThis.chrome && chrome.permissions && chrome.permissions.request) {
      const granted = await chrome.permissions.request({ origins: ["https://hackmd.io/*"] });
      if (!granted) { toast("未授權 hackmd.io，無法匯入"); return; }
    }
    state.hackmdUrl = $("hackmdUrl").value.trim() || DEFAULT_HACKMD_URL;
    await storageSet({ hackmdUrl: state.hackmdUrl });
    if (globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage) {
      const result = await chrome.runtime.sendMessage({ type: "refresh-usage", force: true, mode: "hackmd" });
      toast(result && result.ok ? "已從 HackMD 匯入用量" : "匯入失敗：" + (result && result.error || "未知錯誤"));
    } else {
      toast("預覽模式無法匯入，請在 Chrome 裡使用");
    }
  } finally {
    btn.disabled = false;
    btn.textContent = "立即從 HackMD 匯入";
    await load();
  }
});

$("cloudSyncAll").addEventListener("click", async (e) => {
  if (!state.cloud) return;
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = "同步中…";
  try {
    const result = await syncAllNow();
    toast(syncSummary("同步完成", result));
  } catch (err) {
    toast("同步失敗：" + err.message + "。本機資料沒有被改動，可再按一次重試。");
  } finally {
    btn.textContent = "立即同步（用量＋小本本）";
    render();
  }
});

$("cloudExport").addEventListener("click", () => {
  try {
    const backup = AIPM_CLOUD.makeBackup(state.cloud);
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "aipm-cloud-backup-" + new Date().toISOString().slice(0, 10) + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("備份已匯出，請妥善保管，勿分享");
  } catch (e) {
    toast("匯出失敗：" + e.message);
  }
});
$("cloudImport").addEventListener("click", () => $("cloudImportFile").click());
$("cloudImportFile").addEventListener("change", async (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    const imported = AIPM_CLOUD.parseBackup(await file.text());
    if (state.cloud && !confirm("目前已連接 aipm_id：" + state.cloud.aipm_id + "\n匯入將覆蓋為：" + imported.aipm_id + "\n確定覆蓋嗎？")) {
      toast("已取消匯入");
      return;
    }
    state.cloud = imported;
    await storageSet({ cloud: state.cloud });
    render();
    try {
      const result = await syncAllNow();
      toast(syncSummary("備份匯入並同步完成", result));
    } catch (syncErr) {
      toast("備份匯入完成，但同步失敗：" + syncErr.message + "。可按「立即同步」重試。");
    }
    refreshPublicUsername();
  } catch (err) {
    toast("匯入失敗：" + err.message);
  }
});

$("publicUsernameSave").addEventListener("click", async () => {
  if (!state.cloud) { $("publicPageResult").textContent = "請先連接雲端再設定 username。"; return; }
  const username = $("publicUsernameInput").value.trim();
  $("publicUsernameSave").disabled = true;
  $("publicPageResult").textContent = "";
  try {
    const res = await AIPM_CLOUD.setUsername(fetch, state.cloud, username);
    publicProfile = { username: res.username, url: res.url };
    state.publicUsername = res.username || null;
    state.publicUrl = res.url || null;
    await storageSet({ publicUsername: state.publicUsername, publicUrl: state.publicUrl });
    $("publicPageResult").textContent = "username 已設定：" + res.url;
    toast("username 設定完成");
  } catch (e) {
    $("publicPageResult").textContent = "設定失敗：" + e.message;
    toast("設定 username 失敗");
  } finally {
    render();
  }
});
$("publicUsernameCopy").addEventListener("click", () => {
  if ($("publicUsernameLink").value) copyText($("publicUsernameLink").value, "公開頁連結已複製");
});
$("publicPagePublish").addEventListener("click", async () => {
  const resultEl = $("publicPageResult");
  if (!state.cloud) { resultEl.textContent = "請先連接雲端再發布公開頁。"; return; }
  const html = $("publicPageHtml").value;
  if (!html.trim()) { resultEl.textContent = "請先貼上 HTML 內容再發布。"; return; }
  $("publicPagePublish").disabled = true;
  $("publicPagePublish").textContent = "發布中…";
  resultEl.textContent = "";
  try {
    const res = await AIPM_CLOUD.publishPage(fetch, state.cloud, {
      title: $("publicPageTitle").value.trim(),
      html,
      ttl_days: 7
    });
    resultEl.textContent = "發布成功（7 天後到期）：" + res.url;
    try { await copyText(res.url, "發布成功，公開連結已複製"); } catch (err) { toast("發布成功！"); }
  } catch (e) {
    resultEl.textContent = "發布失敗：" + e.message;
    toast("發布失敗，詳見上方訊息");
  } finally {
    $("publicPagePublish").disabled = false;
    $("publicPagePublish").textContent = "發布到公開頁";
  }
});

$("publicUsagePublish").addEventListener("click", async () => {
  const resultEl = $("publicUsageResult");
  if (!state.cloud) { resultEl.textContent = "請先連接雲端再發布用量頁。"; return; }
  if (!AIPM_USAGE_PAGE.hasUsageData(state.usage)) {
    resultEl.textContent = "目前沒有用量資料，沒有發布。請先按上方「立即更新」取得用量後再按一次。";
    toast("沒有用量資料，請先更新再發布");
    return;
  }
  const username = publicProfile.username || state.publicUsername || null;
  if (!username) {
    resultEl.textContent = "尚未設定 username，請先在上方設定 username（後端需要 username 才能產生公開連結）。";
    toast("請先設定 username");
    return;
  }
  const title = AIPM_USAGE_PAGE.buildUsageTitle(username, $("publicPageTitle").value);
  const html = AIPM_USAGE_PAGE.buildUsageHtml(state.usage, {
    username,
    title,
    customHtml: $("publicPageHtml").value
  });
  if (!html) {
    resultEl.textContent = "目前沒有用量資料，沒有發布。請先更新用量。";
    return;
  }
  $("publicUsagePublish").disabled = true;
  $("publicUsagePublish").textContent = "發布中…";
  resultEl.textContent = "";
  try {
    let usageUploaded = false;
    let usageUploadError = "";
    try {
      await AIPM_CLOUD.pushUsage(fetch, state.cloud, state.usage);
      usageUploaded = true;
    } catch (uploadErr) {
      usageUploadError = uploadErr && uploadErr.message ? uploadErr.message : String(uploadErr);
    }
    let res;
    try {
      res = await AIPM_CLOUD.publishPage(fetch, state.cloud, {
        title,
        html,
        ttl_days: 7
      });
    } catch (publishErr) {
      resultEl.textContent = "發布失敗：" + publishErr.message + (usageUploaded ? "（用量已寫入資料庫）" : "（用量寫入資料庫也失敗：" + usageUploadError + "）");
      toast("發布失敗，詳見上方訊息");
      return;
    }
    const usageStatus = usageUploaded ? "｜用量已寫入資料庫 ✓" : ("｜但用量寫入資料庫失敗：" + usageUploadError);
    resultEl.textContent = "用量頁發布成功（7 天後到期）：" + (res.url || publicProfile.url || "") + usageStatus;
    if (res.url) {
      publicProfile.url = res.url;
      state.publicUrl = res.url;
      $("publicUsernameLink").value = res.url;
      try { await copyText(res.url, "發布成功，公開連結已複製"); } catch (err) { toast("用量頁發布成功！"); }
    } else {
      toast("用量頁發布成功！");
    }
  } catch (e) {
    resultEl.textContent = "發布失敗：" + e.message;
    toast("發布失敗，詳見上方訊息");
  } finally {
    $("publicUsagePublish").disabled = false;
    $("publicUsagePublish").textContent = "發布用量頁";
  }
});

$("autoPublishUsage").addEventListener("change", async (e) => {
  state.autoPublishUsage = !!e.target.checked;
  await storageSet({ autoPublishUsage: state.autoPublishUsage });
  toast(state.autoPublishUsage ? "已開啟自動發布（每小時最多一次）" : "已關閉自動發布用量頁");
});
