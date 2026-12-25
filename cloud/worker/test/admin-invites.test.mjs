import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";

// Super admin invites a moderator. The invite token and temporary
// password rest as hashes only, the new account must change the
// temporary password before admin data leaves, and a moderator can
// read but never review applicants or manage admins.
function fakeEnv() {
  const users = [{ id: "paul1", email: "paul@rizzbase.tech", password_hash: "x", created_at: "2026-12-12", email_verified_at: "2026-12-12", must_change_password: 0 }];
  const sessions = [];
  const invites = [];
  const members = [];
  const auditRows = [];
  async function hash(v) {
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  async function addSession(id, userId, plain) {
    sessions.push({ id, user_id: userId, token_hash: await hash(plain), revoked_at: null });
  }
  const ready = addSession("s-paul", "paul1", "rzb_sess_paul");
  const DB = { prepare(sql) { const make = (args) => ({ bind: (...a) => make(a),
    async first() {
      await ready;
      if (sql.includes("JOIN sessions")) {
        const u = users.find(x => x.id === args[0]);
        const sess = sessions.find(x => x.id === args[1] && x.user_id === args[0] && !x.revoked_at);
        if (!u || !sess) return null;
        const m = members.find(x => x.user_id === u.id);
        return { email: u.email, email_verified_at: u.email_verified_at, must_change_password: u.must_change_password, member_role: m?.role ?? null };
      }
      if (sql.includes("FROM admin_members WHERE user_id")) return members.find(m => m.user_id === args[0]) ?? null;
      if (sql.includes("FROM admin_invites")) return invites.find(i => i.token_hash === args[0] && !i.used_at && !i.revoked_at) ?? null;
      if (sql.includes("FROM users WHERE email")) return users.find(u => u.email === args[0]) ?? null;
      if (sql.includes("FROM users WHERE id")) return users.find(u => u.id === args[0]) ?? null;
      if (sql.includes("FROM sessions WHERE token_hash")) return sessions.find(x => x.token_hash === args[0] && !x.revoked_at) ?? null;
      if (sql.includes("AS verified_users")) return {
        users: users.length, verified_users: users.length, projects: 0, project_bytes: 0,
        objects: 0, object_bytes: 0, packs: 0, pack_bytes: 0, members: 0,
        active_keys: 0, active_sessions: sessions.length,
        applications_pending: 0, applications_approved: 0, applications_rejected: 0,
        audit_events: auditRows.length,
      };
      return null;
    },
    async all() {
      if (sql.includes("FROM admin_members m")) return { results: members.map(m => ({
        user_id: m.user_id, email: users.find(u => u.id === m.user_id)?.email,
        role: m.role, created_at: "2026-12-12",
      })) };
      if (sql.includes("FROM admin_invites")) return { results: invites.filter(i => !i.used_at && !i.revoked_at) };
      return { results: [] };
    },
    async run() {
      if (sql.startsWith("UPDATE admin_invites SET revoked_at")) {
        let n = 0;
        for (const i of invites) if (i.email === args[0] && !i.used_at) { i.revoked_at = "now"; n++; }
        return { meta: { changes: n } };
      }
      if (sql.startsWith("INSERT INTO admin_invites")) {
        invites.push({ id: args[0], email: args[1], role: args[2], token_hash: args[3],
          temp_password_hash: args[4], created_by: args[5], expires_at: args[6],
          created_at: "2026-12-12", used_at: null, revoked_at: null });
      } else if (sql.startsWith("INSERT INTO users")) {
        users.push({ id: args[0], email: args[1], password_hash: args[2],
          created_at: "2026-12-12", email_verified_at: "2026-12-12", must_change_password: 1 });
      } else if (sql.startsWith("INSERT INTO admin_members")) {
        members.push({ user_id: args[0], role: args[1], invited_by: args[2] });
      } else if (sql.startsWith("UPDATE admin_invites SET used_at")) {
        const i = invites.find(x => x.id === args[0]); if (i) i.used_at = "now";
      } else if (sql.startsWith("UPDATE sessions SET revoked_at")) {
        for (const x of sessions) if (x.user_id === args[0] && x.id !== args[1]) x.revoked_at = "now";
      } else if (sql.startsWith("INSERT INTO sessions")) {
        sessions.push({ id: args[0], user_id: args[1], token_hash: args[2], revoked_at: null });
      } else if (sql.startsWith("UPDATE users SET password_hash")) {
        const u = users.find(x => x.id === args[1]);
        if (u) { u.password_hash = args[0]; u.must_change_password = 0; }
      } else if (sql.startsWith("INSERT INTO audit_events")) {
        auditRows.push({ id: args[0], action: args[3], detail: args[5] });
      }
      return { meta: { changes: 1 } };
    },
  }); return make([]); } };
  return { env: { DB, PROJECTS: { async get() { return null; } }, ENVIRONMENT: "test" },
    users, invites, members, auditRows };
}
function call(env, method, path, body, key) {
  return worker.fetch(new Request(`https://api.rizzbase.tech${path}`, {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { "content-type": "application/json", ...(key ? { "X-Api-Key": key } : {}) },
  }), env);
}

test("invite, temporary password, forced change, moderator limits", async () => {
  const { env, invites, auditRows } = fakeEnv();
  const created = await call(env, "POST", "/admin/invites",
    { email: "mod@example.com", role: "moderator" }, "rzb_sess_paul");
  assert.equal(created.status, 201);
  const { invite } = await created.json();
  assert.ok(invite.inviteLink.includes("/admin-accept?token=rzb_admin_invite_"));
  assert.ok(invite.temporaryPassword.startsWith("Rzb-"));
  // Hashes only at rest.
  assert.ok(!JSON.stringify(invites).includes(invite.temporaryPassword));
  assert.ok(!JSON.stringify(invites).includes("rzb_admin_invite_"));
  const token = decodeURIComponent(invite.inviteLink.split("token=")[1]);

  const wrong = await call(env, "POST", "/admin/invites/accept",
    { token, email: "mod@example.com", temporaryPassword: "wrong-password" });
  assert.equal(wrong.status, 400);

  const accepted = await call(env, "POST", "/admin/invites/accept",
    { token, email: "mod@example.com", temporaryPassword: invite.temporaryPassword });
  assert.equal(accepted.status, 200);
  const body = await accepted.json();
  assert.equal(body.mustChangePassword, true);
  assert.equal(body.user.adminRole, "moderator");
  const session = body.key.apiKey;

  // Invite works once.
  assert.equal((await call(env, "POST", "/admin/invites/accept",
    { token, email: "mod@example.com", temporaryPassword: invite.temporaryPassword })).status, 400);

  // Forced change: no admin data until the password changes.
  const blocked = await call(env, "GET", "/admin/overview", null, session);
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).error.code, "PASSWORD_CHANGE_REQUIRED");

  const changed = await call(env, "POST", "/auth/change-password",
    { currentPassword: invite.temporaryPassword, newPassword: "a proper new password" }, session);
  assert.equal(changed.status, 200);

  const overview = await call(env, "GET", "/admin/overview", null, session);
  assert.equal(overview.status, 200);
  assert.equal((await overview.json()).overview.callerRole, "moderator");

  // Moderator reads, never reviews, never manages admins.
  assert.equal((await call(env, "POST", "/admin/early-access/app1",
    { status: "approved" }, session)).status, 403);
  assert.equal((await call(env, "POST", "/admin/invites",
    { email: "x@example.com", role: "admin" }, session)).status, 403);
  assert.equal((await call(env, "GET", "/admin/admins", null, session)).status, 403);

  const admins = await (await call(env, "GET", "/admin/admins", null, "rzb_sess_paul")).json();
  assert.equal(admins.superAdmins[0].email, "paul@rizzbase.tech");
  assert.equal(admins.members[0].role, "moderator");
  const actions = auditRows.map(a => a.action);
  for (const a of ["admin.invite.created", "admin.invite.denied", "admin.invite.accepted", "password.changed"]) {
    assert.ok(actions.includes(a), a);
  }
});
