import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import {
  cleanOrganisationInviteRole,
  organisationRoleAllows,
} from "../src/organisations.ts";
import {
  cleanMachineKeyScopes,
  machineRouteScope,
} from "../src/machineKeys.ts";

async function hash(key) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(key)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

const SESSIONS = {
  owner: "rzb_sess_" + "aa".repeat(32),
  admin: "rzb_sess_" + "bb".repeat(32),
  member: "rzb_sess_" + "cc".repeat(32),
  outsider: "rzb_sess_" + "dd".repeat(32),
  invitee: "rzb_sess_" + "ee".repeat(32),
};
const USERS = {
  owner: ["u1", "owner@example.com"],
  admin: ["u2", "admin@example.com"],
  member: ["u3", "member@example.com"],
  outsider: ["u4", "outsider@example.com"],
  invitee: ["u5", "invitee@example.com"],
};

async function fakeEnv() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    readFileSync(new URL("../../schema.sql", import.meta.url), "utf8")
  );
  for (const [name, [id, email]] of Object.entries(USERS)) {
    sqlite
      .prepare("INSERT INTO users (id, email, password_hash, email_verified_at) VALUES (?, ?, 'x', datetime('now'))")
      .run(id, email);
    sqlite
      .prepare(
        "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, datetime('now', '+1 day'))"
      )
      .run(`s-${name}`, id, await hash(SESSIONS[name]));
  }
  sqlite
    .prepare(
      "INSERT INTO projects (id, user_id, name, r2_key) VALUES ('p1', 'u1', 'Journal', 'u1/p1/journal.rizz'), ('p2', 'u1', 'Other', 'u1/p2/other.rizz')"
    )
    .run();
  sqlite
    .prepare(
      "INSERT INTO project_members (project_id, user_id, role) VALUES ('p1', 'u1', 'owner'), ('p2', 'u1', 'owner')"
    )
    .run();

  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          const statement = sqlite.prepare(sql);
          return {
            async first() {
              return statement.get(...args) ?? null;
            },
            async all() {
              return { results: statement.all(...args) };
            },
            async run() {
              const result = statement.run(...args);
              return { meta: { changes: Number(result.changes) } };
            },
          };
        },
      };
    },
  };
  const objects = new Map();
  const PROJECTS = {
    async put(key, bytes) {
      objects.set(key, bytes);
    },
    async get(key) {
      const body = objects.get(key);
      return body ? { body, size: body.byteLength ?? body.length } : null;
    },
    async delete(key) {
      objects.delete(key);
    },
  };
  return {
    env: { DB, PROJECTS, ENVIRONMENT: "test" },
    sqlite,
  };
}

function call(env, key, method, path, body, headers = {}) {
  return worker.fetch(
    new Request(`https://api.rizzbase.tech${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        "X-Api-Key": key,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
    }),
    env,
    { waitUntil() {} }
  );
}

const sealed = JSON.stringify({
  v: 1,
  alg: "AES-256-GCM",
  kdf: "PBKDF2-SHA-256",
  iterations: 600000,
  salt: "AAAAAAAAAAAAAAAAAAAAAA==",
  iv: "AAAAAAAAAAAAAAAA",
  ciphertext: "AAAAAAAAAAAAAAAAAAAAAA==",
});

test("organisation and machine helpers deny by default", () => {
  assert.equal(organisationRoleAllows("viewer", "read"), true);
  assert.equal(organisationRoleAllows("member", "manage"), false);
  assert.equal(organisationRoleAllows("admin", "manage"), true);
  assert.equal(organisationRoleAllows("admin", "own"), false);
  assert.equal(cleanOrganisationInviteRole("owner"), null);
  assert.equal(cleanMachineKeyScopes(["records:read", "admin"]), null);
  assert.equal(
    machineRouteScope("DELETE", "projects/:id/collections/:collection/records/:recordId"),
    "records:delete"
  );
  assert.equal(machineRouteScope("GET", "billing/status"), null);
  assert.equal(machineRouteScope("POST", "machine-keys"), null);
});

test("organisations enforce roles, invites, last owner and project attach", async () => {
  const { env, sqlite } = await fakeEnv();
  const created = await call(env, SESSIONS.owner, "POST", "/organisations", {
    name: "ADITH",
  });
  assert.equal(created.status, 201);
  const org = (await created.json()).organisation;
  assert.equal(org.role, "owner");

  assert.equal(
    (await call(env, SESSIONS.outsider, "GET", `/organisations/${org.id}`)).status,
    404
  );
  assert.equal(
    (
      await call(env, SESSIONS.owner, "POST", `/organisations/${org.id}/members`, {
        email: "admin@example.com",
        role: "admin",
      })
    ).status,
    201
  );
  assert.equal(
    (
      await call(env, SESSIONS.admin, "POST", `/organisations/${org.id}/members`, {
        email: "member@example.com",
        role: "member",
      })
    ).status,
    201
  );
  assert.equal(
    (
      await call(env, SESSIONS.member, "PUT", `/organisations/${org.id}`, {
        name: "Nope",
      })
    ).status,
    403
  );
  assert.equal(
    (
      await call(env, SESSIONS.admin, "POST", `/organisations/${org.id}/members`, {
        email: "outsider@example.com",
        role: "owner",
      })
    ).status,
    403
  );
  assert.equal(
    (
      await call(env, SESSIONS.owner, "DELETE", `/organisations/${org.id}/members/u1`)
    ).status,
    400
  );

  const inviteResponse = await call(
    env,
    SESSIONS.admin,
    "POST",
    `/organisations/${org.id}/invites`,
    { email: "invitee@example.com", role: "viewer" }
  );
  assert.equal(inviteResponse.status, 201);
  const invite = (await inviteResponse.json()).invite;
  assert.match(invite.token, /^rzb_org_invite_/);
  const stored = sqlite
    .prepare("SELECT token_hash FROM organisation_invites WHERE id = ?")
    .get(invite.id);
  assert.notEqual(stored.token_hash, invite.token);
  assert.equal(
    (
      await call(env, SESSIONS.outsider, "POST", "/organisations/invites/accept", {
        token: invite.token,
      })
    ).status,
    403
  );
  const accepted = await call(
    env,
    SESSIONS.invitee,
    "POST",
    "/organisations/invites/accept",
    { token: invite.token }
  );
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).role, "viewer");
  assert.equal(
    (
      await call(env, SESSIONS.invitee, "POST", "/organisations/invites/accept", {
        token: invite.token,
      })
    ).status,
    404
  );

  const attached = await call(
    env,
    SESSIONS.owner,
    "PUT",
    "/projects/p1/organisation",
    { organisationId: org.id }
  );
  assert.equal(attached.status, 200);
  assert.equal((await attached.json()).project.organisationId, org.id);
  // Organisation membership alone does not open the project.
  assert.equal(
    (await call(env, SESSIONS.admin, "GET", "/projects/p1/file")).status,
    404
  );
  const actions = sqlite
    .prepare("SELECT action FROM audit_events ORDER BY created_at, rowid")
    .all()
    .map((row) => row.action);
  assert.ok(actions.includes("organisation.create"));
  assert.ok(actions.includes("organisation.invite.accept"));
  assert.ok(actions.includes("project.organisation.attach"));
});

test("machine keys stay inside scopes and project allowlist", async () => {
  const { env, sqlite } = await fakeEnv();
  const org = (
    await (
      await call(env, SESSIONS.owner, "POST", "/organisations", { name: "Ops" })
    ).json()
  ).organisation;
  await call(env, SESSIONS.owner, "PUT", "/projects/p1/organisation", {
    organisationId: org.id,
  });

  const created = await call(env, SESSIONS.owner, "POST", "/machine-keys", {
    name: "Billing worker",
    scopes: ["projects:read", "records:read", "records:write", "usage:read"],
    projectIds: ["p1"],
    organisationId: org.id,
  });
  assert.equal(created.status, 201);
  const key = (await created.json()).key;
  assert.match(key.apiKey, /^rzb_m2m_/);
  const stored = sqlite
    .prepare("SELECT key_hash FROM machine_keys WHERE id = ?")
    .get(key.id);
  assert.notEqual(stored.key_hash, key.apiKey);

  const projects = await call(env, key.apiKey, "GET", "/projects");
  assert.deepEqual(
    (await projects.json()).projects.map((project) => project.id),
    ["p1"]
  );
  assert.equal((await call(env, key.apiKey, "GET", "/usage")).status, 200);
  assert.equal(
    (
      await call(
        env,
        key.apiKey,
        "POST",
        "/projects/p1/collections/notes/records",
        { id: "r1", sealed }
      )
    ).status,
    201
  );
  assert.equal(
    (
      await call(
        env,
        key.apiKey,
        "GET",
        "/projects/p1/collections/notes/records/r1"
      )
    ).status,
    200
  );
  assert.equal(
    (
      await call(
        env,
        key.apiKey,
        "DELETE",
        "/projects/p1/collections/notes/records/r1"
      )
    ).status,
    403
  );
  assert.equal(
    (
      await call(
        env,
        key.apiKey,
        "GET",
        "/projects/p2/collections/notes/records"
      )
    ).status,
    404
  );
  assert.equal((await call(env, key.apiKey, "GET", "/billing/status")).status, 403);
  assert.equal((await call(env, key.apiKey, "GET", "/machine-keys")).status, 403);
  assert.equal(
    (
      await call(env, key.apiKey, "GET", "/projects", undefined, {
        Origin: "https://example.com",
      })
    ).status,
    403
  );

  const rotated = await call(
    env,
    SESSIONS.owner,
    "POST",
    `/machine-keys/${key.id}/rotate`
  );
  assert.equal(rotated.status, 201);
  const rotatedKey = (await rotated.json()).key;
  assert.notEqual(rotatedKey.apiKey, key.apiKey);
  assert.equal((await call(env, key.apiKey, "GET", "/projects")).status, 401);
  assert.equal((await call(env, rotatedKey.apiKey, "GET", "/projects")).status, 200);
  assert.equal(
    (
      await call(env, SESSIONS.owner, "DELETE", `/machine-keys/${rotatedKey.id}`)
    ).status,
    200
  );
  assert.equal((await call(env, rotatedKey.apiKey, "GET", "/projects")).status, 401);
});
