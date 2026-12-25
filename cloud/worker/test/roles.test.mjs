import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";
import { cleanInviteRole, roleAllows } from "../src/roles.ts";

async function hash(key) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(key)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

const KEYS = {
  owner: "rzb_sess_" + "aa".repeat(32),
  editor: "rzb_sess_" + "bb".repeat(32),
  viewer: "rzb_" + "cc".repeat(32),
  outsider: "rzb_" + "dd".repeat(32),
};
const HASHES = {};
for (const [name, key] of Object.entries(KEYS)) HASHES[await hash(key)] = name;
const USERS = {
  owner: { id: "u1", email: "owner@example.com", email_verified_at: "2026-12-12" },
  editor: { id: "u2", email: "editor@example.com", email_verified_at: "2026-12-12" },
  viewer: { id: "u3", email: "viewer@example.com", email_verified_at: "2026-12-12" },
  outsider: { id: "u4", email: "outsider@example.com", email_verified_at: "2026-12-12" },
};

function fakeEnv() {
  const project = {
    id: "p1",
    user_id: "u1",
    name: "Journal",
    r2_key: "u1/p1/journal.rizz",
    size_bytes: 3,
    version: 1,
    created_at: "2026-12-12",
    updated_at: "2026-12-12",
  };
  const members = [
    { project_id: "p1", user_id: "u1", role: "owner", created_at: "2026-12-12" },
    { project_id: "p1", user_id: "u2", role: "editor", created_at: "2026-12-12" },
    { project_id: "p1", user_id: "u3", role: "viewer", created_at: "2026-12-12" },
  ];
  const audit = [];
  const objects = new Map([["u1/p1/journal.rizz", new Uint8Array([1, 2, 3])]]);
  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("FROM sessions") || sql.includes("FROM api_keys")) {
                const name = HASHES[args[0]];
                return name ? { id: "k-" + name, user_id: USERS[name].id } : null;
              }
              if (sql.includes("FROM project_members")) {
                return (
                  members.find(
                    (m) => m.project_id === args[0] && m.user_id === args[1]
                  ) ?? null
                );
              }
              if (sql.includes("FROM users WHERE email")) {
                return (
                  Object.values(USERS).find((u) => u.email === args[0]) ?? null
                );
              }
              if (sql.includes("SUM(size_bytes)")) return { total: 3 };
              if (sql.includes("FROM projects WHERE id")) {
                return args[0] === project.id ? { ...project } : null;
              }
              if (sql.includes("FROM storage_objects")) return null;
              return null;
            },
            async all() {
              if (sql.includes("JOIN users")) {
                return {
                  results: members.map((m) => ({
                    user_id: m.user_id,
                    email: Object.values(USERS).find((u) => u.id === m.user_id).email,
                    role: m.role,
                    created_at: m.created_at,
                  })),
                };
              }
              if (sql.includes("FROM audit_events")) return { results: audit };
              if (sql.includes("JOIN project_members")) {
                const mine = members.filter((m) => m.user_id === args[0]);
                return {
                  results: mine.map((m) => ({ ...project, role: m.role })),
                };
              }
              return { results: [] };
            },
            async run() {
              if (sql.startsWith("INSERT INTO project_members")) {
                const [project_id, user_id, role] = args;
                const existing = members.find(
                  (m) => m.project_id === project_id && m.user_id === user_id
                );
                if (existing) existing.role = role;
                else members.push({ project_id, user_id, role, created_at: "2026-12-12" });
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("DELETE FROM project_members")) {
                const index = members.findIndex(
                  (m) => m.project_id === args[0] && m.user_id === args[1]
                );
                if (index < 0) return { meta: { changes: 0 } };
                members.splice(index, 1);
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("INSERT INTO audit_events")) {
                audit.push({
                  id: args[0],
                  actor_user_id: args[2],
                  action: args[3],
                  target_user_id: args[4],
                  detail: args[5],
                  created_at: "2026-12-12",
                });
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("INSERT INTO storage_objects")) {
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
    async put(key, bytes) {
      objects.set(key, new Uint8Array(bytes));
    },
    async get(key) {
      const bytes = objects.get(key);
      return bytes ? { body: bytes, size: bytes.byteLength } : null;
    },
    async delete(key) {
      objects.delete(key);
    },
  };
  return { env: { DB, PROJECTS, ENVIRONMENT: "test" }, members, audit };
}

function call(env, who, method, path, body, headers = {}) {
  return worker.fetch(
    new Request(`https://api.rizzbase.tech${path}`, {
      method,
      body,
      headers: { "X-Api-Key": KEYS[who], ...headers },
    }),
    env
  );
}

test("role ladder denies by default", () => {
  assert.equal(roleAllows("viewer", "read"), true);
  assert.equal(roleAllows("viewer", "write"), false);
  assert.equal(roleAllows("editor", "write"), true);
  assert.equal(roleAllows("editor", "manage"), false);
  assert.equal(roleAllows("owner", "manage"), true);
  assert.equal(roleAllows(null, "read"), false);
  assert.equal(cleanInviteRole("owner"), null);
  assert.equal(cleanInviteRole("editor"), "editor");
});

test("viewer reads, editor writes, outsider sees nothing", async () => {
  const { env } = fakeEnv();
  assert.equal((await call(env, "viewer", "GET", "/projects/p1/file")).status, 200);
  const viewerWrite = await call(
    env, "viewer", "PUT", "/projects/p1/objects/a.enc", new Uint8Array([1])
  );
  assert.equal(viewerWrite.status, 403);
  assert.equal((await viewerWrite.json()).error.code, "FORBIDDEN");

  const editorWrite = await call(
    env, "editor", "PUT", "/projects/p1/objects/a.enc", new Uint8Array([1])
  );
  assert.equal(editorWrite.status, 201);

  assert.equal((await call(env, "outsider", "GET", "/projects/p1/file")).status, 404);
  assert.equal((await call(env, "outsider", "GET", "/projects/p1/members")).status, 404);

  const listed = await call(env, "viewer", "GET", "/projects");
  const projects = (await listed.json()).projects;
  assert.equal(projects.length, 1);
  assert.equal(projects[0].role, "viewer");
});

test("only owner manages members, changes audit", async () => {
  const { env, members, audit } = fakeEnv();
  const editorAdd = await call(
    env, "editor", "POST", "/projects/p1/members",
    JSON.stringify({ email: "outsider@example.com", role: "viewer" }),
    { "content-type": "application/json" }
  );
  assert.equal(editorAdd.status, 403);

  const ownerAdd = await call(
    env, "owner", "POST", "/projects/p1/members",
    JSON.stringify({ email: "outsider@example.com", role: "viewer" }),
    { "content-type": "application/json" }
  );
  assert.equal(ownerAdd.status, 201);
  assert.equal(members.length, 4);

  const badRole = await call(
    env, "owner", "POST", "/projects/p1/members",
    JSON.stringify({ email: "outsider@example.com", role: "owner" }),
    { "content-type": "application/json" }
  );
  assert.equal(badRole.status, 400);

  const removeOwner = await call(env, "owner", "DELETE", "/projects/p1/members/u1");
  assert.equal(removeOwner.status, 400);

  const removed = await call(env, "owner", "DELETE", "/projects/p1/members/u4");
  assert.equal(removed.status, 200);
  assert.equal(members.length, 3);
  assert.deepEqual(audit.map((event) => event.action), ["member.add", "member.remove"]);

  assert.equal((await call(env, "editor", "GET", "/projects/p1/audit")).status, 403);
  const auditRead = await call(env, "owner", "GET", "/projects/p1/audit");
  assert.equal((await auditRead.json()).events.length, 2);
});
