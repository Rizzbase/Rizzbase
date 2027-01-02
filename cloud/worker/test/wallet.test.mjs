import test from "node:test";
import assert from "node:assert/strict";
import {
  amountToMinor, cleanIdempotencyKey, cleanMinorAmount,
  combinedAvailableUsdCents, ngnKoboToUsdCentsFloor, PAYG_NGN_PER_USD,
  PAYG_RATES, periodKey, settlementAllocationDecision, settlementDecision,
  topupCheckoutBody, topupPaymentFromEvent, usdCentsToNgnKobo,
  topupPlanByCode, topupProductId, topupReversalFromEvent, walletAlertState,
} from "../src/wallet.ts";

const event = (type, data) => ({
  id: "evt_1", type, created_at: "2027-01-02T00:00:00Z", data,
});

test("raised rates are the approved open rates", () => {
  assert.equal(PAYG_RATES.storagePerGbMonthCents, 25);
  assert.equal(PAYG_RATES.bandwidthPerGbCents, 15);
  assert.equal(PAYG_RATES.syncOpsPer100kCents, 75);
  assert.equal(PAYG_RATES.extraProjectPerMonthCents, 150);
  assert.equal(PAYG_RATES.branchOrPreviewPerMonthCents, 75);
  assert.equal(PAYG_RATES.snapshotStoragePerGbMonthCents, 25);
  assert.equal(PAYG_RATES.status, "approved_rates_charging_open");
});

test("money parses to integer minor units without floats", () => {
  assert.equal(amountToMinor("7500"), 750000);
  assert.equal(amountToMinor("7500.00"), 750000);
  assert.equal(amountToMinor("10.5"), 1050);
  assert.equal(amountToMinor("10.005"), null);
  assert.equal(amountToMinor("-5"), null);
  assert.equal(amountToMinor(10), null);
  assert.equal(cleanMinorAmount(500), 500);
  assert.equal(cleanMinorAmount(-500), null);
  assert.equal(cleanMinorAmount(-500, { allowNegative: true }), -500);
  assert.equal(cleanMinorAmount(1.5), null);
  assert.equal(cleanIdempotencyKey("topup:abc12345"), "topup:abc12345");
  assert.equal(cleanIdempotencyKey("short"), null);
});

test("top up plans are fixed amounts decided on the server", () => {
  assert.equal(topupPlanByCode("topup_usd_10").amountMinor, 1000);
  assert.equal(topupPlanByCode("topup_ngn_15000").amountMinor, 1500000);
  assert.equal(topupPlanByCode("topup_usd_999"), null);
  assert.equal(topupProductId(undefined, "topup_usd_10"), null);
  assert.equal(topupProductId('{"topup_usd_10":"prod_abc123"}', "topup_usd_10"), "prod_abc123");
  assert.equal(topupProductId('{"topup_usd_10":"evil"}', "topup_usd_10"), null);
  const body = topupCheckoutBody({
    plan: topupPlanByCode("topup_usd_10"), productId: "prod_abc123",
    userId: "u1", email: "a@b.c", reference: "rzb_topup_x",
    appBaseUrl: "https://www.rizzbase.tech/",
  });
  assert.equal(body.metadata.wallet_topup_code, "topup_usd_10");
  assert.equal(body.billing_currency, "USD");
  assert.equal(body.product_cart[0].product_id, "prod_abc123");
});

test("paid top up webhook credits plan amount once in logic", () => {
  const paid = topupPaymentFromEvent(event("collection.succeeded", {
    status: "SUCCEEDED", reference: "rzb_topup_x", amount: "10.00",
    currency: "USD",
    metadata: { rizzbase_user_id: "u1", wallet_topup_code: "topup_usd_10" },
  }));
  assert.equal(paid.amountMinor, 1000);
  assert.equal(paid.currency, "USD");
  // Overpayment credits only the plan amount.
  const over = topupPaymentFromEvent(event("checkout.completed", {
    payment_status: "paid", mode: "payment", id: "chk_1",
    reference: "rzb_topup_x", amount: "12.00", currency: "USD",
    metadata: { rizzbase_user_id: "u1", wallet_topup_code: "topup_usd_10" },
  }));
  assert.equal(over.amountMinor, 1000);
  // Underpayment, wrong currency and unpaid checkout credit nothing.
  assert.equal(topupPaymentFromEvent(event("collection.succeeded", {
    status: "SUCCEEDED", reference: "r", amount: "9.00", currency: "USD",
    metadata: { rizzbase_user_id: "u1", wallet_topup_code: "topup_usd_10" },
  })), null);
  assert.equal(topupPaymentFromEvent(event("collection.succeeded", {
    status: "SUCCEEDED", reference: "r", amount: "10.00", currency: "NGN",
    metadata: { rizzbase_user_id: "u1", wallet_topup_code: "topup_usd_10" },
  })), null);
  assert.equal(topupPaymentFromEvent(event("checkout.completed", {
    payment_status: "unpaid", reference: "r", amount: "10.00", currency: "USD",
    metadata: { rizzbase_user_id: "u1", wallet_topup_code: "topup_usd_10" },
  })), null);
  // A Pro pass payment is not a top up.
  assert.equal(topupPaymentFromEvent(event("collection.succeeded", {
    status: "SUCCEEDED", reference: "r", amount: "7500.00", currency: "NGN",
    metadata: { rizzbase_user_id: "u1", plan_code: "pro_pass_30d_ngn" },
  })), null);
});

test("refund webhook names the top up to reverse", () => {
  const reversal = topupReversalFromEvent(event("refund.succeeded", {
    reference: "rzb_topup_x", amount: "10.00", currency: "USD",
    metadata: { rizzbase_user_id: "u1" },
  }));
  assert.equal(reversal.reference, "rzb_topup_x");
  assert.equal(reversal.amountMinor, 1000);
  assert.equal(topupReversalFromEvent(event("refund.succeeded", {})), null);
  assert.equal(topupReversalFromEvent(event("collection.succeeded", {
    reference: "rzb_topup_x",
  })), null);
});

test("alerts and settlement require opt in cap and balance", () => {
  const low = walletAlertState({
    balanceMinor: 100, reservedMinor: 0, estimateMinor: 900,
    capMinor: 1000, lowBalanceThresholdMinor: 500, enabled: true,
  });
  assert.equal(low.availableMinor, 100);
  assert.ok(low.alerts.includes("low_balance"));
  assert.ok(low.alerts.includes("cap_80"));
  const paused = walletAlertState({
    balanceMinor: 0, reservedMinor: 0, estimateMinor: 10,
    capMinor: null, lowBalanceThresholdMinor: 0, enabled: true,
  });
  assert.equal(paused.overagePaused, true);
  assert.equal(settlementDecision({
    chargingEnabled: false, estimateMinor: 500,
    capMinor: null, availableMinor: 5000,
  }).action, "invoice_only");
  assert.equal(settlementDecision({
    chargingEnabled: true, estimateMinor: 500,
    capMinor: null, availableMinor: 100,
  }).reason, "insufficient_balance");
  assert.equal(settlementDecision({
    chargingEnabled: true, estimateMinor: 500,
    capMinor: 400, availableMinor: 5000,
  }).reason, "over_cap");
  assert.equal(settlementDecision({
    chargingEnabled: true, estimateMinor: 500,
    capMinor: 1000, availableMinor: 5000,
  }).action, "debit");
  const delta = settlementDecision({
    chargingEnabled: true, estimateMinor: 900,
    alreadyDebitedMinor: 500, capMinor: 1000, availableMinor: 400,
  });
  assert.equal(delta.action, "debit");
  assert.equal(delta.debitMinor, 400);
  assert.equal(settlementDecision({
    chargingEnabled: true, estimateMinor: 500,
    alreadyDebitedMinor: 500, capMinor: 1000, availableMinor: 5000,
  }).reason, "already_debited");
  assert.equal(periodKey(new Date("2027-01-02T00:00:00Z")), "2027-01");
});


test("NGN policy rate is explicit and exact in integer minor units", () => {
  assert.equal(PAYG_NGN_PER_USD, 1500);
  assert.equal(PAYG_RATES.ngnPerUsd, 1500);
  assert.equal(PAYG_RATES.ngn.storagePerGbMonthKobo, 37500);
  assert.equal(PAYG_RATES.ngn.bandwidthPerGbKobo, 22500);
  assert.equal(PAYG_RATES.ngn.syncOpsPer100kKobo, 112500);
  assert.equal(PAYG_RATES.ngn.extraProjectPerMonthKobo, 225000);
  assert.equal(PAYG_RATES.ngn.branchOrPreviewPerMonthKobo, 112500);
  assert.equal(PAYG_RATES.ngn.snapshotStoragePerGbMonthKobo, 37500);
  assert.equal(usdCentsToNgnKobo(500), 750000);
  assert.equal(ngnKoboToUsdCentsFloor(750000), 500);
  assert.equal(ngnKoboToUsdCentsFloor(1499), 0);
  assert.equal(combinedAvailableUsdCents({
    availableUsdCents: 100, availableNgnKobo: 750000,
  }), 600);
});

test("NGN balance settles usage at 1500 naira per dollar", () => {
  const ngnOnly = settlementAllocationDecision({
    chargingEnabled: true, estimateUsdCents: 500,
    capUsdCents: 1000, availableUsdCents: 0,
    availableNgnKobo: 750000, preferredCurrency: "NGN",
  });
  assert.equal(ngnOnly.action, "debit");
  assert.deepEqual(ngnOnly.allocations, [{
    currency: "NGN", debitMinor: 750000, debitUsdCents: 500, ngnPerUsd: 1500,
  }]);
  // Preferred currency first, split only when one balance is short.
  const split = settlementAllocationDecision({
    chargingEnabled: true, estimateUsdCents: 500,
    alreadyDebitedUsdCents: 100, capUsdCents: 1000,
    availableUsdCents: 100, availableNgnKobo: 450000,
    preferredCurrency: "NGN",
  });
  assert.equal(split.debitUsdCents, 400);
  assert.deepEqual(split.allocations.map((a) => [a.currency, a.debitMinor]), [
    ["NGN", 450000], ["USD", 100],
  ]);
  // Cap is canonical USD cents and blocks before any debit.
  assert.equal(settlementAllocationDecision({
    chargingEnabled: true, estimateUsdCents: 1100,
    capUsdCents: 1000, availableUsdCents: 0,
    availableNgnKobo: 7500000, preferredCurrency: "NGN",
  }).reason, "over_cap");
  // Combined short balance means no partial debit.
  const short = settlementAllocationDecision({
    chargingEnabled: true, estimateUsdCents: 500,
    capUsdCents: null, availableUsdCents: 100,
    availableNgnKobo: 450000, preferredCurrency: "USD",
  });
  assert.equal(short.action, "invoice_only");
  assert.equal(short.reason, "insufficient_balance");
  assert.deepEqual(short.allocations, []);
  // A part cent of NGN balance cannot cover a whole cent.
  assert.equal(settlementAllocationDecision({
    chargingEnabled: true, estimateUsdCents: 1,
    capUsdCents: null, availableUsdCents: 0,
    availableNgnKobo: 1499, preferredCurrency: "NGN",
  }).reason, "insufficient_balance");
});
