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
    ["p1", { id: "p1", user_id: "u1", name: "Waitlist", r2_key: "u1/p1/waitlist.rizz", size_bytes: 0, version: 1, created_at: "2026-12-17", updated_at: "2026-12-17" }],
    ["p2", { id: "p2", user_id: "u1", name: "Other", r2_key: "u1/p2/other.rizz", size_bytes: 0, version: 1, created_at: "2026-12-17", updated_at: "2026-12-17" }],
  ]);
  const keys = [];
  const records = [];
  const rates = new Map();
  const audits = [];

  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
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
              if (sql.includes("FROM project_keys WHERE id = ?")) {
                return keys.find((key) => key.id === args[0] && (!args[1] || key.project_id === args[1])) ?? null;
              }
              if (sql.includes("FROM project_records WHERE id")) {
                return records.find((record) => record.id === args[0]) ?? null;
              }
              if (sql.includes("FROM project_records WHERE project_id")) {
                return records.find(
                  (record) =>
                    record.project_id === args[0] &&
                    record.collection === args[1] &&
                    record.record_id === args[2]
                ) ?? null;
              }
              if (sql.includes("FROM direct_rate_limits")) {
                return { request_count: rates.get(`${args[0]}:${args[1]}`) ?? 0 };
              }
              if (sql.includes("SUM(size_bytes)")) return { total: 0 };
              if (sql.includes("FROM users WHERE id")) {
                return { email: "paul@rizzbase.tech", must_change_password: 0 };
              }
              return null;
            },
            async all() {
              if (sql.includes("FROM project_keys WHERE project_id")) {
                return { results: keys.filter((key) => key.project_id === args[0]) };
              }
              if (sql.includes("FROM project_records WHERE project_id")) {
                return {
                  results: records
                    .filter((record) => record.project_id === args[0] && record.collection === args[1])
                    .slice(0, args[2]),
                };
              }
              return { results: [] };
            },
            async run() {
              if (sql.startsWith("INSERT INTO project_keys")) {
                const [id, user_id, project_id, name, key_type, key_hash, key_prefix, scopes, allowed_origins, expires_at, rotated_from] = args;
                keys.push({
                  id, user_id, project_id, name, key_type, key_hash, key_prefix,
                  scopes, allowed_origins, expires_at, rotated_from,
                  last_used_at: null, revoked_at: null, created_at: "2026-12-17",
                });
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("UPDATE project_keys SET last_used_at")) return { meta: { changes: 1 } };
              if (sql.startsWith("UPDATE project_keys SET revoked_at")) {
                const key = keys.find(
                  (item) => item.id === args[0] && (!args[1] || item.project_id === args[1]) && !item.revoked_at
                );
                if (!key) return { meta: { changes: 0 } };
                key.revoked_at = "2026-12-17";
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("INSERT INTO direct_rate_limits")) {
                const bucket = `${args[0]}:${args[1]}`;
                rates.set(bucket, (rates.get(bucket) ?? 0) + 1);
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("INSERT INTO project_records")) {
                const [id, project_id, collection, record_id, sealedValue, size_bytes, created_by_key_id] = args;
                if (records.some((record) =>
                  record.project_id === project_id &&
                  record.collection === collection &&
                  record.record_id === record_id
                )) throw new Error("unique");
                records.push({
                  id, project_id, collection, record_id, sealed: sealedValue,
                  size_bytes, created_by_key_id, version: 1,
                  created_at: "2026-12-17", updated_at: "2026-12-17",
                });
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("UPDATE project_records")) {
                const record = records.find((item) => item.id === args[2] && item.version === args[3]);
                if (!record) return { meta: { changes: 0 } };
                record.sealed = args[0];
                record.size_bytes = args[1];
                record.version += 1;
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("DELETE FROM project_records")) {
                const index = records.findIndex((record) =>
                  record.project_id === args[0] &&
                  record.collection === args[1] &&
                  record.record_id === args[2]
                );
                if (index < 0) return { meta: { changes: 0 } };
                records.splice(index, 1);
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
  return {
    env: { DB, PROJECTS: {}, ENVIRONMENT: "test" },
    keys,
    records,
    rates,
    audits,
  };
}

function call(env, method, path, { key = ACCOUNT_KEY, body, origin } = {}) {
  return worker.fetch(
    new Request(`https://api.rizzbase.tech${path}`, {
      method,
      headers: {
        "X-Api-Key": key,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(origin ? { Origin: origin } : {}),
        "CF-Connecting-IP": "203.0.113.10",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    { waitUntil() {} }
  );
}

test("publishable key writes one sealed waitlist record and cannot read or cross projects", async () => {
  const { env, keys, records } = fakeEnv();
  const created = await call(env, "POST", "/projects/p1/keys", {
    body: {
      name: "Waitlist browser",
      type: "publishable",
      allowedOrigins: ["https://waitlist.example.com"],
    },
  });
  assert.equal(created.status, 201);
  const publishable = (await created.json()).key;
  assert.match(publishable.apiKey, /^rzb_pk_/);
  assert.deepEqual(publishable.scopes, ["records:write"]);
  assert.equal(keys[0].key_hash.length, 64);
  assert.notEqual(keys[0].key_hash, publishable.apiKey);

  const blockedOrigin = await call(env, "POST", "/projects/p1/collections/waitlist/records", {
    key: publishable.apiKey,
    origin: "https://evil.example.com",
    body: { id: "ada", sealed },
  });
  assert.equal(blockedOrigin.status, 403);
  assert.equal((await blockedOrigin.json()).error.code, "ORIGIN_NOT_ALLOWED");

  const written = await call(env, "POST", "/projects/p1/collections/waitlist/records", {
    key: publishable.apiKey,
    origin: "https://waitlist.example.com",
    body: { id: "ada", sealed },
  });
  assert.equal(written.status, 201);
  assert.equal(records.length, 1);
  assert.equal(records[0].sealed, sealed);

  const duplicate = await call(env, "POST", "/projects/p1/collections/waitlist/records", {
    key: publishable.apiKey,
    origin: "https://waitlist.example.com",
    body: { id: "ada", sealed },
  });
  assert.equal(duplicate.status, 409);

  const read = await call(env, "GET", "/projects/p1/collections/waitlist/records", {
    key: publishable.apiKey,
    origin: "https://waitlist.example.com",
  });
  assert.equal(read.status, 403);

  const crossProject = await call(env, "POST", "/projects/p2/collections/waitlist/records", {
    key: publishable.apiKey,
    origin: "https://waitlist.example.com",
    body: { id: "bola", sealed },
  });
  assert.equal(crossProject.status, 403);
  assert.equal(records.length, 1);
});

test("secret key manages records server side, browser use and revoked keys fail", async () => {
  const { env } = fakeEnv();
  const created = await call(env, "POST", "/projects/p1/keys", {
    body: { name: "Waitlist server", type: "secret" },
  });
  assert.equal(created.status, 201);
  const secret = (await created.json()).key;
  assert.match(secret.apiKey, /^rzb_sk_/);
  assert.deepEqual(secret.scopes, ["records:write", "records:read", "records:delete"]);

  const browserUse = await call(env, "GET", "/projects/p1/collections/waitlist/records", {
    key: secret.apiKey,
    origin: "https://waitlist.example.com",
  });
  assert.equal(browserUse.status, 403);
  assert.equal((await browserUse.json()).error.code, "SECRET_KEY_BROWSER_FORBIDDEN");

  const put = await call(env, "PUT", "/projects/p1/collections/waitlist/records/ada", {
    key: secret.apiKey,
    body: { sealed },
  });
  assert.equal(put.status, 201);
  const listed = await call(env, "GET", "/projects/p1/collections/waitlist/records", {
    key: secret.apiKey,
  });
  assert.equal(listed.status, 200);
  assert.equal((await listed.json()).records[0].sealed, sealed);

  const rotated = await call(env, "POST", `/projects/p1/keys/${secret.id}/rotate`, { body: {} });
  assert.equal(rotated.status, 201);
  const replacement = (await rotated.json()).key;
  assert.notEqual(replacement.apiKey, secret.apiKey);

  const oldKey = await call(env, "GET", "/projects/p1/collections/waitlist/records", {
    key: secret.apiKey,
  });
  assert.equal(oldKey.status, 401);

  const revoked = await call(env, "DELETE", `/projects/p1/keys/${replacement.id}`);
  assert.equal(revoked.status, 200);
  const revokedUse = await call(env, "GET", "/projects/p1/collections/waitlist/records", {
    key: replacement.apiKey,
  });
  assert.equal(revokedUse.status, 401);
});

test("publishable scope widening and plain records are refused", async () => {
  const { env } = fakeEnv();
  const widened = await call(env, "POST", "/projects/p1/keys", {
    body: {
      name: "Bad browser key",
      type: "publishable",
      scopes: ["records:read"],
      allowedOrigins: ["https://waitlist.example.com"],
    },
  });
  assert.equal(widened.status, 400);

  const created = await call(env, "POST", "/projects/p1/keys", {
    body: {
      name: "Waitlist browser",
      type: "publishable",
      allowedOrigins: ["https://waitlist.example.com"],
    },
  });
  const publishable = (await created.json()).key;
  const plain = await call(env, "POST", "/projects/p1/collections/waitlist/records", {
    key: publishable.apiKey,
    origin: "https://waitlist.example.com",
    body: { id: "ada", sealed: JSON.stringify({ email: "ada@example.com" }) },
  });
  assert.equal(plain.status, 400);
});
