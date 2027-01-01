import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import {
  cleanPassportClient,
  cleanPassportScopes,
  parsePassportToken,
  passportProofMessage,
} from "../src/agentPassport.ts";

async function hash(key) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function hmac(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const SESSION = "rzb_sess_" + "aa".repeat(32);
const CLIENT = { name: "Jarvis Test Agent", version: "1.0", capabilities: ["mcp", "tools"] };

async function fakeEnv(enabled = true) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../../schema.sql", import.meta.url), "utf8"));
  sqlite.prepare(
    "INSERT INTO users (id, email, password_hash, email_verified_at) VALUES ('u1','owner@example.com','x',datetime('now'))"
  ).run();
  sqlite.prepare(
    "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ('s1','u1',?,datetime('now','+1 day'))"
  ).run(await hash(SESSION));
  sqlite.prepare(
    "INSERT INTO projects (id,user_id,name,r2_key) VALUES ('p1','u1','Journal','u1/p1/journal.rizz'),('p2','u1','Other','u1/p2/other.rizz')"
  ).run();
  sqlite.prepare(
    "INSERT INTO project_members (project_id,user_id,role) VALUES ('p1','u1','owner'),('p2','u1','owner')"
  ).run();
  sqlite.prepare(
    "INSERT INTO audit_events (id,project_id,actor_user_id,action,detail) VALUES ('a1','p1','u1','project.created','Journal')"
  ).run();
  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          const statement = sqlite.prepare(sql);
          return {
            async first() { return statement.get(...args) ?? null; },
            async all() { return { results: statement.all(...args) }; },
            async run() {
              const result = statement.run(...args);
              return { meta: { changes: Number(result.changes) } };
            },
          };
        },
      };
    },
  };
  return {
    sqlite,
    env: {
      DB,
      PROJECTS: { async put() {}, async get() { return null; }, async delete() {} },
      ENVIRONMENT: "test",
      AGENT_PASSPORT_ENABLED: enabled ? "true" : "false",
    },
  };
}

function call(env, method, path, { key, body, headers = {} } = {}) {
  return worker.fetch(new Request(`https://api.rizzbase.tech${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      ...(key ? { "X-Api-Key": key } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
  }), env, { waitUntil() {} });
}

test("passport helpers deny by default and token is self describing", () => {
  assert.equal(cleanPassportScopes(["admin"]), null);
  assert.deepEqual(cleanPassportScopes(["history:read"]), ["context:read", "history:read"]);
  assert.equal(cleanPassportClient({ name: "Human", capabilities: [] }), null);
  assert.ok(cleanPassportClient(CLIENT));
  assert.equal(parsePassportToken("rzb_passport_v1.bad." + "a".repeat(64)), null);
});

test("passport stays gated off until enabled", async () => {
  const { env } = await fakeEnv(false);
  const created = await call(env, "POST", "/agent-passports", {
    key: SESSION,
    body: { name: "Jarvis", scopes: ["context:read"], projectIds: ["p1"] },
  });
  assert.equal(created.status, 503);
  assert.equal((await created.json()).error.code, "PASSPORT_GATED");
  const listed = await call(env, "GET", "/agent-passports", { key: SESSION });
  assert.equal((await listed.json()).enabled, false);
});

test("AI only handshake mints scoped session with context history proposal receipts", async () => {
  const { env, sqlite } = await fakeEnv(true);
  const created = await call(env, "POST", "/agent-passports", {
    key: SESSION,
    body: {
      name: "Jarvis",
      scopes: ["context:read", "history:read", "projects:read", "receipts:read", "actions:propose"],
      projectIds: ["p1"],
      expiryDays: 30,
    },
  });
  assert.equal(created.status, 201);
  const issued = await created.json();
  const passport = issued.passport.token;
  const parsed = parsePassportToken(passport);
  assert.equal(parsed.manifest.protocol, "rizzbase-agent-passport/1");
  assert.deepEqual(parsed.manifest.projectIds, ["p1"]);
  const stored = sqlite.prepare("SELECT token_hash FROM agent_passports WHERE id=?")
    .get(issued.passport.id);
  assert.notEqual(stored.token_hash, passport);

  // A human cannot spend the passport directly, and browsers cannot handshake.
  assert.equal((await call(env, "GET", "/projects", { key: passport })).status, 403);
  assert.equal((await call(env, "POST", "/agent-passport/handshake/start", {
    body: { passport, client: CLIENT },
    headers: { Origin: "https://rizzbase.tech" },
  })).status, 403);

  const started = await call(env, "POST", "/agent-passport/handshake/start", {
    body: { passport, client: CLIENT },
  });
  assert.equal(started.status, 201);
  const challenge = await started.json();
  const proof = await hmac(
    parsed.secretHex,
    passportProofMessage(challenge.challengeId, challenge.nonce, CLIENT)
  );
  const completed = await call(env, "POST", "/agent-passport/handshake/complete", {
    body: {
      passport, client: CLIENT,
      challengeId: challenge.challengeId, nonce: challenge.nonce, proof,
    },
  });
  assert.equal(completed.status, 201);
  const session = await completed.json();
  assert.match(session.session.token, /^rzb_agent_session_/);
  assert.equal(session.context.projects.length, 1);
  assert.equal(session.context.projects[0].id, "p1");
  assert.ok(session.receipt.receiptHash);

  // Challenge cannot replay.
  assert.equal((await call(env, "POST", "/agent-passport/handshake/complete", {
    body: {
      passport, client: CLIENT,
      challengeId: challenge.challengeId, nonce: challenge.nonce, proof,
    },
  })).status, 401);

  const context = await call(env, "GET", "/agent-passport/context", {
    key: session.session.token,
  });
  assert.equal(context.status, 200);
  assert.equal((await call(env, "GET", "/projects", {
    key: session.session.token,
  })).status, 403);

  const mcp = await call(env, "POST", "/mcp", {
    key: session.session.token,
    body: {
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: {
        name: "rizzbase_action_propose",
        arguments: { action: "project.rename", projectId: "p1", reason: "Owner asked for a clearer name." },
      },
    },
  });
  assert.equal(mcp.status, 200);
  const mcpBody = await mcp.json();
  assert.equal(mcpBody.result.structuredContent.status, "pending_owner_approval");
  assert.equal(mcpBody.result.structuredContent.executed, false);
  assert.ok(mcpBody.result.structuredContent.receipt.id);

  const outside = await call(env, "POST", "/mcp", {
    key: session.session.token,
    body: {
      jsonrpc: "2.0", id: 2, method: "tools/call",
      params: { name: "rizzbase_project_metadata", arguments: { projectId: "p2" } },
    },
  });
  assert.equal((await outside.json()).result.isError, true);

  const receipts = await call(env, "GET", "/agent-passport/receipts", {
    key: session.session.token,
  });
  const receiptRows = (await receipts.json()).receipts;
  assert.ok(receiptRows.length >= 2);
  assert.equal(receiptRows[0].prevHash, receiptRows[1].receiptHash);

  const revoked = await call(env, "DELETE", `/agent-passports/${issued.passport.id}`, {
    key: SESSION,
  });
  assert.equal(revoked.status, 200);
  assert.equal((await call(env, "GET", "/agent-passport/context", {
    key: session.session.token,
  })).status, 401);
});
