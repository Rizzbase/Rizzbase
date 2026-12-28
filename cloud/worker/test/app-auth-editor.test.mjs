import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import worker from "../src/index.ts";

// Management actions need a dashboard session, not an account key.
const ACCOUNT_KEY = `rzb_sess_${randomBytes(32).toString("hex")}`;
const hash = async (value) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
const ACCOUNT_HASH = await hash(ACCOUNT_KEY);
const sealed = JSON.stringify({
  v: 1,
  alg: "AES-256-GCM",
  kdf: "PBKDF2-SHA-256",
  iterations: 600000,
  salt: Buffer.alloc(16, 1).toString("base64"),
  iv: Buffer.alloc(12, 2).toString("base64"),
  ciphertext: Buffer.alloc(48, 3).toString("base64"),
});

function fakeEnv() {
  const projects = new Map([
    ["p1", { id: "p1", user_id: "u1", name: "Journal", r2_key: "u1/p1/journal.rizz", size_bytes: 0, version: 1, created_at: "2026-12-17", updated_at: "2026-12-17" }],
  ]);
  const keys = [];
  const records = [];
  const appUsers = [];
  const appSessions = [];
  const appTokens = [];
  const presets = new Map();
  const savedQueries = [];
  const rates = new Map();
  const audits = [];

  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("FROM app_sessions s")) {
                const session = appSessions.find((row) => row.token_hash === args[0] && !row.revoked_at);
                if (!session) return null;
                const user = appUsers.find((row) => row.id === session.app_user_id && row.status === "active");
                if (!user) return null;
                return {
                  session_id: session.id,
                  project_id: session.project_id,
                  app_user_id: session.app_user_id,
                  owner_user_id: "u1",
                };
              }
              if (sql.includes("FROM project_keys WHERE key_hash")) {
                return keys.find((key) => key.key_hash === args[0] && !key.revoked_at) ?? null;
              }
              if (sql.includes("FROM sessions")) {
                return args[0] === ACCOUNT_HASH ? { id: "sess-account", user_id: "u1" } : null;
              }
              if (sql.includes("FROM api_keys")) {
                return args[0] === ACCOUNT_HASH ? { id: "account", user_id: "u1" } : null;
              }
              if (sql.includes("FROM projects WHERE id")) return projects.get(args[0]) ?? null;
              if (sql.includes("FROM project_members")) return null;
              if (sql.includes("FROM project_rule_presets")) {
                const preset = presets.get(args[0]);
                return preset ? { preset } : null;
              }
              if (sql.includes("FROM project_keys WHERE id = ?")) {
                return keys.find((key) => key.id === args[0]) ?? null;
              }
              if (sql.includes("FROM app_users WHERE id = ? AND project_id")) {
                return appUsers.find((row) => row.id === args[0] && row.project_id === args[1]) ?? null;
              }
              if (sql.includes("FROM app_users WHERE project_id = ? AND source")) {
                return appUsers.find((row) => row.project_id === args[0] && row.source === args[1] && row.external_id === args[2]) ?? null;
              }
              if (sql.includes("FROM app_users WHERE project_id = ? AND email")) {
                return appUsers.find((row) => row.project_id === args[0] && row.email === args[1] && row.id !== args[2]) ?? null;
              }
              if (sql.includes("SELECT id FROM app_users")) {
                const user = appUsers.find((row) => row.project_id === args[0] && row.email === args[1]);
                return user ? { id: user.id } : null;
              }
              if (sql.includes("FROM app_auth_tokens")) {
                return appTokens.find((row) => row.project_id === args[0] && row.token_hash === args[1] && !row.used_at) ?? null;
              }
              if (sql.includes("FROM editor_saved_queries WHERE id")) {
                return savedQueries.find((row) => row.id === args[0]) ?? null;
              }
              if (sql.includes("FROM project_records WHERE id")) {
                return records.find((record) => record.id === args[0]) ?? null;
              }
              if (sql.includes("FROM project_records WHERE project_id")) {
                return records.find((record) =>
                  record.project_id === args[0] &&
                  record.collection === args[1] &&
                  record.record_id === args[2]
                ) ?? null;
              }
              if (sql.includes("FROM direct_rate_limits")) {
                return { request_count: rates.get(`${args[0]}:${args[1]}`) ?? 0 };
              }
              if (sql.includes("SUM(size_bytes)") || sql.includes("SUM(r.size_bytes)")) return { total: 0 };
              if (sql.includes("FROM users WHERE id")) {
                return { email: "paul@rizzbase.tech", must_change_password: 0 };
              }
              return null;
            },
            async all() {
              if (sql.includes("GROUP BY collection")) {
                const byName = new Map();
                for (const record of records.filter((row) => row.project_id === args[0])) {
                  const current = byName.get(record.collection) ?? {
                    name: record.collection,
                    record_count: 0,
                    size_bytes: 0,
                    updated_at: record.updated_at,
                  };
                  current.record_count += 1;
                  current.size_bytes += record.size_bytes;
                  byName.set(record.collection, current);
                }
                return { results: [...byName.values()] };
              }
              if (sql.includes("FROM app_users WHERE project_id")) {
                return { results: appUsers.filter((row) => row.project_id === args[0]) };
              }
              if (sql.includes("FROM editor_saved_queries")) {
                return { results: savedQueries.filter((row) => row.project_id === args[0] && row.user_id === args[1]) };
              }
              if (sql.includes("FROM project_records WHERE project_id")) {
                const ownOnly = sql.includes("owner_app_user_id = ?");
                const limit = ownOnly ? args[3] : args[2];
                return {
                  results: records
                    .filter((record) =>
                      record.project_id === args[0] &&
                      record.collection === args[1] &&
                      (!ownOnly || record.owner_app_user_id === args[2])
                    )
                    .slice(0, limit),
                };
              }
              return { results: [] };
            },
            async run() {
              if (sql.startsWith("INSERT INTO project_keys")) {
                const [id, user_id, project_id, name, key_type, key_hash, key_prefix, scopes, allowed_origins, expires_at, rotated_from] = args;
                keys.push({ id, user_id, project_id, name, key_type, key_hash, key_prefix, scopes, allowed_origins, expires_at, rotated_from, revoked_at: null, created_at: "2026-12-17" });
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("INSERT INTO app_users") && sql.includes("external_id, source")) {
                const [id, project_id, email, display_name, role, external_id, source] = args;
                appUsers.push({ id, project_id, email, display_name, role, password_hash: null, status: "invited", is_anonymous: 0, external_id, source, auth_provider: null, created_at: "2026-12-17", updated_at: "2026-12-17", last_login_at: null });
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("INSERT INTO app_users")) {
                const [id, project_id, email, display_name, password_hash] = sql.includes("display_name")
                  ? args
                  : [args[0], args[1], args[2], null, args[3]];
                appUsers.push({
                  id,
                  project_id,
                  email: email ?? null,
                  display_name: display_name ?? null,
                  role: "user",
                  auth_provider: null,
                  password_hash: password_hash ?? null,
                  status: "active",
                  is_anonymous: sql.includes("'active', 1") ? 1 : 0,
                  external_id: null,
                  source: null,
                  created_at: "2026-12-17",
                  updated_at: "2026-12-17",
                  last_login_at: null,
                });
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("INSERT INTO app_sessions")) {
                const [id, project_id, app_user_id, token_hash, expires_at] = args;
                appSessions.push({ id, project_id, app_user_id, token_hash, expires_at, revoked_at: null });
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("INSERT INTO app_auth_tokens")) {
                const [id, project_id, app_user_id, token_hash, expires_at] = args;
                appTokens.push({ id, project_id, app_user_id, token_hash, expires_at, used_at: null });
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("INSERT INTO project_rule_presets")) {
                presets.set(args[0], args[1]);
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("INSERT INTO editor_saved_queries")) {
                const [id, user_id, project_id, name, query] = args;
                savedQueries.push({ id, user_id, project_id, name, query, created_at: "2026-12-17", updated_at: "2026-12-17" });
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("INSERT INTO direct_rate_limits")) {
                const bucket = `${args[0]}:${args[1]}`;
                rates.set(bucket, (rates.get(bucket) ?? 0) + 1);
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("INSERT INTO project_records")) {
                const [id, project_id, collection, record_id, sealedValue, size_bytes, created_by_key_id, owner_app_user_id] = args;
                if (records.some((record) => record.project_id === project_id && record.collection === collection && record.record_id === record_id)) {
                  throw new Error("unique");
                }
                records.push({ id, project_id, collection, record_id, sealed: sealedValue, size_bytes, created_by_key_id, owner_app_user_id, version: 1, created_at: "2026-12-17", updated_at: "2026-12-17" });
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("UPDATE project_records SET sealed")) {
                const record = records.find((item) => item.id === args[2] && item.version === args[3]);
                if (!record) return { meta: { changes: 0 } };
                record.sealed = args[0];
                record.size_bytes = args[1];
                record.version += 1;
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("UPDATE project_records SET owner_app_user_id")) {
                for (const record of records) {
                  if (record.owner_app_user_id === args[0]) record.owner_app_user_id = null;
                }
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("DELETE FROM project_records")) {
                const index = records.findIndex((record) => record.project_id === args[0] && record.collection === args[1] && record.record_id === args[2]);
                if (index < 0) return { meta: { changes: 0 } };
                records.splice(index, 1);
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("UPDATE app_users SET email")) {
                const user = appUsers.find((row) => row.id === args[3]);
                user.email = args[0];
                user.display_name = args[1] ?? user.display_name;
                user.password_hash = args[2];
                user.is_anonymous = 0;
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("UPDATE app_users SET password_hash")) {
                const user = appUsers.find((row) => row.id === args[1]);
                user.password_hash = args[0];
                user.status = "active";
                user.is_anonymous = 0;
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("UPDATE app_users SET status")) {
                const user = appUsers.find((row) => row.id === args[1]);
                user.status = args[0];
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("UPDATE app_users SET last_login_at")) return { meta: { changes: 1 } };
              if (sql.startsWith("UPDATE app_sessions SET revoked_at") && sql.includes("WHERE id")) {
                const session = appSessions.find((row) => row.id === args[0]);
                if (session) session.revoked_at = "2026-12-17";
                return { meta: { changes: session ? 1 : 0 } };
              }
              if (sql.startsWith("UPDATE app_sessions SET revoked_at")) {
                for (const session of appSessions) {
                  if (session.app_user_id === args[0]) session.revoked_at = "2026-12-17";
                }
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("UPDATE app_sessions SET last_seen_at")) return { meta: { changes: 1 } };
              if (sql.startsWith("UPDATE app_auth_tokens SET used_at")) {
                const token = appTokens.find((row) => row.id === args[0]);
                if (token) token.used_at = "2026-12-17";
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("DELETE FROM app_sessions")) {
                for (let i = appSessions.length - 1; i >= 0; i--) {
                  if (appSessions[i].app_user_id === args[0]) appSessions.splice(i, 1);
                }
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("DELETE FROM app_auth_tokens")) return { meta: { changes: 1 } };
              if (sql.startsWith("DELETE FROM app_users")) {
                const index = appUsers.findIndex((row) => row.id === args[0]);
                if (index >= 0) appUsers.splice(index, 1);
                return { meta: { changes: index >= 0 ? 1 : 0 } };
              }
              if (sql.startsWith("DELETE FROM editor_saved_queries")) {
                const index = savedQueries.findIndex((row) => row.id === args[0] && row.project_id === args[1] && row.user_id === args[2]);
                if (index < 0) return { meta: { changes: 0 } };
                savedQueries.splice(index, 1);
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("INSERT INTO audit_events")) {
                audits.push(args);
                return { meta: { changes: 1 } };
              }
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
  return { env: { DB, PROJECTS: {}, ENVIRONMENT: "test" }, appUsers, records, audits };
}

function call(env, method, path, { key = ACCOUNT_KEY, body, origin } = {}) {
  return worker.fetch(
    new Request(`https://api.rizzbase.tech${path}`, {
      method,
      headers: {
        "X-Api-Key": key,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(origin ? { Origin: origin } : {}),
        "CF-Connecting-IP": "203.0.113.20",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    { waitUntil() {} }
  );
}

async function publishableKey(env) {
  const created = await call(env, "POST", "/projects/p1/keys", {
    body: { name: "Journal browser", type: "publishable", allowedOrigins: ["https://journal.example.com"] },
  });
  assert.equal(created.status, 201);
  return (await created.json()).key.apiKey;
}

test("app users own sealed records and cannot read another user records", async () => {
  const { env, records, audits } = fakeEnv();
  const key = await publishableKey(env);
  const origin = "https://journal.example.com";
  const ada = await call(env, "POST", "/projects/p1/app-auth/signup", {
    key,
    origin,
    body: { email: "ada@example.com", password: "correct horse battery" },
  });
  assert.equal(ada.status, 201);
  const adaBody = await ada.json();
  assert.match(adaBody.session.token, /^rzb_app_/);
  const bola = await call(env, "POST", "/projects/p1/app-auth/signup", {
    key,
    origin,
    body: { email: "bola@example.com", password: "correct horse battery" },
  });
  const bolaBody = await bola.json();

  for (const [session, id] of [[adaBody.session.token, "ada-note"], [bolaBody.session.token, "bola-note"]]) {
    const put = await call(env, "PUT", `/projects/p1/collections/notes/records/${id}`, {
      key: session,
      origin,
      body: { sealed },
    });
    assert.equal(put.status, 201);
  }
  assert.equal(records[0].owner_app_user_id, adaBody.user.id);

  const adaList = await call(env, "GET", "/projects/p1/collections/notes/records", {
    key: adaBody.session.token,
    origin,
  });
  assert.equal(adaList.status, 200);
  assert.deepEqual((await adaList.json()).records.map((row) => row.id), ["ada-note"]);

  const other = await call(env, "GET", "/projects/p1/collections/notes/records/bola-note", {
    key: adaBody.session.token,
    origin,
  });
  assert.equal(other.status, 404);

  const publicWrite = await call(env, "POST", "/projects/p1/collections/waitlist/records", {
    key,
    origin,
    body: { id: "lead", sealed },
  });
  assert.equal(publicWrite.status, 201);

  const collections = await call(env, "GET", "/projects/p1/collections");
  assert.equal(collections.status, 200);
  assert.deepEqual(
    (await collections.json()).collections.map((row) => [row.name, row.recordCount]),
    [["notes", 2], ["waitlist", 1]]
  );

  const saved = await call(env, "POST", "/projects/p1/editor/saved-queries", {
    body: { name: "Notes", query: "from notes limit 25" },
  });
  assert.equal(saved.status, 201);
  const auditCall = await call(env, "POST", "/projects/p1/editor/audit", {
    body: { collection: "notes", action: "query", resultCount: 2 },
  });
  assert.equal(auditCall.status, 200);
  assert.ok(audits.some((row) => row.includes("editor.query")));
});

test("rule presets change publishable and shared workspace access", async () => {
  const { env } = fakeEnv();
  const key = await publishableKey(env);
  const origin = "https://journal.example.com";
  const first = await (await call(env, "POST", "/projects/p1/app-auth/signup", {
    key, origin, body: { email: "first@example.com", password: "correct horse battery" },
  })).json();
  const second = await (await call(env, "POST", "/projects/p1/app-auth/signup", {
    key, origin, body: { email: "second@example.com", password: "correct horse battery" },
  })).json();
  await call(env, "PUT", "/projects/p1/collections/notes/records/shared", {
    key: first.session.token, origin, body: { sealed },
  });

  const privatePreset = await call(env, "PUT", "/projects/p1/rules", {
    body: { preset: "private" },
  });
  assert.equal(privatePreset.status, 200);
  const blockedPublic = await call(env, "POST", "/projects/p1/collections/waitlist/records", {
    key, origin, body: { id: "lead", sealed },
  });
  assert.equal(blockedPublic.status, 403);
  assert.equal((await blockedPublic.json()).error.code, "RULE_DENIED");

  const simulation = await call(env, "POST", "/projects/p1/rules/simulate", {
    body: { preset: "private", actor: "publishable", action: "create", ownsRecord: false },
  });
  assert.equal((await simulation.json()).allowed, false);

  await call(env, "PUT", "/projects/p1/rules", { body: { preset: "shared_workspace" } });
  const sharedRead = await call(env, "GET", "/projects/p1/collections/notes/records/shared", {
    key: second.session.token, origin,
  });
  assert.equal(sharedRead.status, 200);
  const sharedDelete = await call(env, "DELETE", "/projects/p1/collections/notes/records/shared", {
    key: second.session.token, origin,
  });
  assert.equal(sharedDelete.status, 404);

  await call(env, "PUT", "/projects/p1/rules", { body: { preset: "admin_only" } });
  const adminOnly = await call(env, "GET", "/projects/p1/collections/notes/records", {
    key: first.session.token, origin,
  });
  assert.equal(adminOnly.status, 403);
});

test("anonymous upgrade, migration import, reset and disable work", async () => {
  const { env, appUsers } = fakeEnv();
  const key = await publishableKey(env);
  const origin = "https://journal.example.com";
  const guest = await (await call(env, "POST", "/projects/p1/app-auth/anonymous", {
    key, origin, body: {},
  })).json();
  assert.equal(guest.user.isAnonymous, true);
  const upgraded = await call(env, "POST", "/projects/p1/app-auth/upgrade", {
    key: guest.session.token,
    origin,
    body: { email: "guest@example.com", password: "correct horse battery" },
  });
  assert.equal(upgraded.status, 200);
  assert.equal((await upgraded.json()).user.isAnonymous, false);

  const imported = await call(env, "POST", "/projects/p1/app-users/import", {
    body: {
      source: "supabase",
      users: [
        { externalId: "old-ada", email: "old-ada@example.com" },
        { externalId: "old-bola", email: "old-bola@example.com" },
      ],
    },
  });
  assert.equal(imported.status, 200);
  const importedBody = await imported.json();
  assert.equal(importedBody.created, 2);
  assert.equal(appUsers.find((row) => row.external_id === "old-ada").password_hash, null);

  const again = await call(env, "POST", "/projects/p1/app-users/import", {
    body: { source: "supabase", users: [{ externalId: "old-ada", email: "old-ada@example.com" }] },
  });
  assert.equal((await again.json()).existing, 1);

  const appUserId = importedBody.mapping[0].appUserId;
  const reset = await call(env, "POST", `/projects/p1/app-users/${appUserId}/reset-token`, { body: {} });
  assert.equal(reset.status, 201);
  const resetBody = await reset.json();
  const resetDone = await call(env, "POST", "/projects/p1/app-auth/password-reset", {
    key,
    origin,
    body: { token: resetBody.token, password: "new correct horse battery" },
  });
  assert.equal(resetDone.status, 200);
  const session = (await resetDone.json()).session.token;
  const me = await call(env, "GET", "/projects/p1/app-auth/me", { key: session, origin });
  assert.equal(me.status, 200);

  const disabled = await call(env, "POST", `/projects/p1/app-users/${appUserId}/disable`, { body: {} });
  assert.equal(disabled.status, 200);
  const afterDisable = await call(env, "GET", "/projects/p1/app-auth/me", { key: session, origin });
  assert.equal(afterDisable.status, 401);
});
