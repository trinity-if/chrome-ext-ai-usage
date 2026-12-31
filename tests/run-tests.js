// Tests for AI Usage v20261231.1 (Cloudflare-first): circle model, interval resolution, background throttle,
// content-script collapse/persist/auto-refresh, panel publish-usage-page flow (mock fetch/DOM),
// publishing also uploads usage to cloud DB (manual, partial-failure, auto-publish),
// upload-usage-db DB-only button/background flow, and popup element id integrity.
// Run: node extension/tests/run-tests.js
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const EXT_DIR = path.resolve(__dirname, "..");
let passed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed++; console.log("PASS", name); })
    .catch((err) => { console.error("FAIL", name, "\n", err); process.exitCode = 1; });
}

function loadPureHelpers() {
  const code = fs.readFileSync(path.join(EXT_DIR, "content.js"), "utf8").split("(function () {")[0];
  const sandbox = { globalThis: {}, console };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  return sandbox.AIPM_PANEL_UTILS;
}

// Minimal fake DOM sufficient for content.js
class FakeEl {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.style = { cssText: "", display: "", background: "", color: "" };
    this.attrs = {};
    this.listeners = {};
    this.id = "";
    this._text = "";
    this.title = "";
  }
  get childNodes() { return this.children; }
  get firstChild() { return this.children[0] || null; }
  set innerHTML(v) { if (v === "") this.children = []; }
  get innerHTML() { return ""; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === "id") this.id = String(v); }
  getAttribute(k) { return this.attrs[k]; }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const i = this.children.indexOf(child);
    if (i !== -1) this.children.splice(i, 1);
    child.parentNode = null;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  dispatchEvent(ev) { (this.listeners[ev.type] || []).forEach((fn) => fn(ev)); return true; }
  click() { this.dispatchEvent({ type: "click", target: this }); }
  focus() {}
  closest(sel) {
    let cur = this;
    const id = sel.startsWith("#") ? sel.slice(1) : null;
    while (cur) { if (id && cur.id === id) return cur; cur = cur.parentNode; }
    return null;
  }
  _matches(sel) {
    if (sel.startsWith("[")) { const k = sel.slice(1, -1).split("=")[0]; return k in this.attrs; }
    return sel.toUpperCase() === this.tagName;
  }
  querySelectorAll(sel) {
    const parts = sel.split(",").map((s) => s.trim());
    const out = [];
    const walk = (el) => {
      for (const c of el.children) {
        if (parts.some((p) => c._matches(p))) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function createContentEnv(initialStore) {
  const body = new FakeEl("body");
  const html = new FakeEl("html");
  const head = new FakeEl("head");
  html.appendChild(head);
  html.appendChild(body);
  const docListeners = {};
  const document = {
    body, documentElement: html, head, hidden: false, execCommand() {},
    createElement: (tag) => new FakeEl(tag),
    getElementById(id) {
      const find = (el) => {
        if (el.id === id) return el;
        for (const c of el.children) { const r = find(c); if (r) return r; }
        return null;
      };
      return find(html);
    },
    querySelectorAll(sel) { return html.querySelectorAll(sel); },
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); }
  };
  const store = { ...initialStore };
  const changeListeners = [];
  const sentMessages = [];
  const intervals = [];
  const timeouts = [];
  let sendMessageImpl = () => ({ ok: true });
  const winListeners = {};
  const chrome = {
    storage: {
      local: {
        get(keys, cb) {
          const out = {};
          for (const k of keys) if (k in store) out[k] = store[k];
          cb(out);
        },
        set(obj, cb) {
          const changes = {};
          for (const [k, v] of Object.entries(obj)) {
            changes[k] = { oldValue: store[k], newValue: v };
            store[k] = v;
          }
          if (cb) cb();
          changeListeners.forEach((fn) => fn(changes, "local"));
        }
      },
      onChanged: { addListener(fn) { changeListeners.push(fn); } }
    },
    runtime: {
      getURL: (p) => "chrome-extension://testid/" + p,
      sendMessage(msg) {
        sentMessages.push(msg);
        return Promise.resolve().then(() => sendMessageImpl(msg));
      }
    }
  };
  let timeOffsetMs = 0;
  const sandbox = {
    console, chrome, document, location: { hostname: "muse.ai", origin: "https://muse.ai" },
    Date: class extends Date { static now() { return super.now() + timeOffsetMs; } },
    navigator: { clipboard: { writeText: async () => {} } },
    setTimeout: (fn, ms) => { timeouts.push({ fn, ms }); return timeouts.length; }, clearTimeout() {},
    setInterval: (fn) => { intervals.push(fn); return intervals.length; },
    clearInterval() {},
    Event: class { constructor(type) { this.type = type; } },
    window: null
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window.addEventListener = (type, fn) => { (winListeners[type] = winListeners[type] || []).push(fn); };
  sandbox.window.HTMLTextAreaElement = { prototype: {} };
  sandbox.window.HTMLInputElement = { prototype: {} };
  vm.runInNewContext(fs.readFileSync(path.join(EXT_DIR, "prompt.js"), "utf8"), sandbox);
  vm.runInNewContext(fs.readFileSync(path.join(EXT_DIR, "content.js"), "utf8"), sandbox);
  return {
    document, store, sentMessages, intervals, timeouts, sandbox,
    setSendMessageImpl(fn) { sendMessageImpl = fn; },
    advanceTime(ms) { timeOffsetMs += ms; },
    triggerVisibility() { (docListeners.visibilitychange || []).forEach((fn) => fn()); }
  };
}

function createBackgroundEnv(storeSeed, opts) {
  const options = opts || {};
  let nowMs = Date.now();
  const store = { ...storeSeed };
  let fetchCount = 0;
  let messageHandler = null;
  let storageChangeHandler = null;
  let badgeText = null;
  const warnings = [];
  const chrome = {
    storage: { local: {
      async get(keys) { const o = {}; for (const k of keys) if (k in store) o[k] = store[k]; return o; },
      async set(obj) { Object.assign(store, obj); }
    }, onChanged: { addListener(fn) { storageChangeHandler = fn; } } },
    alarms: {
      async clear() {}, async create() {}, async get() { return { scheduledTime: nowMs + 60000 }; },
      onAlarm: { addListener() {} }
    },
    action: { async setBadgeText(o) { badgeText = o.text; }, async setTitle() {}, async setBadgeBackgroundColor() {} },
    runtime: {
      onInstalled: { addListener() {} }, onStartup: { addListener() {} },
      onMessage: { addListener(fn) { messageHandler = fn; } },
      onMessageExternal: { addListener() {} }
    }
  };
  const sandbox = {
    chrome, console: { ...console, warn: (...args) => { warnings.push(args.map(String).join(" ")); } }, setTimeout, clearTimeout,
    Date: class extends Date { static now() { return nowMs; } },
    fetch: async (...args) => {
      fetchCount++;
      if (options.fetchImpl) return options.fetchImpl(...args);
      return { ok: true,
        text: async () => "quota-json:start {\"plan\":\"pro\",\"updated_at\":\"" + fetchCount + "\",\"weekly\":{\"used_percent\":12,\"remaining_percent\":88,\"reset_at\":\"2026-12-30T00:00:00Z\"}} quota-json:end",
        json: async () => ({ usage: { provider: "Muse", used_percent: 12, remaining_percent: 88, reset_at: "2026-12-30T00:00:00Z", recorded_at: "2026-12-30T00:00:0" + fetchCount + "Z" } }) };
    },
    importScripts(...files) {
      if (!options.realImportScripts) return;
      for (const f of files) {
        vm.runInNewContext(fs.readFileSync(path.join(EXT_DIR, f), "utf8"), sandbox);
      }
    }
  };
  if (options.realImportScripts) sandbox.globalThis = sandbox;
  sandbox.AIPM_USAGE_PAGE = null;
  sandbox.AIPM_CLOUD = null;
  vm.runInNewContext(fs.readFileSync(path.join(EXT_DIR, "background.js"), "utf8"), sandbox);
  function send(msg) {
    return new Promise((resolve) => messageHandler(msg, {}, resolve));
  }
  return { send, store, advance(ms) { nowMs += ms; }, getFetchCount: () => fetchCount, warnings, sandbox,
    getBadgeText: () => badgeText,
    triggerDetected(detected) { store.detectedUsage = detected; if (storageChangeHandler) storageChangeHandler({ detectedUsage: { newValue: detected } }, "local"); } };
}

const flushAsync = () => new Promise((resolve) => setTimeout(resolve, 0));
function documentBtnText(env) { return env.document.getElementById("aipm-publish-usage-btn").textContent; }

(async () => {
  await test("circle % / color thresholds / progress ring angle", () => {
    const U = loadPureHelpers();
    const green = U.aipmRingModel({ used_percent: 15, remaining_percent: 85 });
    assert.strictEqual(green.label, "15%");
    assert.strictEqual(green.angleDeg, 54);
    assert.strictEqual(green.color, "#1a9e6b");
    assert.ok(green.background.startsWith("conic-gradient(") && green.background.includes("54deg") && green.background.includes("#1a9e6b"));

    assert.strictEqual(U.aipmRingModel({ used_percent: 60, remaining_percent: 40 }).color, "#d99a16");
    assert.strictEqual(U.aipmRingModel({ used_percent: 50, remaining_percent: 50 }).color, "#d99a16"); // 20-50 yellow boundary
    assert.strictEqual(U.aipmRingModel({ used_percent: 80, remaining_percent: 20 }).color, "#d99a16"); // >=20 yellow
    assert.strictEqual(U.aipmRingModel({ used_percent: 81, remaining_percent: 19 }).color, "#d64545"); // <20 red
    assert.strictEqual(U.aipmRingModel({ used_percent: 150, remaining_percent: 0 }).angleDeg, 360);
    assert.strictEqual(U.aipmRingModel({ used_percent: 75 }).remaining, 25); // derive remaining from used
    assert.strictEqual(U.aipmRingModel({ used_percent: 75 }).color, "#d99a16");
    assert.strictEqual(U.aipmRingModel({}).label, "--%");
  });

  await test("interval minutes default 15 and HH:mm formatting", () => {
    const U = loadPureHelpers();
    assert.strictEqual(U.aipmResolveIntervalMinutes(undefined), 15);
    assert.strictEqual(U.aipmResolveIntervalMinutes({}), 15);
    assert.strictEqual(U.aipmResolveIntervalMinutes(null, 15), 15);
    assert.strictEqual(U.aipmResolveIntervalMinutes({ intervalMinutes: 60 }), 60);
    assert.strictEqual(U.aipmResolveIntervalMinutes({ intervalMinutes: 0 }), 15);
    assert.strictEqual(U.aipmResolveIntervalMinutes({ intervalMinutes: "bad" }), 15);
    assert.strictEqual(U.aipmFormatHHMM("2026-12-23T08:05:09"), "08:05");
    assert.strictEqual(U.aipmFormatHHMM(null), "");
  });

  await test("background throttles auto triggers <1min after success, force bypasses", async () => {
    const bg = createBackgroundEnv({ cloud: { aipm_id: "aipm_test", read_token: "rtok", write_token: "wtok" } }, { realImportScripts: true });
    assert.strictEqual(bg.sandbox.shouldThrottleRefresh(0, 1000, 60000, false), false);
    assert.strictEqual(bg.sandbox.shouldThrottleRefresh(10000, 50000, 60000, false), true);
    assert.strictEqual(bg.sandbox.shouldThrottleRefresh(10000, 70000, 60000, false), false);
    assert.strictEqual(bg.sandbox.shouldThrottleRefresh(10000, 50000, 60000, true), false);

    // First auto trigger: nothing fetched yet -> fetches usage + strings (count 2)
    const r1 = await bg.send({ type: "refresh-usage", source: "panel-auto" });
    assert.strictEqual(r1.ok, true);
    assert.strictEqual(bg.getFetchCount(), 2);

    // Second auto 20s later -> throttled, no new fetch
    bg.advance(20000);
    const r2 = await bg.send({ type: "refresh-usage", source: "panel-auto" });
    assert.strictEqual(r2.throttled, true);
    assert.strictEqual(r2.record.used_percent, 12);
    assert.strictEqual(bg.getFetchCount(), 2);

    // Force manual within 1 minute -> NOT throttled (count 4)
    const r3 = await bg.send({ type: "refresh-usage", force: true });
    assert.strictEqual(r3.ok, true);
    assert.strictEqual(bg.getFetchCount(), 4);

    // After >60s from last success -> auto fetches again (count 6)
    bg.advance(61000);
    const r4 = await bg.send({ type: "refresh-usage", source: "panel-auto" });
    assert.strictEqual(r4.ok, true);
    assert.ok(!r4.throttled);
    assert.strictEqual(bg.getFetchCount(), 6);
  });

  await test("content panel collapses to circle, persists, updates via storage, catch-up refresh", () => {
    const env = createContentEnv({
      usage: { used_percent: 15, remaining_percent: 85, fetched_at: "2026-12-23T08:05:00" },
      lastFetchAt: "2026-12-23T08:05:00",
      strings: [{ key: "note", value: "hello" }],
      schedule: { mode: "interval", intervalMinutes: 15 }
    });
    const { document } = env;
    const panel = document.getElementById("aipm-usage-panel");
    assert.ok(panel, "panel created");
    assert.notStrictEqual(panel.style.display, "none");
    assert.ok(!document.getElementById("aipm-usage-circle"), "expanded first run has no circle");
    assert.strictEqual(document.getElementById("aipm-last-updated").textContent, "最後更新 08:05");
    assert.ok(document.getElementById("aipm-prompt").textContent.includes("note: hello"));

    // Collapse via 收合 button
    const collapseBtn = panel.querySelectorAll("button").find((b) => b.textContent === "收合");
    collapseBtn.click();
    assert.strictEqual(env.store.panelCollapsed, true);
    let circle = document.getElementById("aipm-usage-circle");
    assert.ok(circle, "circle shown after collapse");
    assert.strictEqual(document.getElementById("aipm-usage-panel").style.display, "none");
    assert.ok(circle.style.cssText.includes("width:56px") && circle.style.cssText.includes("height:56px"));
    assert.strictEqual(circle.querySelector("[data-aipm-circle-label]").textContent, "15%");
    assert.ok(circle.style.background.includes("conic-gradient") && circle.style.background.includes("54deg"));
    assert.ok(circle.style.background.includes("#1a9e6b"));

    // JSON injection still fresh while collapsed; storage change redraws circle + prompt
    const newUsage = { used_percent: 85, remaining_percent: 15, fetched_at: "2026-12-23T08:20:00" };
    env.store.usage = newUsage;
    env.store.lastFetchAt = "2026-12-23T08:20:00";
    env.store.strings = [{ key: "note", value: "updated!" }];
    chromeEmit(env, { usage: { newValue: newUsage }, strings: { newValue: env.store.strings } });
    assert.strictEqual(document.getElementById("aipm-usage-circle").querySelector("[data-aipm-circle-label]").textContent, "85%");
    assert.ok(circle.style.background.includes("306deg") && circle.style.background.includes("#d64545"));
    const jsonData = JSON.parse(document.getElementById("aipm-usage-data").textContent);
    assert.strictEqual(jsonData.usage.used_percent, 85);
    assert.ok(jsonData.prompt.includes("note: updated!"));
    assert.strictEqual(document.getElementById("aipm-last-updated").textContent, "最後更新 08:20");

    // Reload with collapsed state -> stays collapsed
    const env2 = createContentEnv(env.store);
    assert.ok(env2.document.getElementById("aipm-usage-circle"), "circle restored on reload");
    assert.strictEqual(env2.document.getElementById("aipm-usage-panel").style.display, "none");

    // Expand via circle click
    env2.document.getElementById("aipm-usage-circle").click();
    assert.strictEqual(env2.store.panelCollapsed, false);
    assert.ok(!env2.document.getElementById("aipm-usage-circle"), "circle removed on expand");
    assert.notStrictEqual(env2.document.getElementById("aipm-usage-panel").style.display, "none");
    // Re-collapse, then expand again via button cycle
    const collapseBtn2 = env2.document.getElementById("aipm-usage-panel").querySelectorAll("button").find((b) => b.textContent === "收合");
    collapseBtn2.click();
    assert.strictEqual(env2.store.panelCollapsed, true);

    // Hidden page skips auto refresh; foreground catches up once interval elapsed
    assert.ok(env2.intervals.length >= 1, "auto refresh interval registered");
    const tick = env2.intervals[env2.intervals.length - 1];
    env2.document.hidden = true;
    // Simulate time advance beyond 15 min
    env2.advanceTime(16 * 60000);
    tick();
    assert.strictEqual(env2.sentMessages.length, 0, "no trigger while hidden");
    env2.document.hidden = false;
    env2.triggerVisibility();
    assert.strictEqual(env2.sentMessages.length, 1, "catch-up trigger on foreground");
    assert.strictEqual(env2.sentMessages[0].type, "refresh-usage");
  });

  await test("popup element ids all present in popup.html", () => {
    const html = fs.readFileSync(path.join(EXT_DIR, "popup.html"), "utf8");
    const js = fs.readFileSync(path.join(EXT_DIR, "popup.js"), "utf8");
    const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
    const refs = new Set([
      ...[...js.matchAll(/\$\("([^"]+)"\)/g)].map((m) => m[1]),
      ...[...js.matchAll(/getElementById\("([^"]+)"\)/g)].map((m) => m[1])
    ]);
    const missing = [...refs].filter((id) => !ids.has(id));
    assert.deepStrictEqual(missing, []);
    assert.ok(refs.size > 50, "sanity: checked many ids");
  });

  await test("background publish-usage-page publishes latest usage html (no custom section, ttl 7, bypasses hourly throttle)", async () => {
    const requests = [];
    const bg = createBackgroundEnv({
      cloud: { aipm_id: "aipm_test", read_token: "rtok", write_token: "wtok" },
      publicUsername: "alice",
      usage: { provider: "Muse", plan: "pro", used_percent: 34, remaining_percent: 66, reset_at: "2026-12-30T00:00:00Z", fetched_at: "2026-12-23T08:00:00Z" },
      autoPublishUsage: true,
      lastAutoPublishAt: new Date().toISOString() // within 1 hour: must NOT block manual publish
    }, {
      realImportScripts: true,
      fetchImpl: async (url, init) => {
        requests.push({ url, init });
        return { ok: true, status: 200, json: async () => ({ url: "https://api.aipm.tw/p/alice-usage.html" }) };
      }
    });
    const res = await bg.send({ type: "publish-usage-page", source: "panel" });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(res)), { ok: true, url: "https://api.aipm.tw/p/alice-usage.html", usage_uploaded: true });
    assert.deepStrictEqual(requests.map((r) => r.url), ["https://api.aipm.tw/v1/usage", "https://api.aipm.tw/v1/pages"]);
    assert.strictEqual(requests[1].init.method, "POST");
    assert.strictEqual(requests[1].init.headers.authorization, "Bearer wtok");
    const body = JSON.parse(requests[1].init.body);
    assert.strictEqual(body.ttl_days, 7);
    assert.ok(body.title.includes("alice"));
    assert.ok(body.html.includes(">34<") || body.html.includes("34"));
    assert.ok(!body.html.includes('class="card custom-card"') && !body.html.includes("自訂區"), "custom section excluded");
  });

  await test("background publish-usage-page returns Chinese error messages when preconditions fail or backend rejects", async () => {
    const noCloudFetch = [];
    const bgNoCloud = createBackgroundEnv(
      { usage: { used_percent: 10, remaining_percent: 90 }, publicUsername: "alice" },
      { realImportScripts: true, fetchImpl: async (u) => { noCloudFetch.push(u); return { ok: true, json: async () => ({}) }; } }
    );
    const r1 = await bgNoCloud.send({ type: "publish-usage-page", source: "panel" });
    assert.strictEqual(r1.ok, false);
    assert.ok(r1.message.includes("尚未連接雲端"));
    assert.strictEqual(noCloudFetch.length, 0);

    const cloudSeed = { cloud: { aipm_id: "aipm_test", read_token: "rtok", write_token: "wtok" } };
    const bgNoUsage = createBackgroundEnv({ ...cloudSeed, publicUsername: "alice" }, { realImportScripts: true });
    const r2 = await bgNoUsage.send({ type: "publish-usage-page", source: "panel" });
    assert.strictEqual(r2.ok, false);
    assert.ok(r2.message.includes("沒有用量資料"));

    const bgNoUsername = createBackgroundEnv({ ...cloudSeed, usage: { used_percent: 10, remaining_percent: 90 } }, {
      realImportScripts: true,
      fetchImpl: async (url) => ({ ok: true, json: async () => (String(url).endsWith("/v1/username") ? {} : {}) })
    });
    const r3 = await bgNoUsername.send({ type: "publish-usage-page", source: "panel" });
    assert.strictEqual(r3.ok, false);
    assert.ok(r3.message.includes("尚未設定 username"));

    const bgBackendErr = createBackgroundEnv({ ...cloudSeed, publicUsername: "alice", usage: { used_percent: 10, remaining_percent: 90 } }, {
      realImportScripts: true,
      fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ message: "username 未綁定或頁面配額已滿" }) })
    });
    const r4 = await bgBackendErr.send({ type: "publish-usage-page", source: "panel" });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r4)), { ok: false, usage_uploaded: false, message: "username 未綁定或頁面配額已滿" });
  });

  await test("background publish-usage-page rejects concurrent publish with 發布中，請稍候 and recovers after finish", async () => {
    let releaseFetch = null;
    let pagesCalls = 0;
    const bg = createBackgroundEnv({
      cloud: { aipm_id: "aipm_test", read_token: "rtok", write_token: "wtok" },
      publicUsername: "alice",
      usage: { used_percent: 22, remaining_percent: 78 }
    }, {
      realImportScripts: true,
      fetchImpl: async (url) => {
        if (!String(url).endsWith("/v1/pages")) return { ok: true, status: 200, json: async () => ({ ok: true }) };
        pagesCalls++;
        await new Promise((resolve) => { releaseFetch = resolve; });
        return { ok: true, status: 200, json: async () => ({ url: "https://api.aipm.tw/p/once" }) };
      }
    });
    const p1 = bg.send({ type: "publish-usage-page", source: "panel" });
    await flushAsync(); // let first request reach mock fetch (still in flight)
    const r2 = await bg.send({ type: "publish-usage-page", source: "panel" });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r2)), { ok: false, message: "發布中，請稍候" });
    releaseFetch();
    const r1 = await p1;
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r1)), { ok: true, url: "https://api.aipm.tw/p/once", usage_uploaded: true });
    assert.strictEqual(pagesCalls, 1);

    // Flag cleared after completion: next publish can run
    const p3 = bg.send({ type: "publish-usage-page", source: "panel" });
    await flushAsync();
    releaseFetch();
    assert.strictEqual((await p3).ok, true);
    assert.strictEqual(pagesCalls, 2);
  });

  await test("panel has 更新用量到公開頁 button in action row; shows progress, link and restores after 2s; hidden in circle state", async () => {
    const env = createContentEnv({
      usage: { used_percent: 15, remaining_percent: 85 },
      panelCollapsed: false
    });
    const { document } = env;
    const row = document.getElementById("aipm-panel-actions");
    assert.ok(row, "action row exists");
    const rowLabels = row.querySelectorAll("button").map((b) => b.textContent);
    assert.ok(rowLabels.includes("填入輸入框") && rowLabels.includes("複製提示詞") && rowLabels.includes("更新用量到公開頁"));
    const btn = document.getElementById("aipm-publish-usage-btn");
    assert.ok(btn && btn.parentNode === row, "publish button sits in existing button row");
    const copyBtn = row.querySelectorAll("button").find((b) => b.textContent === "複製提示詞");
    assert.strictEqual(btn.style.cssText, copyBtn.style.cssText, "same button styling as other non-primary buttons");

    // Collapsed circle state: panel hidden, circle has no button
    document.getElementById("aipm-usage-panel").querySelectorAll("button").find((b) => b.textContent === "收合").click();
    const circle = document.getElementById("aipm-usage-circle");
    assert.ok(circle && document.getElementById("aipm-usage-panel").style.display === "none");
    assert.strictEqual(circle.querySelectorAll("button").length, 0);
    assert.ok(!circle.textContent.includes("更新用量到公開頁"));
    circle.click(); // expand again
    assert.notStrictEqual(document.getElementById("aipm-usage-panel").style.display, "none");

    // Success flow
    let releaseMsg = null;
    env.setSendMessageImpl((msg) => {
      assert.strictEqual(msg.type, "publish-usage-page");
      assert.strictEqual(msg.source, "panel");
      return new Promise((resolve) => { releaseMsg = resolve; });
    });
    document.getElementById("aipm-publish-usage-btn").click();
    assert.strictEqual(document.getElementById("aipm-publish-usage-btn").textContent, "發布中…");
    await flushAsync();
    releaseMsg({ ok: true, url: "https://api.aipm.tw/p/alice" });
    await flushAsync();
    const btnAfter = document.getElementById("aipm-publish-usage-btn");
    assert.strictEqual(btnAfter.textContent, "已更新 ✓");
    const link = document.getElementById("aipm-publish-usage-result").querySelector("a");
    assert.ok(link, "public link rendered");
    assert.strictEqual(link.getAttribute("href"), "https://api.aipm.tw/p/alice");
    assert.strictEqual(link.getAttribute("target"), "_blank");

    const timer = env.timeouts.find((t) => t.ms === 2000);
    assert.ok(timer, "2s restore timer registered");
    timer.fn();
    assert.strictEqual(document.getElementById("aipm-publish-usage-btn").textContent, "更新用量到公開頁");
    assert.strictEqual(env.sentMessages.filter((m) => m.type === "publish-usage-page").length, 1);
  });

  await test("panel publish button displays backend Chinese error messages verbatim", async () => {
    for (const message of [
      "尚未連接雲端，請先開啟擴充功能彈窗按「連接雲端」，再更新公開頁。",
      "尚未設定 username，請先在擴充功能彈窗設定公開頁 username（後端需要 username 才能產生公開連結）。",
      "目前沒有用量資料，請先按「立即抓取」取得用量後再更新公開頁。",
      "發布中，請稍候"
    ]) {
      const env = createContentEnv({ usage: { used_percent: 15 } });
      env.setSendMessageImpl(() => ({ ok: false, message }));
      env.document.getElementById("aipm-publish-usage-btn").click();
      await flushAsync();
      assert.strictEqual(env.document.getElementById("aipm-publish-usage-result").textContent, message);
      assert.strictEqual(env.document.getElementById("aipm-publish-usage-btn").textContent, "更新用量到公開頁");
    }
  });

  await test("panel publish uploads usage to DB before publishing page (mock /v1/usage then /v1/pages)", async () => {
    const calls = [];
    const bg = createBackgroundEnv({
      cloud: { aipm_id: "aipm_test", read_token: "rtok", write_token: "wtok" },
      publicUsername: "alice",
      usage: { provider: "Muse", plan: "pro", used_percent: 42, remaining_percent: 58, reset_at: "2026-12-30T00:00:00Z" }
    }, {
      realImportScripts: true,
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), method: init && init.method, body: init && init.body ? JSON.parse(init.body) : null });
        if (String(url).endsWith("/v1/usage")) return { ok: true, status: 200, json: async () => ({ ok: true }) };
        if (String(url).endsWith("/v1/pages")) return { ok: true, status: 200, json: async () => ({ url: "https://api.aipm.tw/p/alice-usage.html" }) };
        throw new Error("unexpected url " + url);
      }
    });
    const env = createContentEnv({ usage: { used_percent: 42 } });
    env.setSendMessageImpl((msg) => bg.send(msg));
    env.document.getElementById("aipm-publish-usage-btn").click();
    await new Promise((r) => setTimeout(r, 30));

    assert.deepStrictEqual(calls.map((c) => c.url), ["https://api.aipm.tw/v1/usage", "https://api.aipm.tw/v1/pages"]);
    assert.strictEqual(calls[0].method, "POST");
    assert.strictEqual(calls[0].body.used_percent, 42);
    assert.strictEqual(calls[0].body.remaining_percent, 58);
    assert.strictEqual(calls[1].method, "POST");

    assert.strictEqual(documentBtnText(env), "已更新 ✓");
    const resultText = env.document.getElementById("aipm-publish-usage-result").textContent;
    assert.ok(resultText.includes("已更新 ✓ 用量已寫入資料庫"), "shows DB written message: " + resultText);
    const link = env.document.getElementById("aipm-publish-usage-result").querySelector("a");
    assert.ok(link && link.getAttribute("href") === "https://api.aipm.tw/p/alice-usage.html", "public link rendered");
  });

  await test("publish-usage-page partial success when DB upload fails but publish succeeds (and panel shows message)", async () => {
    const calls = [];
    const bg = createBackgroundEnv({
      cloud: { aipm_id: "aipm_test", read_token: "rtok", write_token: "wtok" },
      publicUsername: "alice",
      usage: { used_percent: 30, remaining_percent: 70 }
    }, {
      realImportScripts: true,
      fetchImpl: async (url) => {
        calls.push(String(url));
        if (String(url).endsWith("/v1/usage")) {
          return { ok: false, status: 500, json: async () => ({ message: "D1 database unavailable" }) };
        }
        return { ok: true, status: 200, json: async () => ({ url: "https://api.aipm.tw/p/alice-usage.html" }) };
      }
    });
    const res = await bg.send({ type: "publish-usage-page", source: "panel" });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(res)), {
      ok: true,
      url: "https://api.aipm.tw/p/alice-usage.html",
      usage_uploaded: false,
      message: "公開頁已更新，但用量寫入資料庫失敗：D1 database unavailable"
    });
    assert.deepStrictEqual(calls, ["https://api.aipm.tw/v1/usage", "https://api.aipm.tw/v1/pages"]);

    const env = createContentEnv({ usage: { used_percent: 30 } });
    env.setSendMessageImpl(() => res);
    env.document.getElementById("aipm-publish-usage-btn").click();
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(env.document.getElementById("aipm-publish-usage-result").textContent.includes("公開頁已更新，但用量寫入資料庫失敗：D1 database unavailable"), true);
    assert.strictEqual(documentBtnText(env), "已更新 ✓");
  });

  await test("publish-usage-page returns ok:false and usage_uploaded:true when upload succeeds but publish fails", async () => {
    const calls = [];
    const bg = createBackgroundEnv({
      cloud: { aipm_id: "aipm_test", read_token: "rtok", write_token: "wtok" },
      publicUsername: "alice",
      usage: { used_percent: 55, remaining_percent: 45 }
    }, {
      realImportScripts: true,
      fetchImpl: async (url) => {
        calls.push(String(url));
        if (String(url).endsWith("/v1/usage")) return { ok: true, status: 200, json: async () => ({ ok: true }) };
        return { ok: false, status: 403, json: async () => ({ message: "頁面配額已滿" }) };
      }
    });
    const res = await bg.send({ type: "publish-usage-page", source: "panel" });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(res)), { ok: false, usage_uploaded: true, message: "頁面配額已滿" });
    assert.deepStrictEqual(calls, ["https://api.aipm.tw/v1/usage", "https://api.aipm.tw/v1/pages"]);
  });

  await test("auto publish uploads usage before page, and upload failure only warns without affecting publish or throttle", async () => {
    // Case A: cloud-sourced refresh auto-publishes page without re-uploading usage
    const okCalls = [];
    const bgOk = createBackgroundEnv({
      cloud: { aipm_id: "aipm_test", read_token: "rtok", write_token: "wtok" },
      publicUsername: "alice",
      autoPublishUsage: true
    }, {
      realImportScripts: true,
      fetchImpl: async (url) => {
        const u = String(url);
        okCalls.push(u);
        if (u.endsWith("/v1/usage/latest")) return { ok: true, status: 200, json: async () => ({ usage: { provider: "Muse", used_percent: 18, remaining_percent: 82, reset_at: "2026-12-30T00:00:00Z", recorded_at: "2026-12-23T10:00:00Z" } }) };
        return { ok: true, status: 200, json: async () => (u.endsWith("/v1/pages") ? { url: "https://api.aipm.tw/p/alice-usage.html" } : { ok: true }) };
      }
    });
    const r = await bgOk.send({ type: "refresh-usage", force: true });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(okCalls, ["https://api.aipm.tw/v1/usage/latest", "https://api.aipm.tw/v1/pages", "https://api.aipm.tw/v1/strings"]);
    assert.ok(bgOk.store.lastAutoPublishAt, "lastAutoPublishAt recorded");

    // Case B: upload fails -> still publishes, sets lastAutoPublishAt, warns, throttles next run
    const failCalls = [];
    const bgFail = createBackgroundEnv({
      cloud: { aipm_id: "aipm_test", read_token: "rtok", write_token: "wtok" },
      publicUsername: "alice",
      autoPublishUsage: true
    }, {
      realImportScripts: true,
      fetchImpl: async (url) => {
        const u = String(url);
        failCalls.push(u);
        if (u.endsWith("/v1/usage")) return { ok: false, status: 503, json: async () => ({ message: "DB down" }) };
        return { ok: true, status: 200, json: async () => ({ url: "https://api.aipm.tw/p/alice-usage.html" }) };
      }
    });
    const record = { provider: "Muse", used_percent: 25, remaining_percent: 75 };
    await bgFail.sandbox.maybeAutoPublishUsage(record);
    assert.deepStrictEqual(failCalls, ["https://api.aipm.tw/v1/usage", "https://api.aipm.tw/v1/pages"]);
    assert.ok(bgFail.store.lastAutoPublishAt, "throttle timestamp still updated on upload failure");
    assert.ok(bgFail.warnings.some((w) => w.includes("DB down")), "console.warn emitted for upload failure");

    await bgFail.sandbox.maybeAutoPublishUsage(record); // within 1 hour -> throttled
    assert.deepStrictEqual(failCalls, ["https://api.aipm.tw/v1/usage", "https://api.aipm.tw/v1/pages"]);
  });

  await test("upload-usage-db posts only /v1/usage (no /v1/pages, no username needed) and returns {ok:true}", async () => {
    const requests = [];
    const bg = createBackgroundEnv({
      cloud: { aipm_id: "aipm_test", read_token: "rtok", write_token: "wtok" },
      usage: { provider: "Muse", used_percent: 41, remaining_percent: 59, reset_at: "2026-12-30T00:00:00Z" }
    }, {
      realImportScripts: true,
      fetchImpl: async (url, init) => {
        requests.push({ url: String(url), init });
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
    });
    const res = await bg.send({ type: "upload-usage-db", source: "panel" });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(res)), { ok: true });
    assert.deepStrictEqual(requests.map((r) => r.url), ["https://api.aipm.tw/v1/usage"]);
    assert.strictEqual(requests[0].init.method, "POST");
    assert.strictEqual(requests[0].init.headers.authorization, "Bearer wtok");
    assert.deepStrictEqual(JSON.parse(requests[0].init.body), {
      provider: "Muse", used_percent: 41, remaining_percent: 59, reset_at: "2026-12-30T00:00:00Z"
    });
  });

  await test("upload-usage-db validates cloud connection and usage data without calling fetch", async () => {
    const calls = [];
    const bgNoCloud = createBackgroundEnv(
      { usage: { used_percent: 10, remaining_percent: 90 } },
      { realImportScripts: true, fetchImpl: async (u) => { calls.push(String(u)); return { ok: true, json: async () => ({}) }; } }
    );
    const r1 = await bgNoCloud.send({ type: "upload-usage-db", source: "panel" });
    assert.strictEqual(r1.ok, false);
    assert.ok(r1.message.includes("尚未連接雲端"), r1.message);

    const bgNoUsage = createBackgroundEnv(
      { cloud: { aipm_id: "aipm_test", read_token: "rtok", write_token: "wtok" } },
      { realImportScripts: true, fetchImpl: async (u) => { calls.push(String(u)); return { ok: true, json: async () => ({}) }; } }
    );
    const r2 = await bgNoUsage.send({ type: "upload-usage-db", source: "panel" });
    assert.strictEqual(r2.ok, false);
    assert.ok(r2.message.includes("沒有用量資料"), r2.message);
    assert.strictEqual(calls.length, 0, "no network requests on precondition failure");

    const bgBackendErr = createBackgroundEnv(
      { cloud: { aipm_id: "aipm_test", read_token: "rtok", write_token: "wtok" }, usage: { used_percent: 10, remaining_percent: 90 } },
      { realImportScripts: true, fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({ message: "寫入資料庫失敗" }) }) }
    );
    const r3 = await bgBackendErr.send({ type: "upload-usage-db", source: "panel" });
    assert.strictEqual(r3.ok, false);
    assert.ok(r3.message.includes("寫入資料庫失敗"), r3.message);
  });

  await test("upload-usage-db rejects concurrent upload with 上傳中，請稍候 and recovers after finish", async () => {
    let releaseFetch = null;
    let usageCalls = 0;
    const bg = createBackgroundEnv({
      cloud: { aipm_id: "aipm_test", read_token: "rtok", write_token: "wtok" },
      usage: { used_percent: 22, remaining_percent: 78 }
    }, {
      realImportScripts: true,
      fetchImpl: async (url) => {
        assert.ok(String(url).endsWith("/v1/usage"), "only /v1/usage called: " + url);
        usageCalls++;
        await new Promise((resolve) => { releaseFetch = resolve; });
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
    });
    const p1 = bg.send({ type: "upload-usage-db", source: "panel" });
    await flushAsync();
    const r2 = await bg.send({ type: "upload-usage-db", source: "panel" });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r2)), { ok: false, message: "上傳中，請稍候" });
    releaseFetch();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(await p1)), { ok: true });
    assert.strictEqual(usageCalls, 1);

    const p3 = bg.send({ type: "upload-usage-db", source: "panel" });
    await flushAsync();
    releaseFetch();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(await p3)), { ok: true });
    assert.strictEqual(usageCalls, 2);
  });

  await test("panel DB button sits next to publish button, shows progress/success (2s restore) and only hits /v1/usage", async () => {
    const env = createContentEnv({ usage: { used_percent: 33, remaining_percent: 67 }, panelCollapsed: false });
    const { document } = env;
    const row = document.getElementById("aipm-panel-actions");
    const rowLabels = row.querySelectorAll("button").map((b) => b.textContent);
    assert.ok(rowLabels.includes("用量更新到資料庫") && rowLabels.includes("更新用量到公開頁"));
    assert.ok(rowLabels.indexOf("用量更新到資料庫") < rowLabels.indexOf("更新用量到公開頁"));
    const dbBtn = document.getElementById("aipm-upload-usage-db-btn");
    assert.ok(dbBtn && dbBtn.parentNode === row);
    const copyBtn = row.querySelectorAll("button").find((b) => b.textContent === "複製提示詞");
    assert.strictEqual(dbBtn.style.cssText, copyBtn.style.cssText, "same button styling as publish button");

    // Wire panel to background with mocked fetch so we verify the full path.
    const calls = [];
    const bg = createBackgroundEnv({
      cloud: { aipm_id: "aipm_test", read_token: "rtok", write_token: "wtok" },
      usage: { provider: "Muse", used_percent: 33, remaining_percent: 67 }
    }, {
      realImportScripts: true,
      fetchImpl: async (url) => {
        calls.push(String(url));
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
    });
    env.setSendMessageImpl((msg) => bg.send(msg));
    dbBtn.click();
    assert.strictEqual(document.getElementById("aipm-upload-usage-db-btn").textContent, "上傳中…");
    await new Promise((r) => setTimeout(r, 30));
    assert.deepStrictEqual(calls, ["https://api.aipm.tw/v1/usage"], "never calls /v1/pages");
    assert.strictEqual(document.getElementById("aipm-upload-usage-db-btn").textContent, "已寫入資料庫 ✓");
    assert.strictEqual(document.getElementById("aipm-publish-usage-result").textContent, "已寫入資料庫 ✓");

    const timer = env.timeouts.find((t) => t.ms === 2000);
    assert.ok(timer, "2s restore timer registered");
    timer.fn();
    assert.strictEqual(document.getElementById("aipm-upload-usage-db-btn").textContent, "用量更新到資料庫");
    assert.deepStrictEqual(JSON.parse(JSON.stringify(env.sentMessages)), [{ type: "upload-usage-db", source: "panel" }]);
  });

  await test("panel DB button shows Chinese error and shares feedback area (last result wins)", async () => {
    const env = createContentEnv({ usage: { used_percent: 15 } });
    const document = env.document;
    let publishRes = { ok: false, message: "發布中，請稍候" };
    env.setSendMessageImpl((msg) => {
      if (msg.type === "upload-usage-db") return { ok: false, message: "尚未連接雲端，請先開啟擴充功能彈窗按「連接雲端」，再上傳用量到資料庫。" };
      return publishRes;
    });
    document.getElementById("aipm-upload-usage-db-btn").click();
    await flushAsync();
    const result = document.getElementById("aipm-publish-usage-result");
    assert.ok(result.textContent.includes("尚未連接雲端"), result.textContent);
    assert.strictEqual(document.getElementById("aipm-upload-usage-db-btn").textContent, "用量更新到資料庫");

    // Publish finishes later -> overwrites shared result area
    document.getElementById("aipm-publish-usage-btn").click();
    await flushAsync();
    assert.strictEqual(result.textContent, "發布中，請稍候");

    // DB finishes later -> overwrites shared result area again
    document.getElementById("aipm-upload-usage-db-btn").click();
    await flushAsync();
    assert.ok(result.textContent.includes("尚未連接雲端"), result.textContent);
  });

  await test("cloud pullLatestUsage normalizes row, derives remaining, null when empty, auth header", async () => {
    const sandbox = { console };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(fs.readFileSync(path.join(EXT_DIR, "cloud.js"), "utf8"), sandbox);
    const C = sandbox.AIPM_CLOUD;
    const seen = [];
    const fetchOk = async (url, init) => {
      seen.push({ url, init });
      return { ok: true, json: async () => ({ usage: { provider: "Muse", used_percent: 37, reset_at: "2027-01-04 00:00:00", recorded_at: "2026-12-30 08:00:00" } }) };
    };
    const rec = await C.pullLatestUsage(fetchOk, { read_token: "rtok" });
    assert.strictEqual(seen[0].url, "https://api.aipm.tw/v1/usage/latest");
    assert.strictEqual(seen[0].init.headers.authorization, "Bearer rtok");
    assert.strictEqual(rec.used_percent, 37);
    assert.strictEqual(rec.remaining_percent, 63);
    assert.strictEqual(rec.reset_at, "2027-01-04T00:00:00.000Z");
    assert.strictEqual(rec.source_updated_at, "2026-12-30T08:00:00.000Z");
    assert.strictEqual(rec.extra_tokens_remaining, null);
    assert.strictEqual(rec.source_type, "cloud");
    assert.ok(rec.fetched_at);

    const empty = await C.pullLatestUsage(async () => ({ ok: true, json: async () => ({ usage: null }) }), { read_token: "rtok" });
    assert.strictEqual(empty, null);
    await assert.rejects(() => C.pullLatestUsage(fetchOk, null), /尚未連接雲端/);
    await assert.rejects(
      () => C.pullLatestUsage(async () => ({ ok: false, status: 401, json: async () => ({ message: "unauthorized" }) }), { read_token: "bad" }),
      /unauthorized/
    );
  });

  await test("background refresh reads cloud latest when connected; skips when not connected; hackmd only on import", async () => {
    const calls = [];
    const bg = createBackgroundEnv({
      cloud: { aipm_id: "aipm_test", read_token: "rtok", write_token: "wtok" },
      hackmdUrl: "https://hackmd.io/@alice/quota",
      history: []
    }, {
      realImportScripts: true,
      fetchImpl: async (url, init) => {
        calls.push(String(url));
        if (String(url).endsWith("/v1/strings") && (!init || !init.method || init.method === "GET")) {
          return { ok: true, status: 200, json: async () => ({ strings: [{ key: "from-cloud", value: "hi", updated_at: "2026-12-30T08:00:00Z" }] }) };
        }
        if (String(url).includes("/v1/strings/")) return { ok: true, status: 200, json: async () => ({ ok: true }) };
        return { ok: true, status: 200, json: async () => ({ usage: { provider: "Muse", used_percent: 44, remaining_percent: 56, reset_at: "2027-01-04T00:00:00Z", recorded_at: "2026-12-30T08:00:00Z" } }) };
      }
    });
    const r = await bg.send({ type: "refresh-usage", force: true });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.record.used_percent, 44);
    assert.strictEqual(r.record.source_type, "cloud");
    assert.strictEqual(calls[0], "https://api.aipm.tw/v1/usage/latest");
    assert.ok(calls.includes("https://api.aipm.tw/v1/strings"), "strings pulled with usage refresh");
    assert.ok(calls.some((u) => u.includes("/v1/strings/from-cloud")), "merged strings pushed back");
    assert.strictEqual(r.stringsSync.ok, true);
    assert.ok(bg.store.strings.some((s) => s.key === "from-cloud"));
    assert.ok(bg.store.cloud.last_sync_at);
    assert.strictEqual(bg.store.usage.used_percent, 44);
    assert.strictEqual(bg.store.history.length, 1);
    assert.strictEqual(bg.store.lastFetchError, null);

    // Not connected + import disabled: no fetch, no error state
    let fetchCount = 0;
    const bgOff = createBackgroundEnv({ hackmdUrl: "https://hackmd.io/@alice/quota" }, {
      realImportScripts: true,
      fetchImpl: async () => { fetchCount++; return { ok: true, text: async () => "" }; }
    });
    const rOff = await bgOff.send({ type: "refresh-usage", force: true });
    assert.strictEqual(rOff.ok, false);
    assert.strictEqual(rOff.skipped, true);
    assert.strictEqual(fetchCount, 0);
    assert.ok(!bgOff.store.lastFetchError);

    // Explicit HackMD import still works via mode:"hackmd"
    const quotaMarkdown = "quota-json:start {\"plan\":\"pro\",\"updated_at\":\"2026-12-30T09:00:00Z\",\"weekly\":{\"used_percent\":20,\"remaining_percent\":80,\"reset_at\":\"2027-01-04T00:00:00Z\"}} quota-json:end";
    const bgImport = createBackgroundEnv({ hackmdUrl: "https://hackmd.io/@alice/quota" }, {
      realImportScripts: true,
      fetchImpl: async () => ({ ok: true, text: async () => quotaMarkdown })
    });
    const rImport = await bgImport.send({ type: "refresh-usage", force: true, mode: "hackmd" });
    assert.strictEqual(rImport.ok, true);
    assert.strictEqual(rImport.record.source_type, "hackmd");
    assert.strictEqual(rImport.record.used_percent, 20);
  });

  await test("cloud syncAll pulls usage, merges strings, pushes back in one call", async () => {
    const sandbox = { console };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(fs.readFileSync(path.join(EXT_DIR, "cloud.js"), "utf8"), sandbox);
    const C = sandbox.AIPM_CLOUD;
    const calls = [];
    const fetchMock = async (url, init) => {
      calls.push({ url: String(url), method: (init && init.method) || "GET" });
      if (String(url).endsWith("/v1/usage/latest")) return { ok: true, json: async () => ({ usage: { provider: "Muse", used_percent: 55, remaining_percent: 45, reset_at: "2027-01-04T00:00:00Z", recorded_at: "2026-12-30T08:00:00Z" } }) };
      if (String(url).endsWith("/v1/strings")) return { ok: true, json: async () => ({ strings: [
        { key: "shared", value: "cloud-newer", updated_at: "2026-12-30T09:00:00Z" },
        { key: "cloud-only", value: "c", updated_at: "2026-12-30T09:00:00Z" }
      ] }) };
      return { ok: true, json: async () => ({ ok: true }) };
    };
    const local = [
      { key: "shared", value: "local-older", updated_at: "2026-12-30T08:00:00Z" },
      { key: "local-only", value: "l", updated_at: "2026-12-30T08:00:00Z" }
    ];
    const result = await C.syncAll(fetchMock, { read_token: "r", write_token: "w" }, local);
    assert.strictEqual(result.usage.used_percent, 55);
    assert.strictEqual(result.strings.length, 3);
    assert.strictEqual(result.strings.find((s) => s.key === "shared").value, "cloud-newer");
    assert.strictEqual(result.pushed, 3);
    assert.deepStrictEqual(calls.slice(0, 2).map((c) => c.url), [
      "https://api.aipm.tw/v1/usage/latest",
      "https://api.aipm.tw/v1/strings"
    ]);
    assert.strictEqual(calls.filter((c) => c.method === "PUT").length, 3);
    await assert.rejects(() => C.syncAll(fetchMock, null, []), /尚未連接雲端/);
  });

  await test("popup has a single login entry and one sync button", () => {
    const html = fs.readFileSync(path.join(EXT_DIR, "popup.html"), "utf8");
    const js = fs.readFileSync(path.join(EXT_DIR, "popup.js"), "utf8");
    for (const id of ["guideGoogleLogin", "guideCloudConnect", "guideLoginCode", "guideExchange", "cloudSyncAll"]) {
      assert.ok(html.includes('id="' + id + '"'), id + " present");
    }
    for (const id of ["cloudConnect", "cloudSync", "cloudUsage", "cloudGoogleLogin", "cloudLoginCode", "cloudExchange"]) {
      assert.ok(!html.includes('id="' + id + '"'), id + " removed from html");
      assert.ok(!js.includes('$("' + id + '")'), id + " removed from js");
    }
    assert.ok(html.includes("立即同步（用量＋小本本）"));
    assert.ok(js.includes("syncAllNow"));
  });

  await test("shouldAdoptDetected guard rails", () => {
    const bg = createBackgroundEnv({}, { realImportScripts: true });
    const f = bg.sandbox.shouldAdoptDetected;
    const now = Date.parse("2026-12-31T00:24:00+08:00");
    const cur = { used_percent: 10, reset_at: "2027-01-01T07:57:00+08:00" };
    assert.strictEqual(f({ provider: "muse.ai", used_percent: 15 }, cur, now), true); // grew
    assert.strictEqual(f({ provider: "muse.ai", used_percent: 10 }, cur, now), false); // same
    assert.strictEqual(f({ provider: "muse.ai", used_percent: 5 }, cur, now), false); // smaller, reset future
    assert.strictEqual(f({ provider: "muse.ai", used_percent: 5 }, { used_percent: 90, reset_at: "2026-12-30T00:00:00+08:00" }, now), true); // reset passed
    assert.strictEqual(f({ provider: "chatgpt.com", used_percent: 50 }, cur, now), false); // other site
    assert.strictEqual(f({ provider: "muse.ai", used_percent: NaN }, cur, now), false);
    assert.strictEqual(f({ provider: "muse.ai", used_percent: -1 }, cur, now), false);
    assert.strictEqual(f({ provider: "muse.ai", used_percent: 101 }, cur, now), false);
    assert.strictEqual(f({ provider: "muse.ai", used_percent: 15 }, null, now), true); // no current
  });

  await test("detected usage auto-adopts: badge updates, record stored, pushed to cloud", async () => {
    const posts = [];
    const bg = createBackgroundEnv({
      cloud: { aipm_id: "aipm_test", read_token: "rtok", write_token: "wtok" },
      usage: { provider: "Muse", plan: "free", used_percent: 10, remaining_percent: 90, reset_at: "2099-01-01T07:57:00+08:00", source_type: "cloud", source_updated_at: "2026-12-30T10:16:00Z" },
      history: []
    }, { realImportScripts: true, fetchImpl: async (url, opts) => {
      posts.push({ url: String(url), method: (opts && opts.method) || "GET", body: opts && opts.body });
      return { ok: true, json: async () => ({ ok: true, strings: [] }), text: async () => "{}" };
    } });
    bg.triggerDetected({ provider: "muse.ai", used_percent: 15, detected_at: new Date().toISOString(), page: "https://muse.ai" });
    await flushAsync(); await flushAsync(); await flushAsync();
    assert.strictEqual(bg.store.usage.used_percent, 15);
    assert.strictEqual(bg.store.usage.remaining_percent, 85);
    assert.strictEqual(bg.store.usage.source_type, "detected");
    assert.strictEqual(bg.getBadgeText(), "15%");
    const usagePost = posts.find((p) => p.method === "POST" && p.url.includes("/v1/usage"));
    assert.ok(usagePost, "detected value written back to cloud");
    assert.strictEqual(JSON.parse(usagePost.body).used_percent, 15);
    // Smaller mis-scan in same window is ignored.
    bg.triggerDetected({ provider: "muse.ai", used_percent: 3, detected_at: new Date(Date.now() + 1000).toISOString(), page: "https://muse.ai" });
    await flushAsync(); await flushAsync();
    assert.strictEqual(bg.store.usage.used_percent, 15);
    assert.strictEqual(bg.getBadgeText(), "15%");
  });

  await test("cloud refresh does not revert newer detected value", async () => {
    const bg = createBackgroundEnv({
      cloud: { aipm_id: "aipm_test", read_token: "rtok", write_token: "wtok" },
      usage: { provider: "Muse", used_percent: 15, remaining_percent: 85, reset_at: "2099-01-01T07:57:00+08:00", source_type: "detected", source_updated_at: new Date().toISOString() },
      history: []
    }, { realImportScripts: true, fetchImpl: async (url) => {
      if (String(url).includes("/v1/usage/latest")) {
        return { ok: true, json: async () => ({ usage: { provider: "Muse", used_percent: 10, remaining_percent: 90, reset_at: "2099-01-01T07:57:00+08:00", recorded_at: "2026-12-30T10:16:00Z" } }), text: async () => "{}" };
      }
      return { ok: true, json: async () => ({ ok: true, strings: [] }), text: async () => "{}" };
    } });
    const res = await bg.send({ type: "refresh-usage", force: true });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.keptDetected, true);
    assert.strictEqual(bg.store.usage.used_percent, 15);
  });

  await test("manifest is v20261231.1, hackmd only optional permission", () => {
    const m = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
    assert.strictEqual(m.version, "2026.12.31.1");
    assert.strictEqual(m.version_name, "v20261231.1");
    assert.ok(!m.host_permissions.some((h) => h.includes("hackmd.io")));
    assert.deepStrictEqual(m.optional_host_permissions, ["https://hackmd.io/*"]);
    assert.ok(m.host_permissions.includes("https://api.aipm.tw/*"));
    assert.ok(!m.description.includes("HackMD"));
  });


  if (process.exitCode) {
    console.error("\nSome tests failed.");
    process.exit(1);
  }
  console.log("\nAll " + passed + " tests passed.");
  process.exit(0);
})();

function chromeEmit(env, changes) {
  // Trigger storage.onChanged listeners registered inside content VM by doing a storage.set round-trip of identical values
  // Simpler: store already mutated, call onChanged via a dedicated event.
  // In createContentEnv listeners are triggered by storage.local.set, so directly invoke a tiny set on an unused key
  // won't include our keys; instead call the listener through storage.local.set with same values:
  const out = {};
  for (const k of Object.keys(changes)) out[k] = env.store[k];
  // Use chrome storage local.set through the sandbox chrome object:
  env.sandbox.chrome.storage.local.set(out);
}
