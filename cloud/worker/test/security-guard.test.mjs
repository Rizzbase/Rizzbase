import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { cleanHttpsUrl } from "../src/edge.ts";
import { cleanAgentScopes, cleanWebhookUrl } from "../src/agentWebhooks.ts";

// Regression tests for the 25 December 2026 security guard pass:
// public URL validation, agent scope defaults, auth rate limits,
// account key limits, cookie sessions and atomic quota reservations.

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
const OWNER_KEY = "rzb_" + "bb".repeat(32);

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
    "INSERT INTO api_keys (id, user_id, key_hash, name) VALUES ('k-owner', 'owner', ?, 'test')"
  ).run(await hash(OWNER_KEY));
  sqlite.prepare(
    "INSERT INTO projects (id, user_id, name, r2_key, size_bytes, version) VALUES ('p1', 'owner', 'Journal', 'owner/p1/Journal.rizz', 0, 1)"
  ).run();
  sqlite.prepare(
    "INSERT INTO project_members (project_id, user_id, role) VALUES ('p1', 'owner', 'owner')"
  ).run();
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

test("public URL validation refuses private and local targets", () => {
  for (const value of [
    "https://localhost/keys",
    "https://127.0.0.1/keys",
    "https://10.1.2.3/keys",
    "https://172.16.0.9/keys",
    "https://192.168.1.1/keys",
    "https://169.254.169.254/latest/meta-data/",
    "https://[::1]/keys",
    "https://metadata.google.internal/",
    "https://hooks.internal/x",
    "https://example.com:8443/x",
    "https://2130706433/x",
  ]) {
    assert.equal(cleanHttpsUrl(value), null, value);
    assert.equal(cleanWebhookUrl(value), null, value);
  }
  assert.equal(
    cleanWebhookUrl("https://hooks.example.com/rizzbase"),
    "https://hooks.example.com/rizzbase"
  );
  // No scopes named means no agent key, never every scope.
  assert.equal(cleanAgentScopes(undefined), null);
  assert.deepEqual(cleanAgentScopes(["usage:read"]), ["usage:read"]);
});

test("account key cannot mint keys or manage members", async () => {
  const { env } = await fakeEnv();
  const mint = await call(env, "POST", "/keys", {
    key: OWNER_KEY, body: { name: "second" },
  });
  assert.equal(mint.status, 403);
  const members = await call(env, "POST", "/projects/p1/members", {
    key: OWNER_KEY, body: { email: "x@example.com", role: "viewer" },
  });
  assert.equal(members.status, 403);
  // A dashboard session can, and the new key carries an expiry.
  const created = await call(env, "POST", "/keys", {
    key: OWNER_SESSION, body: { name: "ci" },
  });
  assert.equal(created.status, 201);
  const { key } = await created.json();
  assert.ok(key.expiresAt > new Date().toISOString());
});

test("cookie session authenticates and mutating needs dashboard origin", async () => {
  const { env } = await fakeEnv();
  const read = await call(env, "GET", "/projects", {
    headers: { Cookie: `rzb_session=${OWNER_SESSION}` },
  });
  assert.equal(read.status, 200);
  const evil = await call(env, "POST", "/keys", {
    body: { name: "evil" },
    headers: {
      Cookie: `rzb_session=${OWNER_SESSION}`,
      Origin: "https://evil.example.com",
    },
  });
  assert.equal(evil.status, 403);
  const good = await call(env, "POST", "/keys", {
    body: { name: "dash" },
    headers: {
      Cookie: `rzb_session=${OWNER_SESSION}`,
      Origin: "https://www.rizzbase.tech",
    },
  });
  assert.equal(good.status, 201);
});

test("login attempts rate limit per email", async () => {
  const { env } = await fakeEnv();
  let last;
  for (let i = 0; i < 11; i += 1) {
    last = await call(env, "POST", "/auth/login", {
      body: { email: "owner@example.com", password: "wrong password here" },
      headers: { "CF-Connecting-IP": "203.0.113.9" },
    });
  }
  assert.equal(last.status, 429);
});

test("early access never discloses status and forgot stays generic", async () => {
  const { env, sqlite } = await fakeEnv();
  env.CLOUD_ACCESS_MODE = "early_access_only";
  sqlite.prepare(
    "INSERT INTO early_access_applications (id, name, email, use_case, reason, status) VALUES ('a1', 'Ada', 'ada@example.com', 'Notes', 'Sync', 'approved')"
  ).run();
  const again = await call(env, "POST", "/early-access", {
    body: { name: "Ada", email: "ada@example.com", useCase: "Notes", reason: "Sync" },
  });
  assert.equal((await again.json()).status, "pending");
  for (let i = 0; i < 5; i += 1) {
    const forgot = await call(env, "POST", "/auth/forgot-password", {
      body: { email: "owner@example.com" },
    });
    assert.equal(forgot.status, 200);
  }
  const tokens = sqlite.prepare(
    "SELECT COUNT(*) AS n FROM auth_tokens WHERE purpose = 'reset'"
  ).get();
  assert.ok(tokens.n <= 3, `reset tokens issued: ${tokens.n}`);
});

test("parallel record writes cannot race past the storage limit", async () => {
  const { env, sqlite } = await fakeEnv();
  // Fill the account to just under the 100 MB free limit.
  sqlite.prepare(
    "UPDATE projects SET size_bytes = ? WHERE id = 'p1'"
  ).run(100 * 1024 * 1024 - 3000);
  const sealed = JSON.stringify({
    v: 1, alg: "AES-256-GCM", kdf: "PBKDF2-SHA-256", iterations: 600000,
    salt: Buffer.alloc(16, 1).toString("base64"),
    iv: Buffer.alloc(12, 2).toString("base64"),
    ciphertext: Buffer.alloc(1200, 3).toString("base64"),
  });
  const results = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      call(env, "PUT", `/projects/p1/collections/notes/records/r${i}`, {
        key: OWNER_SESSION, body: { sealed },
      }))
  );
  const ok = results.filter((r) => r.status === 201).length;
  const refused = results.filter((r) => r.status === 403).length;
  assert.ok(ok >= 1 && ok <= 2, `accepted ${ok}`);
  assert.equal(ok + refused, 6);
  const left = sqlite.prepare(
    "SELECT COUNT(*) AS n FROM storage_reservations"
  ).get();
  assert.equal(left.n, 0);
});
