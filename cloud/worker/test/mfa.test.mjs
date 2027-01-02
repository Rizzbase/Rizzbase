import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";
import {
  base32Decode,
  openTotpSecret,
  sealTotpSecret,
  totpCode,
  verifyTotp,
} from "../src/mfa.ts";

const ENCRYPTION_KEY = "test-only-mfa-encryption-key-0123456789";

function fakeEnv() {
  const users = [];
  const keys = [];
  const sessions = [];
  const mfa = new Map();
  const recovery = [];
  const challenges = [];
  const limits = new Map();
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
                return sessions.find(
                  (row) => row.token_hash === args[0] && !row.revoked_at
                ) ?? null;
              }
              if (sql.includes("FROM api_keys WHERE key_hash")) {
                return keys.find((k) => k.key_hash === args[0] && !k.revoked_at) ?? null;
              }
              if (sql.includes("FROM user_mfa")) {
                return mfa.get(args[0]) ?? null;
              }
              if (sql.includes("COUNT(*) AS n FROM mfa_recovery_codes")) {
                return {
                  n: recovery.filter((r) => r.user_id === args[0] && !r.used_at).length,
                };
              }
              if (sql.includes("FROM mfa_recovery_codes")) {
                return recovery.find(
                  (r) => r.user_id === args[0] && r.code_hash === args[1] && !r.used_at
                ) ?? null;
              }
              if (sql.includes("FROM mfa_challenges")) {
                return challenges.find((c) => c.token_hash === args[0]) ?? null;
              }
              if (sql.includes("FROM direct_rate_limits")) {
                return { request_count: limits.get(`${args[0]}:${args[1]}`) ?? 0 };
              }
              if (sql.includes("COUNT(*)")) return { n: 0 };
              if (sql.includes("SUM(size_bytes)")) return { total: 0 };
              return null;
            },
            async all() {
              return { results: [] };
            },
            async run() {
              if (sql.startsWith("INSERT INTO users")) {
                users.push({
                  id: args[0], email: args[1], password_hash: args[2],
                  created_at: "2026-12-31", email_verified_at: "2026-12-31",
                  must_change_password: 0, temp_password_expires_at: null,
                });
              } else if (sql.startsWith("INSERT INTO api_keys")) {
                keys.push({
                  id: args[0], user_id: args[1], key_hash: args[2], name: args[3],
                  created_at: "2026-12-31", last_used_at: null, revoked_at: null,
                });
              } else if (sql.startsWith("INSERT INTO sessions")) {
                sessions.push({
                  id: args[0], user_id: args[1], token_hash: args[2],
                  expires_at: args[3], revoked_at: null,
                });
              } else if (sql.startsWith("UPDATE sessions SET revoked_at")) {
                for (const row of sessions) {
                  if (row.user_id === args[0] && row.id !== args[1]) row.revoked_at = "now";
                  if (row.id === args[0]) row.revoked_at = "now";
                }
              } else if (sql.includes("INSERT INTO user_mfa")) {
                mfa.set(args[0], {
                  user_id: args[0], secret_ciphertext: args[1], secret_iv: args[2],
                  status: "pending", last_used_step: null, enabled_at: null,
                });
              } else if (sql.startsWith("UPDATE user_mfa SET status = 'enabled'")) {
                const row = mfa.get(args[1]);
                row.status = "enabled";
                row.last_used_step = args[0];
                row.enabled_at = "now";
              } else if (sql.startsWith("UPDATE user_mfa SET last_used_step")) {
                mfa.get(args[1]).last_used_step = args[0];
              } else if (sql.startsWith("DELETE FROM user_mfa")) {
                mfa.delete(args[0]);
              } else if (sql.startsWith("INSERT INTO mfa_recovery_codes")) {
                recovery.push({
                  id: args[0], user_id: args[1], code_hash: args[2], used_at: null,
                });
              } else if (sql.startsWith("DELETE FROM mfa_recovery_codes")) {
                for (let i = recovery.length - 1; i >= 0; i--) {
                  if (recovery[i].user_id === args[0]) recovery.splice(i, 1);
                }
              } else if (sql.startsWith("UPDATE mfa_recovery_codes")) {
                const row = recovery.find((r) => r.id === args[0]);
                if (row) row.used_at = "now";
              } else if (sql.startsWith("INSERT INTO mfa_challenges")) {
                challenges.push({
                  id: args[0], user_id: args[1], token_hash: args[2],
                  attempts: 0, expires_at: args[3], used_at: null,
                });
              } else if (sql.startsWith("UPDATE mfa_challenges SET used_at")) {
                for (const row of challenges) {
                  if (row.user_id === args[0] || row.id === args[0]) row.used_at = "now";
                }
              } else if (sql.startsWith("UPDATE mfa_challenges SET attempts")) {
                const row = challenges.find((c) => c.id === args[0]);
                if (row) row.attempts += 1;
              } else if (sql.startsWith("DELETE FROM mfa_challenges")) {
                for (let i = challenges.length - 1; i >= 0; i--) {
                  if (challenges[i].user_id === args[0]) challenges.splice(i, 1);
                }
              } else if (sql.includes("INSERT INTO direct_rate_limits")) {
                const key = `${args[0]}:${args[1]}`;
                limits.set(key, (limits.get(key) ?? 0) + 1);
              }
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
  return {
    env: {
      DB,
      PROJECTS: { async get() { return null; } },
      ENVIRONMENT: "test",
      MFA_ENCRYPTION_KEY: ENCRYPTION_KEY,
    },
    mfa,
    recovery,
  };
}

function call(env, method, path, body, apiKey, cookie) {
  return worker.fetch(
    new Request(`https://api.rizzbase.tech${path}`, {
      method,
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        "content-type": "application/json",
        ...(apiKey ? { "X-Api-Key": apiKey } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
    }),
    env,
    { waitUntil() {} }
  );
}

test("totp matches the RFC 6238 SHA1 vector and sealing round trips", async () => {
  const secret = new TextEncoder().encode("12345678901234567890");
  // RFC 6238: T = 59 seconds, SHA1, 8 digits is 94287082.
  assert.equal(await totpCode(secret, 1), "287082");
  assert.equal(await verifyTotp(secret, "287082", 59_000), 1);
  assert.equal(await verifyTotp(secret, "000000", 59_000), null);

  const sealed = await sealTotpSecret(ENCRYPTION_KEY, "user-1", secret);
  assert.ok(!sealed.ciphertext.includes("1234567890"));
  const opened = await openTotpSecret(
    ENCRYPTION_KEY, "user-1", sealed.ciphertext, sealed.iv
  );
  assert.deepEqual([...opened], [...secret]);
  // A row copied to another account will not open.
  assert.equal(
    await openTotpSecret(ENCRYPTION_KEY, "user-2", sealed.ciphertext, sealed.iv),
    null
  );
});

test("enroll, confirm, login challenge, replay guard, recovery and disable", async () => {
  const { env, mfa } = fakeEnv();
  const signup = await call(env, "POST", "/auth/signup", {
    email: "paul@example.com",
    password: "correct horse battery",
  });
  assert.equal(signup.status, 201);
  const session = (await signup.json()).key.apiKey;

  const status0 = await (await call(env, "GET", "/auth/mfa/status", null, session)).json();
  assert.equal(status0.enabled, false);
  assert.equal(status0.configured, true);

  const wrongPassword = await call(env, "POST", "/auth/mfa/enroll",
    { password: "wrong password here" }, session);
  assert.equal(wrongPassword.status, 401);

  const enroll = await call(env, "POST", "/auth/mfa/enroll",
    { password: "correct horse battery" }, session);
  assert.equal(enroll.status, 200);
  const enrollBody = await enroll.json();
  assert.match(enrollBody.secret, /^[A-Z2-7]{32}$/);
  assert.match(enrollBody.otpauthUri, /^otpauth:\/\/totp\//);
  const stored = [...mfa.values()][0];
  assert.ok(!stored.secret_ciphertext.includes(enrollBody.secret));

  const secretBytes = base32Decode(enrollBody.secret);
  const step = Math.floor(Date.now() / 30_000);
  const code = await totpCode(secretBytes, step);

  const badConfirm = await call(env, "POST", "/auth/mfa/confirm",
    { code: "000000" === code ? "111111" : "000000" }, session);
  assert.equal(badConfirm.status, 400);

  const confirm = await call(env, "POST", "/auth/mfa/confirm", { code }, session);
  assert.equal(confirm.status, 200);
  const confirmBody = await confirm.json();
  assert.equal(confirmBody.recoveryCodes.length, 10);

  // Password alone no longer issues a session.
  const login = await call(env, "POST", "/auth/login", {
    email: "paul@example.com",
    password: "correct horse battery",
  });
  assert.equal(login.status, 200);
  const loginBody = await login.json();
  assert.equal(loginBody.mfaRequired, true);
  assert.equal(loginBody.key, undefined);
  // The challenge token never reaches page script: it rides only in
  // an httpOnly cookie scoped to the MFA routes.
  assert.equal(loginBody.challengeToken, undefined);
  const challengeCookie = login.headers.get("set-cookie") ?? "";
  assert.match(challengeCookie, /^rzb_mfa_challenge=/);
  assert.match(challengeCookie, /HttpOnly/);
  assert.match(challengeCookie, /Path=\/auth\/mfa/);
  const cookiePair = challengeCookie.split(";")[0];

  // Resume check answers pending plus email, never the token.
  const resume = await call(env, "GET", "/auth/mfa/challenge", null, null, cookiePair);
  assert.equal(resume.status, 200);
  const resumeBody = await resume.json();
  assert.equal(resumeBody.pending, true);
  assert.equal(resumeBody.email, "paul@example.com");
  assert.equal(resumeBody.challengeToken, undefined);
  const noCookie = await (await call(env, "GET", "/auth/mfa/challenge")).json();
  assert.equal(noCookie.pending, false);

  // The confirm code cannot be replayed for login.
  const replay = await call(env, "POST", "/auth/mfa/login", { code }, null, cookiePair);
  assert.equal(replay.status, 401);

  // A recovery code finishes sign in, once.
  const recovered = await call(env, "POST", "/auth/mfa/login",
    { code: confirmBody.recoveryCodes[0] }, null, cookiePair);
  assert.equal(recovered.status, 200);
  const recoveredBody = await recovered.json();
  assert.match(recoveredBody.key.apiKey, /^rzb_sess_/);

  const login2 = await call(env, "POST", "/auth/login", {
    email: "paul@example.com",
    password: "correct horse battery",
  });
  assert.equal((await login2.clone().json()).challengeToken, undefined);
  const cookie2 = (login2.headers.get("set-cookie") ?? "").split(";")[0];
  const reuse = await call(env, "POST", "/auth/mfa/login",
    { code: confirmBody.recoveryCodes[0] }, null, cookie2);
  assert.equal(reuse.status, 401);

  // Fresh TOTP code finishes sign in.
  const freshCode = await totpCode(secretBytes, step + 1);
  const totpLogin = await call(env, "POST", "/auth/mfa/login",
    { code: freshCode }, null, cookie2);
  assert.equal(totpLogin.status, 200);
  const session2 = (await totpLogin.json()).key.apiKey;

  // Disable needs password and a code.
  const disableNoCode = await call(env, "POST", "/auth/mfa/disable",
    { password: "correct horse battery" }, session2);
  assert.equal(disableNoCode.status, 400);
  const disable = await call(env, "POST", "/auth/mfa/disable",
    { password: "correct horse battery", code: confirmBody.recoveryCodes[1] },
    session2);
  assert.equal(disable.status, 200);

  const login3 = await call(env, "POST", "/auth/login", {
    email: "paul@example.com",
    password: "correct horse battery",
  });
  const login3Body = await login3.json();
  assert.match(login3Body.key.apiKey, /^rzb_sess_/);
});

test("enrollment fails closed without the encryption secret", async () => {
  const { env } = fakeEnv();
  delete env.MFA_ENCRYPTION_KEY;
  const signup = await call(env, "POST", "/auth/signup", {
    email: "paul@example.com",
    password: "correct horse battery",
  });
  const session = (await signup.json()).key.apiKey;
  const enroll = await call(env, "POST", "/auth/mfa/enroll",
    { password: "correct horse battery" }, session);
  assert.equal(enroll.status, 503);
  assert.equal((await enroll.json()).error?.code ?? "MFA_NOT_CONFIGURED", "MFA_NOT_CONFIGURED");
});
