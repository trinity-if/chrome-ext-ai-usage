// AI Usage cloud sync (api.aipm.tw, Cloudflare Worker + D1).
// Usage refresh reads /v1/usage/latest on schedule once connected; other
// cloud actions run when the user clicks a cloud button.
(function (global) {
  const API_BASE = "https://api.aipm.tw";

  async function request(fetchFn, path, options) {
    const res = await fetchFn(API_BASE + path, options || {});
    let data = null;
    try { data = await res.json(); } catch (e) { /* non-JSON error body */ }
    if (!res.ok) {
      const detail = (data && (data.message || data.error)) || ("HTTP " + res.status);
      throw new Error(detail);
    }
    return data;
  }

  function authHeaders(token, extra) {
    return Object.assign({ "authorization": "Bearer " + token }, extra || {});
  }

  // Older builds stored the id as muse_id; migrate to aipm_id on read.
  function normalizeCloud(cloud) {
    if (!cloud || typeof cloud !== "object") return null;
    const aipmId = cloud.aipm_id || cloud.muse_id;
    if (!aipmId || !cloud.read_token || !cloud.write_token) return cloud;
    const { muse_id, ...rest } = cloud;
    return { ...rest, aipm_id: aipmId, api_base: cloud.api_base || API_BASE };
  }

  function makeBackup(cloud, now) {
    const normalized = normalizeCloud(cloud);
    if (!normalized || !normalized.aipm_id) throw new Error("尚未連接雲端，沒有可匯出的備份");
    return {
      schema: "aipm.cloud-backup.v1",
      warning: "敏感備份：內含雲端 read/write token，請勿分享給任何人。",
      exported_at: (now || new Date()).toISOString(),
      aipm_id: normalized.aipm_id,
      read_token: normalized.read_token,
      write_token: normalized.write_token,
      api_base: normalized.api_base || API_BASE
    };
  }

  function parseBackup(text) {
    let data;
    try { data = JSON.parse(text); }
    catch (e) { throw new Error("備份檔不是有效的 JSON，請確認選到正確的檔案"); }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("備份格式錯誤：內容必須是 JSON 物件");
    }
    if (data.schema !== "aipm.cloud-backup.v1") {
      throw new Error("備份格式錯誤：不是 AI Usage 雲端備份（schema 不符）");
    }
    const aipmId = data.aipm_id || data.muse_id;
    const missing = [];
    if (!aipmId || typeof aipmId !== "string") missing.push("aipm_id");
    if (!data.read_token || typeof data.read_token !== "string") missing.push("read_token");
    if (!data.write_token || typeof data.write_token !== "string") missing.push("write_token");
    if (missing.length) throw new Error("備份格式錯誤：缺少 " + missing.join("、"));
    if (data.api_base != null && typeof data.api_base !== "string") {
      throw new Error("備份格式錯誤：api_base 必須是文字");
    }
    return {
      aipm_id: aipmId,
      read_token: data.read_token,
      write_token: data.write_token,
      api_base: data.api_base || API_BASE,
      connected_at: new Date().toISOString(),
      last_sync_at: null
    };
  }

  async function register(fetchFn) {
    const data = await request(fetchFn || fetch, "/v1/register", { method: "POST" });
    const aipmId = data && (data.aipm_id || data.muse_id);
    if (!aipmId || !data.read_token || !data.write_token) {
      throw new Error("註冊回應不完整");
    }
    return {
      aipm_id: aipmId,
      read_token: data.read_token,
      write_token: data.write_token,
      api_base: API_BASE,
      connected_at: new Date().toISOString(),
      last_sync_at: null
    };
  }

  // Exchange the one-time code from the Google login page (api.aipm.tw/auth)
  // for this device's read/write tokens.
  async function exchangeCode(fetchFn, code) {
    const trimmed = String(code || "").trim();
    if (!trimmed) throw new Error("請先輸入登入頁給的一次性 code");
    const data = await request(fetchFn || fetch, "/v1/auth/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: trimmed, device_name: "AI Usage Extension" })
    });
    const aipmId = data && (data.aipm_id || data.muse_id);
    if (!aipmId || !data.read_token || !data.write_token) {
      throw new Error("兌換回應不完整");
    }
    return {
      aipm_id: aipmId,
      read_token: data.read_token,
      write_token: data.write_token,
      email: data.email || null,
      api_base: API_BASE,
      connected_at: new Date().toISOString(),
      last_sync_at: null
    };
  }

  async function pushStrings(fetchFn, cloud, strings) {
    let pushed = 0;
    for (const item of strings || []) {
      if (!item || !item.key) continue;
      await request(fetchFn || fetch, "/v1/strings/" + encodeURIComponent(item.key), {
        method: "PUT",
        headers: authHeaders(cloud.write_token, { "content-type": "application/json" }),
        body: JSON.stringify({ value: String(item.value == null ? "" : item.value) })
      });
      pushed += 1;
    }
    return pushed;
  }

  async function pullStrings(fetchFn, cloud) {
    const data = await request(fetchFn || fetch, "/v1/strings", {
      headers: authHeaders(cloud.read_token)
    });
    return (data && data.strings) || [];
  }

  function timeOf(item) {
    const raw = item && item.updated_at;
    if (!raw) return 0;
    // D1 datetime('now') is UTC without a zone marker: "2026-12-23 04:00:00".
    const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)
      ? raw.replace(" ", "T") + "Z"
      : raw;
    const t = new Date(normalized).getTime();
    return Number.isNaN(t) ? 0 : t;
  }

  // Newer updated_at wins per key. Deletions are not synced (API has no delete yet).
  function mergeStrings(localStrings, cloudStrings) {
    const byKey = new Map();
    for (const item of localStrings || []) {
      if (item && item.key) byKey.set(item.key, item);
    }
    for (const row of cloudStrings || []) {
      if (!row || !row.key) continue;
      const incoming = {
        schema: "aipm.string.v1",
        key: row.key,
        value: row.value,
        tags: [],
        updated_at: row.updated_at,
        written_by: "cloud"
      };
      const existing = byKey.get(row.key);
      if (!existing || timeOf(incoming) >= timeOf(existing)) byKey.set(row.key, incoming);
    }
    return [...byKey.values()].sort((a, b) => timeOf(a) - timeOf(b));
  }

  async function pushUsage(fetchFn, cloud, usage) {
    if (!usage || usage.used_percent == null) throw new Error("目前沒有用量可上傳，先抓取一次");
    await request(fetchFn || fetch, "/v1/usage", {
      method: "POST",
      headers: authHeaders(cloud.write_token, { "content-type": "application/json" }),
      body: JSON.stringify({
        provider: usage.provider || "Muse",
        used_percent: usage.used_percent,
        remaining_percent: usage.remaining_percent,
        reset_at: usage.reset_at || null
      })
    });
    return true;
  }

  // D1 timestamps may be "2026-12-30 08:00:00" (UTC, no zone marker).
  function normalizeTimestamp(raw) {
    if (!raw) return null;
    const text = String(raw);
    const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)
      ? text.replace(" ", "T") + "Z"
      : text;
    const t = new Date(normalized).getTime();
    return Number.isNaN(t) ? text : new Date(t).toISOString();
  }

  function normalizeLatestUsage(row, now) {
    if (!row || typeof row !== "object" || row.used_percent == null) return null;
    const used = Number(row.used_percent);
    if (!Number.isFinite(used)) return null;
    const remaining = row.remaining_percent != null && Number.isFinite(Number(row.remaining_percent))
      ? Number(row.remaining_percent)
      : Math.max(0, Math.min(100, 100 - used));
    const recordedAt = normalizeTimestamp(row.recorded_at || row.created_at || row.updated_at);
    return {
      provider: row.provider || "Muse",
      plan: row.plan || "",
      used_percent: used,
      remaining_percent: remaining,
      reset_at: normalizeTimestamp(row.reset_at),
      extra_tokens_remaining: row.extra_tokens_remaining != null ? Number(row.extra_tokens_remaining) : null,
      status: row.status || null,
      suggestions: Array.isArray(row.suggestions) ? row.suggestions : [],
      source_updated_at: recordedAt,
      fetched_at: (now || new Date()).toISOString(),
      source: API_BASE + "/v1/usage/latest",
      source_type: "cloud"
    };
  }

  // Returns a normalized usage record, or null when the account has no
  // usage rows yet (agent has not pushed any).
  async function pullLatestUsage(fetchFn, cloud) {
    if (!cloud || !cloud.read_token) throw new Error("尚未連接雲端");
    const data = await request(fetchFn || fetch, "/v1/usage/latest", {
      headers: authHeaders(cloud.read_token)
    });
    const row = data && (data.usage || data.latest || data.record || null);
    return normalizeLatestUsage(row);
  }

  // One login, everything synced: latest usage + notebook strings
  // (pull, merge newer-wins, push merged back). Usage may be null when the
  // agent has not pushed any record yet; strings still sync.
  async function syncAll(fetchFn, cloud, localStrings) {
    if (!cloud || !cloud.read_token) throw new Error("尚未連接雲端");
    const usage = await pullLatestUsage(fetchFn, cloud);
    const cloudStrings = await pullStrings(fetchFn, cloud);
    const strings = mergeStrings(localStrings || [], cloudStrings);
    const pushed = await pushStrings(fetchFn, cloud, strings);
    return { usage, strings, pushed, cloudCount: cloudStrings.length };
  }

  async function getUsername(fetchFn, cloud) {
    return request(fetchFn || fetch, "/v1/username", {
      headers: authHeaders(cloud.read_token)
    });
  }

  async function setUsername(fetchFn, cloud, username) {
    return request(fetchFn || fetch, "/v1/username", {
      method: "PUT",
      headers: authHeaders(cloud.write_token, { "content-type": "application/json" }),
      body: JSON.stringify({ username: String(username || "").trim() })
    });
  }

  async function publishPage(fetchFn, cloud, { title, html, ttl_days } = {}) {
    const body = { title: String(title || "").trim(), html: String(html || "") };
    if (ttl_days != null) body.ttl_days = ttl_days;
    return request(fetchFn || fetch, "/v1/pages", {
      method: "POST",
      headers: authHeaders(cloud.write_token, { "content-type": "application/json" }),
      body: JSON.stringify(body)
    });
  }

  global.AIPM_CLOUD = { API_BASE, register, exchangeCode, pushStrings, pullStrings, mergeStrings, pushUsage, pullLatestUsage, normalizeLatestUsage, syncAll, normalizeCloud, makeBackup, parseBackup, getUsername, setUsername, publishPage };
})(typeof globalThis !== "undefined" ? globalThis : this);
