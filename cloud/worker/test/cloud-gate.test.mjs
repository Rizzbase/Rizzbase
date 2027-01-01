import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";

// Before launch there is no public sign up. Approval creates the
// account on a temporary password, first sign in must change it, and
// the server gate refuses unapproved accounts and keys alike.

function fakeEnv() {
  const users = [{ id: "admin1", email: "paul@rizzbase.tech", password_hash: "x", must_change_password: 0, created_at: "2026-12-12" }];
  const keys = [];
  const sessions = [{ id: "s1", user_id: "admin1", token_hash: null, revoked_at: null }];
  const apps = [];
  async function hash(v) {
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  const DB = { prepare(sql) { const make = (args) => ({ bind: (...a) => make(a),
    async first() {
      if (sql.includes("FROM early_access_applications WHERE email")) {
        const app = apps.find(a => a.email === args[0]);
        if (!app) return null;
        if (sql.includes("status = 'approved'") && app.status !== "approved") return null;
        return app;
      }
      if (sql.includes("FROM early_access_applications WHERE id")) return apps.find(a => a.id === args[0]) ?? null;
      if (sql.includes("JOIN sessions")) {
        const u = users.find(x => x.id === args[0]);
        const sess = sessions.find(x => x.id === args[1] && x.user_id === args[0] && !x.revoked_at);
        return u && sess ? { email: u.email, email_verified_at: "2026-12-12", must_change_password: u.must_change_password, member_role: null } : null;
      }
      if (sql.includes("FROM admin_members")) return null;
      if (sql.includes("FROM users WHERE email")) return users.find(u => u.email === args[0]) ?? null;
      if (sql.includes("FROM users WHERE id")) return users.find(u => u.id === args[0]) ?? null;
      if (sql.includes("FROM sessions")) {
        for (const s of sessions) if (!s.token_hash && s.id === "s1") s.token_hash = await hash("rzb_sess_admin");
        return sessions.find(s => s.token_hash === args[0] && !s.revoked_at) ?? null;
      }
      if (sql.includes("FROM api_keys WHERE key_hash")) return keys.find(k => k.key_hash === args[0] && !k.revoked_at) ?? null;
      return null;
    },
    async all() { return { results: [] }; },
    async run() {
      if (sql.startsWith("INSERT INTO users") && sql.includes("must_change_password")) {
        users.push({ id: args[0], email: args[1], password_hash: args[2], email_verified_at: "now", must_change_password: 1, temp_password_expires_at: args[3], created_at: "2026-12-12" });
      } else if (sql.startsWith("INSERT INTO users")) {
        users.push({ id: args[0], email: args[1], password_hash: args[2], must_change_password: 0, created_at: "2026-12-12" });
      } else if (sql.startsWith("INSERT INTO api_keys")) {
        keys.push({ id: args[0], user_id: args[1], key_hash: args[2], name: args[3], revoked_at: null });
      } else if (sql.startsWith("INSERT INTO sessions")) {
        sessions.push({ id: args[0], user_id: args[1], token_hash: args[2], expires_at: args[3], revoked_at: null });
      } else if (sql.startsWith("INSERT INTO early_access_applications")) {
        apps.push({ id: args[0], name: args[1], email: args[2], company: args[3], github: args[4], use_case: args[5], reason: args[6], status: "pending", created_at: "2026-12-12", reviewed_at: null });
      } else if (sql.startsWith("UPDATE early_access_applications")) {
        const a = apps.find(x => x.id === args[2]); if (a) a.status = args[0];
      } else if (sql.startsWith("UPDATE users SET password_hash = ?, must_change_password = 0")) {
        const u = users.find(x => x.id === args[1]); if (u) { u.password_hash = args[0]; u.must_change_password = 0; u.temp_password_expires_at = null; }
      } else if (sql.startsWith("UPDATE sessions SET revoked_at")) {
        for (const row of sessions) if ((row.user_id === args[0] && row.id !== args[1]) || row.id === args[0]) row.revoked_at = "now";
      }
      return { meta: { changes: 1 } };
    },
  }); return make([]); } };
  return { env: { DB, PROJECTS: { async get() { return null; } }, ENVIRONMENT: "test" }, users, apps };
}

function call(env, method, path, body, key) {
  return worker.fetch(new Request(`https://api.rizzbase.tech${path}`, {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { "content-type": "application/json", ...(key ? { "X-Api-Key": key } : {}) },
  }), env);
}

test("gate: no public signup, approval issues temporary password, forced change", async () => {
  const { env, users, apps } = fakeEnv();

  // An account made before the gate, with a session and an API key.
  const pre = await (await call(env, "POST", "/auth/signup",
    { email: "mallory@example.com", password: "correct horse battery" })).json();
  assert.ok(pre.key.apiKey && pre.defaultKey.apiKey);

  env.ENVIRONMENT = "production";
  env.CLOUD_ACCESS_MODE = "early_access_only";

  // Public sign up is closed, even for an admin email.
  for (const email of ["new@example.com", "paul@rizzbase.tech"]) {
    const refused = await call(env, "POST", "/auth/signup",
      { email, password: "correct horse battery" });
    assert.equal(refused.status, 403);
    assert.equal((await refused.json()).error.code, "CLOUD_NOT_AVAILABLE");
  }
  assert.equal(users.filter(u => u.email === "new@example.com").length, 0);

  // The pre gate account cannot sign in, and neither its session nor
  // its API key reaches a cloud route.
  const loginRefused = await call(env, "POST", "/auth/login",
    { email: "mallory@example.com", password: "correct horse battery" });
  assert.equal(loginRefused.status, 403);
  assert.equal((await call(env, "GET", "/projects", null, pre.key.apiKey)).status, 403);
  assert.equal((await call(env, "GET", "/projects", null, pre.defaultKey.apiKey)).status, 403);

  // Apply, approve, and the account arrives on a temporary password.
  assert.equal((await call(env, "POST", "/early-access",
    { name: "Ada", email: "ada@example.com", useCase: "Notes", reason: "Sync" })).status, 201);
  const reviewed = await (await call(env, "POST", `/admin/early-access/${apps[0].id}`,
    { status: "approved" }, "rzb_sess_admin")).json();
  assert.equal(reviewed.application.status, "approved");
  assert.equal(reviewed.accountCreated, true);
  assert.match(reviewed.temporaryPassword, /^Rzb-/);

  // Even approved, sign up stays closed. The temporary password is
  // the only way in.
  assert.equal((await call(env, "POST", "/auth/signup",
    { email: "ada@example.com", password: "correct horse battery" })).status, 403);

  const login = await call(env, "POST", "/auth/login",
    { email: "ada@example.com", password: reviewed.temporaryPassword });
  assert.equal(login.status, 200);
  const loginBody = await login.json();
  assert.equal(loginBody.user.mustChangePassword, true);

  // Cloud routes refuse until the password changes.
  const blocked = await call(env, "GET", "/projects", null, loginBody.key.apiKey);
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).error.code, "PASSWORD_CHANGE_REQUIRED");

  const changed = await call(env, "POST", "/auth/change-password",
    { currentPassword: reviewed.temporaryPassword, newPassword: "my own long password" },
    loginBody.key.apiKey);
  assert.equal(changed.status, 200);
  assert.equal((await call(env, "GET", "/projects", null, loginBody.key.apiKey)).status, 200);

  // The temporary password is dead after the change.
  assert.equal((await call(env, "POST", "/auth/login",
    { email: "ada@example.com", password: reviewed.temporaryPassword })).status, 401);
});

test("open mode: free signup works and application intake stores no pending row", async () => {
  const { env, users, apps } = fakeEnv();
  env.ENVIRONMENT = "production";
  env.CLOUD_ACCESS_MODE = "open";

  const signup = await call(env, "POST", "/auth/signup",
    { email: "open@example.com", password: "correct horse battery" });
  assert.equal(signup.status, 201);
  const body = await signup.json();
  assert.ok(body.key.apiKey && body.defaultKey.apiKey);
  assert.equal(users.some(u => u.email === "open@example.com"), true);
  assert.equal((await call(env, "GET", "/projects", null, body.key.apiKey)).status, 200);

  const apply = await call(env, "POST", "/early-access",
    { name: "Old Link", email: "old@example.com", useCase: "Notes", reason: "Sync" });
  assert.equal(apply.status, 200);
  assert.equal((await apply.json()).status, "open");
  assert.equal(apps.length, 0);
});
