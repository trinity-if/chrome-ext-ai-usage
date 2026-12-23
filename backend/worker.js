// AI Usage API — Cloudflare Worker + D1 (prototype)
async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "access-control-allow-origin": "*" } });
}
async function auth(request, env, kind) {
  const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const hash = await sha256(token);
  const row = await env.DB.prepare(
    "SELECT user_id FROM tokens WHERE token_hash=? AND kind=? AND revoked_at IS NULL"
  ).bind(hash, kind).first();
  return row ? row.user_id : null;
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === "OPTIONS") return new Response(null, { headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,content-type", "access-control-allow-methods": "GET,PUT,POST" } });
    if (path === "/v1/health") return json({ ok: true, service: "aipm-api" });
    if (path === "/v1/register" && request.method === "POST") {
      const museId = "muse_" + crypto.randomUUID();
      const read = "aipm_read_" + crypto.randomUUID().replace(/-/g, "");
      const write = "aipm_write_" + crypto.randomUUID().replace(/-/g, "");
      await env.DB.prepare("INSERT INTO users (id) VALUES (?)").bind(museId).run();
      await env.DB.prepare("INSERT INTO tokens (id,user_id,kind,token_hash) VALUES (?,?,?,?)")
        .bind(crypto.randomUUID(), museId, "read", await sha256(read)).run();
      await env.DB.prepare("INSERT INTO tokens (id,user_id,kind,token_hash) VALUES (?,?,?,?)")
        .bind(crypto.randomUUID(), museId, "write", await sha256(write)).run();
      return json({ muse_id: museId, read_token: read, write_token: write });
    }
    if (path === "/v1/strings" && request.method === "GET") {
      const uid = await auth(request, env, "read"); if (!uid) return json({ error: "unauthorized" }, 401);
      const { results } = await env.DB.prepare("SELECT key,value,updated_at FROM strings WHERE user_id=? ORDER BY updated_at DESC").bind(uid).all();
      return json({ strings: results });
    }
    const m = path.match(/^\/v1\/strings\/(.+)$/);
    if (m && request.method === "PUT") {
      const uid = await auth(request, env, "write"); if (!uid) return json({ error: "unauthorized" }, 401);
      const body = await request.json().catch(() => ({}));
      await env.DB.prepare(
        "INSERT INTO strings (id,user_id,key,value) VALUES (?,?,?,?) ON CONFLICT(user_id,key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')"
      ).bind(crypto.randomUUID(), uid, decodeURIComponent(m[1]), String(body.value ?? "")).run();
      return json({ ok: true });
    }
    if (path === "/v1/usage" && request.method === "POST") {
      const uid = await auth(request, env, "write"); if (!uid) return json({ error: "unauthorized" }, 401);
      const b = await request.json().catch(() => ({}));
      await env.DB.prepare("INSERT INTO usage_records (id,user_id,provider,used_percent,remaining_percent,reset_at) VALUES (?,?,?,?,?,?)")
        .bind(crypto.randomUUID(), uid, b.provider || "Muse", b.used_percent, b.remaining_percent, b.reset_at || null).run();
      return json({ ok: true });
    }
    if (path === "/v1/usage/latest" && request.method === "GET") {
      const uid = await auth(request, env, "read"); if (!uid) return json({ error: "unauthorized" }, 401);
      const row = await env.DB.prepare("SELECT * FROM usage_records WHERE user_id=? ORDER BY recorded_at DESC LIMIT 1").bind(uid).first();
      return json({ usage: row });
    }
    return json({ error: "not_found" }, 404);
  }
};
