import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";

// Login must never mint an API key. Two logins rotate one session, the
// keys table stays empty, the old token dies, logout kills the new one.

function fakeEnv() {
  const users = [];
  const keys = [];
  const sessions = [];
  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("FROM users WHERE email")) {
                return users.find((u) => u.email === args[0]) ?? null;
              }
              if (sql.includes("FROM users WHERE id")) {
                return users.find((u) => u.id === args[0]) ?? null;
              }
              if (sql.includes("FROM sessions")) {
                return (
                  sessions.find(
                    (row) => row.token_hash === args[0] && !row.revoked_at
                  ) ?? null
                );
              }
              if (sql.includes("FROM api_keys WHERE key_hash")) {
                return keys.find((k) => k.key_hash === args[0] && !k.revoked_at) ?? null;
              }
              if (sql.includes("FROM api_keys WHERE id")) {
                return keys.find((k) => k.id === args[0]) ?? null;
              }
              if (sql.includes("COUNT(*)")) return { n: 0 };
              if (sql.includes("SUM(size_bytes)")) return { total: 0 };
              return null;
            },
            async all() {
              if (sql.includes("FROM api_keys")) return { results: keys };
              return { results: [] };
            },
            async run() {
              if (sql.startsWith("INSERT INTO users")) {
                users.push({ id: args[0], email: args[1], password_hash: args[2], created_at: "2026-12-12" });
              } else if (sql.startsWith("INSERT INTO api_keys")) {
                keys.push({ id: args[0], user_id: args[1], key_hash: args[2], name: args[3], created_at: "2026-12-12", last_used_at: null, revoked_at: null });
              } else if (sql.startsWith("INSERT INTO sessions")) {
                sessions.push({ id: args[0], user_id: args[1], token_hash: args[2], expires_at: args[3], revoked_at: null });
              } else if (sql.startsWith("UPDATE sessions SET revoked_at")) {
                for (const row of sessions) {
                  if ((row.user_id === args[0] && row.id !== args[1]) || row.id === args[0]) row.revoked_at = "now";
                }
              }
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
  return {
    env: { DB, PROJECTS: { async get() { return null; } }, ENVIRONMENT: "test" },
    keys,
    sessions,
  };
}

function call(env, method, path, body, apiKey) {
  return worker.fetch(
    new Request(`https://api.rizzbase.tech${path}`, {
      method,
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        "content-type": "application/json",
        ...(apiKey ? { "X-Api-Key": apiKey } : {}),
      },
    }),
    env
  );
}

test("login rotates a session and creates no API key", async () => {
  const { env, keys, sessions } = fakeEnv();
  const signup = await call(env, "POST", "/auth/signup", {
    email: "paul@example.com",
    password: "correct horse battery",
  });
  assert.equal(signup.status, 201);
  const signupBody = await signup.json();
  // Sign up lands on a dashboard session, not the Default API key, so
  // session only routes like admin work straight after sign up.
  assert.match(signupBody.key.apiKey, /^rzb_sess_/);
  assert.equal(signupBody.session.apiKey, signupBody.key.apiKey);
  assert.equal(signupBody.defaultKey.name, "Default");
  assert.equal(keys.length, 1);
  assert.equal(keys[0].name, "Default");

  const first = await call(env, "POST", "/auth/login", {
    email: "paul@example.com",
    password: "correct horse battery",
  });
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  assert.match(firstBody.key.apiKey, /^rzb_sess_/);
  assert.equal(keys.length, 1, "login minted an API key");

  const second = await call(env, "POST", "/auth/login", {
    email: "paul@example.com",
    password: "correct horse battery",
  });
  const secondBody = await second.json();
  assert.notEqual(secondBody.key.apiKey, firstBody.key.apiKey);
  assert.equal(keys.length, 1, "second login minted an API key");
  assert.equal(sessions.filter((row) => !row.revoked_at).length, 1);

  const stale = await call(env, "GET", "/usage", null, firstBody.key.apiKey);
  assert.equal(stale.status, 401);
  const fresh = await call(env, "GET", "/usage", null, secondBody.key.apiKey);
  assert.equal(fresh.status, 200);

  const listed = await call(env, "GET", "/keys", null, secondBody.key.apiKey);
  assert.deepEqual(
    (await listed.json()).keys.map((key) => key.name),
    ["Default"]
  );

  const logout = await call(env, "POST", "/auth/logout", {}, secondBody.key.apiKey);
  assert.equal(logout.status, 200);
  const after = await call(env, "GET", "/usage", null, secondBody.key.apiKey);
  assert.equal(after.status, 401);
});
