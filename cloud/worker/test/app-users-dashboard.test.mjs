import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import worker from "../src/index.ts";
import {
  appUserProvider,
  cleanAppUserRole,
  cleanDisplayName,
  csvCell,
} from "../src/appAuth.ts";

const SESSION_KEY = `rzb_sess_${randomBytes(32).toString("hex")}`;
const ACCOUNT_KEY = `rzb_livekey_${randomBytes(32).toString("hex")}`;
const hash = async (value) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
const SESSION_HASH = await hash(SESSION_KEY);
const ACCOUNT_HASH = await hash(ACCOUNT_KEY);

function seedUser(overrides) {
  return {
    id: "au1", project_id: "p1", email: "ada@example.com",
    display_name: "Ada Lovelace", role: "admin",
    password_hash: "SECRET_HASH", status: "active", is_anonymous: 0,
    external_id: "ext-1", source: null, auth_provider: null,
    auth_subject: "SECRET_SUBJECT",
    created_at: "2026-12-27 10:00:00", updated_at: "2026-12-27 10:00:00",
    last_login_at: "2026-12-28 09:00:00",
    ...overrides,
  };
}

function fakeEnv() {
  const projects = new Map([
    ["p1", { id: "p1", user_id: "u1", name: "Journal", r2_key: "u1/p1.rizz", size_bytes: 2048, version: 7, organisation_id: null, created_at: "2026-12-01", updated_at: "2026-12-28" }],
    ["p2", { id: "p2", user_id: "u9", name: "Other", r2_key: "u9/p2.rizz", size_bytes: 0, version: 1, organisation_id: null, created_at: "2026-12-01", updated_at: "2026-12-28" }],
  ]);
  const appUsers = [
    seedUser({}),
    seedUser({
      id: "au2", email: "=bola@example.com", display_name: "Bola",
      role: "user", status: "disabled", auth_provider: "google",
      source: "google", created_at: "2026-12-26 10:00:00",
      last_login_at: null,
    }),
    seedUser({
      id: "au3", email: null, display_name: null, role: "user",
      is_anonymous: 1, created_at: "2026-12-25 10:00:00",
      last_login_at: null,
    }),
    seedUser({ id: "au9", project_id: "p2", email: "other@example.com" }),
  ];
  const appSessions = [
    { id: "s1", project_id: "p1", app_user_id: "au1", revoked_at: null },
    { id: "s2", project_id: "p1", app_user_id: "au1", revoked_at: "2026-12-28" },
  ];
  const authEvents = [
    { id: "e1", project_id: "p1", app_user_id: "au1", event: "login", provider: "email", detail: null, created_at: "2026-12-28 09:00:00" },
  ];
  const audits = [];

  const filtered = (sql, args) => {
    let rows = appUsers.filter((row) => row.project_id === args[0]);
    let i = 1;
    if (sql.includes("lower(COALESCE(u.email")) {
      const q = String(args[i]).replaceAll("%", "").toLowerCase();
      rows = rows.filter((row) =>
        [row.email, row.display_name, row.id].some((v) =>
          String(v ?? "").toLowerCase().includes(q)));
      i += 3;
    }
    if (sql.includes("u.status = ?")) { const v = args[i++]; rows = rows.filter((r) => r.status === v); }
    if (sql.includes("COALESCE(u.role")) { const v = args[i++]; rows = rows.filter((r) => (r.role ?? "user") === v); }
    if (sql.includes("u.auth_provider IS NULL")) {
      rows = rows.filter((r) => !r.auth_provider && !r.source && !r.is_anonymous);
    } else if (sql.includes("u.is_anonymous = 1")) {
      rows = rows.filter((r) => r.is_anonymous === 1);
    } else if (sql.includes("u.auth_provider = ?")) {
      rows = rows.filter((r) => r.auth_provider === args[i] || r.source === args[i]);
      i += 2;
    }
    return { rows, next: i };
  };

  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("FROM sessions")) {
                return args[0] === SESSION_HASH ? { id: "sess1", user_id: "u1" } : null;
              }
              if (sql.includes("FROM api_keys")) {
                return args[0] === ACCOUNT_HASH ? { id: "k1", user_id: "u1" } : null;
              }
              if (sql.includes("FROM projects WHERE id")) return projects.get(args[0]) ?? null;
              if (sql.includes("FROM project_members")) {
                return args[0] === "p2" && args[1] === "u1" ? { role: "editor" } : null;
              }
              if (sql.includes("FROM users WHERE id")) {
                return { email: "paul@rizzbase.tech", must_change_password: 0 };
              }
              if (sql.includes("COUNT(*) AS n FROM app_users u")) {
                return { n: filtered(sql, args).rows.length };
              }
              if (sql.includes("FROM app_users WHERE id = ?")) {
                return appUsers.find((r) => r.id === args[0] && r.project_id === args[1]) ?? null;
              }
              if (sql.includes("FROM app_users WHERE project_id") && sql.includes("SUM(CASE WHEN status")) {
                const rows = appUsers.filter((r) => r.project_id === args[0]);
                return {
                  total: rows.length,
                  active: rows.filter((r) => r.status === "active").length,
                  disabled: rows.filter((r) => r.status === "disabled").length,
                  invited: rows.filter((r) => r.status === "invited").length,
                  anonymous: rows.filter((r) => r.is_anonymous).length,
                  new7d: rows.length,
                };
              }
              if (sql.includes("COUNT(*) AS n FROM app_sessions")) {
                return { n: appSessions.filter((s) => !s.revoked_at).length };
              }
              if (sql.includes("FROM project_records")) return { n: 12, bytes: 4096 };
              if (sql.includes("FROM storage_objects")) return { n: 3, bytes: 1024 };
              if (sql.includes("FROM change_packs")) return { n: 5, latest: "2026-12-28 08:00:00" };
              if (sql.includes("FROM project_keys")) return { total: 2, active: 2, last_used: "2026-12-28 07:00:00" };
              if (sql.includes("FROM project_webhooks")) {
                return { total: 1, enabled: 1, last_attempt: "2026-12-28 06:00:00", last_success: "2026-12-28 06:00:00" };
              }
              if (sql.includes("FROM webhook_deliveries")) return { total: 4, failures: 1 };
              if (sql.includes("FROM domains")) return { total: 2, expiring: 1, next_expiry: "2027-01-10" };
              if (sql.includes("FROM billing_entitlements")) {
                return { plan_code: "pro_monthly", status: "active", current_period_end: "2027-01-28" };
              }
              return null;
            },
            async all() {
              if (sql.includes("FROM app_users u WHERE")) {
                const { rows, next } = filtered(sql, args);
                const limit = sql.includes("LIMIT 10000") ? 10000 : args[next];
                const offset = sql.includes("OFFSET") ? args[next + 1] : 0;
                return {
                  results: rows.slice(offset, offset + limit).map((row) => ({
                    ...row,
                    active_sessions: appSessions.filter(
                      (s) => s.app_user_id === row.id && !s.revoked_at).length,
                  })),
                };
              }
              if (sql.includes("FROM app_auth_events")) {
                return {
                  results: authEvents
                    .filter((e) => e.project_id === args[0])
                    .map((e) => ({
                      ...e,
                      email: appUsers.find((u) => u.id === e.app_user_id)?.email ?? null,
                    })),
                };
              }
              if (sql.includes("FROM audit_events")) {
                return { results: audits.map((a) => ({ action: a[3], detail: a[5], created_at: "2026-12-28" })) };
              }
              return { results: [] };
            },
            async run() {
              if (sql.startsWith("INSERT INTO audit_events")) audits.push(args);
              if (sql.startsWith("INSERT INTO app_auth_events")) {
                authEvents.push({
                  id: args[0], project_id: args[1], app_user_id: args[2],
                  event: args[3], provider: args[4], detail: args[5],
                  created_at: "2026-12-28 12:00:00",
                });
              }
              if (sql.startsWith("UPDATE app_users SET display_name")) {
                const user = appUsers.find((r) => r.id === args[2] && r.project_id === args[3]);
                if (user) { user.display_name = args[0]; user.role = args[1]; }
              }
              if (sql.startsWith("UPDATE app_users SET status")) {
                const user = appUsers.find((r) => r.id === args[1]);
                if (user) user.status = args[0];
              }
              if (sql.startsWith("UPDATE app_sessions SET revoked_at")) {
                for (const s of appSessions) {
                  if (s.app_user_id === args[0]) s.revoked_at = "2026-12-28";
                }
              }
              if (sql.startsWith("DELETE FROM app_users")) {
                const index = appUsers.findIndex((r) => r.id === args[0]);
                if (index >= 0) appUsers.splice(index, 1);
              }
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
  return { env: { DB, PROJECTS: {}, ENVIRONMENT: "test" }, appUsers, authEvents, audits };
}

function call(env, method, path, { key = SESSION_KEY, body } = {}) {
  return worker.fetch(
    new Request(`https://api.rizzbase.tech${path}`, {
      method,
      headers: {
        "X-Api-Key": key,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        "CF-Connecting-IP": "203.0.113.30",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    { waitUntil() {} }
  );
}

test("pure helpers keep safe fields plain", () => {
  assert.equal(cleanAppUserRole("admin"), "admin");
  assert.equal(cleanAppUserRole("owner"), null);
  assert.equal(cleanDisplayName("  Ada   Lovelace "), "Ada Lovelace");
  assert.equal(cleanDisplayName(""), null);
  assert.equal(appUserProvider({ auth_provider: "google" }), "google");
  assert.equal(appUserProvider({ is_anonymous: 1 }), "anonymous");
  assert.equal(appUserProvider({}), "email");
  assert.equal(csvCell("=SUM(A1)"), "\"'=SUM(A1)\"");
  assert.equal(csvCell('a"b'), '"a""b"');
});

test("owner lists safe fields with search, filters and summary", async () => {
  const { env } = fakeEnv();
  const all = await call(env, "GET", "/projects/p1/app-users");
  assert.equal(all.status, 200);
  const body = await all.json();
  assert.equal(body.total, 3);
  assert.equal(body.summary.active, 2);
  assert.equal(body.summary.disabled, 1);
  assert.equal(body.summary.activeSessions, 1);
  const ada = body.users.find((u) => u.id === "au1");
  assert.deepEqual(
    Object.keys(ada).sort(),
    ["activeSessions", "createdAt", "displayName", "email", "id",
     "isAnonymous", "lastLoginAt", "provider", "role", "status", "updatedAt"].sort()
  );
  assert.equal(ada.provider, "email");
  assert.equal(ada.activeSessions, 1);
  const text = JSON.stringify(body);
  assert.ok(!text.includes("SECRET_HASH"));
  assert.ok(!text.includes("SECRET_SUBJECT"));
  assert.ok(!text.includes("other@example.com"));

  const search = await (await call(env, "GET", "/projects/p1/app-users?q=bola")).json();
  assert.deepEqual(search.users.map((u) => u.id), ["au2"]);
  assert.equal(search.users[0].provider, "google");
  const filtered = await (await call(
    env, "GET", "/projects/p1/app-users?status=active&provider=anonymous")).json();
  assert.deepEqual(filtered.users.map((u) => u.id), ["au3"]);
  const paged = await (await call(env, "GET", "/projects/p1/app-users?limit=1&offset=1")).json();
  assert.equal(paged.users.length, 1);
  assert.equal(paged.total, 3);
});

test("export is audited csv with formula guard and safe fields", async () => {
  const { env, audits, authEvents } = fakeEnv();
  const response = await call(env, "GET", "/projects/p1/app-users/export.csv");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/csv/);
  const text = await response.text();
  assert.ok(text.startsWith('"id","email","display_name"'));
  assert.ok(text.includes("\"'=bola@example.com\""));
  assert.ok(!text.includes("SECRET_HASH"));
  assert.ok(!text.includes("SECRET_SUBJECT"));
  assert.ok(audits.some((row) => row.includes("app_user.export")));
  assert.ok(authEvents.some((row) => row.event === "export"));
});

test("update, disable, revoke and delete are audited and project scoped", async () => {
  const { env, audits, authEvents } = fakeEnv();
  const updated = await call(env, "PATCH", "/projects/p1/app-users/au2", {
    body: { displayName: "Bola B", role: "moderator" },
  });
  assert.equal(updated.status, 200);
  const user = (await updated.json()).user;
  assert.equal(user.displayName, "Bola B");
  assert.equal(user.role, "moderator");

  const badRole = await call(env, "PATCH", "/projects/p1/app-users/au2", {
    body: { role: "owner" },
  });
  assert.equal(badRole.status, 400);

  const cross = await call(env, "PATCH", "/projects/p1/app-users/au9", {
    body: { role: "admin" },
  });
  assert.equal(cross.status, 404);

  assert.equal((await call(env, "POST", "/projects/p1/app-users/au1/revoke-sessions", { body: {} })).status, 200);
  assert.equal((await call(env, "POST", "/projects/p1/app-users/au1/disable", { body: {} })).status, 200);
  assert.equal((await call(env, "DELETE", "/projects/p1/app-users/au3")).status, 200);
  for (const action of ["app_user.update", "app_user.revoke_sessions", "app_user.disabled", "app_user.delete"]) {
    assert.ok(audits.some((row) => row.includes(action)), action);
  }
  for (const event of ["updated", "sessions_revoked", "disabled", "deleted"]) {
    assert.ok(authEvents.some((row) => row.event === event), event);
  }
});

test("auth events and project health aggregate without secrets", async () => {
  const { env } = fakeEnv();
  const events = await (await call(env, "GET", "/projects/p1/app-users/auth-events")).json();
  assert.equal(events.events[0].event, "login");
  assert.equal(events.events[0].email, "ada@example.com");

  const health = await call(env, "GET", "/projects/p1/health");
  assert.equal(health.status, 200);
  const body = await health.json();
  assert.equal(body.users.total, 3);
  assert.equal(body.usage.records, 12);
  assert.equal(body.keys.active, 2);
  assert.equal(body.webhooks.failures7d, 1);
  assert.equal(body.domains.expiring30d, 1);
  assert.equal(body.billing.planCode, "pro_monthly");
  assert.equal(body.backups.packCount, 5);
  assert.ok(!JSON.stringify(body).includes("SECRET"));
});

test("editor and account key cannot read app user emails", async () => {
  const { env } = fakeEnv();
  const editor = await call(env, "GET", "/projects/p2/app-users");
  assert.equal(editor.status, 403);
  const accountKey = await call(env, "GET", "/projects/p1/app-users", { key: ACCOUNT_KEY });
  assert.equal(accountKey.status, 403);
  const accountExport = await call(env, "GET", "/projects/p1/app-users/export.csv", { key: ACCOUNT_KEY });
  assert.equal(accountExport.status, 403);
});
