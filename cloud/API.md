# Rizzbase Mini Cloud: API Design

Base host: `api.rizzbase.tech`. Every route is served over HTTPS.

## Shape

Requests and responses speak JSON, with one exception: the two file routes move the raw encrypted bytes of the project file itself. The Worker never opens the file. It checks who is asking, checks the version, and moves bytes between the caller and storage.

## Auth

Every route except the health check and the two account routes (sign up and log in) needs an API key. The caller sends the key in the `X-Api-Key` header. The Worker hashes the key with SHA 256 and looks the hash up in D1. The plain key is never stored. A key that is missing, unknown, or revoked gets a 401 response.

Account keys reach every project on the account and belong in server
secrets. Project keys reach one project only. A publishable key belongs in
browser code, is bound to exact origins, can create sealed records, and
can start app user auth for its project. It never reads records by
itself. A secret key belongs on a server and can read and manage sealed
records in its project. Plain project keys show once at creation or
rotation. D1 holds hashes only.

Accounts sign up and log in with an email and a password. The Worker keeps no sessions: sign up and log in each answer with a fresh API key, and every later call uses that key. Passwords are hashed with PBKDF2 (HMAC SHA 256, 100,000 iterations, the production Workers WebCrypto ceiling, 16 byte salt, 32 byte output) through WebCrypto and stored as one self describing string, `pbkdf2-sha256$<iterations>$<salt hex>$<hash hex>`, in the `users.password_hash` column. Passwords must be 10 to 128 characters; length is the only rule.

## CORS

Dashboard pages on `rizzbase.tech` call this API cross origin. Sealed
record routes also answer browser preflights from https origins and
localhost development origins, then the publishable key origin allowlist
decides whether the real request may proceed. A blocked origin receives
403 `ORIGIN_NOT_ALLOWED` before record storage is touched. Secret keys
sent with a browser Origin header receive 403
`SECRET_KEY_BROWSER_FORBIDDEN`.

## Endpoints

1. `GET /health`. Health check. Public. Answers with the service name and the current time, so uptime checks and first contact tests have a real target.
2. `POST /projects`. Create a project. The body carries the project name. The server creates the project record and answers with the project id and version 1.
3. `GET /projects`. List the projects of the caller, with name, size, version, and update time for each.
4. `GET /projects/:id/file`. Download the encrypted project file. Answers with the file bytes and the current version in the `X-Project-Version` header.
5. `PUT /projects/:id/file`. Upload the encrypted project file. The caller sends the version it started from in the `X-Expected-Version` header. If that number matches the stored version, the file is stored and the version moves up by one. If it does not match, the push is refused with status 409 and the code `VERSION_CONFLICT`, and nothing is written.
6. `POST /keys`. Create an API key for the caller account. The plain key is shown once, in this response only. Only its hash is stored.
7. `DELETE /keys/:id`. Revoke an API key. The key stops working at once and can never be used again.
8. `POST /auth/signup`. Create an account. Public and free since 1 January 2027, with `CLOUD_ACCESS_MODE=open` in production. Turnstile, auth rate limits and free plan quotas still apply. If the gate is forced back to `early_access_only`, signup answers 403 `CLOUD_NOT_AVAILABLE` and approval creates the account (route 32). The body carries `email` and `password`. The email is trimmed and lowercased before it is stored. On success the answer is 201 with the new user, a dashboard session token under both `key` and `session` (same shape as login, `rzb_sess_` prefix), and the account's first API key, named `Default`, shown once under `defaultKey`. An address that already holds an account gets 409 with the code `FORBIDDEN` (403, role does not allow the action), `EMAIL_ALREADY_REGISTERED`. Bad input gets 400 with `VALIDATION_FAILED`. When the `TURNSTILE_SECRET` secret is set on the Worker, the body must also carry a `turnstileToken` from the Turnstile widget on the sign up form, and the Worker verifies it with Cloudflare before creating anything; when the secret is not set, the check is skipped.
9. `POST /auth/login`. Log in. Public. The body carries `email` and `password`. On success the answer carries the user and a dashboard session token in the same shape as sign up, under both `key` and `session`. Login creates no API key, so the keys list only holds keys created on purpose. The token carries the `rzb_sess_` prefix, works in the `X-Api-Key` header, expires after 30 days, and each login revokes the earlier session, so one live dashboard session exists per account. Only the token hash is stored, so a lost token means logging in again, never reissuing the same token. An unknown email and a wrong password get the identical answer: 401 with the code `INVALID_CREDENTIALS` and the same message, and the unknown email path runs a dummy PBKDF2 verification so timing does not reveal which emails hold accounts.
10. `GET /keys`. List the API keys of the caller: id, name, created at, last used at, and revoked at for each. Hash material is never returned, and a plain key is never shown again after creation.
11. `GET /usage`. Read account usage and proof facts: plan, project count, member project count, storage split across encrypted project files, sealed records, sealed objects, change packs and retained site deploys, sealed record and collection counts, active key counts, team member count, app user count, last project write, current Free and Pro limit table, sealed boundary and billing renewal facts. Free is 3 projects and 100 MB. Pro is 25 projects and 5 GB. Team seats and project keys have no numeric cap in current code. Current code has no inactivity pause.
12. `POST /projects/:id/packs`. Upload one encrypted change pack for real time sync. The body is ciphertext sealed on the device, at most 5 MB. Headers carry `X-Expected-Version` (the version the changes started from) and `X-Device-Id` (a plain routing label). A match stores the pack as the next project version and answers 201 with the pack record. A mismatch answers 409 `VERSION_CONFLICT` with `currentVersion`, stores nothing, and leaves the local copy with the caller to reapply. Silent overwrite never happens.
13. `GET /projects/:id/packs?since=N`. List pack records newer than version N, oldest first, at most 100, with `currentVersion`. Metadata only.
14. `GET /projects/:id/packs/:packId`. Download one pack as ciphertext bytes, with `X-Pack-Version` and `X-Base-Version` headers. The caller decrypts and applies locally.
15. `GET /projects/:id/live`. WebSocket room for one project. Auth uses the same `X-Api-Key` header, so SDK clients set it on the upgrade request. Frames are content free: `{ type: "pack", projectId, packId, baseVersion, version, deviceId }` on each stored pack, and `{ type: "presence", devices }` on join and on a `presence` ask. A missed notice is never data loss; devices catch up with the pack list.

16. `PUT /projects/:id/objects/:objectId`. Store one encrypted storage object beside a project. The body is ciphertext sealed on the device, at most 25 MB. The object id is an opaque client chosen label of letters, digits, dots, underscores or dashes, never a plain file name. A new object answers 201, a replacement answers 200, and only growth counts against the storage allowance. Over the allowance answers 403 `STORAGE_LIMIT_REACHED` and stores nothing.
17. `GET /projects/:id/objects`. List storage object records for a project, at most 500. Metadata only: id, size and timestamps.
18. `GET /projects/:id/objects/:objectId`. Download one object as ciphertext bytes, with `X-Object-Size`. The caller decrypts locally.
19. `DELETE /projects/:id/objects/:objectId`. Delete one object record and its stored bytes. The freed size returns to the account allowance.
20. `GET /projects/:id/members`. List project members with email and role. Any member may read the list.
21. `POST /projects/:id/members`. Owner only. Body carries `email` and `role` of `editor` or `viewer`. The account must already exist. Adding an existing member updates the role. Ownership never moves by invite.
22. `DELETE /projects/:id/members/:userId`. Owner only. Removes a member at once. The owner cannot be removed.
23. `GET /projects/:id/audit`. Owner only. Latest 100 audit events for the project.
24. `POST /auth/logout`. Revokes the caller dashboard session at once. API key callers get a plain ok and keep working.
25. `GET /auth/me`. The caller account, including `emailVerified`.
26. `POST /auth/verify`. Public. Body carries the one time `token` from the verification email. Marks the email verified. Invalid, used, or expired tokens get 400 `INVALID_TOKEN`.
27. `POST /auth/resend-verification`. Auth. Mails a fresh verification link and retires earlier unused ones. Answers `alreadyVerified` when done.
28. `POST /auth/forgot-password`. Public. Body carries `email`. One generic answer either way, so account existence never leaks. A real account gets a one hour reset link by email.
29. `POST /auth/reset-password`. Public. Body carries `token` and a new `password` of 10 to 128 characters. Sets the password, revokes every dashboard session, and retires all unused auth tokens. API keys stay until revoked on the keys page.

Sign up mails a verification link that works once and expires in 24 hours. Accounts created before migration 0006 count as verified. Auth email goes through Resend when the `RESEND_API_KEY` secret is set on the Worker, from `AUTH_EMAIL_FROM` or `Rizzbase <hello@rizzbase.tech>`, linking to `APP_BASE_URL` or `https://rizzbase.tech`. Without the secret, tokens are created and hashed but no email leaves, so set the secret before launch. Deploy note: apply `cloud/migrations/0006_auth_tokens.sql` to D1 before deploying these routes.

Roles: owner manages members and reads the audit log. Editor writes project files, change packs and storage objects. Viewer reads only. A non member gets the same 404 as a missing project. A member acting past their role gets 403 `FORBIDDEN`. Storage quota always charges the project owner account, whoever writes. Project list and project records carry the caller role.

Deploy note for sessions: apply `cloud/migrations/0005_sessions.sql` to D1 before deploying. It also revokes Dashboard keys minted by past logins.

Deploy note for roles: apply `cloud/migrations/0004_project_members.sql` to D1 before deploying these routes. It backfills owner membership for existing projects.

Deploy note for objects: apply `cloud/migrations/0003_storage_objects.sql` to D1 before deploying these routes. Usage counts project files, storage objects, sealed records, change packs and every retained site deploy against one cumulative owner allowance.

Deploy note for packs: apply `cloud/migrations/0002_change_packs.sql` to D1 before deploying these routes. The room binding in `wrangler.toml` ships with the same deploy.

30. `POST /early-access`. Historical public application route. In open mode it stores nothing and answers `status: "open"` with the free signup URL, so nobody waits for review. Only when the gate is forced on does it accept `name`, `email`, `useCase` and `reason`, plus optional `company` and `github`, one application per email.
31. `GET /admin/early-access`. Admin only. Every early access application, newest first.
32. `POST /admin/early-access/:id`. Admin only. Body carries `status` of `approved` or `rejected`. Approval creates the account on a temporary password when none exists (or rotates it while one is still standing), mails it through Resend, and returns it once to the admin for hand sharing. It dies in 7 days, first sign in must change it, and every cloud route answers 403 `PASSWORD_CHANGE_REQUIRED` until then. An account holding its own password keeps it. Before launch, login and every cloud route also refuse accounts without an approved application (admins excepted) with 403 `CLOUD_NOT_AVAILABLE`, API keys included. Either decision writes an audit event.
33. `GET /admin/overview`. Admin only. Portal totals: users, verified users, projects, members, active keys and sessions, application counts, and usage on the quota basis (project files, storage objects, sealed records, change packs and retained site deploys) with object and pack counts.
34. `GET /admin/users`. Admin only. Every account with verified state, project count, storage bytes, active key count and last key use. Never password or key hashes.
35. `GET /admin/projects`. Admin only. Every project with owner email, file size, version, member, object and pack counts. Never file bytes.
36. `GET /admin/audit`. Admin only. Latest 200 audit events across every project and the early access review, with actor and target emails.

Admin means the caller email is on `ADMIN_EMAILS` on the Worker, defaulting to `paul@rizzbase.tech` and `pauladamu600@gmail.com`, and the account email is verified. An unverified account gains no admin, early access, project member or organisation role by email, and cannot accept an organisation invite. A password reset link also verifies the email, since it proves the mailbox. A signed in non admin gets 403 `FORBIDDEN` on every admin route. The portal page lives at `/admin`, unlisted with no public link.

37. `GET /admin/admins`. Super admin only. Super admins, invited admin and moderator members, and pending invites.
38. `POST /admin/invites`. Super admin only. Body carries `email` and `role` of `admin` or `moderator`. Answers once with the invite link and temporary password, and mails both through Resend when the secret is set. Token and temporary password rest as hashes only and die in 48 hours. A fresh invite retires earlier unused ones for that email.
39. `DELETE /admin/invites/:id`. Super admin only. Revokes a pending invite.
40. `DELETE /admin/admins/:userId`. Super admin only. Removes an invited admin or moderator. Super admin through `ADMIN_EMAILS` cannot be removed here.
41. `POST /admin/invites/accept`. Public, rate limited. Body carries `token`, `email` and `temporaryPassword`. A new account starts verified on the temporary password with a forced change standing; an existing account keeps its own password and gains the role. The invite works once.
42. `POST /auth/change-password`. Session only. Body carries `currentPassword` and `newPassword`. Clears a forced temporary password change and audits it.
43. TOTP MFA. `GET /auth/mfa/status` answers enabled, pending, configured and recovery codes left. `POST /auth/mfa/enroll` is session plus password and answers the setup secret and otpauth URI once; the secret rests sealed with AES 256 GCM under a key derived from the MFA_ENCRYPTION_KEY Worker secret. `POST /auth/mfa/confirm` takes the first code, turns MFA on and answers ten recovery codes once, hashed at rest. Login for an MFA account answers `mfaRequired` with a ten minute challenge token and no session; `POST /auth/mfa/login` takes the challenge plus a TOTP or recovery code and only then issues the session. Codes are replay guarded by time step and recovery codes work once. `POST /auth/mfa/disable` needs session, password and a code. `POST /auth/mfa/recovery/regenerate` needs session, password and a current code and replaces every recovery code. All MFA routes are rate limited and audited. Without the Worker secret at 32 characters or more, enrollment answers 503 MFA_NOT_CONFIGURED and MFA sign in fails closed.
43. `GET /billing/status`. Auth. Answers `{ plan, proViaPass, passEndsAt, entitlement }` from stored billing state. `entitlement` is null on Free. `renewsAutomatically` is true only for a live dollar subscription; a Nigeria pass renews by hand and stacks on pass time left. Paid pass time keeps Pro on even when the stored row holds subscription state, so one kind of payment never overwrites the other kind's paid time.
44. `POST /billing/checkout`. Dashboard session only, never an API key. Body carries a plan code only: `pro_monthly_usd` ($5 monthly), `pro_yearly_usd` ($50 yearly), `pro_pass_30d_ngn` (NGN 7,500 for 30 days) or `pro_pass_year_ngn` (NGN 75,000 for one year). The server decides product, price, currency and payment corridors, creates a Bachs checkout session and answers `{ checkoutUrl, checkoutId, plan, reference }`. While Pro is active checkout answers 409 `ALREADY_PRO`, except a Nigeria pass stacking on pass time left, so nobody can buy a second Pro by accident. Dollar plans are subscriptions on USD cards and renew automatically. Nigeria plans are one time passes on bank transfer or Nigerian card and never renew automatically.
45. `POST /billing/webhook`. Public, signed. Bachs deliveries verify against `X-Bachs-Signature-V2` (or the V1 timestamp and signature pair) on the raw body before parsing, with a five minute freshness window. An event id is recorded only after processing succeeds, so a failed delivery answers 5xx and the Bachs retry reprocesses it; a replay of a processed event changes nothing. Subscription events store the full state, decided by the product Bachs is billing; `invoice.paid` renews a past due subscription and moves the stored period end, because renewals send no subscription update. A `collection.succeeded` or paid `checkout.completed` for a Nigeria pass checks product, amount at least the plan price, currency and account metadata, then grants the pass once per checkout reference, stacking atomically on paid time left. A collection that matches nothing is audited for a human. Refund and dispute events are recorded and audited; they change no entitlement until the paid state is confirmed with Bachs. Access is granted here only, never from the success redirect. A lapsed plan drops the account to Free limits and never deletes data.

Deploy note for billing: apply `cloud/migrations/0009_billing.sql` to D1, set Worker secrets `BACHS_API_KEY` and `BACHS_WEBHOOK_SECRET` with `wrangler secret put`, and register the webhook endpoint `https://api.rizzbase.tech/billing/webhook` in the Bachs developer portal for `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`, `collection.succeeded`, `collection.failed`, `checkout.completed` and `checkout.expired`. Until both secrets are set, checkout answers 503 and the webhook refuses every delivery. The API key prefix decides sandbox against live.

Roles: super admin is Paul through `ADMIN_EMAILS` and manages admins. Admin reads the portal and approves or rejects applicants. Moderator reads only. First sign in on a temporary password gets 403 `PASSWORD_CHANGE_REQUIRED` from every admin route until the password changes, and the temporary password dies at the invite expiry. Deploy note: apply `cloud/migrations/0008_admin_roles_invites.sql` to D1 before deploying these routes.

Admin security, since this repo is open source: the check runs on the server on every admin call, so hiding the page is never the protection. Admin needs a dashboard session, never a long lived API key, and the session must be under 12 hours old even though dashboard sessions live 30 days. Admin calls rate limit at 120 per minute per account in the Worker, with the Cloudflare rate limiting rule as the outer wall. Denied admin attempts and every approve or reject write audit events. API answers carry `Cache-Control: no-store`. No secret lives in code: passwords, keys and tokens rest in D1 as hashes only, and provider secrets rest in Worker secrets.

46. `POST /projects/:id/keys`. Owner only through a dashboard session or account key. Body carries `name`, `type` of `publishable` or `secret`, optional `scopes`, optional `allowedOrigins`, and optional `expiresAt` within one year. Publishable keys require at least one exact https origin, or localhost http for development, and accept `records:write` only. Secret keys default to write, read and delete scopes. The plain key shows once.
47. `GET /projects/:id/keys`. Owner only. Project key metadata, prefix, scopes, origins, expiry, last use and revoked state. Hash material and plain keys never return.
48. `DELETE /projects/:id/keys/:keyId`. Owner only. Revokes the key at once.
49. `POST /projects/:id/keys/:keyId/rotate`. Owner only. Issues a replacement with the same type, scopes, origins and expiry, shows it once, and revokes the old key at once.
50. `POST /projects/:id/collections/:collection/records`. Creates one sealed record. A publishable key may create only, and this route is the whole of its record access. An app session may also create here where the collection preset allows it. Body carries optional plain `id` and required `sealed` envelope. Existing ids answer 409 `RECORD_EXISTS`; a publishable key cannot replace a record.
51. `PUT /projects/:id/collections/:collection/records/:recordId`. Secret key, app session where the preset allows the write, dashboard session or account key with write role. Creates or replaces one sealed record. Optional `expectedVersion` refuses stale writes with 409 `VERSION_CONFLICT`.
52. `GET /projects/:id/collections/:collection/records?limit=100`. Secret key with read scope, app session where the preset allows the read, dashboard session or account key. Returns sealed envelopes and routing metadata, newest first, limit 1 to 100. A publishable key alone is refused.
53. `GET /projects/:id/collections/:collection/records/:recordId`. Secret key with read scope, app session where the preset allows the read, dashboard session or account key. Returns one sealed envelope.
54. `DELETE /projects/:id/collections/:collection/records/:recordId`. Secret key with delete scope, app session where the preset allows the delete, dashboard session or account key with write role. Deletes the sealed record and audits the collection name only.
55. `POST /projects/:id/app-auth/signup`. App user sign up for one project, called with a publishable or secret project key in `X-Api-Key`. Body carries `email` and `password`. Answers with `user` and `session`, where the session carries a token with the `rzb_app_` prefix and an `expiresAt` time.
56. `POST /projects/:id/app-auth/login`. App user sign in with a publishable or secret project key. Body carries `email` and `password`. Answers with `user` and `session` in the same shape as sign up.
57. `POST /projects/:id/app-auth/anonymous`. Guest sign in with a publishable or secret project key and an empty body. Answers with a guest `user` and a `session`.
58. `POST /projects/:id/app-auth/upgrade`. Called with the guest app session token in `X-Api-Key`. Body carries `email` and `password`. The guest becomes a full app user with the same user id, so records written as a guest stay attached. Answers with `user` and `session`.
59. `GET /projects/:id/app-auth/me`. Called with the app session token. Answers with the signed in app user.
60. `POST /projects/:id/app-auth/logout`. Called with the app session token. Revokes that session at once.
61. `POST /projects/:id/app-auth/password-reset`. Called with a publishable or secret project key. Body carries the reset `token` and the new `password`. Completes the reset for that app user.
62. `POST /projects/:id/app-users/import`. Secret key only. Body carries `source` and `users`, where each user carries an `email`, an `externalId` and a reset requirement flag. Password hashes are never accepted or stored, so every imported app user sets a fresh password before signing in.

Owner dashboard app user routes, dashboard session and project owner only. Account keys, project keys, app sessions, editors and viewers are refused, so app user email addresses stay with the owner.

- `GET /projects/:id/app-users?q=&status=&provider=&role=&limit=&offset=`. Search by email, display name or id, filter by status, provider or app role, page with limit 1 to 200. Answers `users`, `total`, `limit`, `offset` and `summary`. Each user carries safe fields only: id, email, display name, status, role, provider, anonymous flag, active session count, created, updated and last sign in dates. Password hashes, session tokens, reset tokens and provider subjects never return.
- `GET /projects/:id/app-users/export.csv` with the same search and filters. Downloads the same safe fields as CSV, at most 10000 rows. Every export writes an audit event and an auth log event with the row count.
- `PATCH /projects/:id/app-users/:userId`. Body carries `displayName` and or `role`, where role is `user`, `admin`, `moderator` or `support`. Audited.
- `GET /projects/:id/app-users/auth-events?limit=`. Recent sign in, sign up, failed sign in, logout, reset, disable, revoke, export and update events for the project, with app user email where the user still exists. Routing facts only.
- Existing disable, enable, revoke sessions and delete routes stay owner only and now audit the app user id and write auth log events. Delete unlinks past auth events from the user before removing the row.
- `GET /projects/:id/health`. Project member read. One health summary: app user counts, sealed record and object counts and bytes, change pack freshness, project key activity, webhook delivery and failures over seven days, domain count and expiry, billing plan state, backup freshness, recent audit actions and recent auth events. Counts and dates only, never content or secret material.

Sign up and guest upgrade accept an optional `displayName`. Import accepts optional `displayName` and `role` per user. Migration `0018_app_users_dashboard.sql` must apply before the Worker deploy that serves these routes.

App sessions belong to one project and one app user. The token travels in the `X-Api-Key` header exactly like a project key, and the server tells the two apart by prefix and by hash lookup. Record ownership is stamped by the server from the session and is never read from the sealed body.

Each collection carries one rule preset, chosen in the dashboard editor and tested there with the preset simulator before saving. `private` limits a signed in user to records that user owns. `public_write_private_read` lets anyone create, including a publishable key with no sign in, while reads stay with the owning signed in user and the secret key. `shared_workspace` lets every signed in user of the project work with every record in the collection. `admin_only` refuses app users entirely and leaves the collection to the secret key and the dashboard. A publishable key still creates records only under every preset and never reads, lists, replaces or deletes.

Sealed record envelopes use version 1, AES 256 GCM, PBKDF2 SHA 256, salt, iv and ciphertext fields. One envelope is at most 64 KB and counts against the project owner storage allowance. Direct link calls rate limit by hashed key and network address bucket: publishable keys 30 calls per minute, secret keys 300 calls per minute.

63. `GET /projects/:id/export`. Owner only. Downloads one sealed export bundle as JSON with the encrypted project file, sealed records, sealed objects, sealed change packs, members, project key metadata, app user metadata and rules. Plain keys, password hashes and record content never return. Bundles over 25 MB, over 10000 records, over 500 objects or over 1000 packs answer 413 `EXPORT_TOO_LARGE`; use the streamed export below.
64. `DELETE /projects/:id`. Dashboard session and owner only. Body carries exact `confirmName`. Deletes cloud records, objects, packs, keys, app users, members, audit rows, site deploys and files, edge functions and invocations, auth providers, live tickets and the encrypted project file, scrubs the project from machine and agent key allowlists, then returns counts and sealed storage removal receipt. A deleted project site stops serving at once. Local files remain with the owner.
65. `DELETE /account`. Dashboard session only. Body carries exact `confirmEmail` and account `password`. Deletes owned cloud projects, memberships, keys, sessions, entitlement and account row, then returns a receipt. Cancel any active dollar subscription in Bachs first.
66. `GET /mcp`. Auth. Read only MCP endpoint facts and tool names.
67. `POST /mcp`. Auth with account API key or dashboard session. JSON RPC methods `initialize`, `ping`, `tools/list` and `tools/call`. Tools read usage, projects, project metadata, collection metadata, key metadata, billing status, plan limits and short docs. Unknown write tools return `READ_ONLY`. Project keys and app sessions cannot use this route. Plain keys, passphrases and record content never return.

## Errors

Every error answers with the same shape:

```json
{
  "error": {
    "code": "VERSION_CONFLICT",
    "message": "The project changed since you pulled it. Pull the fresh copy and push again."
  }
}
```

Codes include `MISSING_API_KEY`, `INVALID_API_KEY`, `NOT_FOUND`, `VERSION_CONFLICT`, `RECORD_EXISTS`, `ORIGIN_NOT_ALLOWED`, `SECRET_KEY_BROWSER_FORBIDDEN`, `RATE_LIMITED`, `PROJECT_LIMIT_REACHED`, `STORAGE_LIMIT_REACHED`, `VALIDATION_FAILED`, `FORBIDDEN`, `EMAIL_ALREADY_REGISTERED`, `INVALID_CREDENTIALS`, `CONFIRMATION_REQUIRED`, `EXPORT_TOO_LARGE`, and MCP `READ_ONLY`.

## Where things live

1. The `users` table in D1 holds accounts: id, email, password hash, created at.
2. The `api_keys` table holds account keys. The `project_keys` table holds publishable and secret keys for one project, with hash, prefix, scopes, allowed origins, expiry, last use and revoked state. The `project_records` table holds sealed envelopes and routing facts only.
3. The `projects` table in D1 holds one row per project: id, user id, name, R2 key, size in bytes, version, created at, updated at. The list route reads this table. The version check reads and updates this table.
4. Project files live in R2 under one key pattern: `{userId}/{projectId}/{fileName}`, where fileName is the name of the encrypted project file. The matching value is stored on the project row as its R2 key, so the Worker never has to guess a path.

Route mapping in short: create and list read and write the `projects` table; download and upload read and write the `projects` table plus the R2 object; key create, list, and revoke read and write the `api_keys` table; sign up writes one `users` row and one `api_keys` row; log in reads the `users` row, revokes earlier `Dashboard` keys, and writes one `api_keys` row; usage reads the `projects` table; the health check touches nothing.

## Deploy steps for the account routes

Two protections around sign up and log in are configured at deploy time, not in code. Both are Paul steps, done once:

1. **Turnstile on sign up.** Create a Turnstile widget in the Cloudflare dashboard for the `rizzbase.tech` hostname. Put the site key in the sign up form on the site, and set the secret on the Worker with `wrangler secret put TURNSTILE_SECRET`. The Worker enforces the check only when the secret is set, so the deploy order is safe either way: set the secret after the form ships the widget, and sign up is gated from that moment.
2. **Rate limiting on the account routes.** In the Cloudflare dashboard for the `rizzbase.tech` zone, add a rate limiting rule matching the `api.rizzbase.tech` host with a path starting `/auth/`, with a low limit per IP (for example 10 requests per minute) and a block or managed challenge action. This needs no code and no redeploy.

A smoke script lives at `cloud/worker/smoke.mjs`. Run it against a local `wrangler dev` (default address `http://127.0.0.1:8787`) or against production by setting `SMOKE_BASE_URL`. It covers sign up, duplicate sign up, log in key rotation, indistinguishable credential failures, the key list, usage, and the CORS contract. Note: the hand seeded test account keeps working through its existing keys, but its placeholder password hash means log in for that account fails by design.


## Agent, webhook, change feed and streamed export routes

Apply `cloud/migrations/0012_agent_webhooks_changes.sql` before deploying these routes.

1. `POST /agent-keys`, `GET /agent-keys`, `DELETE /agent-keys/:id`. Dashboard session only. Agent keys show once, carry read only MCP scopes and optional project allowlists, and can call MCP only.
2. `GET /projects/:id/export/stream`. Owner only. NDJSON sealed export with paged records, objects, packs and app users plus base64 ciphertext chunks. No one bundle cap.
3. `GET /projects/:id/changes?since=0&limit=100`. Ordered sealed change metadata and `nextSince`.
4. `POST /projects/:id/webhooks`, `GET /projects/:id/webhooks`, `PUT /projects/:id/webhooks/:webhookId`, `DELETE /projects/:id/webhooks/:webhookId`, `POST /projects/:id/webhooks/:webhookId/test`, `GET /projects/:id/webhooks/:webhookId/deliveries`. Dashboard project managers only. Public https URLs only, signed metadata payloads, secret shown once.
5. Storage objects now return `version` and `sha256`, accept `If-Match` on put, byte `Range` on get, `HEAD`, and list `limit` plus `cursor`.

## Hosting, live tickets, identity bridge, sealed hooks and billing proof

Apply `cloud/migrations/0013_hosting_edge.sql` before deploying these routes. Nothing here is announced before 1 January 2027. Creation routes stay behind the early access gate.

1. `POST /projects/:id/site/deploys`. Editor or owner. Body carries `files`, each with a relative `path` and `contentBase64`, at most 100 files and 10 MB in total, with `index.html` at the root. The deploy starts as a preview and answers with a manifest hash over every file path, size and SHA 256. Site files are the one public surface, and only after publish. Project records stay sealed.
2. `GET /projects/:id/site/deploys`. Latest 50 deploys with status and manifest hash.
3. `POST /projects/:id/site/deploys/:deployId/publish`. Editor or owner. The chosen deploy goes live and the earlier live deploy is superseded, so rollback is publishing an older deploy again.
4. `GET /sites/:projectId/` and below. Public serving of the live deploy only, with single page fallback to `index.html`, plain content types, no sniffing and a file hash header.
5. `POST /projects/:id/live-ticket`. Mints a one time 60 second ticket so a browser can open `GET /projects/:id/live?ticket=...` without exposing a long lived key. The ticket dies on first use. SDK clients may keep using the API key header.
6. `PUT /projects/:id/auth-providers/:provider` and `GET /projects/:id/auth-providers`. Dashboard owner only. Configures a bring your own identity provider by https issuer, audience and JWKS address. No provider secret is stored.
7. `POST /projects/:id/app-auth/external`. Publishable or secret project key. Body carries `provider` and `idToken`. The Worker verifies the RS256 signature against the provider JWKS, then issuer, audience and expiry, and answers with the app user and a normal app session. Google, Firebase, Supabase, Auth0 or any OIDC provider that issues RS256 tokens can sit in front of sealed records this way.
8. `POST /projects/:id/functions`, `GET /projects/:id/functions`, `DELETE /projects/:id/functions/:name`. Dashboard owner only. A sealed hook is a declared edge pipeline, never uploaded code. Trigger is `http` or `change` with one change event type. The action is one public https address that receives signed routing metadata only. The hook secret shows once and rests as a hash.
9. `POST /projects/:id/functions/:name/invoke`. Project write role plus the `X-Function-Secret` header. Body metadata is capped at 4 KB and forwarded signed to the action address. Change hooks run from the sealed change feed beside webhooks.
10. `GET /billing/proof`. Auth. Reports Bachs configuration mode, webhook history and entitlement readiness with the next step. It creates no checkout and makes no charge, so billing can be proven ready before Paul approves any real payment.

## Organisations and machine keys

Apply `cloud/migrations/0015_organisations_machine_keys.sql` before deploying these routes. Nothing here is announced before 1 January 2027, and creation stays behind the early access gate.

1. `POST /organisations`, `GET /organisations`, `GET /organisations/:id`, `PUT /organisations/:id`, `DELETE /organisations/:id`. Dashboard session only. Roles are owner, admin, member and viewer. Owner and admin manage the organisation, only an owner deletes it or grants owner, and the last owner cannot be removed or demoted. Outsiders get 404.
2. `GET /organisations/:id/members`, `POST /organisations/:id/members`, `PUT /organisations/:id/members/:userId`, `DELETE /organisations/:id/members/:userId`. Owner and admin manage members. An admin cannot grant owner or change an owner. A member may remove only themselves, subject to the last owner rule.
3. `POST /organisations/:id/invites` and `POST /organisations/invites/accept`. Invites bind one email to admin, member or viewer for seven days, never owner. The plain token shows once and rests as a hash. Accepting needs a dashboard session for the invited email.
4. `PUT /projects/:id/organisation`. Project owner only, with organisation owner or admin rights when attaching. Body carries `organisationId` or null. Organisation role never widens project role, so project routes still require project membership.
5. `POST /machine-keys`, `GET /machine-keys`, `DELETE /machine-keys/:id`, `POST /machine-keys/:id/rotate`. Dashboard session only. Machine keys carry the `rzb_m2m_` prefix, show once, rest as hashes, expire within one year when an expiry is set, and name at least one allowed project. Scopes are `projects:read`, `records:read`, `records:write`, `records:delete` and `usage:read`. Optional organisation binding requires every allowed project to be attached to that organisation.
6. Machine keys can call only project list, usage, collection list and sealed record routes named by their scopes and project allowlist. Browser origins are refused. Dashboard, admin, billing, organisation, member and key management routes always refuse machine keys.

## Domains

Apply `cloud/migrations/0017_domains.sql` before deploying these routes.
Domain sales stay gated until all of these hold: `DOMAINS_ENABLED=true`,
Porkbun key pair set as Worker secrets `PORKBUN_API_KEY` and
`PORKBUN_SECRET_API_KEY`, Bachs secrets set, and Porkbun prepaid float at
or above the $30 safety floor. Until then search and checkout answer 503
and nothing registers. Customer pays first through Bachs. Registration
runs only from a verified Bachs webhook, after a Porkbun dry run, with
the order id as Porkbun idempotency key. The customer is registrant;
contacts are set to the customer after registration. Premium names are
refused. Every quote shows registrar cost, margin, fee buffer, sell
price and renewal sell price. No flat price is promised.

1. `GET /domains/status`. Auth. Gate state, funded state and reasons.
   Admin callers also see the live Porkbun float.
2. `POST /domains/search`. Dashboard session only. Body carries `query`.
   Checks the exact name plus common extensions in one Porkbun batch and
   stores a 15 minute quote per available name.
3. `POST /domains/checkout`. Dashboard session only. Body carries
   `quoteId`, full `registrant` details, `agreeToTerms: true` and
   optional `autoRenew`. Rechecks availability, exact cost and float,
   stores the order, then creates a Bachs raw pricing USD checkout.
4. `GET /domains`. Auth. Own orders and owned domains with expiry and
   renewal price.
5. `GET`, `POST`, `DELETE /domains/:domain/dns`. Dashboard session,
   own domain only. List, create and delete Porkbun DNS records.
6. `PUT /domains/:domain/nameservers`. Dashboard session, own domain
   only. Two to eight nameserver hostnames, for example Cloudflare.
7. `GET /admin/domains`. Admin. Live float, open alerts and stuck paid
   orders. Float under $30 raises one alert a day and emails the super
   admin. A paid registration failure alerts at once.
8. Daily cron `15 7 * * *` UTC sends renewal reminders at 60, 30, 14, 7
   and 1 days before expiry, once per expiry date, and checks float.


## Agent Passport

Apply `cloud/migrations/0019_agent_passport.sql` before deploying these
routes. Creation and handshake stay gated until
`AGENT_PASSPORT_ENABLED=true` on the Worker. Full protocol:
`docs/cloud-agent-passport.md`.

1. `POST /agent-passports`, `GET /agent-passports`,
   `DELETE /agent-passports/:id`,
   `GET /agent-passports/:id/receipts`. Dashboard session only. The plain
   self describing passport and paste prompt show once. D1 holds hashes
   only. Scopes are `context:read`, `history:read`, `usage:read`,
   `projects:read`, `collections:read`, `keys:read`, `billing:read`,
   `limits:read`, `docs:read`, `receipts:read` and `actions:propose`.
   Expiry is 1 to 90 days. Revoke kills live sessions at once.
2. `POST /agent-passport/handshake/start` and
   `POST /agent-passport/handshake/complete`. Public route, passport
   proof required. Browser origins are refused. The client must declare
   `mcp` and `tools` capabilities and answer the HMAC SHA 256 challenge
   with the passport secret part. Complete returns a 15 minute
   `rzb_agent_session_` token, account context and the handshake receipt.
3. The plain passport is refused on every API route with
   `PASSPORT_HANDSHAKE_REQUIRED`. Passport sessions can use MCP plus
   `GET /agent-passport/context`, `GET /agent-passport/history` and
   `GET /agent-passport/receipts` only, inside stored scopes and project
   allowlist. Manifest edits gain nothing; authority comes from D1.
4. MCP gains `rizzbase_context`, `rizzbase_history`,
   `rizzbase_receipts` and `rizzbase_action_propose` for passport
   sessions. Proposals record owner approval work and execute nothing.
   Every passport MCP call writes a hash chained receipt and returns it.

## Sealed branches, snapshots, previews, restore

Ciphertext only. A branch is a cloned sealed project; user keys never
reach the server.

- `POST /projects/{id}/branches` body `{name}` creates a sealed branch.
  Free 2 per project, Pro 10.
- `GET /projects/{id}/branches` lists branches and live previews.
- `POST /projects/{id}/branches/{branchId}/promote` promotes over the
  parent after a `pre_promote` safety snapshot. Body
  `{discardAfterPromote:true}` discards the branch after promotion.
- `DELETE /projects/{id}/branches/{branchId}` discards a branch or preview.
- `POST /projects/{id}/previews` body `{name, expiresInHours}` creates a
  temporary sealed project, default 72 hours, maximum 168. Expired
  previews are invisible and deleted by the daily job.
- `POST /projects/{id}/snapshots` body `{label}` captures an instant
  sealed snapshot with SHA 256 restore proof. Free 5 manual snapshots
  per project, Pro 50.
- `GET /projects/{id}/snapshots`, `DELETE .../snapshots/{snapshotId}`.
- `POST /projects/{id}/snapshots/{snapshotId}/restore` verifies proof,
  takes a `pre_restore` safety snapshot, then restores.
- `POST /projects/{id}/restore` body `{at}` restores the newest history
  point at or before that minute. History points are written on file
  and pack sync mutations. Free history 7 days, Pro 30 days. History
  starts when this feature shipped; no earlier state is invented.
- `GET /projects/{id}/history` lists restore points.

## Smart sync

- `GET /projects/{id}/sync/session` returns current version, batch
  limits, rate limit and retry guidance.
- `POST /projects/{id}/sync/batch` body `{packs:[{expectedVersion,
  deviceId, dataBase64, idempotencyKey}]}`. Packs must chain versions.
  Maximum 20 packs and 10 MB per batch, 120 packs per minute per
  project. A retried idempotency key returns the first result.

## Usage clarity and pay as you go wallet

- `GET /usage` includes branches, previews, snapshots, seats,
  sync operations and bandwidth this month, and a pay as you go
  estimate with cap state.
- `GET /billing/pay-as-you-go` and `PUT /billing/pay-as-you-go` body
  `{enabled, monthlyCapCents}` save metering and cap settings.
  Enabling pay as you go also turns charging on for that account.
  Turning it off turns charging off.
- `GET /billing/wallet` returns USD and NGN balances kept separate,
  reserved and available amounts, combined available balance, alerts,
  estimate lines in USD cents and NGN kobo, rates, cap in both
  currencies and fixed top up codes. Conversion is explicit at the
  approved policy rate of 1,500 naira per dollar, never silent or
  market based. One USD cent is exactly 1,500 NGN kobo.
- `GET /billing/wallet/ledger` returns the immutable ledger. Top up
  credits, usage debits, reserves, releases, refund credits,
  reversals and admin adjustments stand as entries and are never
  edited or deleted. Corrections are new reversal entries.
- `GET /billing/wallet/invoices` returns monthly invoices with meter
  lines and receipt references once paid. Invoice totals stay
  canonical in USD cents and also carry `totalNgnKobo` and line
  `amountNgnKobo` at 1,500 naira per dollar.
- `POST /billing/wallet/topup` body `{code}` starts a Bachs checkout
  for a fixed top up amount decided on the server. Balance credits
  only from a signed Bachs webhook, once per checkout reference,
  never from the redirect. The eight fixed Bachs top up products
  are mapped through `BACHS_TOPUP_PRODUCTS_JSON`. A code without a
  mapped product answers `503 TOPUP_NOT_CONFIGURED`.
- `PUT /billing/wallet/settings` body `{enabled, monthlyCapMinor,
  walletCurrency, lowBalanceThresholdMinor, autoPauseOverage}` saves
  wallet settings. `monthlyCapMinor` and
  `lowBalanceThresholdMinor` are canonical USD cents;
  `walletCurrency` chooses which balance settles first. An explicit
  `enabled` value also turns charging on or off for that account;
  omitting it preserves charging state.
  Overage pauses at zero balance or cap. Reads,
  export and delete always stay open and data is never deleted for
  zero balance.
- Admin: `GET /admin/wallet/{userId}` reads balance and ledger.
  `POST /admin/wallet/{userId}/adjustment` body `{currency,
  amountMinor, kind, reason, idempotencyKey}` records an audited
  adjustment or refund credit.
- Refund and dispute webhooks reverse a credited top up once, capped
  at the credited amount. Balance may go negative as a debt state.
- Daily settlement builds the current period invoice from metered
  lines, records low balance and cap alerts on combined balance,
  and debits only the unpaid delta when `charging_enabled` is on,
  the cap allows the full estimate and combined USD and NGN
  balance covers the delta. Preferred currency settles first; a
  split debit across both balances happens only when one balance
  cannot cover the full delta. Each ledger entry is idempotent
  and NGN entries carry the 1,500 naira per dollar policy rate.
  No partial debit happens when combined balance is short.
- Approved rates, raised 1 January 2027, charging opened
  2 January 2027 for accounts that enable pay as you go, NGN policy
  rate set 2 January 2027: storage overage $0.25 or ₦375 per GB
  month, bandwidth $0.15 or ₦225 per GB, sync $0.75 or ₦1,125
  per 100k operations, extra project $1.50 or ₦2,250 per month,
  branch or preview $0.75 or ₦1,125 per month, snapshot storage
  $0.25 or ₦375 per GB month.
  Free stays 3 projects and 100 MB. Pro
  stays 25 projects and 5 GB. Domain sales and Agent Passport
  gates unchanged.
- Deploy note: apply `cloud/migrations/0022_payg_wallet.sql` to D1
  before deploying these routes.
