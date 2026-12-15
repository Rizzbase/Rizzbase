# Sentry for Rizzbase Cloud and website

Sentry organisation: Rizzbase (`rizzbase`), European Union data storage,
Sponsored Business plan.

## Scope

Two projects only:

1. `rizzbase-cloud-api` for the Cloudflare Worker at `api.rizzbase.tech`.
2. `rizzbase-website` for `rizzbase.tech` and the cloud dashboard.

The local database engine and Rizzbase Studio send no Sentry telemetry.
That boundary protects the promise that the database never phones home.

## Privacy contract

The clients in `cloud/worker/src/sentry.ts` and `src/sentry.ts` are
allowlist clients. They send only:

- error type and scrubbed message
- scrubbed stack frames
- sanitized route, method and status where relevant
- environment and release
- service, route and source tags

They never send user identity, email addresses, IP addresses, headers,
cookies, query strings, form values, request or response bodies,
breadcrumbs, database contents, keys, passwords or tokens. Session replay
and tracing stay off.

Scrubbing is tested in `cloud/worker/test/sentry.test.mjs` with planted
email, token, bearer value, query string and identifier values.

## Configuration

Website, in Vercel production environment variables:

- `VITE_SENTRY_DSN`: DSN from the `rizzbase-website` Sentry project.
- `VITE_SENTRY_RELEASE`: optional release name. The Vercel commit SHA is
  used when Vercel exposes it to the build.

Cloud API, in Cloudflare Worker secrets or variables:

- `SENTRY_DSN`: DSN from the `rizzbase-cloud-api` Sentry project.
- `SENTRY_RELEASE`: optional release name, normally the deployed commit.
- `ENVIRONMENT`: already set to `production` in `wrangler.toml`.

A DSN is a write only project identifier, not an account password. It is
still kept out of this public repository and supplied by deployment config.
With no DSN set, both clients stay silent and the product keeps working.

## Test errors

Cloud API: sign in as admin, then call `POST /admin/sentry-test` with the
dashboard session. The route is admin gated and returns whether Sentry
accepted the event, the ingest status and the event id. It does not return
the DSN.

Website: after the production DSN is set and the site redeploys, run
`await window.__rizzbaseSentryTest()` in the browser console on
`rizzbase.tech`. Inspect the event in Sentry and confirm it contains no
identity, headers, cookies, query string or body data.

## Alerts and uptime

Create these in Sentry after both projects exist and test events land:

1. Cloud API new issue alert to Paul by email.
2. Cloud API error spike alert, with a billing webhook route filter where
   the Sentry plan allows it.
3. Website new issue alert to Paul by email.
4. Uptime monitor for `https://www.rizzbase.tech/`.
5. Uptime monitor for `https://api.rizzbase.tech/health`.

Keep alert volume sane. A new issue alert plus a spike alert is enough for
launch; every error does not need its own email.
