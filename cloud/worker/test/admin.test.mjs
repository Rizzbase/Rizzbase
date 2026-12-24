import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";

function fakeEnv() {
  const users = [
    { id: "admin1", email: "paul@rizzbase.tech" },
    { id: "user1", email: "dev@example.com" },
  ];
  const sessions = [
    { id: "s1", user_id: "admin1", token_hash: null, revoked_at: null },
    { id: "s2", user_id: "user1", token_hash: null, revoked_at: null },
  ];
  const apps = [{
    id: "app1", name: "Ada", email: "ada@example.com", company: null,
    github: null, use_case: "Offline notes", reason: "Need sync",
    status: "pending", created_at: "2026-12-12", reviewed_at: null,
  }];
  const auditRows = [];
  async function hash(v) {
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  const DB = { prepare(sql) { const make = (args) => ({ bind: (...a) => make(a),
    async first() {
      if (sql.includes("AS verified_users")) return {
        users: 2, verified_users: 1, projects: 3, project_bytes: 100,
        objects: 2, object_bytes: 40, packs: 5, pack_bytes: 25,
        members: 4, active_keys: 2, active_sessions: 1,
        applications_pending: 1, applications_approved: 0,
        applications_rejected: 0, audit_events: auditRows.length,
      };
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
      if (sql.includes("AS project_count")) return { results: [{
        id: "user1", email: "dev@example.com", email_verified_at: "2026-12-12",
        created_at: "2026-12-12", project_count: 2, storage_bytes: 140,
        active_keys: 1, last_key_used_at: "2026-12-12",
      }] };
      if (sql.includes("owner_email")) return { results: [{
        id: "p1", name: "Notes", owner_email: "dev@example.com",
        size_bytes: 100, version: 3, created_at: "2026-12-12",
        updated_at: "2026-12-12", member_count: 2, object_count: 2,
        object_bytes: 40, pack_count: 5,
      }] };
      if (sql.includes("actor_email")) return { results: auditRows };
      if (sql.includes("FROM early_access_applications")) return { results: apps };
      return { results: [] };
    },
    async run() {
      if (sql.startsWith("UPDATE early_access_applications")) {
        const a = apps.find(x => x.id === args[2]); if (a) { a.status = args[0]; a.reviewed_at = "now"; }
      } else if (sql.startsWith("INSERT INTO audit_events")) {
        auditRows.push({
          id: args[0], project_id: args[1], action: args[3], detail: args[5],
          created_at: "2026-12-12", actor_email: "paul@rizzbase.tech",
          target_email: null, project_name: null,
        });
      }
      return { meta: { changes: 1 } };
    },
  }); return make([]); } };
  return { env: { DB, PROJECTS: { async get() { return null; } }, ENVIRONMENT: "test" }, auditRows };
}
function call(env, method, path, body, key) {
  return worker.fetch(new Request(`https://api.rizzbase.tech${path}`, {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { "content-type": "application/json", ...(key ? { "X-Api-Key": key } : {}) },
  }), env);
}

test("admin portal reads totals, users, projects and audit, non admin refused", async () => {
  const { env } = fakeEnv();
  for (const path of ["/admin/overview", "/admin/users", "/admin/projects", "/admin/audit"]) {
    assert.equal((await call(env, "GET", path, null, "rzb_sess_user")).status, 403, path);
    assert.equal((await call(env, "GET", path)).status, 401, path);
  }
  const overview = await (await call(env, "GET", "/admin/overview", null, "rzb_sess_admin")).json();
  assert.equal(overview.overview.users, 2);
  assert.equal(overview.overview.usage.storageBytes, 140);
  assert.equal(overview.overview.applications.pending, 1);
  const users = await (await call(env, "GET", "/admin/users", null, "rzb_sess_admin")).json();
  assert.equal(users.users[0].emailVerified, true);
  assert.equal(users.users[0].storageBytes, 140);
  const projects = await (await call(env, "GET", "/admin/projects", null, "rzb_sess_admin")).json();
  assert.equal(projects.projects[0].ownerEmail, "dev@example.com");
  assert.equal(projects.projects[0].packCount, 5);
});

test("reviewing an application writes an audit event the portal can read", async () => {
  const { env, auditRows } = fakeEnv();
  const reviewed = await (await call(env, "POST", "/admin/early-access/app1", { status: "rejected" }, "rzb_sess_admin")).json();
  assert.equal(reviewed.application.status, "rejected");
  assert.equal(auditRows.length, 1);
  assert.equal(auditRows[0].action, "early_access.rejected");
  assert.equal(auditRows[0].detail, "ada@example.com");
  const audit = await (await call(env, "GET", "/admin/audit", null, "rzb_sess_admin")).json();
  assert.equal(audit.events[0].action, "early_access.rejected");
  assert.equal(audit.events[0].actorEmail, "paul@rizzbase.tech");
});

test("admin needs a session, denied attempts audit, bursts rate limit", async () => {
  const { env, auditRows } = fakeEnv();
  // A plain API key never opens admin, even for the admin account:
  // the fake has no api_keys row, so auth itself refuses, and a key
  // that did authenticate would still fail the session check.
  assert.equal((await call(env, "GET", "/admin/overview", null, "rzb_some_api_key")).status, 401);
  assert.equal((await call(env, "GET", "/admin/overview", null, "rzb_sess_user")).status, 403);
  assert.equal(auditRows.at(-1).action, "admin.denied");
  const res = await call(env, "GET", "/admin/overview", null, "rzb_sess_admin");
  assert.equal(res.headers.get("cache-control"), "no-store");
  let limited = 0;
  for (let i = 0; i < 130; i++) {
    const r = await call(env, "GET", "/admin/overview", null, "rzb_sess_admin");
    if (r.status === 429) limited++;
  }
  assert.ok(limited > 0, "burst never hit the admin rate limit");
});
