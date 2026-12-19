import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";
import { cleanAgentScopes, cleanWebhookUrl } from "../src/agentWebhooks.ts";

const SESSION = "rzb_sess_agentpackage";
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const hash = async (value) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
const SESSION_HASH = await hash(SESSION);
const sealed = JSON.stringify({ v: 1, alg: "AES-256-GCM", kdf: "PBKDF2-SHA-256", iterations: 600000, salt: "AAAAAAAAAAAAAAAAAAAAAA==", iv: "AAAAAAAAAAAAAAA=", ciphertext: "c2VhbGVkLW9ubHk=" });

function fakeEnv() {
  const state = {
    users: [{ id: "u1", email: "paul@example.com", password_hash: "never-export", must_change_password: 0, created_at: "2026-12-19", email_verified_at: null }],
    projects: [
      { id: "p1", user_id: "u1", name: "Journal", r2_key: "u1/p1/Journal.rizz", size_bytes: 12, version: 2, created_at: "2026-12-19", updated_at: "2026-12-19" },
      { id: "p2", user_id: "u1", name: "Other", r2_key: "u1/p2/Other.rizz", size_bytes: 4, version: 1, created_at: "2026-12-19", updated_at: "2026-12-19" },
    ],
    members: [
      { project_id: "p1", user_id: "u1", role: "owner", created_at: "2026-12-19" },
      { project_id: "p2", user_id: "u1", role: "owner", created_at: "2026-12-19" },
    ],
    records: [{ id: "r1", project_id: "p1", collection: "notes", record_id: "one", sealed, size_bytes: sealed.length, version: 1, owner_app_user_id: null, created_at: "2026-12-19", updated_at: "2026-12-19" }],
    objects: [{ object_id: "obj1", project_id: "p1", user_id: "u1", r2_key: "u1/p1/objects/obj1", size_bytes: 4, version: 1, sha256: "old", created_at: "2026-12-19", updated_at: "2026-12-19" }],
    packs: [{ id: "pack1", project_id: "p1", user_id: "u1", base_version: 1, version: 2, device_id: "phone", r2_key: "u1/p1/packs/2", size_bytes: 3, created_at: "2026-12-19" }],
    projectKeys: [], appUsers: [], apiKeys: [], agentKeys: [], webhooks: [], deliveries: [], changes: [], audits: [],
  };
  const r2 = new Map([
    ["u1/p1/Journal.rizz", new TextEncoder().encode("sealed-file!")],
    ["u1/p1/objects/obj1", new TextEncoder().encode("obj!")],
    ["u1/p1/packs/2", new TextEncoder().encode("pak")],
  ]);
  const DB = {
    prepare(sql) {
      return { bind(...args) { return {
        async first() {
          if (sql.includes("FROM sessions")) return args[0] === SESSION_HASH ? { id: "s1", user_id: "u1" } : null;
          if (sql.includes("FROM agent_keys WHERE key_hash")) return state.agentKeys.find((k) => k.key_hash === args[0] && !k.revoked_at) ?? null;
          if (sql.includes("FROM agent_keys WHERE id")) return state.agentKeys.find((k) => k.id === args[0]) ?? null;
          if (sql.includes("FROM project_change_events WHERE id")) return state.changes.find((e) => e.id === args[0]) ?? null;
          if (sql.includes("FROM project_webhooks WHERE id")) return state.webhooks.find((w) => w.id === args[0] && (args.length < 2 || w.project_id === args[1])) ?? null;
          if (sql.includes("FROM projects WHERE id")) return state.projects.find((p) => p.id === args[0]) ?? null;
          if (sql.includes("FROM project_members WHERE project_id")) return state.members.find((m) => m.project_id === args[0] && m.user_id === args[1]) ?? null;
          if (sql.includes("FROM users WHERE id")) return state.users.find((u) => u.id === args[0]) ?? null;
          if (sql.includes("FROM storage_objects WHERE project_id")) return state.objects.find((o) => o.project_id === args[0] && o.object_id === args[1]) ?? null;
          if (sql.includes("FROM project_records WHERE project_id")) return state.records.find((r) => r.project_id === args[0] && r.collection === args[1] && r.record_id === args[2]) ?? null;
          if (sql.includes("FROM project_rule_presets")) return { preset: "private", updated_at: "2026-12-19" };
          if (sql.includes("MAX(updated_at)")) return { value: "2026-12-19" };
          if (sql.includes("COUNT(*)")) {
            if (sql.includes("FROM project_webhooks")) return { n: state.webhooks.length };
            if (sql.includes("FROM projects WHERE user_id")) return { n: 2 };
            if (sql.includes("FROM project_members WHERE user_id")) return { n: 2 };
            if (sql.includes("FROM agent_keys")) return { n: state.agentKeys.filter((k) => !k.revoked_at).length };
            return { n: 0 };
          }
          if (sql.includes("SUM(size_bytes)")) return { n: 0 };
          return null;
        },
        async all() {
          if (sql.includes("FROM projects p JOIN project_members")) return { results: state.projects.map((p) => ({ ...p, role: "owner" })) };
          if (sql.includes("FROM agent_keys WHERE user_id")) return { results: state.agentKeys };
          if (sql.includes("FROM project_webhooks WHERE project_id")) return { results: state.webhooks.filter((w) => w.project_id === args[0] && (!sql.includes("enabled = 1") || w.enabled === 1)) };
          if (sql.includes("FROM webhook_deliveries")) return { results: state.deliveries.filter((d) => d.webhook_id === args[0]) };
          if (sql.includes("FROM project_change_events")) return { results: state.changes.filter((e) => e.project_id === args[0] && e.seq > args[1]).slice(0, args[2]) };
          if (sql.includes("FROM project_records WHERE project_id") && sql.includes("id >")) return { results: state.records.filter((r) => r.id > args[1]) };
          if (sql.includes("FROM storage_objects WHERE project_id") && sql.includes("object_id >")) return { results: state.objects.filter((o) => o.object_id > args[1]).slice(0, args[2]) };
          if (sql.includes("FROM change_packs WHERE project_id")) return { results: state.packs.filter((p) => p.version > args[1]) };
          if (sql.includes("FROM project_members m JOIN users")) return { results: [{ email: "paul@example.com", role: "owner", created_at: "2026-12-19" }] };
          if (sql.includes("FROM project_keys")) return { results: [] };
          if (sql.includes("FROM app_users")) return { results: [] };
          if (sql.includes("FROM api_keys")) return { results: [] };
          if (sql.includes("GROUP BY collection")) return { results: [{ name: "notes", record_count: state.records.length, size_bytes: sealed.length, updated_at: "2026-12-19" }] };
          return { results: [] };
        },
        async run() {
          if (sql.startsWith("INSERT INTO agent_keys")) {
            const [id, user_id, name, key_hash, key_prefix, scopes, project_ids, expires_at] = args;
            state.agentKeys.push({ id, user_id, name, key_hash, key_prefix, scopes, project_ids, expires_at, last_used_at: null, revoked_at: null, created_at: "2026-12-19" });
          } else if (sql.startsWith("UPDATE agent_keys SET revoked_at")) {
            const key = state.agentKeys.find((k) => k.id === args[0] && k.user_id === args[1] && !k.revoked_at);
            if (!key) return { meta: { changes: 0 } }; key.revoked_at = "2026-12-19";
          } else if (sql.startsWith("INSERT INTO project_change_events")) {
            const [id, project_id, event_type, collection, record_id, object_id, version, size_bytes, actor_kind, created_at] = args;
            state.changes.push({ seq: state.changes.length + 1, id, project_id, event_type, collection, record_id, object_id, version, size_bytes, actor_kind, created_at });
          } else if (sql.startsWith("INSERT INTO project_webhooks")) {
            const [id, project_id, user_id, name, url, secret_hash, secret_prefix, events] = args;
            state.webhooks.push({ id, project_id, user_id, name, url, secret_hash, secret_prefix, events, enabled: 1, failure_count: 0, last_status: null, last_attempt_at: null, last_success_at: null, created_at: "2026-12-19", updated_at: "2026-12-19" });
          } else if (sql.startsWith("INSERT INTO webhook_deliveries")) {
            const [id, webhook_id, project_id, event_id, event_type, status, response_status, error] = args;
            state.deliveries.push({ id, webhook_id, project_id, event_id, event_type, status, response_status, error, created_at: "2026-12-19" });
          } else if (sql.startsWith("UPDATE project_webhooks SET enabled")) {
            const hook = state.webhooks.find((w) => w.id === args[1] && w.project_id === args[2]);
            if (!hook) return { meta: { changes: 0 } }; hook.enabled = args[0];
          } else if (sql.startsWith("INSERT INTO project_records")) {
            const [id, project_id, collection, record_id, sealedValue, size_bytes] = args;
            state.records.push({ id, project_id, collection, record_id, sealed: sealedValue, size_bytes, version: 1, owner_app_user_id: null, created_at: "2026-12-19", updated_at: "2026-12-19" });
          } else if (sql.startsWith("UPDATE project_records SET sealed")) {
            const row = state.records.find((r) => r.id === args[2] && r.version === args[3]);
            if (!row) return { meta: { changes: 0 } }; row.sealed = args[0]; row.size_bytes = args[1]; row.version += 1;
          } else if (sql.startsWith("INSERT INTO storage_objects")) {
            const [object_id, project_id, user_id, r2_key, size_bytes, sha256] = args;
            const existing = state.objects.find((o) => o.project_id === project_id && o.object_id === object_id);
            if (existing) Object.assign(existing, { size_bytes, sha256, version: existing.version + 1 });
            else state.objects.push({ object_id, project_id, user_id, r2_key, size_bytes, version: 1, sha256, created_at: "2026-12-19", updated_at: "2026-12-19" });
          } else if (sql.startsWith("DELETE FROM storage_objects")) {
            state.objects = state.objects.filter((o) => !(o.project_id === args[0] && o.object_id === args[1]));
          } else if (sql.startsWith("INSERT INTO audit_events")) state.audits.push(args);
          return { meta: { changes: 1 } };
        },
      }; } };
    },
  };
  const PROJECTS = {
    async get(key, options) {
      const bytes = r2.get(key); if (!bytes) return null;
      const sliced = options?.range ? bytes.subarray(options.range.offset, options.range.offset + options.range.length) : bytes;
      return { size: sliced.length, body: sliced, arrayBuffer: async () => sliced.buffer.slice(sliced.byteOffset, sliced.byteOffset + sliced.byteLength) };
    },
    async put(key, bytes) { r2.set(key, new Uint8Array(bytes)); },
    async delete(key) { r2.delete(key); },
  };
  const notices = [];
  const ROOMS = { idFromName: (name) => name, get: () => ({ async fetch(_url, init) { notices.push(JSON.parse(init.body)); return new Response("{}"); } }) };
  return { DB, PROJECTS, ROOMS, ENVIRONMENT: "test", CLOUD_ACCESS_MODE: "open", state, r2, notices };
}

async function call(env, method, path, body, key = SESSION, headers = {}) {
  return worker.fetch(new Request(`https://api.example.com${path}`, {
    method,
    headers: { "X-Api-Key": key, "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : (body instanceof Uint8Array ? body : JSON.stringify(body)),
  }), env, { waitUntil() {} });
}
const mcp = (env, key, name, args = {}) => call(env, "POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, key);

test("agent scopes and webhook urls stay narrow", () => {
  assert.deepEqual(cleanAgentScopes(["usage:read"]), ["usage:read"]);
  assert.equal(cleanAgentScopes(["records:write"]), null);
  assert.equal(cleanWebhookUrl("https://hooks.example.com/rizz"), "https://hooks.example.com/rizz");
  assert.equal(cleanWebhookUrl("http://hooks.example.com/rizz"), null);
  assert.equal(cleanWebhookUrl("https://127.0.0.1/hook"), null);
  assert.equal(cleanWebhookUrl("https://192.168.1.2/hook"), null);
  assert.equal(cleanWebhookUrl("https://localhost/hook"), null);
});

test("scoped agent key reads allowed MCP metadata only", async () => {
  const env = fakeEnv();
  const created = await call(env, "POST", "/agent-keys", { name: "Reader", scopes: ["usage:read", "projects:read"], projectIds: ["p1"] });
  assert.equal(created.status, 201);
  const key = (await created.json()).key;
  assert.match(key.apiKey, /^rzb_agent_/);
  assert.equal(JSON.stringify(env.state.agentKeys).includes(key.apiKey), false);
  const usage = await (await mcp(env, key.apiKey, "rizzbase_usage")).json();
  assert.equal(usage.result.structuredContent.projectCount, 2);
  const projects = await (await mcp(env, key.apiKey, "rizzbase_projects")).json();
  assert.deepEqual(projects.result.structuredContent.projects.map((p) => p.id), ["p1"]);
  const other = await (await mcp(env, key.apiKey, "rizzbase_project_metadata", { projectId: "p2" })).json();
  assert.equal(other.result.isError, true);
  const billing = await (await mcp(env, key.apiKey, "rizzbase_billing_status")).json();
  assert.equal(billing.result.isError, true);
  assert.match(billing.result.content[0].text, /billing:read/);
  assert.equal((await call(env, "GET", "/usage", undefined, key.apiKey)).status, 403);
  assert.equal((await call(env, "DELETE", `/agent-keys/${key.id}`)).status, 200);
  assert.equal((await mcp(env, key.apiKey, "rizzbase_usage")).status, 401);
});

test("webhooks sign metadata events and change feed records them", async () => {
  const env = fakeEnv();
  assert.equal((await call(env, "POST", "/projects/p1/webhooks", { name: "Bad", url: "https://127.0.0.1/hook" })).status, 400);
  const created = await call(env, "POST", "/projects/p1/webhooks", { name: "Receiver", url: "https://hooks.example.com/rizz", events: ["record.created", "record.updated"] });
  assert.equal(created.status, 201);
  const hook = (await created.json()).webhook;
  assert.match(hook.secret, /^rzb_whsec_/);
  assert.equal(JSON.stringify(env.state.webhooks).includes(hook.secret), false);
  const sent = [];
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { sent.push({ url, init }); return new Response("ok", { status: 202 }); };
  try {
    const put = await call(env, "PUT", "/projects/p1/collections/notes/records/two", { sealed });
    assert.equal(put.status, 201);
  } finally { globalThis.fetch = oldFetch; }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].init.body.includes(sealed), false);
  assert.match(sent[0].init.headers["x-rizzbase-signature"], /^sha256=[0-9a-f]{64}$/);
  const payload = JSON.parse(sent[0].init.body);
  assert.equal(payload.type, "record.created");
  assert.equal(payload.collection, "notes");
  assert.equal(payload.recordId, "two");
  const feed = await (await call(env, "GET", "/projects/p1/changes?since=0&limit=10")).json();
  assert.equal(feed.events[0].type, "record.created");
  assert.equal(feed.nextSince, 1);
  assert.equal(env.notices[0].type, "record.created");
  const deliveries = await (await call(env, "GET", `/projects/p1/webhooks/${hook.id}/deliveries`)).json();
  assert.equal(deliveries.deliveries[0].status, "delivered");
  assert.equal(deliveries.deliveries[0].responseStatus, 202);
});

test("sealed files carry version checksum range and paging", async () => {
  const env = fakeEnv();
  const conflict = await call(env, "PUT", "/projects/p1/objects/obj1", new TextEncoder().encode("new!"), SESSION, { "If-Match": "9" });
  assert.equal(conflict.status, 409);
  const put = await call(env, "PUT", "/projects/p1/objects/obj1", new TextEncoder().encode("new!"), SESSION, { "If-Match": "1" });
  assert.equal(put.status, 200);
  const object = (await put.json()).object;
  assert.equal(object.version, 2);
  assert.equal(object.sha256, await hash("new!"));
  const range = await call(env, "GET", "/projects/p1/objects/obj1", undefined, SESSION, { Range: "bytes=1-2" });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), "ew");
  assert.equal(range.headers.get("x-object-version"), "2");
  const head = await call(env, "HEAD", "/projects/p1/objects/obj1");
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  const list = await (await call(env, "GET", "/projects/p1/objects?limit=1")).json();
  assert.equal(list.objects[0].version, 2);
});

test("streamed export pages sealed data as NDJSON", async () => {
  const env = fakeEnv();
  const response = await call(env, "GET", "/projects/p1/export/stream");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /ndjson/);
  const text = await response.text();
  const lines = text.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(lines[0].format, "rizzbase.sealed-export-stream.v1");
  assert.ok(lines.some((line) => line.type === "record" && line.sealed === sealed));
  assert.ok(lines.some((line) => line.type === "chunk" && line.kind === "object"));
  assert.equal(lines.at(-1).type, "end");
  assert.equal(lines.at(-1).counts.records, 1);
  assert.equal(text.includes("never-export"), false);
  assert.equal(text.includes("password_hash"), false);
});
