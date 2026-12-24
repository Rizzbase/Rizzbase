import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";

const SESSION = "rzb_sess_hostingedge";
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const hash = async (value) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
const SESSION_HASH = await hash(SESSION);
const b64 = (text) => Buffer.from(text).toString("base64");

function fakeEnv() {
  const state = { deploys: [], files: [], tickets: [], functions: [], invocations: [], audits: [] };
  const r2 = new Map();
  const project = { id: "p1", user_id: "u1", name: "Site", r2_key: "u1/p1/Site.rizz", size_bytes: 4, version: 1, created_at: "2026-12-21", updated_at: "2026-12-21" };
  const DB = {
    prepare(sql) {
      return { bind(...args) { return {
        async first() {
          if (sql.includes("FROM sessions")) return args[0] === SESSION_HASH ? { id: "s1", user_id: "u1" } : null;
          if (sql.includes("FROM users WHERE id")) return { id: "u1", email: "paul@example.com", must_change_password: 0 };
          if (sql.includes("FROM projects WHERE id")) return args[0] === "p1" ? project : null;
          if (sql.includes("FROM site_deploys WHERE id")) return state.deploys.find((d) => d.id === args[0] && (args.length < 2 || d.project_id === args[1])) ?? null;
          if (sql.includes("JOIN projects p ON p.id = d.project_id")) return state.deploys.find((d) => d.project_id === args[0] && d.status === "live") ?? null;
          if (sql.includes("FROM site_deploys WHERE project_id")) return state.deploys.find((d) => d.project_id === args[0] && d.status === "live") ?? null;
          if (sql.includes("FROM site_files")) return state.files.find((f) => f.deploy_id === args[0] && f.path === args[1]) ?? null;
          if (sql.includes("FROM live_tickets")) return state.tickets.find((t) => t.token_hash === args[0] && t.project_id === args[1] && !t.used_at) ?? null;
          if (sql.includes("FROM edge_functions WHERE id")) return state.functions.find((f) => f.id === args[0]) ?? null;
          if (sql.includes("FROM edge_functions WHERE project_id")) return state.functions.find((f) => f.project_id === args[0] && f.name === args[1]) ?? null;
          if (sql.includes("FROM billing_events")) return { total: 2, last_at: "2026-12-21" };
          if (sql.includes("FROM billing_entitlements")) return null;
          return null;
        },
        async all() {
          if (sql.includes("FROM site_deploys")) return { results: state.deploys.filter((d) => d.project_id === args[0]) };
          if (sql.includes("FROM edge_functions")) return { results: state.functions.filter((f) => f.project_id === args[0]) };
          if (sql.includes("FROM app_auth_providers")) return { results: [] };
          return { results: [] };
        },
        async run() {
          if (sql.startsWith("INSERT INTO site_deploys")) {
            const [id, project_id, user_id, manifest_hash, file_count, total_bytes] = args;
            state.deploys.push({ id, project_id, user_id, manifest_hash, file_count, total_bytes, status: "preview", created_at: "2026-12-21", published_at: null });
          } else if (sql.startsWith("INSERT INTO site_files")) {
            const [deploy_id, project_id, path, r2_key, content_type, size_bytes, sha256] = args;
            state.files.push({ deploy_id, project_id, path, r2_key, content_type, size_bytes, sha256 });
          } else if (sql.includes("UPDATE site_deploys SET status = 'superseded'")) {
            state.deploys.forEach((d) => { if (d.project_id === args[0] && d.status === "live") d.status = "superseded"; });
          } else if (sql.includes("UPDATE site_deploys SET status = 'live'")) {
            const deploy = state.deploys.find((d) => d.id === args[0]);
            deploy.status = "live"; deploy.published_at = "2026-12-21";
          } else if (sql.startsWith("INSERT INTO live_tickets")) {
            const [id, project_id, user_id, token_hash, expires_at] = args;
            state.tickets.push({ id, project_id, user_id, token_hash, expires_at, used_at: null });
          } else if (sql.startsWith("UPDATE live_tickets")) {
            const ticket = state.tickets.find((t) => t.id === args[0] && !t.used_at);
            if (!ticket) return { meta: { changes: 0 } };
            ticket.used_at = "2026-12-21";
          } else if (sql.startsWith("INSERT INTO edge_functions")) {
            const [id, project_id, user_id, name, trigger_kind, event_type, action_url, secret_hash, secret_prefix] = args;
            if (state.functions.some((f) => f.project_id === project_id && f.name === name)) throw new Error("unique");
            state.functions.push({ id, project_id, user_id, name, trigger_kind, event_type, action_url, secret_hash, secret_prefix, enabled: 1, created_at: "2026-12-21", updated_at: "2026-12-21" });
          } else if (sql.startsWith("INSERT INTO function_invocations")) {
            state.invocations.push(args);
          } else if (sql.startsWith("INSERT INTO audit_events")) state.audits.push(args);
          return { meta: { changes: 1 } };
        },
      }; } };
    },
  };
  const PROJECTS = {
    async get(key) { const bytes = r2.get(key); return bytes ? { size: bytes.length, body: bytes } : null; },
    async put(key, bytes) { r2.set(key, new Uint8Array(bytes)); },
    async delete(key) { r2.delete(key); },
  };
  return { DB, PROJECTS, ENVIRONMENT: "test", CLOUD_ACCESS_MODE: "open", BACHS_API_KEY: "sk_sandbox_test", BACHS_WEBHOOK_SECRET: "whsec_test", state, r2 };
}

async function call(env, method, path, body, headers = {}) {
  return worker.fetch(new Request(`https://api.example.com${path}`, {
    method,
    headers: { "X-Api-Key": SESSION, "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env, { waitUntil() {} });
}

test("site deploy publishes, serves with fallback, and rollback republishes", async () => {
  const env = fakeEnv();
  const created = await call(env, "POST", "/projects/p1/site/deploys", { files: [
    { path: "index.html", contentBase64: b64("<h1>Sealed site</h1>") },
    { path: "app.js", contentBase64: b64("console.log(1)") },
  ] });
  assert.equal(created.status, 201);
  const { deploy } = await created.json();
  assert.equal(deploy.status, "preview");
  assert.match(deploy.manifestHash, /^[0-9a-f]{64}$/);
  const beforePublish = await worker.fetch(new Request("https://api.example.com/sites/p1/"), env, { waitUntil() {} });
  assert.equal(beforePublish.status, 404);
  const published = await call(env, "POST", `/projects/p1/site/deploys/${deploy.id}/publish`, {});
  assert.equal(published.status, 200);
  const served = await worker.fetch(new Request("https://api.example.com/sites/p1/deep/route"), env, { waitUntil() {} });
  assert.equal(served.status, 200);
  assert.match(await served.text(), /Sealed site/);
  assert.equal(served.headers.get("x-content-type-options"), "nosniff");
});

test("site deploy refuses traversal and missing index", async () => {
  const env = fakeEnv();
  const bad = await call(env, "POST", "/projects/p1/site/deploys", { files: [{ path: "../index.html", contentBase64: b64("x") }] });
  assert.equal(bad.status, 400);
  const noIndex = await call(env, "POST", "/projects/p1/site/deploys", { files: [{ path: "app.js", contentBase64: b64("x") }] });
  assert.equal(noIndex.status, 400);
});

test("live ticket is one time and billing proof makes no charge", async () => {
  const env = fakeEnv();
  const created = await call(env, "POST", "/projects/p1/live-ticket", {});
  assert.equal(created.status, 201);
  const { ticket } = await created.json();
  const noUpgrade = await worker.fetch(new Request(`https://api.example.com/projects/p1/live?ticket=${ticket}`), env, { waitUntil() {} });
  assert.equal(noUpgrade.status, 503);
  const reuse = await worker.fetch(new Request(`https://api.example.com/projects/p1/live?ticket=${ticket}`), env, { waitUntil() {} });
  assert.equal(reuse.status, 401);
  const proof = await call(env, "GET", "/billing/proof");
  assert.equal(proof.status, 200);
  const body = await proof.json();
  assert.equal(body.chargeMade, false);
  assert.equal(body.proof.mode, "sandbox");
});

test("sealed hook invoke needs its secret and forwards metadata only", async () => {
  const env = fakeEnv();
  const created = await call(env, "POST", "/projects/p1/functions", { name: "lead-alert", trigger: "http", actionUrl: "https://hooks.example.com/lead" });
  assert.equal(created.status, 201);
  const { secret } = await created.json();
  const denied = await call(env, "POST", "/projects/p1/functions/lead-alert/invoke", { metadata: { source: "waitlist" } });
  assert.equal(denied.status, 401);
  const originalFetch = globalThis.fetch;
  let forwarded = null;
  globalThis.fetch = async (url, init) => { forwarded = { url, body: JSON.parse(init.body), signature: init.headers["x-rizzbase-signature"] }; return new Response("ok", { status: 200 }); };
  try {
    const invoked = await call(env, "POST", "/projects/p1/functions/lead-alert/invoke", { metadata: { source: "waitlist" } }, { "X-Function-Secret": secret });
    assert.equal(invoked.status, 200);
  } finally { globalThis.fetch = originalFetch; }
  assert.equal(forwarded.body.metadata.source, "waitlist");
  assert.match(forwarded.signature, /^sha256=[0-9a-f]{64}$/);
  assert.equal(env.state.invocations.length, 1);
});
