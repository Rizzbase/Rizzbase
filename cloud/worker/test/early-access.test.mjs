import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";

function fakeEnv() {
  const apps = [];
  const users = [{ id: "admin1", email: "paul@rizzbase.tech" }, { id: "user1", email: "dev@example.com" }];
  const sessions = [
    { id: "s1", user_id: "admin1", token_hash: null, revoked_at: null },
    { id: "s2", user_id: "user1", token_hash: null, revoked_at: null },
  ];
  async function hash(v) {
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  const DB = { prepare(sql) { const make = (args) => ({ bind: (...a) => make(a),
    async first() {
      if (sql.includes("FROM early_access_applications WHERE email")) return apps.find(a => a.email === args[0]) ?? null;
      if (sql.includes("FROM early_access_applications WHERE id")) return apps.find(a => a.id === args[0]) ?? null;
      if (sql.includes("JOIN sessions")) {
        const u = users.find(x => x.id === args[0]);
        const sess = sessions.find(x => x.id === args[1] && x.user_id === args[0] && !x.revoked_at);
        return u && sess ? { email: u.email, email_verified_at: "2026-12-12" } : null;
      }
      if (sql.includes("FROM users WHERE id")) return users.find(u => u.id === args[0]) ?? null;
      if (sql.includes("FROM sessions")) {
        for (const s of sessions) if (!s.token_hash) s.token_hash = await hash(s.id === "s1" ? "rzb_sess_admin" : "rzb_sess_user");
        return sessions.find(s => s.token_hash === args[0] && !s.revoked_at) ?? null;
      }
      return null;
    },
    async all() {
      if (sql.includes("FROM early_access_applications")) return { results: apps };
      return { results: [] };
    },
    async run() {
      if (sql.startsWith("INSERT INTO early_access_applications")) {
        apps.push({ id: args[0], name: args[1], email: args[2], company: args[3], github: args[4], use_case: args[5], reason: args[6], status: "pending", created_at: "2026-12-12", reviewed_at: null });
      } else if (sql.startsWith("UPDATE early_access_applications")) {
        const a = apps.find(x => x.id === args[2]); if (a) { a.status = args[0]; a.reviewed_at = "now"; }
      }
      return { meta: { changes: 1 } };
    },
  }); return make([]); } };
  return { env: { DB, PROJECTS: { async get() { return null; } }, ENVIRONMENT: "production", CLOUD_ACCESS_MODE: "early_access_only" }, apps };
}
function call(env, method, path, body, key) {
  return worker.fetch(new Request(`https://api.rizzbase.tech${path}`, {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { "content-type": "application/json", ...(key ? { "X-Api-Key": key } : {}) },
  }), env);
}

test("apply stores once, admin approves, non admin refused", async () => {
  const { env, apps } = fakeEnv();
  const body = { name: "Ada", email: "ada@example.com", useCase: "Offline notes", reason: "Need sync" };
  assert.equal((await call(env, "POST", "/early-access", body)).status, 201);
  const again = await (await call(env, "POST", "/early-access", body)).json();
  assert.equal(again.alreadyApplied, true);
  assert.equal(apps.length, 1);
  assert.equal((await call(env, "POST", "/early-access", { name: "X" })).status, 400);
  assert.equal((await call(env, "GET", "/admin/early-access", null, "rzb_sess_user")).status, 403);
  const list = await (await call(env, "GET", "/admin/early-access", null, "rzb_sess_admin")).json();
  assert.equal(list.applications.length, 1);
  const reviewed = await (await call(env, "POST", `/admin/early-access/${apps[0].id}`, { status: "approved" }, "rzb_sess_admin")).json();
  assert.equal(reviewed.application.status, "approved");
});
