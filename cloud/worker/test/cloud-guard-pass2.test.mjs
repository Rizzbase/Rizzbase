import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";

// Regression tests for the 31 December 2026 cloud guard pass: scoped
// credentials on the live route, rate bucket window units, single use
// auth tokens, reset revoking passports, app auth login limits, API
// security headers and malformed session cookies.

async function hash(value) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

const OWNER_SESSION = "rzb_sess_" + "aa".repeat(32);
const MACHINE_KEY = "rzb_m2m_" + "cc".repeat(32);
const PUBLISHABLE_KEY = "rzb_pk_" + "dd".repeat(32);

async function fakeEnv() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../../schema.sql", import.meta.url), "utf8"));
  sqlite.prepare(
    "INSERT INTO users (id, email, password_hash, email_verified_at) VALUES ('owner', 'owner@example.com', 'x', '2026-12-12')"
  ).run();
  sqlite.prepare(
    "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ('s-owner', 'owner', ?, datetime('now', '+1 day'))"
  ).run(await hash(OWNER_SESSION));
  sqlite.prepare(
    "INSERT INTO projects (id, user_id, name, r2_key, size_bytes, version) VALUES ('p1', 'owner', 'Journal', 'owner/p1/Journal.rizz', 0, 1)"
  ).run();
  sqlite.prepare(
    "INSERT INTO project_members (project_id, user_id, role) VALUES ('p1', 'owner', 'owner')"
  ).run();
  sqlite.prepare(
    "INSERT INTO machine_keys (id, user_id, name, key_hash, key_prefix, scopes, project_ids) VALUES ('mk1', 'owner', 'ci', ?, 'rzb_m2m_cc', '[\"projects:read\"]', '[\"other-project\"]')"
  ).run(await hash(MACHINE_KEY));
  sqlite.prepare(
    "INSERT INTO project_keys (id, user_id, project_id, name, key_type, key_hash, key_prefix, scopes, allowed_origins) VALUES ('pk1', 'owner', 'p1', 'web', 'publishable', ?, 'rzb_pk_dd', '[\"records:write\"]', '[\"https://app.example.com\"]')"
  ).run(await hash(PUBLISHABLE_KEY));
  const DB = {
    prepare(sql) {
      const bound = (...args) => {
        const statement = sqlite.prepare(sql);
        return {
          async first() { return statement.get(...args) ?? null; },
          async all() { return { results: statement.all(...args) }; },
          async run() {
            const result = statement.run(...args);
            return { meta: { changes: Number(result.changes) } };
          },
        };
      };
      return { bind: bound, ...bound() };
    },
  };
  const objects = new Map();
  const PROJECTS = {
    async put(key, bytes) { objects.set(key, new Uint8Array(bytes)); },
    async get(key) {
      const body = objects.get(key);
      return body ? { body, size: body.byteLength } : null;
    },
    async delete(key) { objects.delete(key); },
  };
  return {
    env: { DB, PROJECTS, ENVIRONMENT: "test", CLOUD_ACCESS_MODE: "open" },
    sqlite,
  };
}

function call(env, method, path, { key, body, headers = {} } = {}) {
  return worker.fetch(
    new Request(`https://api.rizzbase.tech${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        ...(key ? { "X-Api-Key": key } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
    }),
    env,
    { waitUntil() {} }
  );
}

test("machine key scoped to other projects cannot join the live room", async () => {
  const { env } = await fakeEnv();
  const response = await call(env, "GET", "/projects/p1/live", { key: MACHINE_KEY });
  assert.equal(response.status, 403);
});

test("api answers carry transport and framing headers", async () => {
  const { env } = await fakeEnv();
  const response = await call(env, "GET", "/health");
  assert.equal(response.headers.get("strict-transport-security"),
    "max-age=31536000; includeSubDomains");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
});

test("malformed session cookie answers 401, never 500", async () => {
  const { env } = await fakeEnv();
  const response = await call(env, "GET", "/projects", {
    headers: { Cookie: "rzb_session=%E0%A4%A" },
  });
  assert.equal(response.status, 401);
});

test("reset token is single use and reset revokes passports", async () => {
  const { env, sqlite } = await fakeEnv();
  const token = "rzb_reset_" + "ee".repeat(32);
  sqlite.prepare(
    "INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at) VALUES ('t1', 'owner', 'reset', ?, datetime('now', '+1 hour'))"
  ).run(await hash(token));
  sqlite.prepare(
    "INSERT INTO agent_passports (id, user_id, name, token_hash, token_prefix, scopes, project_ids, expires_at) VALUES ('ap1', 'owner', 'agent', 'h', 'rzb_passport_v1.ap1', '[\"context:read\"]', '[]', datetime('now', '+1 day'))"
  ).run();
  const first = await call(env, "POST", "/auth/reset-password", {
    body: { token, password: "a fresh password 123" },
  });
  assert.equal(first.status, 200);
  const replay = await call(env, "POST", "/auth/reset-password", {
    body: { token, password: "another password 456" },
  });
  assert.equal(replay.status, 400);
  const passport = sqlite.prepare(
    "SELECT revoked_at FROM agent_passports WHERE id = 'ap1'"
  ).get();
  assert.ok(passport.revoked_at);
});

test("app auth login rate limits per target account", async () => {
  const { env } = await fakeEnv();
  let last;
  for (let attempt = 0; attempt < 11; attempt++) {
    last = await call(env, "POST", "/projects/p1/app-auth/login", {
      key: PUBLISHABLE_KEY,
      headers: { Origin: "https://app.example.com" },
      body: { email: "victim@example.com", password: "wrong password 123" },
    });
  }
  assert.equal(last.status, 429);
});

test("rate buckets share one minute epoch window unit", async () => {
  const { env, sqlite } = await fakeEnv();
  await call(env, "POST", "/auth/login", {
    body: { email: "nobody@example.com", password: "wrong password 123" },
  });
  const rows = sqlite.prepare(
    "SELECT window_start FROM direct_rate_limits"
  ).all();
  assert.ok(rows.length > 0);
  const minuteEpoch = Math.floor(Date.now() / 60000);
  for (const row of rows) {
    assert.ok(Math.abs(row.window_start - minuteEpoch) <= 15,
      `window_start ${row.window_start} is not minute aligned`);
  }
});
