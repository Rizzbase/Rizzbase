import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";

// Regression tests for the 24 December 2026 audit fixes, run against the
// real schema in SQLite: unverified email identity gates, cumulative
// quota for change packs and site deploys, and the project delete
// cascade for sites and edge rows.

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
const SQUATTER_SESSION = "rzb_sess_" + "cc".repeat(32);
const INVITEE_SESSION = "rzb_sess_" + "dd".repeat(32);
const MB = 1024 * 1024;

async function fakeEnv() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../../schema.sql", import.meta.url), "utf8"));
  const users = [
    ["owner", "owner@example.com", "2026-12-12"],
    // An unverified claim on a super admin address.
    ["squatter", "paul@rizzbase.tech", null],
    ["invitee", "invitee@example.com", null],
    ["member", "member@example.com", "2026-12-12"],
  ];
  for (const [id, email, verified] of users) {
    sqlite.prepare(
      "INSERT INTO users (id, email, password_hash, email_verified_at) VALUES (?, ?, 'x', ?)"
    ).run(id, email, verified);
  }
  const sessions = [
    ["s-owner", "owner", OWNER_SESSION],
    ["s-squatter", "squatter", SQUATTER_SESSION],
    ["s-invitee", "invitee", INVITEE_SESSION],
  ];
  for (const [id, userId, token] of sessions) {
    sqlite.prepare(
      "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, datetime('now', '+1 day'))"
    ).run(id, userId, await hash(token));
  }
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
    objects,
  };
}

function call(env, method, path, { key, body, headers = {} } = {}) {
  return worker.fetch(
    new Request(`https://api.rizzbase.tech${path}`, {
      method,
      body: body === undefined ? undefined
        : body instanceof Uint8Array ? body : JSON.stringify(body),
      headers: {
        ...(key ? { "X-Api-Key": key } : {}),
        ...(body !== undefined && !(body instanceof Uint8Array)
          ? { "content-type": "application/json" } : {}),
        ...headers,
      },
    }),
    env,
    { waitUntil() {} }
  );
}

test("unverified email gains no admin, member or invite identity", async () => {
  const { env, sqlite } = await fakeEnv();

  // Squatted super admin address, unverified: admin portal refuses.
  const refused = await call(env, "GET", "/admin/overview", { key: SQUATTER_SESSION });
  assert.equal(refused.status, 403);
  // Once the mailbox is proved, the same account is super admin.
  sqlite.prepare(
    "UPDATE users SET email_verified_at = datetime('now') WHERE id = 'squatter'"
  ).run();
  const allowed = await call(env, "GET", "/admin/overview", { key: SQUATTER_SESSION });
  assert.equal(allowed.status, 200);

  // Direct project member grant to an unverified account refuses, and
  // lands once that account verifies.
  const memberRefused = await call(env, "POST", "/projects/p1/members", {
    key: OWNER_SESSION,
    body: { email: "invitee@example.com", role: "viewer" },
  });
  assert.equal(memberRefused.status, 403);
  assert.equal((await memberRefused.json()).error.code, "EMAIL_NOT_VERIFIED");
  sqlite.prepare(
    "UPDATE users SET email_verified_at = datetime('now') WHERE id = 'invitee'"
  ).run();
  const memberAllowed = await call(env, "POST", "/projects/p1/members", {
    key: OWNER_SESSION,
    body: { email: "invitee@example.com", role: "viewer" },
  });
  assert.equal(memberAllowed.status, 201);
});

test("organisation invite cannot be accepted by an unverified account", async () => {
  const { env, sqlite } = await fakeEnv();
  sqlite.prepare(
    "INSERT INTO organisations (id, name, created_by) VALUES ('org1', 'ADITH', 'owner')"
  ).run();
  sqlite.prepare(
    "INSERT INTO organisation_members (organisation_id, user_id, role) VALUES ('org1', 'owner', 'owner')"
  ).run();
  const token = "rzb_org_invite_" + "ee".repeat(32);
  sqlite.prepare(
    `INSERT INTO organisation_invites
       (id, organisation_id, email, role, token_hash, invited_by, expires_at)
     VALUES ('inv1', 'org1', 'invitee@example.com', 'member', ?, 'owner',
             datetime('now', '+1 day'))`
  ).run(await hash(token));

  const refused = await call(env, "POST", "/organisations/invites/accept", {
    key: INVITEE_SESSION,
    body: { token },
  });
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).error.code, "EMAIL_NOT_VERIFIED");
  assert.equal(
    sqlite.prepare(
      "SELECT COUNT(*) AS n FROM organisation_members WHERE user_id = 'invitee'"
    ).get().n,
    0
  );

  sqlite.prepare(
    "UPDATE users SET email_verified_at = datetime('now') WHERE id = 'invitee'"
  ).run();
  const allowed = await call(env, "POST", "/organisations/invites/accept", {
    key: INVITEE_SESSION,
    body: { token },
  });
  assert.equal(allowed.status, 200);
});

test("change packs and site deploys charge one cumulative quota", async () => {
  const { env, sqlite, objects } = await fakeEnv();
  // 60 MB of packs plus 39 MB of retained deploys already stored. The
  // Free allowance is 100 MB, so 2 MB more of either kind must refuse.
  sqlite.prepare(
    `INSERT INTO change_packs
       (id, project_id, user_id, base_version, version, device_id, r2_key, size_bytes)
     VALUES ('pack1', 'p1', 'owner', 0, 1, 'phone', 'packs/p1/1-pack1', ?)`
  ).run(60 * MB);
  sqlite.prepare(
    `INSERT INTO site_deploys
       (id, project_id, user_id, manifest_hash, file_count, total_bytes, status)
     VALUES ('d1', 'p1', 'owner', 'hash', 1, ?, 'live')`
  ).run(39 * MB);

  const pack = await call(env, "POST", "/projects/p1/packs", {
    key: OWNER_KEY,
    body: new Uint8Array(2 * MB),
    headers: { "X-Expected-Version": "1", "X-Device-Id": "phone-1" },
  });
  assert.equal(pack.status, 403);
  assert.equal((await pack.json()).error.code, "STORAGE_LIMIT_REACHED");
  // Nothing was stored and the version did not move.
  assert.equal(objects.size, 0);
  assert.equal(
    sqlite.prepare("SELECT version FROM projects WHERE id = 'p1'").get().version,
    1
  );

  const deploy = await call(env, "POST", "/projects/p1/site/deploys", {
    key: OWNER_SESSION,
    body: {
      files: [{
        path: "index.html",
        contentBase64: Buffer.alloc(2 * MB, 97).toString("base64"),
      }],
    },
  });
  assert.equal(deploy.status, 403);
  assert.equal((await deploy.json()).error.code, "STORAGE_LIMIT_REACHED");
  assert.equal(objects.size, 0);

  // A small pack that fits beside the stored bytes still lands.
  const small = await call(env, "POST", "/projects/p1/packs", {
    key: OWNER_KEY,
    body: new Uint8Array([1, 2, 3]),
    headers: { "X-Expected-Version": "1", "X-Device-Id": "phone-1" },
  });
  assert.equal(small.status, 201);
});

test("project delete cascades sites and edge rows and stops serving", async () => {
  const { env, sqlite, objects } = await fakeEnv();
  sqlite.prepare(
    `INSERT INTO site_deploys
       (id, project_id, user_id, manifest_hash, file_count, total_bytes, status, published_at)
     VALUES ('d1', 'p1', 'owner', 'hash', 1, 12, 'live', datetime('now'))`
  ).run();
  sqlite.prepare(
    `INSERT INTO site_files (deploy_id, project_id, path, r2_key, content_type, size_bytes, sha256)
     VALUES ('d1', 'p1', 'index.html', 'sites/p1/d1/index.html', 'text/html', 12, 'abc')`
  ).run();
  objects.set("sites/p1/d1/index.html", new TextEncoder().encode("<h1>live</h1>"));
  sqlite.prepare(
    `INSERT INTO edge_functions (id, project_id, user_id, name, trigger_kind, action_url)
     VALUES ('fn1', 'p1', 'owner', 'hook', 'http', 'https://example.com/hook')`
  ).run();
  sqlite.prepare(
    `INSERT INTO function_invocations (id, function_id, project_id, trigger_kind, status)
     VALUES ('inv1', 'fn1', 'p1', 'http', 'ok')`
  ).run();
  sqlite.prepare(
    `INSERT INTO app_auth_providers (project_id, provider, issuer, audience, jwks_url)
     VALUES ('p1', 'google', 'https://example.com', 'aud', 'https://example.com/jwks')`
  ).run();
  sqlite.prepare(
    `INSERT INTO live_tickets (id, project_id, user_id, token_hash, expires_at)
     VALUES ('t1', 'p1', 'owner', 'hash', datetime('now', '+1 hour'))`
  ).run();
  sqlite.prepare(
    `INSERT INTO machine_keys (id, user_id, name, key_hash, key_prefix, scopes, project_ids)
     VALUES ('mk1', 'owner', 'ci', 'hash1', 'rzb_mach', '["projects:read"]', '["p1","p2"]')`
  ).run();
  sqlite.prepare(
    `INSERT INTO agent_keys (id, user_id, name, key_hash, key_prefix, scopes, project_ids)
     VALUES ('ak1', 'owner', 'agent', 'hash2', 'rzb_agent', '["usage:read"]', '["p1"]')`
  ).run();

  const served = await worker.fetch(
    new Request("https://api.rizzbase.tech/sites/p1/"), env, { waitUntil() {} }
  );
  assert.equal(served.status, 200);

  const deleted = await call(env, "DELETE", "/projects/p1", {
    key: OWNER_SESSION,
    body: { confirmName: "Journal" },
  });
  assert.equal(deleted.status, 200);
  const receipt = await deleted.json();
  assert.equal(receipt.counts.siteDeploys, 1);
  assert.equal(receipt.counts.siteFiles, 1);

  const gone = await worker.fetch(
    new Request("https://api.rizzbase.tech/sites/p1/"), env, { waitUntil() {} }
  );
  assert.equal(gone.status, 404);
  assert.equal(objects.has("sites/p1/d1/index.html"), false);
  for (const table of [
    "site_files", "site_deploys", "function_invocations", "edge_functions",
    "app_auth_providers", "live_tickets", "projects",
  ]) {
    const column = table === "projects" ? "id" : "project_id";
    assert.equal(
      sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = 'p1'`).get().n,
      0,
      table
    );
  }
  assert.equal(
    sqlite.prepare("SELECT project_ids FROM machine_keys WHERE id = 'mk1'").get().project_ids,
    '["p2"]'
  );
  assert.equal(
    sqlite.prepare("SELECT project_ids FROM agent_keys WHERE id = 'ak1'").get().project_ids,
    "[]"
  );
});

test("an orphaned live deploy for a missing project never serves", async () => {
  const { env, sqlite, objects } = await fakeEnv();
  // Recreate the orphan an older delete could leave behind.
  sqlite.exec("PRAGMA foreign_keys = OFF");
  sqlite.prepare(
    `INSERT INTO site_deploys
       (id, project_id, user_id, manifest_hash, file_count, total_bytes, status, published_at)
     VALUES ('d9', 'ghost', 'owner', 'hash', 1, 12, 'live', datetime('now'))`
  ).run();
  sqlite.prepare(
    `INSERT INTO site_files (deploy_id, project_id, path, r2_key, content_type, size_bytes, sha256)
     VALUES ('d9', 'ghost', 'index.html', 'sites/ghost/d9/index.html', 'text/html', 12, 'abc')`
  ).run();
  objects.set("sites/ghost/d9/index.html", new TextEncoder().encode("<h1>ghost</h1>"));
  const served = await worker.fetch(
    new Request("https://api.rizzbase.tech/sites/ghost/"), env, { waitUntil() {} }
  );
  assert.equal(served.status, 404);
});
