import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";

// Verification and reset: hashed one time tokens, generic forgot
// answer, reset revokes sessions, email captured through a fetch stub.

function fakeEnv() {
  const users = [];
  const keys = [];
  const sessions = [];
  const tokens = [];
  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("FROM users WHERE email")) return users.find((u) => u.email === args[0]) ?? null;
              if (sql.includes("FROM users WHERE id")) return users.find((u) => u.id === args[0]) ?? null;
              if (sql.includes("FROM auth_tokens")) return tokens.find((t) => t.token_hash === args[0] && t.purpose === args[1] && !t.used_at) ?? null;
              if (sql.includes("FROM sessions")) return sessions.find((r) => r.token_hash === args[0] && !r.revoked_at) ?? null;
              if (sql.includes("FROM api_keys WHERE key_hash")) return keys.find((k) => k.key_hash === args[0] && !k.revoked_at) ?? null;
              if (sql.includes("COUNT(*)")) return { n: 0 };
              if (sql.includes("SUM(size_bytes)")) return { total: 0 };
              return null;
            },
            async all() { return { results: [] }; },
            async run() {
              if (sql.startsWith("INSERT INTO users")) users.push({ id: args[0], email: args[1], password_hash: args[2], created_at: "2026-12-12", email_verified_at: null });
              else if (sql.startsWith("INSERT INTO api_keys")) keys.push({ id: args[0], user_id: args[1], key_hash: args[2], name: args[3], revoked_at: null });
              else if (sql.startsWith("INSERT INTO sessions")) sessions.push({ id: args[0], user_id: args[1], token_hash: args[2], expires_at: args[3], revoked_at: null });
              else if (sql.startsWith("INSERT INTO auth_tokens")) tokens.push({ id: args[0], user_id: args[1], purpose: args[2], token_hash: args[3], expires_at: args[4], used_at: null });
              else if (sql.startsWith("UPDATE auth_tokens SET used_at")) {
                for (const t of tokens) {
                  if (sql.includes("WHERE id = ?") && t.id === args[0]) t.used_at = "now";
                  else if (sql.includes("purpose = ?") && t.user_id === args[0] && t.purpose === args[1]) t.used_at = "now";
                  else if (sql.includes("WHERE user_id = ? AND used_at") && t.user_id === args[0]) t.used_at = "now";
                }
              }
              else if (sql.startsWith("UPDATE users SET email_verified_at")) { const u = users.find((x) => x.id === args[0]); if (u && !u.email_verified_at) u.email_verified_at = "now"; }
              else if (sql.startsWith("UPDATE users SET password_hash")) { const u = users.find((x) => x.id === args[1]); if (u) u.password_hash = args[0]; }
              else if (sql.startsWith("UPDATE sessions SET revoked_at")) { for (const r of sessions) if ((r.user_id === args[0] && r.id !== args[1]) || r.id === args[0]) r.revoked_at = "now"; }
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
  return { env: { DB, PROJECTS: { async get() { return null; } }, ENVIRONMENT: "test", RESEND_API_KEY: "test-key" }, users, tokens, sessions };
}

function call(env, method, path, body, apiKey) {
  return worker.fetch(new Request(`https://api.rizzbase.tech${path}`, {
    method,
    body: body ? JSON.stringify(body) : undefined,
    headers: { "content-type": "application/json", ...(apiKey ? { "X-Api-Key": apiKey } : {}) },
  }), env);
}

test("verify once, forgot stays generic, reset revokes sessions", async () => {
  const mails = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    mails.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: "m1" }), { status: 200 });
  };
  try {
    const { env, users, tokens } = fakeEnv();
    const signup = await call(env, "POST", "/auth/signup", { email: "paul@example.com", password: "correct horse battery" });
    assert.equal(signup.status, 201);
    const signupBody = await signup.json();
    assert.equal(signupBody.user.emailVerified, false);
    assert.equal(signupBody.verificationEmailSent, true);
    assert.equal(mails.length, 1);
    assert.match(mails[0].text, /\/verify\?token=rzb_verify_/);
    const verifyToken = mails[0].text.match(/token=([^\s]+)/)[1];
    assert.ok(!tokens[0].token_hash.includes(verifyToken), "plain token stored");

    const bad = await call(env, "POST", "/auth/verify", { token: "rzb_verify_" + "00".repeat(32) });
    assert.equal(bad.status, 400);
    const good = await call(env, "POST", "/auth/verify", { token: verifyToken });
    assert.equal(good.status, 200);
    assert.equal((await good.json()).user.emailVerified, true);
    const again = await call(env, "POST", "/auth/verify", { token: verifyToken });
    assert.equal(again.status, 400, "token worked twice");

    const login = await call(env, "POST", "/auth/login", { email: "paul@example.com", password: "correct horse battery" });
    const session = (await login.json()).key.apiKey;
    const me = await call(env, "GET", "/auth/me", null, session);
    assert.equal((await me.json()).user.emailVerified, true);
    const resend = await call(env, "POST", "/auth/resend-verification", {}, session);
    assert.equal((await resend.json()).alreadyVerified, true);

    const unknown = await call(env, "POST", "/auth/forgot-password", { email: "ghost@example.com" });
    const known = await call(env, "POST", "/auth/forgot-password", { email: "paul@example.com" });
    assert.equal(unknown.status, 200);
    assert.deepEqual(await unknown.json(), await known.json());
    assert.equal(mails.length, 2, "mail sent for unknown account");
    const resetToken = mails[1].text.match(/token=([^\s]+)/)[1];
    assert.match(mails[1].text, /\/reset-password\?token=rzb_reset_/);

    const short = await call(env, "POST", "/auth/reset-password", { token: resetToken, password: "short" });
    assert.equal(short.status, 400);
    const reset = await call(env, "POST", "/auth/reset-password", { token: resetToken, password: "a brand new password" });
    assert.equal(reset.status, 200);
    const reuse = await call(env, "POST", "/auth/reset-password", { token: resetToken, password: "another new password" });
    assert.equal(reuse.status, 400);
    const staleSession = await call(env, "GET", "/usage", null, session);
    assert.equal(staleSession.status, 401, "session survived reset");
    const oldLogin = await call(env, "POST", "/auth/login", { email: "paul@example.com", password: "correct horse battery" });
    assert.equal(oldLogin.status, 401);
    const newLogin = await call(env, "POST", "/auth/login", { email: "paul@example.com", password: "a brand new password" });
    assert.equal(newLogin.status, 200);
    assert.equal(users.length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});
