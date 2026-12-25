import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_SITE_BYTES,
  MAX_SITE_FILES,
  billingProofState,
  cleanChangeEventName,
  cleanFunctionName,
  cleanFunctionTrigger,
  cleanHttpsUrl,
  cleanProviderName,
  cleanSitePath,
  decodeBase64,
  manifestHash,
  parseJwt,
  siteContentType,
  verifyExternalJwt,
} from "../src/edge.ts";

test("site limits match the agreed caps", () => {
  assert.equal(MAX_SITE_FILES, 100);
  assert.equal(MAX_SITE_BYTES, 10 * 1024 * 1024);
});

test("cleanSitePath keeps safe relative paths", () => {
  assert.equal(cleanSitePath("index.html"), "index.html");
  assert.equal(cleanSitePath("/index.html"), "index.html");
  assert.equal(cleanSitePath("assets/app_v2.min.js"), "assets/app_v2.min.js");
  assert.equal(cleanSitePath("my-page.html"), "my-page.html");
  assert.equal(cleanSitePath("docs/guide/"), "docs/guide");
  assert.equal(cleanSitePath(".well-known/verify.txt"), ".well-known/verify.txt");
  assert.equal(cleanSitePath("a".repeat(200)), "a".repeat(200));
});

test("cleanSitePath refuses unsafe paths and leaves root to the caller", () => {
  for (const value of [
    "",
    "/",
    "   ",
    "../secret.txt",
    "docs/../secret.txt",
    "docs/./guide.html",
    "docs\\guide.html",
    "docs//guide.html",
    "//evil.example/x.html",
    "has space.html",
    "query.html?x=1",
    "hash.html#top",
    "percent%20name.html",
    "colon:name.html",
    "a".repeat(201),
    null,
    undefined,
    42,
    {},
  ]) {
    assert.equal(cleanSitePath(value), null, String(value));
  }
});

test("siteContentType maps known extensions and falls back safely", () => {
  assert.equal(siteContentType("index.html"), "text/html; charset=utf-8");
  assert.equal(siteContentType("STYLE.CSS"), "text/css; charset=utf-8");
  assert.equal(siteContentType("app.mjs"), "text/javascript; charset=utf-8");
  assert.equal(siteContentType("data.json"), "application/json; charset=utf-8");
  assert.equal(siteContentType("logo.svg"), "image/svg+xml");
  assert.equal(siteContentType("photo.jpeg"), "image/jpeg");
  assert.equal(siteContentType("font.woff2"), "font/woff2");
  assert.equal(siteContentType("module.wasm"), "application/wasm");
  assert.equal(siteContentType("archive.bin"), "application/octet-stream");
  assert.equal(siteContentType("LICENSE"), "application/octet-stream");
  assert.equal(siteContentType(".hidden"), "application/octet-stream");
  assert.equal(siteContentType(null), "application/octet-stream");
});

test("decodeBase64 decodes both alphabets with or without padding", () => {
  assert.deepEqual([...decodeBase64("aGVsbG8=")], [...new TextEncoder().encode("hello")]);
  assert.deepEqual([...decodeBase64("aGVsbG8")], [...new TextEncoder().encode("hello")]);
  assert.deepEqual([...decodeBase64("+/8=")], [251, 255]);
  assert.deepEqual([...decodeBase64("-_8")], [251, 255]);
  assert.deepEqual([...decodeBase64("")], []);
  assert.deepEqual([...decodeBase64("  aGk=  ")], [...new TextEncoder().encode("hi")]);
});

test("decodeBase64 refuses malformed values", () => {
  for (const value of ["a", "a===", "aGVs bG8=", "aGVsbG8!", "+-_8", "data:text/plain,aGk=", null, 7]) {
    assert.equal(decodeBase64(value), null, String(value));
  }
});

test("manifestHash is stable under reordering and changes with content", async () => {
  const files = [
    { path: "index.html", sha256: "AA".repeat(32), sizeBytes: 120 },
    { path: "assets/app.js", sha256: "bb".repeat(32), sizeBytes: 45 },
  ];
  const forward = await manifestHash(files);
  const reversed = await manifestHash([...files].reverse());
  assert.match(forward, /^[0-9a-f]{64}$/);
  assert.equal(forward, reversed);
  assert.deepEqual(files.map((file) => file.path), ["index.html", "assets/app.js"]);
  const resized = await manifestHash([
    files[0],
    { ...files[1], sizeBytes: 46 },
  ]);
  assert.notEqual(forward, resized);
  const rehashed = await manifestHash([
    files[0],
    { ...files[1], sha256: "cc".repeat(32) },
  ]);
  assert.notEqual(forward, rehashed);
  assert.equal(
    await manifestHash([]),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
  );
});

test("cleanProviderName normalizes simple provider names", () => {
  assert.equal(cleanProviderName(" Google "), "google");
  assert.equal(cleanProviderName("azure-ad"), "azure-ad");
  assert.equal(cleanProviderName("custom_oidc2"), "custom_oidc2");
  for (const value of ["", "9lives", "two words", "dot.name", "a".repeat(33), null]) {
    assert.equal(cleanProviderName(value), null, String(value));
  }
});

test("cleanHttpsUrl accepts plain https and refuses the rest", () => {
  assert.equal(cleanHttpsUrl("https://issuer.example.com"), "https://issuer.example.com/");
  assert.equal(
    cleanHttpsUrl("https://issuer.example.com/.well-known/jwks.json"),
    "https://issuer.example.com/.well-known/jwks.json"
  );
  assert.equal(cleanHttpsUrl("https://issuer.example.com:8443/keys?x=1"), null);
  for (const value of [
    "http://issuer.example.com",
    "https://user:pass@issuer.example.com",
    "https://user@issuer.example.com",
    "https://issuer.example.com/keys#frag",
    "https://issuer .example.com",
    "issuer.example.com",
    "javascript:alert(1)",
    "https://localhost/keys",
    "https://127.0.0.1/keys",
    "https://10.0.0.5/keys",
    "https://[::1]/keys",
    "https://metadata.google.internal/computeMetadata/v1/",
    "https://service.internal/keys",
    "",
    null,
  ]) {
    assert.equal(cleanHttpsUrl(value), null, String(value));
  }
});

test("function names triggers and change events stay inside their lists", () => {
  assert.equal(cleanFunctionName("sendWelcome"), "sendWelcome");
  assert.equal(cleanFunctionName(" on-record_created "), "on-record_created");
  for (const value of ["", "9lives", "two words", "dot.name", "a".repeat(65), null]) {
    assert.equal(cleanFunctionName(value), null, String(value));
  }
  assert.equal(cleanFunctionTrigger("http"), "http");
  assert.equal(cleanFunctionTrigger(" Change "), "change");
  assert.equal(cleanFunctionTrigger("schedule"), null);
  assert.equal(cleanFunctionTrigger(null), null);
  assert.equal(cleanChangeEventName("record.created"), "record.created");
  assert.equal(cleanChangeEventName("Record.Updated"), "record.updated");
  assert.equal(cleanChangeEventName("record.deleted"), "record.deleted");
  assert.equal(cleanChangeEventName("pack.created"), "pack.created");
  assert.equal(cleanChangeEventName("record.read"), null);
  assert.equal(cleanChangeEventName("user.created"), null);
  assert.equal(cleanChangeEventName(null), null);
});

function base64Url(bytes) {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function encodeJson(value) {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

const ISSUER = "https://issuer.example.com";
const AUDIENCE = "rizzbase-cloud";
const JWKS_URL = "https://issuer.example.com/.well-known/jwks.json";
const NOW = 1800000000;

const keyPair = await crypto.subtle.generateKey(
  {
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  },
  true,
  ["sign", "verify"]
);
const publicJwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
publicJwk.kid = "test-key-1";
publicJwk.use = "sig";
publicJwk.alg = "RS256";

async function makeToken(claims = {}, header = {}) {
  const signingInput = `${encodeJson({ alg: "RS256", typ: "JWT", kid: "test-key-1", ...header })}.${encodeJson({
    iss: ISSUER,
    aud: AUDIENCE,
    sub: "user-123",
    email: "person@example.com",
    iat: NOW - 60,
    nbf: NOW - 60,
    exp: NOW + 600,
    ...claims,
  })}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keyPair.privateKey,
    new TextEncoder().encode(signingInput)
  );
  return `${signingInput}.${base64Url(new Uint8Array(signature))}`;
}

function mockFetch(calls = []) {
  return async (url) => {
    calls.push(url);
    return { ok: true, status: 200, json: async () => ({ keys: [publicJwk] }) };
  };
}

const CONFIG = { issuer: ISSUER, audience: AUDIENCE, jwksUrl: JWKS_URL, nowSeconds: NOW };

test("parseJwt returns header payload signing input and signature bytes", async () => {
  const token = await makeToken();
  const parsed = parseJwt(token);
  assert.equal(parsed.header.alg, "RS256");
  assert.equal(parsed.header.kid, "test-key-1");
  assert.equal(parsed.payload.sub, "user-123");
  assert.equal(parsed.signingInput, token.split(".").slice(0, 2).join("."));
  assert.ok(parsed.signature instanceof Uint8Array);
  assert.equal(parsed.signature.length, 256);
  for (const value of ["", "one.two", "a.b.c.d", "!.!.!", null, 9]) {
    assert.equal(parseJwt(value), null, String(value));
  }
});

test("verifyExternalJwt accepts a genuine RS256 token from the JWKS", async () => {
  const calls = [];
  const result = await verifyExternalJwt(await makeToken(), CONFIG, mockFetch(calls));
  assert.deepEqual(result, { ok: true, subject: "user-123", email: "person@example.com" });
  assert.deepEqual(calls, [JWKS_URL]);
});

test("verifyExternalJwt accepts an audience list and a missing email", async () => {
  const token = await makeToken({ aud: ["other-app", AUDIENCE], email: undefined });
  const result = await verifyExternalJwt(token, CONFIG, mockFetch());
  assert.deepEqual(result, { ok: true, subject: "user-123", email: null });
});

test("verifyExternalJwt refuses a tampered payload", async () => {
  const token = await makeToken();
  const [head, , signature] = token.split(".");
  const forged = `${head}.${encodeJson({
    iss: ISSUER,
    aud: AUDIENCE,
    sub: "attacker",
    exp: NOW + 600,
  })}.${signature}`;
  const result = await verifyExternalJwt(forged, CONFIG, mockFetch());
  assert.deepEqual(result, { ok: false, reason: "invalid_signature" });
});

test("verifyExternalJwt refuses wrong audience and wrong issuer", async () => {
  const wrongAudience = await verifyExternalJwt(
    await makeToken({ aud: "someone-else" }),
    CONFIG,
    mockFetch()
  );
  assert.deepEqual(wrongAudience, { ok: false, reason: "invalid_audience" });
  const wrongIssuer = await verifyExternalJwt(
    await makeToken({ iss: "https://evil.example.com" }),
    CONFIG,
    mockFetch()
  );
  assert.deepEqual(wrongIssuer, { ok: false, reason: "invalid_issuer" });
});

test("verifyExternalJwt refuses expired and early tokens", async () => {
  const expired = await verifyExternalJwt(
    await makeToken({ exp: NOW - 3600 }),
    CONFIG,
    mockFetch()
  );
  assert.deepEqual(expired, { ok: false, reason: "expired" });
  const early = await verifyExternalJwt(
    await makeToken({ nbf: NOW + 3600 }),
    CONFIG,
    mockFetch()
  );
  assert.deepEqual(early, { ok: false, reason: "not_yet_valid" });
  const noExpiry = await verifyExternalJwt(
    await makeToken({ exp: undefined }),
    CONFIG,
    mockFetch()
  );
  assert.deepEqual(noExpiry, { ok: false, reason: "missing_expiry" });
});

test("verifyExternalJwt refuses other algorithms and unknown keys", async () => {
  const hsToken = await makeToken({}, { alg: "HS256" });
  assert.deepEqual(await verifyExternalJwt(hsToken, CONFIG, mockFetch()), {
    ok: false,
    reason: "unsupported_alg",
  });
  const unknownKid = await makeToken({}, { kid: "missing-key" });
  assert.deepEqual(await verifyExternalJwt(unknownKid, CONFIG, mockFetch()), {
    ok: false,
    reason: "unknown_kid",
  });
  const noKid = await makeToken({}, { kid: undefined });
  assert.deepEqual(await verifyExternalJwt(noKid, CONFIG, mockFetch()), {
    ok: false,
    reason: "missing_kid",
  });
});

test("verifyExternalJwt requires a subject and survives a failed JWKS fetch", async () => {
  const noSubject = await verifyExternalJwt(
    await makeToken({ sub: "  " }),
    CONFIG,
    mockFetch()
  );
  assert.deepEqual(noSubject, { ok: false, reason: "missing_subject" });
  const token = await makeToken();
  const down = async () => ({ ok: false, status: 503, json: async () => ({}) });
  assert.deepEqual(await verifyExternalJwt(token, CONFIG, down), {
    ok: false,
    reason: "jwks_fetch_failed",
  });
  const throwing = async () => {
    throw new Error("network down");
  };
  assert.deepEqual(await verifyExternalJwt(token, CONFIG, throwing), {
    ok: false,
    reason: "jwks_fetch_failed",
  });
  assert.deepEqual(
    await verifyExternalJwt(token, { ...CONFIG, jwksUrl: "http://issuer.example.com/keys" }, mockFetch()),
    { ok: false, reason: "invalid_config" }
  );
  assert.deepEqual(await verifyExternalJwt("not-a-token", CONFIG, mockFetch()), {
    ok: false,
    reason: "malformed_token",
  });
});

test("billingProofState starts unconfigured with a clear next step", () => {
  const state = billingProofState({});
  assert.equal(state.mode, "unconfigured");
  assert.equal(state.ready, false);
  assert.equal(state.nextStep, "Configure the payment API key.");
  assert.equal(state.webhookEventCount, 0);
  assert.equal(state.lastWebhookAt, null);
  assert.ok(state.checks.every((check) => check.ok === false));
});

test("billingProofState walks the sandbox proof in order", () => {
  const base = {
    apiKeyConfigured: true,
    apiKeyPrefix: "sk_test_",
    webhookSecretConfigured: true,
  };
  const waiting = billingProofState(base);
  assert.equal(waiting.mode, "sandbox");
  assert.equal(waiting.ready, false);
  assert.match(waiting.nextStep, /webhook/);
  const heard = billingProofState({
    ...base,
    webhookEventCount: 2,
    lastWebhookAt: "2026-12-21T10:00:00Z",
  });
  assert.match(heard.nextStep, /entitlement/);
  assert.equal(heard.lastWebhookAt, "2026-12-21T10:00:00Z");
  const provenInSandbox = billingProofState({
    ...base,
    webhookEventCount: 2,
    entitlementPro: true,
  });
  assert.equal(provenInSandbox.ready, false);
  assert.match(provenInSandbox.nextStep, /live/);
});

test("billingProofState is ready only for a complete live proof", () => {
  const state = billingProofState({
    apiKeyConfigured: true,
    apiKeyPrefix: "sk_live_",
    webhookSecretConfigured: true,
    webhookEventCount: 3,
    lastWebhookAt: 1800000000,
    entitlementPro: true,
  });
  assert.equal(state.mode, "live");
  assert.equal(state.ready, true);
  assert.ok(state.checks.every((check) => check.ok === true));
  assert.equal(state.lastWebhookAt, new Date(1800000000000).toISOString());
  const noSecret = billingProofState({
    apiKeyConfigured: true,
    apiKeyPrefix: "sk_live_",
    webhookEventCount: 3,
    entitlementPro: true,
  });
  assert.equal(noSecret.ready, false);
  assert.equal(noSecret.nextStep, "Configure the webhook secret.");
});

test("billingProofState never echoes secret values and distrusts odd prefixes", () => {
  const state = billingProofState({
    apiKeyConfigured: true,
    apiKeyPrefix: "sk_live_SECRETVALUE",
    webhookSecretConfigured: true,
    webhookEventCount: 1,
    entitlementPro: true,
  });
  assert.equal(state.mode, "live");
  assert.ok(!JSON.stringify(state).includes("SECRETVALUE"));
  assert.ok(!JSON.stringify(state).includes("sk_live_"));
  const unknown = billingProofState({
    apiKeyConfigured: true,
    apiKeyPrefix: "pk_",
    webhookSecretConfigured: true,
    webhookEventCount: 1,
    entitlementPro: true,
  });
  assert.equal(unknown.mode, "sandbox");
  assert.equal(unknown.ready, false);
  assert.match(unknown.nextStep, /Confirm/);
});
