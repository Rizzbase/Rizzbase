import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSentryEvent,
  captureSentryError,
  isExpectedGatedResponse,
  parseSentryDsn,
  sanitizeSentryPath,
  scrubSentryText,
} from "../src/sentry.ts";

const DSN =
  "https://0123456789abcdef0123456789abcdef@o4512605135765504.ingest.de.sentry.io/1234567";

test("Sentry DSN parser accepts EU ingest and rejects other hosts", () => {
  assert.deepEqual(parseSentryDsn(DSN), {
    publicKey: "0123456789abcdef0123456789abcdef",
    host: "o4512605135765504.ingest.de.sentry.io",
    projectId: "1234567",
    envelopeUrl:
      "https://o4512605135765504.ingest.de.sentry.io/api/1234567/envelope/",
  });
  assert.equal(
    parseSentryDsn(
      "https://0123456789abcdef0123456789abcdef@example.com/1234567"
    ),
    null
  );
  assert.equal(parseSentryDsn(undefined), null);
});

test("Sentry scrubbing removes identity, secrets, query strings and ids", () => {
  const scrubbed = scrubSentryText(
    "failed for paul@example.com token=supersecretvalue " +
      "https://api.rizzbase.tech/projects/123e4567-e89b-12d3-a456-426614174000?key=abc " +
      "Bearer abcdefghijklmnopqrstuvwxyz"
  );
  assert.equal(scrubbed.includes("paul@example.com"), false);
  assert.equal(scrubbed.includes("supersecretvalue"), false);
  assert.equal(scrubbed.includes("key=abc"), false);
  assert.equal(scrubbed.includes("123e4567"), false);
  assert.equal(scrubbed.includes("abcdefghijklmnopqrstuvwxyz"), false);
  assert.equal(
    sanitizeSentryPath("/projects/123e4567-e89b-12d3-a456-426614174000/packs?x=1"),
    "/projects/:id/packs"
  );
});

test("Sentry event is allowlist only", () => {
  const event = buildSentryEvent(
    new Error("database failed for paul@example.com"),
    { route: "billing/webhook", method: "POST", status: 502 },
    { environment: "production", release: "abc123" },
    "0123456789abcdef0123456789abcdef"
  );
  const text = JSON.stringify(event);
  assert.equal(event.request.url, "https://api.rizzbase.tech/billing/webhook");
  assert.equal(event.tags.status, "502");
  assert.equal(text.includes("paul@example.com"), false);
  assert.deepEqual(event.user, { ip_address: null });
  assert.equal("breadcrumbs" in event, false);
  assert.equal("headers" in event.request, false);
  assert.equal("data" in event.request, false);
  assert.equal("cookies" in event.request, false);
  assert.equal("query_string" in event.request, false);
});

test("Sentry capture posts one scrubbed envelope and never throws", async () => {
  let request;
  const result = await captureSentryError(
    { dsn: DSN, environment: "production" },
    new Error("boom paul@example.com"),
    { route: "health", method: "GET", source: "manual-test" },
    async (url, init) => {
      request = { url, init };
      return new Response("{}", { status: 200 });
    }
  );
  assert.equal(result.configured, true);
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.match(result.eventId, /^[a-f0-9]{32}$/);
  assert.equal(
    request.url,
    "https://o4512605135765504.ingest.de.sentry.io/api/1234567/envelope/"
  );
  assert.match(request.init.headers["X-Sentry-Auth"], /sentry_version=7/);
  assert.equal(request.init.body.includes("paul@example.com"), false);
  assert.equal(request.init.body.split("\n").length, 3);

  const missing = await captureSentryError({}, new Error("boom"));
  assert.deepEqual(missing, {
    configured: false,
    ok: false,
    status: null,
    eventId: null,
  });
});

test("Expected gated 503 is recognised and real 5xx still reports", async () => {
  const gated = new Response(
    JSON.stringify({ error: { code: "PASSPORT_GATED" } }),
    { status: 503, headers: { "content-type": "application/json" } }
  );
  assert.equal(await isExpectedGatedResponse(gated), true);
  assert.equal((await gated.json()).error.code, "PASSPORT_GATED");
  const real = new Response(
    JSON.stringify({ error: { code: "INTERNAL_ERROR" } }),
    { status: 503, headers: { "content-type": "application/json" } }
  );
  assert.equal(await isExpectedGatedResponse(real), false);
  assert.equal(
    await isExpectedGatedResponse(new Response("nope", { status: 500 })),
    false
  );
});
