var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/realtime.ts
var MAX_PACK_BYTES = 5 * 1024 * 1024;
var MAX_DEVICE_ID_LENGTH = 64;
function decidePack(currentVersion, expectedVersion, sizeBytes) {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    return {
      ok: false,
      code: "VALIDATION_FAILED",
      message: "Send the version you started from in the X-Expected-Version header."
    };
  }
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
    return {
      ok: false,
      code: "VALIDATION_FAILED",
      message: "The uploaded change pack is empty."
    };
  }
  if (sizeBytes > MAX_PACK_BYTES) {
    return {
      ok: false,
      code: "VALIDATION_FAILED",
      message: "A change pack may be at most 5 MB. Push a snapshot instead."
    };
  }
  if (expectedVersion !== currentVersion) {
    return { ok: false, code: "VERSION_CONFLICT", currentVersion };
  }
  return { ok: true, version: currentVersion + 1 };
}
__name(decidePack, "decidePack");
function cleanDeviceId(value) {
  if (value === null) return null;
  const deviceId = value.trim();
  if (deviceId.length === 0 || deviceId.length > MAX_DEVICE_ID_LENGTH) {
    return null;
  }
  if (!/^[A-Za-z0-9._-]+$/.test(deviceId)) return null;
  return deviceId;
}
__name(cleanDeviceId, "cleanDeviceId");
function parseSince(value) {
  if (value === null) return 0;
  if (!/^\d+$/.test(value)) return null;
  const since = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(since)) return null;
  return since;
}
__name(parseSince, "parseSince");
function packNotice(input) {
  return {
    type: "pack",
    projectId: input.projectId,
    packId: input.packId,
    baseVersion: input.baseVersion,
    version: input.version,
    deviceId: input.deviceId
  };
}
__name(packNotice, "packNotice");
function packR2Key(projectId, version, packId) {
  return `packs/${projectId}/${version}-${packId}`;
}
__name(packR2Key, "packR2Key");

// src/roles.ts
var RANK = { viewer: 1, editor: 2, owner: 3 };
var NEEDED = { read: 1, write: 2, manage: 3 };
function cleanInviteRole(value) {
  return value === "editor" || value === "viewer" ? value : null;
}
__name(cleanInviteRole, "cleanInviteRole");
function roleAllows(role, action) {
  return role !== null && RANK[role] >= NEEDED[action];
}
__name(roleAllows, "roleAllows");

// src/billing.ts
var PLANS = {
  pro_monthly_usd: {
    code: "pro_monthly_usd",
    productId: "prod_af51f26c09d14f62b578",
    name: "Rizzbase Cloud Pro Monthly",
    kind: "subscription",
    currency: "USD",
    amount: "5.00",
    corridors: ["USD_CARD"],
    passDays: null
  },
  pro_yearly_usd: {
    code: "pro_yearly_usd",
    productId: "prod_4f56926702234131b114",
    name: "Rizzbase Cloud Pro Yearly",
    kind: "subscription",
    currency: "USD",
    amount: "50.00",
    corridors: ["USD_CARD"],
    passDays: null
  },
  pro_pass_30d_ngn: {
    code: "pro_pass_30d_ngn",
    productId: "prod_a44b0c7c4e5d47318c13",
    name: "Rizzbase Cloud Pro Nigeria 30 Day Pass",
    kind: "pass",
    currency: "NGN",
    amount: "7500.00",
    corridors: ["NGN_BANK_TRANSFER", "NGN_CARD"],
    passDays: 30
  },
  pro_pass_year_ngn: {
    code: "pro_pass_year_ngn",
    productId: "prod_4150f145393343eea5de",
    name: "Rizzbase Cloud Pro Nigeria Yearly Pass",
    kind: "pass",
    currency: "NGN",
    amount: "75000.00",
    corridors: ["NGN_BANK_TRANSFER", "NGN_CARD"],
    passDays: 365
  }
};
function planByCode(value) {
  if (typeof value !== "string") return null;
  return PLANS[value] ?? null;
}
__name(planByCode, "planByCode");
function planByProductId(productId) {
  if (typeof productId !== "string") return null;
  for (const plan of Object.values(PLANS)) {
    if (plan.productId === productId) return plan;
  }
  return null;
}
__name(planByProductId, "planByProductId");
var FREE_LIMITS = {
  projectLimit: 3,
  storageLimitBytes: 100 * 1024 * 1024
};
var PRO_LIMITS = {
  projectLimit: 25,
  storageLimitBytes: 5 * 1024 * 1024 * 1024
};
var PLAN_LIMIT_TABLE = {
  free: {
    ...FREE_LIMITS,
    teamSeatsPerProject: null,
    projectKeysPerProject: null,
    inactivityPause: false,
    dollarPrice: "0",
    nairaPrice: "0",
    renewal: "none"
  },
  pro: {
    ...PRO_LIMITS,
    teamSeatsPerProject: null,
    projectKeysPerProject: null,
    inactivityPause: false,
    dollarPrice: "5 monthly or 50 yearly",
    nairaPrice: "7500 for 30 days or 75000 yearly",
    renewal: "Dollar subscription renews automatically. Nigeria pass renews by hand."
  }
};
function entitlementIsPro(row, now = /* @__PURE__ */ new Date()) {
  if (!row) return false;
  if (row.pass_granted_until) {
    const passEnd = Date.parse(row.pass_granted_until);
    if (!Number.isNaN(passEnd) && passEnd > now.getTime()) return true;
  }
  if (row.kind === "pass") {
    return row.status === "active" && row.current_period_end !== null && Date.parse(row.current_period_end) > now.getTime();
  }
  if (row.status === "trialing" || row.status === "active") return true;
  if (!row.current_period_end) return false;
  const end = Date.parse(row.current_period_end);
  if (Number.isNaN(end)) return false;
  if (row.status === "past_due") {
    return end + 10 * 24 * 60 * 60 * 1e3 > now.getTime();
  }
  if (row.status === "canceled") return end > now.getTime();
  return false;
}
__name(entitlementIsPro, "entitlementIsPro");
function limitsFor(row, now) {
  const base = entitlementIsPro(row, now) ? PRO_LIMITS : FREE_LIMITS;
  if (!row) return base;
  return {
    projectLimit: row.override_project_limit && row.override_project_limit > 0 ? row.override_project_limit : base.projectLimit,
    storageLimitBytes: row.override_storage_limit_bytes && row.override_storage_limit_bytes > 0 ? row.override_storage_limit_bytes : base.storageLimitBytes
  };
}
__name(limitsFor, "limitsFor");
function checkoutBody(input) {
  const base = input.appBaseUrl.replace(/\/+$/, "");
  return {
    product_cart: [{ product_id: input.plan.productId, quantity: 1 }],
    customer: { email: input.email },
    customer_creation: "always",
    billing_currency: input.plan.currency,
    payment_method_types: input.plan.corridors,
    reference: input.reference,
    metadata: {
      rizzbase_user_id: input.userId,
      plan_code: input.plan.code
    },
    success_url: `${base}/cloud/billing?checkout=success`,
    cancel_url: `${base}/cloud/billing?checkout=cancelled`,
    expires_in_minutes: 60
  };
}
__name(checkoutBody, "checkoutBody");
function bachsBaseUrl(apiKey) {
  return apiKey.startsWith("sk_sandbox_") ? "https://sandbox-api.bachs.io" : "https://api.bachs.io";
}
__name(bachsBaseUrl, "bachsBaseUrl");
async function verifyBachsSignature(rawBody, signatureV2, secret, nowSeconds = Math.floor(Date.now() / 1e3), toleranceSeconds = 300, v1Headers) {
  if (!secret) return false;
  if (!signatureV2 && v1Headers?.timestamp && v1Headers?.signature) {
    signatureV2 = `t=${v1Headers.timestamp},v1=${v1Headers.signature}`;
  }
  if (!signatureV2) return false;
  let timestamp = null;
  const signatures = [];
  for (const part of signatureV2.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key2 = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key2 === "t") timestamp = value;
    if (key2 === "v1" && value) signatures.push(value.toLowerCase());
  }
  if (!timestamp || signatures.length === 0) return false;
  const sentAt = Number.parseInt(timestamp, 10);
  if (!Number.isInteger(sentAt)) return false;
  if (Math.abs(nowSeconds - sentAt) > toleranceSeconds) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${rawBody}`)
  );
  const expected = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return signatures.some((candidate) => timingSafeEqualHex(candidate, expected));
}
__name(verifyBachsSignature, "verifyBachsSignature");
function timingSafeEqualHex(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
__name(timingSafeEqualHex, "timingSafeEqualHex");
function parseBachsEvent(rawBody) {
  let value;
  try {
    value = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const event = value;
  if (typeof event.id !== "string" || typeof event.type !== "string" || typeof event.created_at !== "string" || !event.data || typeof event.data !== "object") {
    return null;
  }
  return event;
}
__name(parseBachsEvent, "parseBachsEvent");
function str(value) {
  return typeof value === "string" && value ? value : null;
}
__name(str, "str");
function metadataOf(data) {
  const metadata = data.metadata;
  return metadata && typeof metadata === "object" ? metadata : {};
}
__name(metadataOf, "metadataOf");
function subscriptionStateFromEvent(event) {
  const data = event.data;
  const metadata = metadataOf(data);
  const userId = str(metadata.rizzbase_user_id);
  const subscriptionId = str(data.id) ?? str(data.subscription_id);
  const status = str(data.status);
  if (!userId || !subscriptionId || !status) return null;
  const product = data.product;
  const items = Array.isArray(data.items) ? data.items : [];
  const firstItem = items[0] ?? {};
  const productId = str(product?.id) ?? str(product?.product_id) ?? str(firstItem.product_id);
  const plan = productId ? planByProductId(productId) : planByCode(metadata.plan_code);
  if (!plan || plan.kind !== "subscription") return null;
  const currency = str(data.currency);
  if (currency && currency !== plan.currency) return null;
  const customer = data.customer;
  return {
    userId,
    plan,
    status,
    customerId: str(customer?.customer_id) ?? str(customer?.id),
    subscriptionId,
    currentPeriodEnd: str(data.current_period_end),
    cancelAtPeriodEnd: data.cancel_at_period_end === true,
    eventAt: event.created_at
  };
}
__name(subscriptionStateFromEvent, "subscriptionStateFromEvent");
function passPaymentFromEvent(event) {
  if (event.type !== "collection.succeeded") return null;
  const data = event.data;
  const chargeStatus = str(data.status);
  if (chargeStatus && !["SUCCEEDED", "ACCEPTED", "OVERPAID"].includes(chargeStatus)) {
    return null;
  }
  return passPaymentCore(event, data);
}
__name(passPaymentFromEvent, "passPaymentFromEvent");
function passPaymentFromCheckoutEvent(event) {
  if (event.type !== "checkout.completed") return null;
  const data = event.data;
  if (str(data.payment_status) !== "paid") return null;
  const mode = str(data.mode);
  if (mode && mode !== "payment") return null;
  return passPaymentCore(event, data);
}
__name(passPaymentFromCheckoutEvent, "passPaymentFromCheckoutEvent");
function passPaymentCore(event, data) {
  const metadata = metadataOf(data);
  const userId = str(metadata.rizzbase_user_id);
  const reference = str(data.reference);
  const amount = str(data.amount);
  const currency = str(data.currency);
  if (!userId || !reference || !amount || !currency) return null;
  const products = Array.isArray(data.products) ? data.products : [];
  const productIds = products.map(
    (item) => item && typeof item === "object" ? str(item.product_id) : null
  ).filter(Boolean);
  const plan = planByCode(metadata.plan_code) ?? productIds.map((id) => planByProductId(id)).find(Boolean) ?? null;
  if (!plan || plan.kind !== "pass") return null;
  if (productIds.length > 0 && !productIds.includes(plan.productId)) {
    return null;
  }
  if (currency !== plan.currency) return null;
  if (!amountsAtLeast(amount, plan.amount)) return null;
  const customer = data.customer;
  return {
    userId,
    plan,
    reference,
    checkoutId: str(data.checkout_id) ?? (event.type === "checkout.completed" ? str(data.id) : null),
    chargeId: str(data.charge_id),
    customerId: str(customer?.id) ?? str(customer?.customer_id),
    amount,
    currency,
    eventAt: event.created_at
  };
}
__name(passPaymentCore, "passPaymentCore");
function invoicePaidFromEvent(event) {
  if (event.type !== "invoice.paid") return null;
  const data = event.data;
  const subscription = data.subscription && typeof data.subscription === "object" ? data.subscription : {};
  const subscriptionId = str(data.subscription_id) ?? str(subscription.id) ?? str(subscription.subscription_id);
  if (!subscriptionId) return null;
  const periodEnd = str(data.period_end) ?? str(data.billing_period_end) ?? str(data.current_period_end) ?? str(subscription.current_period_end);
  return {
    subscriptionId,
    periodEnd: periodEnd && !Number.isNaN(Date.parse(periodEnd)) ? periodEnd : null,
    eventAt: event.created_at
  };
}
__name(invoicePaidFromEvent, "invoicePaidFromEvent");
function amountsAtLeast(a, b) {
  const parts = /* @__PURE__ */ __name((value) => {
    const match = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
    if (!match) return null;
    return [match[1].replace(/^0+(?=\d)/, ""), match[2] ?? ""];
  }, "parts");
  const left = parts(a);
  const right = parts(b);
  if (!left || !right) return false;
  if (left[0].length !== right[0].length) {
    return left[0].length > right[0].length;
  }
  if (left[0] !== right[0]) return left[0] > right[0];
  const width = Math.max(left[1].length, right[1].length);
  return left[1].padEnd(width, "0") >= right[1].padEnd(width, "0");
}
__name(amountsAtLeast, "amountsAtLeast");
function amountsEqual(a, b) {
  const norm = /* @__PURE__ */ __name((value) => {
    const match = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
    if (!match) return null;
    const whole = match[1].replace(/^0+(?=\d)/, "");
    const fraction = (match[2] ?? "").replace(/0+$/, "");
    return fraction ? `${whole}.${fraction}` : whole;
  }, "norm");
  const left = norm(a);
  const right = norm(b);
  return left !== null && left === right;
}
__name(amountsEqual, "amountsEqual");
function eventIsStale(eventAt, storedEventAt) {
  if (!storedEventAt) return false;
  const incoming = Date.parse(eventAt);
  const stored = Date.parse(storedEventAt);
  if (Number.isNaN(incoming) || Number.isNaN(stored)) return false;
  return incoming < stored;
}
__name(eventIsStale, "eventIsStale");

// src/sentry.ts
var CLIENT_NAME = "rizzbase-cloud-sentry";
var CLIENT_VERSION = "1.0.0";
function parseSentryDsn(dsn) {
  if (!dsn) return null;
  try {
    const url = new URL(dsn);
    const projectId = url.pathname.split("/").filter(Boolean).at(-1) ?? "";
    if (url.protocol !== "https:" || !url.username || !/^[a-f0-9]{16,}$/i.test(url.username) || !/^\d+$/.test(projectId) || !(url.hostname === "sentry.io" || url.hostname.endsWith(".sentry.io"))) {
      return null;
    }
    return {
      publicKey: url.username,
      host: url.hostname,
      projectId,
      envelopeUrl: `https://${url.hostname}/api/${projectId}/envelope/`
    };
  } catch {
    return null;
  }
}
__name(parseSentryDsn, "parseSentryDsn");
function scrubSentryText(value) {
  let text = (value instanceof Error ? value.message : String(value ?? "")).slice(0, 2e3);
  text = text.replace(/[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,24}/gi, "[email]").replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
    try {
      const url = new URL(match);
      return `${url.origin}${sanitizeSentryPath(url.pathname)}`;
    } catch {
      return "[url]";
    }
  }).replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [filtered]").replace(/\bBasic\s+[A-Za-z0-9+/=]+/gi, "Basic [filtered]").replace(
    /\b(password|passwd|pwd|token|secret|api[_-]?key|authorization|cookie|session|jwt|credential)s?\b\s*[:=]\s*[^\s,;]+/gi,
    "$1=[filtered]"
  ).replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[jwt]").replace(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi,
    "[id]"
  ).replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]").replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[filtered]");
  return text.slice(0, 500) || "Unknown error";
}
__name(scrubSentryText, "scrubSentryText");
function sanitizeSentryPath(path) {
  const clean = path.split(/[?#]/, 1)[0] || "/";
  const segments = clean.split("/").filter(Boolean).map((segment) => {
    const decoded = safeDecode(segment);
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(decoded) || /^[A-Za-z0-9_-]{24,}$/.test(decoded) || /^\d+$/.test(decoded)) {
      return ":id";
    }
    return scrubSentryText(decoded).replace(/[^A-Za-z0-9._~:@-]/g, "-");
  });
  return `/${segments.join("/")}`.slice(0, 300);
}
__name(sanitizeSentryPath, "sanitizeSentryPath");
function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
__name(safeDecode, "safeDecode");
function stackFrames(error) {
  const stack = error instanceof Error ? error.stack ?? "" : "";
  const frames = [];
  for (const line of stack.split("\n").slice(1, 31)) {
    const match = line.match(/^\s*at\s+(?:(.+?)\s+\()?(.+?):(\d+):(\d+)\)?\s*$/);
    if (!match) continue;
    const filename = scrubSentryText(match[2]).split(/[?#]/, 1)[0];
    frames.push({
      function: scrubSentryText(match[1] || "anonymous").slice(0, 160),
      filename: filename.slice(0, 300),
      lineno: Number(match[3]),
      colno: Number(match[4]),
      in_app: !filename.includes("node_modules")
    });
  }
  return frames.reverse();
}
__name(stackFrames, "stackFrames");
function newEventId() {
  return crypto.randomUUID().replaceAll("-", "");
}
__name(newEventId, "newEventId");
function buildSentryEvent(error, context = {}, config = {}, eventId = newEventId()) {
  const route = context.route ? sanitizeSentryPath(context.route.startsWith("/") ? context.route : `/${context.route}`) : "/unknown";
  const type = error instanceof Error && error.name ? error.name : "Error";
  const tags = {
    service: "rizzbase-cloud-api",
    route
  };
  if (context.method) tags.method = context.method.toUpperCase().slice(0, 12);
  if (context.status) tags.status = String(context.status);
  if (context.source) tags.source = scrubSentryText(context.source).slice(0, 80);
  return {
    event_id: eventId,
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    platform: "javascript",
    level: "error",
    environment: config.environment || "production",
    ...config.release ? { release: scrubSentryText(config.release).slice(0, 160) } : {},
    logger: "rizzbase-cloud-api",
    transaction: `${tags.method ?? "UNKNOWN"} ${route}`,
    fingerprint: ["rizzbase-cloud-api", route, String(context.status ?? type)],
    tags,
    // Sentry infers IP for JavaScript events when user is omitted.
    // Explicit null stops that inference. No identity is sent.
    user: { ip_address: null },
    contexts: {
      runtime: { name: "Cloudflare Workers" }
    },
    request: {
      method: tags.method ?? "UNKNOWN",
      url: `https://api.rizzbase.tech${route}`
    },
    exception: {
      values: [
        {
          type: scrubSentryText(type).slice(0, 120),
          value: scrubSentryText(error),
          stacktrace: { frames: stackFrames(error) }
        }
      ]
    },
    sdk: { name: CLIENT_NAME, version: CLIENT_VERSION }
  };
}
__name(buildSentryEvent, "buildSentryEvent");
async function isExpectedGatedResponse(response) {
  if (response.status !== 503) return false;
  try {
    const body = await response.clone().json();
    return body?.error?.code === "PASSPORT_GATED";
  } catch {
    return false;
  }
}
__name(isExpectedGatedResponse, "isExpectedGatedResponse");
async function captureSentryError(config, error, context = {}, fetchImpl = fetch) {
  const parsed = parseSentryDsn(config.dsn);
  if (!parsed) {
    return { configured: false, ok: false, status: null, eventId: null };
  }
  const eventId = newEventId();
  const event = buildSentryEvent(error, context, config, eventId);
  const payload = JSON.stringify(event);
  const envelope = [
    JSON.stringify({
      event_id: eventId,
      sent_at: (/* @__PURE__ */ new Date()).toISOString(),
      dsn: config.dsn
    }),
    JSON.stringify({
      type: "event",
      length: new TextEncoder().encode(payload).byteLength
    }),
    payload
  ].join("\n");
  try {
    const response = await fetchImpl(parsed.envelopeUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_client=${CLIENT_NAME}/${CLIENT_VERSION}, sentry_key=${parsed.publicKey}`
      },
      body: envelope,
      signal: AbortSignal.timeout(3e3)
    });
    return {
      configured: true,
      ok: response.ok,
      status: response.status,
      eventId
    };
  } catch {
    return { configured: true, ok: false, status: null, eventId };
  }
}
__name(captureSentryError, "captureSentryError");

// src/mfa.ts
var BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Encode(bytes) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = value << 8 | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[value >>> bits - 5 & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[value << 5 - bits & 31];
  return out;
}
__name(base32Encode, "base32Encode");
function generateTotpSecret() {
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  return { bytes, base32: base32Encode(bytes) };
}
__name(generateTotpSecret, "generateTotpSecret");
function otpauthUri(email, secretBase32) {
  const label = encodeURIComponent(`Rizzbase Cloud:${email}`);
  const params = new URLSearchParams({
    secret: secretBase32,
    issuer: "Rizzbase Cloud",
    algorithm: "SHA1",
    digits: "6",
    period: "30"
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}
__name(otpauthUri, "otpauthUri");
async function totpCode(secret, step) {
  const counter = new Uint8Array(8);
  let remaining = BigInt(step);
  for (let i = 7; i >= 0; i--) {
    counter[i] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  const key = await crypto.subtle.importKey(
    "raw",
    secret,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"]
  );
  const digest = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, counter)
  );
  const offset = digest[digest.length - 1] & 15;
  const binary = (digest[offset] & 127) << 24 | (digest[offset + 1] & 255) << 16 | (digest[offset + 2] & 255) << 8 | digest[offset + 3] & 255;
  return String(binary % 1e6).padStart(6, "0");
}
__name(totpCode, "totpCode");
async function verifyTotp(secret, code, nowMs = Date.now()) {
  if (!/^\d{6}$/.test(code)) return null;
  const step = Math.floor(nowMs / 3e4);
  for (const candidate of [step, step - 1, step + 1]) {
    if (candidate < 0) continue;
    const expected = await totpCode(secret, candidate);
    let diff = 0;
    for (let i = 0; i < 6; i++) {
      diff |= expected.charCodeAt(i) ^ code.charCodeAt(i);
    }
    if (diff === 0) return candidate;
  }
  return null;
}
__name(verifyTotp, "verifyTotp");
function mfaConfigured(secret) {
  return typeof secret === "string" && secret.trim().length >= 32;
}
__name(mfaConfigured, "mfaConfigured");
async function sealingKey(secret) {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    "HKDF",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new TextEncoder().encode("rizzbase-cloud-mfa-v1"),
      info: new TextEncoder().encode("totp-secret-sealing")
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}
__name(sealingKey, "sealingKey");
function bytesToBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
__name(bytesToBase64, "bytesToBase64");
function base64ToBytes(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
__name(base64ToBytes, "base64ToBytes");
async function sealTotpSecret(encryptionSecret, userId, secretBytes) {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const sealed = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: new TextEncoder().encode(userId)
    },
    await sealingKey(encryptionSecret),
    secretBytes
  );
  return {
    ciphertext: bytesToBase64(new Uint8Array(sealed)),
    iv: bytesToBase64(iv)
  };
}
__name(sealTotpSecret, "sealTotpSecret");
async function openTotpSecret(encryptionSecret, userId, ciphertext, iv) {
  try {
    const opened = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: base64ToBytes(iv),
        additionalData: new TextEncoder().encode(userId)
      },
      await sealingKey(encryptionSecret),
      base64ToBytes(ciphertext)
    );
    return new Uint8Array(opened);
  } catch {
    return null;
  }
}
__name(openTotpSecret, "openTotpSecret");
function generateRecoveryCodes(count = 10) {
  const codes = [];
  for (let i = 0; i < count; i++) {
    const bytes = new Uint8Array(10);
    crypto.getRandomValues(bytes);
    const raw = base32Encode(bytes);
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`);
  }
  return codes;
}
__name(generateRecoveryCodes, "generateRecoveryCodes");
function cleanRecoveryCode(value) {
  if (typeof value !== "string") return null;
  const clean = value.toUpperCase().replace(/[\s-]/g, "");
  return /^[A-Z2-7]{16}$/.test(clean) ? clean : null;
}
__name(cleanRecoveryCode, "cleanRecoveryCode");
function cleanTotpCode(value) {
  if (typeof value !== "string") return null;
  const clean = value.replace(/\s/g, "");
  return /^\d{6}$/.test(clean) ? clean : null;
}
__name(cleanTotpCode, "cleanTotpCode");

// src/keys.ts
var PROJECT_KEY_SCOPES = [
  "records:write",
  "records:read",
  "records:delete"
];
function cleanProjectKeyType(value) {
  return value === "publishable" || value === "secret" ? value : null;
}
__name(cleanProjectKeyType, "cleanProjectKeyType");
function cleanProjectKeyScopes(value, keyType) {
  if (value === void 0) {
    return keyType === "publishable" ? ["records:write"] : [...PROJECT_KEY_SCOPES];
  }
  if (!Array.isArray(value) || value.length === 0 || value.length > 3) {
    return null;
  }
  const scopes = [...new Set(value)];
  if (scopes.some(
    (scope) => typeof scope !== "string" || !PROJECT_KEY_SCOPES.includes(scope)
  )) {
    return null;
  }
  if (keyType === "publishable" && scopes.some((scope) => scope !== "records:write")) {
    return null;
  }
  return scopes;
}
__name(cleanProjectKeyScopes, "cleanProjectKeyScopes");
function parseStoredScopes(value) {
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (scope) => PROJECT_KEY_SCOPES.includes(scope)
    );
  } catch {
    return [];
  }
}
__name(parseStoredScopes, "parseStoredScopes");
function cleanAllowedOrigins(value, keyType) {
  if (value === void 0) return keyType === "publishable" ? null : [];
  if (!Array.isArray(value) || value.length > 10) return null;
  if (keyType === "publishable" && value.length === 0) return null;
  const origins = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    let url;
    try {
      url = new URL(item.trim());
    } catch {
      return null;
    }
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
      return null;
    }
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      return null;
    }
    if (!origins.includes(url.origin)) origins.push(url.origin);
  }
  return origins;
}
__name(cleanAllowedOrigins, "cleanAllowedOrigins");
function parseStoredOrigins(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((origin) => typeof origin === "string") : [];
  } catch {
    return [];
  }
}
__name(parseStoredOrigins, "parseStoredOrigins");
function cleanKeyExpiry(value) {
  if (value === void 0 || value === null) return null;
  if (typeof value !== "string") return void 0;
  const expiry = new Date(value);
  const now = Date.now();
  const oneYear = 366 * 24 * 60 * 60 * 1e3;
  if (Number.isNaN(expiry.getTime()) || expiry.getTime() <= now || expiry.getTime() > now + oneYear) {
    return void 0;
  }
  return expiry.toISOString();
}
__name(cleanKeyExpiry, "cleanKeyExpiry");
function cleanRecordLabel(value) {
  if (typeof value !== "string") return null;
  const label = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(label) ? label : null;
}
__name(cleanRecordLabel, "cleanRecordLabel");
var BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
function cleanSealedEnvelope(value) {
  if (typeof value !== "string" || value.length < 80 || value.length > 65536) {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (parsed.v !== 1 || parsed.alg !== "AES-256-GCM" || parsed.kdf !== "PBKDF2-SHA-256" || !Number.isInteger(parsed.iterations) || (parsed.iterations ?? 0) < 1e5 || (parsed.iterations ?? 0) > 2e6 || typeof parsed.salt !== "string" || typeof parsed.iv !== "string" || typeof parsed.ciphertext !== "string" || !BASE64.test(parsed.salt) || !BASE64.test(parsed.iv) || !BASE64.test(parsed.ciphertext) || parsed.salt.length < 16 || parsed.salt.length > 64 || parsed.iv.length < 12 || parsed.iv.length > 32 || parsed.ciphertext.length < 16) {
    return null;
  }
  return JSON.stringify({
    v: 1,
    alg: parsed.alg,
    kdf: parsed.kdf,
    iterations: parsed.iterations,
    salt: parsed.salt,
    iv: parsed.iv,
    ciphertext: parsed.ciphertext
  });
}
__name(cleanSealedEnvelope, "cleanSealedEnvelope");
function projectKeyPrefix(keyType) {
  return keyType === "publishable" ? "rzb_pk_" : "rzb_sk_";
}
__name(projectKeyPrefix, "projectKeyPrefix");

// src/appAuth.ts
var RULE_PRESETS = [
  {
    id: "private",
    label: "Private app",
    description: "Signed in app users create, read, update and delete only records they own. Publishable keys cannot write alone."
  },
  {
    id: "public_write_private_read",
    label: "Public write, private read",
    description: "A publishable key can create sealed records such as waitlist entries. Signed in app users reach only records they own."
  },
  {
    id: "shared_workspace",
    label: "Shared workspace",
    description: "Signed in app users can read and write shared project records. Delete stays with the record owner, a secret key or the dashboard."
  },
  {
    id: "admin_only",
    label: "Admin only",
    description: "App users and publishable keys cannot touch records. A secret key or the dashboard manages every record."
  }
];
var DEFAULT_RULE_PRESET = "public_write_private_read";
function cleanRulePreset(value) {
  return RULE_PRESETS.some((preset) => preset.id === value) ? value : null;
}
__name(cleanRulePreset, "cleanRulePreset");
function cleanRuleActor(value) {
  return value === "publishable" || value === "app_user" || value === "secret" || value === "dashboard" ? value : null;
}
__name(cleanRuleActor, "cleanRuleActor");
function cleanRuleAction(value) {
  return value === "create" || value === "read" || value === "update" || value === "delete" ? value : null;
}
__name(cleanRuleAction, "cleanRuleAction");
function decideRule(input) {
  const { preset, actor, action, ownsRecord = false } = input;
  if (actor === "secret" || actor === "dashboard") {
    return {
      allowed: true,
      reason: actor === "secret" ? "A secret key acts for the developer server inside its one project." : "The dashboard acts for a project member with the matching project role."
    };
  }
  if (preset === "admin_only") {
    return {
      allowed: false,
      reason: "Admin only projects refuse app user and publishable record access."
    };
  }
  if (actor === "publishable") {
    if (preset === "public_write_private_read" && action === "create") {
      return {
        allowed: true,
        reason: "Public write allows a publishable key to create one sealed record from an allowed origin."
      };
    }
    return {
      allowed: false,
      reason: "Publishable keys can create sealed records only when the public write preset is active."
    };
  }
  if (preset === "shared_workspace") {
    if (action === "delete" && !ownsRecord) {
      return {
        allowed: false,
        reason: "Shared workspace delete stays with the record owner, a secret key or the dashboard."
      };
    }
    return {
      allowed: true,
      reason: "Shared workspace app users can work with shared sealed records."
    };
  }
  if (action === "create") {
    return {
      allowed: true,
      reason: "A signed in app user can create a sealed record they own."
    };
  }
  if (ownsRecord) {
    return {
      allowed: true,
      reason: "The signed in app user owns this sealed record."
    };
  }
  return {
    allowed: false,
    reason: "Private records stay with the app user who owns them."
  };
}
__name(decideRule, "decideRule");
function cleanAppEmail(value) {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 254) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}
__name(cleanAppEmail, "cleanAppEmail");
function cleanAppPassword(value) {
  return typeof value === "string" && value.length >= 10 && value.length <= 128 ? value : null;
}
__name(cleanAppPassword, "cleanAppPassword");
function cleanExternalId(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const externalId = String(value).trim();
  return externalId.length > 0 && externalId.length <= 160 ? externalId : null;
}
__name(cleanExternalId, "cleanExternalId");
function cleanMigrationSource(value) {
  return value === "supabase" || value === "firebase" || value === "generic" ? value : null;
}
__name(cleanMigrationSource, "cleanMigrationSource");
var APP_USER_ROLES = [
  "user",
  "admin",
  "moderator",
  "support"
];
function cleanAppUserRole(value) {
  return APP_USER_ROLES.includes(value) ? value : null;
}
__name(cleanAppUserRole, "cleanAppUserRole");
function cleanDisplayName(value) {
  if (typeof value !== "string") return null;
  const name = value.replace(/\s+/g, " ").trim();
  if (name.length === 0) return null;
  return name.length <= 120 ? name : null;
}
__name(cleanDisplayName, "cleanDisplayName");
function appUserProvider(row) {
  if (row.auth_provider) return row.auth_provider;
  if (row.source) return row.source;
  if (row.is_anonymous) return "anonymous";
  return "email";
}
__name(appUserProvider, "appUserProvider");
function cleanAppUserStatusFilter(value) {
  return value === "active" || value === "disabled" || value === "invited" ? value : null;
}
__name(cleanAppUserStatusFilter, "cleanAppUserStatusFilter");
function cleanProviderFilter(value) {
  if (!value) return null;
  const provider = value.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(provider) ? provider : null;
}
__name(cleanProviderFilter, "cleanProviderFilter");
function csvCell(value) {
  let text = value === null || value === void 0 ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}
__name(csvCell, "csvCell");

// src/edge.ts
var MAX_SITE_FILES = 100;
var MAX_SITE_BYTES = 10 * 1024 * 1024;
var MAX_SITE_PATH_LENGTH = 200;
var MAX_URL_LENGTH = 2048;
var MAX_TOKEN_LENGTH = 8192;
var CLOCK_SKEW_SECONDS = 60;
function cleanSitePath(value) {
  if (typeof value !== "string") return null;
  let path = value.trim();
  if (path.startsWith("/")) path = path.slice(1);
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  if (path.length === 0 || path.length > MAX_SITE_PATH_LENGTH) return null;
  if (path.includes("\\")) return null;
  if (!/^[A-Za-z0-9/._-]+$/.test(path)) return null;
  for (const segment of path.split("/")) {
    if (segment === "" || segment === "." || segment === "..") return null;
  }
  return path;
}
__name(cleanSitePath, "cleanSitePath");
var CONTENT_TYPES = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8",
  webmanifest: "application/manifest+json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  pdf: "application/pdf",
  wasm: "application/wasm",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  zip: "application/zip"
};
function siteContentType(path) {
  if (typeof path !== "string") return "application/octet-stream";
  const name = path.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "application/octet-stream";
  const extension = name.slice(dot + 1).toLowerCase();
  return CONTENT_TYPES[extension] ?? "application/octet-stream";
}
__name(siteContentType, "siteContentType");
function decodeBase64(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text === "") return new Uint8Array(0);
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) return null;
  const hasStandard = /[+/]/.test(text);
  const hasUrlSafe = /[-_]/.test(text);
  if (hasStandard && hasUrlSafe) return null;
  const core = text.replace(/=+$/, "");
  if (core.length % 4 === 1) return null;
  if (text.includes("=") && text.length % 4 !== 0) return null;
  const standard = core.replace(/-/g, "+").replace(/_/g, "/");
  const padded = standard + "=".repeat((4 - standard.length % 4) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}
__name(decodeBase64, "decodeBase64");
async function manifestHash(files) {
  const sorted = [...files].sort((a, b) => {
    if (a.path !== b.path) return a.path < b.path ? -1 : 1;
    const aHash = a.sha256.toLowerCase();
    const bHash = b.sha256.toLowerCase();
    if (aHash !== bHash) return aHash < bHash ? -1 : 1;
    return a.sizeBytes - b.sizeBytes;
  });
  const text = sorted.map(
    (file) => JSON.stringify([file.path, file.sha256.toLowerCase(), file.sizeBytes])
  ).join("\n");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  );
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
__name(manifestHash, "manifestHash");
function cleanProviderName(value) {
  if (typeof value !== "string") return null;
  const name = value.trim().toLowerCase();
  return /^[a-z][a-z0-9_-]{0,31}$/.test(name) ? name : null;
}
__name(cleanProviderName, "cleanProviderName");
function isPublicHttpsHost(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host.includes(".") || host.includes("_") || host.includes(":")) return false;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".home") || host.endsWith(".lan") || host === "metadata.google.internal") return false;
  const parts = host.split(".");
  if (parts.length === 4 && parts.every((part) => /^\d+$/.test(part))) {
    const nums = parts.map(Number);
    if (nums.some((num) => num > 255)) return false;
    const [a, b, c] = nums;
    return !(a === 0 || a === 10 || a === 127 || a === 100 && b >= 64 && b <= 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 0 && c === 0 || a === 192 && b === 0 && c === 2 || a === 192 && b === 88 && c === 99 || a === 192 && b === 168 || a === 198 && (b === 18 || b === 19) || a === 198 && b === 51 && c === 100 || a === 203 && b === 0 && c === 113 || a >= 224);
  }
  if (/^[0-9.]+$/.test(host) || /^0x[0-9a-f.]+$/.test(host)) return false;
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host);
}
__name(isPublicHttpsHost, "isPublicHttpsHost");
function cleanHttpsUrl(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text === "" || text.length > MAX_URL_LENGTH) return null;
  if (/[\s\\]/.test(text)) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  if (url.port !== "" && url.port !== "443") return null;
  if (!isPublicHttpsHost(url.hostname)) return null;
  if (url.hash !== "") return null;
  return url.href;
}
__name(cleanHttpsUrl, "cleanHttpsUrl");
function decodeBase64UrlPart(part) {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(part)) return null;
  return decodeBase64(part);
}
__name(decodeBase64UrlPart, "decodeBase64UrlPart");
function decodeJsonPart(part) {
  const bytes = decodeBase64UrlPart(part);
  if (bytes === null) return null;
  try {
    const parsed = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)
    );
    if (typeof parsed !== "object" || parsed === null) return null;
    if (Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}
__name(decodeJsonPart, "decodeJsonPart");
function parseJwt(token) {
  if (typeof token !== "string") return null;
  const text = token.trim();
  if (text === "" || text.length > MAX_TOKEN_LENGTH) return null;
  if (/\s/.test(text)) return null;
  const parts = text.split(".");
  if (parts.length !== 3) return null;
  const header = decodeJsonPart(parts[0]);
  const payload = decodeJsonPart(parts[1]);
  const signature = decodeBase64UrlPart(parts[2]);
  if (header === null || payload === null) return null;
  if (signature === null || signature.length === 0) return null;
  return {
    header,
    payload,
    signingInput: `${parts[0]}.${parts[1]}`,
    signature
  };
}
__name(parseJwt, "parseJwt");
var MAX_JWKS_BYTES = 256 * 1024;
async function verifyExternalJwt(token, config, fetchFn) {
  const issuer = typeof config?.issuer === "string" ? config.issuer.trim() : "";
  const audience = typeof config?.audience === "string" ? config.audience.trim() : "";
  const jwksUrl = cleanHttpsUrl(config?.jwksUrl);
  if (issuer === "" || audience === "" || jwksUrl === null) {
    return { ok: false, reason: "invalid_config" };
  }
  const parsed = parseJwt(token);
  if (parsed === null) return { ok: false, reason: "malformed_token" };
  if (parsed.header.alg !== "RS256") {
    return { ok: false, reason: "unsupported_alg" };
  }
  const kid = parsed.header.kid;
  if (typeof kid !== "string" || kid.trim() === "") {
    return { ok: false, reason: "missing_kid" };
  }
  let jwks;
  try {
    const response = await (fetchFn ?? ((url) => fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5e3) })))(jwksUrl);
    if (!response.ok) return { ok: false, reason: "jwks_fetch_failed" };
    if (response.text) {
      const text = await response.text();
      if (text.length > MAX_JWKS_BYTES) {
        return { ok: false, reason: "jwks_fetch_failed" };
      }
      jwks = JSON.parse(text);
    } else {
      jwks = await response.json();
    }
  } catch {
    return { ok: false, reason: "jwks_fetch_failed" };
  }
  const keys = typeof jwks === "object" && jwks !== null && !Array.isArray(jwks) ? jwks.keys : null;
  if (!Array.isArray(keys)) return { ok: false, reason: "jwks_fetch_failed" };
  const jwk = keys.find((key) => {
    if (typeof key !== "object" || key === null || Array.isArray(key)) {
      return false;
    }
    const record2 = key;
    if (record2.kid !== kid) return false;
    if (record2.kty !== void 0 && record2.kty !== "RSA") return false;
    if (record2.use !== void 0 && record2.use !== "sig") return false;
    if (record2.alg !== void 0 && record2.alg !== "RS256") return false;
    return typeof record2.n === "string" && typeof record2.e === "string";
  });
  if (!jwk) return { ok: false, reason: "unknown_kid" };
  let verified = false;
  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
    verified = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      parsed.signature,
      new TextEncoder().encode(parsed.signingInput)
    );
  } catch {
    return { ok: false, reason: "invalid_key" };
  }
  if (!verified) return { ok: false, reason: "invalid_signature" };
  const now = typeof config.nowSeconds === "number" && Number.isFinite(config.nowSeconds) ? config.nowSeconds : Math.floor(Date.now() / 1e3);
  const claims = parsed.payload;
  if (claims.iss !== issuer) return { ok: false, reason: "invalid_issuer" };
  const audiences = typeof claims.aud === "string" ? [claims.aud] : Array.isArray(claims.aud) ? claims.aud.filter((entry) => typeof entry === "string") : [];
  if (!audiences.includes(audience)) {
    return { ok: false, reason: "invalid_audience" };
  }
  if (claims.exp === void 0) return { ok: false, reason: "missing_expiry" };
  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) {
    return { ok: false, reason: "invalid_expiry" };
  }
  if (now > claims.exp + CLOCK_SKEW_SECONDS) {
    return { ok: false, reason: "expired" };
  }
  if (claims.nbf !== void 0) {
    if (typeof claims.nbf !== "number" || !Number.isFinite(claims.nbf)) {
      return { ok: false, reason: "invalid_not_before" };
    }
    if (now + CLOCK_SKEW_SECONDS < claims.nbf) {
      return { ok: false, reason: "not_yet_valid" };
    }
  }
  const subject = typeof claims.sub === "string" ? claims.sub.trim() : "";
  if (subject === "") return { ok: false, reason: "missing_subject" };
  const rawEmail = typeof claims.email === "string" ? claims.email.trim() : "";
  const email = /^[^@\s]+@[^@\s]+$/.test(rawEmail) ? rawEmail : null;
  return { ok: true, subject, email };
}
__name(verifyExternalJwt, "verifyExternalJwt");
function cleanFunctionName(value) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name) ? name : null;
}
__name(cleanFunctionName, "cleanFunctionName");
function cleanFunctionTrigger(value) {
  if (typeof value !== "string") return null;
  const trigger = value.trim().toLowerCase();
  return trigger === "http" || trigger === "change" ? trigger : null;
}
__name(cleanFunctionTrigger, "cleanFunctionTrigger");
var CHANGE_EVENT_NAMES = [
  "record.created",
  "record.updated",
  "record.deleted",
  "object.created",
  "object.updated",
  "object.deleted",
  "pack.created"
];
function cleanChangeEventName(value) {
  if (typeof value !== "string") return null;
  const name = value.trim().toLowerCase();
  return CHANGE_EVENT_NAMES.includes(name) ? name : null;
}
__name(cleanChangeEventName, "cleanChangeEventName");
function cleanLastWebhookAt(value) {
  if (typeof value === "string") {
    const text = value.trim();
    return text === "" ? null : text;
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const millis = value < 1e11 ? value * 1e3 : value;
    const date = new Date(millis);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  return null;
}
__name(cleanLastWebhookAt, "cleanLastWebhookAt");
function billingProofState(input) {
  const apiKeyConfigured = input?.apiKeyConfigured === true;
  const webhookSecretConfigured = input?.webhookSecretConfigured === true;
  const entitlementPro = input?.entitlementPro === true;
  const prefix = typeof input?.apiKeyPrefix === "string" ? input.apiKeyPrefix.trim().toLowerCase() : "";
  const prefixShowsLive = prefix.includes("live");
  const prefixShowsSandbox = prefix.includes("test") || prefix.includes("sandbox");
  const mode = !apiKeyConfigured ? "unconfigured" : prefixShowsLive && !prefixShowsSandbox ? "live" : "sandbox";
  const modeKnown = prefixShowsLive !== prefixShowsSandbox;
  const rawCount = input?.webhookEventCount;
  const webhookEventCount = typeof rawCount === "number" && Number.isFinite(rawCount) ? Math.max(0, Math.floor(rawCount)) : 0;
  const lastWebhookAt = cleanLastWebhookAt(input?.lastWebhookAt);
  const checks = [
    {
      id: "api_key",
      ok: apiKeyConfigured,
      detail: apiKeyConfigured ? "A payment API key is configured." : "No payment API key is configured."
    },
    {
      id: "api_key_mode",
      ok: mode === "live",
      detail: mode === "live" ? "The configured key is a live key." : !apiKeyConfigured ? "No key mode can be shown until a key is configured." : modeKnown ? "The configured key is a sandbox key." : "The key prefix does not show whether the key is live."
    },
    {
      id: "webhook_secret",
      ok: webhookSecretConfigured,
      detail: webhookSecretConfigured ? "A webhook secret is configured." : "No webhook secret is configured."
    },
    {
      id: "webhook_events",
      ok: webhookEventCount > 0,
      detail: webhookEventCount > 0 ? `${webhookEventCount} webhook ${webhookEventCount === 1 ? "event" : "events"} recorded.${lastWebhookAt ? ` Last event at ${lastWebhookAt}.` : ""}` : "No webhook event has been recorded yet."
    },
    {
      id: "entitlement",
      ok: entitlementPro,
      detail: entitlementPro ? "A paid entitlement has turned Pro on." : "No paid entitlement has turned Pro on yet."
    }
  ];
  const ready = checks.every((check) => check.ok);
  let nextStep;
  if (!apiKeyConfigured) {
    nextStep = "Configure the payment API key.";
  } else if (!webhookSecretConfigured) {
    nextStep = "Configure the webhook secret.";
  } else if (webhookEventCount === 0) {
    nextStep = "Complete one payment and wait for its webhook to arrive.";
  } else if (!entitlementPro) {
    nextStep = "Confirm the paid entitlement turns Pro on after the webhook.";
  } else if (mode !== "live") {
    nextStep = modeKnown ? "Switch to live payment keys and run one live payment to finish the proof." : "Confirm the configured payment key is a live key, then run one live payment.";
  } else {
    nextStep = "Billing proof is complete. Keep watching webhook failures.";
  }
  return { mode, ready, checks, nextStep, webhookEventCount, lastWebhookAt };
}
__name(billingProofState, "billingProofState");

// src/agentWebhooks.ts
var AGENT_SCOPES = [
  "usage:read",
  "projects:read",
  "collections:read",
  "keys:read",
  "billing:read",
  "limits:read",
  "docs:read"
];
var MCP_TOOL_SCOPES = {
  rizzbase_usage: "usage:read",
  rizzbase_projects: "projects:read",
  rizzbase_project_metadata: "projects:read",
  rizzbase_collections_metadata: "collections:read",
  rizzbase_keys_metadata: "keys:read",
  rizzbase_billing_status: "billing:read",
  rizzbase_plan_limits: "limits:read",
  rizzbase_docs: "docs:read"
};
function cleanAgentScopes(value) {
  if (value === void 0) return null;
  if (!Array.isArray(value) || value.length === 0 || value.length > AGENT_SCOPES.length) {
    return null;
  }
  const scopes = [...new Set(value)];
  if (scopes.some(
    (scope) => typeof scope !== "string" || !AGENT_SCOPES.includes(scope)
  )) {
    return null;
  }
  return scopes;
}
__name(cleanAgentScopes, "cleanAgentScopes");
function parseAgentScopes(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter(
      (scope) => AGENT_SCOPES.includes(scope)
    ) : [];
  } catch {
    return [];
  }
}
__name(parseAgentScopes, "parseAgentScopes");
function cleanProjectAllowlist(value) {
  if (value === void 0) return [];
  if (!Array.isArray(value) || value.length > 25) return null;
  const ids = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    const id = item.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) return null;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}
__name(cleanProjectAllowlist, "cleanProjectAllowlist");
function parseProjectAllowlist(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}
__name(parseProjectAllowlist, "parseProjectAllowlist");
var WEBHOOK_EVENTS = [
  "record.created",
  "record.updated",
  "record.deleted",
  "object.created",
  "object.updated",
  "object.deleted",
  "pack.created"
];
function cleanWebhookEvents(value) {
  if (value === void 0) return [...WEBHOOK_EVENTS];
  if (!Array.isArray(value) || value.length === 0 || value.length > WEBHOOK_EVENTS.length) {
    return null;
  }
  const events = [...new Set(value)];
  if (events.some(
    (event) => typeof event !== "string" || !WEBHOOK_EVENTS.includes(event)
  )) {
    return null;
  }
  return events;
}
__name(cleanWebhookEvents, "cleanWebhookEvents");
function parseWebhookEvents(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter(
      (event) => WEBHOOK_EVENTS.includes(event)
    ) : [];
  } catch {
    return [];
  }
}
__name(parseWebhookEvents, "parseWebhookEvents");
function cleanWebhookUrl(value) {
  return cleanHttpsUrl(value);
}
__name(cleanWebhookUrl, "cleanWebhookUrl");
function changeEventPayload(input) {
  return {
    ...input,
    sealedBoundary: "Metadata only. Record content stays sealed on user devices."
  };
}
__name(changeEventPayload, "changeEventPayload");

// src/organisations.ts
var RANK2 = {
  viewer: 1,
  member: 2,
  admin: 3,
  owner: 4
};
var NEEDED2 = {
  read: 1,
  manage: 3,
  own: 4
};
function cleanOrganisationRole(value) {
  return value === "owner" || value === "admin" || value === "member" || value === "viewer" ? value : null;
}
__name(cleanOrganisationRole, "cleanOrganisationRole");
function cleanOrganisationInviteRole(value) {
  return value === "admin" || value === "member" || value === "viewer" ? value : null;
}
__name(cleanOrganisationInviteRole, "cleanOrganisationInviteRole");
function organisationRoleAllows(role, action) {
  return role !== null && RANK2[role] >= NEEDED2[action];
}
__name(organisationRoleAllows, "organisationRoleAllows");

// src/machineKeys.ts
var MACHINE_KEY_SCOPES = [
  "projects:read",
  "records:read",
  "records:write",
  "records:delete",
  "usage:read"
];
function cleanMachineKeyScopes(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MACHINE_KEY_SCOPES.length) {
    return null;
  }
  const scopes = [...new Set(value)];
  if (scopes.some(
    (scope) => typeof scope !== "string" || !MACHINE_KEY_SCOPES.includes(scope)
  )) {
    return null;
  }
  return scopes;
}
__name(cleanMachineKeyScopes, "cleanMachineKeyScopes");
function parseMachineKeyScopes(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter(
      (scope) => MACHINE_KEY_SCOPES.includes(scope)
    ) : [];
  } catch {
    return [];
  }
}
__name(parseMachineKeyScopes, "parseMachineKeyScopes");
function machineRouteScope(method, routeKey) {
  if (method === "GET" && routeKey === "projects") return "projects:read";
  if (method === "GET" && routeKey === "usage") return "usage:read";
  if (method === "GET" && routeKey === "projects/:id/collections") {
    return "records:read";
  }
  if (routeKey === "projects/:id/collections/:collection/records" || routeKey === "projects/:id/collections/:collection/records/:recordId") {
    if (method === "GET") return "records:read";
    if (method === "POST" || method === "PUT") return "records:write";
    if (method === "DELETE") return "records:delete";
  }
  return null;
}
__name(machineRouteScope, "machineRouteScope");

// src/agentPassport.ts
var PASSPORT_PROTOCOL = "rizzbase-agent-passport/1";
var PASSPORT_SESSION_MINUTES = 15;
var PASSPORT_CHALLENGE_SECONDS = 120;
var PASSPORT_SCOPES = [
  "context:read",
  "history:read",
  "usage:read",
  "projects:read",
  "collections:read",
  "keys:read",
  "billing:read",
  "limits:read",
  "docs:read",
  "receipts:read",
  "actions:propose"
];
var PASSPORT_MCP_TOOL_SCOPES = {
  rizzbase_context: "context:read",
  rizzbase_history: "history:read",
  rizzbase_receipts: "receipts:read",
  rizzbase_action_propose: "actions:propose",
  rizzbase_usage: "usage:read",
  rizzbase_projects: "projects:read",
  rizzbase_project_metadata: "projects:read",
  rizzbase_collections_metadata: "collections:read",
  rizzbase_keys_metadata: "keys:read",
  rizzbase_billing_status: "billing:read",
  rizzbase_plan_limits: "limits:read",
  rizzbase_docs: "docs:read"
};
function passportEnabled(value) {
  return (value ?? "").trim().toLowerCase() === "true";
}
__name(passportEnabled, "passportEnabled");
function cleanPassportScopes(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > PASSPORT_SCOPES.length) {
    return null;
  }
  const scopes = [...new Set(value)];
  if (scopes.some((scope) => typeof scope !== "string" || !PASSPORT_SCOPES.includes(scope))) {
    return null;
  }
  if (!scopes.includes("context:read")) scopes.unshift("context:read");
  return scopes;
}
__name(cleanPassportScopes, "cleanPassportScopes");
function parsePassportScopes(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((scope) => PASSPORT_SCOPES.includes(scope)) : [];
  } catch {
    return [];
  }
}
__name(parsePassportScopes, "parsePassportScopes");
function cleanPassportExpiryDays(value) {
  if (value === void 0) return 30;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 90) {
    return null;
  }
  return value;
}
__name(cleanPassportExpiryDays, "cleanPassportExpiryDays");
function base64UrlEncode(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
__name(base64UrlEncode, "base64UrlEncode");
function base64UrlDecode(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}
__name(base64UrlDecode, "base64UrlDecode");
function buildPassportToken(manifest, secretHex) {
  return `rzb_passport_v1.${base64UrlEncode(JSON.stringify(manifest))}.${secretHex}`;
}
__name(buildPassportToken, "buildPassportToken");
function parsePassportToken(token) {
  if (typeof token !== "string" || token.length > 8192) return null;
  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "rzb_passport_v1") return null;
  if (!/^[0-9a-f]{64}$/.test(parts[2])) return null;
  const decoded = base64UrlDecode(parts[1]);
  if (!decoded) return null;
  try {
    const manifest = JSON.parse(decoded);
    if (manifest.protocol !== PASSPORT_PROTOCOL || manifest.audience !== "rizzbase-agent-passport" || typeof manifest.passportId !== "string" || !Array.isArray(manifest.scopes) || !Array.isArray(manifest.projectIds)) return null;
    return { manifest, secretHex: parts[2] };
  } catch {
    return null;
  }
}
__name(parsePassportToken, "parsePassportToken");
function cleanPassportClient(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record2 = value;
  const name = typeof record2.name === "string" ? record2.name.trim() : "";
  const version = typeof record2.version === "string" ? record2.version.trim() : "";
  const capabilities = Array.isArray(record2.capabilities) ? [...new Set(record2.capabilities.filter((item) => typeof item === "string" && item.length <= 40))] : [];
  if (!name || name.length > 80 || version.length > 40) return null;
  if (!capabilities.includes("mcp") || !capabilities.includes("tools")) return null;
  return { name, version: version || "unknown", capabilities };
}
__name(cleanPassportClient, "cleanPassportClient");
function passportProofMessage(challengeId, nonce, client) {
  return [
    PASSPORT_PROTOCOL,
    challengeId,
    nonce,
    client.name,
    client.version,
    [...client.capabilities].sort().join(",")
  ].join("\n");
}
__name(passportProofMessage, "passportProofMessage");
function passportContextRules() {
  return [
    "You are an agent operating a Rizzbase Cloud account inside the scopes on this passport.",
    "Read context first, then history, before proposing any change.",
    "Record content is sealed. You can see metadata, counts, sizes, versions, roles and times only.",
    "Never ask the owner for a password, passphrase, plain key or record content.",
    "Writes are proposals until the owner approves them in the dashboard. State the exact action, project and reason.",
    "Every tool call writes a receipt. Cite the receipt id when you report what you did.",
    "If a scope or project is outside this passport, stop and tell the owner what access is missing."
  ];
}
__name(passportContextRules, "passportContextRules");

// src/branches.ts
var BRANCH_LIMITS = {
  free: { branchesPerProject: 2, previewsPerProject: 2, snapshotsPerProject: 5, historyDays: 7 },
  pro: { branchesPerProject: 10, previewsPerProject: 10, snapshotsPerProject: 50, historyDays: 30 }
};
function branchLimits(pro) {
  return pro ? BRANCH_LIMITS.pro : BRANCH_LIMITS.free;
}
__name(branchLimits, "branchLimits");
var BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;
function cleanBranchName(value) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (!BRANCH_NAME.test(name) || name.includes("..") || name.endsWith("/")) return null;
  return name;
}
__name(cleanBranchName, "cleanBranchName");
function cleanSnapshotLabel(value) {
  if (value === void 0 || value === null || value === "") return "Snapshot";
  if (typeof value !== "string") return null;
  const label = value.trim();
  return label.length >= 1 && label.length <= 120 ? label : null;
}
__name(cleanSnapshotLabel, "cleanSnapshotLabel");
function previewExpiryHours(value) {
  if (value === void 0 || value === null) return 72;
  const hours = Number(value);
  if (!Number.isFinite(hours) || hours < 1 || hours > 168) return null;
  return Math.floor(hours);
}
__name(previewExpiryHours, "previewExpiryHours");
function previewExpiresAt(now, hours) {
  return new Date(now.getTime() + hours * 36e5).toISOString();
}
__name(previewExpiresAt, "previewExpiresAt");
function isExpiredPreview(kind, expiresAt, now = /* @__PURE__ */ new Date()) {
  return kind === "preview" && !!expiresAt && Date.parse(expiresAt) <= now.getTime();
}
__name(isExpiredPreview, "isExpiredPreview");
function pickRestorePoint(points, atIso) {
  const at = Date.parse(atIso);
  if (Number.isNaN(at)) return null;
  let best = null;
  for (const point of points) {
    const t = Date.parse(point.created_at.replace(" ", "T") + (point.created_at.includes("T") ? "" : "Z"));
    if (!Number.isNaN(t) && t <= at && (!best || t > Date.parse(best.created_at.replace(" ", "T") + (best.created_at.includes("T") ? "" : "Z")))) {
      best = point;
    }
  }
  return best;
}
__name(pickRestorePoint, "pickRestorePoint");
var SYNC_BATCH_MAX_PACKS = 20;
var SYNC_BATCH_MAX_BYTES = 10 * 1024 * 1024;
var SYNC_RATE_LIMIT_PER_MINUTE = 120;
function cleanSyncBatch(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > SYNC_BATCH_MAX_PACKS) return null;
  const packs = [];
  let total = 0;
  for (const item of value) {
    if (typeof item !== "object" || item === null) return null;
    const row = item;
    const expectedVersion = Number(row.expectedVersion);
    const deviceId = typeof row.deviceId === "string" ? row.deviceId.trim() : "";
    const dataBase64 = typeof row.dataBase64 === "string" ? row.dataBase64 : "";
    const idempotencyKey = typeof row.idempotencyKey === "string" ? row.idempotencyKey.trim() : void 0;
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) return null;
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(deviceId)) return null;
    if (!dataBase64 || dataBase64.length > Math.ceil(SYNC_BATCH_MAX_BYTES * 4 / 3) + 8) return null;
    if (idempotencyKey !== void 0 && !/^[A-Za-z0-9._:-]{1,128}$/.test(idempotencyKey)) return null;
    total += Math.floor(dataBase64.length * 3 / 4);
    if (total > SYNC_BATCH_MAX_BYTES) return null;
    packs.push({ expectedVersion, deviceId, dataBase64, idempotencyKey });
  }
  for (let i = 1; i < packs.length; i++) {
    if (packs[i].expectedVersion !== packs[i - 1].expectedVersion + 1) return null;
  }
  return packs;
}
__name(cleanSyncBatch, "cleanSyncBatch");
function retryAfterSeconds(attempt) {
  const n = Math.max(0, Math.min(6, Math.floor(attempt) || 0));
  return Math.min(60, 2 ** n);
}
__name(retryAfterSeconds, "retryAfterSeconds");
var PAYG_PROPOSED_RATES = {
  currency: "USD",
  status: "approved_rates_charging_open",
  storagePerGbMonthCents: 25,
  bandwidthPerGbCents: 15,
  syncOpsPer100kCents: 75,
  extraProjectPerMonthCents: 150,
  branchOrPreviewPerMonthCents: 75,
  snapshotStoragePerGbMonthCents: 25
};
function paygEstimateCents(usage) {
  const gb = 1024 * 1024 * 1024;
  const overStorageGb = Math.max(0, usage.storageBytes - usage.storageLimitBytes) / gb;
  const lines = {
    storageOverage: Math.ceil(overStorageGb * PAYG_PROPOSED_RATES.storagePerGbMonthCents),
    bandwidth: Math.ceil(usage.bandwidthBytes / gb * PAYG_PROPOSED_RATES.bandwidthPerGbCents),
    syncOps: Math.ceil(usage.syncOps / 1e5 * PAYG_PROPOSED_RATES.syncOpsPer100kCents),
    extraProjects: Math.max(0, usage.projectCount - usage.projectLimit) * PAYG_PROPOSED_RATES.extraProjectPerMonthCents,
    branchesPreviews: usage.branchPreviewCount * PAYG_PROPOSED_RATES.branchOrPreviewPerMonthCents,
    snapshotStorage: Math.ceil(usage.snapshotBytes / gb * PAYG_PROPOSED_RATES.snapshotStoragePerGbMonthCents)
  };
  return {
    totalCents: Object.values(lines).reduce((a, b) => a + b, 0),
    lines,
    rates: PAYG_PROPOSED_RATES
  };
}
__name(paygEstimateCents, "paygEstimateCents");
function cleanPaygCapCents(value) {
  if (value === null || value === void 0) return null;
  const cents = Number(value);
  if (!Number.isSafeInteger(cents) || cents < 0 || cents > 1e7) return null;
  return cents;
}
__name(cleanPaygCapCents, "cleanPaygCapCents");
function paygCapState(estimateCents, capCents) {
  if (capCents === null) return { capped: false, percentOfCap: null, action: "none" };
  const percent = capCents === 0 ? 100 : Math.floor(estimateCents / capCents * 100);
  return {
    capped: true,
    percentOfCap: percent,
    action: estimateCents > capCents ? "pause_overage" : percent >= 80 ? "warn_80" : "none"
  };
}
__name(paygCapState, "paygCapState");

// src/wallet.ts
function cleanWalletCurrency(value) {
  return value === "USD" || value === "NGN" ? value : null;
}
__name(cleanWalletCurrency, "cleanWalletCurrency");
var PAYG_RATES = {
  currency: "USD",
  status: "approved_rates_charging_open",
  storagePerGbMonthCents: 25,
  bandwidthPerGbCents: 15,
  syncOpsPer100kCents: 75,
  extraProjectPerMonthCents: 150,
  branchOrPreviewPerMonthCents: 75,
  snapshotStoragePerGbMonthCents: 25
};
var TOPUP_PLANS = {
  topup_usd_5: { code: "topup_usd_5", currency: "USD", amountMinor: 500, amount: "5.00", corridors: ["USD_CARD"] },
  topup_usd_10: { code: "topup_usd_10", currency: "USD", amountMinor: 1e3, amount: "10.00", corridors: ["USD_CARD"] },
  topup_usd_25: { code: "topup_usd_25", currency: "USD", amountMinor: 2500, amount: "25.00", corridors: ["USD_CARD"] },
  topup_usd_50: { code: "topup_usd_50", currency: "USD", amountMinor: 5e3, amount: "50.00", corridors: ["USD_CARD"] },
  topup_ngn_7500: { code: "topup_ngn_7500", currency: "NGN", amountMinor: 75e4, amount: "7500.00", corridors: ["NGN_BANK_TRANSFER", "NGN_CARD"] },
  topup_ngn_15000: { code: "topup_ngn_15000", currency: "NGN", amountMinor: 15e5, amount: "15000.00", corridors: ["NGN_BANK_TRANSFER", "NGN_CARD"] },
  topup_ngn_37500: { code: "topup_ngn_37500", currency: "NGN", amountMinor: 375e4, amount: "37500.00", corridors: ["NGN_BANK_TRANSFER", "NGN_CARD"] },
  topup_ngn_75000: { code: "topup_ngn_75000", currency: "NGN", amountMinor: 75e5, amount: "75000.00", corridors: ["NGN_BANK_TRANSFER", "NGN_CARD"] }
};
function topupPlanByCode(value) {
  if (typeof value !== "string") return null;
  return TOPUP_PLANS[value] ?? null;
}
__name(topupPlanByCode, "topupPlanByCode");
function topupProductId(configJson, code) {
  if (!configJson) return null;
  try {
    const parsed = JSON.parse(configJson);
    const id = parsed[code];
    return typeof id === "string" && /^prod_[A-Za-z0-9]+$/.test(id) ? id : null;
  } catch {
    return null;
  }
}
__name(topupProductId, "topupProductId");
function topupCheckoutBody(input) {
  const base = input.appBaseUrl.replace(/\/+$/, "");
  return {
    product_cart: [{ product_id: input.productId, quantity: 1 }],
    customer: { email: input.email },
    customer_creation: "always",
    billing_currency: input.plan.currency,
    payment_method_types: input.plan.corridors,
    reference: input.reference,
    metadata: {
      rizzbase_user_id: input.userId,
      wallet_topup_code: input.plan.code
    },
    success_url: `${base}/cloud/usage?topup=success`,
    cancel_url: `${base}/cloud/usage?topup=cancelled`,
    expires_in_minutes: 60
  };
}
__name(topupCheckoutBody, "topupCheckoutBody");
function amountToMinor(value) {
  if (typeof value !== "string") return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? "").padEnd(2, "0") || "0");
  if (!Number.isSafeInteger(whole)) return null;
  const minor = whole * 100 + fraction;
  return Number.isSafeInteger(minor) ? minor : null;
}
__name(amountToMinor, "amountToMinor");
function str2(value) {
  return typeof value === "string" && value ? value : null;
}
__name(str2, "str");
function topupPaymentFromEvent(event) {
  if (event.type !== "collection.succeeded" && event.type !== "checkout.completed") {
    return null;
  }
  const data = event.data;
  if (event.type === "collection.succeeded") {
    const status = str2(data.status);
    if (status && !["SUCCEEDED", "ACCEPTED", "OVERPAID"].includes(status)) {
      return null;
    }
  } else {
    if (str2(data.payment_status) !== "paid") return null;
    const mode = str2(data.mode);
    if (mode && mode !== "payment") return null;
  }
  const metadata = data.metadata && typeof data.metadata === "object" ? data.metadata : {};
  const userId = str2(metadata.rizzbase_user_id);
  const plan = topupPlanByCode(metadata.wallet_topup_code);
  const reference = str2(data.reference);
  const currency = cleanWalletCurrency(data.currency);
  const paidMinor = amountToMinor(data.amount);
  if (!userId || !plan || !reference || !currency || paidMinor === null) {
    return null;
  }
  if (currency !== plan.currency || paidMinor < plan.amountMinor) return null;
  const products = Array.isArray(data.products) ? data.products : [];
  const productIds = products.map(
    (item) => item && typeof item === "object" ? str2(item.product_id) : null
  ).filter(Boolean);
  return {
    userId,
    plan,
    reference,
    checkoutId: str2(data.checkout_id) ?? (event.type === "checkout.completed" ? str2(data.id) : null),
    chargeId: str2(data.charge_id),
    amountMinor: plan.amountMinor,
    currency,
    eventAt: event.created_at
  };
}
__name(topupPaymentFromEvent, "topupPaymentFromEvent");
function topupReversalFromEvent(event) {
  if (!event.type.startsWith("refund.") && !event.type.startsWith("dispute.") && event.type !== "collection.reversed") {
    return null;
  }
  const data = event.data;
  const metadata = data.metadata && typeof data.metadata === "object" ? data.metadata : {};
  const reference = str2(data.reference) ?? str2(metadata.reference) ?? str2(data.checkout_reference) ?? str2(metadata.checkout_reference);
  if (!reference) return null;
  return {
    userId: str2(metadata.rizzbase_user_id),
    reference,
    amountMinor: amountToMinor(data.amount ?? data.refund_amount),
    currency: cleanWalletCurrency(data.currency),
    eventAt: event.created_at
  };
}
__name(topupReversalFromEvent, "topupReversalFromEvent");
function cleanMinorAmount(value, options = {}) {
  const amount = Number(value);
  const max = options.max ?? 1e10;
  if (!Number.isSafeInteger(amount) || Math.abs(amount) > max) return null;
  if (!options.allowNegative && amount < 0) return null;
  return amount;
}
__name(cleanMinorAmount, "cleanMinorAmount");
function cleanIdempotencyKey(value) {
  if (typeof value !== "string") return null;
  const key = value.trim();
  return /^[A-Za-z0-9._:-]{8,128}$/.test(key) ? key : null;
}
__name(cleanIdempotencyKey, "cleanIdempotencyKey");
function walletAlertState(input) {
  const availableMinor = input.balanceMinor - input.reservedMinor;
  const alerts = [];
  if (input.enabled && availableMinor <= input.lowBalanceThresholdMinor) {
    alerts.push("low_balance");
  }
  if (input.capMinor !== null && input.capMinor > 0) {
    const percent = Math.floor(input.estimateMinor / input.capMinor * 100);
    if (percent >= 100) alerts.push("cap_100");
    else if (percent >= 80) alerts.push("cap_80");
  }
  const overagePaused = input.enabled && (availableMinor <= 0 || input.capMinor !== null && input.estimateMinor > input.capMinor);
  if (overagePaused) alerts.push("paused");
  return { availableMinor, alerts, overagePaused };
}
__name(walletAlertState, "walletAlertState");
function settlementDecision(input) {
  const alreadyDebitedMinor = Math.max(0, input.alreadyDebitedMinor ?? 0);
  const debitMinor = Math.max(0, input.estimateMinor - alreadyDebitedMinor);
  if (input.estimateMinor <= 0) {
    return { action: "none", reason: "no_usage", debitMinor: 0 };
  }
  if (debitMinor <= 0) {
    return { action: "none", reason: "already_debited", debitMinor: 0 };
  }
  if (!input.chargingEnabled) {
    return { action: "invoice_only", reason: "charging_off", debitMinor };
  }
  if (input.capMinor !== null && input.estimateMinor > input.capMinor) {
    return { action: "invoice_only", reason: "over_cap", debitMinor };
  }
  if (input.availableMinor < debitMinor) {
    return { action: "invoice_only", reason: "insufficient_balance", debitMinor };
  }
  return { action: "debit", reason: "covered", debitMinor };
}
__name(settlementDecision, "settlementDecision");
function periodKey(date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}
__name(periodKey, "periodKey");

// src/storage.ts
var MAX_OBJECT_BYTES = 25 * 1024 * 1024;
var OBJECT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
function cleanObjectId(value) {
  if (!OBJECT_ID_PATTERN.test(value)) return null;
  if (value.includes("..")) return null;
  return value;
}
__name(cleanObjectId, "cleanObjectId");
function objectR2Key(userId, projectId, objectId) {
  return `${userId}/${projectId}/objects/${objectId}`;
}
__name(objectR2Key, "objectR2Key");
function decideObjectPut(sizeBytes, existingSizeBytes, usedBytes, limitBytes) {
  if (sizeBytes === 0) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_FAILED",
      message: "Send non empty ciphertext bytes."
    };
  }
  if (sizeBytes > MAX_OBJECT_BYTES) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_FAILED",
      message: "One storage object holds at most 25 MB in this version."
    };
  }
  if (usedBytes - existingSizeBytes + sizeBytes > limitBytes) {
    return {
      ok: false,
      status: 403,
      code: "STORAGE_LIMIT_REACHED",
      message: "This account has used the storage its plan allows."
    };
  }
  return { ok: true };
}
__name(decideObjectPut, "decideObjectPut");

// src/domains.ts
var DOMAIN_TLDS = ["com", "net", "org", "io", "dev", "app", "tech", "co", "xyz", "online", "site", "store"];
var DOMAIN_FLOAT_MIN_CENTS = 3e3;
var DOMAIN_QUOTE_TTL_MS = 15 * 60 * 1e3;
var PORKBUN_BASE = "https://api.porkbun.com/api/json/v3";
function domainGate(input) {
  const reasons = [];
  if (input.enabled !== "true") reasons.push("Domain sales are switched off.");
  if (!input.porkbunApiKey || !input.porkbunSecretKey) reasons.push("Porkbun API keys are not configured.");
  if (!input.bachsApiKey || !input.bachsWebhookSecret) reasons.push("Bachs checkout is not configured.");
  return {
    enabled: reasons.length === 0,
    configured: Boolean(input.porkbunApiKey && input.porkbunSecretKey),
    reasons
  };
}
__name(domainGate, "domainGate");
var LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
function cleanDomainName(value) {
  if (typeof value !== "string") return null;
  const name = value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
  if (name.length < 4 || name.length > 253 || !name.includes(".")) return null;
  const labels = name.split(".");
  if (labels.length < 2 || labels.some((label) => !LABEL.test(label))) return null;
  const tld = labels[labels.length - 1];
  if (!/^[a-z]{2,24}$/.test(tld)) return null;
  return name;
}
__name(cleanDomainName, "cleanDomainName");
function domainCandidates(value) {
  if (typeof value !== "string") return [];
  const raw = value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const exact = cleanDomainName(raw);
  if (exact) {
    const base2 = exact.split(".")[0];
    const rest = DOMAIN_TLDS.filter((tld) => `${base2}.${tld}` !== exact).map((tld) => `${base2}.${tld}`);
    return [exact, ...rest].slice(0, 12);
  }
  const base = raw.replace(/\..*$/, "").replace(/[^a-z0-9-]/g, "");
  if (!LABEL.test(base)) return [];
  return DOMAIN_TLDS.map((tld) => `${base}.${tld}`);
}
__name(domainCandidates, "domainCandidates");
function moneyCents(value) {
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value * 100);
  if (typeof value !== "string") return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}
__name(moneyCents, "moneyCents");
function centsText(cents) {
  return (cents / 100).toFixed(2);
}
__name(centsText, "centsText");
function priceDomain(costCents, renewalCostCents) {
  const sell = /* @__PURE__ */ __name((cost) => {
    const margin = Math.max(300, Math.ceil(cost * 0.25));
    const fee = Math.ceil((cost + margin) * 0.06) + 50;
    const raw = cost + margin + fee;
    return { margin, fee, sell: Math.ceil((raw - 99) / 100) * 100 + 99 };
  }, "sell");
  const first = sell(costCents);
  const renewal = sell(renewalCostCents);
  return {
    costCents,
    marginCents: first.margin,
    feeBufferCents: first.fee,
    sellCents: first.sell,
    renewalCostCents,
    renewalSellCents: renewal.sell
  };
}
__name(priceDomain, "priceDomain");
function record(value) {
  return value && typeof value === "object" ? value : {};
}
__name(record, "record");
function parsePorkbunCheck(domain, payload) {
  const root = record(payload);
  const domains = record(root.domains);
  const entry = record(domains[domain] ?? root.response ?? root);
  const additional = record(entry.additional);
  const renewal = record(additional.renewal);
  const cost = moneyCents(entry.price);
  const renewalCost = moneyCents(renewal.price) ?? cost;
  const available = entry.avail === "yes" || entry.available === true;
  const premium = entry.premium === "yes" || entry.premium === true;
  return {
    domain,
    available,
    premium,
    price: available && !premium && cost !== null && renewalCost !== null ? priceDomain(cost, renewalCost) : null,
    minDurationYears: typeof entry.minDuration === "number" ? entry.minDuration : 1
  };
}
__name(parsePorkbunCheck, "parsePorkbunCheck");
function parsePorkbunBalance(payload) {
  const root = record(payload);
  return moneyCents(root.balance ?? record(root.response).balance);
}
__name(parsePorkbunBalance, "parsePorkbunBalance");
function floatAlert(balanceCents, minCents = DOMAIN_FLOAT_MIN_CENTS) {
  return balanceCents !== null && balanceCents < minCents;
}
__name(floatAlert, "floatAlert");
function cleanText(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
__name(cleanText, "cleanText");
function cleanRegistrant(value) {
  const input = record(value);
  const registrant = {
    name: cleanText(input.name, 120),
    email: cleanText(input.email, 254).toLowerCase(),
    phone: cleanText(input.phone, 32),
    address: cleanText(input.address, 200),
    city: cleanText(input.city, 100),
    state: cleanText(input.state, 100),
    postalCode: cleanText(input.postalCode, 24),
    country: cleanText(input.country, 2).toUpperCase()
  };
  if (registrant.name.length < 2) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(registrant.email)) return null;
  if (!/^\+?[0-9 ()-]{7,32}$/.test(registrant.phone)) return null;
  if (!registrant.address || !registrant.city || !registrant.state || !registrant.postalCode) return null;
  if (!/^[A-Z]{2}$/.test(registrant.country)) return null;
  return registrant;
}
__name(cleanRegistrant, "cleanRegistrant");
function porkbunContact(registrant) {
  const digits = registrant.phone.replace(/\D/g, "");
  const countryCode = registrant.phone.trim().startsWith("+") && digits.length > 10 ? digits.slice(0, digits.length - 10) : "234";
  const national = digits.slice(-10);
  return {
    name: registrant.name,
    email: registrant.email,
    phone: national,
    phoneCountryCode: countryCode,
    address1: registrant.address,
    city: registrant.city,
    state: registrant.state,
    zip: registrant.postalCode,
    country: registrant.country
  };
}
__name(porkbunContact, "porkbunContact");
var DNS_TYPES = ["A", "AAAA", "CNAME", "MX", "TXT", "NS", "CAA", "ALIAS"];
function cleanDnsRecord(value) {
  const input = record(value);
  const type = cleanText(input.type, 10).toUpperCase();
  if (!DNS_TYPES.includes(type)) return null;
  const name = cleanText(input.name, 253).toLowerCase().replace(/\.$/, "");
  if (name && name !== "@" && name.split(".").some((label) => label !== "*" && !LABEL.test(label))) return null;
  const content = cleanText(input.content, 2048);
  if (!content || /[\r\n]/.test(content)) return null;
  if (type === "A" && !/^\d{1,3}(\.\d{1,3}){3}$/.test(content) || type === "CNAME" && !cleanDomainName(content) || type === "MX" && !cleanDomainName(content) || type === "NS" && !cleanDomainName(content) || type === "ALIAS" && !cleanDomainName(content)) return null;
  const ttl = typeof input.ttl === "number" ? Math.trunc(input.ttl) : 600;
  if (ttl < 60 || ttl > 86400) return null;
  const priority = type === "MX" ? typeof input.priority === "number" ? Math.trunc(input.priority) : 10 : null;
  if (priority !== null && (priority < 0 || priority > 65535)) return null;
  return { type, name: name === "@" ? "" : name, content, ttl, priority };
}
__name(cleanDnsRecord, "cleanDnsRecord");
function domainCheckoutBody(input) {
  const base = input.appBaseUrl.replace(/\/+$/, "");
  return {
    pricing: { currency: "USD", amount: centsText(input.sellCents) },
    customer: { email: input.email },
    customer_creation: "always",
    billing_currency: "USD",
    payment_method_types: ["USD_CARD"],
    reference: input.reference,
    metadata: {
      rizzbase_user_id: input.userId,
      kind: "domain_order",
      domain: input.domain
    },
    success_url: `${base}/cloud/domains?checkout=success`,
    cancel_url: `${base}/cloud/domains?checkout=cancelled`,
    expires_in_minutes: 60
  };
}
__name(domainCheckoutBody, "domainCheckoutBody");
function domainPaymentFromEvent(event) {
  if (event.type !== "collection.succeeded") return null;
  const metadata = record(event.data.metadata);
  if (metadata.kind !== "domain_order") return null;
  const text = /* @__PURE__ */ __name((value) => typeof value === "string" && value ? value : null, "text");
  const userId = text(metadata.rizzbase_user_id);
  const reference = text(event.data.reference);
  const domain = cleanDomainName(metadata.domain);
  const amount = text(event.data.amount);
  const currency = text(event.data.currency);
  if (!userId || !reference || !domain || !amount || currency !== "USD") return null;
  return {
    userId,
    reference,
    domain,
    amount,
    currency,
    checkoutId: text(event.data.checkout_id),
    chargeId: text(event.data.charge_id)
  };
}
__name(domainPaymentFromEvent, "domainPaymentFromEvent");
var RENEWAL_REMINDER_DAYS = [60, 30, 14, 7, 1];
function renewalReminderDue(expiresAt, sentDays, now = /* @__PURE__ */ new Date()) {
  const expiry = Date.parse(expiresAt);
  if (Number.isNaN(expiry)) return null;
  const daysLeft = Math.ceil((expiry - now.getTime()) / 864e5);
  const nearest = [...RENEWAL_REMINDER_DAYS].reverse().find((mark) => daysLeft <= mark && daysLeft > 0);
  if (nearest === void 0 || sentDays.includes(nearest)) return null;
  return nearest;
}
__name(renewalReminderDue, "renewalReminderDue");

// src/index.ts
var PASSWORD_PBKDF2_ITERATIONS = 1e5;
var PASSWORD_SALT_BYTES = 16;
var PASSWORD_HASH_BYTES = 32;
var PASSWORD_MIN_LENGTH = 10;
var PASSWORD_MAX_LENGTH = 128;
var ALLOWED_ORIGINS = [
  "https://rizzbase.tech",
  // The apex domain redirects every visitor to www, so real browsers
  // call the API from the www origin; both must be allowed or the
  // browser blocks the call before it reaches the Worker.
  "https://www.rizzbase.tech",
  "http://localhost:5173",
  "http://127.0.0.1:5173"
];
var CORS_ALLOW_METHODS = "GET, POST, PUT, DELETE, OPTIONS";
var CORS_ALLOW_HEADERS = "Content-Type, X-Api-Key, X-App-Session, X-Expected-Version, X-Device-Id, X-Function-Secret, If-Match, Range";
var CORS_EXPOSE_HEADERS = "X-Project-Version, X-Pack-Version, X-Base-Version, X-Object-Size, X-Object-Version, X-Object-Sha256, Content-Range, Accept-Ranges";
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      // API answers carry account facts, admin ones most of all.
      // Nothing here may sit in a shared or browser cache.
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "strict-transport-security": "max-age=31536000; includeSubDomains",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer"
    }
  });
}
__name(json, "json");
function jsonError(status, code, message) {
  return json({ error: { code, message } }, status);
}
__name(jsonError, "jsonError");
function projectJson(row) {
  return {
    id: row.id,
    name: row.name,
    sizeBytes: row.size_bytes,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    organisationId: row.organisation_id ?? null,
    kind: row.kind ?? "main",
    parentProjectId: row.parent_project_id ?? null,
    branchName: row.branch_name ?? null,
    expiresAt: row.expires_at ?? null,
    promotedAt: row.promoted_at ?? null,
    sourceVersion: row.source_version ?? null,
    ...row.role ? { role: row.role } : {}
  };
}
__name(projectJson, "projectJson");
var MAX_JSON_BODY_BYTES = 16 * 1024 * 1024;
async function readJsonBody(request) {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_JSON_BODY_BYTES) return null;
  try {
    const text = await request.text();
    if (text.length > MAX_JSON_BODY_BYTES) return null;
    const body = JSON.parse(text);
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return null;
    }
    return body;
  } catch {
    return null;
  }
}
__name(readJsonBody, "readJsonBody");
function cleanName(value, maxLength) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (name.length === 0 || name.length > maxLength) return null;
  return name;
}
__name(cleanName, "cleanName");
async function loadProject(env, userId, projectId) {
  const row = await env.DB.prepare(
    "SELECT id, user_id, name, r2_key, size_bytes, version, organisation_id, kind, parent_project_id, branch_name, expires_at, promoted_at, source_version, created_at, updated_at FROM projects WHERE id = ?"
  ).bind(projectId).first();
  if (!row) return null;
  if (isExpiredPreview(row.kind ?? "main", row.expires_at ?? null)) return null;
  if (row.user_id === userId) return { ...row, role: "owner" };
  const member = await env.DB.prepare(
    "SELECT role FROM project_members WHERE project_id = ? AND user_id = ?"
  ).bind(projectId, userId).first();
  if (!member) return null;
  return { ...row, role: member.role };
}
__name(loadProject, "loadProject");
function forbidden() {
  return jsonError(
    403,
    "FORBIDDEN",
    "Your role on this project does not allow that action."
  );
}
__name(forbidden, "forbidden");
async function audit(env, projectId, actorUserId, action, targetUserId, detail) {
  await env.DB.prepare(
    "INSERT INTO audit_events (id, project_id, actor_user_id, action, target_user_id, detail) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), projectId, actorUserId, action, targetUserId, detail).run().catch(() => {
  });
}
__name(audit, "audit");
async function hashApiKey(rawKey) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(rawKey)
  );
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
__name(hashApiKey, "hashApiKey");
async function authenticate(request, env) {
  const cookieToken = (request.headers.get("Cookie") ?? "").split(";").map((part) => part.trim()).find((part) => part.startsWith("rzb_session="))?.slice("rzb_session=".length);
  let cookieKey = null;
  if (cookieToken) {
    try {
      cookieKey = decodeURIComponent(cookieToken);
    } catch {
      cookieKey = null;
    }
  }
  const rawKey = request.headers.get("X-Api-Key") || cookieKey;
  if (!request.headers.get("X-Api-Key") && cookieToken && request.method !== "GET" && request.method !== "HEAD" && !ALLOWED_ORIGINS.includes(request.headers.get("Origin") ?? "")) {
    return jsonError(403, "FORBIDDEN", "That origin cannot use a dashboard session.");
  }
  if (!rawKey) {
    return jsonError(
      401,
      "MISSING_API_KEY",
      "Send your API key in the X-Api-Key header."
    );
  }
  const keyHash = await hashApiKey(rawKey);
  if (rawKey.startsWith("rzb_sess_")) {
    const session = await env.DB.prepare(
      "SELECT id, user_id FROM sessions WHERE token_hash = ? AND revoked_at IS NULL AND datetime(expires_at) > datetime('now')"
    ).bind(keyHash).first();
    if (!session) {
      return jsonError(401, "INVALID_API_KEY", "That session is not active.");
    }
    return { userId: session.user_id, keyId: session.id, sessionId: session.id };
  }
  if (rawKey.startsWith("rzb_app_")) {
    const appSession = await env.DB.prepare(
      "SELECT s.id AS session_id, s.project_id, s.app_user_id, p.user_id AS owner_user_id FROM app_sessions s JOIN app_users u ON u.id = s.app_user_id JOIN projects p ON p.id = s.project_id WHERE s.token_hash = ? AND s.revoked_at IS NULL AND datetime(s.expires_at) > datetime('now') AND u.status = 'active'"
    ).bind(keyHash).first();
    if (!appSession) {
      return jsonError(401, "INVALID_API_KEY", "That app session is not active.");
    }
    await env.DB.prepare(
      "UPDATE app_sessions SET last_seen_at = datetime('now') WHERE id = ?"
    ).bind(appSession.session_id).run().catch(() => {
    });
    return {
      userId: appSession.owner_user_id,
      keyId: appSession.session_id,
      projectId: appSession.project_id,
      appUserId: appSession.app_user_id,
      appSessionId: appSession.session_id
    };
  }
  if (rawKey.startsWith("rzb_pk_") || rawKey.startsWith("rzb_sk_")) {
    const projectKey = await env.DB.prepare(
      "SELECT id, user_id, project_id, key_type, scopes, allowed_origins FROM project_keys WHERE key_hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))"
    ).bind(keyHash).first();
    if (!projectKey) {
      return jsonError(401, "INVALID_API_KEY", "That project key is not active.");
    }
    const origin = request.headers.get("Origin");
    const allowedOrigins = parseStoredOrigins(projectKey.allowed_origins);
    if (projectKey.key_type === "secret" && origin) {
      return jsonError(
        403,
        "SECRET_KEY_BROWSER_FORBIDDEN",
        "Secret keys belong on a server. Use a publishable key in a browser."
      );
    }
    if (projectKey.key_type === "publishable" && (!origin || !allowedOrigins.includes(origin))) {
      return jsonError(
        403,
        "ORIGIN_NOT_ALLOWED",
        "This publishable key does not allow that browser origin."
      );
    }
    await env.DB.prepare(
      "UPDATE project_keys SET last_used_at = datetime('now') WHERE id = ?"
    ).bind(projectKey.id).run();
    return {
      userId: projectKey.user_id,
      keyId: projectKey.id,
      projectId: projectKey.project_id,
      projectKeyType: projectKey.key_type,
      projectKeyScopes: parseStoredScopes(projectKey.scopes),
      allowedOrigins
    };
  }
  if (rawKey.startsWith("rzb_m2m_")) {
    if (request.headers.get("Origin")) {
      return jsonError(
        403,
        "MACHINE_KEY_BROWSER_FORBIDDEN",
        "Machine keys belong on a server. Use a publishable key in a browser."
      );
    }
    const machineKey = await env.DB.prepare(
      "SELECT id, user_id, organisation_id, scopes, project_ids FROM machine_keys WHERE key_hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))"
    ).bind(keyHash).first().catch(() => null);
    if (!machineKey) {
      return jsonError(401, "INVALID_API_KEY", "That machine key is not active.");
    }
    await env.DB.prepare(
      "UPDATE machine_keys SET last_used_at = datetime('now') WHERE id = ?"
    ).bind(machineKey.id).run().catch(() => {
    });
    return {
      userId: machineKey.user_id,
      keyId: machineKey.id,
      machineKeyId: machineKey.id,
      machineScopes: parseMachineKeyScopes(machineKey.scopes),
      machineProjectIds: parseProjectAllowlist(machineKey.project_ids),
      machineOrganisationId: machineKey.organisation_id
    };
  }
  if (rawKey.startsWith("rzb_passport_v1.")) {
    return jsonError(
      403,
      "PASSPORT_HANDSHAKE_REQUIRED",
      "An Agent Passport cannot be spent directly. An MCP capable agent client must complete the handshake first."
    );
  }
  if (rawKey.startsWith("rzb_agent_session_")) {
    if (request.headers.get("Origin")) {
      return jsonError(
        403,
        "PASSPORT_BROWSER_FORBIDDEN",
        "Agent Passport sessions belong to agent clients, never browsers."
      );
    }
    if (!passportEnabled(env.AGENT_PASSPORT_ENABLED)) {
      return jsonError(503, "PASSPORT_GATED", "Agent Passport is not enabled on this deploy.");
    }
    const session = await env.DB.prepare(
      `SELECT s.id, s.passport_id, s.user_id, s.scopes, s.project_ids, s.client_name
         FROM agent_passport_sessions s
         JOIN agent_passports p ON p.id = s.passport_id
        WHERE s.token_hash = ? AND s.revoked_at IS NULL
          AND datetime(s.expires_at) > datetime('now')
          AND p.revoked_at IS NULL AND datetime(p.expires_at) > datetime('now')`
    ).bind(keyHash).first().catch(() => null);
    if (!session) {
      return jsonError(401, "INVALID_API_KEY", "That Agent Passport session is not active.");
    }
    await env.DB.prepare(
      "UPDATE agent_passport_sessions SET last_used_at = datetime('now') WHERE id = ?"
    ).bind(session.id).run().catch(() => {
    });
    return {
      userId: session.user_id,
      keyId: session.id,
      passportId: session.passport_id,
      passportSessionId: session.id,
      passportScopes: parsePassportScopes(session.scopes),
      passportProjectIds: parseProjectAllowlist(session.project_ids),
      passportClientName: session.client_name
    };
  }
  if (rawKey.startsWith("rzb_agent_")) {
    const agentKey = await env.DB.prepare(
      "SELECT id, user_id, scopes, project_ids FROM agent_keys WHERE key_hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))"
    ).bind(keyHash).first().catch(() => null);
    if (!agentKey) {
      return jsonError(401, "INVALID_API_KEY", "That agent key is not active.");
    }
    await env.DB.prepare(
      "UPDATE agent_keys SET last_used_at = datetime('now') WHERE id = ?"
    ).bind(agentKey.id).run().catch(() => {
    });
    return {
      userId: agentKey.user_id,
      keyId: agentKey.id,
      agentKeyId: agentKey.id,
      agentScopes: parseAgentScopes(agentKey.scopes),
      agentProjectIds: parseProjectAllowlist(agentKey.project_ids)
    };
  }
  const row = await env.DB.prepare(
    "SELECT id, user_id FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))"
  ).bind(keyHash).first().catch(async () => (
    // Before migration 0016 the column is absent; fall back once.
    env.DB.prepare(
      "SELECT id, user_id FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL"
    ).bind(keyHash).first()
  ));
  if (!row) {
    return jsonError(401, "INVALID_API_KEY", "That API key is not active.");
  }
  await env.DB.prepare(
    "UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?"
  ).bind(row.id).run();
  return { userId: row.user_id, keyId: row.id };
}
__name(authenticate, "authenticate");
function bytesToHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
__name(bytesToHex, "bytesToHex");
function hexToBytes(hex) {
  if (hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}
__name(hexToBytes, "hexToBytes");
function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}
__name(constantTimeEqual, "constantTimeEqual");
async function derivePasswordBits(password, salt, iterations) {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    keyMaterial,
    PASSWORD_HASH_BYTES * 8
  );
  return new Uint8Array(bits);
}
__name(derivePasswordBits, "derivePasswordBits");
async function hashPassword(password) {
  const salt = new Uint8Array(PASSWORD_SALT_BYTES);
  crypto.getRandomValues(salt);
  const hash = await derivePasswordBits(
    password,
    salt,
    PASSWORD_PBKDF2_ITERATIONS
  );
  return `pbkdf2-sha256$${PASSWORD_PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(hash)}`;
}
__name(hashPassword, "hashPassword");
async function verifyPassword(password, stored) {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2-sha256") return false;
  const iterations = Number.parseInt(parts[1], 10);
  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);
  if (!Number.isInteger(iterations) || iterations <= 0 || !salt || !expected) {
    return false;
  }
  const actual = await derivePasswordBits(password, salt, iterations);
  return constantTimeEqual(actual, expected);
}
__name(verifyPassword, "verifyPassword");
var DUMMY_PASSWORD_HASH = `pbkdf2-sha256$${PASSWORD_PBKDF2_ITERATIONS}$${"00".repeat(
  PASSWORD_SALT_BYTES
)}$${"00".repeat(PASSWORD_HASH_BYTES)}`;
async function health() {
  return json({
    ok: true,
    service: "rizzbase-cloud-api",
    time: (/* @__PURE__ */ new Date()).toISOString()
  });
}
__name(health, "health");
async function createProject(request, env, _params, auth) {
  const { userId } = auth;
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 120) : null;
  if (!name) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a project name of 1 to 120 characters."
    );
  }
  const limits = limitsFor(await loadEntitlement(env, userId));
  const id = crypto.randomUUID();
  const fileName = `${id}.rizz`;
  const r2Key = `${userId}/${id}/${fileName}`;
  const inserted = await env.DB.prepare(
    `INSERT INTO projects (id, user_id, name, r2_key)
     SELECT ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM projects WHERE user_id = ? AND kind = 'main') < ?`
  ).bind(id, userId, name, r2Key, userId, limits.projectLimit).run();
  if ((inserted.meta.changes ?? 0) === 0) {
    return jsonError(
      403,
      "PROJECT_LIMIT_REACHED",
      "This account already holds the most projects its plan allows."
    );
  }
  await env.DB.prepare(
    "INSERT OR IGNORE INTO project_members (project_id, user_id, role) VALUES (?, ?, 'owner')"
  ).bind(id, userId).run();
  const row = await loadProject(env, userId, id);
  return json({ project: projectJson(row) }, 201);
}
__name(createProject, "createProject");
async function listProjects(_request, env, _params, auth) {
  const { userId } = auth;
  const result = await env.DB.prepare(
    "SELECT p.id, p.user_id, p.name, p.r2_key, p.size_bytes, p.version, p.organisation_id, p.kind, p.parent_project_id, p.branch_name, p.expires_at, p.promoted_at, p.source_version, p.created_at, p.updated_at, m.role AS role FROM projects p JOIN project_members m ON m.project_id = p.id AND m.user_id = ? WHERE NOT (p.kind = 'preview' AND p.expires_at IS NOT NULL AND datetime(p.expires_at) <= datetime('now')) ORDER BY p.updated_at DESC"
  ).bind(userId).all();
  const rows = auth?.machineKeyId ? result.results.filter(
    (row) => (auth.machineProjectIds ?? []).includes(row.id)
  ) : result.results;
  return json({ projects: rows.map(projectJson) });
}
__name(listProjects, "listProjects");
async function downloadProjectFile(_request, env, params, auth) {
  const { userId } = auth;
  const row = await loadProject(env, userId, params.id);
  if (!row) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (row.size_bytes === 0) {
    return jsonError(
      404,
      "NOT_FOUND",
      "No file has been pushed for this project yet."
    );
  }
  const object = await env.PROJECTS.get(row.r2_key);
  if (!object) {
    return jsonError(
      404,
      "NOT_FOUND",
      "The project file is missing from storage."
    );
  }
  return new Response(object.body, {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": "attachment",
      "x-content-type-options": "nosniff",
      "content-length": String(object.size),
      "X-Project-Version": String(row.version)
    }
  });
}
__name(downloadProjectFile, "downloadProjectFile");
async function uploadProjectFile(request, env, params, auth) {
  const { userId } = auth;
  const row = await loadProject(env, userId, params.id);
  if (!row) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (!roleAllows(row.role ?? null, "write")) return forbidden();
  const expectedHeader = request.headers.get("X-Expected-Version");
  const expected = expectedHeader === null ? NaN : Number.parseInt(expectedHeader, 10);
  if (!Number.isInteger(expected) || String(expected) !== expectedHeader?.trim()) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send the version you started from in the X-Expected-Version header."
    );
  }
  if (expected !== row.version) {
    return jsonError(
      409,
      "VERSION_CONFLICT",
      "The project changed since you pulled it. Pull the fresh copy and push again."
    );
  }
  const ownerLimits = limitsFor(await loadEntitlement(env, row.user_id));
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > ownerLimits.storageLimitBytes) {
    return jsonError(
      403,
      "STORAGE_LIMIT_REACHED",
      "This push would take the account past its storage allowance."
    );
  }
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength === 0) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "The uploaded file is empty."
    );
  }
  const reservation = await reserveStorage(
    env,
    row.user_id,
    bytes.byteLength - row.size_bytes,
    ownerLimits.storageLimitBytes
  );
  if (reservation === null) {
    return jsonError(
      403,
      "STORAGE_LIMIT_REACHED",
      "This push would take the account past its storage allowance."
    );
  }
  try {
    const claim = await env.DB.prepare(
      "UPDATE projects SET version = version + 1, updated_at = datetime('now') WHERE id = ? AND version = ?"
    ).bind(row.id, row.version).run();
    if ((claim.meta.changes ?? 0) === 0) {
      return jsonError(
        409,
        "VERSION_CONFLICT",
        "The project changed since you pulled it. Pull the fresh copy and push again."
      );
    }
    await env.PROJECTS.put(row.r2_key, bytes);
    await env.DB.prepare(
      "UPDATE projects SET size_bytes = ? WHERE id = ?"
    ).bind(bytes.byteLength, row.id).run();
  } finally {
    await releaseStorage(env, reservation);
  }
  await meterUsage(env, row.user_id, row.id, "file_upload", bytes.byteLength);
  await captureSnapshot(env, { ...row, version: row.version + 1, size_bytes: bytes.byteLength }, "Auto history", "auto").catch(() => null);
  return json({
    project: {
      id: row.id,
      version: row.version + 1,
      sizeBytes: bytes.byteLength
    }
  });
}
__name(uploadProjectFile, "uploadProjectFile");
function packJson(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    baseVersion: row.base_version,
    version: row.version,
    deviceId: row.device_id,
    sizeBytes: row.size_bytes,
    createdAt: row.created_at
  };
}
__name(packJson, "packJson");
async function notifyRoom(env, notice) {
  if (!env.ROOMS) return;
  try {
    const stub = env.ROOMS.get(env.ROOMS.idFromName(notice.projectId));
    await stub.fetch("https://room/notify", {
      method: "POST",
      body: JSON.stringify(notice),
      headers: {
        "content-type": "application/json",
        // API answers carry account facts, admin ones most of all.
        // Nothing here may sit in a shared or browser cache.
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      }
    });
  } catch {
  }
}
__name(notifyRoom, "notifyRoom");
async function uploadPack(request, env, params, auth) {
  const { userId } = auth;
  const row = await loadProject(env, userId, params.id);
  if (!row) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (!roleAllows(row.role ?? null, "write")) return forbidden();
  const deviceId = cleanDeviceId(request.headers.get("X-Device-Id"));
  if (!deviceId) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a plain device label in the X-Device-Id header."
    );
  }
  const expectedHeader = request.headers.get("X-Expected-Version");
  const expected = expectedHeader === null ? NaN : Number.parseInt(expectedHeader, 10);
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_PACK_BYTES) {
    return jsonError(400, "VALIDATION_FAILED", "A change pack may be at most 5 MB. Push a snapshot instead.");
  }
  const bytes = await request.arrayBuffer();
  const decision = decidePack(row.version, expected, bytes.byteLength);
  if (!decision.ok) {
    if (decision.code === "VERSION_CONFLICT") {
      return json(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "The project changed since you pulled it. Your pack was not stored. Pull the fresh packs, reapply, then push again.",
            currentVersion: decision.currentVersion
          }
        },
        409
      );
    }
    return jsonError(400, decision.code, decision.message);
  }
  const ownerLimits = limitsFor(await loadEntitlement(env, row.user_id));
  const reservation = await reserveStorage(
    env,
    row.user_id,
    bytes.byteLength,
    ownerLimits.storageLimitBytes
  );
  if (reservation === null) {
    return jsonError(
      403,
      "STORAGE_LIMIT_REACHED",
      "This pack would take the account past its storage allowance."
    );
  }
  const packId = crypto.randomUUID();
  const r2Key = packR2Key(row.id, decision.version, packId);
  try {
    await env.PROJECTS.put(r2Key, bytes);
    const claim = await env.DB.prepare(
      "UPDATE projects SET version = version + 1, updated_at = datetime('now') WHERE id = ? AND version = ?"
    ).bind(row.id, row.version).run();
    if ((claim.meta.changes ?? 0) === 0) {
      await env.PROJECTS.delete(r2Key).catch(() => {
      });
      return jsonError(
        409,
        "VERSION_CONFLICT",
        "The project changed since you pulled it. Your pack was not stored. Pull the fresh packs, reapply, then push again."
      );
    }
    await env.DB.prepare(
      "INSERT INTO change_packs (id, project_id, user_id, base_version, version, device_id, r2_key, size_bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(
      packId,
      row.id,
      userId,
      row.version,
      decision.version,
      deviceId,
      r2Key,
      bytes.byteLength
    ).run();
  } finally {
    await releaseStorage(env, reservation);
  }
  await emitChangeEvent(env, auth, {
    projectId: row.id,
    type: "pack.created",
    version: decision.version,
    sizeBytes: bytes.byteLength,
    notify: false
  });
  await meterUsage(env, row.user_id, row.id, "sync_push", bytes.byteLength);
  await captureSnapshot(env, { ...row, version: decision.version }, "Auto history", "auto").catch(() => null);
  await notifyRoom(
    env,
    packNotice({
      projectId: row.id,
      packId,
      baseVersion: row.version,
      version: decision.version,
      deviceId
    })
  );
  return json(
    {
      pack: {
        id: packId,
        projectId: row.id,
        baseVersion: row.version,
        version: decision.version,
        deviceId,
        sizeBytes: bytes.byteLength
      }
    },
    201
  );
}
__name(uploadPack, "uploadPack");
async function listPacks(request, env, params, auth) {
  const { userId } = auth;
  const row = await loadProject(env, userId, params.id);
  if (!row) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  const since = parseSince(new URL(request.url).searchParams.get("since"));
  if (since === null) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send since as a plain version number."
    );
  }
  const result = await env.DB.prepare(
    "SELECT id, project_id, base_version, version, device_id, r2_key, size_bytes, created_at FROM change_packs WHERE project_id = ? AND version > ? ORDER BY version ASC LIMIT 100"
  ).bind(row.id, since).all();
  return json({
    projectId: row.id,
    currentVersion: row.version,
    packs: (result.results ?? []).map(packJson)
  });
}
__name(listPacks, "listPacks");
async function downloadPack(_request, env, params, auth) {
  const { userId } = auth;
  const row = await loadProject(env, userId, params.id);
  if (!row) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  const pack = await env.DB.prepare(
    "SELECT id, project_id, base_version, version, device_id, r2_key, size_bytes, created_at FROM change_packs WHERE id = ? AND project_id = ?"
  ).bind(params.packId, row.id).first();
  if (!pack) {
    return jsonError(404, "NOT_FOUND", "That change pack does not exist.");
  }
  const object = await env.PROJECTS.get(pack.r2_key);
  if (!object) {
    return jsonError(
      404,
      "NOT_FOUND",
      "The change pack is missing from storage."
    );
  }
  return new Response(object.body, {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": "attachment",
      "x-content-type-options": "nosniff",
      "content-length": String(object.size),
      "X-Pack-Version": String(pack.version),
      "X-Base-Version": String(pack.base_version)
    }
  });
}
__name(downloadPack, "downloadPack");
function objectJson(row) {
  return {
    id: row.object_id,
    projectId: row.project_id,
    sizeBytes: row.size_bytes,
    version: row.version ?? 1,
    sha256: row.sha256 ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}
__name(objectJson, "objectJson");
async function loadObject(env, _userId, projectId, objectId) {
  const row = await env.DB.prepare(
    "SELECT object_id, project_id, user_id, r2_key, size_bytes, version, sha256, created_at, updated_at FROM storage_objects WHERE project_id = ? AND object_id = ?"
  ).bind(projectId, objectId).first();
  return row ?? null;
}
__name(loadObject, "loadObject");
async function storageUsedBytes(env, userId) {
  const sum = /* @__PURE__ */ __name(async (sql) => {
    const row = await env.DB.prepare(sql).bind(userId).first().catch(() => null);
    return row?.total ?? 0;
  }, "sum");
  const [files, objects, records, packs, sites, snapshots, reserved] = await Promise.all([
    sum("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM projects WHERE user_id = ?"),
    sum("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM storage_objects WHERE user_id = ?"),
    sum("SELECT COALESCE(SUM(r.size_bytes), 0) AS total FROM project_records r JOIN projects p ON p.id = r.project_id WHERE p.user_id = ?"),
    sum("SELECT COALESCE(SUM(c.size_bytes), 0) AS total FROM change_packs c JOIN projects p ON p.id = c.project_id WHERE p.user_id = ?"),
    sum("SELECT COALESCE(SUM(d.total_bytes), 0) AS total FROM site_deploys d JOIN projects p ON p.id = d.project_id WHERE p.user_id = ?"),
    sum("SELECT COALESCE(SUM(size_bytes + manifest_bytes), 0) AS total FROM project_snapshots WHERE user_id = ?"),
    sum("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM storage_reservations WHERE user_id = ? AND datetime(expires_at) > datetime('now')")
  ]);
  return files + objects + records + packs + sites + snapshots + reserved;
}
__name(storageUsedBytes, "storageUsedBytes");
async function reserveStorage(env, ownerId, deltaBytes, limitBytes) {
  if (deltaBytes <= 0) return "none";
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 10 * 60 * 1e3).toISOString();
  try {
    const result = await env.DB.prepare(
      `INSERT INTO storage_reservations (id, user_id, size_bytes, expires_at)
       SELECT ?, ?, ?, ?
       WHERE (
         (SELECT COALESCE(SUM(size_bytes), 0) FROM projects WHERE user_id = ?) +
         (SELECT COALESCE(SUM(size_bytes), 0) FROM storage_objects WHERE user_id = ?) +
         (SELECT COALESCE(SUM(r.size_bytes), 0) FROM project_records r JOIN projects p ON p.id = r.project_id WHERE p.user_id = ?) +
         (SELECT COALESCE(SUM(c.size_bytes), 0) FROM change_packs c JOIN projects p ON p.id = c.project_id WHERE p.user_id = ?) +
         (SELECT COALESCE(SUM(d.total_bytes), 0) FROM site_deploys d JOIN projects p ON p.id = d.project_id WHERE p.user_id = ?) +
         (SELECT COALESCE(SUM(size_bytes + manifest_bytes), 0) FROM project_snapshots WHERE user_id = ?) +
         (SELECT COALESCE(SUM(size_bytes), 0) FROM storage_reservations WHERE user_id = ? AND datetime(expires_at) > datetime('now')) +
         ?
       ) <= ?`
    ).bind(
      id,
      ownerId,
      deltaBytes,
      expiresAt,
      ownerId,
      ownerId,
      ownerId,
      ownerId,
      ownerId,
      ownerId,
      ownerId,
      deltaBytes,
      limitBytes
    ).run();
    return (result.meta.changes ?? 0) > 0 ? id : null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/no such table: storage_reservations/i.test(message)) return "none";
    throw error;
  }
}
__name(reserveStorage, "reserveStorage");
async function releaseStorage(env, reservationId) {
  if (!reservationId || reservationId === "none") return;
  await env.DB.prepare("DELETE FROM storage_reservations WHERE id = ?").bind(reservationId).run().catch(() => {
  });
}
__name(releaseStorage, "releaseStorage");
async function putObject(request, env, params, auth) {
  const { userId } = auth;
  const project = await loadProject(env, userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (!roleAllows(project.role ?? null, "write")) return forbidden();
  const objectId = cleanObjectId(params.objectId);
  if (!objectId) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send an opaque object id of letters, digits, dots, underscores or dashes, never a plain file name."
    );
  }
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_OBJECT_BYTES) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "One storage object holds at most 25 MB in this version."
    );
  }
  const bytes = await request.arrayBuffer();
  const existing = await loadObject(env, userId, project.id, objectId);
  const ifMatch = request.headers.get("If-Match")?.replace(/^"|"$/g, "");
  if (ifMatch !== null && ifMatch !== void 0 && ifMatch !== "" && Number(ifMatch) !== (existing?.version ?? 0)) {
    return json({ error: { code: "VERSION_CONFLICT", message: "The sealed file changed since you pulled it.", currentVersion: existing?.version ?? 0 } }, 409);
  }
  const sha256 = bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
  const used = await storageUsedBytes(env, project.user_id);
  const decision = decideObjectPut(
    bytes.byteLength,
    existing?.size_bytes ?? 0,
    used,
    limitsFor(await loadEntitlement(env, project.user_id)).storageLimitBytes
  );
  if (!decision.ok) {
    return jsonError(decision.status, decision.code, decision.message);
  }
  const reservation = await reserveStorage(
    env,
    project.user_id,
    bytes.byteLength - (existing?.size_bytes ?? 0),
    limitsFor(await loadEntitlement(env, project.user_id)).storageLimitBytes
  );
  if (reservation === null) {
    return jsonError(
      403,
      "STORAGE_LIMIT_REACHED",
      "This object would take the account past its storage allowance."
    );
  }
  const r2Key = objectR2Key(project.user_id, project.id, objectId);
  let row;
  try {
    await env.PROJECTS.put(r2Key, bytes);
    await env.DB.prepare(
      "INSERT INTO storage_objects (object_id, project_id, user_id, r2_key, size_bytes, version, sha256) VALUES (?, ?, ?, ?, ?, 1, ?) ON CONFLICT (project_id, object_id) DO UPDATE SET size_bytes = excluded.size_bytes, version = storage_objects.version + 1, sha256 = excluded.sha256, updated_at = datetime('now')"
    ).bind(objectId, project.id, project.user_id, r2Key, bytes.byteLength, sha256).run();
    row = await loadObject(env, userId, project.id, objectId);
  } finally {
    await releaseStorage(env, reservation);
  }
  await emitChangeEvent(env, auth, {
    projectId: project.id,
    type: existing ? "object.updated" : "object.created",
    objectId,
    version: row?.version ?? (existing?.version ?? 0) + 1,
    sizeBytes: bytes.byteLength
  });
  return json(
    {
      object: row ? objectJson(row) : { id: objectId, projectId: project.id, sizeBytes: bytes.byteLength, version: (existing?.version ?? 0) + 1, sha256 }
    },
    existing ? 200 : 201
  );
}
__name(putObject, "putObject");
async function listObjects(request, env, params, auth) {
  const { userId } = auth;
  const project = await loadProject(env, userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  const url = new URL(request.url);
  const limitRaw = url.searchParams.get("limit") ?? "100";
  const cursor = url.searchParams.get("cursor") ?? "";
  if (!/^\d+$/.test(limitRaw) || cursor && !cleanObjectId(cursor)) {
    return jsonError(400, "VALIDATION_FAILED", "Send limit from 1 to 500 and an opaque cursor when paging.");
  }
  const limit = Number(limitRaw);
  if (limit < 1 || limit > 500) return jsonError(400, "VALIDATION_FAILED", "Send limit from 1 to 500.");
  const result = await env.DB.prepare(
    "SELECT object_id, project_id, user_id, r2_key, size_bytes, version, sha256, created_at, updated_at FROM storage_objects WHERE project_id = ? AND object_id > ? ORDER BY object_id ASC LIMIT ?"
  ).bind(project.id, cursor, limit + 1).all();
  const rows = result.results ?? [];
  const page = rows.slice(0, limit);
  return json({
    projectId: project.id,
    objects: page.map(objectJson),
    nextCursor: rows.length > limit ? page[page.length - 1]?.object_id ?? null : null
  });
}
__name(listObjects, "listObjects");
async function getObject(request, env, params, auth) {
  const { userId } = auth;
  const project = await loadProject(env, userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  const objectId = cleanObjectId(params.objectId);
  const row = objectId ? await loadObject(env, userId, project.id, objectId) : null;
  if (!row) {
    return jsonError(404, "NOT_FOUND", "That storage object does not exist.");
  }
  const rangeHeader = request.headers.get("Range");
  let range;
  if (rangeHeader) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) return jsonError(416, "RANGE_NOT_SATISFIABLE", "Send one byte range like bytes=0-1023.");
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : row.size_bytes - 1;
    if (start >= row.size_bytes || end < start) return jsonError(416, "RANGE_NOT_SATISFIABLE", "That byte range is outside the sealed file.");
    range = { offset: start, length: Math.min(end, row.size_bytes - 1) - start + 1 };
  }
  const object = await env.PROJECTS.get(row.r2_key, range ? { range } : void 0);
  if (!object) {
    return jsonError(
      404,
      "NOT_FOUND",
      "The storage object is missing from storage."
    );
  }
  const headers = {
    "content-type": "application/octet-stream",
    "content-length": String(range?.length ?? object.size),
    "accept-ranges": "bytes",
    "X-Object-Size": String(row.size_bytes),
    "X-Object-Version": String(row.version ?? 1),
    ...row.sha256 ? { "X-Object-Sha256": row.sha256 } : {}
  };
  if (range) {
    headers["content-range"] = `bytes ${range.offset}-${range.offset + range.length - 1}/${row.size_bytes}`;
  }
  return new Response(request.method === "HEAD" ? null : object.body, {
    status: range ? 206 : 200,
    headers
  });
}
__name(getObject, "getObject");
async function deleteObject(_request, env, params, auth) {
  const { userId } = auth;
  const project = await loadProject(env, userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (!roleAllows(project.role ?? null, "write")) return forbidden();
  const objectId = cleanObjectId(params.objectId);
  const row = objectId ? await loadObject(env, userId, project.id, objectId) : null;
  if (!row) {
    return jsonError(404, "NOT_FOUND", "That storage object does not exist.");
  }
  await env.DB.prepare(
    "DELETE FROM storage_objects WHERE project_id = ? AND object_id = ?"
  ).bind(project.id, row.object_id).run();
  await env.PROJECTS.delete(row.r2_key).catch(() => {
  });
  await emitChangeEvent(env, auth, {
    projectId: project.id,
    type: "object.deleted",
    objectId: row.object_id,
    version: row.version ?? 1,
    sizeBytes: row.size_bytes
  });
  return json({ object: { id: row.object_id, deleted: true } });
}
__name(deleteObject, "deleteObject");
function memberJson(row) {
  return {
    userId: row.user_id,
    email: row.email,
    role: row.role,
    createdAt: row.created_at
  };
}
__name(memberJson, "memberJson");
async function listMembers(_request, env, params, auth) {
  const { userId } = auth;
  const project = await loadProject(env, userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  const result = await env.DB.prepare(
    "SELECT m.user_id AS user_id, u.email AS email, m.role AS role, m.created_at AS created_at FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.created_at ASC"
  ).bind(project.id).all();
  return json({
    projectId: project.id,
    members: (result.results ?? []).map(memberJson)
  });
}
__name(listMembers, "listMembers");
async function addMember(request, env, params, auth) {
  const { userId } = auth;
  const project = await loadProject(env, userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const body = await readJsonBody(request);
  const email = body ? cleanEmail(body.email) : null;
  const role = body ? cleanInviteRole(body.role) : null;
  if (!email || !role) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send the member email and a role of editor or viewer."
    );
  }
  const target = await env.DB.prepare(
    "SELECT id, email, email_verified_at FROM users WHERE email = ?"
  ).bind(email).first();
  if (!target) {
    return jsonError(
      404,
      "NOT_FOUND",
      "No account holds that email yet. Ask them to sign up first."
    );
  }
  if (!target.email_verified_at) {
    return jsonError(
      403,
      "EMAIL_NOT_VERIFIED",
      "That account has not verified its email yet. Ask them to verify it, then add them again."
    );
  }
  if (target.id === project.user_id) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "The project owner already holds the owner role."
    );
  }
  await env.DB.prepare(
    "INSERT INTO project_members (project_id, user_id, role, invited_by) VALUES (?, ?, ?, ?) ON CONFLICT (project_id, user_id) DO UPDATE SET role = excluded.role, invited_by = excluded.invited_by, updated_at = datetime('now')"
  ).bind(project.id, target.id, role, userId).run();
  await audit(env, project.id, userId, "member.add", target.id, role);
  return json(
    { member: { userId: target.id, email: target.email, role } },
    201
  );
}
__name(addMember, "addMember");
async function removeMember(_request, env, params, auth) {
  const { userId } = auth;
  const project = await loadProject(env, userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  if (params.userId === project.user_id) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "The project owner cannot be removed."
    );
  }
  const result = await env.DB.prepare(
    "DELETE FROM project_members WHERE project_id = ? AND user_id = ?"
  ).bind(project.id, params.userId).run();
  if ((result.meta.changes ?? 0) === 0) {
    return jsonError(404, "NOT_FOUND", "That member does not exist.");
  }
  await audit(env, project.id, userId, "member.remove", params.userId, null);
  return json({ member: { userId: params.userId, removed: true } });
}
__name(removeMember, "removeMember");
async function listAuditEvents(_request, env, params, auth) {
  const { userId } = auth;
  const project = await loadProject(env, userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const result = await env.DB.prepare(
    "SELECT id, actor_user_id, action, target_user_id, detail, created_at FROM audit_events WHERE project_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(project.id).all();
  return json({
    projectId: project.id,
    events: (result.results ?? []).map((row) => ({
      id: row.id,
      actorUserId: row.actor_user_id,
      action: row.action,
      targetUserId: row.target_user_id,
      detail: row.detail,
      createdAt: row.created_at
    }))
  });
}
__name(listAuditEvents, "listAuditEvents");
var ProjectRoom = class {
  static {
    __name(this, "ProjectRoom");
  }
  #sockets = /* @__PURE__ */ new Set();
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/notify" && request.method === "POST") {
      const notice = await request.json();
      const frame = JSON.stringify(notice);
      for (const socket of this.#sockets) {
        try {
          socket.send(frame);
        } catch {
          this.#sockets.delete(socket);
        }
      }
      return json({ delivered: this.#sockets.size });
    }
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      server.accept();
      this.#sockets.add(server);
      server.send(
        JSON.stringify({ type: "presence", devices: this.#sockets.size })
      );
      const drop = /* @__PURE__ */ __name(() => this.#sockets.delete(server), "drop");
      server.addEventListener("close", drop);
      server.addEventListener("error", drop);
      server.addEventListener("message", (event) => {
        if (event.data === "presence") {
          server.send(
            JSON.stringify({ type: "presence", devices: this.#sockets.size })
          );
        }
      });
      return new Response(null, { status: 101, webSocket: client });
    }
    return jsonError(404, "NOT_FOUND", "No room route matches that path.");
  }
};
async function liveRoom(request, env, params, _auth) {
  const ticket = new URL(request.url).searchParams.get("ticket");
  let projectId = null;
  if (ticket) {
    const row = await env.DB.prepare(
      "SELECT id, project_id FROM live_tickets WHERE token_hash = ? AND project_id = ? AND used_at IS NULL AND datetime(expires_at) > datetime('now')"
    ).bind(await hashApiKey(ticket), params.id).first().catch(() => null);
    if (!row) return jsonError(401, "INVALID_API_KEY", "That live ticket is not active.");
    const claim = await env.DB.prepare(
      "UPDATE live_tickets SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL"
    ).bind(row.id).run();
    if ((claim.meta.changes ?? 0) === 0) return jsonError(401, "INVALID_API_KEY", "That live ticket is not active.");
    projectId = row.project_id;
  } else {
    const result = await authenticate(request, env);
    if (result instanceof Response) return result;
    if (result.agentKeyId || result.appUserId || result.projectKeyType || result.machineKeyId || result.passportId) return forbidden();
    const caller = await env.DB.prepare(
      "SELECT email, must_change_password FROM users WHERE id = ?"
    ).bind(result.userId).first();
    if (cloudGateActive(env) && (!caller || !await hasCloudAccess(env, caller.email, result.userId))) {
      return cloudGateError();
    }
    if (caller?.must_change_password) {
      return jsonError(403, "PASSWORD_CHANGE_REQUIRED", "Change your temporary password before using Rizzbase Cloud.");
    }
    const row = await loadProject(env, result.userId, params.id);
    if (!row) return jsonError(404, "NOT_FOUND", "That project does not exist.");
    projectId = row.id;
  }
  if (!env.ROOMS) {
    return jsonError(503, "NOT_FOUND", "Live notices are not bound on this deploy yet. Pull packs to catch up.");
  }
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return jsonError(400, "VALIDATION_FAILED", "Open this route as a WebSocket to receive live notices.");
  }
  const stub = env.ROOMS.get(env.ROOMS.idFromName(projectId));
  return stub.fetch(request);
}
__name(liveRoom, "liveRoom");
async function issueApiKey(env, userId, name, activeCap) {
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const plainKey = "rzb_" + bytesToHex(rawBytes);
  const keyHash = await hashApiKey(plainKey);
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1e3).toISOString();
  if (activeCap !== void 0) {
    const inserted = await env.DB.prepare(
      `INSERT INTO api_keys (id, user_id, key_hash, name, expires_at)
       SELECT ?, ?, ?, ?, ?
       WHERE (SELECT COUNT(*) FROM api_keys
              WHERE user_id = ? AND revoked_at IS NULL
                AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))) < ?`
    ).bind(id, userId, keyHash, name, expiresAt, userId, activeCap).run();
    if ((inserted.meta.changes ?? 0) === 0) return null;
  } else {
    await env.DB.prepare(
      "INSERT INTO api_keys (id, user_id, key_hash, name, expires_at) VALUES (?, ?, ?, ?, ?)"
    ).bind(id, userId, keyHash, name, expiresAt).run().catch(async () => env.DB.prepare(
      "INSERT INTO api_keys (id, user_id, key_hash, name) VALUES (?, ?, ?, ?)"
    ).bind(id, userId, keyHash, name).run());
  }
  const row = await env.DB.prepare(
    "SELECT created_at FROM api_keys WHERE id = ?"
  ).bind(id).first();
  return { id, name, apiKey: plainKey, createdAt: row?.created_at, expiresAt };
}
__name(issueApiKey, "issueApiKey");
async function createApiKey(request, env, _params, auth) {
  const { userId } = auth;
  if (!auth.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to create API keys.");
  }
  const body = await readJsonBody(request);
  let name = "Untitled key";
  if (body && body.name !== void 0) {
    const cleaned = cleanName(body.name, 80);
    if (!cleaned) {
      return jsonError(
        400,
        "VALIDATION_FAILED",
        "A key name must be 1 to 80 characters."
      );
    }
    name = cleaned;
  }
  const issued = await issueApiKey(env, userId, name, 10);
  if (!issued) {
    return jsonError(403, "KEY_LIMIT_REACHED", "Revoke an old API key before creating another. The limit is 10 active keys.");
  }
  return json({ key: issued }, 201);
}
__name(createApiKey, "createApiKey");
async function listApiKeys(_request, env, _params, auth) {
  const { userId } = auth;
  const result = await env.DB.prepare(
    "SELECT id, name, created_at, last_used_at, revoked_at FROM api_keys WHERE user_id = ? ORDER BY created_at DESC"
  ).bind(userId).all();
  return json({
    keys: result.results.map((row) => ({
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      revokedAt: row.revoked_at
    }))
  });
}
__name(listApiKeys, "listApiKeys");
async function getUsage(_request, env, _params, auth) {
  return json(await usagePayload(env, auth.userId));
}
__name(getUsage, "getUsage");
async function revokeApiKey(_request, env, params, auth) {
  const { userId } = auth;
  const existing = await env.DB.prepare(
    "SELECT id FROM api_keys WHERE id = ? AND user_id = ?"
  ).bind(params.id, userId).first();
  if (!existing) {
    return jsonError(404, "NOT_FOUND", "That API key does not exist.");
  }
  await env.DB.prepare(
    "UPDATE api_keys SET revoked_at = datetime('now') WHERE id = ? AND user_id = ? AND revoked_at IS NULL"
  ).bind(params.id, userId).run();
  return json({ key: { id: params.id, revoked: true } });
}
__name(revokeApiKey, "revokeApiKey");
function projectKeyJson(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    type: row.key_type,
    prefix: row.key_prefix,
    scopes: parseStoredScopes(row.scopes),
    allowedOrigins: parseStoredOrigins(row.allowed_origins),
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at
  };
}
__name(projectKeyJson, "projectKeyJson");
async function issueProjectKey(env, input) {
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const prefix = projectKeyPrefix(input.keyType);
  const plainKey = prefix + bytesToHex(rawBytes);
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO project_keys (id, user_id, project_id, name, key_type, key_hash, key_prefix, scopes, allowed_origins, expires_at, rotated_from) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    id,
    input.userId,
    input.projectId,
    input.name,
    input.keyType,
    await hashApiKey(plainKey),
    prefix + plainKey.slice(prefix.length, prefix.length + 8),
    JSON.stringify(input.scopes),
    JSON.stringify(input.allowedOrigins),
    input.expiresAt,
    input.rotatedFrom ?? null
  ).run();
  const row = await env.DB.prepare(
    "SELECT id, user_id, project_id, name, key_type, key_prefix, scopes, allowed_origins, expires_at, last_used_at, revoked_at, created_at FROM project_keys WHERE id = ?"
  ).bind(id).first();
  return { ...projectKeyJson(row), apiKey: plainKey };
}
__name(issueProjectKey, "issueProjectKey");
async function createProjectKey(request, env, params, auth) {
  const { userId } = auth;
  const project = await loadProject(env, userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 80) : null;
  const keyType = body ? cleanProjectKeyType(body.type) : null;
  if (!body || !name || !keyType) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a key name and a type of publishable or secret."
    );
  }
  const scopes = cleanProjectKeyScopes(body.scopes, keyType);
  const allowedOrigins = cleanAllowedOrigins(body.allowedOrigins, keyType);
  const expiresAt = cleanKeyExpiry(body.expiresAt);
  if (!scopes || !allowedOrigins || expiresAt === void 0) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Check scopes, allowed origins and expiry. Publishable keys need at least one https origin and write scope only."
    );
  }
  const issued = await issueProjectKey(env, {
    userId,
    projectId: project.id,
    name,
    keyType,
    scopes,
    allowedOrigins,
    expiresAt
  });
  await audit(env, project.id, userId, "project_key.create", null, keyType);
  return json({ key: issued }, 201);
}
__name(createProjectKey, "createProjectKey");
async function listProjectKeys(_request, env, params, auth) {
  const { userId } = auth;
  const project = await loadProject(env, userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const result = await env.DB.prepare(
    "SELECT id, user_id, project_id, name, key_type, key_prefix, scopes, allowed_origins, expires_at, last_used_at, revoked_at, created_at FROM project_keys WHERE project_id = ? ORDER BY created_at DESC"
  ).bind(project.id).all();
  return json({ keys: (result.results ?? []).map(projectKeyJson) });
}
__name(listProjectKeys, "listProjectKeys");
async function revokeProjectKey(_request, env, params, auth) {
  const { userId } = auth;
  const project = await loadProject(env, userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const result = await env.DB.prepare(
    "UPDATE project_keys SET revoked_at = datetime('now') WHERE id = ? AND project_id = ? AND revoked_at IS NULL"
  ).bind(params.keyId, project.id).run();
  if ((result.meta.changes ?? 0) === 0) {
    const existing = await env.DB.prepare(
      "SELECT id FROM project_keys WHERE id = ? AND project_id = ?"
    ).bind(params.keyId, project.id).first();
    if (!existing) return jsonError(404, "NOT_FOUND", "That project key does not exist.");
  }
  await audit(env, project.id, userId, "project_key.revoke", null, params.keyId);
  return json({ key: { id: params.keyId, revoked: true } });
}
__name(revokeProjectKey, "revokeProjectKey");
async function rotateProjectKey(_request, env, params, auth) {
  const { userId } = auth;
  const project = await loadProject(env, userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const old = await env.DB.prepare(
    "SELECT id, user_id, project_id, name, key_type, key_prefix, scopes, allowed_origins, expires_at, last_used_at, revoked_at, created_at FROM project_keys WHERE id = ? AND project_id = ? AND revoked_at IS NULL"
  ).bind(params.keyId, project.id).first();
  if (!old) return jsonError(404, "NOT_FOUND", "That active project key does not exist.");
  const issued = await issueProjectKey(env, {
    userId,
    projectId: project.id,
    name: old.name,
    keyType: old.key_type,
    scopes: parseStoredScopes(old.scopes),
    allowedOrigins: parseStoredOrigins(old.allowed_origins),
    expiresAt: old.expires_at,
    rotatedFrom: old.id
  });
  await env.DB.prepare(
    "UPDATE project_keys SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL"
  ).bind(old.id).run();
  await audit(env, project.id, userId, "project_key.rotate", null, old.key_type);
  return json({ key: issued }, 201);
}
__name(rotateProjectKey, "rotateProjectKey");
function recordJson(row, includeSealed = true) {
  return {
    id: row.record_id,
    projectId: row.project_id,
    collection: row.collection,
    ...includeSealed ? { sealed: row.sealed } : {},
    sizeBytes: row.size_bytes,
    version: row.version,
    ownerAppUserId: row.owner_app_user_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}
__name(recordJson, "recordJson");
async function directRateLimited(request, env, auth) {
  if (!auth.projectKeyType && !auth.machineKeyId) return false;
  const address = request.headers.get("CF-Connecting-IP") ?? request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ?? "unknown";
  const bucketHash = await hashApiKey(`${auth.keyId}:${address}`);
  const windowStart = Math.floor(Date.now() / 6e4);
  await env.DB.prepare(
    "INSERT INTO direct_rate_limits (bucket_hash, window_start, request_count) VALUES (?, ?, 1) ON CONFLICT (bucket_hash, window_start) DO UPDATE SET request_count = request_count + 1"
  ).bind(bucketHash, windowStart).run();
  const row = await env.DB.prepare(
    "SELECT request_count FROM direct_rate_limits WHERE bucket_hash = ? AND window_start = ?"
  ).bind(bucketHash, windowStart).first();
  const limit = auth.projectKeyType === "publishable" ? 30 : 300;
  return (row?.request_count ?? 0) > limit;
}
__name(directRateLimited, "directRateLimited");
async function loadRecordProject(request, env, params, auth, scope, write = false) {
  if (auth.projectId && auth.projectId !== params.id) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (auth.machineKeyId) {
    if (!(auth.machineProjectIds ?? []).includes(params.id)) {
      return jsonError(404, "NOT_FOUND", "That project does not exist.");
    }
    if (!(auth.machineScopes ?? []).includes(scope)) return forbidden();
    if (await directRateLimited(request, env, auth)) {
      return jsonError(429, "RATE_LIMITED", "Too many machine calls. Wait a minute and try again.");
    }
  }
  if (auth.projectKeyType) {
    if (!(auth.projectKeyScopes ?? []).includes(scope)) return forbidden();
    if (auth.projectKeyType === "publishable" && scope !== "records:write") {
      return forbidden();
    }
    if (await directRateLimited(request, env, auth)) {
      return jsonError(429, "RATE_LIMITED", "Too many direct link calls. Wait a minute and try again.");
    }
  }
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!auth.projectKeyType && !auth.appUserId && !roleAllows(project.role ?? null, write ? "write" : "read")) {
    return forbidden();
  }
  return project;
}
__name(loadRecordProject, "loadRecordProject");
async function loadRulePreset(env, projectId) {
  try {
    const row = await env.DB.prepare(
      "SELECT preset FROM project_rule_presets WHERE project_id = ?"
    ).bind(projectId).first();
    return cleanRulePreset(row?.preset) ?? DEFAULT_RULE_PRESET;
  } catch {
    return DEFAULT_RULE_PRESET;
  }
}
__name(loadRulePreset, "loadRulePreset");
function ruleActor(auth) {
  if (auth.appUserId) return "app_user";
  if (auth.projectKeyType === "publishable") return "publishable";
  if (auth.projectKeyType === "secret" || auth.machineKeyId) return "secret";
  return "dashboard";
}
__name(ruleActor, "ruleActor");
async function enforceRecordRule(env, project, auth, action, ownerAppUserId) {
  const preset = await loadRulePreset(env, project.id);
  const decision = decideRule({
    preset,
    actor: ruleActor(auth),
    action,
    ownsRecord: Boolean(auth.appUserId && ownerAppUserId === auth.appUserId)
  });
  return decision.allowed ? null : jsonError(403, "RULE_DENIED", decision.reason);
}
__name(enforceRecordRule, "enforceRecordRule");
async function bucketRateLimited(request, env, bucket, limit, windowSeconds = 60, subject) {
  const address = subject ?? request.headers.get("CF-Connecting-IP") ?? request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ?? "unknown";
  const bucketHash = await hashApiKey(`${bucket}:${address}`);
  const windowMinutes = Math.max(1, Math.floor(windowSeconds / 60));
  const windowStart = Math.floor(Date.now() / 6e4 / windowMinutes) * windowMinutes;
  await env.DB.prepare(
    "INSERT INTO direct_rate_limits (bucket_hash, window_start, request_count) VALUES (?, ?, 1) ON CONFLICT (bucket_hash, window_start) DO UPDATE SET request_count = request_count + 1"
  ).bind(bucketHash, windowStart).run();
  const row = await env.DB.prepare(
    "SELECT request_count FROM direct_rate_limits WHERE bucket_hash = ? AND window_start = ?"
  ).bind(bucketHash, windowStart).first();
  if (Math.random() < 0.01) {
    await env.DB.prepare(
      "DELETE FROM direct_rate_limits WHERE window_start < ?"
    ).bind(Math.floor(Date.now() / 6e4) - 10080).run().catch(() => {
    });
  }
  return (row?.request_count ?? 0) > limit;
}
__name(bucketRateLimited, "bucketRateLimited");
function rateLimited() {
  return jsonError(429, "RATE_LIMITED", "Too many attempts. Wait a few minutes and try again.");
}
__name(rateLimited, "rateLimited");
async function createRecord(request, env, params, auth) {
  const project = await loadRecordProject(request, env, params, auth, "records:write", true);
  if (project instanceof Response) return project;
  const collection = cleanRecordLabel(params.collection);
  const body = await readJsonBody(request);
  const recordId = body?.id === void 0 ? crypto.randomUUID() : cleanRecordLabel(body.id);
  const sealed = body ? cleanSealedEnvelope(body.sealed) : null;
  if (!collection || !recordId || !sealed) {
    return jsonError(400, "VALIDATION_FAILED", "Send a plain collection, an optional plain record id and one sealed envelope.");
  }
  const denied = await enforceRecordRule(env, project, auth, "create");
  if (denied) return denied;
  const sizeBytes = new TextEncoder().encode(sealed).byteLength;
  const reservation = await reserveStorage(
    env,
    project.user_id,
    sizeBytes,
    limitsFor(await loadEntitlement(env, project.user_id)).storageLimitBytes
  );
  if (reservation === null) {
    return jsonError(403, "STORAGE_LIMIT_REACHED", "This record would take the account past its storage allowance.");
  }
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare(
      "INSERT INTO project_records (id, project_id, collection, record_id, sealed, size_bytes, created_by_key_id, owner_app_user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, project.id, collection, recordId, sealed, sizeBytes, auth.projectKeyType ? auth.keyId : null, auth.appUserId ?? null).run();
  } catch {
    await releaseStorage(env, reservation);
    return jsonError(409, "RECORD_EXISTS", "That record already exists. Publishable keys cannot replace records.");
  }
  await releaseStorage(env, reservation);
  const row = await env.DB.prepare(
    "SELECT id, project_id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE id = ?"
  ).bind(id).first();
  await emitChangeEvent(env, auth, {
    projectId: project.id,
    type: "record.created",
    collection,
    recordId,
    version: row?.version ?? 1,
    sizeBytes
  });
  return json({ record: recordJson(row, false) }, 201);
}
__name(createRecord, "createRecord");
async function putRecord(request, env, params, auth) {
  if (auth.projectKeyType === "publishable") return forbidden();
  const project = await loadRecordProject(request, env, params, auth, "records:write", true);
  if (project instanceof Response) return project;
  const collection = cleanRecordLabel(params.collection);
  const recordId = cleanRecordLabel(params.recordId);
  const body = await readJsonBody(request);
  const sealed = body ? cleanSealedEnvelope(body.sealed) : null;
  const expected = body?.expectedVersion;
  if (!collection || !recordId || !sealed || expected !== void 0 && (!Number.isInteger(expected) || expected < 1)) {
    return jsonError(400, "VALIDATION_FAILED", "Send one sealed envelope and an optional expected version.");
  }
  const existing = await env.DB.prepare(
    "SELECT id, project_id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? AND collection = ? AND record_id = ?"
  ).bind(project.id, collection, recordId).first();
  const denied = await enforceRecordRule(
    env,
    project,
    auth,
    existing ? "update" : "create",
    existing?.owner_app_user_id
  );
  if (denied) return denied;
  if (existing && expected !== void 0 && expected !== existing.version) {
    return json(
      { error: { code: "VERSION_CONFLICT", message: "The record changed since you pulled it.", currentVersion: existing.version } },
      409
    );
  }
  const sizeBytes = new TextEncoder().encode(sealed).byteLength;
  const reservation = await reserveStorage(
    env,
    project.user_id,
    sizeBytes - (existing?.size_bytes ?? 0),
    limitsFor(await loadEntitlement(env, project.user_id)).storageLimitBytes
  );
  if (reservation === null) {
    return jsonError(403, "STORAGE_LIMIT_REACHED", "This record would take the account past its storage allowance.");
  }
  try {
    if (!existing) {
      const id = crypto.randomUUID();
      try {
        await env.DB.prepare(
          "INSERT INTO project_records (id, project_id, collection, record_id, sealed, size_bytes, created_by_key_id, owner_app_user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        ).bind(id, project.id, collection, recordId, sealed, sizeBytes, auth.projectKeyType ? auth.keyId : null, auth.appUserId ?? null).run();
      } catch {
        return jsonError(409, "VERSION_CONFLICT", "The record changed since you pulled it.");
      }
    } else {
      const result = await env.DB.prepare(
        "UPDATE project_records SET sealed = ?, size_bytes = ?, version = version + 1, updated_at = datetime('now') WHERE id = ? AND version = ?"
      ).bind(sealed, sizeBytes, existing.id, existing.version).run();
      if ((result.meta.changes ?? 0) === 0) {
        return jsonError(409, "VERSION_CONFLICT", "The record changed since you pulled it.");
      }
    }
  } finally {
    await releaseStorage(env, reservation);
  }
  const row = await env.DB.prepare(
    "SELECT id, project_id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? AND collection = ? AND record_id = ?"
  ).bind(project.id, collection, recordId).first();
  await emitChangeEvent(env, auth, {
    projectId: project.id,
    type: existing ? "record.updated" : "record.created",
    collection,
    recordId,
    version: row?.version ?? (existing?.version ?? 0) + 1,
    sizeBytes
  });
  return json({ record: recordJson(row, false) }, existing ? 200 : 201);
}
__name(putRecord, "putRecord");
async function listRecords(request, env, params, auth) {
  const project = await loadRecordProject(request, env, params, auth, "records:read");
  if (project instanceof Response) return project;
  const collection = cleanRecordLabel(params.collection);
  if (!collection) return jsonError(400, "VALIDATION_FAILED", "Send a plain collection name.");
  const limitRaw = new URL(request.url).searchParams.get("limit");
  const limit = limitRaw === null ? 100 : Number.parseInt(limitRaw, 10);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return jsonError(400, "VALIDATION_FAILED", "Send limit from 1 to 100.");
  }
  const preset = await loadRulePreset(env, project.id);
  const denied = await enforceRecordRule(env, project, auth, "read", auth.appUserId);
  if (denied && preset !== "shared_workspace") return denied;
  const ownOnly = Boolean(auth.appUserId && preset !== "shared_workspace");
  const result = ownOnly ? await env.DB.prepare(
    "SELECT id, project_id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? AND collection = ? AND owner_app_user_id = ? ORDER BY created_at DESC LIMIT ?"
  ).bind(project.id, collection, auth.appUserId, limit).all() : await env.DB.prepare(
    "SELECT id, project_id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? AND collection = ? ORDER BY created_at DESC LIMIT ?"
  ).bind(project.id, collection, limit).all();
  return json({ records: (result.results ?? []).map((row) => recordJson(row)) });
}
__name(listRecords, "listRecords");
async function getRecord(request, env, params, auth) {
  const project = await loadRecordProject(request, env, params, auth, "records:read");
  if (project instanceof Response) return project;
  const collection = cleanRecordLabel(params.collection);
  const recordId = cleanRecordLabel(params.recordId);
  const row = collection && recordId ? await env.DB.prepare(
    "SELECT id, project_id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? AND collection = ? AND record_id = ?"
  ).bind(project.id, collection, recordId).first() : null;
  if (!row) return jsonError(404, "NOT_FOUND", "That record does not exist.");
  const denied = await enforceRecordRule(env, project, auth, "read", row.owner_app_user_id);
  if (denied) {
    return auth.appUserId ? jsonError(404, "NOT_FOUND", "That record does not exist.") : denied;
  }
  return json({ record: recordJson(row) });
}
__name(getRecord, "getRecord");
async function deleteRecord(request, env, params, auth) {
  const project = await loadRecordProject(request, env, params, auth, "records:delete", true);
  if (project instanceof Response) return project;
  const collection = cleanRecordLabel(params.collection);
  const recordId = cleanRecordLabel(params.recordId);
  if (!collection || !recordId) return jsonError(400, "VALIDATION_FAILED", "Send plain collection and record ids.");
  const existing = await env.DB.prepare(
    "SELECT id, project_id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? AND collection = ? AND record_id = ?"
  ).bind(project.id, collection, recordId).first();
  if (!existing) return jsonError(404, "NOT_FOUND", "That record does not exist.");
  const denied = await enforceRecordRule(env, project, auth, "delete", existing.owner_app_user_id);
  if (denied) {
    return auth.appUserId ? jsonError(404, "NOT_FOUND", "That record does not exist.") : denied;
  }
  const result = await env.DB.prepare(
    "DELETE FROM project_records WHERE project_id = ? AND collection = ? AND record_id = ?"
  ).bind(project.id, collection, recordId).run();
  if ((result.meta.changes ?? 0) === 0) return jsonError(404, "NOT_FOUND", "That record does not exist.");
  await audit(env, project.id, auth.userId, "record.delete", null, collection);
  await emitChangeEvent(env, auth, {
    projectId: project.id,
    type: "record.deleted",
    collection,
    recordId,
    version: existing.version,
    sizeBytes: existing.size_bytes
  });
  return json({ record: { id: recordId, collection, deleted: true } });
}
__name(deleteRecord, "deleteRecord");
var APP_USER_COLUMNS = "id, project_id, email, display_name, role, password_hash, status, is_anonymous, external_id, source, auth_provider, created_at, updated_at, last_login_at";
function appUserJson(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    email: row.email,
    displayName: row.display_name ?? null,
    status: row.status,
    role: row.role ?? "user",
    provider: appUserProvider(row),
    isAnonymous: Boolean(row.is_anonymous),
    externalId: row.external_id,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at
  };
}
__name(appUserJson, "appUserJson");
function appUserAdminJson(row) {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name ?? null,
    status: row.status,
    role: row.role ?? "user",
    provider: appUserProvider(row),
    isAnonymous: Boolean(row.is_anonymous),
    activeSessions: Number(row.active_sessions ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at
  };
}
__name(appUserAdminJson, "appUserAdminJson");
async function logAppAuthEvent(env, projectId, appUserId, event, provider = null, detail = null) {
  await env.DB.prepare(
    "INSERT INTO app_auth_events (id, project_id, app_user_id, event, provider, detail) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), projectId, appUserId, event, provider, detail).run().catch(() => {
  });
}
__name(logAppAuthEvent, "logAppAuthEvent");
async function loadAppUser(env, projectId, appUserId) {
  return env.DB.prepare(
    `SELECT ${APP_USER_COLUMNS} FROM app_users WHERE id = ? AND project_id = ?`
  ).bind(appUserId, projectId).first();
}
__name(loadAppUser, "loadAppUser");
async function issueAppSession(env, projectId, appUserId) {
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const token = `rzb_app_${bytesToHex(rawBytes)}`;
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1e3).toISOString();
  await env.DB.prepare(
    "INSERT INTO app_sessions (id, project_id, app_user_id, token_hash, expires_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(
    crypto.randomUUID(),
    projectId,
    appUserId,
    await hashApiKey(token),
    expiresAt
  ).run();
  await env.DB.prepare(
    "UPDATE app_users SET last_login_at = datetime('now'), updated_at = datetime('now') WHERE id = ?"
  ).bind(appUserId).run().catch(() => {
  });
  return { token, expiresAt };
}
__name(issueAppSession, "issueAppSession");
async function requireProjectKeyProject(request, env, params, auth) {
  if (!auth.projectKeyType || auth.projectId !== params.id) {
    return jsonError(
      403,
      "FORBIDDEN",
      "Use a publishable key in a browser or a secret key on a server for app auth."
    );
  }
  if (await bucketRateLimited(request, env, `app-auth:${auth.keyId}`, 60)) {
    return jsonError(429, "RATE_LIMITED", "Too many app auth calls. Wait a minute and try again.");
  }
  const project = await loadProject(env, auth.userId, params.id);
  return project ?? jsonError(404, "NOT_FOUND", "That project does not exist.");
}
__name(requireProjectKeyProject, "requireProjectKeyProject");
async function appAuthSignup(request, env, params, auth) {
  const project = await requireProjectKeyProject(request, env, params, auth);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const email = body ? cleanAppEmail(body.email) : null;
  const password = body ? cleanAppPassword(body.password) : null;
  if (!email || !password) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a valid email and a password of 10 to 128 characters."
    );
  }
  const existing = await env.DB.prepare(
    "SELECT id FROM app_users WHERE project_id = ? AND email = ?"
  ).bind(project.id, email).first();
  if (existing) {
    return jsonError(409, "ACCOUNT_EXISTS", "That app account already exists. Sign in instead.");
  }
  const id = crypto.randomUUID();
  const displayName = cleanDisplayName(body?.displayName ?? body?.name);
  await env.DB.prepare(
    "INSERT INTO app_users (id, project_id, email, display_name, password_hash, status, is_anonymous) VALUES (?, ?, ?, ?, ?, 'active', 0)"
  ).bind(id, project.id, email, displayName, await hashPassword(password)).run();
  const user = await loadAppUser(env, project.id, id);
  const session = await issueAppSession(env, project.id, id);
  await audit(env, project.id, project.user_id, "app_user.signup", null, id);
  await logAppAuthEvent(env, project.id, id, "signup", "email");
  return json({ user: appUserJson(user), session }, 201);
}
__name(appAuthSignup, "appAuthSignup");
async function appAuthLogin(request, env, params, auth) {
  const project = await requireProjectKeyProject(request, env, params, auth);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const email = body ? cleanAppEmail(body.email) : null;
  const password = body && typeof body.password === "string" ? body.password : null;
  if (!email || !password) {
    return jsonError(400, "VALIDATION_FAILED", "Send email and password.");
  }
  if (await bucketRateLimited(request, env, "app-auth:login:ip", 30, 900) || await bucketRateLimited(
    request,
    env,
    "app-auth:login:email",
    10,
    900,
    `${project.id}:${email}`
  )) {
    return jsonError(429, "RATE_LIMITED", "Too many sign in attempts. Wait a few minutes and try again.");
  }
  const user = await env.DB.prepare(
    `SELECT ${APP_USER_COLUMNS} FROM app_users WHERE project_id = ? AND email = ?`
  ).bind(project.id, email).first();
  const matches = await verifyPassword(
    password,
    user?.password_hash ?? DUMMY_PASSWORD_HASH
  );
  if (!user || user.status !== "active" || !user.password_hash || !matches) {
    await logAppAuthEvent(env, project.id, user?.id ?? null, "login_failed", "email");
    return jsonError(401, "INVALID_CREDENTIALS", "Email or password is not correct.");
  }
  const session = await issueAppSession(env, project.id, user.id);
  await logAppAuthEvent(env, project.id, user.id, "login", "email");
  return json({ user: appUserJson(user), session });
}
__name(appAuthLogin, "appAuthLogin");
async function appAuthAnonymous(request, env, params, auth) {
  const project = await requireProjectKeyProject(request, env, params, auth);
  if (project instanceof Response) return project;
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO app_users (id, project_id, email, password_hash, status, is_anonymous) VALUES (?, ?, NULL, NULL, 'active', 1)"
  ).bind(id, project.id).run();
  const user = await loadAppUser(env, project.id, id);
  const session = await issueAppSession(env, project.id, id);
  await audit(env, project.id, project.user_id, "app_user.anonymous", null, id);
  await logAppAuthEvent(env, project.id, id, "anonymous", "anonymous");
  return json({ user: appUserJson(user), session }, 201);
}
__name(appAuthAnonymous, "appAuthAnonymous");
async function appAuthUpgrade(request, env, params, auth) {
  if (!auth.appUserId || auth.projectId !== params.id) return forbidden();
  const user = await loadAppUser(env, params.id, auth.appUserId);
  if (!user || !user.is_anonymous) {
    return jsonError(409, "UPGRADE_NOT_AVAILABLE", "Only an anonymous app user can upgrade.");
  }
  const body = await readJsonBody(request);
  const email = body ? cleanAppEmail(body.email) : null;
  const password = body ? cleanAppPassword(body.password) : null;
  if (!email || !password) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a valid email and a password of 10 to 128 characters."
    );
  }
  const existing = await env.DB.prepare(
    "SELECT id FROM app_users WHERE project_id = ? AND email = ? AND id != ?"
  ).bind(params.id, email, user.id).first();
  if (existing) {
    return jsonError(409, "ACCOUNT_EXISTS", "That app account already exists. Sign in instead.");
  }
  await env.DB.prepare(
    "UPDATE app_users SET email = ?, display_name = COALESCE(?, display_name), password_hash = ?, is_anonymous = 0, updated_at = datetime('now') WHERE id = ? AND project_id = ?"
  ).bind(email, cleanDisplayName(body?.displayName ?? body?.name), await hashPassword(password), user.id, params.id).run();
  const upgraded = await loadAppUser(env, params.id, user.id);
  await audit(env, params.id, auth.userId, "app_user.upgrade", null, user.id);
  await logAppAuthEvent(env, params.id, user.id, "upgrade", "email");
  return json({ user: appUserJson(upgraded) });
}
__name(appAuthUpgrade, "appAuthUpgrade");
async function appAuthMe(_request, env, params, auth) {
  if (!auth.appUserId || auth.projectId !== params.id) return forbidden();
  const user = await loadAppUser(env, params.id, auth.appUserId);
  if (!user) return jsonError(404, "NOT_FOUND", "That app user does not exist.");
  return json({ user: appUserJson(user) });
}
__name(appAuthMe, "appAuthMe");
async function appAuthLogout(_request, env, params, auth) {
  if (!auth.appSessionId || auth.projectId !== params.id) return forbidden();
  await env.DB.prepare(
    "UPDATE app_sessions SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL"
  ).bind(auth.appSessionId).run();
  await logAppAuthEvent(env, params.id, auth.appUserId ?? null, "logout");
  return json({ ok: true });
}
__name(appAuthLogout, "appAuthLogout");
async function appAuthPasswordReset(request, env, params, auth) {
  const project = await requireProjectKeyProject(request, env, params, auth);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const token = body && typeof body.token === "string" ? body.token : null;
  const password = body ? cleanAppPassword(body.password) : null;
  if (!token || !password) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send the reset token and a password of 10 to 128 characters."
    );
  }
  const row = await env.DB.prepare(
    "SELECT id, app_user_id FROM app_auth_tokens WHERE project_id = ? AND purpose = 'reset' AND token_hash = ? AND used_at IS NULL AND datetime(expires_at) > datetime('now')"
  ).bind(project.id, await hashApiKey(token)).first();
  if (!row) {
    return jsonError(401, "INVALID_TOKEN", "That reset token is not active.");
  }
  const claimed = await env.DB.prepare(
    "UPDATE app_auth_tokens SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL"
  ).bind(row.id).run();
  if ((claimed.meta.changes ?? 0) === 0) {
    return jsonError(401, "INVALID_TOKEN", "That reset token is not active.");
  }
  await env.DB.prepare(
    "UPDATE app_users SET password_hash = ?, status = 'active', is_anonymous = 0, updated_at = datetime('now') WHERE id = ? AND project_id = ?"
  ).bind(await hashPassword(password), row.app_user_id, project.id).run();
  await env.DB.prepare(
    "UPDATE app_sessions SET revoked_at = datetime('now') WHERE app_user_id = ? AND revoked_at IS NULL"
  ).bind(row.app_user_id).run();
  const user = await loadAppUser(env, project.id, row.app_user_id);
  const session = await issueAppSession(env, project.id, row.app_user_id);
  await audit(env, project.id, project.user_id, "app_user.password_reset", null, row.app_user_id);
  await logAppAuthEvent(env, project.id, row.app_user_id, "password_reset", "email");
  return json({ user: appUserJson(user), session });
}
__name(appAuthPasswordReset, "appAuthPasswordReset");
async function requireProjectManager(env, params, auth, allowSecret = false) {
  if (auth.appUserId) return forbidden();
  if (auth.projectKeyType) {
    if (!allowSecret || auth.projectKeyType !== "secret" || auth.projectId !== params.id) {
      return forbidden();
    }
  }
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!auth.projectKeyType && !roleAllows(project.role ?? null, "manage")) {
    return forbidden();
  }
  return project;
}
__name(requireProjectManager, "requireProjectManager");
function appUserFilters(request) {
  const url = new URL(request.url);
  const limitRaw = Number(url.searchParams.get("limit") ?? 50);
  const offsetRaw = Number(url.searchParams.get("offset") ?? 0);
  return {
    q: (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 160),
    status: cleanAppUserStatusFilter(url.searchParams.get("status")),
    provider: cleanProviderFilter(url.searchParams.get("provider")),
    role: cleanAppUserRole(url.searchParams.get("role")),
    limit: Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.floor(limitRaw))) : 50,
    offset: Number.isFinite(offsetRaw) ? Math.min(1e5, Math.max(0, Math.floor(offsetRaw))) : 0
  };
}
__name(appUserFilters, "appUserFilters");
function appUserWhere(projectId, filters) {
  const clauses = ["u.project_id = ?"];
  const binds = [projectId];
  if (filters.q) {
    clauses.push(
      "(lower(COALESCE(u.email, '')) LIKE ? OR lower(COALESCE(u.display_name, '')) LIKE ? OR lower(u.id) LIKE ?)"
    );
    const like = `%${filters.q.replace(/[%_\\]/g, "\\$&")}%`;
    binds.push(like, like, like);
  }
  if (filters.status) {
    clauses.push("u.status = ?");
    binds.push(filters.status);
  }
  if (filters.role) {
    clauses.push("COALESCE(u.role, 'user') = ?");
    binds.push(filters.role);
  }
  if (filters.provider === "email") {
    clauses.push(
      "u.auth_provider IS NULL AND u.source IS NULL AND u.is_anonymous = 0"
    );
  } else if (filters.provider === "anonymous") {
    clauses.push("u.is_anonymous = 1");
  } else if (filters.provider) {
    clauses.push("(u.auth_provider = ? OR u.source = ?)");
    binds.push(filters.provider, filters.provider);
  }
  return { sql: clauses.join(" AND "), binds };
}
__name(appUserWhere, "appUserWhere");
async function appUserSummary(env, projectId) {
  const row = await env.DB.prepare(
    `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
       SUM(CASE WHEN status = 'disabled' THEN 1 ELSE 0 END) AS disabled,
       SUM(CASE WHEN status = 'invited' THEN 1 ELSE 0 END) AS invited,
       SUM(CASE WHEN is_anonymous = 1 THEN 1 ELSE 0 END) AS anonymous,
       SUM(CASE WHEN created_at >= datetime('now', '-7 days') THEN 1 ELSE 0 END) AS new7d
     FROM app_users WHERE project_id = ?`
  ).bind(projectId).first().catch(() => null);
  const sessions = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM app_sessions WHERE project_id = ? AND revoked_at IS NULL AND datetime(expires_at) > datetime('now')"
  ).bind(projectId).first().catch(() => null);
  return {
    total: Number(row?.total ?? 0),
    active: Number(row?.active ?? 0),
    disabled: Number(row?.disabled ?? 0),
    invited: Number(row?.invited ?? 0),
    anonymous: Number(row?.anonymous ?? 0),
    new7d: Number(row?.new7d ?? 0),
    activeSessions: Number(sessions?.n ?? 0)
  };
}
__name(appUserSummary, "appUserSummary");
async function listAppUsers(request, env, params, auth) {
  const project = await requireProjectManager(env, params, auth);
  if (project instanceof Response) return project;
  const filters = appUserFilters(request);
  const where = appUserWhere(project.id, filters);
  const totalRow = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM app_users u WHERE ${where.sql}`
  ).bind(...where.binds).first();
  const result = await env.DB.prepare(
    `SELECT u.id, u.project_id, u.email, u.display_name, u.role, u.password_hash,
            u.status, u.is_anonymous, u.external_id, u.source, u.auth_provider,
            u.created_at, u.updated_at, u.last_login_at,
            (SELECT COUNT(*) FROM app_sessions s
              WHERE s.app_user_id = u.id AND s.revoked_at IS NULL
                AND datetime(s.expires_at) > datetime('now')) AS active_sessions
     FROM app_users u WHERE ${where.sql}
     ORDER BY u.created_at DESC, u.id DESC LIMIT ? OFFSET ?`
  ).bind(...where.binds, filters.limit, filters.offset).all();
  return json({
    users: (result.results ?? []).map(appUserAdminJson),
    total: Number(totalRow?.n ?? 0),
    limit: filters.limit,
    offset: filters.offset,
    summary: await appUserSummary(env, project.id)
  });
}
__name(listAppUsers, "listAppUsers");
async function exportAppUsers(request, env, params, auth) {
  const project = await requireProjectManager(env, params, auth);
  if (project instanceof Response) return project;
  const filters = appUserFilters(request);
  const where = appUserWhere(project.id, filters);
  const result = await env.DB.prepare(
    `SELECT u.id, u.project_id, u.email, u.display_name, u.role, u.password_hash,
            u.status, u.is_anonymous, u.external_id, u.source, u.auth_provider,
            u.created_at, u.updated_at, u.last_login_at,
            (SELECT COUNT(*) FROM app_sessions s
              WHERE s.app_user_id = u.id AND s.revoked_at IS NULL
                AND datetime(s.expires_at) > datetime('now')) AS active_sessions
     FROM app_users u WHERE ${where.sql}
     ORDER BY u.created_at DESC, u.id DESC LIMIT 10000`
  ).bind(...where.binds).all();
  const rows = result.results ?? [];
  const header = [
    "id",
    "email",
    "display_name",
    "status",
    "role",
    "provider",
    "is_anonymous",
    "active_sessions",
    "created_at",
    "updated_at",
    "last_login_at"
  ];
  const lines = [header.map(csvCell).join(",")];
  for (const row of rows) {
    const user = appUserAdminJson(row);
    lines.push(
      [
        user.id,
        user.email,
        user.displayName,
        user.status,
        user.role,
        user.provider,
        user.isAnonymous ? 1 : 0,
        user.activeSessions,
        user.createdAt,
        user.updatedAt,
        user.lastLoginAt
      ].map(csvCell).join(",")
    );
  }
  await audit(
    env,
    project.id,
    auth.userId,
    "app_user.export",
    null,
    `csv:${rows.length}`
  );
  await logAppAuthEvent(
    env,
    project.id,
    null,
    "export",
    null,
    `csv:${rows.length}`
  );
  return new Response(lines.join("\n") + "\n", {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "cache-control": "no-store",
      "content-disposition": `attachment; filename="${project.name.replace(/[^A-Za-z0-9._-]+/g, "_")}-app-users.csv"`,
      "x-content-type-options": "nosniff"
    }
  });
}
__name(exportAppUsers, "exportAppUsers");
async function listAppAuthEvents(request, env, params, auth) {
  const project = await requireProjectManager(env, params, auth);
  if (project instanceof Response) return project;
  const url = new URL(request.url);
  const limitRaw = Number(url.searchParams.get("limit") ?? 50);
  const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.floor(limitRaw))) : 50;
  const result = await env.DB.prepare(
    `SELECT e.id, e.app_user_id, u.email, e.event, e.provider, e.detail, e.created_at
     FROM app_auth_events e
     LEFT JOIN app_users u ON u.id = e.app_user_id AND u.project_id = e.project_id
     WHERE e.project_id = ?
     ORDER BY e.created_at DESC, e.id DESC LIMIT ?`
  ).bind(project.id, limit).all().catch(() => ({ results: [] }));
  return json({
    events: (result.results ?? []).map((row) => ({
      id: row.id,
      appUserId: row.app_user_id,
      email: row.email ?? null,
      event: row.event,
      provider: row.provider ?? null,
      detail: row.detail ?? null,
      createdAt: row.created_at
    }))
  });
}
__name(listAppAuthEvents, "listAppAuthEvents");
async function updateAppUser(request, env, params, auth) {
  const project = await requireProjectManager(env, params, auth);
  if (project instanceof Response) return project;
  const user = await loadAppUser(env, project.id, params.userId);
  if (!user) return jsonError(404, "NOT_FOUND", "That app user does not exist.");
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "VALIDATION_FAILED", "Send displayName or role.");
  const hasName = "displayName" in body || "name" in body;
  const hasRole = "role" in body;
  if (!hasName && !hasRole) {
    return jsonError(400, "VALIDATION_FAILED", "Send displayName or role.");
  }
  const displayName = hasName ? cleanDisplayName(body.displayName ?? body.name) : user.display_name;
  if (hasName && body.displayName !== null && body.name !== null && !displayName) {
    return jsonError(400, "VALIDATION_FAILED", "Display name must be 1 to 120 plain characters.");
  }
  const role = hasRole ? cleanAppUserRole(body.role) : user.role ?? "user";
  if (!role) {
    return jsonError(400, "VALIDATION_FAILED", "Role must be user, admin, moderator or support.");
  }
  await env.DB.prepare(
    "UPDATE app_users SET display_name = ?, role = ?, updated_at = datetime('now') WHERE id = ? AND project_id = ?"
  ).bind(displayName, role, user.id, project.id).run();
  await audit(env, project.id, auth.userId, "app_user.update", null, user.id);
  await logAppAuthEvent(env, project.id, user.id, "updated", null, role);
  const updated = await loadAppUser(env, project.id, user.id);
  return json({ user: appUserAdminJson(updated) });
}
__name(updateAppUser, "updateAppUser");
async function projectHealth(_request, env, params, auth) {
  if (auth.appUserId || auth.projectKeyType) return forbidden();
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const one = /* @__PURE__ */ __name(async (sql, binds) => env.DB.prepare(sql).bind(...binds).first().catch(() => null), "one");
  const [
    records,
    objects,
    packs,
    keys,
    webhooks,
    deliveries,
    domains,
    billing,
    auditRows,
    authRows
  ] = await Promise.all([
    one(
      "SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS bytes FROM project_records WHERE project_id = ?",
      [project.id]
    ),
    one(
      "SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS bytes FROM storage_objects WHERE project_id = ?",
      [project.id]
    ),
    one(
      "SELECT COUNT(*) AS n, MAX(created_at) AS latest FROM change_packs WHERE project_id = ?",
      [project.id]
    ),
    one(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN revoked_at IS NULL THEN 1 ELSE 0 END) AS active,
              MAX(last_used_at) AS last_used
       FROM project_keys WHERE project_id = ?`,
      [project.id]
    ),
    one(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) AS enabled,
              MAX(last_attempt_at) AS last_attempt,
              MAX(last_success_at) AS last_success
       FROM project_webhooks WHERE project_id = ?`,
      [project.id]
    ),
    one(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failures
       FROM webhook_deliveries
       WHERE project_id = ? AND created_at >= datetime('now', '-7 days')`,
      [project.id]
    ),
    one(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN expires_at IS NOT NULL
                        AND datetime(expires_at) <= datetime('now', '+30 days')
                       THEN 1 ELSE 0 END) AS expiring,
              MIN(expires_at) AS next_expiry
       FROM domains WHERE user_id = ?`,
      [project.user_id]
    ),
    one(
      "SELECT plan_code, status, current_period_end FROM billing_entitlements WHERE user_id = ?",
      [project.user_id]
    ),
    env.DB.prepare(
      "SELECT action, detail, created_at FROM audit_events WHERE project_id = ? ORDER BY created_at DESC LIMIT 10"
    ).bind(project.id).all().catch(() => ({ results: [] })),
    env.DB.prepare(
      `SELECT e.id, e.app_user_id, u.email, e.event, e.provider, e.detail, e.created_at
       FROM app_auth_events e
       LEFT JOIN app_users u ON u.id = e.app_user_id AND u.project_id = e.project_id
       WHERE e.project_id = ? ORDER BY e.created_at DESC, e.id DESC LIMIT 10`
    ).bind(project.id).all().catch(() => ({ results: [] }))
  ]);
  return json({
    project: {
      id: project.id,
      name: project.name,
      role: project.role ?? null,
      sizeBytes: project.size_bytes,
      version: project.version,
      updatedAt: project.updated_at
    },
    users: await appUserSummary(env, project.id),
    usage: {
      records: Number(records?.n ?? 0),
      recordBytes: Number(records?.bytes ?? 0),
      objects: Number(objects?.n ?? 0),
      objectBytes: Number(objects?.bytes ?? 0),
      packs: Number(packs?.n ?? 0),
      latestPackAt: packs?.latest ?? null
    },
    keys: {
      total: Number(keys?.total ?? 0),
      active: Number(keys?.active ?? 0),
      lastUsedAt: keys?.last_used ?? null
    },
    webhooks: {
      total: Number(webhooks?.total ?? 0),
      enabled: Number(webhooks?.enabled ?? 0),
      deliveries7d: Number(deliveries?.total ?? 0),
      failures7d: Number(deliveries?.failures ?? 0),
      lastAttemptAt: webhooks?.last_attempt ?? null,
      lastSuccessAt: webhooks?.last_success ?? null
    },
    domains: {
      total: Number(domains?.total ?? 0),
      expiring30d: Number(domains?.expiring ?? 0),
      nextExpiryAt: domains?.next_expiry ?? null
    },
    billing: billing ? {
      planCode: billing.plan_code,
      status: billing.status,
      currentPeriodEnd: billing.current_period_end ?? null
    } : null,
    backups: {
      latestPackAt: packs?.latest ?? null,
      packCount: Number(packs?.n ?? 0),
      projectUpdatedAt: project.updated_at,
      version: project.version
    },
    audit: (auditRows.results ?? []).map((row) => ({
      action: row.action,
      detail: row.detail ?? null,
      createdAt: row.created_at
    })),
    authEvents: (authRows.results ?? []).map((row) => ({
      id: row.id,
      appUserId: row.app_user_id,
      email: row.email ?? null,
      event: row.event,
      provider: row.provider ?? null,
      detail: row.detail ?? null,
      createdAt: row.created_at
    }))
  });
}
__name(projectHealth, "projectHealth");
async function setAppUserStatus(env, params, auth, status) {
  const project = await requireProjectManager(env, params, auth);
  if (project instanceof Response) return project;
  const user = await loadAppUser(env, project.id, params.userId);
  if (!user) return jsonError(404, "NOT_FOUND", "That app user does not exist.");
  await env.DB.prepare(
    "UPDATE app_users SET status = ?, updated_at = datetime('now') WHERE id = ? AND project_id = ?"
  ).bind(status, user.id, project.id).run();
  if (status === "disabled") {
    await env.DB.prepare(
      "UPDATE app_sessions SET revoked_at = datetime('now') WHERE app_user_id = ? AND revoked_at IS NULL"
    ).bind(user.id).run();
  }
  await audit(env, project.id, auth.userId, `app_user.${status}`, null, user.id);
  await logAppAuthEvent(env, project.id, user.id, status === "disabled" ? "disabled" : "enabled");
  const updated = await loadAppUser(env, project.id, user.id);
  return json({ user: appUserJson(updated) });
}
__name(setAppUserStatus, "setAppUserStatus");
async function disableAppUser(_request, env, params, auth) {
  return setAppUserStatus(env, params, auth, "disabled");
}
__name(disableAppUser, "disableAppUser");
async function enableAppUser(_request, env, params, auth) {
  return setAppUserStatus(env, params, auth, "active");
}
__name(enableAppUser, "enableAppUser");
async function deleteAppUser(_request, env, params, auth) {
  const project = await requireProjectManager(env, params, auth);
  if (project instanceof Response) return project;
  const user = await loadAppUser(env, project.id, params.userId);
  if (!user) return jsonError(404, "NOT_FOUND", "That app user does not exist.");
  await env.DB.prepare("DELETE FROM app_sessions WHERE app_user_id = ?").bind(user.id).run();
  await env.DB.prepare("DELETE FROM app_auth_tokens WHERE app_user_id = ?").bind(user.id).run();
  await env.DB.prepare(
    "UPDATE app_auth_events SET app_user_id = NULL WHERE app_user_id = ?"
  ).bind(user.id).run().catch(() => {
  });
  await env.DB.prepare(
    "UPDATE project_records SET owner_app_user_id = NULL WHERE owner_app_user_id = ?"
  ).bind(user.id).run().catch(() => {
  });
  await env.DB.prepare("DELETE FROM app_users WHERE id = ? AND project_id = ?").bind(user.id, project.id).run();
  await audit(env, project.id, auth.userId, "app_user.delete", null, user.id);
  await logAppAuthEvent(env, project.id, null, "deleted", null, user.id);
  return json({ user: { id: user.id, deleted: true } });
}
__name(deleteAppUser, "deleteAppUser");
async function revokeAppUserSessions(_request, env, params, auth) {
  const project = await requireProjectManager(env, params, auth);
  if (project instanceof Response) return project;
  const user = await loadAppUser(env, project.id, params.userId);
  if (!user) return jsonError(404, "NOT_FOUND", "That app user does not exist.");
  await env.DB.prepare(
    "UPDATE app_sessions SET revoked_at = datetime('now') WHERE app_user_id = ? AND revoked_at IS NULL"
  ).bind(user.id).run();
  await audit(env, project.id, auth.userId, "app_user.revoke_sessions", null, user.id);
  await logAppAuthEvent(env, project.id, user.id, "sessions_revoked");
  return json({ ok: true });
}
__name(revokeAppUserSessions, "revokeAppUserSessions");
async function createAppUserResetToken(_request, env, params, auth) {
  const project = await requireProjectManager(env, params, auth, true);
  if (project instanceof Response) return project;
  const user = await loadAppUser(env, project.id, params.userId);
  if (!user || !user.email) {
    return jsonError(404, "NOT_FOUND", "That app user does not exist.");
  }
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const token = `rzb_reset_${bytesToHex(rawBytes)}`;
  const expiresAt = new Date(Date.now() + 60 * 60 * 1e3).toISOString();
  await env.DB.prepare(
    "INSERT INTO app_auth_tokens (id, project_id, app_user_id, purpose, token_hash, expires_at) VALUES (?, ?, ?, 'reset', ?, ?)"
  ).bind(
    crypto.randomUUID(),
    project.id,
    user.id,
    await hashApiKey(token),
    expiresAt
  ).run();
  await audit(env, project.id, auth.userId, "app_user.reset_token", null, user.id);
  return json({ token, expiresAt }, 201);
}
__name(createAppUserResetToken, "createAppUserResetToken");
async function importAppUsers(request, env, params, auth) {
  const project = await requireProjectManager(env, params, auth, true);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const source = body ? cleanMigrationSource(body.source) : null;
  const users = body && Array.isArray(body.users) ? body.users : null;
  if (!source || !users || users.length === 0 || users.length > 500) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send source supabase, firebase or generic with 1 to 500 users."
    );
  }
  const mapping = [];
  let created = 0;
  let existingCount = 0;
  for (const item of users) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return jsonError(400, "VALIDATION_FAILED", "Each imported user must be an object.");
    }
    const row = item;
    const externalId = cleanExternalId(row.externalId ?? row.id);
    const email = cleanAppEmail(row.email);
    if (!externalId || !email) {
      return jsonError(
        400,
        "VALIDATION_FAILED",
        "Each imported user needs an external id and a valid email."
      );
    }
    let user = await env.DB.prepare(
      `SELECT ${APP_USER_COLUMNS} FROM app_users WHERE project_id = ? AND source = ? AND external_id = ?`
    ).bind(project.id, source, externalId).first();
    if (!user) {
      user = await env.DB.prepare(
        `SELECT ${APP_USER_COLUMNS} FROM app_users WHERE project_id = ? AND email = ?`
      ).bind(project.id, email).first();
    }
    if (user) {
      existingCount += 1;
    } else {
      const id = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO app_users (id, project_id, email, display_name, role, password_hash, status, is_anonymous, external_id, source) VALUES (?, ?, ?, ?, ?, NULL, 'invited', 0, ?, ?)"
      ).bind(
        id,
        project.id,
        email,
        cleanDisplayName(row.displayName ?? row.name),
        cleanAppUserRole(row.role) ?? "user",
        externalId,
        source
      ).run();
      user = await loadAppUser(env, project.id, id);
      created += 1;
    }
    mapping.push({
      externalId,
      appUserId: user.id,
      email,
      status: user.status
    });
  }
  await audit(
    env,
    project.id,
    auth.userId,
    "app_user.import",
    null,
    `${source}:${created}:${existingCount}`
  );
  return json({ mapping, created, existing: existingCount });
}
__name(importAppUsers, "importAppUsers");
async function getProjectRules(_request, env, params, auth) {
  if (auth.appUserId || auth.projectKeyType) return forbidden();
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  return json({
    preset: await loadRulePreset(env, project.id),
    presets: RULE_PRESETS
  });
}
__name(getProjectRules, "getProjectRules");
async function putProjectRules(request, env, params, auth) {
  const project = await requireProjectManager(env, params, auth);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const preset = body ? cleanRulePreset(body.preset) : null;
  if (!preset) {
    return jsonError(400, "VALIDATION_FAILED", "Send a known rule preset.");
  }
  await env.DB.prepare(
    "INSERT INTO project_rule_presets (project_id, preset, updated_by) VALUES (?, ?, ?) ON CONFLICT (project_id) DO UPDATE SET preset = excluded.preset, updated_by = excluded.updated_by, updated_at = datetime('now')"
  ).bind(project.id, preset, auth.userId).run();
  await audit(env, project.id, auth.userId, "rules.update", null, preset);
  return json({ preset, presets: RULE_PRESETS });
}
__name(putProjectRules, "putProjectRules");
async function simulateProjectRules(request, env, params, auth) {
  if (auth.appUserId || auth.projectKeyType) return forbidden();
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const body = await readJsonBody(request);
  const preset = body?.preset === void 0 ? await loadRulePreset(env, project.id) : cleanRulePreset(body.preset);
  const actor = body ? cleanRuleActor(body.actor) : null;
  const action = body ? cleanRuleAction(body.action) : null;
  if (!preset || !actor || !action) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send preset, actor and action from the rule simulator lists."
    );
  }
  const decision = decideRule({
    preset,
    actor,
    action,
    ownsRecord: body?.ownsRecord === true
  });
  return json({ preset, actor, action, ...decision });
}
__name(simulateProjectRules, "simulateProjectRules");
async function listCollections(_request, env, params, auth) {
  if (auth.appUserId || auth.projectKeyType) return forbidden();
  if (auth.machineKeyId && !(auth.machineProjectIds ?? []).includes(params.id)) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const result = await env.DB.prepare(
    "SELECT collection AS name, COUNT(*) AS record_count, COALESCE(SUM(size_bytes), 0) AS size_bytes, MAX(updated_at) AS updated_at FROM project_records WHERE project_id = ? GROUP BY collection ORDER BY collection ASC"
  ).bind(project.id).all();
  return json({
    collections: (result.results ?? []).map((row) => ({
      name: row.name,
      recordCount: row.record_count,
      sizeBytes: row.size_bytes,
      updatedAt: row.updated_at
    }))
  });
}
__name(listCollections, "listCollections");
async function editorAudit(request, env, params, auth) {
  if (auth.appUserId || auth.projectKeyType) return forbidden();
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const body = await readJsonBody(request);
  const collection = body ? cleanRecordLabel(body.collection) : null;
  const action = body && typeof body.action === "string" ? body.action : null;
  const resultCount = body?.resultCount;
  if (!collection || !["query", "insert", "delete", "export", "import"].includes(action ?? "") || !Number.isInteger(resultCount) || resultCount < 0 || resultCount > 1e5) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send collection, editor action and result count. Record content never belongs in audit detail."
    );
  }
  await audit(
    env,
    project.id,
    auth.userId,
    `editor.${action}`,
    null,
    `${collection}:${resultCount}`
  );
  return json({ ok: true });
}
__name(editorAudit, "editorAudit");
function savedQueryJson(row) {
  return {
    id: row.id,
    name: row.name,
    query: row.query,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}
__name(savedQueryJson, "savedQueryJson");
async function listSavedQueries(_request, env, params, auth) {
  if (auth.appUserId || auth.projectKeyType) return forbidden();
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const result = await env.DB.prepare(
    "SELECT id, name, query, created_at, updated_at FROM editor_saved_queries WHERE project_id = ? AND user_id = ? ORDER BY updated_at DESC LIMIT 100"
  ).bind(project.id, auth.userId).all();
  return json({ queries: (result.results ?? []).map(savedQueryJson) });
}
__name(listSavedQueries, "listSavedQueries");
async function createSavedQuery(request, env, params, auth) {
  if (auth.appUserId || auth.projectKeyType) return forbidden();
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 80) : null;
  const query = body && typeof body.query === "string" ? body.query.trim() : null;
  if (!name || !query || query.length > 4e3) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a saved query name and query text up to 4000 characters."
    );
  }
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO editor_saved_queries (id, user_id, project_id, name, query) VALUES (?, ?, ?, ?, ?)"
  ).bind(id, auth.userId, project.id, name, query).run();
  const row = await env.DB.prepare(
    "SELECT id, name, query, created_at, updated_at FROM editor_saved_queries WHERE id = ?"
  ).bind(id).first();
  return json({ query: savedQueryJson(row) }, 201);
}
__name(createSavedQuery, "createSavedQuery");
async function deleteSavedQuery(_request, env, params, auth) {
  if (auth.appUserId || auth.projectKeyType) return forbidden();
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const result = await env.DB.prepare(
    "DELETE FROM editor_saved_queries WHERE id = ? AND project_id = ? AND user_id = ?"
  ).bind(params.queryId, project.id, auth.userId).run();
  if ((result.meta.changes ?? 0) === 0) {
    return jsonError(404, "NOT_FOUND", "That saved query does not exist.");
  }
  return json({ query: { id: params.queryId, deleted: true } });
}
__name(deleteSavedQuery, "deleteSavedQuery");
function userJson(row) {
  return {
    id: row.id,
    email: row.email,
    createdAt: row.created_at,
    emailVerified: Boolean(row.email_verified_at),
    emailVerifiedAt: row.email_verified_at ?? null,
    mustChangePassword: Boolean(row.must_change_password)
  };
}
__name(userJson, "userJson");
var VERIFY_TOKEN_TTL_MS = 24 * 60 * 60 * 1e3;
var RESET_TOKEN_TTL_MS = 60 * 60 * 1e3;
async function issueAuthToken(env, userId, purpose) {
  await env.DB.prepare(
    "UPDATE auth_tokens SET used_at = datetime('now') WHERE user_id = ? AND purpose = ? AND used_at IS NULL"
  ).bind(userId, purpose).run();
  const raw = new Uint8Array(32);
  crypto.getRandomValues(raw);
  const plain = (purpose === "verify" ? "rzb_verify_" : "rzb_reset_") + bytesToHex(raw);
  const ttl = purpose === "verify" ? VERIFY_TOKEN_TTL_MS : RESET_TOKEN_TTL_MS;
  await env.DB.prepare(
    "INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(
    crypto.randomUUID(),
    userId,
    purpose,
    await hashApiKey(plain),
    new Date(Date.now() + ttl).toISOString()
  ).run();
  return plain;
}
__name(issueAuthToken, "issueAuthToken");
async function sendAuthEmail(env, email, purpose, plainToken) {
  if (!env.RESEND_API_KEY) return false;
  const base = (env.APP_BASE_URL || "https://rizzbase.tech").replace(/\/+$/, "");
  const path = purpose === "verify" ? "verify" : "reset-password";
  const link = `${base}/${path}?token=${encodeURIComponent(plainToken)}`;
  const subject = purpose === "verify" ? "Verify your Rizzbase Cloud email" : "Reset your Rizzbase Cloud password";
  const lead = purpose === "verify" ? "Confirm this email address for your Rizzbase Cloud account. The link works once and expires in 24 hours." : "Choose a new password for your Rizzbase Cloud account. The link works once and expires in 1 hour. If you did not ask for this, ignore this email.";
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from: env.AUTH_EMAIL_FROM || "Rizzbase <hello@rizzbase.tech>",
        to: [email],
        subject,
        text: `${lead}

${link}

Rizzbase Cloud. Your database. Your device. Your keys.`
      })
    });
    return response.ok;
  } catch {
    return false;
  }
}
__name(sendAuthEmail, "sendAuthEmail");
async function consumeAuthToken(env, plain, purpose) {
  if (typeof plain !== "string" || plain.length < 20 || plain.length > 200) return null;
  const row = await env.DB.prepare(
    "SELECT id, user_id FROM auth_tokens WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND datetime(expires_at) > datetime('now')"
  ).bind(await hashApiKey(plain), purpose).first();
  if (!row) return null;
  const claimed = await env.DB.prepare(
    "UPDATE auth_tokens SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL"
  ).bind(row.id).run();
  if ((claimed.meta.changes ?? 0) === 0) return null;
  return row.user_id;
}
__name(consumeAuthToken, "consumeAuthToken");
function cleanEmail(value) {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length === 0 || email.length > 254) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}
__name(cleanEmail, "cleanEmail");
function cleanPassword(value) {
  if (typeof value !== "string") return null;
  if (value.length < PASSWORD_MIN_LENGTH || value.length > PASSWORD_MAX_LENGTH) {
    return null;
  }
  return value;
}
__name(cleanPassword, "cleanPassword");
function isUniqueViolation(error) {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}
__name(isUniqueViolation, "isUniqueViolation");
async function verifyTurnstile(env, token, request) {
  if (typeof token !== "string" || token.length === 0) return false;
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET);
  form.append("response", token);
  const remoteIp = request.headers.get("CF-Connecting-IP");
  if (remoteIp) form.append("remoteip", remoteIp);
  try {
    const response = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      { method: "POST", body: form }
    );
    if (!response.ok) return false;
    const result = await response.json();
    return result.success === true;
  } catch {
    return false;
  }
}
__name(verifyTurnstile, "verifyTurnstile");
var CLOUD_LAUNCH_DEFAULT = "2027-01-01T00:00:00+01:00";
var TEMP_PASSWORD_TTL_MS = 7 * 24 * 60 * 60 * 1e3;
function cloudGateActive(env) {
  const mode = (env.CLOUD_ACCESS_MODE || "").trim().toLowerCase();
  if (mode === "open") return false;
  const forced = mode === "early_access_only";
  if (forced) return true;
  if (env.ENVIRONMENT !== "production") return false;
  const launch = Date.parse(env.CLOUD_LAUNCH_AT || CLOUD_LAUNCH_DEFAULT);
  if (Number.isNaN(launch)) return true;
  return Date.now() < launch;
}
__name(cloudGateActive, "cloudGateActive");
function cloudGateError() {
  return jsonError(
    403,
    "CLOUD_NOT_AVAILABLE",
    "Rizzbase Cloud is not available until 1 January 2027. Approved early access users sign in with the temporary password sent by email. Apply at https://rizzbase.tech/apply"
  );
}
__name(cloudGateError, "cloudGateError");
async function hasCloudAccess(env, email, userId) {
  if (userId) {
    const member = await env.DB.prepare(
      "SELECT user_id FROM admin_members WHERE user_id = ?"
    ).bind(userId).first();
    if (member) return true;
  }
  if (!userId || !await emailIsVerified(env, userId)) return false;
  if (superAdminEmails(env).includes(email.toLowerCase())) return true;
  const approved = await env.DB.prepare(
    "SELECT id FROM early_access_applications WHERE email = ? AND status = 'approved'"
  ).bind(email.toLowerCase()).first();
  return Boolean(approved);
}
__name(hasCloudAccess, "hasCloudAccess");
async function emailIsVerified(env, userId) {
  const row = await env.DB.prepare(
    "SELECT email_verified_at FROM users WHERE id = ?"
  ).bind(userId).first().catch(() => null);
  return Boolean(row?.email_verified_at);
}
__name(emailIsVerified, "emailIsVerified");
async function signup(request, env, _params, _auth) {
  if (cloudGateActive(env)) return cloudGateError();
  if (await bucketRateLimited(request, env, "auth:signup:ip", 5, 3600)) {
    return rateLimited();
  }
  const body = await readJsonBody(request);
  const email = body ? cleanEmail(body.email) : null;
  const password = body ? cleanPassword(body.password) : null;
  if (!email || !password) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send an email address and a password of 10 to 128 characters."
    );
  }
  if (env.TURNSTILE_SECRET) {
    const passed = await verifyTurnstile(env, body?.turnstileToken, request);
    if (!passed) {
      return jsonError(
        400,
        "VALIDATION_FAILED",
        "The Turnstile check did not pass. Reload the form and try again."
      );
    }
  }
  const existing = await env.DB.prepare(
    "SELECT id FROM users WHERE email = ?"
  ).bind(email).first();
  if (existing) {
    return jsonError(
      409,
      "EMAIL_ALREADY_REGISTERED",
      "An account with that email address already exists."
    );
  }
  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(password);
  try {
    await env.DB.prepare(
      "INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)"
    ).bind(id, email, passwordHash).run();
  } catch (error) {
    if (isUniqueViolation(error)) {
      return jsonError(
        409,
        "EMAIL_ALREADY_REGISTERED",
        "An account with that email address already exists."
      );
    }
    throw error;
  }
  const row = await env.DB.prepare(
    "SELECT id, email, created_at, email_verified_at FROM users WHERE id = ?"
  ).bind(id).first();
  const defaultKey = await issueApiKey(env, id, "Default");
  const session = await issueSession(env, id);
  const verifyToken = await issueAuthToken(env, id, "verify");
  const verificationEmailSent = await sendAuthEmail(env, email, "verify", verifyToken);
  return withSessionCookie(json({
    user: userJson(row),
    key: session,
    session,
    defaultKey,
    verificationEmailSent
  }, 201), session.apiKey);
}
__name(signup, "signup");
function sessionCookie(token) {
  return `rzb_session=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${30 * 24 * 60 * 60}`;
}
__name(sessionCookie, "sessionCookie");
function withSessionCookie(response, token) {
  const stamped = new Response(response.body, response);
  stamped.headers.append("Set-Cookie", sessionCookie(token));
  return stamped;
}
__name(withSessionCookie, "withSessionCookie");
var MFA_CHALLENGE_COOKIE = "rzb_mfa_challenge";
function mfaChallengeCookie(token) {
  return `${MFA_CHALLENGE_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/auth/mfa; Max-Age=${10 * 60}`;
}
__name(mfaChallengeCookie, "mfaChallengeCookie");
function clearMfaChallengeCookie(response) {
  const stamped = new Response(response.body, response);
  stamped.headers.append(
    "Set-Cookie",
    `${MFA_CHALLENGE_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/auth/mfa; Max-Age=0`
  );
  return stamped;
}
__name(clearMfaChallengeCookie, "clearMfaChallengeCookie");
function readMfaChallengeCookie(request) {
  const raw = (request.headers.get("Cookie") ?? "").split(";").map((part) => part.trim()).find((part) => part.startsWith(`${MFA_CHALLENGE_COOKIE}=`))?.slice(MFA_CHALLENGE_COOKIE.length + 1);
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}
__name(readMfaChallengeCookie, "readMfaChallengeCookie");
async function issueSession(env, userId) {
  await env.DB.prepare(
    "UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL"
  ).bind(userId).run();
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const plainToken = "rzb_sess_" + bytesToHex(rawBytes);
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1e3).toISOString();
  await env.DB.prepare(
    "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)"
  ).bind(sessionId, userId, await hashApiKey(plainToken), expiresAt).run();
  return {
    id: sessionId,
    name: "Dashboard session",
    apiKey: plainToken,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    expiresAt
  };
}
__name(issueSession, "issueSession");
async function login(request, env, _params, _auth) {
  const body = await readJsonBody(request);
  const email = body ? cleanEmail(body.email) : null;
  const password = body && typeof body.password === "string" ? body.password : null;
  const invalid = /* @__PURE__ */ __name(() => jsonError(
    401,
    "INVALID_CREDENTIALS",
    "That email and password do not match an account."
  ), "invalid");
  if (!email || password === null) {
    return invalid();
  }
  if (await bucketRateLimited(request, env, "auth:login:ip", 30, 900) || await bucketRateLimited(request, env, "auth:login:email", 10, 900, email)) {
    return rateLimited();
  }
  const row = await env.DB.prepare(
    "SELECT id, email, password_hash, created_at, email_verified_at, must_change_password, temp_password_expires_at FROM users WHERE email = ?"
  ).bind(email).first();
  if (!row) {
    await verifyPassword(password, DUMMY_PASSWORD_HASH);
    return invalid();
  }
  const matches = await verifyPassword(password, row.password_hash);
  if (!matches) {
    return invalid();
  }
  if (row.must_change_password && row.temp_password_expires_at && row.temp_password_expires_at <= (/* @__PURE__ */ new Date()).toISOString()) {
    return invalid();
  }
  if (cloudGateActive(env) && !await hasCloudAccess(env, row.email, row.id)) {
    return cloudGateError();
  }
  const mfa = await mfaRow(env, row.id);
  if (mfa?.status === "enabled") {
    if (!mfaConfigured(env.MFA_ENCRYPTION_KEY)) {
      return jsonError(
        503,
        "MFA_NOT_CONFIGURED",
        "Two factor sign in is not configured on the server right now. Try again later."
      );
    }
    const challengeToken = await issueMfaChallenge(env, row.id);
    const stamped = new Response(
      JSON.stringify({ mfaRequired: true }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
    stamped.headers.append("Set-Cookie", mfaChallengeCookie(challengeToken));
    return stamped;
  }
  const key = await issueSession(env, row.id);
  return withSessionCookie(json({ user: userJson(row), key, session: key }), key.apiKey);
}
__name(login, "login");
async function logout(_request, env, _params, auth) {
  if (auth?.sessionId) {
    await env.DB.prepare(
      "UPDATE sessions SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL"
    ).bind(auth.sessionId).run();
  }
  const response = json({ ok: true });
  const stamped = new Response(response.body, response);
  stamped.headers.append(
    "Set-Cookie",
    "rzb_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0"
  );
  return stamped;
}
__name(logout, "logout");
async function me(_request, env, _params, auth) {
  const row = await env.DB.prepare(
    "SELECT id, email, created_at, email_verified_at, must_change_password FROM users WHERE id = ?"
  ).bind(auth.userId).first();
  if (!row) return jsonError(404, "NOT_FOUND", "That account no longer exists.");
  const adminRole = await adminRoleForUser(env, row.id, row.email, row.email_verified_at);
  const mfa = await mfaRow(env, row.id);
  return json({ user: { ...userJson(row), adminRole, mfaEnabled: mfa?.status === "enabled" } });
}
__name(me, "me");
async function changePassword(request, env, _params, auth) {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in again to change your password.");
  }
  const body = await readJsonBody(request);
  const current = body && typeof body.currentPassword === "string" ? body.currentPassword : null;
  const next = body ? cleanPassword(body.newPassword) : null;
  if (!current || !next || next === current) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send your current password and a different new password of 10 to 128 characters."
    );
  }
  const row = await env.DB.prepare(
    "SELECT id, email, password_hash, created_at, email_verified_at, must_change_password FROM users WHERE id = ?"
  ).bind(auth.userId).first();
  if (!row || !await verifyPassword(current, row.password_hash)) {
    return jsonError(401, "INVALID_CREDENTIALS", "That current password does not match.");
  }
  await env.DB.prepare(
    "UPDATE users SET password_hash = ?, must_change_password = 0, temp_password_expires_at = NULL WHERE id = ?"
  ).bind(await hashPassword(next), row.id).run();
  await env.DB.prepare(
    "UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ? AND id != ? AND revoked_at IS NULL"
  ).bind(row.id, auth.sessionId).run().catch(() => {
  });
  await audit(
    env,
    null,
    row.id,
    "password.changed",
    null,
    row.must_change_password ? "temporary password replaced" : null
  );
  return json({ ok: true, user: userJson({ ...row, must_change_password: 0 }) });
}
__name(changePassword, "changePassword");
async function mfaRow(env, userId) {
  return env.DB.prepare(
    "SELECT user_id, secret_ciphertext, secret_iv, status, last_used_step, enabled_at FROM user_mfa WHERE user_id = ?"
  ).bind(userId).first().catch(() => null);
}
__name(mfaRow, "mfaRow");
async function issueMfaChallenge(env, userId) {
  await env.DB.prepare(
    "UPDATE mfa_challenges SET used_at = datetime('now') WHERE user_id = ? AND used_at IS NULL"
  ).bind(userId).run();
  const raw = new Uint8Array(32);
  crypto.getRandomValues(raw);
  const token = "rzb_mfa_" + bytesToHex(raw);
  const expiresAt = new Date(Date.now() + 10 * 60 * 1e3).toISOString();
  await env.DB.prepare(
    "INSERT INTO mfa_challenges (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), userId, await hashApiKey(token), expiresAt).run();
  return token;
}
__name(issueMfaChallenge, "issueMfaChallenge");
async function replaceRecoveryCodes(env, userId) {
  const codes = generateRecoveryCodes(10);
  await env.DB.prepare("DELETE FROM mfa_recovery_codes WHERE user_id = ?").bind(userId).run();
  for (const code of codes) {
    await env.DB.prepare(
      "INSERT INTO mfa_recovery_codes (id, user_id, code_hash) VALUES (?, ?, ?)"
    ).bind(
      crypto.randomUUID(),
      userId,
      await hashApiKey(code.replace(/-/g, ""))
    ).run();
  }
  return codes;
}
__name(replaceRecoveryCodes, "replaceRecoveryCodes");
async function verifyMfaCode(env, row, rawCode) {
  const totp = cleanTotpCode(rawCode);
  if (totp) {
    if (!mfaConfigured(env.MFA_ENCRYPTION_KEY)) return false;
    const secret = await openTotpSecret(
      env.MFA_ENCRYPTION_KEY,
      row.user_id,
      row.secret_ciphertext,
      row.secret_iv
    );
    if (!secret) return false;
    const step = await verifyTotp(secret, totp);
    if (step === null) return false;
    if (row.last_used_step !== null && step <= row.last_used_step) return false;
    const claimed2 = await env.DB.prepare(
      "UPDATE user_mfa SET last_used_step = ?, updated_at = datetime('now') WHERE user_id = ? AND (last_used_step IS NULL OR last_used_step < ?)"
    ).bind(step, row.user_id, step).run();
    return (claimed2.meta.changes ?? 0) > 0;
  }
  const recovery = cleanRecoveryCode(rawCode);
  if (!recovery) return false;
  const hash = await hashApiKey(recovery);
  const found = await env.DB.prepare(
    "SELECT id FROM mfa_recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL"
  ).bind(row.user_id, hash).first();
  if (!found) return false;
  const claimed = await env.DB.prepare(
    "UPDATE mfa_recovery_codes SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL"
  ).bind(found.id).run();
  return (claimed.meta.changes ?? 0) > 0;
}
__name(verifyMfaCode, "verifyMfaCode");
async function mfaStatus(_request, env, _params, auth) {
  const row = await mfaRow(env, auth.userId);
  const remaining = row?.status === "enabled" ? await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL"
  ).bind(auth.userId).first().catch(() => null) : null;
  return json({
    enabled: row?.status === "enabled",
    pending: row?.status === "pending",
    configured: mfaConfigured(env.MFA_ENCRYPTION_KEY),
    recoveryCodesRemaining: remaining?.n ?? 0,
    enabledAt: row?.enabled_at ?? null
  });
}
__name(mfaStatus, "mfaStatus");
async function mfaEnroll(request, env, _params, auth) {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in again to set up two factor sign in.");
  }
  if (!mfaConfigured(env.MFA_ENCRYPTION_KEY)) {
    return jsonError(
      503,
      "MFA_NOT_CONFIGURED",
      "Two factor sign in is not configured on the server yet."
    );
  }
  if (await bucketRateLimited(request, env, "auth:mfa:enroll:user", 5, 3600, auth.userId)) {
    return rateLimited();
  }
  const body = await readJsonBody(request);
  const password = body && typeof body.password === "string" ? body.password : null;
  const user = await env.DB.prepare(
    "SELECT id, email, password_hash, created_at, email_verified_at, must_change_password FROM users WHERE id = ?"
  ).bind(auth.userId).first();
  if (!user || !password || !await verifyPassword(password, user.password_hash)) {
    return jsonError(401, "INVALID_CREDENTIALS", "That password does not match.");
  }
  const existing = await mfaRow(env, auth.userId);
  if (existing?.status === "enabled") {
    return jsonError(
      409,
      "MFA_ALREADY_ENABLED",
      "Two factor sign in is already on. Turn it off first to enroll again."
    );
  }
  const secret = generateTotpSecret();
  const sealed = await sealTotpSecret(
    env.MFA_ENCRYPTION_KEY,
    auth.userId,
    secret.bytes
  );
  await env.DB.prepare(
    `INSERT INTO user_mfa (user_id, secret_ciphertext, secret_iv, status)
     VALUES (?, ?, ?, 'pending')
     ON CONFLICT (user_id) DO UPDATE SET
       secret_ciphertext = excluded.secret_ciphertext,
       secret_iv = excluded.secret_iv,
       status = 'pending', last_used_step = NULL, enabled_at = NULL,
       updated_at = datetime('now')`
  ).bind(auth.userId, sealed.ciphertext, sealed.iv).run();
  await audit(env, null, auth.userId, "mfa.enrollment_started", null, null);
  return json({
    secret: secret.base32,
    otpauthUri: otpauthUri(user.email, secret.base32)
  });
}
__name(mfaEnroll, "mfaEnroll");
async function mfaConfirm(request, env, _params, auth) {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in again to confirm two factor sign in.");
  }
  if (await bucketRateLimited(request, env, "auth:mfa:confirm:user", 10, 900, auth.userId)) {
    return rateLimited();
  }
  const row = await mfaRow(env, auth.userId);
  if (!row || row.status !== "pending") {
    return jsonError(409, "MFA_NOT_PENDING", "Start enrollment first, then confirm with a code.");
  }
  const body = await readJsonBody(request);
  const code = cleanTotpCode(body?.code);
  if (!code || !mfaConfigured(env.MFA_ENCRYPTION_KEY)) {
    return jsonError(400, "MFA_CODE_INVALID", "That code did not match. Try the current code from your app.");
  }
  const secret = await openTotpSecret(
    env.MFA_ENCRYPTION_KEY,
    auth.userId,
    row.secret_ciphertext,
    row.secret_iv
  );
  const step = secret ? await verifyTotp(secret, code) : null;
  if (step === null) {
    return jsonError(400, "MFA_CODE_INVALID", "That code did not match. Try the current code from your app.");
  }
  await env.DB.prepare(
    "UPDATE user_mfa SET status = 'enabled', enabled_at = datetime('now'), last_used_step = ?, updated_at = datetime('now') WHERE user_id = ?"
  ).bind(step, auth.userId).run();
  const recoveryCodes = await replaceRecoveryCodes(env, auth.userId);
  await audit(env, null, auth.userId, "mfa.enabled", null, null);
  return json({ ok: true, enabled: true, recoveryCodes });
}
__name(mfaConfirm, "mfaConfirm");
async function mfaChallengeStatus(request, env, _params, _auth) {
  const challengeToken = readMfaChallengeCookie(request);
  if (!challengeToken) return json({ pending: false });
  const challenge = await env.DB.prepare(
    "SELECT user_id, attempts, expires_at, used_at FROM mfa_challenges WHERE token_hash = ?"
  ).bind(await hashApiKey(challengeToken)).first().catch(() => null);
  if (!challenge || challenge.used_at || challenge.expires_at <= (/* @__PURE__ */ new Date()).toISOString() || challenge.attempts >= 5) {
    return clearMfaChallengeCookie(json({ pending: false }));
  }
  const user = await env.DB.prepare(
    "SELECT email FROM users WHERE id = ?"
  ).bind(challenge.user_id).first().catch(() => null);
  return json({ pending: true, email: user?.email ?? "", expiresAt: challenge.expires_at });
}
__name(mfaChallengeStatus, "mfaChallengeStatus");
async function mfaLogin(request, env, _params, _auth) {
  if (await bucketRateLimited(request, env, "auth:mfa:login:ip", 30, 900)) {
    return rateLimited();
  }
  const body = await readJsonBody(request);
  const challengeToken = readMfaChallengeCookie(request) ?? (body && typeof body.challengeToken === "string" ? body.challengeToken : null);
  const invalid = /* @__PURE__ */ __name(() => jsonError(
    401,
    "MFA_CODE_INVALID",
    "That code did not match, or the sign in attempt expired. Sign in again."
  ), "invalid");
  if (!challengeToken) return invalid();
  if (await bucketRateLimited(request, env, "auth:mfa:login:challenge", 10, 900, challengeToken)) {
    return rateLimited();
  }
  const challenge = await env.DB.prepare(
    "SELECT id, user_id, attempts, expires_at, used_at FROM mfa_challenges WHERE token_hash = ?"
  ).bind(await hashApiKey(challengeToken)).first().catch(() => null);
  if (!challenge || challenge.used_at || challenge.expires_at <= (/* @__PURE__ */ new Date()).toISOString() || challenge.attempts >= 5) {
    return invalid();
  }
  const attempt = await env.DB.prepare(
    "UPDATE mfa_challenges SET attempts = attempts + 1 WHERE id = ? AND used_at IS NULL AND attempts < 5"
  ).bind(challenge.id).run();
  if ((attempt.meta.changes ?? 0) === 0) return invalid();
  const row = await mfaRow(env, challenge.user_id);
  if (!row || row.status !== "enabled") return invalid();
  if (!await verifyMfaCode(env, row, body?.code)) return invalid();
  const claimed = await env.DB.prepare(
    "UPDATE mfa_challenges SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL"
  ).bind(challenge.id).run();
  if ((claimed.meta.changes ?? 0) === 0) return invalid();
  const user = await env.DB.prepare(
    "SELECT id, email, password_hash, created_at, email_verified_at, must_change_password FROM users WHERE id = ?"
  ).bind(challenge.user_id).first();
  if (!user) return invalid();
  const key = await issueSession(env, user.id);
  await audit(env, null, user.id, "mfa.login_verified", null, null);
  return clearMfaChallengeCookie(
    withSessionCookie(json({ user: userJson(user), key, session: key }), key.apiKey)
  );
}
__name(mfaLogin, "mfaLogin");
async function mfaDisable(request, env, _params, auth) {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in again to turn off two factor sign in.");
  }
  if (await bucketRateLimited(request, env, "auth:mfa:disable:user", 10, 900, auth.userId)) {
    return rateLimited();
  }
  const body = await readJsonBody(request);
  const password = body && typeof body.password === "string" ? body.password : null;
  const user = await env.DB.prepare(
    "SELECT id, email, password_hash, created_at, email_verified_at, must_change_password FROM users WHERE id = ?"
  ).bind(auth.userId).first();
  if (!user || !password || !await verifyPassword(password, user.password_hash)) {
    return jsonError(401, "INVALID_CREDENTIALS", "That password does not match.");
  }
  const row = await mfaRow(env, auth.userId);
  if (!row) return json({ ok: true, enabled: false });
  if (row.status === "enabled" && !await verifyMfaCode(env, row, body?.code)) {
    return jsonError(
      400,
      "MFA_CODE_INVALID",
      "Send a current code or a recovery code to turn two factor sign in off."
    );
  }
  await env.DB.prepare("DELETE FROM mfa_recovery_codes WHERE user_id = ?").bind(auth.userId).run();
  await env.DB.prepare("DELETE FROM mfa_challenges WHERE user_id = ?").bind(auth.userId).run();
  await env.DB.prepare("DELETE FROM user_mfa WHERE user_id = ?").bind(auth.userId).run();
  await audit(env, null, auth.userId, "mfa.disabled", null, null);
  return json({ ok: true, enabled: false });
}
__name(mfaDisable, "mfaDisable");
async function mfaRegenerateRecovery(request, env, _params, auth) {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in again to replace recovery codes.");
  }
  if (await bucketRateLimited(request, env, "auth:mfa:recovery:user", 5, 3600, auth.userId)) {
    return rateLimited();
  }
  const body = await readJsonBody(request);
  const password = body && typeof body.password === "string" ? body.password : null;
  const user = await env.DB.prepare(
    "SELECT id, email, password_hash, created_at, email_verified_at, must_change_password FROM users WHERE id = ?"
  ).bind(auth.userId).first();
  if (!user || !password || !await verifyPassword(password, user.password_hash)) {
    return jsonError(401, "INVALID_CREDENTIALS", "That password does not match.");
  }
  const row = await mfaRow(env, auth.userId);
  if (!row || row.status !== "enabled") {
    return jsonError(409, "MFA_NOT_ENABLED", "Two factor sign in is not on for this account.");
  }
  if (!await verifyMfaCode(env, row, body?.code)) {
    return jsonError(400, "MFA_CODE_INVALID", "Send a current code to replace recovery codes.");
  }
  const recoveryCodes = await replaceRecoveryCodes(env, auth.userId);
  await audit(env, null, auth.userId, "mfa.recovery_regenerated", null, null);
  return json({ ok: true, recoveryCodes });
}
__name(mfaRegenerateRecovery, "mfaRegenerateRecovery");
async function verifyEmail(request, env, _params, _auth) {
  if (await bucketRateLimited(request, env, "auth:verify:ip", 20, 3600)) return rateLimited();
  const body = await readJsonBody(request);
  const userId = await consumeAuthToken(env, body?.token, "verify");
  if (!userId) {
    return jsonError(400, "INVALID_TOKEN", "That verification link is invalid, used, or expired. Ask for a fresh one from the dashboard.");
  }
  await env.DB.prepare(
    "UPDATE users SET email_verified_at = datetime('now') WHERE id = ? AND email_verified_at IS NULL"
  ).bind(userId).run();
  const row = await env.DB.prepare(
    "SELECT id, email, created_at, email_verified_at FROM users WHERE id = ?"
  ).bind(userId).first();
  return json({ ok: true, user: row ? userJson(row) : null });
}
__name(verifyEmail, "verifyEmail");
async function resendVerification(request, env, _params, auth) {
  if (await bucketRateLimited(request, env, "auth:resend:user", 3, 3600, auth.userId)) {
    return rateLimited();
  }
  const row = await env.DB.prepare(
    "SELECT id, email, created_at, email_verified_at FROM users WHERE id = ?"
  ).bind(auth.userId).first();
  if (!row) return jsonError(404, "NOT_FOUND", "That account no longer exists.");
  if (row.email_verified_at) return json({ ok: true, alreadyVerified: true, emailSent: false });
  const token = await issueAuthToken(env, row.id, "verify");
  const emailSent = await sendAuthEmail(env, row.email, "verify", token);
  return json({ ok: true, alreadyVerified: false, emailSent });
}
__name(resendVerification, "resendVerification");
async function forgotPassword(request, env, _params, _auth) {
  const body = await readJsonBody(request);
  const email = body ? cleanEmail(body.email) : null;
  const ipLimited = await bucketRateLimited(request, env, "auth:forgot:ip", 10, 3600);
  const emailLimited = email ? await bucketRateLimited(request, env, "auth:forgot:email", 3, 3600, email) : false;
  if (email && !ipLimited && !emailLimited) {
    const row = await env.DB.prepare(
      "SELECT id, email, created_at, email_verified_at FROM users WHERE email = ?"
    ).bind(email).first();
    if (row) {
      const token = await issueAuthToken(env, row.id, "reset");
      await sendAuthEmail(env, row.email, "reset", token);
    }
  }
  return json({ ok: true, message: "If that email holds an account, a reset link is on its way." });
}
__name(forgotPassword, "forgotPassword");
async function resetPassword(request, env, _params, _auth) {
  if (await bucketRateLimited(request, env, "auth:reset:ip", 20, 3600)) return rateLimited();
  const body = await readJsonBody(request);
  const password = body ? cleanPassword(body.password) : null;
  if (!password) {
    return jsonError(400, "VALIDATION_FAILED", "Send a new password of 10 to 128 characters.");
  }
  const userId = await consumeAuthToken(env, body?.token, "reset");
  if (!userId) {
    return jsonError(400, "INVALID_TOKEN", "That reset link is invalid, used, or expired. Ask for a fresh one.");
  }
  await env.DB.prepare(
    "UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, datetime('now')) WHERE id = ?"
  ).bind(await hashPassword(password), userId).run();
  await env.DB.prepare(
    "UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL"
  ).bind(userId).run();
  for (const table of [
    "api_keys",
    "project_keys",
    "machine_keys",
    "agent_keys",
    "agent_passports",
    "agent_passport_sessions"
  ]) {
    await env.DB.prepare(
      `UPDATE ${table} SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL`
    ).bind(userId).run().catch(() => {
    });
  }
  await env.DB.prepare(
    "UPDATE auth_tokens SET used_at = datetime('now') WHERE user_id = ? AND used_at IS NULL"
  ).bind(userId).run();
  await env.DB.prepare(
    "UPDATE mfa_challenges SET used_at = datetime('now') WHERE user_id = ? AND used_at IS NULL"
  ).bind(userId).run().catch(() => {
  });
  return json({ ok: true });
}
__name(resetPassword, "resetPassword");
function applicationJson(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    company: row.company,
    github: row.github,
    useCase: row.use_case,
    reason: row.reason,
    status: row.status,
    createdAt: row.created_at,
    reviewedAt: row.reviewed_at
  };
}
__name(applicationJson, "applicationJson");
async function applyEarlyAccess(request, env, _params, _auth) {
  if (!cloudGateActive(env)) {
    return json({
      ok: true,
      status: "open",
      signupUrl: "https://rizzbase.tech/signup",
      message: "Rizzbase Cloud signup is open. Create a free account instead of applying."
    });
  }
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 120) : null;
  const email = body ? cleanEmail(body.email) : null;
  const useCase = body ? cleanName(body.useCase, 2e3) : null;
  const reason = body ? cleanName(body.reason, 2e3) : null;
  const company = body && typeof body.company === "string" && body.company.trim() ? cleanName(body.company, 160) : null;
  const github = body && typeof body.github === "string" && body.github.trim() ? cleanName(body.github, 160) : null;
  if (!name || !email || !useCase || !reason) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send your name, email, what you are building, and why you want early access."
    );
  }
  if (await bucketRateLimited(request, env, "early-access:ip", 5, 3600)) {
    return rateLimited();
  }
  if (env.TURNSTILE_SECRET) {
    const passed = await verifyTurnstile(env, body?.turnstileToken, request);
    if (!passed) return jsonError(400, "VALIDATION_FAILED", "The Turnstile check did not pass.");
  }
  const existing = await env.DB.prepare(
    "SELECT id, status FROM early_access_applications WHERE email = ?"
  ).bind(email).first();
  if (existing) {
    return json({ ok: true, status: "pending", alreadyApplied: true });
  }
  try {
    await env.DB.prepare(
      "INSERT INTO early_access_applications (id, name, email, company, github, use_case, reason) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), name, email, company, github, useCase, reason).run();
  } catch (error) {
    if (isUniqueViolation(error)) return json({ ok: true, status: "pending", alreadyApplied: true });
    throw error;
  }
  return json({ ok: true, status: "pending" }, 201);
}
__name(applyEarlyAccess, "applyEarlyAccess");
var ADMIN_LEVEL = { moderator: 1, admin: 2, super_admin: 3 };
function superAdminEmails(env) {
  return (env.ADMIN_EMAILS || "paul@rizzbase.tech,pauladamu600@gmail.com").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
}
__name(superAdminEmails, "superAdminEmails");
async function adminRoleForUser(env, userId, email, emailVerifiedAt) {
  if (emailVerifiedAt && superAdminEmails(env).includes(email.toLowerCase())) {
    return "super_admin";
  }
  const row = await env.DB.prepare(
    "SELECT role FROM admin_members WHERE user_id = ?"
  ).bind(userId).first();
  return row?.role ?? null;
}
__name(adminRoleForUser, "adminRoleForUser");
async function resolveAdmin(env, auth) {
  if (!auth || !auth.sessionId) return null;
  const row = await env.DB.prepare(
    `SELECT u.email, u.email_verified_at, u.must_change_password, m.role AS member_role
     FROM users u
     JOIN sessions s ON s.user_id = u.id
     LEFT JOIN admin_members m ON m.user_id = u.id
     WHERE u.id = ? AND s.id = ? AND s.revoked_at IS NULL
       AND datetime(s.expires_at) > datetime('now')
       AND s.created_at > datetime('now', '-12 hours')`
  ).bind(auth.userId, auth.sessionId).first();
  if (!row) return null;
  if (!row.email_verified_at) return null;
  const role = superAdminEmails(env).includes(row.email.toLowerCase()) ? "super_admin" : row.member_role;
  if (!role) return null;
  return { role, email: row.email, mustChangePassword: Boolean(row.must_change_password) };
}
__name(resolveAdmin, "resolveAdmin");
async function requireAdmin(env, auth) {
  return await resolveAdmin(env, auth) !== null;
}
__name(requireAdmin, "requireAdmin");
async function listApplications(_request, env, _params, auth) {
  const gate = await adminGate(env, auth);
  if (gate) return gate;
  const rows = await env.DB.prepare(
    "SELECT * FROM early_access_applications ORDER BY created_at DESC LIMIT 500"
  ).all();
  return json({ applications: (rows.results ?? []).map(applicationJson) });
}
__name(listApplications, "listApplications");
async function reviewApplication(request, env, params, auth) {
  const gate = await adminGate(env, auth, "review");
  if (gate) return gate;
  const body = await readJsonBody(request);
  const status = body?.status;
  if (status !== "approved" && status !== "rejected") {
    return jsonError(400, "VALIDATION_FAILED", "Send status approved or rejected.");
  }
  const row = await env.DB.prepare(
    "SELECT * FROM early_access_applications WHERE id = ?"
  ).bind(params.id).first();
  if (!row) return jsonError(404, "NOT_FOUND", "That application no longer exists.");
  await env.DB.prepare(
    "UPDATE early_access_applications SET status = ?, reviewed_at = datetime('now'), reviewed_by = ? WHERE id = ?"
  ).bind(status, auth.userId, params.id).run();
  await audit(env, null, auth.userId, `early_access.${status}`, null, row.email);
  let accountCreated = false;
  let temporaryPassword = null;
  let temporaryPasswordExpiresAt = null;
  let emailSent = false;
  if (status === "approved") {
    const existingUser = await env.DB.prepare(
      "SELECT id, must_change_password FROM users WHERE email = ?"
    ).bind(row.email).first();
    if (!existingUser || existingUser.must_change_password) {
      const tempRaw = new Uint8Array(12);
      crypto.getRandomValues(tempRaw);
      temporaryPassword = "Rzb-" + bytesToHex(tempRaw);
      temporaryPasswordExpiresAt = new Date(Date.now() + TEMP_PASSWORD_TTL_MS).toISOString();
      const tempHash = await hashPassword(temporaryPassword);
      if (!existingUser) {
        await env.DB.prepare(
          `INSERT INTO users (id, email, password_hash, email_verified_at,
             must_change_password, temp_password_expires_at)
           VALUES (?, ?, ?, datetime('now'), 1, ?)`
        ).bind(
          crypto.randomUUID(),
          row.email,
          tempHash,
          temporaryPasswordExpiresAt
        ).run();
        accountCreated = true;
      } else {
        await env.DB.prepare(
          `UPDATE users SET password_hash = ?, must_change_password = 1,
             temp_password_expires_at = ? WHERE id = ?`
        ).bind(tempHash, temporaryPasswordExpiresAt, existingUser.id).run();
        await env.DB.prepare(
          "UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL"
        ).bind(existingUser.id).run();
      }
      await audit(
        env,
        null,
        auth.userId,
        "early_access.account_issued",
        null,
        row.email
      );
    }
    if (env.RESEND_API_KEY) {
      const base = (env.APP_BASE_URL || "https://rizzbase.tech").replace(/\/+$/, "");
      const text = temporaryPassword ? `Welcome in, ${row.name}. Your Rizzbase Cloud early access is approved.

Sign in here:
${base}/login

Email: ${row.email}
Temporary password: ${temporaryPassword}

It works for 7 days and you will change it at first sign in.

Rizzbase Cloud. Your database. Your device. Your keys.` : `Welcome in, ${row.name}. Your Rizzbase Cloud early access is approved.

Sign in with your existing password here:
${base}/login

Rizzbase Cloud. Your database. Your device. Your keys.`;
      try {
        const response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            from: env.AUTH_EMAIL_FROM || "Rizzbase <hello@rizzbase.tech>",
            to: [row.email],
            subject: "Your Rizzbase Cloud early access is approved",
            text
          })
        });
        emailSent = response.ok;
      } catch {
      }
    }
  }
  const updated = await env.DB.prepare(
    "SELECT * FROM early_access_applications WHERE id = ?"
  ).bind(params.id).first();
  return json({
    application: applicationJson(updated ?? row),
    accountCreated,
    temporaryPassword,
    temporaryPasswordExpiresAt,
    emailSent
  });
}
__name(reviewApplication, "reviewApplication");
var adminHits = /* @__PURE__ */ new Map();
var ADMIN_LIMIT_PER_MINUTE = 120;
function adminRateLimited(userId) {
  const now = Date.now();
  const hit = adminHits.get(userId);
  if (!hit || hit.resetAt <= now) {
    adminHits.set(userId, { count: 1, resetAt: now + 6e4 });
    return false;
  }
  hit.count += 1;
  return hit.count > ADMIN_LIMIT_PER_MINUTE;
}
__name(adminRateLimited, "adminRateLimited");
async function adminGate(env, auth, need = "read") {
  if (auth && adminRateLimited(auth.userId)) {
    return jsonError(429, "RATE_LIMITED", "Too many admin calls. Wait a minute and try again.");
  }
  const caller = await resolveAdmin(env, auth);
  if (!caller) {
    if (auth) await audit(env, null, auth.userId, "admin.denied", null, need);
    return jsonError(403, "FORBIDDEN", "Only the Rizzbase admin can open the admin portal.");
  }
  if (caller.mustChangePassword) {
    return jsonError(
      403,
      "PASSWORD_CHANGE_REQUIRED",
      "Change your temporary password before using the admin portal."
    );
  }
  const needLevel = need === "manage" ? 3 : need === "review" ? 2 : 1;
  if (ADMIN_LEVEL[caller.role] < needLevel) {
    await audit(env, null, auth.userId, "admin.denied", null, `${caller.role}:${need}`);
    return jsonError(403, "FORBIDDEN", "Your admin role does not allow that action.");
  }
  return null;
}
__name(adminGate, "adminGate");
async function sentryTest(_request, env, _params, auth) {
  const gate = await adminGate(env, auth, "manage");
  if (gate) return gate;
  const result = await captureSentryError(
    {
      dsn: env.SENTRY_DSN,
      environment: env.ENVIRONMENT || "production",
      release: env.SENTRY_RELEASE
    },
    new Error("Rizzbase Sentry test error from cloud API"),
    { route: "admin/sentry-test", method: "POST", source: "manual-test" }
  );
  if (!result.configured) {
    return jsonError(503, "SENTRY_UNAVAILABLE", "Sentry is not configured yet.");
  }
  return json({
    ok: result.ok,
    sentryStatus: result.status,
    eventId: result.eventId
  }, result.ok ? 200 : 502);
}
__name(sentryTest, "sentryTest");
async function adminOverview(_request, env, _params, auth) {
  const gate = await adminGate(env, auth);
  if (gate) return gate;
  const row = await env.DB.prepare(
    `SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM users WHERE email_verified_at IS NOT NULL) AS verified_users,
      (SELECT COUNT(*) FROM projects) AS projects,
      (SELECT COALESCE(SUM(size_bytes), 0) FROM projects) AS project_bytes,
      (SELECT COUNT(*) FROM storage_objects) AS objects,
      (SELECT COALESCE(SUM(size_bytes), 0) FROM storage_objects) AS object_bytes,
      (SELECT COUNT(*) FROM change_packs) AS packs,
      (SELECT COALESCE(SUM(size_bytes), 0) FROM change_packs) AS pack_bytes,
      (SELECT COUNT(*) FROM project_members) AS members,
      (SELECT COUNT(*) FROM api_keys WHERE revoked_at IS NULL) AS active_keys,
      (SELECT COUNT(*) FROM sessions WHERE revoked_at IS NULL AND datetime(expires_at) > datetime('now')) AS active_sessions,
      (SELECT COUNT(*) FROM early_access_applications WHERE status = 'pending') AS applications_pending,
      (SELECT COUNT(*) FROM early_access_applications WHERE status = 'approved') AS applications_approved,
      (SELECT COUNT(*) FROM early_access_applications WHERE status = 'rejected') AS applications_rejected,
      (SELECT COUNT(*) FROM audit_events) AS audit_events`
  ).first();
  const r = row ?? {
    users: 0,
    verified_users: 0,
    projects: 0,
    project_bytes: 0,
    objects: 0,
    object_bytes: 0,
    packs: 0,
    pack_bytes: 0,
    members: 0,
    active_keys: 0,
    active_sessions: 0,
    applications_pending: 0,
    applications_approved: 0,
    applications_rejected: 0,
    audit_events: 0
  };
  const caller = await resolveAdmin(env, auth);
  return json({
    overview: {
      callerRole: caller?.role ?? null,
      users: r.users,
      verifiedUsers: r.verified_users,
      projects: r.projects,
      members: r.members,
      activeKeys: r.active_keys,
      activeSessions: r.active_sessions,
      auditEvents: r.audit_events,
      applications: {
        pending: r.applications_pending,
        approved: r.applications_approved,
        rejected: r.applications_rejected
      },
      usage: {
        // Quota basis, same as GET /usage: project files plus objects.
        storageBytes: r.project_bytes + r.object_bytes,
        projectBytes: r.project_bytes,
        objectBytes: r.object_bytes,
        objects: r.objects,
        packs: r.packs,
        packBytes: r.pack_bytes
      }
    }
  });
}
__name(adminOverview, "adminOverview");
async function adminUsers(_request, env, _params, auth) {
  const gate = await adminGate(env, auth);
  if (gate) return gate;
  const rows = await env.DB.prepare(
    `SELECT u.id, u.email, u.email_verified_at, u.created_at,
      (SELECT COUNT(*) FROM projects p WHERE p.user_id = u.id) AS project_count,
      (SELECT COALESCE(SUM(size_bytes), 0) FROM projects p WHERE p.user_id = u.id)
        + (SELECT COALESCE(SUM(size_bytes), 0) FROM storage_objects o WHERE o.user_id = u.id)
        AS storage_bytes,
      (SELECT COUNT(*) FROM api_keys k WHERE k.user_id = u.id AND k.revoked_at IS NULL) AS active_keys,
      (SELECT MAX(last_used_at) FROM api_keys k WHERE k.user_id = u.id) AS last_key_used_at
     FROM users u ORDER BY u.created_at DESC LIMIT 500`
  ).all();
  return json({
    users: (rows.results ?? []).map((u) => ({
      id: u.id,
      email: u.email,
      emailVerified: u.email_verified_at !== null,
      createdAt: u.created_at,
      projectCount: u.project_count,
      storageBytes: u.storage_bytes,
      activeKeys: u.active_keys,
      lastKeyUsedAt: u.last_key_used_at
    }))
  });
}
__name(adminUsers, "adminUsers");
async function adminProjects(_request, env, _params, auth) {
  const gate = await adminGate(env, auth);
  if (gate) return gate;
  const rows = await env.DB.prepare(
    `SELECT p.id, p.name, u.email AS owner_email, p.size_bytes, p.version,
      p.created_at, p.updated_at,
      (SELECT COUNT(*) FROM project_members m WHERE m.project_id = p.id) AS member_count,
      (SELECT COUNT(*) FROM storage_objects o WHERE o.project_id = p.id) AS object_count,
      (SELECT COALESCE(SUM(size_bytes), 0) FROM storage_objects o WHERE o.project_id = p.id) AS object_bytes,
      (SELECT COUNT(*) FROM change_packs c WHERE c.project_id = p.id) AS pack_count
     FROM projects p JOIN users u ON u.id = p.user_id
     ORDER BY p.updated_at DESC LIMIT 500`
  ).all();
  return json({
    projects: (rows.results ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      ownerEmail: p.owner_email,
      sizeBytes: p.size_bytes,
      version: p.version,
      memberCount: p.member_count,
      objectCount: p.object_count,
      objectBytes: p.object_bytes,
      packCount: p.pack_count,
      createdAt: p.created_at,
      updatedAt: p.updated_at
    }))
  });
}
__name(adminProjects, "adminProjects");
async function adminAudit(_request, env, _params, auth) {
  const gate = await adminGate(env, auth);
  if (gate) return gate;
  const rows = await env.DB.prepare(
    `SELECT a.id, a.action, a.detail, a.created_at, a.project_id,
      actor.email AS actor_email, target.email AS target_email,
      p.name AS project_name
     FROM audit_events a
     LEFT JOIN users actor ON actor.id = a.actor_user_id
     LEFT JOIN users target ON target.id = a.target_user_id
     LEFT JOIN projects p ON p.id = a.project_id
     ORDER BY a.created_at DESC LIMIT 200`
  ).all();
  return json({
    events: (rows.results ?? []).map((e) => ({
      id: e.id,
      action: e.action,
      detail: e.detail,
      actorEmail: e.actor_email,
      targetEmail: e.target_email,
      projectId: e.project_id,
      projectName: e.project_name,
      createdAt: e.created_at
    }))
  });
}
__name(adminAudit, "adminAudit");
var ADMIN_INVITE_TTL_MS = 48 * 60 * 60 * 1e3;
async function listAdmins(_request, env, _params, auth) {
  const gate = await adminGate(env, auth, "manage");
  if (gate) return gate;
  const members = await env.DB.prepare(
    `SELECT m.user_id, u.email, m.role, m.created_at
     FROM admin_members m JOIN users u ON u.id = m.user_id
     ORDER BY m.created_at ASC LIMIT 200`
  ).all();
  const invites = await env.DB.prepare(
    `SELECT id, email, role, created_at, expires_at FROM admin_invites
     WHERE used_at IS NULL AND revoked_at IS NULL AND datetime(expires_at) > datetime('now')
     ORDER BY created_at DESC LIMIT 200`
  ).all();
  return json({
    superAdmins: superAdminEmails(env).map((email) => ({ email, role: "super_admin" })),
    members: (members.results ?? []).map((m) => ({
      userId: m.user_id,
      email: m.email,
      role: m.role,
      createdAt: m.created_at
    })),
    invites: (invites.results ?? []).map((i) => ({
      id: i.id,
      email: i.email,
      role: i.role,
      createdAt: i.created_at,
      expiresAt: i.expires_at
    }))
  });
}
__name(listAdmins, "listAdmins");
async function createAdminInvite(request, env, _params, auth) {
  const gate = await adminGate(env, auth, "manage");
  if (gate) return gate;
  const body = await readJsonBody(request);
  const email = body ? cleanEmail(body.email) : null;
  const role = body?.role;
  if (!email || role !== "admin" && role !== "moderator") {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send an email and a role of admin or moderator."
    );
  }
  if (superAdminEmails(env).includes(email)) {
    return jsonError(400, "VALIDATION_FAILED", "That email is already super admin.");
  }
  await env.DB.prepare(
    "UPDATE admin_invites SET revoked_at = datetime('now') WHERE email = ? AND used_at IS NULL AND revoked_at IS NULL"
  ).bind(email).run();
  const raw = new Uint8Array(32);
  crypto.getRandomValues(raw);
  const plainToken = "rzb_admin_invite_" + bytesToHex(raw);
  const tempRaw = new Uint8Array(12);
  crypto.getRandomValues(tempRaw);
  const temporaryPassword = "Rzb-" + bytesToHex(tempRaw);
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + ADMIN_INVITE_TTL_MS).toISOString();
  await env.DB.prepare(
    "INSERT INTO admin_invites (id, email, role, token_hash, temp_password_hash, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    id,
    email,
    role,
    await hashApiKey(plainToken),
    await hashPassword(temporaryPassword),
    auth.userId,
    expiresAt
  ).run();
  await audit(env, null, auth.userId, "admin.invite.created", null, `${email}:${role}`);
  const base = (env.APP_BASE_URL || "https://rizzbase.tech").replace(/\/+$/, "");
  const inviteLink = `${base}/admin-accept?token=${encodeURIComponent(plainToken)}`;
  let emailSent = false;
  if (env.RESEND_API_KEY) {
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: env.AUTH_EMAIL_FROM || "Rizzbase <hello@rizzbase.tech>",
          to: [email],
          subject: "Your Rizzbase admin invite",
          text: `Paul invited you as a Rizzbase ${role}.

Open this link within 48 hours:
${inviteLink}

Temporary password: ${temporaryPassword}

You will change it at first sign in.

Rizzbase Cloud. Your database. Your device. Your keys.`
        })
      });
      emailSent = response.ok;
    } catch {
      emailSent = false;
    }
  }
  return json({
    invite: { id, email, role, expiresAt, inviteLink, temporaryPassword, emailSent }
  }, 201);
}
__name(createAdminInvite, "createAdminInvite");
async function revokeAdminInvite(_request, env, params, auth) {
  const gate = await adminGate(env, auth, "manage");
  if (gate) return gate;
  const result = await env.DB.prepare(
    "UPDATE admin_invites SET revoked_at = datetime('now') WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL"
  ).bind(params.id).run();
  if ((result.meta.changes ?? 0) === 0) {
    return jsonError(404, "NOT_FOUND", "That invite no longer stands.");
  }
  await audit(env, null, auth.userId, "admin.invite.revoked", null, params.id);
  return json({ ok: true });
}
__name(revokeAdminInvite, "revokeAdminInvite");
async function removeAdminMember(_request, env, params, auth) {
  const gate = await adminGate(env, auth, "manage");
  if (gate) return gate;
  const result = await env.DB.prepare(
    "DELETE FROM admin_members WHERE user_id = ?"
  ).bind(params.userId).run();
  if ((result.meta.changes ?? 0) === 0) {
    return jsonError(404, "NOT_FOUND", "That admin member no longer stands.");
  }
  await audit(env, null, auth.userId, "admin.member.removed", params.userId, null);
  return json({ ok: true });
}
__name(removeAdminMember, "removeAdminMember");
async function acceptAdminInvite(request, env, _params, _auth) {
  const body = await readJsonBody(request);
  const email = body ? cleanEmail(body.email) : null;
  const token = body && typeof body.token === "string" ? body.token : null;
  const temporaryPassword = body && typeof body.temporaryPassword === "string" ? body.temporaryPassword : null;
  const invalid = /* @__PURE__ */ __name(() => jsonError(
    400,
    "INVALID_TOKEN",
    "That invite link or temporary password is invalid, used, or expired."
  ), "invalid");
  if (!email || !token || !temporaryPassword) return invalid();
  if (adminRateLimited(`invite:${email}`)) {
    return jsonError(429, "RATE_LIMITED", "Too many invite attempts. Wait a minute and try again.");
  }
  const invite = await env.DB.prepare(
    `SELECT id, email, role, temp_password_hash, created_by, expires_at
     FROM admin_invites
     WHERE token_hash = ? AND used_at IS NULL AND revoked_at IS NULL
       AND datetime(expires_at) > datetime('now')`
  ).bind(await hashApiKey(token)).first();
  if (!invite || invite.email !== email) return invalid();
  if (!await verifyPassword(temporaryPassword, invite.temp_password_hash)) {
    await audit(env, null, invite.created_by, "admin.invite.denied", null, email);
    return invalid();
  }
  let user = await env.DB.prepare(
    "SELECT id, email, password_hash, created_at, email_verified_at, must_change_password FROM users WHERE email = ?"
  ).bind(email).first();
  let mustChange = false;
  if (!user) {
    const id = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO users (id, email, password_hash, email_verified_at,
         must_change_password, temp_password_expires_at)
       VALUES (?, ?, ?, datetime('now'), 1, ?)`
    ).bind(id, email, invite.temp_password_hash, invite.expires_at).run();
    user = {
      id,
      email,
      password_hash: invite.temp_password_hash,
      created_at: (/* @__PURE__ */ new Date()).toISOString(),
      email_verified_at: (/* @__PURE__ */ new Date()).toISOString(),
      must_change_password: 1
    };
    mustChange = true;
  }
  await env.DB.prepare(
    `INSERT INTO admin_members (user_id, role, invited_by) VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET role = excluded.role,
       invited_by = excluded.invited_by, updated_at = datetime('now')`
  ).bind(user.id, invite.role, invite.created_by).run();
  await env.DB.prepare(
    "UPDATE admin_invites SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL"
  ).bind(invite.id).run();
  await audit(env, null, user.id, "admin.invite.accepted", null, `${email}:${invite.role}`);
  const key = await issueSession(env, user.id);
  return json({
    user: { ...userJson(user), adminRole: invite.role, mustChangePassword: mustChange },
    key,
    session: key,
    mustChangePassword: mustChange
  });
}
__name(acceptAdminInvite, "acceptAdminInvite");
async function loadEntitlement(env, userId) {
  try {
    return await env.DB.prepare(
      `SELECT u.id AS user_id, COALESCE(b.plan_code, 'free') AS plan_code,
              COALESCE(b.kind, 'pass') AS kind, COALESCE(b.status, 'free') AS status,
              COALESCE(b.currency, 'NGN') AS currency, b.current_period_end,
              COALESCE(b.cancel_at_period_end, 0) AS cancel_at_period_end,
              b.bachs_customer_id, b.bachs_subscription_id, b.last_event_at,
              COALESCE(b.updated_at, u.created_at) AS updated_at,
              o.project_limit AS override_project_limit,
              o.storage_limit_bytes AS override_storage_limit_bytes,
              (SELECT MAX(granted_until) FROM billing_pass_payments
                WHERE user_id = u.id) AS pass_granted_until
         FROM users u
         LEFT JOIN billing_entitlements b ON b.user_id = u.id
         LEFT JOIN account_limit_overrides o ON o.user_id = u.id
        WHERE u.id = ?`
    ).bind(userId).first();
  } catch {
    return null;
  }
}
__name(loadEntitlement, "loadEntitlement");
async function userExists(env, userId) {
  const row = await env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(userId).first();
  return row !== null;
}
__name(userExists, "userExists");
async function billingStatus(_request, env, _params, auth) {
  const row = await loadEntitlement(env, auth.userId);
  const pro = entitlementIsPro(row);
  const passEndsAt = row?.pass_granted_until ?? null;
  const proViaPass = Boolean(
    passEndsAt && Date.parse(passEndsAt) > Date.now()
  );
  const stored = row && row.plan_code !== "free" ? row : null;
  return json({
    plan: pro ? "pro" : "free",
    proViaPass,
    passEndsAt: proViaPass ? passEndsAt : null,
    entitlement: stored ? {
      planCode: stored.plan_code,
      kind: stored.kind,
      status: stored.status,
      currency: stored.currency,
      currentPeriodEnd: stored.current_period_end,
      cancelAtPeriodEnd: stored.cancel_at_period_end === 1,
      renewsAutomatically: stored.kind === "subscription" && stored.status !== "canceled" && stored.status !== "unpaid"
    } : null
  });
}
__name(billingStatus, "billingStatus");
async function createBillingCheckout(request, env, _params, auth) {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to upgrade.");
  }
  if (!env.BACHS_API_KEY) {
    return jsonError(503, "BILLING_UNAVAILABLE", "Billing is not switched on yet.");
  }
  const body = await readJsonBody(request);
  const plan = planByCode(body?.plan);
  if (!plan) {
    return jsonError(400, "VALIDATION_FAILED", "Send a known plan code.");
  }
  const user = await env.DB.prepare(
    "SELECT id, email FROM users WHERE id = ?"
  ).bind(auth.userId).first();
  if (!user) return jsonError(404, "NOT_FOUND", "That account no longer exists.");
  const current = await loadEntitlement(env, user.id);
  if (entitlementIsPro(current)) {
    const passOnly = current?.kind === "pass" || Boolean(
      current?.pass_granted_until && Date.parse(current.pass_granted_until) > Date.now() && !entitlementIsPro(
        current ? { ...current, pass_granted_until: null } : null
      )
    );
    if (!(plan.kind === "pass" && passOnly)) {
      return jsonError(
        409,
        "ALREADY_PRO",
        "Pro is already active on this account. Checkout opens again when it lapses, and a Nigeria pass can stack on pass time left."
      );
    }
  }
  const reference = `rzb_${crypto.randomUUID().replace(/-/g, "")}`;
  const appBaseUrl = env.APP_BASE_URL ?? "https://www.rizzbase.tech";
  let response;
  try {
    response = await fetch(`${bachsBaseUrl(env.BACHS_API_KEY)}/v1/checkout-sessions`, {
      method: "POST",
      signal: AbortSignal.timeout(15e3),
      headers: {
        authorization: `Bearer ${env.BACHS_API_KEY}`,
        "content-type": "application/json",
        "idempotency-key": reference
      },
      body: JSON.stringify(
        checkoutBody({
          plan,
          userId: user.id,
          email: user.email,
          reference,
          appBaseUrl
        })
      )
    });
  } catch {
    return jsonError(502, "BILLING_UNAVAILABLE", "The payment provider could not be reached. Try again.");
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || typeof payload?.checkout_url !== "string" || !payload.checkout_url.startsWith("https://")) {
    return jsonError(502, "BILLING_UNAVAILABLE", "Checkout could not be created. Try again.");
  }
  await audit(env, null, user.id, "billing.checkout_created", null, plan.code);
  return json({
    checkoutUrl: payload.checkout_url,
    checkoutId: typeof payload.checkout_id === "string" ? payload.checkout_id : null,
    plan: plan.code,
    reference
  });
}
__name(createBillingCheckout, "createBillingCheckout");
async function recordBillingEvent(env, eventId, eventType, userId) {
  await env.DB.prepare(
    "INSERT OR IGNORE INTO billing_events (event_id, event_type, user_id) VALUES (?, ?, ?)"
  ).bind(eventId, eventType, userId).run();
}
__name(recordBillingEvent, "recordBillingEvent");
async function grantPass(env, payment) {
  const claim = await env.DB.prepare(
    `INSERT OR IGNORE INTO billing_pass_payments
       (reference, user_id, plan_code, checkout_id, charge_id, amount,
        currency, granted_until)
     SELECT ?, ?, ?, ?, ?, ?, ?,
       strftime('%Y-%m-%dT%H:%M:%SZ',
         MAX(datetime('now'),
           COALESCE((SELECT MAX(datetime(granted_until))
                     FROM billing_pass_payments WHERE user_id = ?),
                    datetime('now')),
           COALESCE((SELECT datetime(current_period_end)
                     FROM billing_entitlements
                     WHERE user_id = ? AND kind = 'pass'),
                    datetime('now'))),
         '+' || ? || ' days')`
  ).bind(
    payment.reference,
    payment.userId,
    payment.plan.code,
    payment.checkoutId,
    payment.chargeId,
    payment.amount,
    payment.currency,
    payment.userId,
    payment.userId,
    payment.plan.passDays ?? 30
  ).run();
  const stored = await env.DB.prepare(
    "SELECT granted_until FROM billing_pass_payments WHERE reference = ?"
  ).bind(payment.reference).first();
  if (!stored) {
    throw new Error("pass payment claim did not persist");
  }
  const grantedUntil = stored.granted_until;
  const existing = await loadEntitlement(env, payment.userId);
  const subscriptionHoldsRow = existing?.kind === "subscription" && entitlementIsPro({ ...existing, pass_granted_until: null });
  if (!subscriptionHoldsRow) {
    await env.DB.prepare(
      `INSERT INTO billing_entitlements
         (user_id, plan_code, kind, status, currency, current_period_end,
          cancel_at_period_end, bachs_customer_id, bachs_subscription_id,
          last_event_at, updated_at)
       VALUES (?, ?, 'pass', 'active', ?, ?, 0, ?, NULL, ?, datetime('now'))
       ON CONFLICT (user_id) DO UPDATE SET
         plan_code = excluded.plan_code,
         kind = 'pass',
         status = 'active',
         currency = excluded.currency,
         current_period_end = excluded.current_period_end,
         cancel_at_period_end = 0,
         bachs_customer_id = excluded.bachs_customer_id,
         bachs_subscription_id = NULL,
         last_event_at = MAX(COALESCE(billing_entitlements.last_event_at, excluded.last_event_at), excluded.last_event_at),
         updated_at = datetime('now')`
    ).bind(
      payment.userId,
      payment.plan.code,
      payment.plan.currency,
      grantedUntil,
      payment.customerId,
      payment.eventAt
    ).run();
  }
  if ((claim.meta.changes ?? 0) > 0) {
    await audit(
      env,
      null,
      payment.userId,
      "billing.pass_granted",
      null,
      `${payment.plan.code}:${grantedUntil}`
    );
  }
}
__name(grantPass, "grantPass");
async function bachsWebhook(request, env) {
  if (!env.BACHS_WEBHOOK_SECRET) {
    return jsonError(503, "BILLING_UNAVAILABLE", "Billing is not switched on yet.");
  }
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > 1024 * 1024) {
    return jsonError(413, "PAYLOAD_TOO_LARGE", "That delivery is too large.");
  }
  const rawBody = await request.text();
  if (rawBody.length > 1024 * 1024) {
    return jsonError(413, "PAYLOAD_TOO_LARGE", "That delivery is too large.");
  }
  const verified = await verifyBachsSignature(
    rawBody,
    request.headers.get("X-Bachs-Signature-V2"),
    env.BACHS_WEBHOOK_SECRET,
    void 0,
    300,
    {
      timestamp: request.headers.get("X-Bachs-Timestamp"),
      signature: request.headers.get("X-Bachs-Signature")
    }
  );
  if (!verified) {
    return jsonError(400, "INVALID_SIGNATURE", "That delivery did not verify.");
  }
  const event = parseBachsEvent(rawBody);
  if (!event) {
    return jsonError(400, "VALIDATION_FAILED", "That delivery could not be read.");
  }
  const seen = await env.DB.prepare(
    "SELECT event_id FROM billing_events WHERE event_id = ?"
  ).bind(event.id).first();
  if (seen) {
    return json({ ok: true, duplicate: true });
  }
  if (event.type === "customer.subscription.created" || event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    const state = subscriptionStateFromEvent(event);
    if (state && await userExists(env, state.userId)) {
      const existing = await loadEntitlement(env, state.userId);
      if (!eventIsStale(state.eventAt, existing?.last_event_at ?? null)) {
        await env.DB.prepare(
          `INSERT INTO billing_entitlements
             (user_id, plan_code, kind, status, currency, current_period_end,
              cancel_at_period_end, bachs_customer_id, bachs_subscription_id,
              last_event_at, updated_at)
           VALUES (?, ?, 'subscription', ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT (user_id) DO UPDATE SET
             plan_code = excluded.plan_code,
             kind = 'subscription',
             status = excluded.status,
             currency = excluded.currency,
             current_period_end = excluded.current_period_end,
             cancel_at_period_end = excluded.cancel_at_period_end,
             bachs_customer_id = excluded.bachs_customer_id,
             bachs_subscription_id = excluded.bachs_subscription_id,
             last_event_at = excluded.last_event_at,
             updated_at = datetime('now')
           WHERE billing_entitlements.last_event_at IS NULL
              OR excluded.last_event_at >= billing_entitlements.last_event_at`
        ).bind(
          state.userId,
          state.plan.code,
          event.type === "customer.subscription.deleted" ? "canceled" : state.status,
          state.plan.currency,
          state.currentPeriodEnd,
          state.cancelAtPeriodEnd ? 1 : 0,
          state.customerId,
          state.subscriptionId,
          state.eventAt
        ).run();
        await audit(
          env,
          null,
          state.userId,
          "billing.subscription",
          null,
          `${state.plan.code}:${state.status}`
        );
      }
      await recordBillingEvent(env, event.id, event.type, state.userId);
    } else {
      await recordBillingEvent(env, event.id, event.type, null);
    }
    return json({ ok: true });
  }
  if (event.type === "invoice.paid") {
    const invoice = invoicePaidFromEvent(event);
    let userId = null;
    if (invoice) {
      const row = await env.DB.prepare(
        "SELECT user_id, current_period_end, last_event_at FROM billing_entitlements WHERE bachs_subscription_id = ? AND kind = 'subscription'"
      ).bind(invoice.subscriptionId).first();
      if (row) {
        userId = row.user_id;
        if (!eventIsStale(invoice.eventAt, row.last_event_at)) {
          const periodEnd = invoice.periodEnd && (!row.current_period_end || Date.parse(invoice.periodEnd) > Date.parse(row.current_period_end)) ? invoice.periodEnd : row.current_period_end;
          await env.DB.prepare(
            `UPDATE billing_entitlements
             SET status = 'active', current_period_end = ?,
                 last_event_at = ?, updated_at = datetime('now')
             WHERE user_id = ? AND kind = 'subscription'
               AND status IN ('active', 'past_due', 'trialing')`
          ).bind(periodEnd, invoice.eventAt, row.user_id).run();
          await audit(
            env,
            null,
            row.user_id,
            "billing.invoice_paid",
            null,
            periodEnd ?? "period unchanged"
          );
        }
      }
    }
    await recordBillingEvent(env, event.id, event.type, userId);
    return json({ ok: true });
  }
  if (event.type === "collection.succeeded" || event.type === "checkout.completed") {
    if (event.type === "collection.succeeded") {
      const domainPayment = domainPaymentFromEvent(event);
      if (domainPayment) {
        await fulfilDomainOrder(env, domainPayment);
        await recordBillingEvent(env, event.id, event.type, domainPayment.userId);
        return json({ ok: true });
      }
    }
    const topup = topupPaymentFromEvent(event);
    if (topup && await userExists(env, topup.userId)) {
      await creditWalletTopup(env, topup, event.id);
      await recordBillingEvent(env, event.id, event.type, topup.userId);
      return json({ ok: true });
    }
    const payment = event.type === "collection.succeeded" ? passPaymentFromEvent(event) : passPaymentFromCheckoutEvent(event);
    if (payment && await userExists(env, payment.userId)) {
      await grantPass(env, payment);
      await recordBillingEvent(env, event.id, event.type, payment.userId);
      return json({ ok: true });
    }
    const metadata = event.data.metadata && typeof event.data.metadata === "object" ? event.data.metadata : {};
    const namedUser = typeof metadata.rizzbase_user_id === "string" ? metadata.rizzbase_user_id : null;
    if (namedUser && await userExists(env, namedUser)) {
      await audit(
        env,
        null,
        namedUser,
        "billing.collection_unmatched",
        null,
        `${event.type}:${String(event.data.reference ?? "no-reference")}`
      );
      await recordBillingEvent(env, event.id, event.type, namedUser);
    } else {
      await recordBillingEvent(env, event.id, event.type, null);
    }
    return json({ ok: true });
  }
  if (event.type.startsWith("refund.") || event.type.startsWith("dispute.") || event.type === "collection.underpaid" || event.type === "invoice.payment_failed") {
    const metadata = event.data.metadata && typeof event.data.metadata === "object" ? event.data.metadata : {};
    const reversal = topupReversalFromEvent(event);
    if (reversal && await reverseWalletTopup(env, reversal, event.id)) {
      await recordBillingEvent(env, event.id, event.type, reversal.userId);
      return json({ ok: true, recorded: event.type });
    }
    const namedUser = typeof metadata.rizzbase_user_id === "string" ? metadata.rizzbase_user_id : null;
    if (namedUser && await userExists(env, namedUser)) {
      await audit(env, null, namedUser, "billing.money_event", null, event.type);
      await recordBillingEvent(env, event.id, event.type, namedUser);
    } else {
      await recordBillingEvent(env, event.id, event.type, null);
    }
    return json({ ok: true, recorded: event.type });
  }
  await recordBillingEvent(env, event.id, event.type, null);
  return json({ ok: true, ignored: event.type });
}
__name(bachsWebhook, "bachsWebhook");
function agentKeyJson(row) {
  return {
    id: row.id,
    name: row.name,
    prefix: row.key_prefix,
    scopes: parseAgentScopes(row.scopes),
    projectIds: parseProjectAllowlist(row.project_ids),
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
    readOnly: true,
    surface: "mcp"
  };
}
__name(agentKeyJson, "agentKeyJson");
function requireDashboardSession(auth) {
  return auth.sessionId ? null : jsonError(403, "FORBIDDEN", "Sign in to the dashboard to manage agent keys and webhooks.");
}
__name(requireDashboardSession, "requireDashboardSession");
async function createAgentKey(request, env, _params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 80) : null;
  const scopes = body ? cleanAgentScopes(body.scopes) : null;
  const projectIds = body ? cleanProjectAllowlist(body.projectIds) : null;
  const expiresAt = body ? cleanKeyExpiry(body.expiresAt) : void 0;
  if (!body || !name || !scopes || !projectIds || expiresAt === void 0) {
    return jsonError(400, "VALIDATION_FAILED", "Send a name, read only scopes, optional project ids and optional expiry within one year.");
  }
  for (const projectId of projectIds) {
    const project = await loadProject(env, auth.userId, projectId);
    if (!project) return jsonError(404, "NOT_FOUND", "One allowed project does not exist for this account.");
  }
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const plainKey = `rzb_agent_${bytesToHex(rawBytes)}`;
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO agent_keys (id, user_id, name, key_hash, key_prefix, scopes, project_ids, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    id,
    auth.userId,
    name,
    await hashApiKey(plainKey),
    `rzb_agent_${plainKey.slice("rzb_agent_".length, "rzb_agent_".length + 8)}`,
    JSON.stringify(scopes),
    JSON.stringify(projectIds),
    expiresAt
  ).run();
  const row = await env.DB.prepare(
    "SELECT id, user_id, name, key_prefix, scopes, project_ids, expires_at, last_used_at, revoked_at, created_at FROM agent_keys WHERE id = ?"
  ).bind(id).first();
  await audit(env, null, auth.userId, "agent_key.create", null, scopes.join(","));
  return json({ key: { ...agentKeyJson(row), apiKey: plainKey } }, 201);
}
__name(createAgentKey, "createAgentKey");
async function listAgentKeys(_request, env, _params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const result = await env.DB.prepare(
    "SELECT id, user_id, name, key_prefix, scopes, project_ids, expires_at, last_used_at, revoked_at, created_at FROM agent_keys WHERE user_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(auth.userId).all().catch(() => ({ results: [] }));
  return json({ keys: (result.results ?? []).map(agentKeyJson) });
}
__name(listAgentKeys, "listAgentKeys");
async function revokeAgentKey(_request, env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const result = await env.DB.prepare(
    "UPDATE agent_keys SET revoked_at = datetime('now') WHERE id = ? AND user_id = ? AND revoked_at IS NULL"
  ).bind(params.id, auth.userId).run().catch(() => ({ meta: { changes: 0 } }));
  if ((result.meta.changes ?? 0) === 0) {
    const existing = await env.DB.prepare(
      "SELECT id FROM agent_keys WHERE id = ? AND user_id = ?"
    ).bind(params.id, auth.userId).first().catch(() => null);
    if (!existing) return jsonError(404, "NOT_FOUND", "That agent key does not exist.");
  }
  await audit(env, null, auth.userId, "agent_key.revoke", null, params.id);
  return json({ key: { id: params.id, revoked: true } });
}
__name(revokeAgentKey, "revokeAgentKey");
function passportJson(row) {
  return {
    id: row.id,
    name: row.name,
    prefix: row.token_prefix,
    scopes: parsePassportScopes(row.scopes),
    projectIds: parseProjectAllowlist(row.project_ids),
    approvalMode: row.approval_mode,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
    protocol: PASSPORT_PROTOCOL,
    aiOnly: true,
    sessionMinutes: PASSPORT_SESSION_MINUTES
  };
}
__name(passportJson, "passportJson");
function passportGateError() {
  return jsonError(
    503,
    "PASSPORT_GATED",
    "Agent Passport is built and gated off on this deploy. The owner enables it in Worker vars."
  );
}
__name(passportGateError, "passportGateError");
async function createAgentPassport(request, env, _params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  if (!passportEnabled(env.AGENT_PASSPORT_ENABLED)) return passportGateError();
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 80) : null;
  const scopes = body ? cleanPassportScopes(body.scopes) : null;
  const projectIds = body ? cleanProjectAllowlist(body.projectIds) : null;
  const expiryDays = body ? cleanPassportExpiryDays(body.expiryDays) : null;
  if (!body || !name || !scopes || !projectIds || expiryDays === null) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a name, passport scopes, optional project ids and expiryDays from 1 to 90."
    );
  }
  for (const projectId of projectIds) {
    const project = await loadProject(env, auth.userId, projectId);
    if (!project) return jsonError(404, "NOT_FOUND", "One allowed project does not exist for this account.");
  }
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1e3).toISOString();
  const secretBytes = new Uint8Array(32);
  crypto.getRandomValues(secretBytes);
  const secretHex = bytesToHex(secretBytes);
  const manifest = {
    protocol: PASSPORT_PROTOCOL,
    issuer: "https://api.rizzbase.tech",
    audience: "rizzbase-agent-passport",
    passportId: id,
    name,
    scopes,
    projectIds,
    approval: "owner_approval_for_writes",
    expiresAt,
    handshake: {
      start: "POST https://api.rizzbase.tech/agent-passport/handshake/start",
      complete: "POST https://api.rizzbase.tech/agent-passport/handshake/complete",
      proof: "HMAC SHA 256 hex, key is the secret part after the final dot, message lines: protocol, challengeId, nonce, client name, client version, sorted capabilities joined by commas."
    },
    mcp: { endpoint: "https://api.rizzbase.tech/mcp", transport: "streamable http json rpc" },
    rules: passportContextRules()
  };
  const passport = buildPassportToken(manifest, secretHex);
  await env.DB.prepare(
    `INSERT INTO agent_passports
       (id, user_id, name, token_hash, token_prefix, scopes, project_ids, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id,
    auth.userId,
    name,
    await hashApiKey(passport),
    `rzb_passport_v1.${id.slice(0, 8)}`,
    JSON.stringify(scopes),
    JSON.stringify(projectIds),
    expiresAt
  ).run();
  const row = await env.DB.prepare(
    "SELECT id, user_id, name, token_prefix, scopes, project_ids, approval_mode, expires_at, last_used_at, revoked_at, created_at FROM agent_passports WHERE id = ?"
  ).bind(id).first();
  await audit(env, null, auth.userId, "agent_passport.create", null, scopes.join(","));
  return json({
    passport: { ...passportJson(row), token: passport, manifest },
    pastePrompt: `You have a Rizzbase Agent Passport. Decode its manifest, complete the MCP handshake, read rizzbase_context and rizzbase_history first, work only inside its scopes and projects, propose writes for owner approval, and cite receipt ids. Passport: ${passport}`
  }, 201);
}
__name(createAgentPassport, "createAgentPassport");
async function listAgentPassports(_request, env, _params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const result = await env.DB.prepare(
    "SELECT id, user_id, name, token_prefix, scopes, project_ids, approval_mode, expires_at, last_used_at, revoked_at, created_at FROM agent_passports WHERE user_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(auth.userId).all().catch(() => ({ results: [] }));
  return json({
    enabled: passportEnabled(env.AGENT_PASSPORT_ENABLED),
    protocol: PASSPORT_PROTOCOL,
    passports: (result.results ?? []).map(passportJson)
  });
}
__name(listAgentPassports, "listAgentPassports");
async function revokeAgentPassport(_request, env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const result = await env.DB.prepare(
    "UPDATE agent_passports SET revoked_at = datetime('now') WHERE id = ? AND user_id = ? AND revoked_at IS NULL"
  ).bind(params.id, auth.userId).run().catch(() => ({ meta: { changes: 0 } }));
  if ((result.meta.changes ?? 0) === 0) {
    const existing = await env.DB.prepare(
      "SELECT id FROM agent_passports WHERE id = ? AND user_id = ?"
    ).bind(params.id, auth.userId).first().catch(() => null);
    if (!existing) return jsonError(404, "NOT_FOUND", "That Agent Passport does not exist.");
  }
  await env.DB.prepare(
    "UPDATE agent_passport_sessions SET revoked_at = datetime('now') WHERE passport_id = ? AND revoked_at IS NULL"
  ).bind(params.id).run().catch(() => {
  });
  await audit(env, null, auth.userId, "agent_passport.revoke", null, params.id);
  return json({ passport: { id: params.id, revoked: true, sessionsRevoked: true } });
}
__name(revokeAgentPassport, "revokeAgentPassport");
async function loadPassportByToken(env, token) {
  const parsed = parsePassportToken(token);
  if (!parsed) return null;
  const row = await env.DB.prepare(
    `SELECT id, user_id, name, token_prefix, scopes, project_ids, approval_mode,
            expires_at, last_used_at, revoked_at, created_at
       FROM agent_passports
      WHERE id = ? AND token_hash = ? AND revoked_at IS NULL
        AND datetime(expires_at) > datetime('now')`
  ).bind(parsed.manifest.passportId, await hashApiKey(String(token).trim())).first().catch(() => null);
  if (!row) return null;
  return { row, secretHex: parsed.secretHex };
}
__name(loadPassportByToken, "loadPassportByToken");
function passportBrowserRefused(request) {
  return request.headers.get("Origin") ? jsonError(
    403,
    "PASSPORT_BROWSER_FORBIDDEN",
    "Agent Passport handshake belongs to MCP agent clients, never browsers."
  ) : null;
}
__name(passportBrowserRefused, "passportBrowserRefused");
async function passportHandshakeStart(request, env) {
  const browser = passportBrowserRefused(request);
  if (browser) return browser;
  if (!passportEnabled(env.AGENT_PASSPORT_ENABLED)) return passportGateError();
  if (await bucketRateLimited(request, env, "passport:handshake:ip", 30, 900)) {
    return rateLimited();
  }
  const body = await readJsonBody(request);
  const client = body ? cleanPassportClient(body.client) : null;
  const loaded = body ? await loadPassportByToken(env, body.passport) : null;
  if (!body || !client || !loaded) {
    return jsonError(
      401,
      "PASSPORT_INVALID",
      "Send a live Agent Passport and an MCP capable client identity with mcp and tools capabilities."
    );
  }
  const nonceBytes = new Uint8Array(32);
  crypto.getRandomValues(nonceBytes);
  const nonce = bytesToHex(nonceBytes);
  const challengeId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + PASSPORT_CHALLENGE_SECONDS * 1e3).toISOString();
  await env.DB.prepare(
    `INSERT INTO agent_passport_challenges
       (id, passport_id, nonce_hash, client_name, client_version, capabilities, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    challengeId,
    loaded.row.id,
    await hashApiKey(nonce),
    client.name,
    client.version,
    JSON.stringify(client.capabilities),
    expiresAt
  ).run();
  return json({
    protocol: PASSPORT_PROTOCOL,
    challengeId,
    nonce,
    expiresAt,
    proof: "HMAC SHA 256 hex with the passport secret part as key over protocol, challengeId, nonce, client name, client version and sorted capabilities, one per line.",
    complete: "POST /agent-passport/handshake/complete"
  }, 201);
}
__name(passportHandshakeStart, "passportHandshakeStart");
async function passportHmacHex(secretHex, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secretHex),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(message)
  );
  return bytesToHex(new Uint8Array(signature));
}
__name(passportHmacHex, "passportHmacHex");
async function passportHandshakeComplete(request, env) {
  const browser = passportBrowserRefused(request);
  if (browser) return browser;
  if (!passportEnabled(env.AGENT_PASSPORT_ENABLED)) return passportGateError();
  if (await bucketRateLimited(request, env, "passport:handshake:ip", 30, 900)) {
    return rateLimited();
  }
  const body = await readJsonBody(request);
  const client = body ? cleanPassportClient(body.client) : null;
  const loaded = body ? await loadPassportByToken(env, body.passport) : null;
  const challengeId = body && typeof body.challengeId === "string" ? body.challengeId : "";
  const nonce = body && typeof body.nonce === "string" ? body.nonce : "";
  const proof = body && typeof body.proof === "string" ? body.proof.toLowerCase() : "";
  if (!body || !client || !loaded || !challengeId || !nonce || !/^[0-9a-f]{64}$/.test(proof)) {
    return jsonError(401, "PASSPORT_PROOF_FAILED", "That Agent Passport proof failed.");
  }
  const challenge = await env.DB.prepare(
    `SELECT id, client_name, client_version, capabilities FROM agent_passport_challenges
      WHERE id = ? AND passport_id = ? AND nonce_hash = ?
        AND used_at IS NULL AND datetime(expires_at) > datetime('now')`
  ).bind(challengeId, loaded.row.id, await hashApiKey(nonce)).first().catch(() => null);
  if (!challenge || challenge.client_name !== client.name || challenge.client_version !== client.version) {
    return jsonError(401, "PASSPORT_PROOF_FAILED", "That Agent Passport proof failed.");
  }
  const expected = await passportHmacHex(
    loaded.secretHex,
    passportProofMessage(challengeId, nonce, client)
  );
  const expectedBytes = hexToBytes(expected);
  const proofBytes = hexToBytes(proof);
  if (!expectedBytes || !proofBytes || !constantTimeEqual(expectedBytes, proofBytes)) {
    return jsonError(401, "PASSPORT_PROOF_FAILED", "That Agent Passport proof failed.");
  }
  const claimed = await env.DB.prepare(
    "UPDATE agent_passport_challenges SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL"
  ).bind(challengeId).run();
  if ((claimed.meta.changes ?? 0) === 0) {
    return jsonError(401, "PASSPORT_PROOF_FAILED", "That Agent Passport proof failed.");
  }
  const sessionBytes = new Uint8Array(32);
  crypto.getRandomValues(sessionBytes);
  const sessionToken = `rzb_agent_session_${bytesToHex(sessionBytes)}`;
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(
    Date.now() + PASSPORT_SESSION_MINUTES * 60 * 1e3
  ).toISOString();
  await env.DB.prepare(
    `INSERT INTO agent_passport_sessions
       (id, passport_id, user_id, token_hash, scopes, project_ids, client_name, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    sessionId,
    loaded.row.id,
    loaded.row.user_id,
    await hashApiKey(sessionToken),
    loaded.row.scopes,
    loaded.row.project_ids,
    client.name,
    expiresAt
  ).run();
  await env.DB.prepare(
    "UPDATE agent_passports SET last_used_at = datetime('now') WHERE id = ?"
  ).bind(loaded.row.id).run().catch(() => {
  });
  const auth = {
    userId: loaded.row.user_id,
    keyId: sessionId,
    passportId: loaded.row.id,
    passportSessionId: sessionId,
    passportScopes: parsePassportScopes(loaded.row.scopes),
    passportProjectIds: parseProjectAllowlist(loaded.row.project_ids),
    passportClientName: client.name
  };
  const receipt = await writePassportReceipt(env, auth, "passport.handshake", null, {
    client: client.name,
    version: client.version
  });
  return json({
    protocol: PASSPORT_PROTOCOL,
    session: { token: sessionToken, expiresAt, minutes: PASSPORT_SESSION_MINUTES },
    mcp: { endpoint: "https://api.rizzbase.tech/mcp", authHeader: "X-Api-Key" },
    scopes: auth.passportScopes,
    projectIds: auth.passportProjectIds,
    context: await passportContextPayload(env, auth),
    receipt
  }, 201);
}
__name(passportHandshakeComplete, "passportHandshakeComplete");
async function passportProjects(env, auth) {
  const result = await env.DB.prepare(
    `SELECT p.id, p.user_id, p.name, p.r2_key, p.size_bytes, p.version,
            p.organisation_id, p.created_at, p.updated_at, m.role AS role
       FROM projects p JOIN project_members m
         ON m.project_id = p.id AND m.user_id = ?
      ORDER BY p.updated_at DESC LIMIT 100`
  ).bind(auth.userId).all().catch(() => ({ results: [] }));
  const allowed = auth.passportProjectIds ?? [];
  return (result.results ?? []).filter((row) => allowed.length === 0 || allowed.includes(row.id));
}
__name(passportProjects, "passportProjects");
async function passportHistoryPayload(env, auth, limit = 50) {
  const projects = await passportProjects(env, auth);
  const projectIds = new Set(projects.map((project) => project.id));
  const result = await env.DB.prepare(
    `SELECT id, project_id, action, detail, created_at FROM audit_events
      WHERE actor_user_id = ? OR project_id IN (
        SELECT project_id FROM project_members WHERE user_id = ?
      )
      ORDER BY created_at DESC LIMIT 200`
  ).bind(auth.userId, auth.userId).all().catch(() => ({ results: [] }));
  return {
    history: (result.results ?? []).filter((row) => row.project_id === null || projectIds.has(row.project_id)).slice(0, Math.max(1, Math.min(limit, 100))).map((row) => ({
      id: row.id,
      projectId: row.project_id,
      action: row.action,
      detail: row.detail,
      createdAt: row.created_at
    }))
  };
}
__name(passportHistoryPayload, "passportHistoryPayload");
async function passportContextPayload(env, auth) {
  const [user, usage, projects, history] = await Promise.all([
    env.DB.prepare("SELECT email, created_at, email_verified_at FROM users WHERE id = ?").bind(auth.userId).first().catch(() => null),
    usagePayload(env, auth.userId),
    passportProjects(env, auth),
    passportHistoryPayload(env, auth, 20)
  ]);
  return {
    protocol: PASSPORT_PROTOCOL,
    account: user ? {
      email: user.email,
      createdAt: user.created_at,
      emailVerified: Boolean(user.email_verified_at)
    } : null,
    passport: {
      id: auth.passportId,
      client: auth.passportClientName,
      scopes: auth.passportScopes ?? [],
      projectIds: auth.passportProjectIds ?? [],
      approval: "owner_approval_for_writes",
      sessionMinutes: PASSPORT_SESSION_MINUTES
    },
    usage,
    projects: projects.map(projectJson),
    recentHistory: history.history,
    rules: passportContextRules(),
    nextActions: [
      "Read history before proposing a change.",
      "Check project metadata and collections for the named project.",
      "Propose writes with rizzbase_action_propose and wait for owner approval.",
      "Report receipt ids for every tool call you make."
    ]
  };
}
__name(passportContextPayload, "passportContextPayload");
function passportReceiptJson(row) {
  return {
    id: row.id,
    passportId: row.passport_id,
    sessionId: row.session_id,
    action: row.action,
    projectId: row.project_id,
    detailHash: row.detail_hash,
    prevHash: row.prev_hash,
    receiptHash: row.receipt_hash,
    createdAt: row.created_at
  };
}
__name(passportReceiptJson, "passportReceiptJson");
async function writePassportReceipt(env, auth, action, projectId, detail) {
  if (!auth.passportId) return null;
  const previous = await env.DB.prepare(
    `SELECT receipt_hash FROM agent_passport_receipts
      WHERE passport_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`
  ).bind(auth.passportId).first().catch(() => null);
  const prevHash = previous?.receipt_hash ?? "genesis";
  const detailHash = await hashApiKey(JSON.stringify(detail ?? {}));
  const id = crypto.randomUUID();
  const receiptHash = await hashApiKey(
    [
      prevHash,
      id,
      auth.passportId,
      auth.passportSessionId ?? "",
      action,
      projectId ?? "",
      detailHash
    ].join("\n")
  );
  await env.DB.prepare(
    `INSERT INTO agent_passport_receipts
       (id, passport_id, session_id, user_id, action, project_id,
        detail_hash, prev_hash, receipt_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id,
    auth.passportId,
    auth.passportSessionId ?? null,
    auth.userId,
    action,
    projectId,
    detailHash,
    prevHash,
    receiptHash
  ).run().catch(() => {
  });
  const row = await env.DB.prepare(
    `SELECT id, passport_id, session_id, action, project_id, detail_hash,
            prev_hash, receipt_hash, created_at
       FROM agent_passport_receipts WHERE id = ?`
  ).bind(id).first().catch(() => null);
  return row ? passportReceiptJson(row) : {
    id,
    passportId: auth.passportId,
    action,
    projectId,
    detailHash,
    prevHash,
    receiptHash
  };
}
__name(writePassportReceipt, "writePassportReceipt");
async function passportReceiptsPayload(env, passportId, limit = 50) {
  const result = await env.DB.prepare(
    `SELECT id, passport_id, session_id, action, project_id, detail_hash,
            prev_hash, receipt_hash, created_at
       FROM agent_passport_receipts WHERE passport_id = ?
      ORDER BY created_at DESC, rowid DESC LIMIT ?`
  ).bind(passportId, Math.max(1, Math.min(limit, 100))).all().catch(() => ({ results: [] }));
  return { receipts: (result.results ?? []).map(passportReceiptJson) };
}
__name(passportReceiptsPayload, "passportReceiptsPayload");
async function listPassportReceipts(_request, env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const passport = await env.DB.prepare(
    "SELECT id FROM agent_passports WHERE id = ? AND user_id = ?"
  ).bind(params.id, auth.userId).first().catch(() => null);
  if (!passport) return jsonError(404, "NOT_FOUND", "That Agent Passport does not exist.");
  return json(await passportReceiptsPayload(env, params.id, 100));
}
__name(listPassportReceipts, "listPassportReceipts");
async function passportContextRoute(_request, env, _params, auth) {
  if (!auth?.passportId) return forbidden();
  if (!(auth.passportScopes ?? []).includes("context:read")) return forbidden();
  return json({ context: await passportContextPayload(env, auth) });
}
__name(passportContextRoute, "passportContextRoute");
async function passportHistoryRoute(_request, env, _params, auth) {
  if (!auth?.passportId) return forbidden();
  if (!(auth.passportScopes ?? []).includes("history:read")) return forbidden();
  return json(await passportHistoryPayload(env, auth, 100));
}
__name(passportHistoryRoute, "passportHistoryRoute");
async function passportReceiptsRoute(_request, env, _params, auth) {
  if (!auth?.passportId) return forbidden();
  if (!(auth.passportScopes ?? []).includes("receipts:read")) return forbidden();
  return json(await passportReceiptsPayload(env, auth.passportId, 100));
}
__name(passportReceiptsRoute, "passportReceiptsRoute");
function changeEventJson(row) {
  return {
    seq: row.seq,
    ...changeEventPayload({
      id: row.id,
      type: row.event_type,
      projectId: row.project_id,
      collection: row.collection,
      recordId: row.record_id,
      objectId: row.object_id,
      version: row.version,
      sizeBytes: row.size_bytes,
      actorKind: row.actor_kind,
      createdAt: row.created_at
    })
  };
}
__name(changeEventJson, "changeEventJson");
function actorKind(auth) {
  if (auth.appUserId) return "app_user";
  if (auth.projectKeyType) return auth.projectKeyType;
  if (auth.machineKeyId) return "machine";
  if (auth.passportId) return "agent_passport";
  if (auth.agentKeyId) return "agent";
  if (auth.sessionId) return "dashboard";
  return "account_key";
}
__name(actorKind, "actorKind");
async function signWebhook(secretHash, timestamp, body) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secretHash),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${body}`)
  );
  return bytesToHex(new Uint8Array(signature));
}
__name(signWebhook, "signWebhook");
function webhookJson(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    url: row.url,
    secretPrefix: row.secret_prefix,
    events: parseWebhookEvents(row.events),
    enabled: row.enabled === 1,
    failureCount: row.failure_count,
    lastStatus: row.last_status,
    lastAttemptAt: row.last_attempt_at,
    lastSuccessAt: row.last_success_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}
__name(webhookJson, "webhookJson");
async function deliverWebhook(env, webhook, payload) {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1e3));
  let status = null;
  let error = null;
  const capHash = await hashApiKey(`webhook:${webhook.id}`);
  const windowStart = Math.floor(Date.now() / 6e4);
  await env.DB.prepare(
    "INSERT INTO direct_rate_limits (bucket_hash, window_start, request_count) VALUES (?, ?, 1) ON CONFLICT (bucket_hash, window_start) DO UPDATE SET request_count = request_count + 1"
  ).bind(capHash, windowStart).run().catch(() => {
  });
  const capRow = await env.DB.prepare(
    "SELECT request_count FROM direct_rate_limits WHERE bucket_hash = ? AND window_start = ?"
  ).bind(capHash, windowStart).first().catch(() => null);
  if ((capRow?.request_count ?? 0) > 120) {
    return { delivered: false, status: null, error: "Delivery rate cap reached for this webhook." };
  }
  try {
    const response = await fetch(cleanWebhookUrl(webhook.url) ?? "", {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(5e3),
      headers: {
        "content-type": "application/json",
        "user-agent": "Rizzbase-Webhooks/1.0",
        "x-rizzbase-event": String(payload.type),
        "x-rizzbase-event-id": String(payload.id),
        "x-rizzbase-timestamp": timestamp,
        "x-rizzbase-signature": `sha256=${await signWebhook(webhook.secret_hash, timestamp, body)}`
      },
      body
    });
    status = response.status;
    if (status < 200 || status >= 300) error = `Receiver answered ${status}.`;
  } catch (caught) {
    error = caught instanceof Error ? caught.message.slice(0, 240) : "Delivery failed.";
  }
  const delivered = status !== null && status >= 200 && status < 300;
  await env.DB.prepare(
    "INSERT INTO webhook_deliveries (id, webhook_id, project_id, event_id, event_type, status, response_status, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    crypto.randomUUID(),
    webhook.id,
    webhook.project_id,
    String(payload.id),
    String(payload.type),
    delivered ? "delivered" : "failed",
    status,
    error
  ).run().catch(() => {
  });
  await env.DB.prepare(
    delivered ? "UPDATE project_webhooks SET failure_count = 0, last_status = ?, last_attempt_at = datetime('now'), last_success_at = datetime('now'), updated_at = datetime('now') WHERE id = ?" : "UPDATE project_webhooks SET failure_count = failure_count + 1, enabled = CASE WHEN failure_count + 1 >= 20 THEN 0 ELSE enabled END, last_status = ?, last_attempt_at = datetime('now'), updated_at = datetime('now') WHERE id = ?"
  ).bind(status, webhook.id).run().catch(() => {
  });
  return { delivered, status, error };
}
__name(deliverWebhook, "deliverWebhook");
async function emitChangeEvent(env, auth, input) {
  const id = crypto.randomUUID();
  const createdAt = (/* @__PURE__ */ new Date()).toISOString();
  let row = null;
  try {
    await env.DB.prepare(
      "INSERT INTO project_change_events (id, project_id, event_type, collection, record_id, object_id, version, size_bytes, actor_kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(
      id,
      input.projectId,
      input.type,
      input.collection ?? null,
      input.recordId ?? null,
      input.objectId ?? null,
      input.version ?? null,
      input.sizeBytes ?? null,
      actorKind(auth),
      createdAt
    ).run();
    row = await env.DB.prepare(
      "SELECT seq, id, project_id, event_type, collection, record_id, object_id, version, size_bytes, actor_kind, created_at FROM project_change_events WHERE id = ?"
    ).bind(id).first();
  } catch {
    return null;
  }
  const payload = row ? changeEventJson(row) : { ...changeEventPayload({
    id,
    type: input.type,
    projectId: input.projectId,
    collection: input.collection ?? null,
    recordId: input.recordId ?? null,
    objectId: input.objectId ?? null,
    version: input.version ?? null,
    sizeBytes: input.sizeBytes ?? null,
    actorKind: actorKind(auth),
    createdAt
  }) };
  if (input.notify !== false) {
    await notifyRoom(env, { ...payload, projectId: input.projectId }).catch(() => {
    });
  }
  if (input.type !== "webhook.test") {
    const hooks = await env.DB.prepare(
      "SELECT id, project_id, user_id, name, url, secret_hash, secret_prefix, events, enabled, failure_count, last_status, last_attempt_at, last_success_at, created_at, updated_at FROM project_webhooks WHERE project_id = ? AND enabled = 1 ORDER BY created_at LIMIT 20"
    ).bind(input.projectId).all().catch(() => ({ results: [] }));
    const matching = (hooks.results ?? []).filter(
      (hook) => parseWebhookEvents(hook.events).includes(input.type)
    );
    await Promise.allSettled(matching.map((hook) => deliverWebhook(env, hook, payload)));
    await runChangeFunctions(env, input.projectId, payload);
  }
  return payload;
}
__name(emitChangeEvent, "emitChangeEvent");
async function listChangeEvents(request, env, params, auth) {
  if (auth.agentKeyId || auth.appUserId || auth.projectKeyType) return forbidden();
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const url = new URL(request.url);
  const sinceRaw = url.searchParams.get("since") ?? "0";
  const limitRaw = url.searchParams.get("limit") ?? "100";
  if (!/^\d+$/.test(sinceRaw) || !/^\d+$/.test(limitRaw)) {
    return jsonError(400, "VALIDATION_FAILED", "Send since and limit as plain numbers.");
  }
  const since = Number(sinceRaw);
  const limit = Number(limitRaw);
  if (!Number.isSafeInteger(since) || limit < 1 || limit > 500) {
    return jsonError(400, "VALIDATION_FAILED", "Send limit from 1 to 500.");
  }
  const result = await env.DB.prepare(
    "SELECT seq, id, project_id, event_type, collection, record_id, object_id, version, size_bytes, actor_kind, created_at FROM project_change_events WHERE project_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?"
  ).bind(project.id, since, limit).all().catch(() => ({ results: [] }));
  const events = (result.results ?? []).map(changeEventJson);
  return json({
    projectId: project.id,
    events,
    nextSince: events.length ? events[events.length - 1].seq : since,
    sealedBoundary: "Metadata only. Record content stays sealed on user devices."
  });
}
__name(listChangeEvents, "listChangeEvents");
async function requireWebhookManager(env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  return project;
}
__name(requireWebhookManager, "requireWebhookManager");
async function createWebhook(request, env, params, auth) {
  const project = await requireWebhookManager(env, params, auth);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 80) : null;
  const url = body ? cleanWebhookUrl(body.url) : null;
  const events = body ? cleanWebhookEvents(body.events) : null;
  if (!body || !name || !url || !events) {
    return jsonError(400, "VALIDATION_FAILED", "Send a name, one public https URL and known sealed record events.");
  }
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const secret = `rzb_whsec_${bytesToHex(rawBytes)}`;
  const id = crypto.randomUUID();
  const inserted = await env.DB.prepare(
    `INSERT INTO project_webhooks (id, project_id, user_id, name, url, secret_hash, secret_prefix, events)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM project_webhooks WHERE project_id = ?) < 20`
  ).bind(
    id,
    project.id,
    auth.userId,
    name,
    url,
    await hashApiKey(secret),
    `rzb_whsec_${secret.slice("rzb_whsec_".length, "rzb_whsec_".length + 8)}`,
    JSON.stringify(events),
    project.id
  ).run();
  if ((inserted.meta.changes ?? 0) === 0) {
    return jsonError(409, "WEBHOOK_LIMIT_REACHED", "This project already has 20 webhooks. Delete one before adding another.");
  }
  const row = await env.DB.prepare(
    "SELECT id, project_id, user_id, name, url, secret_hash, secret_prefix, events, enabled, failure_count, last_status, last_attempt_at, last_success_at, created_at, updated_at FROM project_webhooks WHERE id = ?"
  ).bind(id).first();
  await audit(env, project.id, auth.userId, "webhook.create", null, events.join(","));
  return json({
    webhook: { ...webhookJson(row), secret },
    signing: "Verify x-rizzbase-signature as HMAC SHA256 over timestamp dot body, keyed by the SHA256 hex of the secret shown once."
  }, 201);
}
__name(createWebhook, "createWebhook");
async function listWebhooks(_request, env, params, auth) {
  const project = await requireWebhookManager(env, params, auth);
  if (project instanceof Response) return project;
  const result = await env.DB.prepare(
    "SELECT id, project_id, user_id, name, url, secret_hash, secret_prefix, events, enabled, failure_count, last_status, last_attempt_at, last_success_at, created_at, updated_at FROM project_webhooks WHERE project_id = ? ORDER BY created_at DESC LIMIT 20"
  ).bind(project.id).all().catch(() => ({ results: [] }));
  return json({ webhooks: (result.results ?? []).map(webhookJson) });
}
__name(listWebhooks, "listWebhooks");
async function updateWebhook(request, env, params, auth) {
  const project = await requireWebhookManager(env, params, auth);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  if (!body || typeof body.enabled !== "boolean") {
    return jsonError(400, "VALIDATION_FAILED", "Send enabled as true or false.");
  }
  const result = await env.DB.prepare(
    "UPDATE project_webhooks SET enabled = ?, updated_at = datetime('now') WHERE id = ? AND project_id = ?"
  ).bind(body.enabled ? 1 : 0, params.webhookId, project.id).run().catch(() => ({ meta: { changes: 0 } }));
  if ((result.meta.changes ?? 0) === 0) return jsonError(404, "NOT_FOUND", "That webhook does not exist.");
  const row = await env.DB.prepare(
    "SELECT id, project_id, user_id, name, url, secret_hash, secret_prefix, events, enabled, failure_count, last_status, last_attempt_at, last_success_at, created_at, updated_at FROM project_webhooks WHERE id = ? AND project_id = ?"
  ).bind(params.webhookId, project.id).first();
  return json({ webhook: webhookJson(row) });
}
__name(updateWebhook, "updateWebhook");
async function deleteWebhook(_request, env, params, auth) {
  const project = await requireWebhookManager(env, params, auth);
  if (project instanceof Response) return project;
  await env.DB.prepare(
    "DELETE FROM webhook_deliveries WHERE webhook_id = ? AND project_id = ?"
  ).bind(params.webhookId, project.id).run().catch(() => {
  });
  const result = await env.DB.prepare(
    "DELETE FROM project_webhooks WHERE id = ? AND project_id = ?"
  ).bind(params.webhookId, project.id).run().catch(() => ({ meta: { changes: 0 } }));
  if ((result.meta.changes ?? 0) === 0) return jsonError(404, "NOT_FOUND", "That webhook does not exist.");
  await audit(env, project.id, auth.userId, "webhook.delete", null, params.webhookId);
  return json({ webhook: { id: params.webhookId, deleted: true } });
}
__name(deleteWebhook, "deleteWebhook");
async function testWebhook(_request, env, params, auth) {
  const project = await requireWebhookManager(env, params, auth);
  if (project instanceof Response) return project;
  const row = await env.DB.prepare(
    "SELECT id, project_id, user_id, name, url, secret_hash, secret_prefix, events, enabled, failure_count, last_status, last_attempt_at, last_success_at, created_at, updated_at FROM project_webhooks WHERE id = ? AND project_id = ?"
  ).bind(params.webhookId, project.id).first().catch(() => null);
  if (!row) return jsonError(404, "NOT_FOUND", "That webhook does not exist.");
  const payload = await emitChangeEvent(env, auth, {
    projectId: project.id,
    type: "webhook.test"
  });
  const delivery = await deliverWebhook(env, row, payload ?? {});
  return json({ delivery, event: payload });
}
__name(testWebhook, "testWebhook");
async function listWebhookDeliveries(_request, env, params, auth) {
  const project = await requireWebhookManager(env, params, auth);
  if (project instanceof Response) return project;
  const result = await env.DB.prepare(
    "SELECT id, webhook_id, project_id, event_id, event_type, status, response_status, error, created_at FROM webhook_deliveries WHERE webhook_id = ? AND project_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(params.webhookId, project.id).all().catch(() => ({ results: [] }));
  return json({
    deliveries: (result.results ?? []).map((row) => ({
      id: row.id,
      webhookId: row.webhook_id,
      projectId: row.project_id,
      eventId: row.event_id,
      eventType: row.event_type,
      status: row.status,
      responseStatus: row.response_status,
      error: row.error,
      createdAt: row.created_at
    }))
  });
}
__name(listWebhookDeliveries, "listWebhookDeliveries");
async function scalarCount(env, sql, args, field = "n") {
  try {
    const row = await env.DB.prepare(sql).bind(...args).first();
    return Number(row?.[field] ?? row?.total ?? 0) || 0;
  } catch {
    return 0;
  }
}
__name(scalarCount, "scalarCount");
async function scalarText(env, sql, args, field = "value") {
  try {
    const row = await env.DB.prepare(sql).bind(...args).first();
    return row?.[field] ?? null;
  } catch {
    return null;
  }
}
__name(scalarText, "scalarText");
async function usagePayload(env, userId) {
  const entitlement = await loadEntitlement(env, userId);
  const pro = entitlementIsPro(entitlement);
  const limits = limitsFor(entitlement);
  const [
    projectCount,
    memberProjectCount,
    projectFileBytes,
    objectBytes,
    recordBytes,
    packBytes,
    siteBytes,
    sealedRecordCount,
    collectionCount,
    activeAccountKeys,
    activeProjectKeys,
    activeAgentKeys,
    activeMachineKeys,
    organisationCount,
    teamMemberCount,
    appUserCount,
    lastWriteAt
  ] = await Promise.all([
    scalarCount(env, "SELECT COUNT(*) AS n FROM projects WHERE user_id = ?", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM project_members WHERE user_id = ?", [userId]),
    scalarCount(env, "SELECT COALESCE(SUM(size_bytes), 0) AS n FROM projects WHERE user_id = ?", [userId]),
    scalarCount(env, "SELECT COALESCE(SUM(size_bytes), 0) AS n FROM storage_objects WHERE user_id = ?", [userId]),
    scalarCount(env, "SELECT COALESCE(SUM(r.size_bytes), 0) AS n FROM project_records r JOIN projects p ON p.id = r.project_id WHERE p.user_id = ?", [userId]),
    scalarCount(env, "SELECT COALESCE(SUM(c.size_bytes), 0) AS n FROM change_packs c JOIN projects p ON p.id = c.project_id WHERE p.user_id = ?", [userId]),
    scalarCount(env, "SELECT COALESCE(SUM(d.total_bytes), 0) AS n FROM site_deploys d JOIN projects p ON p.id = d.project_id WHERE p.user_id = ?", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM project_records r JOIN projects p ON p.id = r.project_id WHERE p.user_id = ?", [userId]),
    scalarCount(env, "SELECT COUNT(DISTINCT r.project_id || ':' || r.collection) AS n FROM project_records r JOIN projects p ON p.id = r.project_id WHERE p.user_id = ?", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM project_keys WHERE user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM agent_keys WHERE user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM machine_keys WHERE user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM organisation_members WHERE user_id = ?", [userId]),
    scalarCount(env, "SELECT COUNT(DISTINCT m.user_id) AS n FROM project_members m JOIN projects p ON p.id = m.project_id WHERE p.user_id = ? AND m.user_id <> ?", [userId, userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM app_users a JOIN projects p ON p.id = a.project_id WHERE p.user_id = ?", [userId]),
    scalarText(env, "SELECT MAX(updated_at) AS value FROM projects WHERE user_id = ?", [userId])
  ]);
  const storageBytes = projectFileBytes + objectBytes + recordBytes + packBytes + siteBytes;
  const [branchCount, previewCount, snapshotCount, snapshotBytes, seats, monthRows, paygRow] = await Promise.all([
    scalarCount(env, "SELECT COUNT(*) AS n FROM projects WHERE user_id = ? AND kind = 'branch'", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM projects WHERE user_id = ? AND kind = 'preview' AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM project_snapshots WHERE user_id = ? AND kind = 'manual'", [userId]),
    scalarCount(env, "SELECT COALESCE(SUM(size_bytes + manifest_bytes), 0) AS n FROM project_snapshots WHERE user_id = ?", [userId]),
    scalarCount(env, "SELECT COUNT(DISTINCT user_id) AS n FROM (SELECT m.user_id AS user_id FROM project_members m JOIN projects p ON p.id = m.project_id WHERE p.user_id = ? UNION SELECT om.user_id FROM organisation_members om JOIN organisations o ON o.id = om.organisation_id WHERE o.created_by = ?)", [userId, userId]).catch(() => teamMemberCount + 1),
    env.DB.prepare("SELECT kind, COALESCE(SUM(bytes),0) AS bytes, COALESCE(SUM(ops),0) AS ops FROM usage_events WHERE user_id = ? AND created_at >= datetime('now','start of month') GROUP BY kind").bind(userId).all().catch(() => ({ results: [] })),
    env.DB.prepare("SELECT enabled, monthly_cap_cents, currency, charging_enabled FROM payg_settings WHERE user_id = ?").bind(userId).first().catch(() => null)
  ]);
  const month = {};
  for (const row of monthRows.results ?? []) month[row.kind] = { bytes: row.bytes, ops: row.ops };
  const syncOpsMonth = (month.sync_push?.ops ?? 0) + (month.sync_pull?.ops ?? 0);
  const bandwidthBytesMonth = Object.values(month).reduce((sum, row) => sum + row.bytes, 0);
  const paygEstimate = paygEstimateCents({
    storageBytes: storageBytes + snapshotBytes,
    storageLimitBytes: limits.storageLimitBytes,
    bandwidthBytes: bandwidthBytesMonth,
    syncOps: syncOpsMonth,
    projectCount,
    projectLimit: limits.projectLimit,
    branchPreviewCount: branchCount + previewCount,
    snapshotBytes
  });
  return {
    plan: pro ? "pro" : "free",
    projectCount,
    memberProjectCount,
    projectLimit: limits.projectLimit,
    storageBytes,
    storageLimitBytes: limits.storageLimitBytes,
    storage: {
      projectFileBytes,
      sealedObjectBytes: objectBytes,
      sealedRecordBytes: recordBytes,
      changePackBytes: packBytes,
      siteDeployBytes: siteBytes
    },
    sealedRecordCount,
    collectionCount,
    activeAccountKeys,
    activeProjectKeys,
    activeAgentKeys,
    activeMachineKeys,
    organisationCount,
    teamMemberCount,
    appUserCount,
    lastWriteAt,
    branches: { count: branchCount, previews: previewCount, limits: branchLimits(pro) },
    snapshots: { count: snapshotCount, bytes: snapshotBytes },
    seats: { count: seats, limit: null, note: "Seats are counted plainly. No seat cap is enforced today." },
    sync: { opsThisMonth: syncOpsMonth, bandwidthBytesThisMonth: bandwidthBytesMonth, byKindThisMonth: month },
    payAsYouGo: {
      enabled: Boolean(paygRow?.enabled),
      monthlyCapCents: paygRow?.monthly_cap_cents ?? null,
      currency: paygRow?.currency ?? "USD",
      estimateCentsThisMonth: paygEstimate.totalCents,
      estimateLinesCents: paygEstimate.lines,
      rates: PAYG_RATES,
      cap: paygCapState(paygEstimate.totalCents, paygRow?.monthly_cap_cents ?? null),
      chargingEnabled: Boolean(paygRow?.charging_enabled),
      charging: paygRow?.charging_enabled ? "enabled" : "off",
      note: paygRow?.charging_enabled ? "Charging is on for this account. Settlement debits only the unpaid part of the estimate, only within your cap, and only when available USD balance covers it." : "Charging is off for this account. Enable pay as you go to turn it on, subject to your cap and available USD balance."
    },
    limits: PLAN_LIMIT_TABLE,
    sealedBoundary: {
      serverReadsRecordContent: false,
      dashboardReadsRecordContent: false,
      storedForms: ["encrypted project file", "sealed records", "sealed objects", "sealed change packs"],
      metadataOnly: ["project name", "collection label", "record id", "size", "version", "time", "role", "key prefix"]
    },
    billing: {
      dollar: "Pro is 5 dollars monthly or 50 dollars yearly by automatic subscription.",
      nigeria: "Nigeria Pro is 7500 naira for 30 days or 75000 naira yearly by manual renewal pass.",
      lapse: "A lapsed plan returns to Free limits. Data is not deleted for a billing lapse."
    }
  };
}
__name(usagePayload, "usagePayload");
function bytesToBase642(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return btoa(binary);
}
__name(bytesToBase642, "bytesToBase64");
async function r2Base64(env, key) {
  const object = await env.PROJECTS.get(key);
  if (!object) return null;
  return bytesToBase642(new Uint8Array(await object.arrayBuffer()));
}
__name(r2Base64, "r2Base64");
var EXPORT_LIMIT_BYTES = 25 * 1024 * 1024;
async function exportProject(_request, env, params, auth) {
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (project.role !== "owner") {
    return jsonError(403, "FORBIDDEN", "Only the project owner can export the sealed project bundle.");
  }
  const records = await env.DB.prepare(
    "SELECT collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? ORDER BY collection, record_id LIMIT 10001"
  ).bind(project.id).all().catch(() => ({ results: [] }));
  const objects = await env.DB.prepare(
    "SELECT object_id, r2_key, size_bytes, created_at, updated_at FROM storage_objects WHERE project_id = ? ORDER BY object_id LIMIT 501"
  ).bind(project.id).all().catch(() => ({ results: [] }));
  const packs = await env.DB.prepare(
    "SELECT id, base_version, version, device_id, r2_key, size_bytes, created_at FROM change_packs WHERE project_id = ? ORDER BY version LIMIT 1001"
  ).bind(project.id).all().catch(() => ({ results: [] }));
  if (records.results.length > 1e4 || objects.results.length > 500 || packs.results.length > 1e3) {
    return jsonError(413, "EXPORT_TOO_LARGE", "This project is too large for one bundle. Download the .rizz file and sealed objects in parts.");
  }
  const totalBytes = project.size_bytes + records.results.reduce((sum, row) => sum + Number(row.size_bytes ?? 0), 0) + objects.results.reduce((sum, row) => sum + Number(row.size_bytes ?? 0), 0) + packs.results.reduce((sum, row) => sum + Number(row.size_bytes ?? 0), 0);
  if (totalBytes > EXPORT_LIMIT_BYTES) {
    return jsonError(413, "EXPORT_TOO_LARGE", "This sealed export is over 25 MB. Download the .rizz file and sealed objects in parts.");
  }
  const members = await env.DB.prepare(
    "SELECT u.email, m.role, m.created_at FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.created_at"
  ).bind(project.id).all().catch(() => ({ results: [] }));
  const keys = await env.DB.prepare(
    "SELECT id, name, key_type, key_prefix, scopes, allowed_origins, expires_at, last_used_at, revoked_at, created_at FROM project_keys WHERE project_id = ? ORDER BY created_at"
  ).bind(project.id).all().catch(() => ({ results: [] }));
  const appUsers = await env.DB.prepare(
    "SELECT id, email, display_name, role, status, is_anonymous, external_id, source, auth_provider, created_at, updated_at, last_login_at FROM app_users WHERE project_id = ? ORDER BY created_at LIMIT 10000"
  ).bind(project.id).all().catch(() => ({ results: [] }));
  const rules = await env.DB.prepare(
    "SELECT preset, updated_at FROM project_rule_presets WHERE project_id = ?"
  ).bind(project.id).first().catch(() => null);
  const bundle = {
    format: "rizzbase.sealed-export.v1",
    exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
    sealedBoundary: "This bundle holds ciphertext and metadata only. Open the .rizz file locally with the project passphrase. Sealed records open locally with the record passphrase.",
    project: projectJson(project),
    projectFile: project.size_bytes > 0 ? {
      encoding: "base64",
      sizeBytes: project.size_bytes,
      data: await r2Base64(env, project.r2_key)
    } : null,
    records: records.results.map((row) => ({
      collection: row.collection,
      id: row.record_id,
      sealed: row.sealed,
      sizeBytes: row.size_bytes,
      version: row.version,
      ownerAppUserId: row.owner_app_user_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    })),
    objects: await Promise.all(objects.results.map(async (row) => ({
      id: row.object_id,
      encoding: "base64",
      sizeBytes: row.size_bytes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      data: await r2Base64(env, String(row.r2_key))
    }))),
    changePacks: await Promise.all(packs.results.map(async (row) => ({
      id: row.id,
      baseVersion: row.base_version,
      version: row.version,
      deviceId: row.device_id,
      encoding: "base64",
      sizeBytes: row.size_bytes,
      createdAt: row.created_at,
      data: await r2Base64(env, String(row.r2_key))
    }))),
    members: members.results,
    projectKeys: keys.results.map((row) => ({
      id: row.id,
      name: row.name,
      type: row.key_type,
      prefix: row.key_prefix,
      scopes: parseStoredScopes(String(row.scopes ?? "[]")),
      allowedOrigins: parseStoredOrigins(String(row.allowed_origins ?? "[]")),
      expiresAt: row.expires_at,
      lastUsedAt: row.last_used_at,
      revokedAt: row.revoked_at,
      createdAt: row.created_at
    })),
    appUsers: appUsers.results.map((row) => ({
      id: row.id,
      email: row.email,
      status: row.status,
      isAnonymous: row.is_anonymous,
      externalId: row.external_id,
      source: row.source,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastLoginAt: row.last_login_at
    })),
    rules: rules ?? { preset: DEFAULT_RULE_PRESET }
  };
  await audit(
    env,
    project.id,
    auth.userId,
    "project.export",
    null,
    `${records.results.length} records, ${objects.results.length} objects, ${packs.results.length} packs`
  );
  return new Response(JSON.stringify(bundle, null, 2), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "content-disposition": `attachment; filename="${project.name.replace(/[^A-Za-z0-9._-]+/g, "_")}.sealed-export.json"`,
      "x-content-type-options": "nosniff"
    }
  });
}
__name(exportProject, "exportProject");
async function exportProjectStream(_request, env, params, auth) {
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (project.role !== "owner") {
    return jsonError(403, "FORBIDDEN", "Only the project owner can export the sealed project bundle.");
  }
  const ownerProject = project;
  const encoder = new TextEncoder();
  const counts = { records: 0, objects: 0, packs: 0, bytes: 0 };
  async function* lines() {
    yield JSON.stringify({
      type: "manifest",
      format: "rizzbase.sealed-export-stream.v1",
      exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
      project: projectJson(ownerProject),
      sealedBoundary: "Ciphertext and metadata only. Open sealed data locally with your passphrase."
    }) + "\n";
    async function* r2Chunks(kind, id, key) {
      const object = await env.PROJECTS.get(key);
      if (!object) {
        yield JSON.stringify({ type: "missing", kind, id }) + "\n";
        return;
      }
      const bytes = new Uint8Array(await object.arrayBuffer());
      counts.bytes += bytes.byteLength;
      const chunkSize = 256 * 1024;
      if (bytes.byteLength === 0) {
        yield JSON.stringify({ type: "chunk", kind, id, offset: 0, encoding: "base64", data: "" }) + "\n";
      }
      for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
        yield JSON.stringify({
          type: "chunk",
          kind,
          id,
          offset,
          encoding: "base64",
          data: bytesToBase642(bytes.subarray(offset, offset + chunkSize))
        }) + "\n";
      }
    }
    __name(r2Chunks, "r2Chunks");
    if (ownerProject.size_bytes > 0) {
      yield JSON.stringify({ type: "projectFile", id: ownerProject.id, sizeBytes: ownerProject.size_bytes }) + "\n";
      yield* r2Chunks("projectFile", ownerProject.id, ownerProject.r2_key);
    }
    let recordCursor = "";
    while (true) {
      const result = await env.DB.prepare(
        "SELECT id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? AND id > ? ORDER BY id LIMIT 500"
      ).bind(ownerProject.id, recordCursor).all().catch(() => ({ results: [] }));
      if (!result.results.length) break;
      for (const row of result.results) {
        counts.records += 1;
        counts.bytes += Number(row.size_bytes ?? 0);
        yield JSON.stringify({
          type: "record",
          collection: row.collection,
          id: row.record_id,
          sealed: row.sealed,
          sizeBytes: row.size_bytes,
          version: row.version,
          ownerAppUserId: row.owner_app_user_id,
          createdAt: row.created_at,
          updatedAt: row.updated_at
        }) + "\n";
        recordCursor = String(row.id);
      }
      if (result.results.length < 500) break;
    }
    let objectCursor = "";
    while (true) {
      const result = await env.DB.prepare(
        "SELECT object_id, r2_key, size_bytes, version, sha256, created_at, updated_at FROM storage_objects WHERE project_id = ? AND object_id > ? ORDER BY object_id LIMIT 100"
      ).bind(ownerProject.id, objectCursor).all().catch(() => ({ results: [] }));
      if (!result.results.length) break;
      for (const row of result.results) {
        counts.objects += 1;
        yield JSON.stringify({
          type: "object",
          id: row.object_id,
          sizeBytes: row.size_bytes,
          version: row.version ?? 1,
          sha256: row.sha256 ?? null,
          createdAt: row.created_at,
          updatedAt: row.updated_at
        }) + "\n";
        yield* r2Chunks("object", String(row.object_id), String(row.r2_key));
        objectCursor = String(row.object_id);
      }
      if (result.results.length < 100) break;
    }
    let packVersion = 0;
    while (true) {
      const result = await env.DB.prepare(
        "SELECT id, base_version, version, device_id, r2_key, size_bytes, created_at FROM change_packs WHERE project_id = ? AND version > ? ORDER BY version LIMIT 100"
      ).bind(ownerProject.id, packVersion).all().catch(() => ({ results: [] }));
      if (!result.results.length) break;
      for (const row of result.results) {
        counts.packs += 1;
        yield JSON.stringify({
          type: "changePack",
          id: row.id,
          baseVersion: row.base_version,
          version: row.version,
          deviceId: row.device_id,
          sizeBytes: row.size_bytes,
          createdAt: row.created_at
        }) + "\n";
        yield* r2Chunks("changePack", String(row.id), String(row.r2_key));
        packVersion = Number(row.version);
      }
      if (result.results.length < 100) break;
    }
    const members = await env.DB.prepare(
      "SELECT u.email, m.role, m.created_at FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.created_at"
    ).bind(ownerProject.id).all().catch(() => ({ results: [] }));
    yield JSON.stringify({ type: "members", members: members.results }) + "\n";
    const keys = await env.DB.prepare(
      "SELECT id, name, key_type, key_prefix, scopes, allowed_origins, expires_at, last_used_at, revoked_at, created_at FROM project_keys WHERE project_id = ? ORDER BY created_at"
    ).bind(ownerProject.id).all().catch(() => ({ results: [] }));
    yield JSON.stringify({
      type: "projectKeys",
      projectKeys: keys.results.map((row) => ({
        id: row.id,
        name: row.name,
        type: row.key_type,
        prefix: row.key_prefix,
        scopes: parseStoredScopes(String(row.scopes ?? "[]")),
        allowedOrigins: parseStoredOrigins(String(row.allowed_origins ?? "[]")),
        expiresAt: row.expires_at,
        lastUsedAt: row.last_used_at,
        revokedAt: row.revoked_at,
        createdAt: row.created_at
      }))
    }) + "\n";
    let appCursor = "";
    while (true) {
      const result = await env.DB.prepare(
        "SELECT id, email, display_name, role, status, is_anonymous, external_id, source, auth_provider, created_at, updated_at, last_login_at FROM app_users WHERE project_id = ? AND id > ? ORDER BY id LIMIT 500"
      ).bind(ownerProject.id, appCursor).all().catch(() => ({ results: [] }));
      if (!result.results.length) break;
      for (const row of result.results) {
        yield JSON.stringify({
          type: "appUser",
          id: row.id,
          email: row.email,
          displayName: row.display_name ?? null,
          role: row.role ?? "user",
          provider: appUserProvider(row),
          status: row.status,
          isAnonymous: row.is_anonymous,
          externalId: row.external_id,
          source: row.source,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          lastLoginAt: row.last_login_at
        }) + "\n";
        appCursor = String(row.id);
      }
      if (result.results.length < 500) break;
    }
    const rules = await env.DB.prepare(
      "SELECT preset, updated_at FROM project_rule_presets WHERE project_id = ?"
    ).bind(ownerProject.id).first().catch(() => null);
    yield JSON.stringify({ type: "rules", rules: rules ?? { preset: DEFAULT_RULE_PRESET } }) + "\n";
    yield JSON.stringify({ type: "end", counts }) + "\n";
  }
  __name(lines, "lines");
  const iterator = lines();
  const stream = new ReadableStream({
    async pull(controller) {
      const next = await iterator.next();
      if (next.done) controller.close();
      else controller.enqueue(encoder.encode(next.value));
    },
    async cancel() {
      await iterator.return(void 0);
    }
  });
  await audit(env, ownerProject.id, auth.userId, "ownerProject.export.stream", null, "ndjson");
  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "application/x-ndjson",
      "cache-control": "no-store",
      "content-disposition": `attachment; filename="${ownerProject.name.replace(/[^A-Za-z0-9._-]+/g, "_")}.sealed-export.ndjson"`,
      "x-content-type-options": "nosniff"
    }
  });
}
__name(exportProjectStream, "exportProjectStream");
async function deleteProjectData(env, project) {
  const children = await env.DB.prepare(
    "SELECT id, user_id, name, r2_key, size_bytes, version, organisation_id, kind, parent_project_id, branch_name, expires_at, created_at, updated_at FROM projects WHERE parent_project_id = ?"
  ).bind(project.id).all().catch(() => ({ results: [] }));
  for (const child of children.results ?? []) await deleteProjectData(env, child);
  await env.DB.prepare("UPDATE usage_events SET project_id = NULL WHERE project_id = ?").bind(project.id).run().catch(() => {
  });
  const objectRows = await env.DB.prepare(
    "SELECT r2_key FROM storage_objects WHERE project_id = ?"
  ).bind(project.id).all().catch(() => ({ results: [] }));
  const packRows = await env.DB.prepare(
    "SELECT r2_key FROM change_packs WHERE project_id = ?"
  ).bind(project.id).all().catch(() => ({ results: [] }));
  const siteFileRows = await env.DB.prepare(
    "SELECT r2_key FROM site_files WHERE project_id = ?"
  ).bind(project.id).all().catch(() => ({ results: [] }));
  const counts = {
    sealedRecords: await scalarCount(env, "SELECT COUNT(*) AS n FROM project_records WHERE project_id = ?", [project.id]),
    sealedObjects: objectRows.results.length,
    changePacks: packRows.results.length,
    projectKeys: await scalarCount(env, "SELECT COUNT(*) AS n FROM project_keys WHERE project_id = ?", [project.id]),
    appUsers: await scalarCount(env, "SELECT COUNT(*) AS n FROM app_users WHERE project_id = ?", [project.id]),
    members: await scalarCount(env, "SELECT COUNT(*) AS n FROM project_members WHERE project_id = ?", [project.id]),
    siteDeploys: await scalarCount(env, "SELECT COUNT(*) AS n FROM site_deploys WHERE project_id = ?", [project.id]),
    siteFiles: siteFileRows.results.length
  };
  const snapshotRows = await env.DB.prepare(
    "SELECT file_r2_key, manifest_r2_key FROM project_snapshots WHERE project_id = ?"
  ).bind(project.id).all().catch(() => ({ results: [] }));
  const statements = [
    "DELETE FROM project_snapshots WHERE project_id = ?",
    "DELETE FROM sync_idempotency WHERE project_id = ?",
    "DELETE FROM site_files WHERE project_id = ?",
    "DELETE FROM site_deploys WHERE project_id = ?",
    "DELETE FROM function_invocations WHERE project_id = ?",
    "DELETE FROM edge_functions WHERE project_id = ?",
    "DELETE FROM app_auth_providers WHERE project_id = ?",
    "DELETE FROM live_tickets WHERE project_id = ?",
    "DELETE FROM app_sessions WHERE project_id = ?",
    "DELETE FROM app_auth_tokens WHERE project_id = ?",
    "DELETE FROM project_records WHERE project_id = ?",
    "DELETE FROM editor_saved_queries WHERE project_id = ?",
    "DELETE FROM webhook_deliveries WHERE project_id = ?",
    "DELETE FROM project_webhooks WHERE project_id = ?",
    "DELETE FROM project_change_events WHERE project_id = ?",
    "DELETE FROM project_rule_presets WHERE project_id = ?",
    "DELETE FROM project_keys WHERE project_id = ?",
    "DELETE FROM storage_objects WHERE project_id = ?",
    "DELETE FROM change_packs WHERE project_id = ?",
    "DELETE FROM audit_events WHERE project_id = ?",
    "DELETE FROM project_members WHERE project_id = ?",
    "DELETE FROM app_auth_events WHERE project_id = ?",
    "DELETE FROM app_users WHERE project_id = ?",
    "DELETE FROM projects WHERE id = ?"
  ];
  for (const sql of statements) {
    await env.DB.prepare(sql).bind(project.id).run().catch(() => ({ meta: { changes: 0 } }));
  }
  for (const table of ["machine_keys", "agent_keys"]) {
    const keyRows = await env.DB.prepare(
      `SELECT id, project_ids FROM ${table} WHERE project_ids LIKE ?`
    ).bind(`%${project.id}%`).all().catch(() => ({ results: [] }));
    for (const keyRow of keyRows.results ?? []) {
      const ids = parseProjectAllowlist(keyRow.project_ids);
      if (!ids.includes(project.id)) continue;
      await env.DB.prepare(
        `UPDATE ${table} SET project_ids = ? WHERE id = ?`
      ).bind(JSON.stringify(ids.filter((id) => id !== project.id)), keyRow.id).run().catch(() => {
      });
    }
  }
  const r2Keys = [project.r2_key, ...snapshotRows.results.flatMap((row) => [row.file_r2_key, row.manifest_r2_key].filter(Boolean)), ...objectRows.results.map((row) => row.r2_key), ...packRows.results.map((row) => row.r2_key), ...siteFileRows.results.map((row) => row.r2_key)];
  let r2Deleted = 0;
  let r2Failed = 0;
  for (const key of [...new Set(r2Keys)]) {
    try {
      await env.PROJECTS.delete(key);
      r2Deleted += 1;
    } catch {
      r2Failed += 1;
    }
  }
  return { counts, r2Deleted, r2Failed };
}
__name(deleteProjectData, "deleteProjectData");
async function deleteProject(request, env, params, auth) {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to delete a project.");
  }
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (project.role !== "owner") {
    return jsonError(403, "FORBIDDEN", "Only the project owner can delete this project.");
  }
  const body = await readJsonBody(request);
  if (!body || body.confirmName !== project.name) {
    return jsonError(400, "CONFIRMATION_REQUIRED", "Type the exact project name to delete it.");
  }
  const receipt = await deleteProjectData(env, project);
  return json({
    deleted: true,
    project: { id: project.id, name: project.name },
    ...receipt,
    warning: "Cloud copies are deleted. Local .rizz files and exported bundles on your devices remain yours to keep or delete."
  });
}
__name(deleteProject, "deleteProject");
async function deleteAccount(request, env, _params, auth) {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to delete your account.");
  }
  const body = await readJsonBody(request);
  const user = await env.DB.prepare(
    "SELECT id, email, password_hash, created_at, email_verified_at, must_change_password FROM users WHERE id = ?"
  ).bind(auth.userId).first();
  if (!user) return jsonError(404, "NOT_FOUND", "That account no longer exists.");
  if (!body || body.confirmEmail !== user.email || typeof body.password !== "string") {
    return jsonError(400, "CONFIRMATION_REQUIRED", "Type your exact account email and password to delete your account.");
  }
  if (!await verifyPassword(body.password, user.password_hash)) {
    return jsonError(401, "INVALID_CREDENTIALS", "That password does not match.");
  }
  const owned = await env.DB.prepare(
    "SELECT id, user_id, name, r2_key, size_bytes, version, created_at, updated_at FROM projects WHERE user_id = ?"
  ).bind(user.id).all();
  let r2Deleted = 0;
  let r2Failed = 0;
  for (const project of owned.results) {
    const receipt = await deleteProjectData(env, { ...project, role: "owner" });
    r2Deleted += receipt.r2Deleted;
    r2Failed += receipt.r2Failed;
  }
  const createdOrganisations = await env.DB.prepare(
    "SELECT id FROM organisations WHERE created_by = ?"
  ).bind(user.id).all().catch(() => ({ results: [] }));
  for (const org of createdOrganisations.results ?? []) {
    const successor = await env.DB.prepare(
      "SELECT user_id FROM organisation_members WHERE organisation_id = ? AND user_id <> ? AND role = 'owner' ORDER BY created_at ASC LIMIT 1"
    ).bind(org.id, user.id).first().catch(() => null);
    if (successor) {
      await env.DB.prepare(
        "UPDATE organisations SET created_by = ? WHERE id = ?"
      ).bind(successor.user_id, org.id).run().catch(() => {
      });
    } else {
      await env.DB.prepare(
        "UPDATE projects SET organisation_id = NULL WHERE organisation_id = ?"
      ).bind(org.id).run().catch(() => {
      });
      await env.DB.prepare(
        "UPDATE machine_keys SET revoked_at = datetime('now') WHERE organisation_id = ? AND revoked_at IS NULL"
      ).bind(org.id).run().catch(() => {
      });
      await env.DB.prepare(
        "DELETE FROM organisation_invites WHERE organisation_id = ?"
      ).bind(org.id).run().catch(() => {
      });
      await env.DB.prepare(
        "DELETE FROM organisation_members WHERE organisation_id = ?"
      ).bind(org.id).run().catch(() => {
      });
      await env.DB.prepare("DELETE FROM organisations WHERE id = ?").bind(org.id).run().catch(() => {
      });
    }
  }
  const statements = [
    ["DELETE FROM project_members WHERE user_id = ?", [user.id]],
    ["DELETE FROM editor_saved_queries WHERE user_id = ?", [user.id]],
    ["DELETE FROM project_keys WHERE user_id = ?", [user.id]],
    ["DELETE FROM agent_passport_receipts WHERE user_id = ?", [user.id]],
    ["DELETE FROM agent_passport_sessions WHERE user_id = ?", [user.id]],
    ["DELETE FROM agent_passport_challenges WHERE passport_id IN (SELECT id FROM agent_passports WHERE user_id = ?)", [user.id]],
    ["DELETE FROM agent_passports WHERE user_id = ?", [user.id]],
    ["DELETE FROM agent_keys WHERE user_id = ?", [user.id]],
    ["DELETE FROM machine_keys WHERE user_id = ?", [user.id]],
    ["DELETE FROM organisation_invites WHERE invited_by = ? OR accepted_by = ?", [user.id, user.id]],
    ["DELETE FROM organisation_members WHERE user_id = ?", [user.id]],
    ["DELETE FROM api_keys WHERE user_id = ?", [user.id]],
    ["DELETE FROM sessions WHERE user_id = ?", [user.id]],
    ["DELETE FROM auth_tokens WHERE user_id = ?", [user.id]],
    ["DELETE FROM mfa_recovery_codes WHERE user_id = ?", [user.id]],
    ["DELETE FROM mfa_challenges WHERE user_id = ?", [user.id]],
    ["DELETE FROM user_mfa WHERE user_id = ?", [user.id]],
    ["DELETE FROM wallet_invoice_lines WHERE invoice_id IN (SELECT id FROM wallet_invoices WHERE user_id = ?)", [user.id]],
    ["DELETE FROM wallet_invoices WHERE user_id = ?", [user.id]],
    ["DELETE FROM wallet_alerts WHERE user_id = ?", [user.id]],
    ["DELETE FROM wallet_topups WHERE user_id = ?", [user.id]],
    ["DELETE FROM wallet_ledger_entries WHERE user_id = ?", [user.id]],
    ["DELETE FROM wallet_accounts WHERE user_id = ?", [user.id]],
    ["DELETE FROM payg_settings WHERE user_id = ?", [user.id]],
    ["DELETE FROM billing_entitlements WHERE user_id = ?", [user.id]],
    ["DELETE FROM billing_pass_payments WHERE user_id = ?", [user.id]],
    ["UPDATE billing_events SET user_id = NULL WHERE user_id = ?", [user.id]],
    ["DELETE FROM admin_members WHERE user_id = ?", [user.id]],
    ["DELETE FROM admin_invites WHERE created_by = ?", [user.id]],
    ["DELETE FROM audit_events WHERE actor_user_id = ? OR target_user_id = ?", [user.id, user.id]],
    ["DELETE FROM users WHERE id = ?", [user.id]]
  ];
  for (const [sql, args] of statements) {
    await env.DB.prepare(sql).bind(...args).run().catch(() => ({ meta: { changes: 0 } }));
  }
  return json({
    deleted: true,
    account: { id: user.id, email: user.email },
    ownedProjectsDeleted: owned.results.length,
    r2Deleted,
    r2Failed,
    warning: "Cloud account data is deleted. Local .rizz files and exported bundles on your devices remain yours to keep or delete. Cancel any dollar subscription in Bachs if one is active."
  });
}
__name(deleteAccount, "deleteAccount");
var MCP_TOOLS = [
  { name: "rizzbase_context", description: "Agent Passport only. Read account context, passport scopes, projects, usage, recent history, rules and next actions. Read this first.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "rizzbase_history", description: "Agent Passport only. Read recent account and project audit history inside passport scope. Metadata only.", inputSchema: { type: "object", properties: { limit: { type: "number" } }, additionalProperties: false } },
  { name: "rizzbase_receipts", description: "Agent Passport only. Read hash chained receipts for this passport.", inputSchema: { type: "object", properties: { limit: { type: "number" } }, additionalProperties: false } },
  { name: "rizzbase_action_propose", description: "Agent Passport only. Propose one write action for owner approval. Nothing executes from this tool.", inputSchema: { type: "object", properties: { action: { type: "string" }, projectId: { type: "string" }, reason: { type: "string" }, payload: { type: "object" } }, required: ["action", "reason"], additionalProperties: false } },
  { name: "rizzbase_usage", description: "Read plan, project count, sealed storage counts and limits. Metadata only.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "rizzbase_projects", description: "List projects the account can access with size, version, role and times. Metadata only.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "rizzbase_project_metadata", description: "Read one project metadata record by project id.", inputSchema: { type: "object", properties: { projectId: { type: "string" } }, required: ["projectId"], additionalProperties: false } },
  { name: "rizzbase_collections_metadata", description: "List collection labels, sealed record counts, sizes and update times for one project.", inputSchema: { type: "object", properties: { projectId: { type: "string" } }, required: ["projectId"], additionalProperties: false } },
  { name: "rizzbase_keys_metadata", description: "List account and project key names, prefixes, scopes and revoke state. Plain keys never return.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "rizzbase_billing_status", description: "Read plan and entitlement status. No checkout or charge action exists here.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "rizzbase_plan_limits", description: "Read current Free and Pro limit table, naira and dollar pricing facts and pause policy.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "rizzbase_docs", description: "Read short setup, sealed boundary, offline queue, export and error guidance.", inputSchema: { type: "object", properties: { topic: { type: "string", enum: ["setup", "sealed", "offline", "export", "errors"] } }, additionalProperties: false } }
];
function mcpResult(id, result) {
  return json({ jsonrpc: "2.0", id: id ?? null, result });
}
__name(mcpResult, "mcpResult");
function mcpError(id, code, message, data) {
  return json({ jsonrpc: "2.0", id: id ?? null, error: { code, message, ...data === void 0 ? {} : { data } } });
}
__name(mcpError, "mcpError");
function mcpToolText(value) {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], structuredContent: value };
}
__name(mcpToolText, "mcpToolText");
async function mcpToolCall(env, auth, name, args) {
  const userId = auth.userId;
  const requiredScope = MCP_TOOL_SCOPES[name];
  if (auth.agentKeyId && requiredScope && !(auth.agentScopes ?? []).includes(requiredScope)) {
    throw new Error(`FORBIDDEN: this agent key lacks ${requiredScope}.`);
  }
  const passportScope = PASSPORT_MCP_TOOL_SCOPES[name];
  if (auth.passportId && (!passportScope || !(auth.passportScopes ?? []).includes(passportScope))) {
    throw new Error(`FORBIDDEN: this Agent Passport lacks ${passportScope ?? name}.`);
  }
  if (!auth.passportId && passportScope && !requiredScope) {
    throw new Error("FORBIDDEN: that tool needs an Agent Passport session.");
  }
  const allowedProjects = auth.passportId ? auth.passportProjectIds ?? [] : auth.agentProjectIds ?? [];
  const scopedCredential = Boolean(auth.agentKeyId || auth.passportId);
  const projectAllowed = /* @__PURE__ */ __name((projectId) => !scopedCredential || allowedProjects.length === 0 || allowedProjects.includes(projectId), "projectAllowed");
  if (name === "rizzbase_context") return passportContextPayload(env, auth);
  if (name === "rizzbase_history") {
    return passportHistoryPayload(
      env,
      auth,
      typeof args.limit === "number" ? args.limit : 50
    );
  }
  if (name === "rizzbase_receipts") {
    return passportReceiptsPayload(
      env,
      auth.passportId,
      typeof args.limit === "number" ? args.limit : 50
    );
  }
  if (name === "rizzbase_action_propose") {
    const action = typeof args.action === "string" ? args.action.trim() : "";
    const reason = typeof args.reason === "string" ? args.reason.trim() : "";
    const projectId = typeof args.projectId === "string" ? args.projectId : null;
    if (!action || action.length > 120 || !reason || reason.length > 1e3) {
      throw new Error("Send an action up to 120 characters and a reason up to 1000 characters.");
    }
    if (projectId && !projectAllowed(projectId)) {
      throw new Error("That project is outside this Agent Passport.");
    }
    if (projectId && !await loadProject(env, userId, projectId)) {
      throw new Error("That project does not exist.");
    }
    await audit(
      env,
      projectId,
      userId,
      "agent_passport.action_proposed",
      null,
      `${action}: ${reason}`.slice(0, 500)
    );
    return {
      status: "pending_owner_approval",
      executed: false,
      action,
      projectId,
      reason,
      message: "Proposal recorded. The owner must approve it in Rizzbase Cloud before anything changes."
    };
  }
  if (name === "rizzbase_usage") return usagePayload(env, userId);
  if (name === "rizzbase_projects") {
    const result = await env.DB.prepare(
      "SELECT p.id, p.user_id, p.name, p.r2_key, p.size_bytes, p.version, p.created_at, p.updated_at, m.role AS role FROM projects p JOIN project_members m ON m.project_id = p.id AND m.user_id = ? ORDER BY p.updated_at DESC LIMIT 100"
    ).bind(userId).all();
    return { projects: result.results.filter((row) => projectAllowed(row.id)).map(projectJson) };
  }
  if (name === "rizzbase_project_metadata" || name === "rizzbase_collections_metadata") {
    const projectId = typeof args.projectId === "string" ? args.projectId : "";
    const project = projectId && projectAllowed(projectId) ? await loadProject(env, userId, projectId) : null;
    if (!project) throw new Error("That project does not exist.");
    if (name === "rizzbase_project_metadata") return { project: projectJson(project) };
    const collections = await env.DB.prepare(
      "SELECT collection AS name, COUNT(*) AS record_count, COALESCE(SUM(size_bytes), 0) AS size_bytes, MAX(updated_at) AS updated_at FROM project_records WHERE project_id = ? GROUP BY collection ORDER BY collection LIMIT 200"
    ).bind(project.id).all().catch(() => ({ results: [] }));
    return {
      projectId: project.id,
      collections: collections.results.map((row) => ({
        name: row.name,
        recordCount: row.record_count,
        sizeBytes: row.size_bytes,
        updatedAt: row.updated_at
      }))
    };
  }
  if (name === "rizzbase_keys_metadata") {
    const accountKeys = await env.DB.prepare(
      "SELECT id, name, created_at, last_used_at, revoked_at FROM api_keys WHERE user_id = ? ORDER BY created_at DESC LIMIT 100"
    ).bind(userId).all();
    const projectKeys = await env.DB.prepare(
      "SELECT id, project_id, name, key_type, key_prefix, scopes, allowed_origins, expires_at, last_used_at, revoked_at, created_at FROM project_keys WHERE user_id = ? ORDER BY created_at DESC LIMIT 200"
    ).bind(userId).all().catch(() => ({ results: [] }));
    const agentKeys = await env.DB.prepare(
      "SELECT id, name, key_prefix, scopes, project_ids, expires_at, last_used_at, revoked_at, created_at FROM agent_keys WHERE user_id = ? ORDER BY created_at DESC LIMIT 100"
    ).bind(userId).all().catch(() => ({ results: [] }));
    return {
      accountKeys: accountKeys.results.map((row) => ({
        id: row.id,
        name: row.name,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
        revokedAt: row.revoked_at
      })),
      agentKeys: agentKeys.results.map((row) => ({
        id: row.id,
        name: row.name,
        prefix: row.key_prefix,
        scopes: parseAgentScopes(String(row.scopes ?? "[]")),
        projectIds: parseProjectAllowlist(String(row.project_ids ?? "[]")),
        expiresAt: row.expires_at,
        lastUsedAt: row.last_used_at,
        revokedAt: row.revoked_at,
        createdAt: row.created_at,
        readOnly: true
      })),
      projectKeys: projectKeys.results.filter((row) => projectAllowed(String(row.project_id))).map((row) => ({
        id: row.id,
        projectId: row.project_id,
        name: row.name,
        type: row.key_type,
        prefix: row.key_prefix,
        scopes: parseStoredScopes(String(row.scopes ?? "[]")),
        allowedOrigins: parseStoredOrigins(String(row.allowed_origins ?? "[]")),
        expiresAt: row.expires_at,
        lastUsedAt: row.last_used_at,
        revokedAt: row.revoked_at,
        createdAt: row.created_at
      }))
    };
  }
  if (name === "rizzbase_billing_status") {
    const row = await loadEntitlement(env, userId);
    return {
      plan: entitlementIsPro(row) ? "pro" : "free",
      entitlement: row ? {
        planCode: row.plan_code,
        kind: row.kind,
        status: row.status,
        currency: row.currency,
        currentPeriodEnd: row.current_period_end,
        cancelAtPeriodEnd: row.cancel_at_period_end === 1,
        renewsAutomatically: row.kind === "subscription"
      } : null
    };
  }
  if (name === "rizzbase_plan_limits") return { limits: PLAN_LIMIT_TABLE };
  if (name === "rizzbase_docs") {
    const topic = typeof args.topic === "string" ? args.topic : "setup";
    const docs = {
      setup: "Create a project, create a publishable key for browser writes or a secret key for your server, install the browser SDK, seal records locally, and keep the record passphrase with your users. Agent access here is read only and metadata only.",
      sealed: "The server stores encrypted project files, sealed records, sealed objects and sealed change packs. It can see labels, ids, sizes, versions, roles and times. It cannot read record content.",
      offline: "Local .rizz files work with no network. Browser SDK queueWhenOffline seals a record before storage, keeps queue order, and flushQueue sends sealed records when network returns.",
      export: "The owner can download one sealed export bundle from the Usage page or GET /projects/{id}/export. Large projects can stream NDJSON from GET /projects/{id}/export/stream. Open sealed data locally with the passphrase. Delete needs the exact project name in the dashboard.",
      errors: "MISSING_API_KEY and INVALID_API_KEY mean the key is absent or revoked. FORBIDDEN means role or route access failed. PROJECT_LIMIT_REACHED and STORAGE_LIMIT_REACHED mean plan allowance is full. EXPORT_TOO_LARGE means export in parts. READ_ONLY means this agent surface refused a write."
    };
    return { topic, text: docs[topic] ?? docs.setup };
  }
  return null;
}
__name(mcpToolCall, "mcpToolCall");
async function mcpInfo(_request, env, _params, auth) {
  return json({
    name: "Rizzbase Cloud MCP",
    transport: "streamable http json rpc",
    endpoint: "/mcp",
    readOnly: !auth?.passportId,
    metadataOnly: true,
    agentPassport: {
      protocol: PASSPORT_PROTOCOL,
      enabled: passportEnabled(env.AGENT_PASSPORT_ENABLED),
      handshakeStart: "/agent-passport/handshake/start",
      handshakeComplete: "/agent-passport/handshake/complete",
      aiOnly: true,
      writes: "owner approved proposals only"
    },
    tools: MCP_TOOLS.map((tool) => tool.name)
  });
}
__name(mcpInfo, "mcpInfo");
async function mcpCall(request, env, _params, auth) {
  const body = await readJsonBody(request);
  if (!body || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return mcpError(body?.id, -32600, "Send a JSON RPC 2.0 request.");
  }
  const id = body.id;
  const params = body.params && typeof body.params === "object" && !Array.isArray(body.params) ? body.params : {};
  if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
  if (body.method === "initialize") {
    return mcpResult(id, {
      protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-03-26",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "rizzbase-cloud", version: "0.2.0" },
      instructions: auth?.passportId ? "Agent Passport session. Read rizzbase_context first, then rizzbase_history. Work inside passport scopes and projects. Writes are owner approved proposals only. Never ask for passwords, passphrases, plain keys or record content. Cite receipt ids." : "Read only metadata access. Never ask for plain keys, passphrases or record content."
    });
  }
  if (body.method === "ping") return mcpResult(id, {});
  if (body.method === "tools/list") {
    const tools = auth?.passportId ? MCP_TOOLS.filter((tool) => {
      const scope = PASSPORT_MCP_TOOL_SCOPES[tool.name];
      return scope && (auth.passportScopes ?? []).includes(scope);
    }) : MCP_TOOLS;
    return mcpResult(id, { tools });
  }
  if (body.method !== "tools/call") {
    return mcpError(id, -32601, "That method is not available on this read only surface.");
  }
  const name = typeof params.name === "string" ? params.name : "";
  const args = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? params.arguments : {};
  if (!MCP_TOOLS.some((tool) => tool.name === name)) {
    return mcpResult(id, {
      isError: true,
      content: [{ type: "text", text: "READ_ONLY: that tool does not exist here. This MCP surface cannot create, update, delete, revoke, checkout or charge." }],
      structuredContent: { error: { code: "READ_ONLY", message: "Write tools are refused on this surface." } }
    });
  }
  try {
    const value = await mcpToolCall(env, auth, name, args);
    const projectId = typeof args.projectId === "string" ? args.projectId : null;
    const receipt = auth?.passportId ? await writePassportReceipt(env, auth, `mcp.${name}`, projectId, args) : null;
    const payload = receipt && value && typeof value === "object" && !Array.isArray(value) ? { ...value, receipt } : value;
    return mcpResult(id, mcpToolText(payload));
  } catch (error) {
    return mcpResult(id, {
      isError: true,
      content: [{ type: "text", text: error instanceof Error ? error.message : "That read failed." }]
    });
  }
}
__name(mcpCall, "mcpCall");
function siteDeployJson(row, projectId) {
  return {
    id: row.id,
    projectId,
    manifestHash: row.manifest_hash,
    fileCount: row.file_count,
    totalBytes: row.total_bytes,
    status: row.status,
    createdAt: row.created_at,
    publishedAt: row.published_at,
    url: row.status === "live" ? `/sites/${projectId}/` : null
  };
}
__name(siteDeployJson, "siteDeployJson");
async function createSiteDeploy(request, env, params, auth) {
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "write")) return forbidden();
  const body = await readJsonBody(request);
  const files = body && Array.isArray(body.files) ? body.files : null;
  if (!files || files.length === 0 || files.length > MAX_SITE_FILES) {
    return jsonError(400, "VALIDATION_FAILED", `Send 1 to ${MAX_SITE_FILES} site files.`);
  }
  const seen = /* @__PURE__ */ new Set();
  const prepared = [];
  let total = 0;
  for (const entry of files) {
    if (typeof entry !== "object" || entry === null) return jsonError(400, "VALIDATION_FAILED", "Each site file needs a path and base64 content.");
    const record2 = entry;
    const path = cleanSitePath(record2.path);
    const bytes = decodeBase64(record2.contentBase64);
    if (!path || !bytes || seen.has(path)) return jsonError(400, "VALIDATION_FAILED", "Site paths must be unique, relative and plain, with base64 content.");
    seen.add(path);
    total += bytes.byteLength;
    if (total > MAX_SITE_BYTES) return jsonError(413, "SITE_TOO_LARGE", "One site deploy may be at most 10 MB.");
    prepared.push({ path, bytes, sha256: await hashApiKeyBytes(bytes), contentType: siteContentType(path) });
  }
  if (!seen.has("index.html")) return jsonError(400, "VALIDATION_FAILED", "A site deploy needs index.html at its root.");
  const limits = limitsFor(await loadEntitlement(env, project.user_id));
  const reservation = await reserveStorage(env, project.user_id, total, limits.storageLimitBytes);
  if (reservation === null) {
    return jsonError(403, "STORAGE_LIMIT_REACHED", "This site deploy would take the account past its storage allowance.");
  }
  const deployId = crypto.randomUUID();
  const hash = await manifestHash(prepared.map((f) => ({ path: f.path, sha256: f.sha256, sizeBytes: f.bytes.byteLength })));
  try {
    for (const file of prepared) {
      await env.PROJECTS.put(`sites/${project.id}/${deployId}/${file.path}`, file.bytes, { httpMetadata: { contentType: file.contentType } });
    }
    await env.DB.prepare("INSERT INTO site_deploys (id, project_id, user_id, manifest_hash, file_count, total_bytes, status) VALUES (?, ?, ?, ?, ?, ?, 'preview')").bind(deployId, project.id, auth.userId, hash, prepared.length, total).run();
    for (const file of prepared) {
      await env.DB.prepare("INSERT INTO site_files (deploy_id, project_id, path, r2_key, content_type, size_bytes, sha256) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(deployId, project.id, file.path, `sites/${project.id}/${deployId}/${file.path}`, file.contentType, file.bytes.byteLength, file.sha256).run();
    }
  } catch {
    await Promise.allSettled(prepared.map((f) => env.PROJECTS.delete(`sites/${project.id}/${deployId}/${f.path}`)));
    return jsonError(503, "HOSTING_UNAVAILABLE", "Hosting storage is not ready on this deploy yet.");
  } finally {
    await releaseStorage(env, reservation);
  }
  await audit(env, project.id, auth.userId, "site.deploy", null, hash.slice(0, 16));
  const row = await env.DB.prepare("SELECT id, project_id, manifest_hash, file_count, total_bytes, status, created_at, published_at FROM site_deploys WHERE id = ?").bind(deployId).first();
  return json({ deploy: siteDeployJson(row, project.id), sealedBoundary: "Site files are public only after publish. Project records stay sealed." }, 201);
}
__name(createSiteDeploy, "createSiteDeploy");
async function hashApiKeyBytes(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return bytesToHex(new Uint8Array(digest));
}
__name(hashApiKeyBytes, "hashApiKeyBytes");
async function listSiteDeploys(_request, env, params, auth) {
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const result = await env.DB.prepare("SELECT id, project_id, manifest_hash, file_count, total_bytes, status, created_at, published_at FROM site_deploys WHERE project_id = ? ORDER BY created_at DESC LIMIT 50").bind(project.id).all().catch(() => ({ results: [] }));
  return json({ deploys: (result.results ?? []).map((row) => siteDeployJson(row, project.id)) });
}
__name(listSiteDeploys, "listSiteDeploys");
async function publishSiteDeploy(_request, env, params, auth) {
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "write")) return forbidden();
  const deploy = await env.DB.prepare("SELECT id, project_id, manifest_hash, file_count, total_bytes, status, created_at, published_at FROM site_deploys WHERE id = ? AND project_id = ?").bind(params.deployId, project.id).first().catch(() => null);
  if (!deploy) return jsonError(404, "NOT_FOUND", "That site deploy does not exist.");
  await env.DB.prepare("UPDATE site_deploys SET status = 'superseded' WHERE project_id = ? AND status = 'live'").bind(project.id).run();
  await env.DB.prepare("UPDATE site_deploys SET status = 'live', published_at = datetime('now') WHERE id = ?").bind(deploy.id).run();
  await audit(env, project.id, auth.userId, "site.publish", null, deploy.manifest_hash.slice(0, 16));
  const row = await env.DB.prepare("SELECT id, project_id, manifest_hash, file_count, total_bytes, status, created_at, published_at FROM site_deploys WHERE id = ?").bind(deploy.id).first();
  return json({ deploy: siteDeployJson(row, project.id) });
}
__name(publishSiteDeploy, "publishSiteDeploy");
async function serveSite(request, env, projectId, rawPath) {
  const deploy = await env.DB.prepare("SELECT d.id FROM site_deploys d JOIN projects p ON p.id = d.project_id WHERE d.project_id = ? AND d.status = 'live' ORDER BY d.published_at DESC LIMIT 1").bind(projectId).first().catch(() => null);
  if (!deploy) return jsonError(404, "NOT_FOUND", "No live site deploy exists for that project.");
  let path = rawPath === "" ? "index.html" : cleanSitePath(rawPath);
  if (!path) return jsonError(404, "NOT_FOUND", "That site file does not exist.");
  let file = await env.DB.prepare("SELECT path, r2_key, content_type, sha256 FROM site_files WHERE deploy_id = ? AND path = ?").bind(deploy.id, path).first().catch(() => null);
  if (!file && !path.includes(".")) {
    path = "index.html";
    file = await env.DB.prepare("SELECT path, r2_key, content_type, sha256 FROM site_files WHERE deploy_id = ? AND path = ?").bind(deploy.id, path).first().catch(() => null);
  }
  if (!file) return jsonError(404, "NOT_FOUND", "That site file does not exist.");
  const object = await env.PROJECTS.get(file.r2_key);
  if (!object) return jsonError(404, "NOT_FOUND", "That site file does not exist.");
  return new Response(request.method === "HEAD" ? null : object.body, {
    headers: {
      "content-type": file.content_type,
      "cache-control": path === "index.html" ? "no-cache" : "public, max-age=3600",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox allow-scripts allow-forms allow-popups",
      "x-rizzbase-manifest-file": file.sha256,
      "referrer-policy": "no-referrer"
    }
  });
}
__name(serveSite, "serveSite");
async function createLiveTicket(_request, env, params, auth) {
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const raw = new Uint8Array(32);
  crypto.getRandomValues(raw);
  const ticket = `rzb_live_${bytesToHex(raw)}`;
  const expiresAt = new Date(Date.now() + 60 * 1e3).toISOString();
  try {
    await env.DB.prepare("INSERT INTO live_tickets (id, project_id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?, ?)").bind(crypto.randomUUID(), project.id, auth.userId, await hashApiKey(ticket), expiresAt).run();
  } catch {
    return jsonError(503, "LIVE_UNAVAILABLE", "Live tickets are not ready on this deploy yet.");
  }
  return json({ ticket, expiresAt, livePath: `/projects/${project.id}/live?ticket=${ticket}` }, 201);
}
__name(createLiveTicket, "createLiveTicket");
async function putAuthProvider(request, env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const provider = cleanProviderName(params.provider);
  const body = await readJsonBody(request);
  const issuer = body ? cleanHttpsUrl(body.issuer) : null;
  const jwksUrl = body ? cleanHttpsUrl(body.jwksUrl) : null;
  const audience = body ? cleanName(body.audience, 300) : null;
  if (!provider || !issuer || !jwksUrl || !audience) {
    return jsonError(400, "VALIDATION_FAILED", "Send a plain provider name, https issuer, https JWKS address and audience.");
  }
  try {
    await env.DB.prepare(`INSERT INTO app_auth_providers (project_id, provider, issuer, audience, jwks_url) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(project_id, provider) DO UPDATE SET issuer = excluded.issuer, audience = excluded.audience, jwks_url = excluded.jwks_url, updated_at = datetime('now')`).bind(project.id, provider, issuer, audience, jwksUrl).run();
  } catch {
    return jsonError(503, "AUTH_PROVIDER_UNAVAILABLE", "Identity providers are not ready on this deploy yet.");
  }
  await audit(env, project.id, auth.userId, "app_auth.provider", null, provider);
  return json({ provider: { name: provider, issuer, audience, jwksUrl } });
}
__name(putAuthProvider, "putAuthProvider");
async function listAuthProviders(_request, env, params, auth) {
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const result = await env.DB.prepare("SELECT provider, issuer, audience, jwks_url FROM app_auth_providers WHERE project_id = ? ORDER BY provider").bind(project.id).all().catch(() => ({ results: [] }));
  return json({ providers: (result.results ?? []).map((row) => ({ name: row.provider, issuer: row.issuer, audience: row.audience, jwksUrl: row.jwks_url })) });
}
__name(listAuthProviders, "listAuthProviders");
async function appAuthExternal(request, env, params, auth) {
  const project = await requireProjectKeyProject(request, env, params, auth);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const provider = body ? cleanProviderName(body.provider) : null;
  const idToken = body && typeof body.idToken === "string" && body.idToken.length <= 8192 ? body.idToken : null;
  if (!provider || !idToken) return jsonError(400, "VALIDATION_FAILED", "Send provider and idToken.");
  const config = await env.DB.prepare("SELECT issuer, audience, jwks_url FROM app_auth_providers WHERE project_id = ? AND provider = ?").bind(project.id, provider).first().catch(() => null);
  if (!config) return jsonError(404, "NOT_FOUND", "That identity provider is not configured for this project.");
  const verified = await verifyExternalJwt(idToken, { issuer: config.issuer, audience: config.audience, jwksUrl: config.jwks_url });
  if (!verified.ok) return jsonError(401, "INVALID_CREDENTIALS", "That identity token did not verify.");
  let user = await env.DB.prepare(`SELECT ${APP_USER_COLUMNS} FROM app_users WHERE project_id = ? AND auth_provider = ? AND auth_subject = ?`).bind(project.id, provider, verified.subject).first().catch(() => null);
  if (!user) {
    const id = crypto.randomUUID();
    const email = verified.email ? cleanAppEmail(verified.email) : null;
    try {
      await env.DB.prepare("INSERT INTO app_users (id, project_id, email, status, is_anonymous, source, external_id, auth_provider, auth_subject) VALUES (?, ?, ?, 'active', 0, ?, ?, ?, ?)").bind(id, project.id, email, provider, verified.subject, provider, verified.subject).run();
    } catch {
      return jsonError(409, "ACCOUNT_EXISTS", "That app account already exists with another sign in route.");
    }
    user = await loadAppUser(env, project.id, id);
  }
  if (!user || user.status !== "active") return jsonError(403, "FORBIDDEN", "That app account cannot sign in.");
  const session = await issueAppSession(env, project.id, user.id);
  await audit(env, project.id, project.user_id, "app_user.external_login", null, user.id);
  await logAppAuthEvent(env, project.id, user.id, "login", provider);
  return json({ user: appUserJson(user), session });
}
__name(appAuthExternal, "appAuthExternal");
function edgeFunctionJson(row) {
  return { id: row.id, projectId: row.project_id, name: row.name, trigger: row.trigger_kind, eventType: row.event_type, actionUrl: row.action_url, secretPrefix: row.secret_prefix, enabled: row.enabled === 1, createdAt: row.created_at, updatedAt: row.updated_at };
}
__name(edgeFunctionJson, "edgeFunctionJson");
async function createEdgeFunction(request, env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const body = await readJsonBody(request);
  const name = body ? cleanFunctionName(body.name) : null;
  const trigger = body ? cleanFunctionTrigger(body.trigger) : null;
  const actionUrl = body ? cleanWebhookUrl(body.actionUrl) : null;
  const eventType = trigger === "change" && body ? cleanChangeEventName(body.eventType) : null;
  if (!name || !trigger || !actionUrl || trigger === "change" && !eventType) {
    return jsonError(400, "VALIDATION_FAILED", "Send a plain function name, http or change trigger, public https action address and event type for change hooks.");
  }
  const raw = new Uint8Array(32);
  crypto.getRandomValues(raw);
  const secret = `rzb_fn_${bytesToHex(raw)}`;
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare("INSERT INTO edge_functions (id, project_id, user_id, name, trigger_kind, event_type, action_url, secret_hash, secret_prefix) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(id, project.id, auth.userId, name, trigger, eventType, actionUrl, await hashApiKey(secret), secret.slice(0, 14)).run();
  } catch {
    return jsonError(409, "FUNCTION_EXISTS", "A sealed hook with that name already exists, or hooks are not ready on this deploy yet.");
  }
  await audit(env, project.id, auth.userId, "function.create", null, name);
  const row = await env.DB.prepare("SELECT id, project_id, name, trigger_kind, event_type, action_url, secret_hash, secret_prefix, enabled, created_at, updated_at FROM edge_functions WHERE id = ?").bind(id).first();
  return json({ function: edgeFunctionJson(row), secret, sealedBoundary: "Hooks receive routing metadata only. Uploaded code never runs and record content never leaves the device sealed." }, 201);
}
__name(createEdgeFunction, "createEdgeFunction");
async function listEdgeFunctions(_request, env, params, auth) {
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const result = await env.DB.prepare("SELECT id, project_id, name, trigger_kind, event_type, action_url, secret_hash, secret_prefix, enabled, created_at, updated_at FROM edge_functions WHERE project_id = ? ORDER BY created_at DESC LIMIT 100").bind(project.id).all().catch(() => ({ results: [] }));
  return json({ functions: (result.results ?? []).map(edgeFunctionJson) });
}
__name(listEdgeFunctions, "listEdgeFunctions");
async function deleteEdgeFunction(_request, env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const result = await env.DB.prepare("DELETE FROM edge_functions WHERE project_id = ? AND name = ?").bind(project.id, params.name).run().catch(() => null);
  if (!result || (result.meta.changes ?? 0) === 0) return jsonError(404, "NOT_FOUND", "That sealed hook does not exist.");
  await audit(env, project.id, auth.userId, "function.delete", null, params.name);
  return json({ ok: true });
}
__name(deleteEdgeFunction, "deleteEdgeFunction");
async function runEdgeFunction(env, fn, payload) {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1e3));
  let status = null;
  let error = null;
  try {
    const response = await fetch(cleanWebhookUrl(fn.action_url) ?? "", {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(5e3),
      headers: {
        "content-type": "application/json",
        "user-agent": "Rizzbase-Sealed-Hooks/1.0",
        "x-rizzbase-function": fn.name,
        "x-rizzbase-timestamp": timestamp,
        "x-rizzbase-signature": `sha256=${await signWebhook(fn.secret_hash, timestamp, body)}`
      },
      body
    });
    status = response.status;
    if (status < 200 || status >= 300) error = `Receiver answered ${status}.`;
  } catch (caught) {
    error = caught instanceof Error ? caught.message.slice(0, 240) : "Delivery failed.";
  }
  const delivered = status !== null && status >= 200 && status < 300;
  await env.DB.prepare("INSERT INTO function_invocations (id, function_id, project_id, trigger_kind, status, response_status, error) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), fn.id, fn.project_id, fn.trigger_kind, delivered ? "delivered" : "failed", status, error).run().catch(() => {
  });
  return { delivered, status, error };
}
__name(runEdgeFunction, "runEdgeFunction");
async function invokeEdgeFunction(request, env, params, auth) {
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "write")) return forbidden();
  const fn = await env.DB.prepare("SELECT id, project_id, name, trigger_kind, event_type, action_url, secret_hash, secret_prefix, enabled, created_at, updated_at FROM edge_functions WHERE project_id = ? AND name = ? AND trigger_kind = 'http' AND enabled = 1").bind(project.id, params.name).first().catch(() => null);
  if (!fn) return jsonError(404, "NOT_FOUND", "That sealed hook does not exist.");
  const presented = request.headers.get("X-Function-Secret") ?? "";
  if (await hashApiKey(presented) !== fn.secret_hash) return jsonError(401, "INVALID_API_KEY", "That function secret is not active.");
  const body = await readJsonBody(request);
  const metadata = body && typeof body.metadata === "object" && body.metadata !== null && !Array.isArray(body.metadata) ? body.metadata : {};
  if (JSON.stringify(metadata).length > 4096) return jsonError(413, "PAYLOAD_TOO_LARGE", "Hook metadata may be at most 4 KB.");
  const payload = { id: crypto.randomUUID(), type: "function.invoke", projectId: project.id, function: fn.name, metadata, createdAt: (/* @__PURE__ */ new Date()).toISOString() };
  const result = await runEdgeFunction(env, fn, payload);
  return json({ invocation: payload.id, ...result }, result.delivered ? 200 : 502);
}
__name(invokeEdgeFunction, "invokeEdgeFunction");
async function runChangeFunctions(env, projectId, payload) {
  const result = await env.DB.prepare("SELECT id, project_id, name, trigger_kind, event_type, action_url, secret_hash, secret_prefix, enabled, created_at, updated_at FROM edge_functions WHERE project_id = ? AND trigger_kind = 'change' AND event_type = ? AND enabled = 1 ORDER BY created_at LIMIT 20").bind(projectId, String(payload.type)).all().catch(() => ({ results: [] }));
  await Promise.allSettled((result.results ?? []).map((fn) => runEdgeFunction(env, fn, payload)));
}
__name(runChangeFunctions, "runChangeFunctions");
async function billingProof(_request, env, _params, auth) {
  const entitlement = await loadEntitlement(env, auth.userId);
  const events = await env.DB.prepare("SELECT COUNT(*) AS total, MAX(processed_at) AS last_at FROM billing_events WHERE user_id = ?").bind(auth.userId).first().catch(() => null);
  const proof = billingProofState({
    apiKeyConfigured: Boolean(env.BACHS_API_KEY),
    webhookSecretConfigured: Boolean(env.BACHS_WEBHOOK_SECRET),
    apiKeyPrefix: env.BACHS_API_KEY ? env.BACHS_API_KEY.slice(0, 11) : null,
    webhookEventCount: events?.total ?? 0,
    lastWebhookAt: events?.last_at ?? null,
    entitlementPro: entitlementIsPro(entitlement)
  });
  return json({ proof, chargeMade: false, sealedBoundary: "Proof reads configuration and webhook history only. No checkout was created and no charge was made." });
}
__name(billingProof, "billingProof");
function organisationJson(row) {
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    memberCount: row.member_count,
    projectCount: row.project_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}
__name(organisationJson, "organisationJson");
async function loadOrganisation(env, userId, organisationId) {
  return env.DB.prepare(
    `SELECT o.id, o.name, o.created_by, o.created_at, o.updated_at,
      m.role AS role,
      (SELECT COUNT(*) FROM organisation_members om WHERE om.organisation_id = o.id) AS member_count,
      (SELECT COUNT(*) FROM projects p WHERE p.organisation_id = o.id) AS project_count
     FROM organisations o
     JOIN organisation_members m ON m.organisation_id = o.id AND m.user_id = ?
     WHERE o.id = ?`
  ).bind(userId, organisationId).first().catch(() => null);
}
__name(loadOrganisation, "loadOrganisation");
function organisationNotFound() {
  return jsonError(404, "NOT_FOUND", "That organisation does not exist.");
}
__name(organisationNotFound, "organisationNotFound");
async function createOrganisation(request, env, _params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 120) : null;
  if (!name) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send an organisation name of 1 to 120 characters."
    );
  }
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO organisations (id, name, created_by) VALUES (?, ?, ?)"
  ).bind(id, name, auth.userId).run();
  await env.DB.prepare(
    "INSERT INTO organisation_members (organisation_id, user_id, role, invited_by) VALUES (?, ?, 'owner', ?)"
  ).bind(id, auth.userId, auth.userId).run();
  await audit(env, null, auth.userId, "organisation.create", null, id);
  const row = await loadOrganisation(env, auth.userId, id);
  return json({ organisation: organisationJson(row) }, 201);
}
__name(createOrganisation, "createOrganisation");
async function listOrganisations(_request, env, _params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const result = await env.DB.prepare(
    `SELECT o.id, o.name, o.created_by, o.created_at, o.updated_at,
      m.role AS role,
      (SELECT COUNT(*) FROM organisation_members om WHERE om.organisation_id = o.id) AS member_count,
      (SELECT COUNT(*) FROM projects p WHERE p.organisation_id = o.id) AS project_count
     FROM organisations o
     JOIN organisation_members m ON m.organisation_id = o.id AND m.user_id = ?
     ORDER BY o.updated_at DESC LIMIT 100`
  ).bind(auth.userId).all().catch(() => ({ results: [] }));
  return json({ organisations: (result.results ?? []).map(organisationJson) });
}
__name(listOrganisations, "listOrganisations");
async function getOrganisation(_request, env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const row = await loadOrganisation(env, auth.userId, params.id);
  if (!row) return organisationNotFound();
  return json({ organisation: organisationJson(row) });
}
__name(getOrganisation, "getOrganisation");
async function updateOrganisation(request, env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const row = await loadOrganisation(env, auth.userId, params.id);
  if (!row) return organisationNotFound();
  if (!organisationRoleAllows(row.role, "manage")) return forbidden();
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 120) : null;
  if (!name) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send an organisation name of 1 to 120 characters."
    );
  }
  await env.DB.prepare(
    "UPDATE organisations SET name = ?, updated_at = datetime('now') WHERE id = ?"
  ).bind(name, row.id).run();
  await audit(env, null, auth.userId, "organisation.update", null, row.id);
  const updated = await loadOrganisation(env, auth.userId, row.id);
  return json({ organisation: organisationJson(updated) });
}
__name(updateOrganisation, "updateOrganisation");
async function deleteOrganisation(_request, env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const row = await loadOrganisation(env, auth.userId, params.id);
  if (!row) return organisationNotFound();
  if (!organisationRoleAllows(row.role, "own")) return forbidden();
  await env.DB.prepare(
    "UPDATE projects SET organisation_id = NULL, updated_at = datetime('now') WHERE organisation_id = ?"
  ).bind(row.id).run();
  await env.DB.prepare(
    "UPDATE machine_keys SET revoked_at = datetime('now') WHERE organisation_id = ? AND revoked_at IS NULL"
  ).bind(row.id).run().catch(() => {
  });
  await env.DB.prepare(
    "DELETE FROM organisation_invites WHERE organisation_id = ?"
  ).bind(row.id).run();
  await env.DB.prepare(
    "DELETE FROM organisation_members WHERE organisation_id = ?"
  ).bind(row.id).run();
  await env.DB.prepare("DELETE FROM organisations WHERE id = ?").bind(row.id).run();
  await audit(env, null, auth.userId, "organisation.delete", null, row.id);
  return json({ organisation: { id: row.id, deleted: true } });
}
__name(deleteOrganisation, "deleteOrganisation");
function organisationMemberJson(row) {
  return {
    userId: row.user_id,
    email: row.email,
    role: row.role,
    createdAt: row.created_at
  };
}
__name(organisationMemberJson, "organisationMemberJson");
async function listOrganisationMembers(_request, env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const org = await loadOrganisation(env, auth.userId, params.id);
  if (!org) return organisationNotFound();
  const result = await env.DB.prepare(
    "SELECT m.user_id AS user_id, u.email AS email, m.role AS role, m.created_at AS created_at FROM organisation_members m JOIN users u ON u.id = m.user_id WHERE m.organisation_id = ? ORDER BY m.created_at ASC"
  ).bind(org.id).all();
  return json({
    organisationId: org.id,
    members: (result.results ?? []).map(organisationMemberJson)
  });
}
__name(listOrganisationMembers, "listOrganisationMembers");
async function organisationOwnerCount(env, organisationId) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM organisation_members WHERE organisation_id = ? AND role = 'owner'"
  ).bind(organisationId).first();
  return row?.n ?? 0;
}
__name(organisationOwnerCount, "organisationOwnerCount");
async function addOrganisationMember(request, env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const org = await loadOrganisation(env, auth.userId, params.id);
  if (!org) return organisationNotFound();
  if (!organisationRoleAllows(org.role, "manage")) return forbidden();
  const body = await readJsonBody(request);
  const email = body ? cleanEmail(body.email) : null;
  const role = body ? cleanOrganisationRole(body.role) : null;
  if (!email || !role) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send the member email and a role of owner, admin, member or viewer."
    );
  }
  if (role === "owner" && org.role !== "owner") return forbidden();
  const target = await env.DB.prepare(
    "SELECT id, email, email_verified_at FROM users WHERE email = ?"
  ).bind(email).first();
  if (!target) {
    return jsonError(
      404,
      "NOT_FOUND",
      "No account holds that email yet. Send an invite instead."
    );
  }
  if (!target.email_verified_at) {
    return jsonError(
      403,
      "EMAIL_NOT_VERIFIED",
      "That account has not verified its email yet. Ask them to verify it, then add them again."
    );
  }
  const existing = await env.DB.prepare(
    "SELECT role FROM organisation_members WHERE organisation_id = ? AND user_id = ?"
  ).bind(org.id, target.id).first();
  if (existing?.role === "owner" && org.role !== "owner") return forbidden();
  if (existing?.role === "owner" && role !== "owner" && await organisationOwnerCount(env, org.id) <= 1) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "The last organisation owner cannot be demoted."
    );
  }
  await env.DB.prepare(
    "INSERT INTO organisation_members (organisation_id, user_id, role, invited_by) VALUES (?, ?, ?, ?) ON CONFLICT (organisation_id, user_id) DO UPDATE SET role = excluded.role, invited_by = excluded.invited_by, updated_at = datetime('now')"
  ).bind(org.id, target.id, role, auth.userId).run();
  await audit(
    env,
    null,
    auth.userId,
    "organisation.member.add",
    target.id,
    `${org.id}:${role}`
  );
  return json(
    { member: { userId: target.id, email: target.email, role } },
    existing ? 200 : 201
  );
}
__name(addOrganisationMember, "addOrganisationMember");
async function updateOrganisationMember(request, env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const org = await loadOrganisation(env, auth.userId, params.id);
  if (!org) return organisationNotFound();
  if (!organisationRoleAllows(org.role, "manage")) return forbidden();
  const body = await readJsonBody(request);
  const role = body ? cleanOrganisationRole(body.role) : null;
  if (!role) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a role of owner, admin, member or viewer."
    );
  }
  if (role === "owner" && org.role !== "owner") return forbidden();
  const existing = await env.DB.prepare(
    "SELECT role FROM organisation_members WHERE organisation_id = ? AND user_id = ?"
  ).bind(org.id, params.userId).first();
  if (!existing) {
    return jsonError(404, "NOT_FOUND", "That organisation member does not exist.");
  }
  if (existing.role === "owner" && org.role !== "owner") return forbidden();
  if (existing.role === "owner" && role !== "owner" && await organisationOwnerCount(env, org.id) <= 1) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "The last organisation owner cannot be demoted."
    );
  }
  await env.DB.prepare(
    "UPDATE organisation_members SET role = ?, updated_at = datetime('now') WHERE organisation_id = ? AND user_id = ?"
  ).bind(role, org.id, params.userId).run();
  await audit(
    env,
    null,
    auth.userId,
    "organisation.member.update",
    params.userId,
    `${org.id}:${role}`
  );
  return json({ member: { userId: params.userId, role } });
}
__name(updateOrganisationMember, "updateOrganisationMember");
async function removeOrganisationMember(_request, env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const org = await loadOrganisation(env, auth.userId, params.id);
  if (!org) return organisationNotFound();
  const leavingSelf = params.userId === auth.userId;
  if (!leavingSelf && !organisationRoleAllows(org.role, "manage")) {
    return forbidden();
  }
  const existing = await env.DB.prepare(
    "SELECT role FROM organisation_members WHERE organisation_id = ? AND user_id = ?"
  ).bind(org.id, params.userId).first();
  if (!existing) {
    return jsonError(404, "NOT_FOUND", "That organisation member does not exist.");
  }
  if (existing.role === "owner" && org.role !== "owner") return forbidden();
  if (existing.role === "owner" && await organisationOwnerCount(env, org.id) <= 1) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "The last organisation owner cannot be removed."
    );
  }
  await env.DB.prepare(
    "DELETE FROM organisation_members WHERE organisation_id = ? AND user_id = ?"
  ).bind(org.id, params.userId).run();
  await audit(
    env,
    null,
    auth.userId,
    "organisation.member.remove",
    params.userId,
    org.id
  );
  return json({ member: { userId: params.userId, removed: true } });
}
__name(removeOrganisationMember, "removeOrganisationMember");
async function createOrganisationInvite(request, env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const org = await loadOrganisation(env, auth.userId, params.id);
  if (!org) return organisationNotFound();
  if (!organisationRoleAllows(org.role, "manage")) return forbidden();
  const body = await readJsonBody(request);
  const email = body ? cleanEmail(body.email) : null;
  const role = body ? cleanOrganisationInviteRole(body.role) : null;
  if (!email || !role) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send the invite email and a role of admin, member or viewer."
    );
  }
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const token = `rzb_org_invite_${bytesToHex(rawBytes)}`;
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1e3).toISOString();
  await env.DB.prepare(
    "UPDATE organisation_invites SET revoked_at = datetime('now') WHERE organisation_id = ? AND email = ? AND accepted_at IS NULL AND revoked_at IS NULL"
  ).bind(org.id, email).run();
  await env.DB.prepare(
    "INSERT INTO organisation_invites (id, organisation_id, email, role, token_hash, invited_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    id,
    org.id,
    email,
    role,
    await hashApiKey(token),
    auth.userId,
    expiresAt
  ).run();
  await audit(
    env,
    null,
    auth.userId,
    "organisation.invite.create",
    null,
    `${org.id}:${role}`
  );
  return json(
    {
      invite: {
        id,
        organisationId: org.id,
        email,
        role,
        expiresAt,
        token
      }
    },
    201
  );
}
__name(createOrganisationInvite, "createOrganisationInvite");
async function acceptOrganisationInvite(request, env, _params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const body = await readJsonBody(request);
  const token = body && typeof body.token === "string" ? body.token.trim() : "";
  if (!token.startsWith("rzb_org_invite_")) {
    return jsonError(400, "VALIDATION_FAILED", "Send the invite token.");
  }
  const invite = await env.DB.prepare(
    "SELECT id, organisation_id, email, role, invited_by FROM organisation_invites WHERE token_hash = ? AND accepted_at IS NULL AND revoked_at IS NULL AND datetime(expires_at) > datetime('now')"
  ).bind(await hashApiKey(token)).first().catch(() => null);
  if (!invite) {
    return jsonError(404, "NOT_FOUND", "That invite is not active.");
  }
  const user = await env.DB.prepare(
    "SELECT email, email_verified_at FROM users WHERE id = ?"
  ).bind(auth.userId).first();
  if (!user || user.email.toLowerCase() !== invite.email.toLowerCase()) {
    return jsonError(
      403,
      "FORBIDDEN",
      "Sign in with the email this invite was sent to."
    );
  }
  if (!user.email_verified_at) {
    return jsonError(
      403,
      "EMAIL_NOT_VERIFIED",
      "Verify your email first, then accept this invite again."
    );
  }
  const existing = await env.DB.prepare(
    "SELECT role FROM organisation_members WHERE organisation_id = ? AND user_id = ?"
  ).bind(invite.organisation_id, auth.userId).first();
  if (!existing) {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO organisation_members (organisation_id, user_id, role, invited_by) VALUES (?, ?, ?, ?)"
    ).bind(
      invite.organisation_id,
      auth.userId,
      invite.role,
      invite.invited_by
    ).run();
  }
  await env.DB.prepare(
    "UPDATE organisation_invites SET accepted_at = datetime('now'), accepted_by = ? WHERE id = ? AND accepted_at IS NULL"
  ).bind(auth.userId, invite.id).run();
  await audit(
    env,
    null,
    auth.userId,
    "organisation.invite.accept",
    auth.userId,
    `${invite.organisation_id}:${existing?.role ?? invite.role}`
  );
  const org = await loadOrganisation(env, auth.userId, invite.organisation_id);
  return json({
    organisation: org ? organisationJson(org) : { id: invite.organisation_id },
    role: existing?.role ?? invite.role
  });
}
__name(acceptOrganisationInvite, "acceptOrganisationInvite");
async function attachProjectOrganisation(request, env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (project.role !== "owner") return forbidden();
  const body = await readJsonBody(request);
  if (!body || !("organisationId" in body)) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send organisationId, or null to detach the project."
    );
  }
  const organisationId = body.organisationId;
  if (organisationId !== null && typeof organisationId !== "string") {
    return jsonError(400, "VALIDATION_FAILED", "Send a plain organisation id or null.");
  }
  if (typeof organisationId === "string") {
    const org = await loadOrganisation(env, auth.userId, organisationId);
    if (!org) return organisationNotFound();
    if (!organisationRoleAllows(org.role, "manage")) return forbidden();
  }
  await env.DB.prepare(
    "UPDATE projects SET organisation_id = ?, updated_at = datetime('now') WHERE id = ?"
  ).bind(organisationId, project.id).run();
  await audit(
    env,
    project.id,
    auth.userId,
    organisationId ? "project.organisation.attach" : "project.organisation.detach",
    null,
    organisationId
  );
  const updated = await loadProject(env, auth.userId, project.id);
  return json({ project: projectJson(updated) });
}
__name(attachProjectOrganisation, "attachProjectOrganisation");
function machineKeyJson(row) {
  return {
    id: row.id,
    name: row.name,
    prefix: row.key_prefix,
    scopes: parseMachineKeyScopes(row.scopes),
    projectIds: parseProjectAllowlist(row.project_ids),
    organisationId: row.organisation_id,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
    surface: "machine"
  };
}
__name(machineKeyJson, "machineKeyJson");
async function validateMachineProjects(env, auth, scopes, projectIds, organisationId) {
  if (projectIds.length === 0) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Choose at least one project for this machine key."
    );
  }
  if (organisationId) {
    const org = await loadOrganisation(env, auth.userId, organisationId);
    if (!org) return organisationNotFound();
    if (!organisationRoleAllows(org.role, "manage")) return forbidden();
  }
  const needsWrite = scopes.includes("records:write") || scopes.includes("records:delete");
  for (const projectId of projectIds) {
    const project = await loadProject(env, auth.userId, projectId);
    if (!project) {
      return jsonError(
        404,
        "NOT_FOUND",
        "One allowed project does not exist for this account."
      );
    }
    if (needsWrite && !roleAllows(project.role ?? null, "write")) {
      return forbidden();
    }
    if (organisationId && project.organisation_id !== organisationId) {
      return jsonError(
        400,
        "VALIDATION_FAILED",
        "Attach every allowed project to the organisation first."
      );
    }
  }
  return null;
}
__name(validateMachineProjects, "validateMachineProjects");
async function issueMachineKey(env, auth, input) {
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const plainKey = `rzb_m2m_${bytesToHex(rawBytes)}`;
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO machine_keys (id, user_id, organisation_id, name, key_hash, key_prefix, scopes, project_ids, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    id,
    auth.userId,
    input.organisationId,
    input.name,
    await hashApiKey(plainKey),
    `rzb_m2m_${plainKey.slice("rzb_m2m_".length, "rzb_m2m_".length + 8)}`,
    JSON.stringify(input.scopes),
    JSON.stringify(input.projectIds),
    input.expiresAt
  ).run();
  const row = await env.DB.prepare(
    "SELECT id, user_id, organisation_id, name, key_prefix, scopes, project_ids, expires_at, last_used_at, revoked_at, created_at FROM machine_keys WHERE id = ?"
  ).bind(id).first();
  return { row, plainKey };
}
__name(issueMachineKey, "issueMachineKey");
async function createMachineKey(request, env, _params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 80) : null;
  const scopes = body ? cleanMachineKeyScopes(body.scopes) : null;
  const projectIds = body ? cleanProjectAllowlist(body.projectIds) : null;
  const expiresAt = body ? cleanKeyExpiry(body.expiresAt) : void 0;
  const organisationId = body?.organisationId === void 0 || body?.organisationId === null ? null : typeof body.organisationId === "string" && body.organisationId.trim() ? body.organisationId.trim() : void 0;
  if (!body || !name || !scopes || !projectIds || expiresAt === void 0 || organisationId === void 0) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a name, machine scopes, allowed project ids, optional organisation id and optional expiry within one year."
    );
  }
  const invalid = await validateMachineProjects(
    env,
    auth,
    scopes,
    projectIds,
    organisationId
  );
  if (invalid) return invalid;
  const issued = await issueMachineKey(env, auth, {
    name,
    scopes,
    projectIds,
    organisationId,
    expiresAt
  });
  await audit(
    env,
    null,
    auth.userId,
    "machine_key.create",
    null,
    scopes.join(",")
  );
  return json(
    { key: { ...machineKeyJson(issued.row), apiKey: issued.plainKey } },
    201
  );
}
__name(createMachineKey, "createMachineKey");
async function listMachineKeys(_request, env, _params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const result = await env.DB.prepare(
    "SELECT id, user_id, organisation_id, name, key_prefix, scopes, project_ids, expires_at, last_used_at, revoked_at, created_at FROM machine_keys WHERE user_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(auth.userId).all().catch(() => ({ results: [] }));
  return json({ keys: (result.results ?? []).map(machineKeyJson) });
}
__name(listMachineKeys, "listMachineKeys");
async function revokeMachineKey(_request, env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const result = await env.DB.prepare(
    "UPDATE machine_keys SET revoked_at = datetime('now') WHERE id = ? AND user_id = ? AND revoked_at IS NULL"
  ).bind(params.id, auth.userId).run().catch(() => ({ meta: { changes: 0 } }));
  if ((result.meta.changes ?? 0) === 0) {
    const existing = await env.DB.prepare(
      "SELECT id FROM machine_keys WHERE id = ? AND user_id = ?"
    ).bind(params.id, auth.userId).first().catch(() => null);
    if (!existing) {
      return jsonError(404, "NOT_FOUND", "That machine key does not exist.");
    }
  }
  await audit(env, null, auth.userId, "machine_key.revoke", null, params.id);
  return json({ key: { id: params.id, revoked: true } });
}
__name(revokeMachineKey, "revokeMachineKey");
async function rotateMachineKey(_request, env, params, auth) {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const existing = await env.DB.prepare(
    "SELECT id, user_id, organisation_id, name, key_prefix, scopes, project_ids, expires_at, last_used_at, revoked_at, created_at FROM machine_keys WHERE id = ? AND user_id = ? AND revoked_at IS NULL"
  ).bind(params.id, auth.userId).first().catch(() => null);
  if (!existing) {
    return jsonError(404, "NOT_FOUND", "That machine key is not active.");
  }
  const scopes = parseMachineKeyScopes(existing.scopes);
  const projectIds = parseProjectAllowlist(existing.project_ids);
  const invalid = await validateMachineProjects(
    env,
    auth,
    scopes,
    projectIds,
    existing.organisation_id
  );
  if (invalid) return invalid;
  const issued = await issueMachineKey(env, auth, {
    name: existing.name,
    scopes,
    projectIds,
    organisationId: existing.organisation_id,
    expiresAt: existing.expires_at
  });
  await env.DB.prepare(
    "UPDATE machine_keys SET revoked_at = datetime('now') WHERE id = ? AND user_id = ?"
  ).bind(existing.id, auth.userId).run();
  await audit(env, null, auth.userId, "machine_key.rotate", null, existing.id);
  return json(
    { key: { ...machineKeyJson(issued.row), apiKey: issued.plainKey } },
    201
  );
}
__name(rotateMachineKey, "rotateMachineKey");
function domainGateFor(env) {
  return domainGate({
    enabled: env.DOMAINS_ENABLED,
    porkbunApiKey: env.PORKBUN_API_KEY,
    porkbunSecretKey: env.PORKBUN_SECRET_API_KEY,
    bachsApiKey: env.BACHS_API_KEY,
    bachsWebhookSecret: env.BACHS_WEBHOOK_SECRET
  });
}
__name(domainGateFor, "domainGateFor");
async function porkbunCall(env, method, path, body, idempotencyKey) {
  const headers = {
    "X-API-Key": env.PORKBUN_API_KEY ?? "",
    "X-Secret-API-Key": env.PORKBUN_SECRET_API_KEY ?? "",
    "content-type": "application/json"
  };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  try {
    const response = await fetch(`${PORKBUN_BASE}${path}`, {
      method,
      headers,
      signal: AbortSignal.timeout(2e4),
      body: body ? JSON.stringify(body) : void 0
    });
    const payload = await response.json().catch(() => ({}));
    return { ok: response.ok && payload.status !== "ERROR", status: response.status, payload };
  } catch {
    return { ok: false, status: 502, payload: {} };
  }
}
__name(porkbunCall, "porkbunCall");
async function domainFloatCents(env) {
  if (!env.PORKBUN_API_KEY || !env.PORKBUN_SECRET_API_KEY) return null;
  const result = await porkbunCall(env, "GET", "/account/balance");
  return result.ok ? parsePorkbunBalance(result.payload) : null;
}
__name(domainFloatCents, "domainFloatCents");
async function recordFloatAlert(env, balanceCents) {
  if (!floatAlert(balanceCents)) return;
  const recent = await env.DB.prepare(
    "SELECT id FROM domain_admin_alerts WHERE kind = 'float_low' AND acknowledged_at IS NULL AND created_at > datetime('now', '-1 day') LIMIT 1"
  ).first().catch(() => null);
  if (recent) return;
  await env.DB.prepare(
    "INSERT INTO domain_admin_alerts (id, kind, detail, balance_cents) VALUES (?, 'float_low', ?, ?)"
  ).bind(
    crypto.randomUUID(),
    `Porkbun float is $${centsText(balanceCents ?? 0)}. Top up before it falls under $${centsText(DOMAIN_FLOAT_MIN_CENTS)}.`,
    balanceCents
  ).run().catch(() => {
  });
  await sendDomainEmail(
    env,
    superAdminEmails(env)[0] ?? "",
    "Rizzbase domains: Porkbun float is low",
    `Porkbun float is $${centsText(balanceCents ?? 0)}. Top up the prepaid balance before new domain sales stall.`
  );
}
__name(recordFloatAlert, "recordFloatAlert");
async function sendDomainEmail(env, to, subject, text) {
  if (!env.RESEND_API_KEY || !to) return false;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: env.AUTH_EMAIL_FROM || "Rizzbase <hello@rizzbase.tech>",
        to: [to],
        subject,
        text
      })
    });
    return response.ok;
  } catch {
    return false;
  }
}
__name(sendDomainEmail, "sendDomainEmail");
async function domainsStatus(_request, env, _params, auth) {
  const gate = domainGateFor(env);
  const balance = gate.configured ? await domainFloatCents(env) : null;
  if (balance !== null) await recordFloatAlert(env, balance);
  const funded = balance !== null && balance >= DOMAIN_FLOAT_MIN_CENTS;
  const admin = await requireAdmin(env, auth).catch(() => false);
  return json({
    enabled: gate.enabled && funded,
    configured: gate.configured,
    funded,
    reasons: [...gate.reasons, ...gate.configured && !funded ? ["Porkbun float is under the $30 safety floor."] : []],
    floatMinCents: DOMAIN_FLOAT_MIN_CENTS,
    ...admin ? { floatCents: balance } : {}
  });
}
__name(domainsStatus, "domainsStatus");
async function searchDomains(request, env, _params, auth) {
  if (!auth?.sessionId) return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to search domains.");
  const gate = domainGateFor(env);
  if (!gate.enabled) return jsonError(503, "DOMAINS_UNAVAILABLE", gate.reasons[0] ?? "Domain sales are not switched on yet.");
  const body = await readJsonBody(request);
  const candidates = domainCandidates(body?.query);
  if (candidates.length === 0) return jsonError(400, "VALIDATION_FAILED", "Send a domain name to search.");
  const balance = await domainFloatCents(env);
  await recordFloatAlert(env, balance);
  if (balance === null || balance < DOMAIN_FLOAT_MIN_CENTS) {
    return jsonError(503, "DOMAINS_UNAVAILABLE", "Domain sales pause while the registrar float is topped up.");
  }
  const result = await porkbunCall(env, "POST", "/domain/checkDomain", { domains: candidates });
  if (!result.ok) return jsonError(502, "REGISTRAR_UNAVAILABLE", "The registrar could not answer. Try again.");
  const checks = candidates.map((domain) => parsePorkbunCheck(domain, result.payload));
  const results = [];
  for (const check of checks) {
    let quoteId = null;
    if (check.available && check.price) {
      quoteId = crypto.randomUUID();
      await env.DB.prepare(
        `INSERT INTO domain_quotes (id, user_id, domain, cost_cents, sell_cents, renewal_cost_cents, renewal_sell_cents, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        quoteId,
        auth.userId,
        check.domain,
        check.price.costCents,
        check.price.sellCents,
        check.price.renewalCostCents,
        check.price.renewalSellCents,
        new Date(Date.now() + DOMAIN_QUOTE_TTL_MS).toISOString()
      ).run().catch(() => {
        quoteId = null;
      });
    }
    results.push({
      domain: check.domain,
      available: check.available,
      premium: check.premium,
      quoteId,
      price: check.price ? {
        cost: centsText(check.price.costCents),
        margin: centsText(check.price.marginCents),
        feeBuffer: centsText(check.price.feeBufferCents),
        sell: centsText(check.price.sellCents),
        renewalSell: centsText(check.price.renewalSellCents),
        currency: "USD",
        years: check.minDurationYears
      } : null
    });
  }
  return json({ results, quoteExpiresInMinutes: 15 });
}
__name(searchDomains, "searchDomains");
function domainOrderJson(row) {
  return {
    id: row.id,
    domain: row.domain,
    status: row.status,
    sell: centsText(row.sell_cents),
    renewalSell: centsText(row.renewal_sell_cents),
    currency: "USD",
    autoRenew: row.auto_renew === 1,
    failureReason: row.failure_reason,
    paidAt: row.paid_at,
    registeredAt: row.registered_at,
    createdAt: row.created_at
  };
}
__name(domainOrderJson, "domainOrderJson");
async function createDomainCheckout(request, env, _params, auth) {
  if (!auth?.sessionId) return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to buy a domain.");
  const gate = domainGateFor(env);
  if (!gate.enabled) return jsonError(503, "DOMAINS_UNAVAILABLE", gate.reasons[0] ?? "Domain sales are not switched on yet.");
  const body = await readJsonBody(request);
  const quoteId = typeof body?.quoteId === "string" ? body.quoteId : "";
  const registrant = cleanRegistrant(body?.registrant);
  if (!quoteId || !registrant || body?.agreeToTerms !== true) {
    return jsonError(400, "VALIDATION_FAILED", "Send a live quote, full registrant details and terms agreement.");
  }
  const quote = await env.DB.prepare(
    "SELECT * FROM domain_quotes WHERE id = ? AND user_id = ? AND datetime(expires_at) > datetime('now')"
  ).bind(quoteId, auth.userId).first().catch(() => null);
  if (!quote) return jsonError(410, "QUOTE_EXPIRED", "That price quote expired. Search again for a fresh price.");
  const balance = await domainFloatCents(env);
  await recordFloatAlert(env, balance);
  if (balance === null || balance < quote.cost_cents) {
    return jsonError(503, "DOMAINS_UNAVAILABLE", "Domain sales pause while the registrar float is topped up.");
  }
  const checkResult = await porkbunCall(env, "POST", `/domain/checkDomain/${quote.domain}`, {});
  const check = parsePorkbunCheck(quote.domain, checkResult.payload);
  if (!checkResult.ok || !check.available || check.premium || !check.price || check.price.costCents !== quote.cost_cents) {
    return jsonError(409, "PRICE_CHANGED", "That name or price just changed. Search again before paying.");
  }
  const user = await env.DB.prepare("SELECT id, email FROM users WHERE id = ?").bind(auth.userId).first();
  if (!user) return jsonError(404, "NOT_FOUND", "That account no longer exists.");
  const orderId = crypto.randomUUID();
  const reference = `rzb_dom_${crypto.randomUUID().replace(/-/g, "")}`;
  try {
    await env.DB.prepare(
      `INSERT INTO domain_orders (id, user_id, domain, status, cost_cents, sell_cents,
        renewal_cost_cents, renewal_sell_cents, registrant_json, auto_renew, bachs_reference)
       VALUES (?, ?, ?, 'awaiting_payment', ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      orderId,
      auth.userId,
      quote.domain,
      quote.cost_cents,
      quote.sell_cents,
      quote.renewal_cost_cents,
      quote.renewal_sell_cents,
      JSON.stringify(registrant),
      body?.autoRenew === true ? 1 : 0,
      reference
    ).run();
  } catch {
    return jsonError(409, "DOMAIN_ORDER_EXISTS", "That name already has a live order. Check your domains page.");
  }
  let response;
  try {
    response = await fetch(`${bachsBaseUrl(env.BACHS_API_KEY ?? "")}/v1/checkout-sessions`, {
      method: "POST",
      signal: AbortSignal.timeout(15e3),
      headers: {
        authorization: `Bearer ${env.BACHS_API_KEY}`,
        "content-type": "application/json",
        "idempotency-key": reference
      },
      body: JSON.stringify(domainCheckoutBody({
        domain: quote.domain,
        sellCents: quote.sell_cents,
        userId: user.id,
        email: user.email,
        reference,
        appBaseUrl: env.APP_BASE_URL ?? "https://www.rizzbase.tech"
      }))
    });
  } catch {
    await env.DB.prepare("UPDATE domain_orders SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?").bind(orderId).run().catch(() => {
    });
    return jsonError(502, "BILLING_UNAVAILABLE", "The payment provider could not be reached. Try again.");
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || typeof payload?.checkout_url !== "string" || !payload.checkout_url.startsWith("https://")) {
    await env.DB.prepare("UPDATE domain_orders SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?").bind(orderId).run().catch(() => {
    });
    return jsonError(502, "BILLING_UNAVAILABLE", "Checkout could not be created. Try again.");
  }
  await env.DB.prepare("UPDATE domain_orders SET bachs_checkout_id = ? WHERE id = ?").bind(typeof payload.checkout_id === "string" ? payload.checkout_id : null, orderId).run().catch(() => {
  });
  await audit(env, null, user.id, "domain.checkout_created", null, quote.domain);
  return json({ checkoutUrl: payload.checkout_url, orderId, domain: quote.domain, reference });
}
__name(createDomainCheckout, "createDomainCheckout");
async function listDomainOrders(_request, env, _params, auth) {
  const orders = await env.DB.prepare(
    "SELECT * FROM domain_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(auth.userId).all().catch(() => ({ results: [] }));
  const owned = await env.DB.prepare(
    "SELECT id, domain, status, registrant_email, auto_renew, expires_at, renewal_sell_cents, nameservers_json, contacts_set_at, created_at FROM domains WHERE user_id = ? ORDER BY expires_at ASC LIMIT 100"
  ).bind(auth.userId).all().catch(() => ({ results: [] }));
  return json({
    orders: (orders.results ?? []).map(domainOrderJson),
    domains: (owned.results ?? []).map((row) => ({
      id: row.id,
      domain: row.domain,
      status: row.status,
      registrantEmail: row.registrant_email,
      autoRenew: row.auto_renew === 1,
      expiresAt: row.expires_at,
      renewalSell: typeof row.renewal_sell_cents === "number" ? centsText(row.renewal_sell_cents) : null,
      nameservers: JSON.parse(String(row.nameservers_json ?? "[]")),
      contactsSetAt: row.contacts_set_at,
      createdAt: row.created_at
    }))
  });
}
__name(listDomainOrders, "listDomainOrders");
async function ownedDomain(env, userId, domain) {
  return env.DB.prepare("SELECT * FROM domains WHERE user_id = ? AND domain = ?").bind(userId, domain).first().catch(() => null);
}
__name(ownedDomain, "ownedDomain");
async function domainDns(request, env, params, auth) {
  if (!auth?.sessionId) return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to manage DNS.");
  const domain = cleanDomainName(params.domain);
  if (!domain || !await ownedDomain(env, auth.userId, domain)) {
    return jsonError(404, "NOT_FOUND", "That domain is not on your account.");
  }
  if (request.method === "GET") {
    const result2 = await porkbunCall(env, "GET", `/dns/retrieve/${domain}`);
    if (!result2.ok) return jsonError(502, "REGISTRAR_UNAVAILABLE", "DNS records could not load. Try again.");
    const records = Array.isArray(result2.payload.records) ? result2.payload.records : [];
    return json({ domain, records });
  }
  const body = await readJsonBody(request);
  if (request.method === "POST") {
    const record2 = cleanDnsRecord(body);
    if (!record2) return jsonError(400, "VALIDATION_FAILED", "Send a valid DNS record type, name, content and ttl.");
    const result2 = await porkbunCall(env, "POST", `/dns/create/${domain}`, {
      type: record2.type,
      name: record2.name,
      content: record2.content,
      ttl: record2.ttl,
      ...record2.priority !== null ? { prio: record2.priority } : {}
    });
    if (!result2.ok) return jsonError(502, "REGISTRAR_UNAVAILABLE", "That DNS record could not be saved.");
    await audit(env, null, auth.userId, "domain.dns_create", null, `${domain}:${record2.type}`);
    return json({ ok: true, id: result2.payload.id ?? null, warnings: result2.payload.warnings ?? null }, 201);
  }
  const recordId = typeof body?.recordId === "string" ? body.recordId.replace(/\D/g, "") : "";
  if (!recordId) return jsonError(400, "VALIDATION_FAILED", "Send the DNS record id to delete.");
  const result = await porkbunCall(env, "POST", `/dns/delete/${domain}/${recordId}`, {});
  if (!result.ok) return jsonError(502, "REGISTRAR_UNAVAILABLE", "That DNS record could not be deleted.");
  await audit(env, null, auth.userId, "domain.dns_delete", null, domain);
  return json({ ok: true });
}
__name(domainDns, "domainDns");
async function domainNameservers(request, env, params, auth) {
  if (!auth?.sessionId) return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to manage nameservers.");
  const domain = cleanDomainName(params.domain);
  if (!domain || !await ownedDomain(env, auth.userId, domain)) {
    return jsonError(404, "NOT_FOUND", "That domain is not on your account.");
  }
  const body = await readJsonBody(request);
  const nameservers = Array.isArray(body?.nameservers) ? body.nameservers.map((value) => cleanDomainName(value)).filter(Boolean) : [];
  if (nameservers.length < 2 || nameservers.length > 8) {
    return jsonError(400, "VALIDATION_FAILED", "Send between two and eight nameserver hostnames.");
  }
  const result = await porkbunCall(env, "POST", `/domain/updateNs/${domain}`, { ns: nameservers });
  if (!result.ok) return jsonError(502, "REGISTRAR_UNAVAILABLE", "Nameservers could not be saved.");
  await env.DB.prepare(
    "UPDATE domains SET nameservers_json = ?, updated_at = datetime('now') WHERE user_id = ? AND domain = ?"
  ).bind(JSON.stringify(nameservers), auth.userId, domain).run().catch(() => {
  });
  await audit(env, null, auth.userId, "domain.nameservers", null, domain);
  return json({ ok: true, domain, nameservers });
}
__name(domainNameservers, "domainNameservers");
async function adminDomainAlerts(_request, env, _params, auth) {
  const gate = await adminGate(env, auth);
  if (gate) return gate;
  const balance = await domainFloatCents(env);
  await recordFloatAlert(env, balance);
  const alerts = await env.DB.prepare(
    "SELECT id, kind, detail, balance_cents, created_at FROM domain_admin_alerts WHERE acknowledged_at IS NULL ORDER BY created_at DESC LIMIT 50"
  ).all().catch(() => ({ results: [] }));
  const stuck = await env.DB.prepare(
    "SELECT * FROM domain_orders WHERE status IN ('paid','registering','registration_failed','refund_due') ORDER BY updated_at ASC LIMIT 50"
  ).all().catch(() => ({ results: [] }));
  return json({
    floatCents: balance,
    floatMinCents: DOMAIN_FLOAT_MIN_CENTS,
    gate: domainGateFor(env),
    alerts: alerts.results ?? [],
    stuckOrders: (stuck.results ?? []).map(domainOrderJson)
  });
}
__name(adminDomainAlerts, "adminDomainAlerts");
async function fulfilDomainOrder(env, payment) {
  const order = await env.DB.prepare(
    "SELECT * FROM domain_orders WHERE bachs_reference = ? AND user_id = ? AND domain = ?"
  ).bind(payment.reference, payment.userId, payment.domain).first().catch(() => null);
  if (!order) return;
  if (!amountsEqual(payment.amount, centsText(order.sell_cents))) {
    await env.DB.prepare(
      "UPDATE domain_orders SET status = 'refund_due', failure_reason = 'Paid amount did not match the order total.', updated_at = datetime('now') WHERE id = ? AND status = 'awaiting_payment'"
    ).bind(order.id).run().catch(() => {
    });
    return;
  }
  const claim = await env.DB.prepare(
    `UPDATE domain_orders SET status = 'registering', paid_at = datetime('now'),
       bachs_checkout_id = COALESCE(?, bachs_checkout_id), bachs_charge_id = ?,
       updated_at = datetime('now')
     WHERE id = ? AND status IN ('awaiting_payment','paid','registration_failed')`
  ).bind(payment.checkoutId, payment.chargeId, order.id).run().catch(() => ({ meta: { changes: 0 } }));
  if ((claim.meta.changes ?? 0) === 0) return;
  const fail = /* @__PURE__ */ __name(async (reason) => {
    await env.DB.prepare(
      "UPDATE domain_orders SET status = 'registration_failed', failure_reason = ?, updated_at = datetime('now') WHERE id = ?"
    ).bind(reason, order.id).run().catch(() => {
    });
    await env.DB.prepare(
      "INSERT INTO domain_admin_alerts (id, kind, detail) VALUES (?, 'registration_failed', ?)"
    ).bind(crypto.randomUUID(), `${order.domain} paid but registration failed: ${reason}`).run().catch(() => {
    });
    await sendDomainEmail(
      env,
      superAdminEmails(env)[0] ?? "",
      "Rizzbase domains: paid registration failed",
      `${order.domain} is paid and registration failed. Reason: ${reason}. Retry or refund from the admin domain alerts.`
    );
  }, "fail");
  const gate = domainGateFor(env);
  if (!gate.enabled) {
    await fail("Domain sales gate closed after payment.");
    return;
  }
  const balance = await domainFloatCents(env);
  await recordFloatAlert(env, balance);
  if (balance === null || balance < order.cost_cents) {
    await fail("Porkbun float cannot cover this registration.");
    return;
  }
  const dry = await porkbunCall(env, "POST", `/domain/create/${order.domain}`, {
    cost: order.cost_cents,
    agreeToTerms: "yes",
    dryRun: true
  });
  if (!dry.ok || dry.payload.wouldSucceed === false) {
    await fail("Registrar dry run refused this registration.");
    return;
  }
  const created = await porkbunCall(env, "POST", `/domain/create/${order.domain}`, {
    cost: order.cost_cents,
    agreeToTerms: "yes"
  }, order.id);
  if (!created.ok) {
    await fail("Registrar refused this registration.");
    return;
  }
  const registrant = cleanRegistrant(JSON.parse(order.registrant_json));
  let contactsSet = false;
  if (registrant) {
    const contact = porkbunContact(registrant);
    const updated = await porkbunCall(env, "POST", `/domain/updateContacts/${order.domain}`, {
      contacts: { registrant: contact, admin: contact, tech: contact, billing: contact }
    });
    contactsSet = updated.ok;
  }
  if (order.auto_renew === 1) {
    await porkbunCall(env, "POST", `/domain/updateAutoRenew/${order.domain}`, { status: "on" });
  }
  const detail = await porkbunCall(env, "GET", `/domain/get/${order.domain}`);
  const domainInfo = detail.payload.domain ?? {};
  const expiresAt = typeof domainInfo.expireDate === "string" ? domainInfo.expireDate : null;
  const porkbunOrderId = typeof created.payload.orderId === "string" || typeof created.payload.orderId === "number" ? String(created.payload.orderId) : null;
  await env.DB.prepare(
    `INSERT INTO domains (id, user_id, order_id, domain, status, registrant_email,
       auto_renew, expires_at, renewal_sell_cents, contacts_set_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)
     ON CONFLICT (domain) DO UPDATE SET status = 'active', expires_at = excluded.expires_at,
       contacts_set_at = excluded.contacts_set_at, updated_at = datetime('now')`
  ).bind(
    crypto.randomUUID(),
    order.user_id,
    order.id,
    order.domain,
    registrant?.email ?? "",
    order.auto_renew,
    expiresAt,
    order.renewal_sell_cents,
    contactsSet ? (/* @__PURE__ */ new Date()).toISOString() : null
  ).run().catch(() => {
  });
  await env.DB.prepare(
    `UPDATE domain_orders SET status = 'registered', porkbun_order_id = ?,
       registered_at = datetime('now'), failure_reason = ?, updated_at = datetime('now') WHERE id = ?`
  ).bind(
    porkbunOrderId,
    contactsSet ? null : "Registered. Registrant contacts still need setting.",
    order.id
  ).run().catch(() => {
  });
  await audit(env, null, order.user_id, "domain.registered", null, order.domain);
  const buyer = await env.DB.prepare("SELECT email FROM users WHERE id = ?").bind(order.user_id).first().catch(() => null);
  if (buyer) {
    await sendDomainEmail(
      env,
      buyer.email,
      `${order.domain} is yours`,
      `${order.domain} is registered in your name${expiresAt ? ` until ${expiresAt}` : ""}. Renewal price shown at checkout was $${centsText(order.renewal_sell_cents)} for one year. Manage DNS and nameservers in Rizzbase Cloud under Domains.`
    );
  }
  const after = await domainFloatCents(env);
  await recordFloatAlert(env, after);
}
__name(fulfilDomainOrder, "fulfilDomainOrder");
async function runDomainReminders(env) {
  const balance = await domainFloatCents(env);
  await recordFloatAlert(env, balance);
  const rows = await env.DB.prepare(
    `SELECT d.id, d.user_id, d.domain, d.expires_at, d.renewal_sell_cents, u.email
       FROM domains d JOIN users u ON u.id = d.user_id
      WHERE d.status = 'active' AND d.expires_at IS NOT NULL
        AND datetime(d.expires_at) > datetime('now') AND datetime(d.expires_at) < datetime('now', '+61 days')
      LIMIT 500`
  ).all().catch(() => ({ results: [] }));
  for (const row of rows.results ?? []) {
    const sent = await env.DB.prepare(
      "SELECT days_before FROM domain_reminders WHERE domain_id = ? AND expires_at_marker = ? AND sent_at IS NOT NULL"
    ).bind(row.id, row.expires_at).all().catch(() => ({ results: [] }));
    const due = renewalReminderDue(row.expires_at, (sent.results ?? []).map((item) => item.days_before));
    if (due === null) continue;
    const claim = await env.DB.prepare(
      `INSERT OR IGNORE INTO domain_reminders (id, domain_id, user_id, days_before, expires_at_marker, sent_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))`
    ).bind(crypto.randomUUID(), row.id, row.user_id, due, row.expires_at).run().catch(() => ({ meta: { changes: 0 } }));
    if ((claim.meta.changes ?? 0) === 0) continue;
    await sendDomainEmail(
      env,
      row.email,
      `${row.domain} renews in ${due} days`,
      `${row.domain} expires on ${row.expires_at}. Renewal price quoted at purchase was $${centsText(row.renewal_sell_cents ?? 0)} for one year. Open Rizzbase Cloud Domains to renew or check auto renew. A lapsed domain can be lost, so do not leave this to the last day.`
    );
  }
}
__name(runDomainReminders, "runDomainReminders");
async function meterUsage(env, userId, projectId, kind, bytes, ops = 1) {
  await env.DB.prepare("INSERT INTO usage_events (id, user_id, project_id, kind, bytes, ops) VALUES (?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), userId, projectId, kind, Math.max(0, Math.floor(bytes)), ops).run().catch(() => {
  });
}
__name(meterUsage, "meterUsage");
async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
__name(sha256Hex, "sha256Hex");
async function copyR2(env, fromKey, toKey) {
  const object = await env.PROJECTS.get(fromKey);
  if (!object) return 0;
  const bytes = await object.arrayBuffer();
  await env.PROJECTS.put(toKey, bytes);
  return bytes.byteLength;
}
__name(copyR2, "copyR2");
function snapshotJson(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    label: row.label,
    kind: row.kind,
    projectVersion: row.project_version,
    sizeBytes: row.size_bytes + row.manifest_bytes,
    sha256: row.sha256,
    manifestSha256: row.manifest_sha256,
    recordCount: row.record_count,
    objectCount: row.object_count,
    packCount: row.pack_count,
    verifiedAt: row.verified_at,
    createdAt: row.created_at,
    proof: row.verified_at ? { verified: true, sha256: row.sha256, manifestSha256: row.manifest_sha256 } : { verified: false }
  };
}
__name(snapshotJson, "snapshotJson");
async function projectStateRows(env, projectId) {
  const [records, objects, packs] = await Promise.all([
    env.DB.prepare("SELECT collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? ORDER BY collection, record_id").bind(projectId).all().catch(() => ({ results: [] })),
    env.DB.prepare("SELECT object_id, r2_key, size_bytes, version, sha256, created_at, updated_at FROM storage_objects WHERE project_id = ? ORDER BY object_id").bind(projectId).all().catch(() => ({ results: [] })),
    env.DB.prepare("SELECT id, base_version, version, device_id, r2_key, size_bytes, created_at FROM change_packs WHERE project_id = ? ORDER BY version").bind(projectId).all().catch(() => ({ results: [] }))
  ]);
  return { records: records.results ?? [], objects: objects.results ?? [], packs: packs.results ?? [] };
}
__name(projectStateRows, "projectStateRows");
async function captureSnapshot(env, project, label, kind) {
  const id = crypto.randomUUID();
  const state = await projectStateRows(env, project.id);
  const objects = [];
  for (const object of state.objects) {
    const key = `snapshots/${project.id}/${id}/objects/${String(object.object_id)}`;
    const size = await copyR2(env, String(object.r2_key), key);
    objects.push({ ...object, r2_key: key, size_bytes: size || Number(object.size_bytes ?? 0) });
  }
  let fileKey = null;
  let fileBytes = 0;
  let fileHash = null;
  if (project.size_bytes > 0) {
    const object = await env.PROJECTS.get(project.r2_key);
    if (object) {
      const bytes = await object.arrayBuffer();
      fileKey = `snapshots/${project.id}/${id}/project.rizz`;
      await env.PROJECTS.put(fileKey, bytes);
      fileBytes = bytes.byteLength;
      fileHash = await sha256Hex(bytes);
    }
  }
  const manifest = JSON.stringify({
    format: "rizzbase.sealed-snapshot.v1",
    projectId: project.id,
    projectVersion: project.version,
    records: state.records,
    objects,
    packs: state.packs
  });
  const manifestBytes = new TextEncoder().encode(manifest);
  const manifestKey = `snapshots/${project.id}/${id}/manifest.json`;
  await env.PROJECTS.put(manifestKey, manifestBytes);
  const manifestHash2 = await sha256Hex(manifestBytes);
  let verified = true;
  if (fileKey && fileHash) {
    const back = await env.PROJECTS.get(fileKey);
    verified = !!back && await sha256Hex(await back.arrayBuffer()) === fileHash;
  }
  const manifestBack = await env.PROJECTS.get(manifestKey);
  verified = verified && !!manifestBack && await sha256Hex(await manifestBack.arrayBuffer()) === manifestHash2;
  await env.DB.prepare(
    `INSERT INTO project_snapshots (id, project_id, user_id, label, kind, project_version, file_r2_key, manifest_r2_key, size_bytes, manifest_bytes, sha256, manifest_sha256, record_count, object_count, pack_count, verified_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id,
    project.id,
    project.user_id,
    label,
    kind,
    project.version,
    fileKey,
    manifestKey,
    fileBytes,
    manifestBytes.byteLength,
    fileHash,
    manifestHash2,
    state.records.length,
    objects.length,
    state.packs.length,
    verified ? (/* @__PURE__ */ new Date()).toISOString() : null
  ).run();
  return env.DB.prepare("SELECT * FROM project_snapshots WHERE id = ?").bind(id).first();
}
__name(captureSnapshot, "captureSnapshot");
async function applyManifest(env, target, manifest, fileKey) {
  const records = manifest.records ?? [];
  const objects = manifest.objects ?? [];
  const packs = manifest.packs ?? [];
  for (const sql of [
    "DELETE FROM project_records WHERE project_id = ?",
    "DELETE FROM storage_objects WHERE project_id = ?",
    "DELETE FROM change_packs WHERE project_id = ?"
  ]) await env.DB.prepare(sql).bind(target.id).run().catch(() => {
  });
  for (const record2 of records) {
    await env.DB.prepare("INSERT INTO project_records (id, project_id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), target.id, record2.collection, record2.record_id, record2.sealed, record2.size_bytes, record2.version ?? 1, record2.owner_app_user_id ?? null, record2.created_at, record2.updated_at).run().catch(() => {
    });
  }
  for (const object of objects) {
    const liveKey = objectR2Key(target.user_id, target.id, String(object.object_id));
    const size = await copyR2(env, String(object.r2_key), liveKey);
    await env.DB.prepare("INSERT INTO storage_objects (object_id, project_id, user_id, r2_key, size_bytes, version, sha256, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(object.object_id, target.id, target.user_id, liveKey, size || Number(object.size_bytes ?? 0), object.version ?? 1, object.sha256 ?? null, object.created_at, object.updated_at).run().catch(() => {
    });
  }
  for (const pack of packs) {
    await env.DB.prepare("INSERT OR IGNORE INTO change_packs (id, project_id, user_id, base_version, version, device_id, r2_key, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), target.id, target.user_id, pack.base_version, pack.version, pack.device_id, pack.r2_key, pack.size_bytes, pack.created_at).run().catch(() => {
    });
  }
  let fileBytes = 0;
  if (fileKey) fileBytes = await copyR2(env, fileKey, target.r2_key);
  const newVersion = Math.max(target.version, Number(manifest.projectVersion ?? 0)) + 1;
  await env.DB.prepare("UPDATE projects SET version = ?, size_bytes = ?, updated_at = datetime('now') WHERE id = ?").bind(newVersion, fileBytes, target.id).run();
  return newVersion;
}
__name(applyManifest, "applyManifest");
async function cloneProject(env, source, kind, name, branchName, expiresAt) {
  const id = crypto.randomUUID();
  const r2Key = `${source.user_id}/${id}/${id}.rizz`;
  await env.DB.prepare(
    "INSERT INTO projects (id, user_id, name, r2_key, size_bytes, version, organisation_id, kind, parent_project_id, branch_name, expires_at, source_version) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, source.user_id, name, r2Key, source.version, source.organisation_id ?? null, kind, source.id, branchName, expiresAt, source.version).run();
  await env.DB.prepare("INSERT OR IGNORE INTO project_members (project_id, user_id, role) VALUES (?, ?, 'owner')").bind(id, source.user_id).run();
  const snapshot = await captureSnapshot(env, source, `Clone source for ${branchName}`, "auto");
  const target = await loadProject(env, source.user_id, id);
  if (snapshot) {
    const manifestObject = await env.PROJECTS.get(snapshot.manifest_r2_key);
    const manifest = manifestObject ? JSON.parse(await manifestObject.text()) : {};
    await applyManifest(env, { ...target, version: source.version }, manifest, snapshot.file_r2_key);
  }
  const rules = await env.DB.prepare("SELECT preset FROM project_rule_presets WHERE project_id = ?").bind(source.id).first().catch(() => null);
  if (rules) await env.DB.prepare("INSERT OR REPLACE INTO project_rule_presets (project_id, preset, updated_by) VALUES (?, ?, ?)").bind(id, rules.preset, source.user_id).run().catch(() => {
  });
  return await loadProject(env, source.user_id, id);
}
__name(cloneProject, "cloneProject");
async function ownerProjectOrError(env, auth, id, write = true) {
  const project = await loadProject(env, auth.userId, id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (write && project.role !== "owner") return jsonError(403, "FORBIDDEN", "Only the project owner can do that.");
  return project;
}
__name(ownerProjectOrError, "ownerProjectOrError");
async function createBranch(request, env, params, auth) {
  const project = await ownerProjectOrError(env, auth, params.id);
  if (project instanceof Response) return project;
  if ((project.kind ?? "main") !== "main") return jsonError(400, "VALIDATION_FAILED", "Branch from a main project.");
  const body = await readJsonBody(request);
  const branchName = cleanBranchName(body?.name ?? body?.branchName);
  if (!branchName) return jsonError(400, "VALIDATION_FAILED", "Send a plain branch name, for example feat/pharmacy-pos.");
  const pro = entitlementIsPro(await loadEntitlement(env, project.user_id));
  const count = await scalarCount(env, "SELECT COUNT(*) AS n FROM projects WHERE parent_project_id = ? AND kind = 'branch'", [project.id]);
  if (count >= branchLimits(pro).branchesPerProject) return jsonError(403, "BRANCH_LIMIT_REACHED", "This project holds the most branches its plan allows. Discard one or upgrade.");
  const clone = await cloneProject(env, project, "branch", `${project.name} (${branchName})`, branchName, null);
  await meterUsage(env, project.user_id, clone.id, "branch_create", clone.size_bytes);
  await audit(env, project.id, auth.userId, "branch.created", null, branchName);
  return json({ branch: projectJson(clone), note: "Sealed clone. Break things here safely, then promote or discard." }, 201);
}
__name(createBranch, "createBranch");
async function listBranches(_request, env, params, auth) {
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const rows = await env.DB.prepare("SELECT id, user_id, name, r2_key, size_bytes, version, organisation_id, kind, parent_project_id, branch_name, expires_at, promoted_at, source_version, created_at, updated_at FROM projects WHERE parent_project_id = ? AND kind IN ('branch','preview') AND NOT (kind = 'preview' AND expires_at IS NOT NULL AND datetime(expires_at) <= datetime('now')) ORDER BY updated_at DESC").bind(project.id).all().catch(() => ({ results: [] }));
  return json({ branches: (rows.results ?? []).map(projectJson) });
}
__name(listBranches, "listBranches");
async function promoteBranch(request, env, params, auth) {
  const branch = await ownerProjectOrError(env, auth, params.branchId);
  if (branch instanceof Response) return branch;
  if ((branch.kind ?? "main") !== "branch" || branch.parent_project_id !== params.id) return jsonError(404, "NOT_FOUND", "That branch does not exist on this project.");
  const parent = await ownerProjectOrError(env, auth, params.id);
  if (parent instanceof Response) return parent;
  const body = await readJsonBody(request).catch(() => null);
  await captureSnapshot(env, parent, `Before promote ${branch.branch_name ?? ""}`, "pre_promote");
  const branchSnapshot = await captureSnapshot(env, branch, `Promote ${branch.branch_name ?? ""}`, "auto");
  let newVersion = parent.version + 1;
  if (branchSnapshot) {
    const manifestObject = await env.PROJECTS.get(branchSnapshot.manifest_r2_key);
    const manifest = manifestObject ? JSON.parse(await manifestObject.text()) : {};
    newVersion = await applyManifest(env, parent, manifest, branchSnapshot.file_r2_key);
  }
  await env.DB.prepare("UPDATE projects SET promoted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").bind(branch.id).run();
  await audit(env, parent.id, auth.userId, "branch.promoted", null, branch.branch_name ?? null);
  let discarded = false;
  if (body?.discardAfterPromote === true) {
    await deleteProjectData(env, branch);
    discarded = true;
  }
  return json({ promoted: true, projectId: parent.id, branchId: branch.id, version: newVersion, discarded, safetySnapshot: "pre_promote" });
}
__name(promoteBranch, "promoteBranch");
async function discardBranch(_request, env, params, auth) {
  const branch = await ownerProjectOrError(env, auth, params.branchId);
  if (branch instanceof Response) return branch;
  if (!["branch", "preview"].includes(branch.kind ?? "main") || branch.parent_project_id !== params.id) return jsonError(404, "NOT_FOUND", "That branch does not exist on this project.");
  const receipt = await deleteProjectData(env, branch);
  await audit(env, params.id, auth.userId, "branch.discarded", null, branch.branch_name ?? null);
  return json({ discarded: true, branchId: branch.id, ...receipt });
}
__name(discardBranch, "discardBranch");
async function createPreview(request, env, params, auth) {
  const project = await ownerProjectOrError(env, auth, params.id);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const label = cleanBranchName(body?.name ?? body?.label ?? `pr-${Date.now()}`);
  const hours = previewExpiryHours(body?.expiresInHours);
  if (!label || hours === null) return jsonError(400, "VALIDATION_FAILED", "Send a plain preview name and expiresInHours from 1 to 168.");
  const pro = entitlementIsPro(await loadEntitlement(env, project.user_id));
  const count = await scalarCount(env, "SELECT COUNT(*) AS n FROM projects WHERE parent_project_id = ? AND kind = 'preview' AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))", [project.id]);
  if (count >= branchLimits(pro).previewsPerProject) return jsonError(403, "PREVIEW_LIMIT_REACHED", "This project holds the most live previews its plan allows.");
  const expiresAt = previewExpiresAt(/* @__PURE__ */ new Date(), hours);
  const clone = await cloneProject(env, project, "preview", `${project.name} (preview ${label})`, label, expiresAt);
  await meterUsage(env, project.user_id, clone.id, "preview_create", clone.size_bytes);
  await audit(env, project.id, auth.userId, "preview.created", null, label);
  return json({ preview: projectJson(clone), expiresAt, note: "Temporary sealed project. It deletes itself at expiry." }, 201);
}
__name(createPreview, "createPreview");
async function createSnapshot(request, env, params, auth) {
  const project = await ownerProjectOrError(env, auth, params.id);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request).catch(() => null);
  const label = cleanSnapshotLabel(body?.label);
  if (!label) return jsonError(400, "VALIDATION_FAILED", "Send a snapshot label of 1 to 120 characters.");
  const pro = entitlementIsPro(await loadEntitlement(env, project.user_id));
  const count = await scalarCount(env, "SELECT COUNT(*) AS n FROM project_snapshots WHERE project_id = ? AND kind = 'manual'", [project.id]);
  if (count >= branchLimits(pro).snapshotsPerProject) return jsonError(403, "SNAPSHOT_LIMIT_REACHED", "This project holds the most snapshots its plan allows. Delete one or upgrade.");
  const snapshot = await captureSnapshot(env, project, label, "manual");
  if (!snapshot) return jsonError(500, "SNAPSHOT_FAILED", "Snapshot could not be captured.");
  await meterUsage(env, project.user_id, project.id, "snapshot_create", snapshot.size_bytes + snapshot.manifest_bytes);
  await audit(env, project.id, auth.userId, "snapshot.created", null, label);
  return json({ snapshot: snapshotJson(snapshot) }, 201);
}
__name(createSnapshot, "createSnapshot");
async function listSnapshots(_request, env, params, auth) {
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const rows = await env.DB.prepare("SELECT * FROM project_snapshots WHERE project_id = ? ORDER BY created_at DESC LIMIT 100").bind(project.id).all().catch(() => ({ results: [] }));
  return json({ snapshots: (rows.results ?? []).map(snapshotJson) });
}
__name(listSnapshots, "listSnapshots");
async function deleteSnapshot(_request, env, params, auth) {
  const project = await ownerProjectOrError(env, auth, params.id);
  if (project instanceof Response) return project;
  const snapshot = await env.DB.prepare("SELECT * FROM project_snapshots WHERE id = ? AND project_id = ?").bind(params.snapshotId, project.id).first().catch(() => null);
  if (!snapshot) return jsonError(404, "NOT_FOUND", "That snapshot does not exist.");
  await env.DB.prepare("DELETE FROM project_snapshots WHERE id = ?").bind(snapshot.id).run();
  for (const key of [snapshot.file_r2_key, snapshot.manifest_r2_key]) if (key) await env.PROJECTS.delete(key).catch(() => {
  });
  return json({ deleted: true, snapshotId: snapshot.id });
}
__name(deleteSnapshot, "deleteSnapshot");
async function restoreSnapshot(env, project, snapshot, actorUserId) {
  const manifestObject = await env.PROJECTS.get(snapshot.manifest_r2_key);
  if (!manifestObject) return jsonError(404, "NOT_FOUND", "Snapshot manifest is missing from storage.");
  const manifestText = await manifestObject.text();
  const manifestHash2 = await sha256Hex(new TextEncoder().encode(manifestText));
  if (snapshot.manifest_sha256 && manifestHash2 !== snapshot.manifest_sha256) {
    return jsonError(409, "SNAPSHOT_CORRUPT", "Snapshot proof failed. Restore refused, live project untouched.");
  }
  await captureSnapshot(env, project, "Before restore", "pre_restore");
  const manifest = JSON.parse(manifestText);
  const newVersion = await applyManifest(env, project, manifest, snapshot.file_r2_key);
  await meterUsage(env, project.user_id, project.id, "restore", snapshot.size_bytes);
  await audit(env, project.id, actorUserId, "snapshot.restored", null, snapshot.id);
  return json({
    restored: true,
    projectId: project.id,
    snapshotId: snapshot.id,
    restoredFromVersion: snapshot.project_version,
    version: newVersion,
    proof: { verified: true, sha256: snapshot.sha256, manifestSha256: manifestHash2, recordCount: snapshot.record_count, objectCount: snapshot.object_count, packCount: snapshot.pack_count }
  });
}
__name(restoreSnapshot, "restoreSnapshot");
async function restoreSnapshotRoute(_request, env, params, auth) {
  const project = await ownerProjectOrError(env, auth, params.id);
  if (project instanceof Response) return project;
  const snapshot = await env.DB.prepare("SELECT * FROM project_snapshots WHERE id = ? AND project_id = ?").bind(params.snapshotId, project.id).first().catch(() => null);
  if (!snapshot) return jsonError(404, "NOT_FOUND", "That snapshot does not exist.");
  return restoreSnapshot(env, project, snapshot, auth.userId);
}
__name(restoreSnapshotRoute, "restoreSnapshotRoute");
async function restorePointInTime(request, env, params, auth) {
  const project = await ownerProjectOrError(env, auth, params.id);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const at = typeof body?.at === "string" ? body.at : "";
  if (!at || Number.isNaN(Date.parse(at))) return jsonError(400, "VALIDATION_FAILED", "Send at as an ISO time, for example 2027-01-01T10:05:00Z.");
  const rows = await env.DB.prepare("SELECT * FROM project_snapshots WHERE project_id = ? ORDER BY created_at DESC LIMIT 500").bind(project.id).all().catch(() => ({ results: [] }));
  const point = pickRestorePoint(rows.results ?? [], at);
  if (!point) return jsonError(404, "NO_RESTORE_POINT", "No sealed history point exists at or before that minute. History starts when this feature shipped; manual snapshots always count.");
  const response = await restoreSnapshot(env, project, point, auth.userId);
  return response;
}
__name(restorePointInTime, "restorePointInTime");
async function listHistory(_request, env, params, auth) {
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const pro = entitlementIsPro(await loadEntitlement(env, project.user_id));
  const rows = await env.DB.prepare("SELECT * FROM project_snapshots WHERE project_id = ? ORDER BY created_at DESC LIMIT 200").bind(project.id).all().catch(() => ({ results: [] }));
  return json({ historyDays: branchLimits(pro).historyDays, points: (rows.results ?? []).map(snapshotJson) });
}
__name(listHistory, "listHistory");
async function syncSession(_request, env, params, auth) {
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  return json({
    projectId: project.id,
    currentVersion: project.version,
    serverTime: (/* @__PURE__ */ new Date()).toISOString(),
    batch: { maxPacks: SYNC_BATCH_MAX_PACKS, maxBytes: SYNC_BATCH_MAX_BYTES, endpoint: `/projects/${project.id}/sync/batch` },
    rateLimit: { packsPerMinute: SYNC_RATE_LIMIT_PER_MINUTE },
    retry: { strategy: "exponential", seconds: [1, 2, 4, 8, 16, 32, 60], idempotencyKey: "Send one per pack. A retry returns the first result." }
  });
}
__name(syncSession, "syncSession");
async function syncBatch(request, env, params, auth) {
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "write")) return forbidden();
  const body = await readJsonBody(request);
  const packs = cleanSyncBatch(body?.packs);
  if (!packs) return jsonError(400, "VALIDATION_FAILED", "Send packs as a version chain, at most 20 packs and 10 MB, each with expectedVersion, deviceId and dataBase64.");
  const recent = await scalarCount(env, "SELECT COALESCE(SUM(ops),0) AS n FROM usage_events WHERE project_id = ? AND kind = 'sync_push' AND created_at >= datetime('now','-1 minute')", [project.id]);
  if (recent + packs.length > SYNC_RATE_LIMIT_PER_MINUTE) {
    return json({ error: { code: "RATE_LIMITED", message: "Too many sync packs this minute. Retry with backoff.", retryAfterSeconds: retryAfterSeconds(3) } }, 429);
  }
  const results = [];
  let current = project;
  for (const pack of packs) {
    if (pack.idempotencyKey) {
      const seen = await env.DB.prepare("SELECT pack_id, version FROM sync_idempotency WHERE project_id = ? AND idempotency_key = ?").bind(project.id, pack.idempotencyKey).first().catch(() => null);
      if (seen) {
        results.push({ packId: seen.pack_id, version: seen.version, duplicate: true });
        current = { ...current, version: seen.version };
        continue;
      }
    }
    if (pack.expectedVersion !== current.version) {
      results.push({ error: "VERSION_CONFLICT", currentVersion: current.version });
      break;
    }
    const bytes = Uint8Array.from(atob(pack.dataBase64), (c) => c.charCodeAt(0));
    const decision = decidePack(current.version, pack.expectedVersion, bytes.byteLength);
    if (!decision.ok) {
      results.push({ error: decision.code });
      break;
    }
    const packId = crypto.randomUUID();
    const r2Key = packR2Key(project.id, decision.version, packId);
    await env.PROJECTS.put(r2Key, bytes);
    const claim = await env.DB.prepare("UPDATE projects SET version = version + 1, updated_at = datetime('now') WHERE id = ? AND version = ?").bind(project.id, current.version).run();
    if ((claim.meta.changes ?? 0) === 0) {
      await env.PROJECTS.delete(r2Key).catch(() => {
      });
      results.push({ error: "VERSION_CONFLICT", currentVersion: current.version });
      break;
    }
    await env.DB.prepare("INSERT INTO change_packs (id, project_id, user_id, base_version, version, device_id, r2_key, size_bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(packId, project.id, auth.userId, current.version, decision.version, pack.deviceId, r2Key, bytes.byteLength).run();
    if (pack.idempotencyKey) await env.DB.prepare("INSERT OR IGNORE INTO sync_idempotency (project_id, idempotency_key, pack_id, version) VALUES (?, ?, ?, ?)").bind(project.id, pack.idempotencyKey, packId, decision.version).run().catch(() => {
    });
    await meterUsage(env, project.user_id, project.id, "sync_push", bytes.byteLength);
    results.push({ packId, version: decision.version });
    current = { ...current, version: decision.version };
  }
  await captureSnapshot(env, current, "Auto history", "auto").catch(() => null);
  return json({ projectId: project.id, currentVersion: current.version, results, retryAfterSeconds: retryAfterSeconds(0) }, 201);
}
__name(syncBatch, "syncBatch");
async function getPayAsYouGo(_request, env, _params, auth) {
  const usage = await usagePayload(env, auth.userId);
  return json({ payAsYouGo: usage.payAsYouGo, plan: usage.plan, storageBytes: usage.storageBytes, storageLimitBytes: usage.storageLimitBytes });
}
__name(getPayAsYouGo, "getPayAsYouGo");
async function putPayAsYouGo(request, env, _params, auth) {
  if (!auth?.sessionId) return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to change pay as you go settings.");
  const body = await readJsonBody(request);
  if (!body || typeof body.enabled !== "boolean") return jsonError(400, "VALIDATION_FAILED", "Send enabled true or false, and monthlyCapCents or null.");
  const cap = body.monthlyCapCents === null || body.monthlyCapCents === void 0 ? null : cleanPaygCapCents(body.monthlyCapCents);
  if (body.monthlyCapCents !== null && body.monthlyCapCents !== void 0 && cap === null) return jsonError(400, "VALIDATION_FAILED", "monthlyCapCents must be a whole cent amount.");
  await env.DB.prepare("INSERT INTO payg_settings (user_id, enabled, monthly_cap_cents, charging_enabled, updated_at) VALUES (?, ?, ?, ?, datetime('now')) ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, monthly_cap_cents = excluded.monthly_cap_cents, charging_enabled = excluded.charging_enabled, updated_at = datetime('now')").bind(auth.userId, body.enabled ? 1 : 0, cap, body.enabled ? 1 : 0).run();
  await ensureWalletAccounts(env, auth.userId);
  const usage = await usagePayload(env, auth.userId);
  return json({ payAsYouGo: usage.payAsYouGo, note: body.enabled ? "Pay as you go charging is on for this account. No charge was made now; settlement still needs cap headroom and available USD balance." : "Pay as you go charging is off for this account. No charge was made." });
}
__name(putPayAsYouGo, "putPayAsYouGo");
async function cleanupPreviewsAndHistory(env) {
  const expired = await env.DB.prepare("SELECT id, user_id, name, r2_key, size_bytes, version, organisation_id, kind, parent_project_id, branch_name, expires_at, created_at, updated_at FROM projects WHERE kind = 'preview' AND expires_at IS NOT NULL AND datetime(expires_at) <= datetime('now') LIMIT 100").all().catch(() => ({ results: [] }));
  for (const preview of expired.results ?? []) await deleteProjectData(env, preview).catch(() => {
  });
  const old = await env.DB.prepare("SELECT s.id, s.file_r2_key, s.manifest_r2_key, s.user_id FROM project_snapshots s WHERE s.kind = 'auto' AND s.created_at < datetime('now','-30 days') LIMIT 500").all().catch(() => ({ results: [] }));
  for (const row of old.results ?? []) {
    await env.DB.prepare("DELETE FROM project_snapshots WHERE id = ?").bind(row.id).run().catch(() => {
    });
    for (const key of [row.file_r2_key, row.manifest_r2_key]) if (key) await env.PROJECTS.delete(key).catch(() => {
    });
  }
}
__name(cleanupPreviewsAndHistory, "cleanupPreviewsAndHistory");
async function ensureWalletAccounts(env, userId) {
  for (const currency of ["USD", "NGN"]) {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO wallet_accounts (user_id, currency) VALUES (?, ?)"
    ).bind(userId, currency).run().catch(() => {
    });
  }
}
__name(ensureWalletAccounts, "ensureWalletAccounts");
async function walletAccounts(env, userId) {
  await ensureWalletAccounts(env, userId);
  const rows = await env.DB.prepare(
    "SELECT user_id, currency, balance_minor, reserved_minor, status, low_balance_threshold_minor, updated_at FROM wallet_accounts WHERE user_id = ? ORDER BY currency"
  ).bind(userId).all().catch(() => ({ results: [] }));
  return rows.results ?? [];
}
__name(walletAccounts, "walletAccounts");
async function applyLedgerEntry(env, input) {
  await ensureWalletAccounts(env, input.userId);
  const id = crypto.randomUUID();
  const reserveDelta = input.reserveDeltaMinor ?? 0;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO wallet_ledger_entries
         (id, user_id, currency, kind, amount_minor, reserve_delta_minor,
          reference, idempotency_key, source_type, source_id,
          period_start, period_end, metadata_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      input.userId,
      input.currency,
      input.kind,
      input.amountMinor,
      reserveDelta,
      input.reference,
      input.idempotencyKey,
      input.sourceType ?? null,
      input.sourceId ?? null,
      input.periodStart ?? null,
      input.periodEnd ?? null,
      input.metadata ? JSON.stringify(input.metadata) : null
    ),
    env.DB.prepare(
      `UPDATE wallet_accounts
          SET balance_minor = balance_minor + ?,
              reserved_minor = MAX(0, reserved_minor + ?),
              updated_at = datetime('now')
        WHERE user_id = ? AND currency = ?
          AND EXISTS (SELECT 1 FROM wallet_ledger_entries
                       WHERE id = ? AND applied = 0)`
    ).bind(input.amountMinor, reserveDelta, input.userId, input.currency, id),
    env.DB.prepare(
      `UPDATE wallet_ledger_entries
          SET balance_after_minor = (SELECT balance_minor FROM wallet_accounts
                                      WHERE user_id = ? AND currency = ?),
              reserved_after_minor = (SELECT reserved_minor FROM wallet_accounts
                                       WHERE user_id = ? AND currency = ?),
              applied = 1
        WHERE id = ? AND applied = 0`
    ).bind(input.userId, input.currency, input.userId, input.currency, id)
  ]);
  const row = await env.DB.prepare(
    "SELECT balance_after_minor, applied FROM wallet_ledger_entries WHERE user_id = ? AND idempotency_key = ?"
  ).bind(input.userId, input.idempotencyKey).first().catch(() => null);
  const mine = await env.DB.prepare(
    "SELECT id FROM wallet_ledger_entries WHERE id = ?"
  ).bind(id).first().catch(() => null);
  return {
    applied: Boolean(mine),
    balanceAfterMinor: row?.balance_after_minor ?? null
  };
}
__name(applyLedgerEntry, "applyLedgerEntry");
async function paygSettingsRow(env, userId) {
  return env.DB.prepare(
    `SELECT enabled, monthly_cap_cents, currency, wallet_currency,
            auto_pause_overage, low_balance_threshold_minor, charging_enabled
       FROM payg_settings WHERE user_id = ?`
  ).bind(userId).first().catch(() => null);
}
__name(paygSettingsRow, "paygSettingsRow");
async function walletPayload(env, userId) {
  const [accounts, settings, usage] = await Promise.all([
    walletAccounts(env, userId),
    paygSettingsRow(env, userId),
    usagePayload(env, userId)
  ]);
  const estimateMinor = usage.payAsYouGo.estimateCentsThisMonth;
  const balances = accounts.map((row) => {
    const state = walletAlertState({
      balanceMinor: row.balance_minor,
      reservedMinor: row.reserved_minor,
      estimateMinor: row.currency === "USD" ? estimateMinor : 0,
      capMinor: row.currency === "USD" ? settings?.monthly_cap_cents ?? null : null,
      lowBalanceThresholdMinor: settings?.low_balance_threshold_minor ?? row.low_balance_threshold_minor,
      enabled: Boolean(settings?.enabled)
    });
    return {
      currency: row.currency,
      balanceMinor: row.balance_minor,
      reservedMinor: row.reserved_minor,
      availableMinor: state.availableMinor,
      status: row.status,
      lowBalanceThresholdMinor: settings?.low_balance_threshold_minor ?? row.low_balance_threshold_minor,
      alerts: state.alerts,
      overagePaused: state.overagePaused,
      updatedAt: row.updated_at
    };
  });
  const topups = Object.values(TOPUP_PLANS).map((plan) => ({
    code: plan.code,
    currency: plan.currency,
    amountMinor: plan.amountMinor,
    amount: plan.amount,
    channel: "bachs",
    configured: Boolean(topupProductId(env.BACHS_TOPUP_PRODUCTS_JSON, plan.code))
  }));
  return {
    balances,
    enabled: Boolean(settings?.enabled),
    walletCurrency: settings?.wallet_currency ?? "USD",
    monthlyCapMinor: settings?.monthly_cap_cents ?? null,
    autoPauseOverage: settings ? Boolean(settings.auto_pause_overage) : true,
    lowBalanceThresholdMinor: settings?.low_balance_threshold_minor ?? 0,
    chargingEnabled: Boolean(settings?.charging_enabled),
    charging: settings?.charging_enabled ? "enabled" : "off",
    estimateMinorThisMonth: estimateMinor,
    estimateLinesMinor: usage.payAsYouGo.estimateLinesCents,
    rates: PAYG_RATES,
    cap: usage.payAsYouGo.cap,
    topups,
    note: settings?.charging_enabled ? "Charging is on. Top up credit lands after a signed Bachs webhook, never from the redirect. Usage debits use USD balance only; naira balance is not converted." : "Charging is off for this account. Enable pay as you go to turn it on. Top up credit lands after a signed Bachs webhook, never from the redirect."
  };
}
__name(walletPayload, "walletPayload");
async function getWallet(_request, env, _params, auth) {
  return json({ wallet: await walletPayload(env, auth.userId) });
}
__name(getWallet, "getWallet");
async function getWalletLedger(request, env, _params, auth) {
  const url = new URL(request.url);
  const currency = cleanWalletCurrency(url.searchParams.get("currency"));
  const limitRaw = Number(url.searchParams.get("limit") ?? 50);
  const limit = Number.isSafeInteger(limitRaw) ? Math.min(200, Math.max(1, limitRaw)) : 50;
  const rows = await env.DB.prepare(
    `SELECT id, currency, kind, amount_minor, reserve_delta_minor,
            balance_after_minor, reserved_after_minor, reference,
            source_type, source_id, period_start, period_end, created_at
       FROM wallet_ledger_entries
      WHERE user_id = ? AND (? IS NULL OR currency = ?)
      ORDER BY created_at DESC, rowid DESC LIMIT ?`
  ).bind(auth.userId, currency, currency, limit).all().catch(() => ({ results: [] }));
  return json({
    entries: (rows.results ?? []).map((row) => ({
      id: row.id,
      currency: row.currency,
      kind: row.kind,
      amountMinor: row.amount_minor,
      reserveDeltaMinor: row.reserve_delta_minor,
      balanceAfterMinor: row.balance_after_minor,
      reservedAfterMinor: row.reserved_after_minor,
      reference: row.reference,
      sourceType: row.source_type,
      sourceId: row.source_id,
      periodStart: row.period_start,
      periodEnd: row.period_end,
      createdAt: row.created_at
    }))
  });
}
__name(getWalletLedger, "getWalletLedger");
async function getWalletInvoices(_request, env, _params, auth) {
  const invoices = await env.DB.prepare(
    `SELECT id, currency, period_key, period_start, period_end,
            subtotal_minor, total_minor, status, receipt_reference,
            issued_at, due_at, paid_at, created_at
       FROM wallet_invoices WHERE user_id = ?
      ORDER BY created_at DESC LIMIT 50`
  ).bind(auth.userId).all().catch(() => ({ results: [] }));
  const out = [];
  for (const invoice of invoices.results ?? []) {
    const lines = await env.DB.prepare(
      "SELECT meter_kind, quantity, unit, rate_minor, amount_minor, description FROM wallet_invoice_lines WHERE invoice_id = ?"
    ).bind(invoice.id).all().catch(() => ({ results: [] }));
    out.push({
      id: invoice.id,
      currency: invoice.currency,
      periodKey: invoice.period_key,
      periodStart: invoice.period_start,
      periodEnd: invoice.period_end,
      subtotalMinor: invoice.subtotal_minor,
      totalMinor: invoice.total_minor,
      status: invoice.status,
      receiptReference: invoice.receipt_reference,
      issuedAt: invoice.issued_at,
      dueAt: invoice.due_at,
      paidAt: invoice.paid_at,
      createdAt: invoice.created_at,
      lines: (lines.results ?? []).map((line) => ({
        meterKind: line.meter_kind,
        quantity: line.quantity,
        unit: line.unit,
        rateMinor: line.rate_minor,
        amountMinor: line.amount_minor,
        description: line.description
      }))
    });
  }
  return json({ invoices: out });
}
__name(getWalletInvoices, "getWalletInvoices");
async function createWalletTopup(request, env, _params, auth) {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to top up.");
  }
  const body = await readJsonBody(request);
  const plan = topupPlanByCode(body?.code);
  if (!plan) return jsonError(400, "VALIDATION_FAILED", "Send a known top up code.");
  const productId = topupProductId(env.BACHS_TOPUP_PRODUCTS_JSON, plan.code);
  if (!env.BACHS_API_KEY || !productId) {
    return jsonError(
      503,
      "TOPUP_NOT_CONFIGURED",
      "Top up checkout is gated until the fixed Bachs top up products are created and mapped. No charge was started."
    );
  }
  const user = await env.DB.prepare("SELECT id, email FROM users WHERE id = ?").bind(auth.userId).first();
  if (!user) return jsonError(404, "NOT_FOUND", "That account no longer exists.");
  const reference = `rzb_topup_${crypto.randomUUID().replace(/-/g, "")}`;
  await ensureWalletAccounts(env, user.id);
  await env.DB.prepare(
    `INSERT INTO wallet_topups
       (id, user_id, currency, amount_minor, plan_code, product_id, checkout_reference)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    crypto.randomUUID(),
    user.id,
    plan.currency,
    plan.amountMinor,
    plan.code,
    productId,
    reference
  ).run();
  let response;
  try {
    response = await fetch(`${bachsBaseUrl(env.BACHS_API_KEY)}/v1/checkout-sessions`, {
      method: "POST",
      signal: AbortSignal.timeout(15e3),
      headers: {
        authorization: `Bearer ${env.BACHS_API_KEY}`,
        "content-type": "application/json",
        "idempotency-key": reference
      },
      body: JSON.stringify(topupCheckoutBody({
        plan,
        productId,
        userId: user.id,
        email: user.email,
        reference,
        appBaseUrl: env.APP_BASE_URL ?? "https://www.rizzbase.tech"
      }))
    });
  } catch {
    await env.DB.prepare(
      "UPDATE wallet_topups SET status = 'failed', updated_at = datetime('now') WHERE checkout_reference = ?"
    ).bind(reference).run().catch(() => {
    });
    return jsonError(502, "BILLING_UNAVAILABLE", "The payment provider could not be reached. Try again.");
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || typeof payload?.checkout_url !== "string" || !payload.checkout_url.startsWith("https://")) {
    await env.DB.prepare(
      "UPDATE wallet_topups SET status = 'failed', updated_at = datetime('now') WHERE checkout_reference = ?"
    ).bind(reference).run().catch(() => {
    });
    return jsonError(502, "BILLING_UNAVAILABLE", "Top up checkout could not be created. Try again.");
  }
  if (typeof payload.checkout_id === "string") {
    await env.DB.prepare(
      "UPDATE wallet_topups SET checkout_id = ?, updated_at = datetime('now') WHERE checkout_reference = ?"
    ).bind(payload.checkout_id, reference).run().catch(() => {
    });
  }
  await audit(env, null, user.id, "wallet.topup_checkout_created", null, plan.code);
  return json({
    checkoutUrl: payload.checkout_url,
    reference,
    code: plan.code,
    currency: plan.currency,
    amountMinor: plan.amountMinor,
    note: "Balance credits after a signed Bachs webhook, never from the redirect."
  });
}
__name(createWalletTopup, "createWalletTopup");
async function putWalletSettings(request, env, _params, auth) {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to change wallet settings.");
  }
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "VALIDATION_FAILED", "Send wallet settings.");
  const current = await paygSettingsRow(env, auth.userId);
  const enabled = typeof body.enabled === "boolean" ? body.enabled : Boolean(current?.enabled);
  const cap = body.monthlyCapMinor === void 0 ? current?.monthly_cap_cents ?? null : body.monthlyCapMinor === null ? null : cleanPaygCapCents(body.monthlyCapMinor);
  if (body.monthlyCapMinor !== void 0 && body.monthlyCapMinor !== null && cap === null) {
    return jsonError(400, "VALIDATION_FAILED", "monthlyCapMinor must be a whole minor amount.");
  }
  const walletCurrency = body.walletCurrency === void 0 ? cleanWalletCurrency(current?.wallet_currency) ?? "USD" : cleanWalletCurrency(body.walletCurrency);
  if (!walletCurrency) return jsonError(400, "VALIDATION_FAILED", "walletCurrency must be USD or NGN.");
  const low = body.lowBalanceThresholdMinor === void 0 ? current?.low_balance_threshold_minor ?? 0 : cleanMinorAmount(body.lowBalanceThresholdMinor);
  if (low === null) return jsonError(400, "VALIDATION_FAILED", "lowBalanceThresholdMinor must be a whole minor amount.");
  const autoPause = typeof body.autoPauseOverage === "boolean" ? body.autoPauseOverage : current ? Boolean(current.auto_pause_overage) : true;
  const chargingEnabled = typeof body.enabled === "boolean" ? body.enabled : Boolean(current?.charging_enabled);
  await env.DB.prepare(
    `INSERT INTO payg_settings
       (user_id, enabled, monthly_cap_cents, currency, wallet_currency,
        auto_pause_overage, low_balance_threshold_minor, charging_enabled,
        updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET
       enabled = excluded.enabled,
       monthly_cap_cents = excluded.monthly_cap_cents,
       currency = excluded.currency,
       wallet_currency = excluded.wallet_currency,
       auto_pause_overage = excluded.auto_pause_overage,
       low_balance_threshold_minor = excluded.low_balance_threshold_minor,
       charging_enabled = excluded.charging_enabled,
       updated_at = datetime('now')`
  ).bind(
    auth.userId,
    enabled ? 1 : 0,
    cap,
    walletCurrency,
    walletCurrency,
    autoPause ? 1 : 0,
    low,
    chargingEnabled ? 1 : 0
  ).run();
  await ensureWalletAccounts(env, auth.userId);
  await env.DB.prepare(
    "UPDATE wallet_accounts SET low_balance_threshold_minor = ?, updated_at = datetime('now') WHERE user_id = ? AND currency = ?"
  ).bind(low, auth.userId, walletCurrency).run().catch(() => {
  });
  return json({ wallet: await walletPayload(env, auth.userId), note: chargingEnabled ? "Settings saved. Charging is on for this account; no charge was made now." : "Settings saved. Charging is off for this account; no charge was made." });
}
__name(putWalletSettings, "putWalletSettings");
async function creditWalletTopup(env, payment, eventId) {
  const stored = await env.DB.prepare(
    "SELECT id, user_id, currency, amount_minor, status FROM wallet_topups WHERE checkout_reference = ?"
  ).bind(payment.reference).first().catch(() => null);
  if (!stored || stored.user_id !== payment.userId || stored.currency !== payment.currency || stored.amount_minor !== payment.amountMinor) {
    await audit(
      env,
      null,
      payment.userId,
      "wallet.topup_unmatched",
      null,
      payment.reference
    );
    return false;
  }
  const result = await applyLedgerEntry(env, {
    userId: payment.userId,
    currency: payment.currency,
    kind: "topup_credit",
    amountMinor: payment.amountMinor,
    reference: `topup:${payment.reference}`,
    idempotencyKey: `topup:${payment.reference}`,
    sourceType: "bachs_topup",
    sourceId: payment.reference,
    metadata: { planCode: payment.plan.code, eventId }
  });
  await env.DB.prepare(
    `UPDATE wallet_topups
        SET status = 'paid', checkout_id = COALESCE(checkout_id, ?),
            charge_id = COALESCE(charge_id, ?), webhook_event_id = ?,
            paid_at = COALESCE(paid_at, datetime('now')),
            updated_at = datetime('now')
      WHERE checkout_reference = ? AND status IN ('pending', 'paid')`
  ).bind(payment.checkoutId, payment.chargeId, eventId, payment.reference).run().catch(() => {
  });
  if (result.applied) {
    await audit(
      env,
      null,
      payment.userId,
      "wallet.topup_credited",
      null,
      `${payment.plan.code}:${payment.amountMinor}${payment.currency}`
    );
  }
  return true;
}
__name(creditWalletTopup, "creditWalletTopup");
async function reverseWalletTopup(env, reversal, eventId) {
  const stored = await env.DB.prepare(
    "SELECT id, user_id, currency, amount_minor, status FROM wallet_topups WHERE checkout_reference = ?"
  ).bind(reversal.reference).first().catch(() => null);
  if (!stored || stored.status !== "paid") return false;
  if (reversal.currency && reversal.currency !== stored.currency) return false;
  const amount = Math.min(
    reversal.amountMinor ?? stored.amount_minor,
    stored.amount_minor
  );
  if (amount <= 0) return false;
  const result = await applyLedgerEntry(env, {
    userId: stored.user_id,
    currency: stored.currency,
    kind: "reversal",
    amountMinor: -amount,
    reference: `topup-reversal:${reversal.reference}`,
    idempotencyKey: `topup-reversal:${reversal.reference}`,
    sourceType: "bachs_topup_reversal",
    sourceId: reversal.reference ?? void 0,
    metadata: { eventId }
  });
  await env.DB.prepare(
    "UPDATE wallet_topups SET status = 'reversed', updated_at = datetime('now') WHERE checkout_reference = ?"
  ).bind(reversal.reference).run().catch(() => {
  });
  if (result.applied) {
    await audit(
      env,
      null,
      stored.user_id,
      "wallet.topup_reversed",
      null,
      `${reversal.reference}:${amount}${stored.currency}`
    );
  }
  return true;
}
__name(reverseWalletTopup, "reverseWalletTopup");
async function adminWallet(request, env, params, auth) {
  const gate = await adminGate(env, auth, "manage");
  if (gate) return gate;
  if (!await userExists(env, params.userId)) {
    return jsonError(404, "NOT_FOUND", "That account does not exist.");
  }
  if (request.method === "GET") {
    const ledger = await env.DB.prepare(
      `SELECT id, currency, kind, amount_minor, balance_after_minor,
              reference, source_type, created_at
         FROM wallet_ledger_entries WHERE user_id = ?
        ORDER BY created_at DESC, rowid DESC LIMIT 100`
    ).bind(params.userId).all().catch(() => ({ results: [] }));
    return json({
      wallet: await walletPayload(env, params.userId),
      ledger: ledger.results ?? []
    });
  }
  const body = await readJsonBody(request);
  const currency = cleanWalletCurrency(body?.currency);
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  const idempotencyKey = cleanIdempotencyKey(body?.idempotencyKey);
  const kind = body?.kind === "refund_credit" ? "refund_credit" : "admin_adjustment";
  const amount = cleanMinorAmount(body?.amountMinor, { allowNegative: kind === "admin_adjustment" });
  if (!currency || !reason || reason.length > 500 || !idempotencyKey || amount === null || amount === 0) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send currency, a non zero whole amountMinor, a reason and an idempotencyKey."
    );
  }
  const before = (await walletAccounts(env, params.userId)).find((row) => row.currency === currency);
  const result = await applyLedgerEntry(env, {
    userId: params.userId,
    currency,
    kind,
    amountMinor: amount,
    reference: `admin:${idempotencyKey}`,
    idempotencyKey,
    sourceType: "admin",
    sourceId: auth.userId,
    metadata: { reason }
  });
  if (result.applied) {
    await env.DB.prepare(
      `INSERT INTO wallet_admin_audit
         (id, actor_user_id, target_user_id, currency, action, amount_minor,
          balance_before_minor, balance_after_minor, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      crypto.randomUUID(),
      auth.userId,
      params.userId,
      currency,
      kind,
      amount,
      before?.balance_minor ?? 0,
      result.balanceAfterMinor,
      reason
    ).run().catch(() => {
    });
    await audit(
      env,
      null,
      auth.userId,
      `wallet.${kind}`,
      params.userId,
      `${amount}${currency}:${reason}`
    );
  }
  return json({
    applied: result.applied,
    balanceAfterMinor: result.balanceAfterMinor,
    wallet: await walletPayload(env, params.userId)
  });
}
__name(adminWallet, "adminWallet");
async function runWalletSettlement(env) {
  const users = await env.DB.prepare(
    "SELECT user_id FROM payg_settings WHERE enabled = 1 LIMIT 500"
  ).all().catch(() => ({ results: [] }));
  const now = /* @__PURE__ */ new Date();
  const key = periodKey(now);
  const periodStart = `${key}-01`;
  const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  for (const { user_id: userId } of users.results ?? []) {
    try {
      const settings = await paygSettingsRow(env, userId);
      const usage = await usagePayload(env, userId);
      const estimate = usage.payAsYouGo.estimateCentsThisMonth;
      const currency = "USD";
      const accounts = await walletAccounts(env, userId);
      const account = accounts.find((row) => row.currency === currency);
      const available = (account?.balance_minor ?? 0) - (account?.reserved_minor ?? 0);
      const state = walletAlertState({
        balanceMinor: account?.balance_minor ?? 0,
        reservedMinor: account?.reserved_minor ?? 0,
        estimateMinor: estimate,
        capMinor: settings?.monthly_cap_cents ?? null,
        lowBalanceThresholdMinor: settings?.low_balance_threshold_minor ?? 0,
        enabled: true
      });
      for (const kind of state.alerts) {
        await env.DB.prepare(
          `INSERT INTO wallet_alerts (id, user_id, currency, kind, threshold_minor, detail, last_sent_at)
           VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(user_id, currency, kind) DO UPDATE SET
             detail = excluded.detail, last_sent_at = datetime('now')`
        ).bind(
          crypto.randomUUID(),
          userId,
          currency,
          kind,
          settings?.low_balance_threshold_minor ?? 0,
          `available=${available} estimate=${estimate}`
        ).run().catch(() => {
        });
      }
      if (estimate <= 0) continue;
      const invoiceId = crypto.randomUUID();
      await env.DB.prepare(
        `INSERT OR IGNORE INTO wallet_invoices
           (id, user_id, currency, period_key, period_start, period_end,
            subtotal_minor, total_minor, status, issued_at, due_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'issued', datetime('now'),
                 datetime('now', '+14 days'))`
      ).bind(
        invoiceId,
        userId,
        currency,
        key,
        periodStart,
        periodEnd,
        estimate,
        estimate
      ).run();
      const invoice = await env.DB.prepare(
        "SELECT id, status FROM wallet_invoices WHERE user_id = ? AND currency = ? AND period_key = ?"
      ).bind(userId, currency, key).first().catch(() => null);
      if (!invoice || invoice.status === "void") continue;
      await env.DB.prepare(
        `UPDATE wallet_invoices
            SET subtotal_minor = ?, total_minor = ?, status = 'issued',
                issued_at = COALESCE(issued_at, datetime('now')),
                updated_at = datetime('now')
          WHERE id = ?`
      ).bind(estimate, estimate, invoice.id).run().catch(() => {
      });
      await env.DB.prepare("DELETE FROM wallet_invoice_lines WHERE invoice_id = ?").bind(invoice.id).run().catch(() => {
      });
      for (const [meter, cents] of Object.entries(usage.payAsYouGo.estimateLinesCents)) {
        if (!cents) continue;
        await env.DB.prepare(
          `INSERT INTO wallet_invoice_lines
             (id, invoice_id, meter_kind, quantity, unit, rate_minor, amount_minor, description)
           VALUES (?, ?, ?, 1, 'period', ?, ?, ?)`
        ).bind(
          crypto.randomUUID(),
          invoice.id,
          meter,
          cents,
          cents,
          `${meter} usage for ${key} at approved pay as you go rates`
        ).run().catch(() => {
        });
      }
      const debited = await env.DB.prepare(
        `SELECT COALESCE(SUM(-amount_minor), 0) AS minor
           FROM wallet_ledger_entries
          WHERE user_id = ? AND currency = ? AND kind = 'usage_debit'
            AND source_type = 'wallet_invoice' AND source_id = ?
            AND applied = 1`
      ).bind(userId, currency, invoice.id).first().catch(() => null);
      const alreadyDebitedMinor = Math.max(0, debited?.minor ?? 0);
      const decision = settlementDecision({
        chargingEnabled: Boolean(settings?.charging_enabled),
        estimateMinor: estimate,
        alreadyDebitedMinor,
        capMinor: settings?.monthly_cap_cents ?? null,
        availableMinor: available
      });
      if (decision.action === "none" && decision.reason === "already_debited") {
        await env.DB.prepare(
          `UPDATE wallet_invoices
              SET status = 'paid',
                  paid_at = COALESCE(paid_at, datetime('now')),
                  receipt_reference = COALESCE(receipt_reference, ?),
                  updated_at = datetime('now')
            WHERE id = ?`
        ).bind(`rcpt_${invoice.id.replace(/-/g, "")}`, invoice.id).run().catch(() => {
        });
      }
      if (decision.action === "debit") {
        const result = await applyLedgerEntry(env, {
          userId,
          currency,
          kind: "usage_debit",
          amountMinor: -decision.debitMinor,
          reference: `usage:${key}:${currency}:${estimate}`,
          idempotencyKey: `usage:${key}:${currency}:${estimate}`,
          sourceType: "wallet_invoice",
          sourceId: invoice.id,
          periodStart,
          periodEnd,
          metadata: {
            periodKey: key,
            estimateMinor: estimate,
            alreadyDebitedMinor
          }
        });
        if (result.applied) {
          await env.DB.prepare(
            `UPDATE wallet_invoices
                SET status = 'paid', paid_at = datetime('now'),
                    receipt_reference = ?, updated_at = datetime('now')
              WHERE id = ?`
          ).bind(`rcpt_${invoice.id.replace(/-/g, "")}`, invoice.id).run().catch(() => {
          });
          await audit(
            env,
            null,
            userId,
            "wallet.usage_debited",
            null,
            `${decision.debitMinor}${currency}:${key}`
          );
        }
      }
    } catch {
    }
  }
}
__name(runWalletSettlement, "runWalletSettlement");
var routes = [
  { method: "GET", segments: ["health"], requiresAuth: false, handler: health },
  { method: "POST", segments: ["projects"], requiresAuth: true, handler: createProject },
  { method: "POST", segments: ["projects", ":id", "branches"], requiresAuth: true, handler: createBranch },
  { method: "GET", segments: ["projects", ":id", "branches"], requiresAuth: true, handler: listBranches },
  { method: "POST", segments: ["projects", ":id", "branches", ":branchId", "promote"], requiresAuth: true, handler: promoteBranch },
  { method: "DELETE", segments: ["projects", ":id", "branches", ":branchId"], requiresAuth: true, handler: discardBranch },
  { method: "POST", segments: ["projects", ":id", "previews"], requiresAuth: true, handler: createPreview },
  { method: "POST", segments: ["projects", ":id", "snapshots"], requiresAuth: true, handler: createSnapshot },
  { method: "GET", segments: ["projects", ":id", "snapshots"], requiresAuth: true, handler: listSnapshots },
  { method: "DELETE", segments: ["projects", ":id", "snapshots", ":snapshotId"], requiresAuth: true, handler: deleteSnapshot },
  { method: "POST", segments: ["projects", ":id", "snapshots", ":snapshotId", "restore"], requiresAuth: true, handler: restoreSnapshotRoute },
  { method: "POST", segments: ["projects", ":id", "restore"], requiresAuth: true, handler: restorePointInTime },
  { method: "GET", segments: ["projects", ":id", "history"], requiresAuth: true, handler: listHistory },
  { method: "GET", segments: ["projects", ":id", "sync", "session"], requiresAuth: true, handler: syncSession },
  { method: "POST", segments: ["projects", ":id", "sync", "batch"], requiresAuth: true, handler: syncBatch },
  { method: "GET", segments: ["billing", "pay-as-you-go"], requiresAuth: true, handler: getPayAsYouGo },
  { method: "PUT", segments: ["billing", "pay-as-you-go"], requiresAuth: true, handler: putPayAsYouGo },
  { method: "GET", segments: ["billing", "wallet"], requiresAuth: true, handler: getWallet },
  { method: "GET", segments: ["billing", "wallet", "ledger"], requiresAuth: true, handler: getWalletLedger },
  { method: "GET", segments: ["billing", "wallet", "invoices"], requiresAuth: true, handler: getWalletInvoices },
  { method: "POST", segments: ["billing", "wallet", "topup"], requiresAuth: true, handler: createWalletTopup },
  { method: "PUT", segments: ["billing", "wallet", "settings"], requiresAuth: true, handler: putWalletSettings },
  { method: "GET", segments: ["admin", "wallet", ":userId"], requiresAuth: true, handler: adminWallet },
  { method: "POST", segments: ["admin", "wallet", ":userId", "adjustment"], requiresAuth: true, handler: adminWallet },
  { method: "GET", segments: ["projects"], requiresAuth: true, handler: listProjects },
  { method: "GET", segments: ["projects", ":id", "file"], requiresAuth: true, handler: downloadProjectFile },
  { method: "GET", segments: ["projects", ":id", "export"], requiresAuth: true, handler: exportProject },
  { method: "GET", segments: ["projects", ":id", "export", "stream"], requiresAuth: true, handler: exportProjectStream },
  { method: "GET", segments: ["projects", ":id", "changes"], requiresAuth: true, handler: listChangeEvents },
  { method: "POST", segments: ["projects", ":id", "webhooks"], requiresAuth: true, handler: createWebhook },
  { method: "GET", segments: ["projects", ":id", "webhooks"], requiresAuth: true, handler: listWebhooks },
  { method: "PUT", segments: ["projects", ":id", "webhooks", ":webhookId"], requiresAuth: true, handler: updateWebhook },
  { method: "DELETE", segments: ["projects", ":id", "webhooks", ":webhookId"], requiresAuth: true, handler: deleteWebhook },
  { method: "POST", segments: ["projects", ":id", "webhooks", ":webhookId", "test"], requiresAuth: true, handler: testWebhook },
  { method: "GET", segments: ["projects", ":id", "webhooks", ":webhookId", "deliveries"], requiresAuth: true, handler: listWebhookDeliveries },
  { method: "DELETE", segments: ["projects", ":id"], requiresAuth: true, handler: deleteProject },
  { method: "PUT", segments: ["projects", ":id", "file"], requiresAuth: true, handler: uploadProjectFile },
  { method: "POST", segments: ["projects", ":id", "packs"], requiresAuth: true, handler: uploadPack },
  { method: "GET", segments: ["projects", ":id", "packs"], requiresAuth: true, handler: listPacks },
  { method: "GET", segments: ["projects", ":id", "packs", ":packId"], requiresAuth: true, handler: downloadPack },
  { method: "GET", segments: ["projects", ":id", "live"], requiresAuth: false, handler: liveRoom },
  { method: "GET", segments: ["projects", ":id", "members"], requiresAuth: true, handler: listMembers },
  { method: "POST", segments: ["projects", ":id", "members"], requiresAuth: true, handler: addMember },
  { method: "DELETE", segments: ["projects", ":id", "members", ":userId"], requiresAuth: true, handler: removeMember },
  { method: "GET", segments: ["projects", ":id", "audit"], requiresAuth: true, handler: listAuditEvents },
  { method: "PUT", segments: ["projects", ":id", "objects", ":objectId"], requiresAuth: true, handler: putObject },
  { method: "GET", segments: ["projects", ":id", "objects"], requiresAuth: true, handler: listObjects },
  { method: "GET", segments: ["projects", ":id", "objects", ":objectId"], requiresAuth: true, handler: getObject },
  { method: "HEAD", segments: ["projects", ":id", "objects", ":objectId"], requiresAuth: true, handler: getObject },
  { method: "DELETE", segments: ["projects", ":id", "objects", ":objectId"], requiresAuth: true, handler: deleteObject },
  { method: "POST", segments: ["projects", ":id", "keys"], requiresAuth: true, handler: createProjectKey },
  { method: "GET", segments: ["projects", ":id", "keys"], requiresAuth: true, handler: listProjectKeys },
  { method: "DELETE", segments: ["projects", ":id", "keys", ":keyId"], requiresAuth: true, handler: revokeProjectKey },
  { method: "POST", segments: ["projects", ":id", "keys", ":keyId", "rotate"], requiresAuth: true, handler: rotateProjectKey },
  { method: "POST", segments: ["projects", ":id", "collections", ":collection", "records"], requiresAuth: true, handler: createRecord },
  { method: "PUT", segments: ["projects", ":id", "collections", ":collection", "records", ":recordId"], requiresAuth: true, handler: putRecord },
  { method: "GET", segments: ["projects", ":id", "collections", ":collection", "records"], requiresAuth: true, handler: listRecords },
  { method: "GET", segments: ["projects", ":id", "collections", ":collection", "records", ":recordId"], requiresAuth: true, handler: getRecord },
  { method: "DELETE", segments: ["projects", ":id", "collections", ":collection", "records", ":recordId"], requiresAuth: true, handler: deleteRecord },
  { method: "GET", segments: ["projects", ":id", "collections"], requiresAuth: true, handler: listCollections },
  { method: "POST", segments: ["projects", ":id", "editor", "audit"], requiresAuth: true, handler: editorAudit },
  { method: "GET", segments: ["projects", ":id", "editor", "saved-queries"], requiresAuth: true, handler: listSavedQueries },
  { method: "POST", segments: ["projects", ":id", "editor", "saved-queries"], requiresAuth: true, handler: createSavedQuery },
  { method: "DELETE", segments: ["projects", ":id", "editor", "saved-queries", ":queryId"], requiresAuth: true, handler: deleteSavedQuery },
  { method: "GET", segments: ["projects", ":id", "rules"], requiresAuth: true, handler: getProjectRules },
  { method: "PUT", segments: ["projects", ":id", "rules"], requiresAuth: true, handler: putProjectRules },
  { method: "POST", segments: ["projects", ":id", "rules", "simulate"], requiresAuth: true, handler: simulateProjectRules },
  { method: "POST", segments: ["projects", ":id", "app-auth", "signup"], requiresAuth: true, handler: appAuthSignup },
  { method: "POST", segments: ["projects", ":id", "app-auth", "login"], requiresAuth: true, handler: appAuthLogin },
  { method: "POST", segments: ["projects", ":id", "app-auth", "anonymous"], requiresAuth: true, handler: appAuthAnonymous },
  { method: "POST", segments: ["projects", ":id", "app-auth", "upgrade"], requiresAuth: true, handler: appAuthUpgrade },
  { method: "GET", segments: ["projects", ":id", "app-auth", "me"], requiresAuth: true, handler: appAuthMe },
  { method: "POST", segments: ["projects", ":id", "app-auth", "logout"], requiresAuth: true, handler: appAuthLogout },
  { method: "POST", segments: ["projects", ":id", "app-auth", "password-reset"], requiresAuth: true, handler: appAuthPasswordReset },
  { method: "GET", segments: ["projects", ":id", "app-users"], requiresAuth: true, handler: listAppUsers },
  { method: "GET", segments: ["projects", ":id", "app-users", "export.csv"], requiresAuth: true, handler: exportAppUsers },
  { method: "GET", segments: ["projects", ":id", "app-users", "auth-events"], requiresAuth: true, handler: listAppAuthEvents },
  { method: "PATCH", segments: ["projects", ":id", "app-users", ":userId"], requiresAuth: true, handler: updateAppUser },
  { method: "GET", segments: ["projects", ":id", "health"], requiresAuth: true, handler: projectHealth },
  { method: "POST", segments: ["projects", ":id", "app-users", "import"], requiresAuth: true, handler: importAppUsers },
  { method: "POST", segments: ["projects", ":id", "app-users", ":userId", "disable"], requiresAuth: true, handler: disableAppUser },
  { method: "POST", segments: ["projects", ":id", "app-users", ":userId", "enable"], requiresAuth: true, handler: enableAppUser },
  { method: "DELETE", segments: ["projects", ":id", "app-users", ":userId"], requiresAuth: true, handler: deleteAppUser },
  { method: "POST", segments: ["projects", ":id", "app-users", ":userId", "revoke-sessions"], requiresAuth: true, handler: revokeAppUserSessions },
  { method: "POST", segments: ["projects", ":id", "app-users", ":userId", "reset-token"], requiresAuth: true, handler: createAppUserResetToken },
  { method: "POST", segments: ["keys"], requiresAuth: true, handler: createApiKey },
  { method: "GET", segments: ["keys"], requiresAuth: true, handler: listApiKeys },
  { method: "DELETE", segments: ["keys", ":id"], requiresAuth: true, handler: revokeApiKey },
  { method: "POST", segments: ["organisations"], requiresAuth: true, handler: createOrganisation },
  { method: "GET", segments: ["organisations"], requiresAuth: true, handler: listOrganisations },
  { method: "POST", segments: ["organisations", "invites", "accept"], requiresAuth: true, handler: acceptOrganisationInvite },
  { method: "GET", segments: ["organisations", ":id"], requiresAuth: true, handler: getOrganisation },
  { method: "PUT", segments: ["organisations", ":id"], requiresAuth: true, handler: updateOrganisation },
  { method: "DELETE", segments: ["organisations", ":id"], requiresAuth: true, handler: deleteOrganisation },
  { method: "GET", segments: ["organisations", ":id", "members"], requiresAuth: true, handler: listOrganisationMembers },
  { method: "POST", segments: ["organisations", ":id", "members"], requiresAuth: true, handler: addOrganisationMember },
  { method: "PUT", segments: ["organisations", ":id", "members", ":userId"], requiresAuth: true, handler: updateOrganisationMember },
  { method: "DELETE", segments: ["organisations", ":id", "members", ":userId"], requiresAuth: true, handler: removeOrganisationMember },
  { method: "POST", segments: ["organisations", ":id", "invites"], requiresAuth: true, handler: createOrganisationInvite },
  { method: "PUT", segments: ["projects", ":id", "organisation"], requiresAuth: true, handler: attachProjectOrganisation },
  { method: "POST", segments: ["machine-keys"], requiresAuth: true, handler: createMachineKey },
  { method: "GET", segments: ["machine-keys"], requiresAuth: true, handler: listMachineKeys },
  { method: "DELETE", segments: ["machine-keys", ":id"], requiresAuth: true, handler: revokeMachineKey },
  { method: "POST", segments: ["machine-keys", ":id", "rotate"], requiresAuth: true, handler: rotateMachineKey },
  { method: "POST", segments: ["agent-keys"], requiresAuth: true, handler: createAgentKey },
  { method: "GET", segments: ["agent-keys"], requiresAuth: true, handler: listAgentKeys },
  { method: "DELETE", segments: ["agent-keys", ":id"], requiresAuth: true, handler: revokeAgentKey },
  { method: "POST", segments: ["agent-passports"], requiresAuth: true, handler: createAgentPassport },
  { method: "GET", segments: ["agent-passports"], requiresAuth: true, handler: listAgentPassports },
  { method: "DELETE", segments: ["agent-passports", ":id"], requiresAuth: true, handler: revokeAgentPassport },
  { method: "GET", segments: ["agent-passports", ":id", "receipts"], requiresAuth: true, handler: listPassportReceipts },
  { method: "POST", segments: ["agent-passport", "handshake", "start"], requiresAuth: false, handler: passportHandshakeStart },
  { method: "POST", segments: ["agent-passport", "handshake", "complete"], requiresAuth: false, handler: passportHandshakeComplete },
  { method: "GET", segments: ["agent-passport", "context"], requiresAuth: true, handler: passportContextRoute },
  { method: "GET", segments: ["agent-passport", "history"], requiresAuth: true, handler: passportHistoryRoute },
  { method: "GET", segments: ["agent-passport", "receipts"], requiresAuth: true, handler: passportReceiptsRoute },
  { method: "POST", segments: ["auth", "signup"], requiresAuth: false, handler: signup },
  { method: "POST", segments: ["auth", "login"], requiresAuth: false, handler: login },
  { method: "POST", segments: ["auth", "logout"], requiresAuth: true, handler: logout },
  { method: "GET", segments: ["auth", "me"], requiresAuth: true, handler: me },
  { method: "POST", segments: ["auth", "verify"], requiresAuth: false, handler: verifyEmail },
  { method: "POST", segments: ["auth", "resend-verification"], requiresAuth: true, handler: resendVerification },
  { method: "POST", segments: ["auth", "forgot-password"], requiresAuth: false, handler: forgotPassword },
  { method: "POST", segments: ["auth", "reset-password"], requiresAuth: false, handler: resetPassword },
  { method: "GET", segments: ["usage"], requiresAuth: true, handler: getUsage },
  { method: "DELETE", segments: ["account"], requiresAuth: true, handler: deleteAccount },
  { method: "GET", segments: ["mcp"], requiresAuth: true, handler: mcpInfo },
  { method: "POST", segments: ["mcp"], requiresAuth: true, handler: mcpCall },
  { method: "POST", segments: ["early-access"], requiresAuth: false, handler: applyEarlyAccess },
  { method: "GET", segments: ["admin", "early-access"], requiresAuth: true, handler: listApplications },
  { method: "POST", segments: ["admin", "early-access", ":id"], requiresAuth: true, handler: reviewApplication },
  { method: "GET", segments: ["admin", "overview"], requiresAuth: true, handler: adminOverview },
  { method: "POST", segments: ["admin", "sentry-test"], requiresAuth: true, handler: sentryTest },
  { method: "GET", segments: ["admin", "users"], requiresAuth: true, handler: adminUsers },
  { method: "GET", segments: ["admin", "projects"], requiresAuth: true, handler: adminProjects },
  { method: "GET", segments: ["admin", "audit"], requiresAuth: true, handler: adminAudit },
  { method: "GET", segments: ["admin", "admins"], requiresAuth: true, handler: listAdmins },
  { method: "POST", segments: ["admin", "invites"], requiresAuth: true, handler: createAdminInvite },
  { method: "DELETE", segments: ["admin", "invites", ":id"], requiresAuth: true, handler: revokeAdminInvite },
  { method: "DELETE", segments: ["admin", "admins", ":userId"], requiresAuth: true, handler: removeAdminMember },
  { method: "POST", segments: ["admin", "invites", "accept"], requiresAuth: false, handler: acceptAdminInvite },
  { method: "POST", segments: ["auth", "change-password"], requiresAuth: true, handler: changePassword },
  { method: "GET", segments: ["auth", "mfa", "status"], requiresAuth: true, handler: mfaStatus },
  { method: "POST", segments: ["auth", "mfa", "enroll"], requiresAuth: true, handler: mfaEnroll },
  { method: "POST", segments: ["auth", "mfa", "confirm"], requiresAuth: true, handler: mfaConfirm },
  { method: "POST", segments: ["auth", "mfa", "login"], requiresAuth: false, handler: mfaLogin },
  { method: "GET", segments: ["auth", "mfa", "challenge"], requiresAuth: false, handler: mfaChallengeStatus },
  { method: "POST", segments: ["auth", "mfa", "disable"], requiresAuth: true, handler: mfaDisable },
  { method: "POST", segments: ["auth", "mfa", "recovery", "regenerate"], requiresAuth: true, handler: mfaRegenerateRecovery },
  { method: "GET", segments: ["billing", "status"], requiresAuth: true, handler: billingStatus },
  { method: "POST", segments: ["billing", "checkout"], requiresAuth: true, handler: createBillingCheckout },
  { method: "POST", segments: ["billing", "webhook"], requiresAuth: false, handler: bachsWebhook },
  { method: "POST", segments: ["projects", ":id", "site", "deploys"], requiresAuth: true, handler: createSiteDeploy },
  { method: "GET", segments: ["projects", ":id", "site", "deploys"], requiresAuth: true, handler: listSiteDeploys },
  { method: "POST", segments: ["projects", ":id", "site", "deploys", ":deployId", "publish"], requiresAuth: true, handler: publishSiteDeploy },
  { method: "POST", segments: ["projects", ":id", "live-ticket"], requiresAuth: true, handler: createLiveTicket },
  { method: "PUT", segments: ["projects", ":id", "auth-providers", ":provider"], requiresAuth: true, handler: putAuthProvider },
  { method: "GET", segments: ["projects", ":id", "auth-providers"], requiresAuth: true, handler: listAuthProviders },
  { method: "POST", segments: ["projects", ":id", "app-auth", "external"], requiresAuth: true, handler: appAuthExternal },
  { method: "POST", segments: ["projects", ":id", "functions"], requiresAuth: true, handler: createEdgeFunction },
  { method: "GET", segments: ["projects", ":id", "functions"], requiresAuth: true, handler: listEdgeFunctions },
  { method: "DELETE", segments: ["projects", ":id", "functions", ":name"], requiresAuth: true, handler: deleteEdgeFunction },
  { method: "POST", segments: ["projects", ":id", "functions", ":name", "invoke"], requiresAuth: true, handler: invokeEdgeFunction },
  { method: "GET", segments: ["billing", "proof"], requiresAuth: true, handler: billingProof },
  { method: "GET", segments: ["domains", "status"], requiresAuth: true, handler: domainsStatus },
  { method: "POST", segments: ["domains", "search"], requiresAuth: true, handler: searchDomains },
  { method: "POST", segments: ["domains", "checkout"], requiresAuth: true, handler: createDomainCheckout },
  { method: "GET", segments: ["domains"], requiresAuth: true, handler: listDomainOrders },
  { method: "GET", segments: ["domains", ":domain", "dns"], requiresAuth: true, handler: domainDns },
  { method: "POST", segments: ["domains", ":domain", "dns"], requiresAuth: true, handler: domainDns },
  { method: "DELETE", segments: ["domains", ":domain", "dns"], requiresAuth: true, handler: domainDns },
  { method: "PUT", segments: ["domains", ":domain", "nameservers"], requiresAuth: true, handler: domainNameservers },
  { method: "GET", segments: ["admin", "domains"], requiresAuth: true, handler: adminDomainAlerts }
];
function matchSegments(pattern, actual) {
  if (pattern.length !== actual.length) return null;
  const params = {};
  for (let i = 0; i < pattern.length; i++) {
    const part = pattern[i];
    if (part.startsWith(":")) {
      params[part.slice(1)] = decodeURIComponent(actual[i]);
    } else if (part !== actual[i]) {
      return null;
    }
  }
  return params;
}
__name(matchSegments, "matchSegments");
function corsHeaders(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return {};
  const url = new URL(request.url);
  const recordRoute = /^\/projects\/[^/]+\/collections\/[^/]+\/records(?:\/[^/]+)?$/.test(url.pathname) || /^\/projects\/[^/]+\/app-auth\/(signup|login|anonymous|upgrade|me|logout|password-reset)$/.test(url.pathname);
  let browserOrigin = false;
  try {
    const parsed = new URL(origin);
    browserOrigin = parsed.protocol === "https:" || (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") && parsed.protocol === "http:";
  } catch {
    browserOrigin = false;
  }
  if (!ALLOWED_ORIGINS.includes(origin) && !(recordRoute && browserOrigin)) return {};
  return {
    ...ALLOWED_ORIGINS.includes(origin) ? { "Access-Control-Allow-Credentials": "true" } : {},
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": CORS_ALLOW_METHODS,
    "Access-Control-Allow-Headers": CORS_ALLOW_HEADERS,
    "Access-Control-Expose-Headers": CORS_EXPOSE_HEADERS,
    Vary: "Origin"
  };
}
__name(corsHeaders, "corsHeaders");
function withCors(response, headers) {
  if (Object.keys(headers).length === 0) return response;
  const stamped = new Response(response.body, response);
  for (const [name, value] of Object.entries(headers)) {
    stamped.headers.set(name, value);
  }
  return stamped;
}
__name(withCors, "withCors");
async function handleFetch(request, env, ctx) {
  const cors = corsHeaders(request);
  if (request.method === "OPTIONS") {
    return withCors(new Response(null, { status: 204 }), cors);
  }
  const url = new URL(request.url);
  const segments = url.pathname.split("/").filter(Boolean);
  if ((request.method === "GET" || request.method === "HEAD") && segments[0] === "sites" && segments[1]) {
    const sitePath = segments.slice(2).map((part) => decodeURIComponent(part)).join("/");
    return withCors(await serveSite(request, env, segments[1], sitePath), cors);
  }
  for (const route of routes) {
    if (route.method !== request.method) continue;
    const params = matchSegments(route.segments, segments);
    if (!params) continue;
    let auth = null;
    if (route.requiresAuth) {
      const result = await authenticate(request, env);
      if (result instanceof Response) return withCors(result, cors);
      auth = result;
      const key = route.segments.join("/");
      const gateExempt = key.startsWith("admin/") || key === "auth/me" || key === "auth/logout" || key === "auth/change-password" || key === "auth/resend-verification";
      if (!gateExempt) {
        const caller = await env.DB.prepare(
          "SELECT email, must_change_password FROM users WHERE id = ?"
        ).bind(auth.userId).first();
        if (cloudGateActive(env) && (!caller || !await hasCloudAccess(env, caller.email, auth.userId))) {
          return withCors(cloudGateError(), cors);
        }
        if (caller?.must_change_password) {
          return withCors(jsonError(
            403,
            "PASSWORD_CHANGE_REQUIRED",
            "Change your temporary password before using Rizzbase Cloud."
          ), cors);
        }
      }
    }
    if (auth && !auth.sessionId && !auth.agentKeyId && !auth.machineKeyId && !auth.passportId && !auth.projectKeyType && !auth.appUserId) {
      const key = route.segments.join("/");
      const mutating = request.method !== "GET" && request.method !== "HEAD";
      const sensitive = mutating && (key.startsWith("keys") || key.includes("/keys") || key.startsWith("machine-keys") || key.startsWith("agent-keys") || key.startsWith("agent-passports") || key.startsWith("organisations") || key.includes("/members") || key.includes("/webhooks") || key.includes("/functions") || key.includes("/auth-providers")) || key.startsWith("admin/") || key === "account" || mutating && (key.includes("/branches") || key.includes("/snapshots") || key.includes("/restore") || key.includes("/promote") || key.includes("/previews") || key === "billing/pay-as-you-go") || key.startsWith("billing/wallet") || key === "billing/checkout" || key.startsWith("domains") || key.includes("/export") || key.includes("/app-users") || request.method === "DELETE" && key === "projects/:id" || request.method === "POST" && key === "projects/:id/site/deploys/:deployId/publish";
      if (sensitive) {
        return withCors(jsonError(
          403,
          "FORBIDDEN",
          "Sign in to the dashboard for that action. Account keys cannot manage keys, members, billing or deletion."
        ), cors);
      }
    }
    if (auth?.agentKeyId) {
      const key = route.segments.join("/");
      if (key !== "mcp") {
        return withCors(
          jsonError(403, "READ_ONLY", "Agent keys can use read only MCP metadata tools only."),
          cors
        );
      }
    }
    if (auth?.passportId) {
      const key = route.segments.join("/");
      const passportRoute = key === "mcp" || key === "agent-passport/context" || key === "agent-passport/history" || key === "agent-passport/receipts";
      if (!passportRoute) {
        return withCors(
          jsonError(
            403,
            "PASSPORT_SCOPE_FORBIDDEN",
            "Agent Passport sessions can use MCP and passport context, history and receipts only."
          ),
          cors
        );
      }
    }
    if (auth?.machineKeyId) {
      const key = route.segments.join("/");
      const needed = machineRouteScope(request.method, key);
      if (!needed || !(auth.machineScopes ?? []).includes(needed)) {
        return withCors(
          jsonError(403, "FORBIDDEN", "That machine key cannot use this route."),
          cors
        );
      }
      if (params.id && !(auth.machineProjectIds ?? []).includes(params.id)) {
        return withCors(
          jsonError(404, "NOT_FOUND", "That project does not exist."),
          cors
        );
      }
    }
    if (auth?.projectKeyType) {
      const key = route.segments.join("/");
      const projectKeyRoute = key.startsWith("projects/:id/collections/:collection/records") || key.startsWith("projects/:id/app-auth/") || key === "projects/:id/app-users/import" || key === "projects/:id/app-users/:userId/reset-token";
      if (!projectKeyRoute || params.id !== auth.projectId) {
        return withCors(
          jsonError(403, "FORBIDDEN", "That project key cannot use this route."),
          cors
        );
      }
    }
    if (auth?.appUserId) {
      const key = route.segments.join("/");
      const appRoute = key.startsWith("projects/:id/collections/:collection/records") || key === "projects/:id/app-auth/me" || key === "projects/:id/app-auth/logout" || key === "projects/:id/app-auth/upgrade";
      if (!appRoute || params.id !== auth.projectId) {
        return withCors(
          jsonError(403, "FORBIDDEN", "That app session cannot use this route."),
          cors
        );
      }
    }
    const response = await route.handler(request, env, params, auth);
    if (response.status >= 500 && !await isExpectedGatedResponse(response)) {
      const routePattern = route.segments.join("/");
      ctx.waitUntil(captureSentryError(
        {
          dsn: env.SENTRY_DSN,
          environment: env.ENVIRONMENT || "production",
          release: env.SENTRY_RELEASE
        },
        new Error(
          `Cloud API returned ${response.status} for ${request.method} /${routePattern}`
        ),
        {
          route: routePattern,
          method: request.method,
          status: response.status,
          source: "http-5xx"
        }
      ));
    }
    return withCors(response, cors);
  }
  return withCors(
    jsonError(404, "NOT_FOUND", "No route matches that path."),
    cors
  );
}
__name(handleFetch, "handleFetch");
var index_default = {
  async fetch(request, env, ctx) {
    try {
      return await handleFetch(request, env, ctx);
    } catch (error) {
      const url = new URL(request.url);
      ctx.waitUntil(captureSentryError(
        {
          dsn: env.SENTRY_DSN,
          environment: env.ENVIRONMENT || "production",
          release: env.SENTRY_RELEASE
        },
        error,
        {
          route: url.pathname,
          method: request.method,
          status: 500,
          source: "unhandled"
        }
      ));
      return withCors(
        jsonError(500, "INTERNAL_ERROR", "Something went wrong. Try again."),
        corsHeaders(request)
      );
    }
  },
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(Promise.all([runDomainReminders(env), cleanupPreviewsAndHistory(env), runWalletSettlement(env)]));
  }
};
export {
  ProjectRoom,
  index_default as default
};
//# sourceMappingURL=index.js.map
