// AI Usage background service worker
// Fetch schedule is configurable: every 15 min / 1h / 2h / 6h / 8h, or daily at a fixed time.
// Each run fetches the public HackMD quota page, parses quota-json, and stores usage.
const DEFAULT_HACKMD_URL = "https://hackmd.io/@your-account/your-quota-note";
const ALARM_NAME = "aipm-usage-fetch";
const ALLOWED_INTERVALS = [15, 60, 120, 360, 480];
const DEFAULT_SCHEDULE = { mode: "interval", intervalMinutes: 15, dailyTime: "08:00" };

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

async function refreshUsage(reason) {
  const stored = await chrome.storage.local.get(["hackmdUrl", "history"]);
  const url = stored.hackmdUrl || DEFAULT_HACKMD_URL;
  const now = new Date().toISOString();
  try {
    const quota = await fetchQuota(url);
    const record = {
      provider: "Muse",
      plan: quota.plan || "free",
      used_percent: quota.weekly.used_percent,
      remaining_percent: quota.weekly.remaining_percent,
      reset_at: quota.weekly.reset_at,
      extra_tokens_remaining: quota.extra_tokens ? quota.extra_tokens.remaining : null,
      status: quota.status || null,
      suggestions: quota.suggestions || [],
      source_updated_at: quota.updated_at || null,
      fetched_at: now,
      source: url,
      reason: reason || "alarm"
    };
    const history = Array.isArray(stored.history) ? stored.history : [];
    const last = history[history.length - 1];
    if (!last || last.source_updated_at !== record.source_updated_at || last.used_percent !== record.used_percent) {
      history.push(record);
    }
    await chrome.storage.local.set({
      usage: record,
      history: history.slice(-200),
      lastFetchAt: now,
      lastFetchError: null
    });
    await chrome.action.setBadgeText({ text: String(record.used_percent) + "%" });
    await chrome.action.setTitle({ title: "AI Usage｜已用 " + record.used_percent + "%・剩 " + record.remaining_percent + "%" });
    const color = record.remaining_percent > 50 ? "#1a9e6b" : record.remaining_percent >= 20 ? "#d99a16" : "#d64545";
    await chrome.action.setBadgeBackgroundColor({ color });
    return { ok: true, record };
  } catch (e) {
    await chrome.storage.local.set({ lastFetchAt: now, lastFetchError: String(e && e.message ? e.message : e) });
    return { ok: false, error: String(e && e.message ? e.message : e) };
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

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === "refresh-usage") {
    refreshUsage("manual").then(sendResponse);
    return true;
  }
  if (message && message.type === "update-schedule") {
    applySchedule(message.schedule).then(sendResponse);
    return true;
  }
  return false;
});
