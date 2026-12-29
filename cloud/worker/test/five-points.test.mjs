import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";

const SESSION = "rzb_sess_fivepoints";
const API_KEY = "rzb_fivepointsaccountkey";
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const hash = async (value) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
const SESSION_HASH = await hash(SESSION);
const API_HASH = await hash(API_KEY);
const salt = new Uint8Array(16).fill(7);
const material = await crypto.subtle.importKey("raw", new TextEncoder().encode("correct horse battery"), "PBKDF2", false, ["deriveBits"]);
const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 1000 }, material, 256);
const PASSWORD_HASH = `pbkdf2-sha256$1000$${hex(salt)}$${hex(new Uint8Array(bits))}`;
const sealed = JSON.stringify({ v: 1, alg: "AES-256-GCM", kdf: "PBKDF2-SHA-256", iterations: 600000, salt: "AAAAAAAAAAAAAAAAAAAAAA==", iv: "AAAAAAAAAAAAAAA=", ciphertext: "c2VhbGVkLW9ubHk=" });

function fakeEnv() {
  const state = {
    users: [{ id: "u1", email: "paul@example.com", password_hash: PASSWORD_HASH, created_at: "2026-12-18", email_verified_at: null, must_change_password: 0 }],
    projects: [{ id: "p1", user_id: "u1", name: "Journal", r2_key: "u1/p1/Journal.rizz", size_bytes: 12, version: 2, created_at: "2026-12-18", updated_at: "2026-12-18" }],
    members: [{ project_id: "p1", user_id: "u1", role: "owner", created_at: "2026-12-18" }],
    records: [{ project_id: "p1", collection: "notes", record_id: "one", sealed, size_bytes: sealed.length, version: 1, owner_app_user_id: null, created_at: "2026-12-18", updated_at: "2026-12-18" }],
    objects: [{ object_id: "obj1", project_id: "p1", user_id: "u1", r2_key: "u1/p1/objects/obj1", size_bytes: 4, created_at: "2026-12-18", updated_at: "2026-12-18" }],
    packs: [{ id: "pack1", project_id: "p1", user_id: "u1", base_version: 1, version: 2, device_id: "phone", r2_key: "u1/p1/packs/2", size_bytes: 3, created_at: "2026-12-18" }],
    projectKeys: [{ id: "pk1", user_id: "u1", project_id: "p1", name: "Browser", key_type: "publishable", key_prefix: "rzb_pk_12345678", scopes: '["records:write"]', allowed_origins: '["https://example.com"]', expires_at: null, last_used_at: null, revoked_at: null, created_at: "2026-12-18" }],
    appUsers: [{ id: "a1", project_id: "p1", email: "ada@example.com", password_hash: "never-export", status: "active", is_anonymous: 0, external_id: null, source: null, created_at: "2026-12-18", updated_at: "2026-12-18", last_login_at: null }],
    apiKeys: [{ id: "k1", user_id: "u1", name: "Agent read", created_at: "2026-12-18", last_used_at: null, revoked_at: null }],
    audits: [],
  };
  const r2 = new Map([
    ["u1/p1/Journal.rizz", new TextEncoder().encode("sealed-file!")],
    ["u1/p1/objects/obj1", new TextEncoder().encode("obj!")],
    ["u1/p1/packs/2", new TextEncoder().encode("pak")],
  ]);
  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("FROM sessions")) return args[0] === SESSION_HASH && state.users.length ? { id: "s1", user_id: "u1" } : null;
              if (sql.includes("FROM api_keys WHERE key_hash")) return args[0] === API_HASH && state.apiKeys.length ? { id: "k1", user_id: "u1" } : null;
              if (sql.includes("FROM projects WHERE id")) return state.projects.find((p) => p.id === args[0]) ?? null;
              if (sql.includes("FROM project_members WHERE project_id")) return state.members.find((m) => m.project_id === args[0] && m.user_id === args[1]) ?? null;
              if (sql.includes("FROM users WHERE id")) return state.users.find((u) => u.id === args[0]) ?? null;
              if (sql.includes("MAX(updated_at)")) return { value: state.projects[0]?.updated_at ?? null };
              if (sql.includes("FROM project_rule_presets")) return { preset: "private", updated_at: "2026-12-18" };
              if (sql.includes("COUNT(*)")) {
                if (sql.includes("FROM projects WHERE user_id")) return { n: state.projects.filter((p) => p.user_id === args[0]).length };
                if (sql.includes("FROM project_members WHERE user_id")) return { n: state.members.filter((m) => m.user_id === args[0]).length };
                if (sql.includes("FROM project_records") && sql.includes("JOIN projects")) return { n: state.records.length };
                if (sql.includes("COUNT(DISTINCT r.project_id")) return { n: 1 };
                if (sql.includes("FROM api_keys")) return { n: state.apiKeys.length };
                if (sql.includes("FROM project_keys WHERE user_id")) return { n: state.projectKeys.length };
                if (sql.includes("COUNT(DISTINCT m.user_id)")) return { n: 0 };
                if (sql.includes("FROM app_users")) return { n: state.appUsers.length };
                if (sql.includes("FROM project_records WHERE project_id")) return { n: state.records.length };
                if (sql.includes("FROM project_keys WHERE project_id")) return { n: state.projectKeys.length };
                if (sql.includes("FROM app_users WHERE project_id")) return { n: state.appUsers.length };
                if (sql.includes("FROM project_members WHERE project_id")) return { n: state.members.length };
                return { n: 0 };
              }
              if (sql.includes("SUM(size_bytes)")) {
                if (sql.includes("FROM projects")) return { n: state.projects.reduce((s, p) => s + p.size_bytes, 0) };
                if (sql.includes("FROM storage_objects")) return { n: state.objects.reduce((s, o) => s + o.size_bytes, 0) };
                if (sql.includes("project_records")) return { n: state.records.reduce((s, r) => s + r.size_bytes, 0) };
              }
              return null;
            },
            async all() {
              if (sql.includes("FROM project_records WHERE project_id")) return { results: state.records };
              if (sql.includes("FROM storage_objects WHERE project_id")) return { results: state.objects };
              if (sql.includes("FROM change_packs WHERE project_id")) return { results: state.packs };
              if (sql.includes("FROM project_members m JOIN users")) return { results: [{ email: "paul@example.com", role: "owner", created_at: "2026-12-18" }] };
              if (sql.includes("FROM project_keys WHERE project_id")) return { results: state.projectKeys };
              if (sql.includes("FROM project_keys WHERE user_id")) return { results: state.projectKeys };
              if (sql.includes("FROM app_users WHERE project_id")) return { results: state.appUsers };
              if (sql.includes("FROM projects p JOIN project_members")) return { results: state.projects.map((p) => ({ ...p, role: "owner" })) };
              if (sql.includes("FROM projects WHERE user_id")) return { results: state.projects };
              if (sql.includes("FROM api_keys WHERE user_id")) return { results: state.apiKeys };
              if (sql.includes("GROUP BY collection")) return { results: [{ name: "notes", record_count: 1, size_bytes: sealed.length, updated_at: "2026-12-18" }] };
              return { results: [] };
            },
            async run() {
              if (sql.startsWith("INSERT INTO audit_events")) { state.audits.push(args); return { meta: { changes: 1 } }; }
              if (sql.startsWith("UPDATE api_keys SET last_used_at")) return { meta: { changes: 1 } };
              const table = sql.match(/^DELETE FROM (\w+)/)?.[1];
              if (table) {
                const map = { project_records: "records", storage_objects: "objects", change_packs: "packs", project_keys: "projectKeys", app_users: "appUsers", project_members: "members", projects: "projects", api_keys: "apiKeys", users: "users" };
                const key = map[table];
                if (key) {
                  if (table === "projects") state.projects = state.projects.filter((p) => p.id !== args[0]);
                  else if (table === "users") state.users = state.users.filter((u) => u.id !== args[0]);
                  else if (table === "api_keys") state.apiKeys = [];
                  else state[key] = [];
                }
                return { meta: { changes: 1 } };
              }
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
  const PROJECTS = {
    async get(key) {
      const bytes = r2.get(key);
      return bytes ? { size: bytes.length, body: bytes, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } : null;
    },
    async delete(key) { r2.delete(key); },
  };
  return { DB, PROJECTS, ENVIRONMENT: "test", CLOUD_ACCESS_MODE: "open", state, r2 };
}

async function call(env, method, path, body, key = SESSION) {
  return worker.fetch(new Request(`https://api.example.com${path}`, {
    method,
    headers: { "X-Api-Key": key, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env, { waitUntil() {} });
}

test("usage is metadata only with exact current limits", async () => {
  const env = fakeEnv();
  const response = await call(env, "GET", "/usage");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.plan, "free");
  assert.equal(body.projectLimit, 3);
  assert.equal(body.storageLimitBytes, 100 * 1024 * 1024);
  assert.equal(body.limits.pro.projectLimit, 25);
  assert.equal(body.limits.free.inactivityPause, false);
  assert.equal(body.sealedBoundary.serverReadsRecordContent, false);
  assert.equal(JSON.stringify(body).includes(sealed), false);
});

test("owner export holds ciphertext and metadata only", async () => {
  const env = fakeEnv();
  const response = await call(env, "GET", "/projects/p1/export");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-disposition"), /sealed-export/);
  const text = await response.text();
  const body = JSON.parse(text);
  assert.equal(body.format, "rizzbase.sealed-export.v1");
  assert.equal(body.records[0].sealed, sealed);
  assert.equal(Buffer.from(body.projectFile.data, "base64").toString(), "sealed-file!");
  assert.equal(text.includes("never-export"), false);
  assert.equal(text.includes("password_hash"), false);
  assert.equal(text.includes(API_KEY), false);
});

test("project delete needs exact name and returns a receipt", async () => {
  const env = fakeEnv();
  const wrong = await call(env, "DELETE", "/projects/p1", { confirmName: "journal" });
  assert.equal(wrong.status, 400);
  const response = await call(env, "DELETE", "/projects/p1", { confirmName: "Journal" });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.deleted, true);
  assert.equal(body.counts.sealedRecords, 1);
  assert.equal(body.r2Deleted, 3);
  assert.equal(env.r2.size, 0);
  assert.equal((await call(env, "GET", "/projects/p1/export")).status, 404);
});

test("MCP reads metadata and refuses write tools", async () => {
  const env = fakeEnv();
  const init = await call(env, "POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }, API_KEY);
  assert.equal((await init.json()).result.serverInfo.name, "rizzbase-cloud");
  const list = await call(env, "POST", "/mcp", { jsonrpc: "2.0", id: 2, method: "tools/list" }, API_KEY);
  const tools = (await list.json()).result.tools.map((tool) => tool.name);
  assert.ok(tools.includes("rizzbase_usage"));
  const usage = await call(env, "POST", "/mcp", { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "rizzbase_usage", arguments: {} } }, API_KEY);
  const usageBody = await usage.json();
  assert.equal(usageBody.result.structuredContent.projectCount, 1);
  assert.equal(JSON.stringify(usageBody).includes(sealed), false);
  const write = await call(env, "POST", "/mcp", { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "rizzbase_delete_project", arguments: { projectId: "p1" } } }, API_KEY);
  const writeBody = await write.json();
  assert.equal(writeBody.result.isError, true);
  assert.equal(writeBody.result.structuredContent.error.code, "READ_ONLY");
  assert.equal(env.state.projects.length, 1);
  const passportOnly = await call(env, "POST", "/mcp", { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "rizzbase_context", arguments: {} } }, API_KEY);
  assert.equal((await passportOnly.json()).result.isError, true);
});

test("account delete needs email and password, then removes owned cloud data", async () => {
  const env = fakeEnv();
  const wrong = await call(env, "DELETE", "/account", { confirmEmail: "paul@example.com", password: "wrong" });
  assert.equal(wrong.status, 401);
  const response = await call(env, "DELETE", "/account", { confirmEmail: "paul@example.com", password: "correct horse battery" });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.deleted, true);
  assert.equal(body.ownedProjectsDeleted, 1);
  assert.equal(env.state.users.length, 0);
  assert.equal(env.state.projects.length, 0);
  assert.equal(env.r2.size, 0);
});
