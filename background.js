// AI Usage background service worker
// Cloudflare-first: once connected, each scheduled/manual refresh reads the
// latest usage from api.aipm.tw (Worker + D1) via GET /v1/usage/latest.
// HackMD quota-page fetching remains only as an opt-in import (advanced).
// Schedule: every 15 min / 1h / 2h / 6h / 8h, or daily at a fixed time.
if (typeof importScripts === "function") {
  importScripts("cloud.js", "usage-page.js");
}
const DEFAULT_HACKMD_URL = "https://hackmd.io/@your-account/your-quota-note";
const ALARM_NAME = "aipm-usage-fetch";
const ALLOWED_INTERVALS = [15, 60, 120, 360, 480];
const DEFAULT_SCHEDULE = { mode: "interval", intervalMinutes: 15, dailyTime: "08:00" };
const AUTO_REFRESH_THROTTLE_MS = 60 * 1000;
let lastSuccessFetchMs = 0;
let inFlightAutoRefresh = null;

// Skip non-forced refresh triggers when the last successful fetch was < minGapMs ago.
function shouldThrottleRefresh(lastSuccessMs, nowMs, minGapMs, force) {
  if (force) return false;
  if (!Number.isFinite(lastSuccessMs) || lastSuccessMs <= 0) return false;
  return (nowMs - lastSuccessMs) >= 0 && (nowMs - lastSuccessMs) < minGapMs;
}

function normalizeSchedule(schedule) {
  const s = { ...DEFAULT_SCHEDULE, ...(schedule || {}) };
  if (!ALLOWED_INTERVALS.includes(s.intervalMinutes)) s.intervalMinutes = 15;
  if (!/^\d{2}:\d{2}$/.test(s.dailyTime || "")) s.dailyTime = "08:00";
  if (s.mode !== "daily") s.mode = "interval";
  return s;
}

// Minutes from `now` until the next local HH:MM (today if still ahead, else tomorrow).
function minutesUntilDaily(dailyTime, now = new Date()) {
  const [hh, mm] = dailyTime.split(":").map((n) => parseInt(n, 10));
  const next = new Date(now);
  next.setHours(hh, mm, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return Math.max(1, Math.round((next.getTime() - now.getTime()) / 60000));
}

function scheduleLabel(schedule) {
  const s = normalizeSchedule(schedule);
  if (s.mode === "daily") return "每天 " + s.dailyTime;
  if (s.intervalMinutes < 60) return "每 " + s.intervalMinutes + " 分鐘";
  return "每 " + (s.intervalMinutes / 60) + " 小時";
}

function decodeEntities(text) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'");
}

function stripTags(text) {
  return text.replace(/<[^>]*>/g, "");
}

// Parse quota-json out of HackMD markdown or rendered HTML.
function parseQuota(text) {
  if (!text) return null;
  let body = decodeEntities(text);
  const start = body.indexOf("quota-json:start");
  const end = body.indexOf("quota-json:end");
  if (start !== -1 && end !== -1 && end > start) {
    body = body.slice(start, end);
  }
  body = stripTags(body);
  const firstBrace = body.indexOf("{");
  const lastBrace = body.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace <= firstBrace) return null;
  try {
    const data = JSON.parse(body.slice(firstBrace, lastBrace + 1));
    if (data && data.weekly && typeof data.weekly.used_percent === "number") return data;
    return null;
  } catch (e) {
    return null;
  }
}

async function fetchQuota(url) {
  const candidates = [url.replace(/\/$/, "") + "/download", url];
  let lastError = null;
  for (const candidate of candidates) {
    try {
      const res = await fetch(candidate, { credentials: "omit", cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const text = await res.text();
      const quota = parseQuota(text);
      if (quota) return quota;
      lastError = new Error("quota-json not found");
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError || new Error("fetch failed");
}

async function storeUsageRecord(record, history, reason) {
  const list = Array.isArray(history) ? history.slice() : [];
  const last = list[list.length - 1];
  if (!last || last.source_updated_at !== record.source_updated_at || last.used_percent !== record.used_percent) {
    list.push(record);
  }
  lastSuccessFetchMs = Date.now();
  await chrome.storage.local.set({
    usage: record,
    history: list.slice(-200),
    lastFetchAt: record.fetched_at,
    lastSuccessFetchAt: record.fetched_at,
    lastFetchError: null
  });
  await chrome.action.setBadgeText({ text: String(record.used_percent) + "%" });
  await chrome.action.setTitle({ title: "AI Usage｜已用 " + record.used_percent + "%・剩 " + record.remaining_percent + "%" });
  const color = record.remaining_percent > 50 ? "#1a9e6b" : record.remaining_percent >= 20 ? "#d99a16" : "#d64545";
  await chrome.action.setBadgeBackgroundColor({ color });
  await maybeAutoPublishUsage(record);
  return { ok: true, record };
}

// --- Auto-adopt usage detected on muse.ai ---
// The content script scans the page for an explicit "已使用 X%" and stores
// detectedUsage. Adopting it here keeps the badge (icon number) current
// between the agent's daily cloud writes, instead of waiting for a manual
// record. Guard rails: muse.ai only, and within one reset window usage
// only grows, so a smaller detected value is treated as a mis-scan.
function shouldAdoptDetected(detected, currentUsage, nowMs) {
  if (!detected || detected.provider !== "muse.ai") return false;
  const used = Number(detected.used_percent);
  if (!Number.isFinite(used) || used < 0 || used > 100) return false;
  if (!currentUsage || currentUsage.used_percent == null) return true;
  const current = Number(currentUsage.used_percent);
  if (!Number.isFinite(current)) return true;
  if (Math.round(used) === Math.round(current)) return false;
  if (used < current) {
    const resetMs = currentUsage.reset_at ? Date.parse(currentUsage.reset_at) : NaN;
    if (Number.isFinite(resetMs) && resetMs > (nowMs || Date.now())) return false;
  }
  return true;
}
if (typeof globalThis !== "undefined") globalThis.AIPM_BG_UTILS = { shouldAdoptDetected };

let lastAdoptedDetectedAt = null;
async function adoptDetectedUsage(detected) {
  try {
    if (!detected || (detected.detected_at && detected.detected_at === lastAdoptedDetectedAt)) {
      return { ok: false, skipped: true };
    }
    const stored = await chrome.storage.local.get(["usage", "history", "cloud"]);
    if (!shouldAdoptDetected(detected, stored.usage, Date.now())) return { ok: false, skipped: true };
    lastAdoptedDetectedAt = detected.detected_at || null;
    const prev = stored.usage || {};
    const used = Math.round(Number(detected.used_percent));
    const resetMs = prev.reset_at ? Date.parse(prev.reset_at) : NaN;
    const record = {
      provider: "Muse",
      plan: prev.plan || "free",
      used_percent: used,
      remaining_percent: 100 - used,
      reset_at: Number.isFinite(resetMs) && resetMs > Date.now() ? prev.reset_at : null,
      extra_tokens_remaining: prev.extra_tokens_remaining != null ? prev.extra_tokens_remaining : null,
      status: prev.status || null,
      suggestions: prev.suggestions || [],
      source_updated_at: detected.detected_at || new Date().toISOString(),
      fetched_at: new Date().toISOString(),
      source: "https://muse.ai",
      source_type: "detected",
      reason: "detected"
    };
    const result = await storeUsageRecord(record, stored.history, "detected");
    // Write back to cloud so the next scheduled sync does not revert the
    // badge to the agent's older record. Failure never reverts the badge.
    const cloud = (typeof AIPM_CLOUD !== "undefined" && AIPM_CLOUD)
      ? (AIPM_CLOUD.normalizeCloud(stored.cloud) || stored.cloud)
      : stored.cloud;
    if (cloud && cloud.write_token && typeof AIPM_CLOUD !== "undefined" && AIPM_CLOUD) {
      try {
        await AIPM_CLOUD.pushUsage(fetch, cloud, record);
        result.pushedToCloud = true;
      } catch (e) {
        console.warn("[AI Usage] 偵測用量寫回雲端失敗（icon 已更新）：", e && e.message ? e.message : e);
        result.pushedToCloud = false;
      }
    }
    return result;
  } catch (e) {
    console.warn("[AI Usage] 自動採用偵測用量失敗：", e && e.message ? e.message : e);
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes.detectedUsage) return;
    const detected = changes.detectedUsage.newValue;
    if (detected) adoptDetectedUsage(detected);
  });
}

async function fetchHackmdRecord(url, reason) {
  const quota = await fetchQuota(url);
  return {
    provider: "Muse",
    plan: quota.plan || "free",
    used_percent: quota.weekly.used_percent,
    remaining_percent: quota.weekly.remaining_percent,
    reset_at: quota.weekly.reset_at,
    extra_tokens_remaining: quota.extra_tokens ? quota.extra_tokens.remaining : null,
    status: quota.status || null,
    suggestions: quota.suggestions || [],
    source_updated_at: quota.updated_at || null,
    fetched_at: new Date().toISOString(),
    source: url,
    source_type: "hackmd",
    reason: reason || "alarm"
  };
}

// Notebook strings ride along with every cloud usage refresh:
// pull + merge (newer wins) + push. Never throws: a strings failure must
// not block the usage update.
async function syncStringsQuietly(cloud) {
  try {
    if (!cloud || !cloud.read_token || !AIPM_CLOUD) return { ok: false, skipped: true };
    const stored = await chrome.storage.local.get(["strings"]);
    const cloudStrings = await AIPM_CLOUD.pullStrings(fetch, cloud);
    const merged = AIPM_CLOUD.mergeStrings(stored.strings || [], cloudStrings);
    const pushed = await AIPM_CLOUD.pushStrings(fetch, cloud, merged);
    await chrome.storage.local.set({
      strings: merged,
      cloud: { ...cloud, last_sync_at: new Date().toISOString() }
    });
    return { ok: true, count: merged.length, pushed };
  } catch (e) {
    console.warn("[AI Usage] 小本本同步失敗（不影響用量更新）：", e && e.message ? e.message : e);
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

// mode: undefined/"auto" = cloud when connected, else HackMD only if the
// user enabled the import; "hackmd" = explicit import from advanced settings.
async function refreshUsage(reason, mode) {
  const stored = await chrome.storage.local.get(["hackmdUrl", "hackmdImportEnabled", "history", "cloud", "usage"]);
  const now = new Date().toISOString();
  const cloud = (typeof AIPM_CLOUD !== "undefined" && AIPM_CLOUD)
    ? (AIPM_CLOUD.normalizeCloud(stored.cloud) || stored.cloud)
    : stored.cloud;
  const wantHackmd = mode === "hackmd" || (!cloud || !cloud.read_token) && stored.hackmdImportEnabled === true;
  try {
    if (!wantHackmd) {
      if (!cloud || !cloud.read_token) {
        // Not an error state: popup guides Google login; manual record and
        // the notebook keep working offline.
        return { ok: false, skipped: true, error: "尚未連接雲端，請先在彈窗用 Google 登入連接 api.aipm.tw" };
      }
      const record = await AIPM_CLOUD.pullLatestUsage(fetch, cloud);
      if (!record) {
        const message = "雲端尚無用量紀錄：請讓你的 agent 用 write token 寫入 POST /v1/usage，或先用手動紀錄存一筆";
        await chrome.storage.local.set({ lastFetchAt: now, lastFetchError: message });
        const stringsSync = await syncStringsQuietly(cloud);
        return { ok: false, error: message, stringsSync };
      }
      record.reason = reason || "alarm";
      // Do not let an older cloud record revert a newer detected value
      // (e.g. detected write-back to cloud failed or has not landed yet).
      const local = stored.usage;
      if (local && local.source_type === "detected"
          && Number(local.used_percent) > Number(record.used_percent)
          && Date.parse(local.source_updated_at || 0) > Date.parse(record.source_updated_at || 0)) {
        const kept = { ok: true, record: local, keptDetected: true };
        kept.stringsSync = await syncStringsQuietly(cloud);
        return kept;
      }
      const result = await storeUsageRecord(record, stored.history, reason);
      result.stringsSync = await syncStringsQuietly(cloud);
      return result;
    }
    const url = stored.hackmdUrl || DEFAULT_HACKMD_URL;
    if (!url || url.includes("your-account") || url.includes("your-quota-note")) {
      const message = "HackMD 匯入尚未設定額度頁網址";
      await chrome.storage.local.set({ lastFetchAt: now, lastFetchError: message });
      return { ok: false, error: message };
    }
    const record = await fetchHackmdRecord(url, reason);
    return await storeUsageRecord(record, stored.history, reason);
  } catch (e) {
    const message = String(e && e.message ? e.message : e);
    await chrome.storage.local.set({ lastFetchAt: now, lastFetchError: message });
    return { ok: false, error: message };
  }
}

// Auto-publish the usage-only page after a successful fetch. Never throws, never
// blocks manual publishing, and throttles to at most once per hour.
async function maybeAutoPublishUsage(record) {
  try {
    if (!AIPM_USAGE_PAGE || !AIPM_CLOUD) return;
    const stored = await chrome.storage.local.get(["autoPublishUsage", "lastAutoPublishAt", "cloud", "publicUsername"]);
    if (!stored.autoPublishUsage) return;
    const cloud = AIPM_CLOUD.normalizeCloud(stored.cloud) || stored.cloud;
    if (!cloud || !cloud.write_token) return;
    const now = Date.now();
    const interval = AIPM_USAGE_PAGE.AUTO_PUBLISH_INTERVAL_MS;
    if (stored.lastAutoPublishAt) {
      const lastMs = new Date(stored.lastAutoPublishAt).getTime();
      if (Number.isFinite(lastMs) && now - lastMs < interval) return;
    }
    let username = stored.publicUsername ? String(stored.publicUsername).trim() : "";
    if (!username && typeof AIPM_CLOUD.getUsername === "function") {
      const info = await AIPM_CLOUD.getUsername(fetch, cloud);
      username = info && info.username ? String(info.username).trim() : "";
      if (username) await chrome.storage.local.set({ publicUsername: username, publicUrl: info.url || null });
    }
    if (!AIPM_USAGE_PAGE.canAutoPublish({ enabled: stored.autoPublishUsage, cloud, username, lastAutoPublishAt: stored.lastAutoPublishAt, now })) return;
    const html = AIPM_USAGE_PAGE.buildUsageHtml(record, { username, customHtml: "", includeCustom: false });
    if (!html) return;
    if (record.source_type !== "cloud") {
      try {
        await AIPM_CLOUD.pushUsage(fetch, cloud, record);
      } catch (e) {
        console.warn("[AI Usage] 自動發布前上傳用量到資料庫失敗（不影響公開頁發布與節流）：", e && e.message ? e.message : e);
      }
    }
    await AIPM_CLOUD.publishPage(fetch, cloud, {
      title: AIPM_USAGE_PAGE.buildUsageTitle(username),
      html,
      ttl_days: 7
    });
    await chrome.storage.local.set({ lastAutoPublishAt: new Date(now).toISOString() });
  } catch (e) {
    console.warn("[AI Usage] 自動發布用量頁失敗（不影響本機用量更新）：", e && e.message ? e.message : e);
  }
}

async function applySchedule(schedule) {
  const s = normalizeSchedule(schedule);
  await chrome.storage.local.set({ schedule: s });
  await chrome.alarms.clear(ALARM_NAME);
  if (s.mode === "daily") {
    await chrome.alarms.create(ALARM_NAME, {
      delayInMinutes: minutesUntilDaily(s.dailyTime),
      periodInMinutes: 1440
    });
  } else {
    await chrome.alarms.create(ALARM_NAME, {
      delayInMinutes: s.intervalMinutes,
      periodInMinutes: s.intervalMinutes
    });
  }
  const alarm = await chrome.alarms.get(ALARM_NAME);
  return { ok: true, schedule: s, label: scheduleLabel(s), nextFetchAt: alarm ? new Date(alarm.scheduledTime).toISOString() : null };
}

async function ensureAlarm() {
  const stored = await chrome.storage.local.get(["schedule"]);
  const existing = await chrome.alarms.get(ALARM_NAME);
  if (!existing) await applySchedule(stored.schedule);
}

chrome.runtime.onInstalled.addListener(async () => {
  await ensureAlarm();
  await refreshUsage("installed");
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureAlarm();
  await refreshUsage("startup");
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_NAME) await refreshUsage("scheduled");
});

// Web pages on muse.ai / claude.ai may fetch usage + prompt with the read token:
// chrome.runtime.sendMessage(extensionId, { type: "get-usage", token: readToken })
chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== "get-usage") return false;
  chrome.storage.local.get(["usage", "strings", "tokens", "promptTemplate", "hackmdUrl"]).then((data) => {
    if (!data.tokens || message.token !== data.tokens.read) {
      sendResponse({ ok: false, error: "invalid read token" });
      return;
    }
    sendResponse({
      ok: true,
      schema: "aipm.usage-panel.v1",
      usage: data.usage || null,
      strings: data.strings || [],
      promptTemplate: data.promptTemplate || null,
      hackmdUrl: data.hackmdUrl || DEFAULT_HACKMD_URL
    });
  });
  return true;
});

async function handleRefreshMessage(message) {
  const force = message.force === true;
  const reason = force ? "manual" : (message.source || "content-auto");
  if (force) return refreshUsage(reason, message.mode);

  if (inFlightAutoRefresh) return inFlightAutoRefresh;
  inFlightAutoRefresh = (async () => {
    try {
      const stored = await chrome.storage.local.get(["usage", "lastSuccessFetchAt"]);
      const storedSuccessMs = stored.lastSuccessFetchAt ? Date.parse(stored.lastSuccessFetchAt) : 0;
      const usageFetchMs = stored.usage && stored.usage.fetched_at ? Date.parse(stored.usage.fetched_at) : 0;
      const lastMs = Math.max(lastSuccessFetchMs, storedSuccessMs || 0, usageFetchMs || 0);
      if (shouldThrottleRefresh(lastMs, Date.now(), AUTO_REFRESH_THROTTLE_MS, false)) {
        return { ok: true, throttled: true, record: stored.usage || null, usage: stored.usage || null };
      }
      return await refreshUsage(reason, message.mode);
    } finally {
      inFlightAutoRefresh = null;
    }
  })();
  return inFlightAutoRefresh;
}

// Manual publish from the muse.ai panel. Bypasses the hourly auto-publish throttle,
// but rejects concurrent requests while a publish is already in flight.
let publishingUsagePage = false;
async function handlePublishUsagePageMessage() {
  if (publishingUsagePage) return { ok: false, message: "發布中，請稍候" };
  if (!AIPM_CLOUD || !AIPM_USAGE_PAGE) {
    return { ok: false, message: "雲端發布元件尚未載入，請重新載入擴充功能後再試。" };
  }
  publishingUsagePage = true;
  try {
    const stored = await chrome.storage.local.get(["usage", "cloud", "publicUsername", "publicUrl"]);
    const cloud = AIPM_CLOUD.normalizeCloud(stored.cloud) || stored.cloud;
    if (!cloud || !cloud.write_token) {
      return { ok: false, message: "尚未連接雲端，請先開啟擴充功能彈窗按「連接雲端」，再更新公開頁。" };
    }
    if (!AIPM_USAGE_PAGE.hasUsageData(stored.usage)) {
      return { ok: false, message: "目前沒有用量資料，請先按「立即更新」取得用量後再更新公開頁。" };
    }
    let username = stored.publicUsername ? String(stored.publicUsername).trim() : "";
    if (!username && typeof AIPM_CLOUD.getUsername === "function") {
      try {
        const info = await AIPM_CLOUD.getUsername(fetch, cloud);
        username = info && info.username ? String(info.username).trim() : "";
        if (username) await chrome.storage.local.set({ publicUsername: username, publicUrl: info.url || null });
      } catch (e) { /* handled by the username check below */ }
    }
    if (!username) {
      return { ok: false, message: "尚未設定 username，請先在擴充功能彈窗設定公開頁 username（後端需要 username 才能產生公開連結）。" };
    }
    const title = AIPM_USAGE_PAGE.buildUsageTitle(username);
    const html = AIPM_USAGE_PAGE.buildUsageHtml(stored.usage, {
      username,
      title,
      customHtml: "",
      includeCustom: false
    });
    if (!html) return { ok: false, message: "目前沒有用量資料，無法產生用量頁。" };
    let usageUploaded = false;
    let usageUploadError = "";
    try {
      await AIPM_CLOUD.pushUsage(fetch, cloud, stored.usage);
      usageUploaded = true;
    } catch (e) {
      usageUploadError = String(e && e.message ? e.message : e);
    }
    let res;
    try {
      res = await AIPM_CLOUD.publishPage(fetch, cloud, { title, html, ttl_days: 7 });
    } catch (e) {
      return { ok: false, usage_uploaded: usageUploaded, message: String(e && e.message ? e.message : e) };
    }
    const url = (res && res.url) || stored.publicUrl || null;
    if (usageUploaded) return { ok: true, url, usage_uploaded: true };
    return { ok: true, url, usage_uploaded: false, message: "公開頁已更新，但用量寫入資料庫失敗：" + usageUploadError };
  } catch (e) {
    return { ok: false, message: String(e && e.message ? e.message : e) };
  } finally {
    publishingUsagePage = false;
  }
}

// Manual upload of usage records to cloud DB only (POST /v1/usage, no page publish).
let uploadingUsageDb = false;
async function handleUploadUsageDbMessage() {
  if (uploadingUsageDb) return { ok: false, message: "上傳中，請稍候" };
  if (!AIPM_CLOUD || typeof AIPM_CLOUD.pushUsage !== "function") {
    return { ok: false, message: "雲端元件尚未載入，請重新載入擴充功能後再試。" };
  }
  uploadingUsageDb = true;
  try {
    const stored = await chrome.storage.local.get(["usage", "cloud"]);
    const cloud = AIPM_CLOUD.normalizeCloud(stored.cloud) || stored.cloud;
    if (!cloud || !cloud.write_token) {
      return { ok: false, message: "尚未連接雲端，請先開啟擴充功能彈窗按「連接雲端」，再上傳用量到資料庫。" };
    }
    if (!stored.usage || stored.usage.used_percent == null) {
      return { ok: false, message: "目前沒有用量資料，請先按「立即更新」取得用量後再上傳。" };
    }
    await AIPM_CLOUD.pushUsage(fetch, cloud, stored.usage);
    return { ok: true };
  } catch (e) {
    const detail = String(e && e.message ? e.message : e);
    return { ok: false, message: "上傳資料庫失敗：" + detail };
  } finally {
    uploadingUsageDb = false;
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === "refresh-usage") {
    handleRefreshMessage(message).then(sendResponse);
    return true;
  }
  if (message && message.type === "update-schedule") {
    applySchedule(message.schedule).then(sendResponse);
    return true;
  }
  if (message && message.type === "publish-usage-page") {
    handlePublishUsagePageMessage().then(sendResponse);
    return true;
  }
  if (message && message.type === "upload-usage-db") {
    handleUploadUsageDbMessage().then(sendResponse);
    return true;
  }
  return false;
});
