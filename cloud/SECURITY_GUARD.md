# Rizzbase Cloud security guard

Standing guard plan for the 1 January 2027 cloud launch, written
25 December 2026 after the Aksil email spoofing report. That report
was domain email configuration, not an engine or cloud breach: DMARC
was `p=none` and SPF ended in softfail, so spoofed mail delivered.
Both are now reject and hard fail, with aggregate reports routed to
dmarc@rizzbase.tech.

## What guards the launch now

1. Identity: verified email required for admin, early access, member
   grants and invite acceptance. Super admin by verified email or
   admin membership only.
2. Auth abuse: login limited per address and per email, signup and
   early access per address, forgot password silently limited per
   address and per email with a generic answer, verify and reset
   token attempts limited, resend verification limited per account.
   Early access requires Turnstile whenever the secret is set and
   never discloses application status to an unauthenticated caller.
3. Sessions: dashboard session in an httpOnly, Secure, SameSite Lax
   cookie. Script readable storage holds only the email and a marker.
   Mutating cookie calls must carry a dashboard origin. The API base
   is pinned in code; no stored override is read. The site sends a
   content security policy, frame denial, nosniff, referrer policy,
   permissions policy and HSTS.
4. Keys: account keys cannot mint keys, manage members,
   organisations, webhooks, functions or providers, check out, export
   or delete. Those need a live dashboard session. New account keys
   expire in 90 days and active account keys cap at 10. A password
   reset revokes sessions and every long lived key type. A password
   change revokes other sessions. Agent keys get no scopes unless
   scopes are named.
5. Outbound requests: JWKS, webhook and hook addresses must be
   public https on the standard port, with no local names and no
   private or reserved address literals. Fetches use manual
   redirects and a five second timeout; JWKS answers cap at 256 KB.
   Webhook delivery caps at 120 per minute per webhook and disables
   itself after 20 straight failures.
6. Quota: every retained byte charges one cumulative owner
   allowance, and writes claim their byte delta with one atomic
   reservation insert, so parallel writes cannot race past the
   limit. JSON bodies cap at 16 MB.
7. Hosted sites serve with a sandbox content security policy, and
   downloads answer as attachments with nosniff.

## Deploy order

1. Apply `cloud/migrations/0016_security_guard.sql` to D1.
2. Deploy the Worker.
3. Deploy the site. Existing stored sessions keep working as header
   auth until the next login, which sets the cookie.
4. Smoke test login, dashboard load, key creation, one record write
   and one webhook test delivery.

## Standing watch

Daily until launch, then weekly:

1. DMARC aggregate reports at dmarc@rizzbase.tech: look for new
   spoofing sources and for any legitimate sender now failing. Any
   new service sending as rizzbase.tech needs aligned DKIM before
   first use or its mail is rejected.
2. Sentry for the cloud API and website: new error classes, 5xx
   spikes, auth route errors. No customer content, keys or tokens
   ever go to Sentry.
3. Cloudflare zone analytics for api.rizzbase.tech: request spikes
   on `/auth/` paths, 429 volume, and origin error rate. Add the
   dashboard rate limiting rule for `/auth/` as a second layer.
4. D1 checks: accounts created, active keys per account near the
   cap, storage near plan limits, webhook failure counts, and
   `direct_rate_limits` growth.
5. Resend: bounces, complaints and auth email volume. A spike in
   reset mail means someone is probing accounts.
6. GitHub: dependency alerts and any new security report. Private
   disclosure first, severity verified, bounty agreed before
   disclosure, fix window agreed in writing.

## Known remaining risks

1. TOTP MFA is built: enrollment, confirm, login challenge, disable
   and recovery codes, with the TOTP secret sealed by AES 256 GCM
   under a key derived from the MFA_ENCRYPTION_KEY Worker secret and
   recovery codes hashed. Enrollment stays closed with 503 until
   that secret is present on the Worker at 32 characters or more,
   and an MFA enabled account fails closed if it disappears. Admin
   accounts should enroll once the secret is set.
2. A public hostname can still resolve to a private address in
   theory. Literal checks, standard port only, manual redirects and
   timeouts narrow this; full DNS pinning is not available in the
   Worker fetch model.
3. Existing account keys keep no expiry so live integrations do not
   break. They should be rotated on a schedule; a password reset
   revokes them all.
4. The content security policy still allows inline script for the
   tag manager snippet. Removing the tag manager from dashboard and
   auth routes would let the policy tighten further.
5. Billing webhook entitlement merging and machine key usage scoping
   from the 24 December audit remain open for the next pass. Signed
   events are required, so these are correctness and information
   scope risks, not unauthenticated bypasses.
6. No independent audit has happened yet. Paolo Ronco January
   review is awaited; do not claim one.
