// Shared usage page HTML builder and auto-publish throttle check.
// Loaded by popup.html (<script>) and background service worker (importScripts). No DOM access.
(function (global) {
  const AUTO_PUBLISH_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

  function escapeHtml(text) {
    return String(text == null ? "" : text).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  function hasUsageData(usage) {
    return !!(usage && typeof usage === "object" &&
      usage.used_percent != null && usage.used_percent !== "" &&
      Number.isFinite(Number(usage.used_percent)));
  }

  function clampPercent(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(100, n));
  }

  // Bar color follows remaining: >50 green, 20–50 yellow, <20 red.
  function barColor(remainingPercent) {
    if (remainingPercent == null || remainingPercent === "" || !Number.isFinite(Number(remainingPercent))) {
      return "#94a3b8";
    }
    const r = Number(remainingPercent);
    if (r > 50) return "#22c55e";
    if (r >= 20) return "#eab308";
    return "#ef4444";
  }

  function statusAdvice(usage) {
    if (!hasUsageData(usage)) return "尚未取得有效用量資料，建議先更新用量再安排工作。";
    const remaining = usage.remaining_percent != null && Number.isFinite(Number(usage.remaining_percent))
      ? Number(usage.remaining_percent)
      : 100 - Number(usage.used_percent);
    if (remaining > 50) return "目前額度充足，適合安排大型任務或長時間工作。";
    if (remaining >= 20) return "目前額度中等，建議優先處理重要任務，避免同時跑多個大任務。";
    return "目前額度偏低，建議省著用，必要時等重置時間後再排大任務。";
  }

  function fmtDateTime(iso) {
    if (!iso) return "--";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    try {
      return d.toLocaleString("zh-TW", {
        timeZone: "Asia/Taipei",
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hour12: false
      });
    } catch (e) {
      return d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
    }
  }

  function countdownText(iso, now) {
    if (!iso) return "--";
    const target = new Date(iso).getTime();
    if (Number.isNaN(target)) return "--";
    const nowMs = now instanceof Date ? now.getTime() : (now != null ? new Date(now).getTime() : Date.now());
    const ms = target - (Number.isFinite(nowMs) ? nowMs : Date.now());
    if (ms <= 0) return "已到重置時間（或即將重置）";
    const totalMinutes = Math.floor(ms / 60000);
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;
    return (days ? days + " 天 " : "") + hours + " 小時 " + minutes + " 分";
  }

  function extraTokensRemaining(usage) {
    if (!usage) return null;
    if (usage.extra_tokens_remaining != null && Number.isFinite(Number(usage.extra_tokens_remaining))) {
      return Number(usage.extra_tokens_remaining);
    }
    if (usage.extra_tokens && typeof usage.extra_tokens === "object" &&
        usage.extra_tokens.remaining != null && Number.isFinite(Number(usage.extra_tokens.remaining))) {
      return Number(usage.extra_tokens.remaining);
    }
    if (typeof usage.extra_tokens === "number" && Number.isFinite(usage.extra_tokens)) {
      return usage.extra_tokens;
    }
    return null;
  }

  function formatExtraTokens(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return "--";
    return n >= 1e8 ? Math.round(n / 1e8) + " 億" : n.toLocaleString("en-US");
  }

  function buildUsageTitle(username, title) {
    const custom = String(title == null ? "" : title).trim();
    if (custom) return custom.slice(0, 120);
    const name = String(username == null ? "" : username).trim();
    return (name ? name + " 的 AI 用量" : "AI 用量").slice(0, 120);
  }

  // Returns a complete standalone HTML document string, or null when usage data is missing.
  function buildUsageHtml(usage, options) {
    if (!hasUsageData(usage)) return null;
    const opts = options || {};
    const username = String(opts.username == null ? "" : opts.username).trim();
    const title = buildUsageTitle(username, opts.title);
    const used = Number(usage.used_percent);
    const remaining = usage.remaining_percent != null && Number.isFinite(Number(usage.remaining_percent))
      ? Number(usage.remaining_percent)
      : Math.round((100 - used) * 10) / 10;
    const color = barColor(remaining);
    const width = clampPercent(used);
    const provider = usage.provider ? String(usage.provider) : "AI";
    const plan = usage.plan ? String(usage.plan) : "";
    const resetIso = usage.reset_at || null;
    const updatedIso = usage.fetched_at || usage.source_updated_at ||
      (opts.now ? new Date(opts.now).toISOString() : new Date().toISOString());
    const extra = extraTokensRemaining(usage);
    const customHtml = opts.includeCustom === false ? "" : String(opts.customHtml == null ? "" : opts.customHtml);

    const extraBlock = extra != null
      ? '<div class="meta-item"><span class="meta-label">額外 token 剩餘</span><strong class="meta-value">' + escapeHtml(formatExtraTokens(extra)) + '</strong></div>'
      : "";

    const customBlock = customHtml.trim()
      ? '\n  <div class="card custom-card">\n    <hr class="divider">\n    <section class="custom-section" aria-label="自訂區">\n      <h2 class="section-title">自訂區</h2>\n      <div class="custom-body">' + customHtml + '</div>\n    </section>\n  </div>'
      : "";

    return '<!doctype html>\n' +
'<html lang="zh-Hant-TW">\n' +
'<head>\n' +
'  <meta charset="utf-8">\n' +
'  <meta name="viewport" content="width=device-width, initial-scale=1">\n' +
'  <title>' + escapeHtml(title) + '</title>\n' +
'  <style>\n' +
'    * { box-sizing: border-box; }\n' +
'    html, body { margin: 0; padding: 0; max-width: 100%; overflow-x: hidden; }\n' +
'    body {\n' +
'      background: #0f111a; color: #e8ecf5;\n' +
'      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif;\n' +
'      line-height: 1.6; padding: 24px 14px 40px; font-size: 15px;\n' +
'    }\n' +
'    .page { max-width: 720px; width: 100%; margin: 0 auto; }\n' +
'    .card {\n' +
'      background: #181c2c; border: 1px solid #2c3350; border-radius: 20px;\n' +
'      padding: 28px 24px; box-shadow: 0 12px 32px rgba(0,0,0,.35); min-width: 0;\n' +
'    }\n' +
'    h1 { font-size: 24px; line-height: 1.35; margin: 0 0 6px; overflow-wrap: anywhere; }\n' +
'    .sub { color: #9aa4c0; font-size: 13px; margin: 0 0 22px; overflow-wrap: anywhere; }\n' +
'    .stats { display: flex; flex-wrap: wrap; gap: 16px; margin-bottom: 22px; }\n' +
'    .stat {\n' +
'      flex: 1 1 160px; min-width: 0; background: #121524; border: 1px solid #252b45;\n' +
'      border-radius: 14px; padding: 16px 18px;\n' +
'    }\n' +
'    .stat-label { display: block; color: #a3adc8; font-size: 13px; margin-bottom: 4px; }\n' +
'    .stat-num { font-size: 46px; font-weight: 800; line-height: 1.15; letter-spacing: -1px; overflow-wrap: anywhere; }\n' +
'    .stat-unit { font-size: 20px; font-weight: 700; margin-left: 2px; }\n' +
'    .bar-wrap { margin: 6px 0 22px; }\n' +
'    .bar { width: 100%; height: 18px; background: #262c44; border-radius: 999px; overflow: hidden; }\n' +
'    .bar-fill { height: 100%; border-radius: 999px; }\n' +
'    .ticks { display: flex; justify-content: space-between; color: #8b95b5; font-size: 12px; margin-top: 6px; }\n' +
'    .meta-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; }\n' +
'    .meta-item { background: #121524; border-radius: 12px; padding: 12px 14px; min-width: 0; }\n' +
'    .meta-label { display: block; color: #9aa4c0; font-size: 12px; margin-bottom: 2px; }\n' +
'    .meta-value { font-size: 16px; font-weight: 700; overflow-wrap: anywhere; }\n' +
'    .advice {\n' +
'      margin: 18px 0 0; padding: 12px 14px; border-radius: 12px;\n' +
'      background: rgba(255,255,255,.04); border-left: 4px solid ' + color + '; font-size: 14px; overflow-wrap: anywhere;\n' +
'    }\n' +
'    .footer { color: #7f89a8; font-size: 12px; margin-top: 18px; text-align: center; overflow-wrap: anywhere; }\n' +
'    .custom-card { margin-top: 18px; }\n' +
'    .divider { border: 0; border-top: 1px solid #2c3350; margin: 0 0 20px; }\n' +
'    .section-title { font-size: 17px; margin: 0 0 12px; color: #c7d0eb; }\n' +
'    .custom-body { max-width: 100%; overflow-wrap: anywhere; word-break: break-word; }\n' +
'    .custom-body img, .custom-body video, .custom-body svg { max-width: 100% !important; height: auto; }\n' +
'    .custom-body pre { max-width: 100%; overflow-x: auto; }\n' +
'    .custom-body table { max-width: 100%; border-collapse: collapse; display: block; overflow-x: auto; }\n' +
'    .custom-body a { color: #8ea2ff; }\n' +
'  </style>\n' +
'</head>\n' +
'<body>\n' +
'  <main class="page">\n' +
'    <div class="card">\n' +
'      <h1>' + escapeHtml(title) + '</h1>\n' +
'      <p class="sub">' + escapeHtml(provider + (plan ? "・" + plan : "") + (username ? "・@" + username : "")) + '</p>\n' +
'      <div class="stats">\n' +
'        <div class="stat"><span class="stat-label">已使用</span><span class="stat-num">' + escapeHtml(used) + '</span><span class="stat-unit">%</span></div>\n' +
'        <div class="stat"><span class="stat-label">剩餘</span><span class="stat-num" style="color:' + color + '">' + escapeHtml(remaining) + '</span><span class="stat-unit">%</span></div>\n' +
'      </div>\n' +
'      <div class="bar-wrap" role="img" aria-label="用量進度條：已使用 ' + escapeHtml(used) + '%">\n' +
'        <div class="bar"><div class="bar-fill" style="width:' + escapeHtml(width) + '%;background:' + color + ';"></div></div>\n' +
'        <div class="ticks"><span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></div>\n' +
'      </div>\n' +
'      <div class="meta-grid">\n' +
'        <div class="meta-item"><span class="meta-label">重置時間（台北時間）</span><strong class="meta-value">' + escapeHtml(fmtDateTime(resetIso)) + '</strong></div>\n' +
'        <div class="meta-item"><span class="meta-label">距離重置倒數（截至更新時）</span><strong class="meta-value">' + escapeHtml(countdownText(resetIso, opts.now)) + '</strong></div>\n' +
'        <div class="meta-item"><span class="meta-label">更新時間</span><strong class="meta-value">' + escapeHtml(fmtDateTime(updatedIso)) + '</strong></div>\n' +
        extraBlock + '\n' +
'      </div>\n' +
'      <p class="advice">💡 ' + escapeHtml(statusAdvice(usage)) + '</p>\n' +
'    </div>' +
      customBlock + '\n' +
'    <p class="footer">由 AI Usage Extension 自動產生・靜態快照，詳情以即時用量頁為準</p>\n' +
'  </main>\n' +
'</body>\n' +
'</html>\n';
  }

  function canAutoPublish(opts) {
    const o = opts || {};
    if (!o.enabled) return false;
    if (!o.cloud || !o.cloud.write_token) return false;
    if (!o.username || !String(o.username).trim()) return false;
    const nowMs = o.now instanceof Date
      ? o.now.getTime()
      : (o.now != null && o.now !== "" ? new Date(o.now).getTime() : Date.now());
    if (o.lastAutoPublishAt != null && o.lastAutoPublishAt !== "") {
      const lastMs = typeof o.lastAutoPublishAt === "number"
        ? o.lastAutoPublishAt
        : new Date(o.lastAutoPublishAt).getTime();
      const interval = o.intervalMs != null ? o.intervalMs : AUTO_PUBLISH_INTERVAL_MS;
      if (Number.isFinite(lastMs) && Number.isFinite(nowMs) && nowMs - lastMs < interval) return false;
    }
    return true;
  }

  global.AIPM_USAGE_PAGE = {
    AUTO_PUBLISH_INTERVAL_MS,
    escapeHtml,
    hasUsageData,
    barColor,
    statusAdvice,
    fmtDateTime,
    countdownText,
    extraTokensRemaining,
    formatExtraTokens,
    buildUsageTitle,
    buildUsageHtml,
    canAutoPublish
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
