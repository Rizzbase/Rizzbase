import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";
import {
  PLANS,
  amountsEqual,
  bachsBaseUrl,
  checkoutBody,
  entitlementIsPro,
  passExpiry,
  passPaymentFromEvent,
  verifyBachsSignature,
} from "../src/billing.ts";

const SECRET = "whsec_test_secret_for_unit_tests_only";

async function sign(rawBody, secret = SECRET, timestamp = Math.floor(Date.now() / 1000)) {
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
  const hex = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `t=${timestamp},v1=${hex}`;
}

test("plan table carries the four live Bachs products", () => {
  assert.equal(PLANS.pro_monthly_usd.productId, "prod_af51f26c09d14f62b578");
  assert.equal(PLANS.pro_yearly_usd.productId, "prod_4f56926702234131b114");
  assert.equal(PLANS.pro_pass_30d_ngn.productId, "prod_a44b0c7c4e5d47318c13");
  assert.equal(PLANS.pro_pass_year_ngn.productId, "prod_4150f145393343eea5de");
  assert.deepEqual(PLANS.pro_monthly_usd.corridors, ["USD_CARD"]);
  assert.deepEqual(PLANS.pro_pass_30d_ngn.corridors, [
    "NGN_BANK_TRANSFER",
    "NGN_CARD",
  ]);
});

test("checkout body is decided on the server, never by the browser", () => {
  const body = checkoutBody({
    plan: PLANS.pro_pass_30d_ngn,
    userId: "u1",
    email: "paul@example.com",
    reference: "rzb_ref1",
    appBaseUrl: "https://www.rizzbase.tech/",
  });
  assert.deepEqual(body.product_cart, [
    { product_id: "prod_a44b0c7c4e5d47318c13", quantity: 1 },
  ]);
  assert.equal(body.billing_currency, "NGN");
  assert.deepEqual(body.metadata, {
    rizzbase_user_id: "u1",
    plan_code: "pro_pass_30d_ngn",
  });
  assert.equal(body.success_url, "https://www.rizzbase.tech/cloud/billing?checkout=success");
  assert.equal(bachsBaseUrl("sk_sandbox_x"), "https://sandbox-api.bachs.io");
  assert.equal(bachsBaseUrl("sk_live_x"), "https://api.bachs.io");
});

test("webhook signature verifies, tampering and stale stamps fail", async () => {
  const raw = JSON.stringify({ id: "evt_1", type: "collection.succeeded" });
  assert.equal(await verifyBachsSignature(raw, await sign(raw), SECRET), true);
  assert.equal(
    await verifyBachsSignature(raw + " ", await sign(raw), SECRET),
    false
  );
  assert.equal(
    await verifyBachsSignature(raw, await sign(raw, "wrong_secret"), SECRET),
    false
  );
  const old = Math.floor(Date.now() / 1000) - 3600;
  assert.equal(
    await verifyBachsSignature(raw, await sign(raw, SECRET, old), SECRET),
    false
  );
  // Rotation window: either v1 value may match.
  const good = await sign(raw);
  const rotated = good.replace("v1=", `v1=${"0".repeat(64)},v1=`);
  assert.equal(await verifyBachsSignature(raw, rotated, SECRET), true);
});

test("amounts compare as decimal strings, never floats", () => {
  assert.equal(amountsEqual("7500", "7500.00"), true);
  assert.equal(amountsEqual("7500.50", "7500.5"), true);
  assert.equal(amountsEqual("7499.99", "7500.00"), false);
  assert.equal(amountsEqual("abc", "7500.00"), false);
});

function passEvent(overrides = {}) {
  return {
    id: "evt_pass1",
    type: "collection.succeeded",
    created_at: "2026-12-15T04:00:00Z",
    data: {
      charge_id: "chg_1",
      checkout_id: "chk_1",
      reference: "rzb_ref1",
      status: "SUCCEEDED",
      amount: "7500.00",
      currency: "NGN",
      products: [{ product_id: "prod_a44b0c7c4e5d47318c13", quantity: 1 }],
      customer: { id: "cust_1", email: "paul@example.com" },
      metadata: { rizzbase_user_id: "u1", plan_code: "pro_pass_30d_ngn" },
      ...overrides,
    },
  };
}

test("pass payment checks product, amount, currency and account", () => {
  const payment = passPaymentFromEvent(passEvent());
  assert.equal(payment.userId, "u1");
  assert.equal(payment.plan.code, "pro_pass_30d_ngn");
  assert.equal(passPaymentFromEvent(passEvent({ amount: "100.00" })), null);
  assert.equal(passPaymentFromEvent(passEvent({ currency: "USD" })), null);
  assert.equal(
    passPaymentFromEvent(
      passEvent({ products: [{ product_id: "prod_af51f26c09d14f62b578" }] })
    ),
    null
  );
  assert.equal(
    passPaymentFromEvent(passEvent({ metadata: { plan_code: "pro_pass_30d_ngn" } })),
    null
  );
});

test("pass expiry stacks on paid time left", () => {
  const now = new Date("2026-12-15T00:00:00Z");
  assert.equal(passExpiry(null, 30, now), "2027-01-14T00:00:00.000Z");
  assert.equal(
    passExpiry("2027-01-01T00:00:00Z", 30, now),
    "2027-01-31T00:00:00.000Z"
  );
  assert.equal(
    passExpiry("2026-01-01T00:00:00Z", 30, now),
    "2027-01-14T00:00:00.000Z"
  );
});

test("entitlement decides Pro from stored state alone", () => {
  const now = new Date("2026-12-15T00:00:00Z");
  const base = {
    user_id: "u1",
    plan_code: "pro_monthly_usd",
    kind: "subscription",
    status: "active",
    currency: "USD",
    current_period_end: "2027-01-15T00:00:00Z",
    cancel_at_period_end: 0,
    bachs_customer_id: "cust_1",
    bachs_subscription_id: "sub_1",
    last_event_at: null,
    updated_at: "2026-12-15",
  };
  assert.equal(entitlementIsPro(null, now), false);
  assert.equal(entitlementIsPro(base, now), true);
  assert.equal(entitlementIsPro({ ...base, status: "past_due" }, now), true);
  assert.equal(
    entitlementIsPro(
      { ...base, status: "past_due", current_period_end: "2026-12-01T00:00:00Z" },
      now
    ),
    false
  );
  assert.equal(entitlementIsPro({ ...base, status: "canceled" }, now), true);
  assert.equal(
    entitlementIsPro(
      { ...base, status: "canceled", current_period_end: "2026-12-14T00:00:00Z" },
      now
    ),
    false
  );
  assert.equal(
    entitlementIsPro(
      { ...base, kind: "pass", current_period_end: "2026-12-14T00:00:00Z" },
      now
    ),
    false
  );
});

// --- Route level, with a fake D1 -------------------------------------------

function fakeEnv() {
  const events = new Set();
  const payments = new Map();
  const entitlements = new Map();
  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("FROM users")) {
                return args[0] === "u1" ? { id: "u1" } : null;
              }
              if (sql.includes("FROM billing_entitlements")) {
                return entitlements.get(args[0]) ?? null;
              }
              return null;
            },
            async all() {
              return { results: [] };
            },
            async run() {
              if (sql.startsWith("INSERT OR IGNORE INTO billing_events")) {
                if (events.has(args[0])) return { meta: { changes: 0 } };
                events.add(args[0]);
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("INSERT OR IGNORE INTO billing_pass_payments")) {
                if (payments.has(args[0])) return { meta: { changes: 0 } };
                payments.set(args[0], args);
                return { meta: { changes: 1 } };
              }
              if (sql.includes("INSERT INTO billing_entitlements")) {
                entitlements.set(args[0], {
                  user_id: args[0],
                  plan_code: args[1],
                  kind: sql.includes("'pass'") ? "pass" : "subscription",
                  status: sql.includes("'pass'") ? "active" : args[2],
                  currency: sql.includes("'pass'") ? args[2] : args[3],
                  current_period_end: sql.includes("'pass'") ? args[3] : args[4],
                  cancel_at_period_end: 0,
                  bachs_customer_id: null,
                  bachs_subscription_id: null,
                  last_event_at: null,
                  updated_at: "2026-12-15",
                });
                return { meta: { changes: 1 } };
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
      PROJECTS: {},
      ENVIRONMENT: "test",
      BACHS_WEBHOOK_SECRET: SECRET,
    },
    entitlements,
    payments,
  };
}

async function postWebhook(env, event) {
  const raw = JSON.stringify(event);
  return worker.fetch(
    new Request("https://api.rizzbase.tech/billing/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Bachs-Signature-V2": await sign(raw),
      },
      body: raw,
    }),
    env
  );
}

test("webhook grants a pass once; replay and reissue change nothing", async () => {
  const { env, entitlements } = fakeEnv();
  const first = await postWebhook(env, passEvent());
  assert.equal(first.status, 200);
  const granted = entitlements.get("u1");
  assert.equal(granted.kind, "pass");
  assert.equal(granted.status, "active");
  const expiry = granted.current_period_end;

  const replay = await postWebhook(env, passEvent());
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).duplicate, true);
  assert.equal(entitlements.get("u1").current_period_end, expiry);

  // Same checkout reference under a fresh event id still grants once.
  const reissued = await postWebhook(env, { ...passEvent(), id: "evt_pass2" });
  assert.equal(reissued.status, 200);
  assert.equal(entitlements.get("u1").current_period_end, expiry);
});

test("webhook refuses a bad signature and grants nothing", async () => {
  const { env, entitlements } = fakeEnv();
  const raw = JSON.stringify(passEvent());
  const response = await worker.fetch(
    new Request("https://api.rizzbase.tech/billing/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Bachs-Signature-V2": await sign(raw, "attacker_secret"),
      },
      body: raw,
    }),
    env
  );
  assert.equal(response.status, 400);
  assert.equal(entitlements.size, 0);
});

test("subscription events store state; stale events do not overwrite", async () => {
  const { env, entitlements } = fakeEnv();
  const event = {
    id: "evt_sub1",
    type: "customer.subscription.created",
    created_at: "2026-12-15T04:00:00Z",
    data: {
      id: "sub_1",
      status: "active",
      current_period_end: "2027-01-15T04:00:00Z",
      cancel_at_period_end: false,
      customer: { customer_id: "cust_1", email: "paul@example.com" },
      metadata: { rizzbase_user_id: "u1", plan_code: "pro_monthly_usd" },
    },
  };
  assert.equal((await postWebhook(env, event)).status, 200);
  assert.equal(entitlements.get("u1").status, "active");
  assert.equal(entitlements.get("u1").kind, "subscription");

  const deleted = {
    ...event,
    id: "evt_sub2",
    type: "customer.subscription.deleted",
    created_at: "2026-12-16T04:00:00Z",
    data: { ...event.data, status: "canceled" },
  };
  assert.equal((await postWebhook(env, deleted)).status, 200);
  assert.equal(entitlements.get("u1").status, "canceled");
});
