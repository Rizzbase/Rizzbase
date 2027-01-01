import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";
import {
  PLANS,
  amountsAtLeast,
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


test("amounts at least compares decimal strings without floats", () => {
  assert.equal(amountsAtLeast("7500.00", "7500.00"), true);
  assert.equal(amountsAtLeast("8000", "7500.00"), true);
  assert.equal(amountsAtLeast("7499.99", "7500.00"), false);
  assert.equal(amountsAtLeast("7500.01", "7500.1"), false);
  assert.equal(amountsAtLeast("abc", "7500.00"), false);
});

// --- Route level, with a real SQLite database behind a D1 shim --------
// The schema under test is the production schema, so atomic claims,
// stacking arithmetic and replay behaviour are proven against the
// same SQL D1 runs, not against a pattern matching fake.

import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

const SCHEMA = readFileSync(new URL("../../schema.sql", import.meta.url), "utf8");
const CTX = { waitUntil() {} };

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function makeEnv() {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  const state = { failEntitlementWrite: false };
  const DB = {
    prepare(sql) {
      const bind = (...args) => {
        const clean = args.map((a) => (a === undefined ? null : a));
        return {
          async first() {
            return db.prepare(sql).get(...clean) ?? null;
          },
          async all() {
            return { results: db.prepare(sql).all(...clean) };
          },
          async run() {
            if (
              state.failEntitlementWrite &&
              sql.includes("INSERT INTO billing_entitlements")
            ) {
              state.failEntitlementWrite = false;
              throw new Error("injected entitlement write failure");
            }
            const result = db.prepare(sql).run(...clean);
            return { meta: { changes: Number(result.changes) } };
          },
        };
      };
      return { bind, ...bind() };
    },
  };
  const objects = new Map();
  const env = {
    DB,
    PROJECTS: {
      async put(key, bytes) { objects.set(key, bytes); },
      async get(key) {
        const bytes = objects.get(key);
        return bytes ? { body: bytes, size: bytes.byteLength ?? bytes.length } : null;
      },
      async delete(key) { objects.delete(key); },
    },
    ENVIRONMENT: "test",
    BACHS_API_KEY: "sk_sandbox_test",
    BACHS_WEBHOOK_SECRET: SECRET,
  };
  const addUser = async (id) => {
    db.prepare(
      "INSERT INTO users (id, email, password_hash, email_verified_at) VALUES (?, ?, 'x', datetime('now'))"
    ).run(id, `${id}@example.com`);
    const token = `rzb_sess_${id}_token`;
    db.prepare(
      "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)"
    ).run(`sess_${id}`, id, await sha256Hex(token),
      new Date(Date.now() + 86400000).toISOString());
    return token;
  };
  return { env, db, state, objects, addUser };
}

async function postWebhook(env, event, headers = {}) {
  const raw = JSON.stringify(event);
  return worker.fetch(
    new Request("https://api.rizzbase.tech/billing/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Bachs-Signature-V2": await sign(raw),
        ...headers,
      },
      body: raw,
    }),
    env,
    CTX
  );
}

function entitlementRow(db, userId) {
  return db.prepare("SELECT * FROM billing_entitlements WHERE user_id = ?")
    .get(userId) ?? null;
}

async function billingStatus(env, token) {
  const response = await worker.fetch(
    new Request("https://api.rizzbase.tech/billing/status", {
      headers: { "X-Api-Key": token },
    }),
    env,
    CTX
  );
  assert.equal(response.status, 200);
  return response.json();
}

test("webhook grants a pass once; replay and reissue change nothing", async () => {
  const { env, db, addUser } = await makeEnv();
  await addUser("u1");
  const first = await postWebhook(env, passEvent());
  assert.equal(first.status, 200);
  const granted = entitlementRow(db, "u1");
  assert.equal(granted.kind, "pass");
  assert.equal(granted.status, "active");
  const expiry = granted.current_period_end;
  const days = (Date.parse(expiry) - Date.now()) / 86400000;
  assert.ok(days > 29 && days < 31, `pass expiry about 30 days out, got ${days}`);

  const replay = await postWebhook(env, passEvent());
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).duplicate, true);
  assert.equal(entitlementRow(db, "u1").current_period_end, expiry);

  // Same checkout reference under a fresh event id still grants once.
  const reissued = await postWebhook(env, { ...passEvent(), id: "evt_pass2" });
  assert.equal(reissued.status, 200);
  assert.equal(entitlementRow(db, "u1").current_period_end, expiry);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM billing_pass_payments").get().n, 1);
});

test("a failed webhook write is retried, not swallowed as a duplicate", async () => {
  const { env, db, state, addUser } = await makeEnv();
  const token = await addUser("u1");
  state.failEntitlementWrite = true;
  const failed = await postWebhook(env, passEvent());
  assert.equal(failed.status, 500);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM billing_events").get().n, 0,
    "nothing is recorded for work that never landed");
  // The payment row already carries the paid time.
  assert.equal((await billingStatus(env, token)).plan, "pro");

  const retry = await postWebhook(env, passEvent());
  assert.equal(retry.status, 200);
  assert.notEqual((await retry.json()).duplicate, true);
  const expiry = entitlementRow(db, "u1").current_period_end;
  const days = (Date.parse(expiry) - Date.now()) / 86400000;
  assert.ok(days > 29 && days < 31, "retry grants once, never twice");

  const replay = await postWebhook(env, passEvent());
  assert.equal((await replay.json()).duplicate, true);
  assert.equal(entitlementRow(db, "u1").current_period_end, expiry);
});

test("parallel pass payments stack instead of overwriting each other", async () => {
  const { env, db, addUser } = await makeEnv();
  await addUser("u1");
  const second = passEvent({ reference: "rzb_ref2", charge_id: "chg_2" });
  second.id = "evt_pass_b";
  const [a, b] = await Promise.all([
    postWebhook(env, passEvent()),
    postWebhook(env, second),
  ]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  const expiry = db.prepare(
    "SELECT MAX(granted_until) AS until FROM billing_pass_payments").get().until;
  const days = (Date.parse(expiry) - Date.now()) / 86400000;
  assert.ok(days > 59 && days < 61, `two paid passes stack to 60 days, got ${days}`);
});

test("checkout.completed grants the same pass once, collection replay dedupes", async () => {
  const { env, db, addUser } = await makeEnv();
  await addUser("u1");
  const completed = {
    id: "evt_chk1",
    type: "checkout.completed",
    created_at: "2026-12-15T04:00:00Z",
    data: {
      id: "chk_1",
      status: "completed",
      mode: "payment",
      payment_status: "paid",
      amount: "7500.00",
      currency: "NGN",
      reference: "rzb_ref1",
      customer: { id: "cust_1" },
      metadata: { rizzbase_user_id: "u1", plan_code: "pro_pass_30d_ngn" },
    },
  };
  assert.equal((await postWebhook(env, completed)).status, 200);
  const expiry = entitlementRow(db, "u1").current_period_end;
  assert.equal((await postWebhook(env, passEvent())).status, 200);
  assert.equal(entitlementRow(db, "u1").current_period_end, expiry);

  // A free checkout grants nothing.
  const free = structuredClone(completed);
  free.id = "evt_chk2";
  free.data.reference = "rzb_ref_free";
  free.data.payment_status = "no_payment_required";
  assert.equal((await postWebhook(env, free)).status, 200);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM billing_pass_payments").get().n, 1);
});

test("overpayment grants, underpayment audits and grants nothing", async () => {
  const { env, db, addUser } = await makeEnv();
  const token = await addUser("u1");
  const under = passEvent({ amount: "7000.00", status: "ACCEPTED" });
  assert.equal((await postWebhook(env, under)).status, 200);
  assert.equal((await billingStatus(env, token)).plan, "free");
  assert.equal(
    db.prepare(
      "SELECT COUNT(*) AS n FROM audit_events WHERE action = 'billing.collection_unmatched'"
    ).get().n, 1);

  const over = passEvent({
    amount: "8000.00", status: "OVERPAID", reference: "rzb_ref_over",
  });
  over.id = "evt_over";
  assert.equal((await postWebhook(env, over)).status, 200);
  assert.equal((await billingStatus(env, token)).plan, "pro");
});

test("webhook refuses a bad signature and grants nothing", async () => {
  const { env, db, addUser } = await makeEnv();
  await addUser("u1");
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
    env,
    CTX
  );
  assert.equal(response.status, 400);
  assert.equal(entitlementRow(db, "u1"), null);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM billing_events").get().n, 0);
});

test("V1 signature headers verify under the same rules", async () => {
  const { env, db, addUser } = await makeEnv();
  await addUser("u1");
  const raw = JSON.stringify(passEvent());
  const v2 = await sign(raw);
  const [, signature] = v2.split("v1=");
  const timestamp = v2.split(",")[0].slice(2);
  const response = await worker.fetch(
    new Request("https://api.rizzbase.tech/billing/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Bachs-Timestamp": timestamp,
        "X-Bachs-Signature": signature,
      },
      body: raw,
    }),
    env,
    CTX
  );
  assert.equal(response.status, 200);
  assert.equal(entitlementRow(db, "u1").kind, "pass");
});

function subscriptionEvent(overrides = {}) {
  return {
    id: "evt_sub1",
    type: "customer.subscription.created",
    created_at: "2026-12-15T04:00:00Z",
    data: {
      id: "sub_1",
      status: "active",
      currency: "USD",
      current_period_end: "2027-01-15T04:00:00Z",
      cancel_at_period_end: false,
      customer: { customer_id: "cust_1", email: "paul@example.com" },
      product: { id: "prod_af51f26c09d14f62b578" },
      metadata: { rizzbase_user_id: "u1", plan_code: "pro_monthly_usd" },
      ...overrides,
    },
  };
}

test("subscription events store state; stale events do not overwrite", async () => {
  const { env, db, addUser } = await makeEnv();
  await addUser("u1");
  assert.equal((await postWebhook(env, subscriptionEvent())).status, 200);
  assert.equal(entitlementRow(db, "u1").status, "active");
  assert.equal(entitlementRow(db, "u1").kind, "subscription");

  const deleted = subscriptionEvent({ status: "canceled" });
  deleted.id = "evt_sub2";
  deleted.type = "customer.subscription.deleted";
  deleted.created_at = "2026-12-16T04:00:00Z";
  assert.equal((await postWebhook(env, deleted)).status, 200);
  assert.equal(entitlementRow(db, "u1").status, "canceled");

  // An older active event arriving late cannot revive it.
  const stale = subscriptionEvent();
  stale.id = "evt_sub3";
  stale.created_at = "2026-12-15T05:00:00Z";
  assert.equal((await postWebhook(env, stale)).status, 200);
  assert.equal(entitlementRow(db, "u1").status, "canceled");
});

test("a subscription for another product grants nothing, product beats metadata", async () => {
  const { env, db, addUser } = await makeEnv();
  const token = await addUser("u1");
  const other = subscriptionEvent({ product: { id: "prod_someone_else" } });
  assert.equal((await postWebhook(env, other)).status, 200);
  assert.equal((await billingStatus(env, token)).plan, "free");
  assert.equal(entitlementRow(db, "u1"), null);

  const mismatched = subscriptionEvent({
    metadata: { rizzbase_user_id: "u1", plan_code: "pro_yearly_usd" },
  });
  mismatched.id = "evt_sub_mismatch";
  assert.equal((await postWebhook(env, mismatched)).status, 200);
  assert.equal(entitlementRow(db, "u1").plan_code, "pro_monthly_usd");
});

test("pass time survives subscription state, and the reverse", async () => {
  const { env, db, addUser } = await makeEnv();
  const token = await addUser("u1");
  await postWebhook(env, subscriptionEvent());
  await postWebhook(env, passEvent());
  // The live subscription row is not overwritten by the pass.
  assert.equal(entitlementRow(db, "u1").kind, "subscription");
  let status = await billingStatus(env, token);
  assert.equal(status.plan, "pro");
  assert.equal(status.proViaPass, true);

  // Subscription dies with its period already over. Pass time remains.
  const deleted = subscriptionEvent({
    status: "canceled",
    current_period_end: "2026-12-01T00:00:00Z",
  });
  deleted.id = "evt_sub_dead";
  deleted.type = "customer.subscription.deleted";
  deleted.created_at = new Date().toISOString();
  await postWebhook(env, deleted);
  status = await billingStatus(env, token);
  assert.equal(status.plan, "pro", "paid pass time is not lost with the subscription");

  db.prepare("UPDATE billing_pass_payments SET granted_until = '2026-01-01T00:00:00Z'")
    .run();
  status = await billingStatus(env, token);
  assert.equal(status.plan, "free");
  assert.equal(status.entitlement.planCode, "pro_monthly_usd");
});

test("invoice.paid renews a past due subscription and moves the period", async () => {
  const { env, db, addUser } = await makeEnv();
  const token = await addUser("u1");
  const pastDue = subscriptionEvent({
    status: "past_due",
    current_period_end: new Date(Date.now() - 86400000).toISOString(),
  });
  pastDue.created_at = new Date(Date.now() - 3600000).toISOString();
  await postWebhook(env, pastDue);
  assert.equal((await billingStatus(env, token)).plan, "pro",
    "past due keeps Pro through the retry window");

  const periodEnd = new Date(Date.now() + 30 * 86400000).toISOString();
  const invoice = {
    id: "evt_inv1",
    type: "invoice.paid",
    created_at: new Date().toISOString(),
    data: {
      id: "inv_1",
      status: "paid",
      subscription: { id: "sub_1" },
      period_end: periodEnd,
      metadata: {},
    },
  };
  assert.equal((await postWebhook(env, invoice)).status, 200);
  const row = entitlementRow(db, "u1");
  assert.equal(row.status, "active");
  assert.equal(row.current_period_end, periodEnd);
});

test("checkout refuses a second Pro and only opens https checkout urls", async () => {
  const { env, db, addUser } = await makeEnv();
  const token = await addUser("u1");
  const realFetch = globalThis.fetch;
  let checkoutUrl = "https://checkout.bachs.io/session/1";
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ checkout_url: checkoutUrl, checkout_id: "chk_1" }),
      { status: 200, headers: { "content-type": "application/json" } });
  const checkout = (plan) => worker.fetch(
    new Request("https://api.rizzbase.tech/billing/checkout", {
      method: "POST",
      headers: { "X-Api-Key": token, "content-type": "application/json" },
      body: JSON.stringify({ plan }),
    }), env, CTX);
  try {
    // Free account: checkout opens.
    let response = await checkout("pro_monthly_usd");
    assert.equal(response.status, 200);

    // A non https checkout url from the provider is refused.
    checkoutUrl = "http://checkout.bachs.io/session/1";
    response = await checkout("pro_monthly_usd");
    assert.equal(response.status, 502);
    checkoutUrl = "https://checkout.bachs.io/session/1";

    // Active subscription: every further checkout is refused.
    await postWebhook(env, subscriptionEvent());
    response = await checkout("pro_yearly_usd");
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, "ALREADY_PRO");
    response = await checkout("pro_pass_30d_ngn");
    assert.equal(response.status, 409);

    // Pass only Pro: another pass stacks, a subscription waits.
    db.prepare("DELETE FROM billing_entitlements WHERE user_id = 'u1'").run();
    await postWebhook(env, passEvent());
    response = await checkout("pro_pass_30d_ngn");
    assert.equal(response.status, 200, "pass renewal stacking stays open");
    response = await checkout("pro_monthly_usd");
    assert.equal(response.status, 409);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("parallel project creates cannot pass the plan limit", async () => {
  const { env, db, addUser } = await makeEnv();
  const token = await addUser("u1");
  const create = (name) => worker.fetch(
    new Request("https://api.rizzbase.tech/projects", {
      method: "POST",
      headers: { "X-Api-Key": token, "content-type": "application/json" },
      body: JSON.stringify({ name }),
    }), env, CTX);
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) => create(`Project ${i}`)));
  const created = results.filter((r) => r.status === 201).length;
  const refused = results.filter((r) => r.status === 403).length;
  assert.equal(created, 3, "Free holds exactly 3 projects under parallel creates");
  assert.equal(refused, 5);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM projects WHERE user_id = 'u1'").get().n, 3);
});

test("account key cap is atomic and expired keys free their slot", async () => {
  const { env, db, addUser } = await makeEnv();
  const token = await addUser("u1");
  const insertKey = (id, expiresAt) => db.prepare(
    "INSERT INTO api_keys (id, user_id, key_hash, name, expires_at) VALUES (?, 'u1', ?, 'k', ?)"
  ).run(id, `hash_${id}`, expiresAt);
  for (let i = 0; i < 10; i++) {
    insertKey(`old${i}`, new Date(Date.now() - 86400000).toISOString());
  }
  const createKey = () => worker.fetch(
    new Request("https://api.rizzbase.tech/keys", {
      method: "POST",
      headers: { "X-Api-Key": token, "content-type": "application/json" },
      body: JSON.stringify({ name: "fresh" }),
    }), env, CTX);
  let response = await createKey();
  assert.equal(response.status, 201, "expired keys do not hold slots");

  for (let i = 0; i < 8; i++) {
    insertKey(`live${i}`, new Date(Date.now() + 86400000).toISOString());
  }
  // Nine live keys now. Two parallel creates: exactly one lands.
  const pair = await Promise.all([createKey(), createKey()]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [201, 403]);
  response = await createKey();
  assert.equal(response.status, 403);
});

test("parallel webhook creates cannot pass the project cap", async () => {
  const { env, db, addUser } = await makeEnv();
  const token = await addUser("u1");
  db.prepare(
    "INSERT INTO projects (id, user_id, name, r2_key) VALUES ('p1', 'u1', 'P', 'u1/p1/p1.rizz')"
  ).run();
  db.prepare(
    "INSERT INTO project_members (project_id, user_id, role) VALUES ('p1', 'u1', 'owner')"
  ).run();
  const create = (i) => worker.fetch(
    new Request("https://api.rizzbase.tech/projects/p1/webhooks", {
      method: "POST",
      headers: { "X-Api-Key": token, "content-type": "application/json" },
      body: JSON.stringify({
        name: `hook ${i}`,
        url: "https://example.com/hook",
        events: ["record.created"],
      }),
    }), env, CTX);
  const results = await Promise.all(
    Array.from({ length: 25 }, (_, i) => create(i)));
  assert.equal(results.filter((r) => r.status === 201).length, 20);
  assert.equal(results.filter((r) => r.status === 409).length, 5);
});

test("storage quota fails closed on database error, soft only pre migration", async () => {
  const { env, db, addUser } = await makeEnv();
  const token = await addUser("u1");
  db.prepare(
    "INSERT INTO projects (id, user_id, name, r2_key, version) VALUES ('p1', 'u1', 'P', 'u1/p1/p1.rizz', 1)"
  ).run();
  db.prepare(
    "INSERT INTO project_members (project_id, user_id, role) VALUES ('p1', 'u1', 'owner')"
  ).run();
  let size = 4;
  const upload = (version) => {
    size += 4;
    return worker.fetch(
      new Request("https://api.rizzbase.tech/projects/p1/file", {
        method: "PUT",
        headers: {
          "X-Api-Key": token,
          "X-Expected-Version": String(version),
          "content-length": String(size),
        },
        body: new Uint8Array(size),
      }), env, CTX);
  };

  assert.equal((await upload(1)).status, 200);

  // A reservation write that errors for any reason but a missing
  // table must refuse the write, never wave it past the quota.
  db.exec(`CREATE TRIGGER fail_reservation BEFORE INSERT ON storage_reservations
           BEGIN SELECT RAISE(ABORT, 'injected reservation failure'); END`);
  const refused = await upload(2);
  assert.equal(refused.status, 500);
  assert.equal(
    db.prepare("SELECT version FROM projects WHERE id = 'p1'").get().version, 2,
    "the refused write changed nothing");
  db.exec("DROP TRIGGER fail_reservation");

  // Pre migration shape: no reservations table, caller check only.
  db.exec("DROP TABLE storage_reservations");
  assert.equal((await upload(2)).status, 200);
});
