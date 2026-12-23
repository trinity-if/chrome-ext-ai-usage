// AI Usage content script.
// 1) On AI pages, notice explicit usage percentages already visible (never conversation content).
// 2) On muse.ai / claude.ai, inject a readable panel with usage + the user's note/prompt,
//    so the web agent (or the user) can fetch it, copy it, or fill it into the chat input.
(function () {
  const isAgentSite = ["muse.ai", "claude.ai"].includes(location.hostname);

  // --- usage candidate detection ---
  const patterns = [
    /(?:已使用|used)\s*(\d{1,3})\s*%/i,
    /(\d{1,3})\s*%\s*(?:used|已使用)/i,
    /(?:剩餘|remaining)\s*(\d{1,3})\s*%/i
  ];
  function scan() {
    const text = (document.body && document.body.innerText || "").slice(0, 20000);
    for (let i = 0; i < patterns.length; i++) {
      const match = text.match(patterns[i]);
      if (match) {
        const value = Math.max(0, Math.min(100, parseInt(match[1], 10)));
        const used = i === 2 ? 100 - value : value;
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

  if (!isAgentSite) return;

  // --- panel injection ---
  const PANEL_ID = "aipm-usage-panel";
  let currentPrompt = "";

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

  function renderPanel(data) {
    const existing = document.getElementById(PANEL_ID);
    if (data.showPanel === false) {
      if (existing) existing.remove();
      return;
    }
    const usage = data.usage || {};
    const filled = aipmFillPrompt(
      data.promptTemplate || AIPM_DEFAULT_PROMPT,
      usage,
      data.strings || [],
      data.hackmdUrl || "https://hackmd.io/@your-account/your-quota-note"
    );
    currentPrompt = filled;

    // Machine-readable JSON for agents that inspect the page.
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

    const panel = existing || document.createElement("div");
    panel.id = PANEL_ID;
    panel.setAttribute("aria-label", "AI Usage 用量與提示詞");
    panel.style.cssText = [
      "position:fixed", "right:16px", "bottom:16px", "z-index:2147483000",
      "width:340px", "max-height:70vh", "overflow:auto",
      "background:#fffdf5", "color:#1e1e1e", "border:2px solid #1e1e1e", "box-shadow:3px 4px 0 rgba(30,30,30,.2)",
      "border-radius:255px 15px 225px 15px/15px 225px 15px 255px", "padding:14px", "font:13px/1.55 'Segoe Print','Comic Sans MS','Noto Sans TC',cursive,sans-serif",
      "box-shadow:0 12px 36px rgba(0,0,0,.35)"
    ].join(";");
    const remaining = usage.remaining_percent != null ? usage.remaining_percent + "%" : "--%";
    const used = usage.used_percent != null ? usage.used_percent + "%" : "--%";
    panel.innerHTML = "";
    const title = document.createElement("div");
    title.textContent = "AI Usage｜已用 " + used + "，剩餘 " + remaining;
    title.style.cssText = "font-weight:800;font-size:14px;margin-bottom:8px";
    const pre = document.createElement("pre");
    pre.id = "aipm-prompt";
    pre.textContent = filled;
    pre.style.cssText = "white-space:pre-wrap;word-break:break-word;background:#f3f0ff;border:2px dashed #6965db;border-radius:15px 225px 15px 255px/225px 15px 255px 15px;padding:10px;margin:0 0 10px;font:12px/1.6 inherit";
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:8px;flex-wrap:wrap";
    function makeButton(label, onClick, primary) {
      const b = document.createElement("button");
      b.textContent = label;
      b.style.cssText = "border:2px solid #1e1e1e;border-radius:255px 15px 225px 15px/15px 225px 15px 255px;padding:7px 10px;cursor:pointer;box-shadow:2px 3px 0 #1e1e1e;color:" + (primary ? "#fff" : "#1e1e1e") + ";background:" + (primary ? "#6965db" : "#ffffff");
      b.addEventListener("click", onClick);
      return b;
    }
    row.appendChild(makeButton("填入輸入框", () => {
      const ok = fillChatInput(currentPrompt);
      if (!ok) navigator.clipboard.writeText(currentPrompt);
    }, true));
    row.appendChild(makeButton("複製提示詞", () => navigator.clipboard.writeText(currentPrompt)));
    row.appendChild(makeButton("收合", () => { pre.style.display = pre.style.display === "none" ? "" : "none"; }));
    panel.appendChild(title);
    panel.appendChild(pre);
    panel.appendChild(row);
    if (!existing) document.body.appendChild(panel);
  }

  function loadAndRender() {
    chrome.storage.local.get(
      ["usage", "strings", "promptTemplate", "showPanel", "hackmdUrl"],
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
      const panel = document.getElementById(PANEL_ID);
      if (panel) {
        let footer = panel.querySelector("[data-aipm-webmcp-status]");
        if (!footer) {
          footer = document.createElement("div");
          footer.setAttribute("data-aipm-webmcp-status", "");
          footer.style.cssText = "margin-top:8px;color:#5c5c5c;font-size:11px";
          panel.appendChild(footer);
        }
        footer.textContent = event.data.status === "available"
          ? "WebMCP tools 已註冊：get_ai_usage、get_agent_prompt、write_agent_string"
          : "WebMCP 未啟用（面板與 JSON 仍可抓取）";
      }
    }
  });

  loadAndRender();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && (changes.usage || changes.strings || changes.promptTemplate || changes.showPanel)) {
      loadAndRender();
    }
  });
})();
