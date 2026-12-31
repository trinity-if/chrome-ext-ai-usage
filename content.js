// AI Usage content script.
// 1) On AI pages, notice explicit usage percentages already visible (never conversation content).
// 2) On muse.ai / claude.ai, inject a readable panel with usage + the user's note/prompt,
//    so the web agent (or the user) can fetch it, copy it, or fill it into the chat input.
//    The panel collapses to a 56px circular progress icon and auto-refreshes usage.

const AIPM_DEFAULT_REFRESH_MINUTES = 15;

function aipmClampPercent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, n));
}

function aipmThresholdColor(remainingPercent) {
  const remaining = aipmClampPercent(remainingPercent);
  if (remaining == null) return { color: "#6965db", level: "unknown" };
  if (remaining > 50) return { color: "#1a9e6b", level: "high" };
  if (remaining >= 20) return { color: "#d99a16", level: "medium" };
  return { color: "#d64545", level: "low" };
}

function aipmRingModel(usage) {
  const u = usage || {};
  const usedRaw = aipmClampPercent(u.used_percent);
  const remainingRaw = u.remaining_percent != null ? aipmClampPercent(u.remaining_percent) : (usedRaw != null ? aipmClampPercent(100 - usedRaw) : null);
  const threshold = aipmThresholdColor(remainingRaw);
  const used = usedRaw != null ? usedRaw : 0;
  const angleDeg = Math.round(used * 3.6 * 100) / 100;
  const trackColor = "rgba(255,255,255,0.14)";
  const color = usedRaw != null ? threshold.color : trackColor;
  return {
    used,
    remaining: remainingRaw,
    label: usedRaw != null ? Math.round(used) + "%" : "--%",
    color: threshold.color,
    angleDeg,
    background: "conic-gradient(" + color + " 0deg " + angleDeg + "deg, " + trackColor + " " + angleDeg + "deg 360deg)"
  };
}

function aipmResolveIntervalMinutes(schedule, fallback) {
  const def = fallback || AIPM_DEFAULT_REFRESH_MINUTES;
  if (schedule && schedule.intervalMinutes != null) {
    const n = Number(schedule.intervalMinutes);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return def;
}

function aipmFormatHHMM(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

globalThis.AIPM_PANEL_UTILS = { aipmRingModel, aipmThresholdColor, aipmResolveIntervalMinutes, aipmFormatHHMM };

(function () {
  const isAgentSite = ["muse.ai", "claude.ai"].includes(location.hostname);

  // --- usage candidate detection ---
  const patterns = [
    /(?:已使用|used)\s*(\d{1,3})\s*%/i,
    /(\d{1,3})\s*%\s*(?:used|已使用)/i,
    /(?:剩餘|remaining)\s*(\d{1,3})\s*%/i
  ];
  let lastDetectedKey = "";
  function scan() {
    let text = (document.body && document.body.innerText || "");
    // Exclude our own injected panel/circle so we never scan the percentage
    // we display ourselves.
    for (const id of ["aipm-usage-panel", "aipm-usage-circle"]) {
      const el = document.getElementById(id);
      if (el && el.innerText) text = text.split(el.innerText).join(" ");
    }
    text = text.slice(0, 20000);
    for (let i = 0; i < patterns.length; i++) {
      const match = text.match(patterns[i]);
      if (match) {
        const value = Math.max(0, Math.min(100, parseInt(match[1], 10)));
        const used = i === 2 ? 100 - value : value;
        const key = location.hostname + ":" + used;
        if (key === lastDetectedKey) return; // unchanged: no storage churn
        lastDetectedKey = key;
        chrome.storage.local.set({
          detectedUsage: {
            provider: location.hostname,
            used_percent: used,
            detected_at: new Date().toISOString(),
            page: location.origin
          }
        });
        return;
      }
    }
  }
  setTimeout(scan, 2500);
  setInterval(scan, 60 * 1000); // usage grows during a session; background auto-adopts new values

  if (!isAgentSite) return;

  // --- panel injection ---
  const PANEL_ID = "aipm-usage-panel";
  const CIRCLE_ID = "aipm-usage-circle";
  const PUBLISH_BTN_ID = "aipm-publish-usage-btn";
  const UPLOAD_DB_BTN_ID = "aipm-upload-usage-db-btn";
  const PUBLISH_RESULT_ID = "aipm-publish-usage-result";
  let currentPrompt = "";
  let panelCollapsed = false; // first run defaults to expanded
  let lastWebmcpStatus = "";
  let refreshIntervalMinutes = AIPM_DEFAULT_REFRESH_MINUTES;
  let autoTimer = null;
  let lastAutoTriggerMs = Date.now();

  function fillChatInput(text) {
    const candidates = Array.from(document.querySelectorAll('textarea, [contenteditable="true"]'))
      .filter((el) => el.offsetParent !== null && !el.closest("#" + PANEL_ID));
    if (!candidates.length) return false;
    const el = candidates[candidates.length - 1];
    el.focus();
    if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set
        || Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      if (setter) setter.call(el, text); else el.value = text;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      document.execCommand("selectAll", false, null);
      document.execCommand("insertText", false, text);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return true;
  }

  function setCollapsed(collapsed) {
    panelCollapsed = !!collapsed;
    chrome.storage.local.set({ panelCollapsed });
    loadAndRender();
  }

  function applyPanelVisibility() {
    const panel = document.getElementById(PANEL_ID);
    const circle = document.getElementById(CIRCLE_ID);
    if (panelCollapsed) {
      if (panel) panel.style.display = "none";
      renderCircle();
    } else {
      if (circle) circle.remove();
      if (panel) panel.style.display = "";
    }
  }

  function renderCircle(usage) {
    const u = usage || (lastRenderData.usage || {});
    const model = aipmRingModel(u);
    let circle = document.getElementById(CIRCLE_ID);
    if (!circle) {
      circle = document.createElement("button");
      circle.id = CIRCLE_ID;
      circle.type = "button";
      circle.setAttribute("aria-label", "展開 AI Usage 面板");
      circle.style.cssText = [
        "position:fixed", "right:16px", "bottom:16px", "z-index:2147483000",
        "width:56px", "height:56px", "border-radius:50%", "border:0", "padding:0",
        "cursor:pointer", "display:flex", "align-items:center", "justify-content:center",
        "box-shadow:0 8px 24px rgba(0,0,0,.45)"
      ].join(";");
      circle.addEventListener("click", () => setCollapsed(false));
      document.body.appendChild(circle);
    }
    circle.style.background = model.background;
    circle.title = u.used_percent != null
      ? "AI Usage：已用 " + u.used_percent + "%，剩餘 " + (u.remaining_percent != null ? u.remaining_percent : model.remaining) + "%（點擊展開）"
      : "AI Usage：尚未抓到用量（點擊展開）";
    if (circle.childNodes.length !== 1) {
      circle.innerHTML = "";
      const inner = document.createElement("span");
      inner.setAttribute("data-aipm-circle-label", "");
      inner.style.cssText = "width:44px;height:44px;border-radius:50%;background:#1e1e2e;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:13px;line-height:1";
      circle.appendChild(inner);
    }
    const inner = circle.querySelector("[data-aipm-circle-label]") || circle.firstChild;
    inner.textContent = model.label;
    inner.style.color = u.used_percent != null ? model.color : "#e8e8e8";
    return circle;
  }

  let lastRenderData = {};

  function renderPanel(data) {
    lastRenderData = data;
    if (data.schedule !== undefined) {
      const nextMinutes = aipmResolveIntervalMinutes(data.schedule, AIPM_DEFAULT_REFRESH_MINUTES);
      if (nextMinutes !== refreshIntervalMinutes) {
        refreshIntervalMinutes = nextMinutes;
        scheduleAutoTimer();
      }
    }
    if (data.panelCollapsed !== undefined) panelCollapsed = data.panelCollapsed === true;

    const usage = data.usage || {};
    const filled = aipmFillPrompt(
      data.promptTemplate || AIPM_DEFAULT_PROMPT,
      usage,
      data.strings || [],
      data.hackmdUrl || "https://hackmd.io/@your-account/your-quota-note"
    );
    currentPrompt = filled;

    // Machine-readable JSON for agents that inspect the page (kept fresh even when collapsed).
    let jsonTag = document.getElementById("aipm-usage-data");
    if (!jsonTag) {
      jsonTag = document.createElement("script");
      jsonTag.type = "application/json";
      jsonTag.id = "aipm-usage-data";
      document.documentElement.appendChild(jsonTag);
    }
    jsonTag.textContent = JSON.stringify({
      schema: "aipm.usage-panel.v1",
      usage: usage,
      strings: data.strings || [],
      prompt: filled
    });

    let panel = document.getElementById(PANEL_ID);
    if (data.showPanel === false) {
      if (panel) panel.remove();
      const circle = document.getElementById(CIRCLE_ID);
      if (circle) circle.remove();
      return;
    }

    if (!panel) {
      panel = document.createElement("div");
      panel.id = PANEL_ID;
      panel.setAttribute("aria-label", "AI Usage 用量與提示詞");
      document.body.appendChild(panel);
    }
    panel.style.cssText = [
      "position:fixed", "right:16px", "bottom:16px", "z-index:2147483000",
      "width:340px", "max-height:70vh", "overflow:auto",
      "background:#1e1e2e", "color:#e8e8e8", "border:2px solid #a5a3ff", "box-shadow:3px 4px 0 rgba(0,0,0,.5)",
      "border-radius:255px 15px 225px 15px/15px 225px 15px 255px", "padding:14px", "font:13px/1.55 -apple-system,'Segoe UI','Noto Sans TC',sans-serif",
      "box-shadow:0 12px 36px rgba(0,0,0,.35)"
    ].join(";");
    const remaining = usage.remaining_percent != null ? usage.remaining_percent + "%" : "--%";
    const used = usage.used_percent != null ? usage.used_percent + "%" : "--%";
    const updatedAt = aipmFormatHHMM(data.lastFetchAt || usage.fetched_at);
    panel.innerHTML = "";

    const header = document.createElement("div");
    header.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px";
    const title = document.createElement("div");
    title.textContent = "AI Usage｜已用 " + used + "，剩餘 " + remaining;
    title.style.cssText = "font-weight:800;font-size:14px";
    header.appendChild(title);
    header.appendChild(makeButton("收合", () => setCollapsed(true), false, true));

    const meta = document.createElement("div");
    meta.id = "aipm-last-updated";
    meta.textContent = updatedAt ? "最後更新 " + updatedAt : "最後更新 --:--";
    meta.style.cssText = "color:#b8b8cc;font-size:11px;margin-bottom:8px";

    const pre = document.createElement("pre");
    pre.id = "aipm-prompt";
    pre.textContent = filled;
    pre.style.cssText = "white-space:pre-wrap;word-break:break-word;background:#262637;border:2px dashed #a5a3ff;border-radius:15px 225px 15px 255px/225px 15px 255px 15px;padding:10px;margin:0 0 10px;font:12px/1.6 inherit";

    const row = document.createElement("div");
    row.id = "aipm-panel-actions";
    row.style.cssText = "display:flex;gap:8px;flex-wrap:wrap";
    row.appendChild(makeButton("填入輸入框", () => {
      const ok = fillChatInput(currentPrompt);
      if (!ok && navigator.clipboard) navigator.clipboard.writeText(currentPrompt);
    }, true));
    row.appendChild(makeButton("複製提示詞", () => { if (navigator.clipboard) navigator.clipboard.writeText(currentPrompt); }));
    const uploadDbBtn = makeButton("用量更新到資料庫", onUploadUsageDbClick);
    uploadDbBtn.id = UPLOAD_DB_BTN_ID;
    row.appendChild(uploadDbBtn);
    const publishBtn = makeButton("更新用量到公開頁", onPublishUsageClick);
    publishBtn.id = PUBLISH_BTN_ID;
    row.appendChild(publishBtn);

    const publishResult = document.createElement("div");
    publishResult.id = PUBLISH_RESULT_ID;
    publishResult.style.cssText = "font-size:12px;word-break:break-all;margin-top:8px";

    panel.appendChild(header);
    panel.appendChild(meta);
    panel.appendChild(pre);
    panel.appendChild(row);
    panel.appendChild(publishResult);
    renderPublishUi();
    if (lastWebmcpStatus) appendWebmcpFooter(panel);

    applyPanelVisibility();
  }

  function makeButton(label, onClick, primary, small) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.style.cssText = "border:2px solid #e8e8e8;border-radius:255px 15px 225px 15px/15px 225px 15px 255px;padding:" + (small ? "2px 8px" : "7px 10px") + ";cursor:pointer;box-shadow:2px 3px 0 rgba(0,0,0,.6);color:#fff;background:" + (primary ? "#6965db" : "#2e2e42") + (small ? ";font-size:11px" : "");
    b.addEventListener("click", onClick);
    return b;
  }

  // --- manual publish of the public usage page (runs in background, not throttled hourly) ---
  let publishUiState = "idle"; // idle | publishing | success | error
  let publishErrorMessage = "";
  let publishNote = "";
  let publishUrl = "";
  let uploadDbUiState = "idle"; // idle | uploading | success | error
  let uploadDbErrorMessage = "";
  let activeFeedback = "publish"; // "publish" | "db" — 後到結果覆蓋共用回饋區

  function renderPublishUi() {
    const btn = document.getElementById(PUBLISH_BTN_ID);
    const dbBtn = document.getElementById(UPLOAD_DB_BTN_ID);
    const result = document.getElementById(PUBLISH_RESULT_ID);
    if (btn) {
      btn.textContent = publishUiState === "publishing" ? "發布中…" : publishUiState === "success" ? "已更新 ✓" : "更新用量到公開頁";
      btn.disabled = publishUiState === "publishing";
    }
    if (dbBtn) {
      dbBtn.textContent = uploadDbUiState === "uploading" ? "上傳中…" : uploadDbUiState === "success" ? "已寫入資料庫 ✓" : "用量更新到資料庫";
      dbBtn.disabled = uploadDbUiState === "uploading";
    }
    if (!result) return;
    result.innerHTML = "";
    result.style.display = "none";
    if (activeFeedback === "db") {
      if (uploadDbUiState === "error" && uploadDbErrorMessage) {
        result.textContent = uploadDbErrorMessage;
        result.style.color = "#ff9d9d";
        result.style.display = "";
      } else if (uploadDbUiState === "success") {
        result.textContent = "已寫入資料庫 ✓";
        result.style.color = "#7ee2b8";
        result.style.display = "";
      }
      return;
    }
    if (publishUiState === "error" && publishErrorMessage) {
      result.textContent = publishErrorMessage;
      result.style.color = "#ff9d9d";
      result.style.display = "";
      return;
    }
    if (publishNote) {
      const note = document.createElement("div");
      note.textContent = publishNote;
      note.style.cssText = publishUiState === "success" ? "color:#7ee2b8;margin-bottom:4px" : "color:#ffd479;margin-bottom:4px";
      result.appendChild(note);
      result.style.color = publishUiState === "success" ? "#7ee2b8" : "#ffd479";
      result.style.display = "";
    }
    if (publishUrl && (publishUiState === "success" || publishUiState === "idle")) {
      const link = document.createElement("a");
      link.href = publishUrl;
      link.setAttribute("href", publishUrl);
      link.setAttribute("target", "_blank");
      link.target = "_blank";
      link.setAttribute("rel", "noopener noreferrer");
      link.textContent = "公開用量頁：" + publishUrl;
      link.style.cssText = "color:#a5a3ff;text-decoration:underline";
      result.appendChild(link);
      result.style.display = "";
    }
  }

  async function onPublishUsageClick() {
    if (publishUiState === "publishing") return;
    publishUiState = "publishing";
    publishErrorMessage = "";
    publishNote = "";
    publishUrl = "";
    activeFeedback = "publish";
    renderPublishUi();
    let res = null;
    try {
      res = await chrome.runtime.sendMessage({ type: "publish-usage-page", source: "panel" });
    } catch (e) {
      res = { ok: false, message: "發布訊息失敗：" + (e && e.message ? e.message : e) };
    }
    activeFeedback = "publish";
    if (res && res.ok) {
      publishUiState = "success";
      publishUrl = res.url ? String(res.url) : "";
      publishNote = res.usage_uploaded ? "已更新 ✓ 用量已寫入資料庫" : (res.message ? String(res.message) : "");
      renderPublishUi();
      setTimeout(() => {
        if (publishUiState !== "success") return;
        publishUiState = "idle";
        publishNote = "";
        renderPublishUi();
      }, 2000);
    } else {
      publishUiState = "error";
      publishErrorMessage = res && res.message ? String(res.message) : "發布失敗，請稍後再試。";
      renderPublishUi();
    }
  }

  async function onUploadUsageDbClick() {
    if (uploadDbUiState === "uploading") return;
    uploadDbUiState = "uploading";
    uploadDbErrorMessage = "";
    activeFeedback = "db";
    renderPublishUi();
    let res = null;
    try {
      res = await chrome.runtime.sendMessage({ type: "upload-usage-db", source: "panel" });
    } catch (e) {
      res = { ok: false, message: "上傳訊息失敗：" + (e && e.message ? e.message : e) };
    }
    activeFeedback = "db";
    if (res && res.ok) {
      uploadDbUiState = "success";
      renderPublishUi();
      setTimeout(() => {
        if (uploadDbUiState !== "success") return;
        uploadDbUiState = "idle";
        renderPublishUi();
      }, 2000);
    } else {
      uploadDbUiState = "error";
      uploadDbErrorMessage = res && res.message ? String(res.message) : "上傳資料庫失敗，請稍後再試。";
      renderPublishUi();
    }
  }

  function appendWebmcpFooter(panel) {
    let footer = panel.querySelector("[data-aipm-webmcp-status]");
    if (!footer) {
      footer = document.createElement("div");
      footer.setAttribute("data-aipm-webmcp-status", "");
      footer.style.cssText = "margin-top:8px;color:#a6a6b8;font-size:11px";
      panel.appendChild(footer);
    }
    footer.textContent = lastWebmcpStatus === "available"
      ? "WebMCP tools 已註冊：get_ai_usage、get_agent_prompt、write_agent_string"
      : "WebMCP 未啟用（面板與 JSON 仍可抓取）";
  }

  // --- periodic auto refresh while visible ---
  function triggerAutoRefresh() {
    lastAutoTriggerMs = Date.now();
    try {
      const pending = chrome.runtime.sendMessage({ type: "refresh-usage", source: "panel-auto" });
      if (pending && typeof pending.catch === "function") pending.catch(() => {});
    } catch (e) {
      // Service worker may be asleep or extension reloaded; next tick retries.
    }
  }

  function maybeAutoRefreshOnTimer() {
    if (document.hidden) return; // skipped tick: lastAutoTriggerMs stays old so foreground catches up
    if (Date.now() - lastAutoTriggerMs >= refreshIntervalMinutes * 60000) triggerAutoRefresh();
  }

  function scheduleAutoTimer() {
    if (autoTimer) clearInterval(autoTimer);
    // Check periodically against elapsed time so schedule changes apply cleanly.
    autoTimer = setInterval(maybeAutoRefreshOnTimer, Math.min(refreshIntervalMinutes * 60000, 30000));
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && Date.now() - lastAutoTriggerMs >= refreshIntervalMinutes * 60000) {
      triggerAutoRefresh();
    }
  });

  function loadAndRender() {
    chrome.storage.local.get(
      ["usage", "strings", "promptTemplate", "showPanel", "hackmdUrl", "lastFetchAt", "panelCollapsed", "schedule"],
      (data) => renderPanel(data || {})
    );
  }
  // Inject WebMCP tool registration into the page main world.
  const webmcpScript = document.createElement("script");
  webmcpScript.src = chrome.runtime.getURL("webmcp.js");
  webmcpScript.onload = () => webmcpScript.remove();
  (document.head || document.documentElement).appendChild(webmcpScript);

  // WebMCP write tool and status arrive via postMessage from the main world.
  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== "aipm-webmcp") return;
    if (event.data.type === "write-string") {
      const key = String(event.data.key || "").trim().slice(0, 80);
      const value = String(event.data.value || "").trim().slice(0, 2000);
      if (!key || !value) return;
      chrome.storage.local.get(["strings"], (data) => {
        const item = { schema: "aipm.string.v1", key, value, tags: [], updated_at: new Date().toISOString(), written_by: "webmcp-agent" };
        const strings = [...(data.strings || []).filter((x) => x.key !== key), item];
        chrome.storage.local.set({ strings });
      });
    }
    if (event.data.type === "status") {
      lastWebmcpStatus = event.data.status;
      const panel = document.getElementById(PANEL_ID);
      if (panel) appendWebmcpFooter(panel);
    }
  });

  loadAndRender();
  scheduleAutoTimer();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    const watched = ["usage", "strings", "promptTemplate", "showPanel", "panelCollapsed", "lastFetchAt", "hackmdUrl", "schedule"];
    if (watched.some((k) => changes[k])) loadAndRender();
  });
})();
