// Pay as you go wallet: account balance, top up channel, immutable
// ledger, invoices, alerts and settlement rules.
//
// Money rules:
// - Integer minor units only. USD cents, NGN kobo. No floats.
// - USD and NGN balances stay separate. No silent conversion, ever.
// - Balance is a cache. The ledger is truth, and corrections are new
//   reversal entries, never edits or deletes.
// - Top up credit comes from a signed Bachs webhook only, never from
//   a redirect, and lands once per checkout reference.
// - Charging opened at Paul direction on 2 January 2027. A user
//   turns it on by enabling pay as you go; settlement still needs
//   cap headroom and enough available USD balance. The first real
//   signed Bachs top up webhook remains unproven.

import type { BachsEvent } from "./billing.ts";

export type WalletCurrency = "USD" | "NGN";

export function cleanWalletCurrency(value: unknown): WalletCurrency | null {
  return value === "USD" || value === "NGN" ? value : null;
}

// Raised a bit at Paul direction on 1 January 2027. These numbers
// price estimates and invoices for accounts that enable charging.
export const PAYG_RATES = {
  currency: "USD",
  status: "approved_rates_charging_open",
  storagePerGbMonthCents: 25,
  bandwidthPerGbCents: 15,
  syncOpsPer100kCents: 75,
  extraProjectPerMonthCents: 150,
  branchOrPreviewPerMonthCents: 75,
  snapshotStoragePerGbMonthCents: 25,
} as const;

// Fixed top up amounts. The browser sends a code only; amount,
// currency and corridors are decided here. Product ids are mapped
// through the BACHS_TOPUP_PRODUCTS_JSON Worker var. A code without
// a mapped product answers unavailable and no charge can start.
export interface TopupPlan {
  code: string;
  currency: WalletCurrency;
  amountMinor: number;
  amount: string;
  corridors: string[];
}

export const TOPUP_PLANS: Record<string, TopupPlan> = {
  topup_usd_5: { code: "topup_usd_5", currency: "USD", amountMinor: 500, amount: "5.00", corridors: ["USD_CARD"] },
  topup_usd_10: { code: "topup_usd_10", currency: "USD", amountMinor: 1000, amount: "10.00", corridors: ["USD_CARD"] },
  topup_usd_25: { code: "topup_usd_25", currency: "USD", amountMinor: 2500, amount: "25.00", corridors: ["USD_CARD"] },
  topup_usd_50: { code: "topup_usd_50", currency: "USD", amountMinor: 5000, amount: "50.00", corridors: ["USD_CARD"] },
  topup_ngn_7500: { code: "topup_ngn_7500", currency: "NGN", amountMinor: 750000, amount: "7500.00", corridors: ["NGN_BANK_TRANSFER", "NGN_CARD"] },
  topup_ngn_15000: { code: "topup_ngn_15000", currency: "NGN", amountMinor: 1500000, amount: "15000.00", corridors: ["NGN_BANK_TRANSFER", "NGN_CARD"] },
  topup_ngn_37500: { code: "topup_ngn_37500", currency: "NGN", amountMinor: 3750000, amount: "37500.00", corridors: ["NGN_BANK_TRANSFER", "NGN_CARD"] },
  topup_ngn_75000: { code: "topup_ngn_75000", currency: "NGN", amountMinor: 7500000, amount: "75000.00", corridors: ["NGN_BANK_TRANSFER", "NGN_CARD"] },
};

export function topupPlanByCode(value: unknown): TopupPlan | null {
  if (typeof value !== "string") return null;
  return TOPUP_PLANS[value] ?? null;
}

export function topupProductId(
  configJson: string | undefined,
  code: string
): string | null {
  if (!configJson) return null;
  try {
    const parsed = JSON.parse(configJson) as Record<string, unknown>;
    const id = parsed[code];
    return typeof id === "string" && /^prod_[A-Za-z0-9]+$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function topupCheckoutBody(input: {
  plan: TopupPlan;
  productId: string;
  userId: string;
  email: string;
  reference: string;
  appBaseUrl: string;
}): Record<string, unknown> {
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
      wallet_topup_code: input.plan.code,
    },
    success_url: `${base}/cloud/usage?topup=success`,
    cancel_url: `${base}/cloud/usage?topup=cancelled`,
    expires_in_minutes: 60,
  };
}

// Decimal string to integer minor units without floats. "7500",
// "7500.0" and "7500.00" are the same money. More than two fraction
// digits is not money this wallet accepts.
export function amountToMinor(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? "").padEnd(2, "0") || "0");
  if (!Number.isSafeInteger(whole)) return null;
  const minor = whole * 100 + fraction;
  return Number.isSafeInteger(minor) ? minor : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

export interface TopupPayment {
  userId: string;
  plan: TopupPlan;
  reference: string;
  checkoutId: string | null;
  chargeId: string | null;
  amountMinor: number;
  currency: WalletCurrency;
  eventAt: string;
}

// Reads one paid top up from a signed webhook event. Every fact is
// checked against the server table: code, amount and currency must
// match exactly, and metadata must name the account. An overpayment
// credits only the plan amount; the excess is a human refund matter,
// never silent extra balance. An underpayment credits nothing.
export function topupPaymentFromEvent(event: BachsEvent): TopupPayment | null {
  if (event.type !== "collection.succeeded" && event.type !== "checkout.completed") {
    return null;
  }
  const data = event.data;
  if (event.type === "collection.succeeded") {
    const status = str(data.status);
    if (status && !["SUCCEEDED", "ACCEPTED", "OVERPAID"].includes(status)) {
      return null;
    }
  } else {
    if (str(data.payment_status) !== "paid") return null;
    const mode = str(data.mode);
    if (mode && mode !== "payment") return null;
  }
  const metadata =
    data.metadata && typeof data.metadata === "object"
      ? (data.metadata as Record<string, unknown>)
      : {};
  const userId = str(metadata.rizzbase_user_id);
  const plan = topupPlanByCode(metadata.wallet_topup_code);
  const reference = str(data.reference);
  const currency = cleanWalletCurrency(data.currency);
  const paidMinor = amountToMinor(data.amount);
  if (!userId || !plan || !reference || !currency || paidMinor === null) {
    return null;
  }
  if (currency !== plan.currency || paidMinor < plan.amountMinor) return null;
  const products = Array.isArray(data.products) ? data.products : [];
  const productIds = products
    .map((item) =>
      item && typeof item === "object"
        ? str((item as Record<string, unknown>).product_id)
        : null
    )
    .filter(Boolean) as string[];
  return {
    userId,
    plan,
    reference,
    checkoutId:
      str(data.checkout_id) ??
      (event.type === "checkout.completed" ? str(data.id) : null),
    chargeId: str(data.charge_id),
    amountMinor: plan.amountMinor,
    currency,
    eventAt: event.created_at,
  };
}

export interface TopupReversal {
  userId: string | null;
  reference: string | null;
  amountMinor: number | null;
  currency: WalletCurrency | null;
  eventAt: string;
}

// Refund and dispute events name the checkout reference in metadata
// or data. The reversal amount is read when present; the caller
// caps it at the credited top up amount so a reversal can never
// take more than the top up gave.
export function topupReversalFromEvent(event: BachsEvent): TopupReversal | null {
  if (
    !event.type.startsWith("refund.") &&
    !event.type.startsWith("dispute.") &&
    event.type !== "collection.reversed"
  ) {
    return null;
  }
  const data = event.data;
  const metadata =
    data.metadata && typeof data.metadata === "object"
      ? (data.metadata as Record<string, unknown>)
      : {};
  const reference =
    str(data.reference) ?? str(metadata.reference) ??
    str(data.checkout_reference) ?? str(metadata.checkout_reference);
  if (!reference) return null;
  return {
    userId: str(metadata.rizzbase_user_id),
    reference,
    amountMinor: amountToMinor(data.amount ?? data.refund_amount),
    currency: cleanWalletCurrency(data.currency),
    eventAt: event.created_at,
  };
}

export type LedgerKind =
  | "topup_credit"
  | "usage_debit"
  | "reserve"
  | "release"
  | "refund_credit"
  | "reversal"
  | "admin_adjustment";

export function cleanMinorAmount(
  value: unknown,
  options: { allowNegative?: boolean; max?: number } = {}
): number | null {
  const amount = Number(value);
  const max = options.max ?? 100_000_000_00;
  if (!Number.isSafeInteger(amount) || Math.abs(amount) > max) return null;
  if (!options.allowNegative && amount < 0) return null;
  return amount;
}

export function cleanIdempotencyKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const key = value.trim();
  return /^[A-Za-z0-9._:-]{8,128}$/.test(key) ? key : null;
}

// Alert state from balance, estimate and cap. Pure so dashboard,
// cron and tests read the same truth.
export function walletAlertState(input: {
  balanceMinor: number;
  reservedMinor: number;
  estimateMinor: number;
  capMinor: number | null;
  lowBalanceThresholdMinor: number;
  enabled: boolean;
}): { availableMinor: number; alerts: string[]; overagePaused: boolean } {
  const availableMinor = input.balanceMinor - input.reservedMinor;
  const alerts: string[] = [];
  if (input.enabled && availableMinor <= input.lowBalanceThresholdMinor) {
    alerts.push("low_balance");
  }
  if (input.capMinor !== null && input.capMinor > 0) {
    const percent = Math.floor((input.estimateMinor / input.capMinor) * 100);
    if (percent >= 100) alerts.push("cap_100");
    else if (percent >= 80) alerts.push("cap_80");
  }
  const overagePaused =
    input.enabled &&
    (availableMinor <= 0 ||
      (input.capMinor !== null && input.estimateMinor > input.capMinor));
  if (overagePaused) alerts.push("paused");
  return { availableMinor, alerts, overagePaused };
}

// Settlement decision for the unpaid part of one period. Debit only
// when charging is on for the account, the cap allows the full
// estimate and available USD balance covers the unpaid delta.
// Otherwise the invoice stays issued and unpaid and overage pauses;
// data is never deleted for zero balance.
export function settlementDecision(input: {
  chargingEnabled: boolean;
  estimateMinor: number;
  alreadyDebitedMinor?: number;
  capMinor: number | null;
  availableMinor: number;
}): {
  action: "debit" | "invoice_only" | "none";
  reason: string;
  debitMinor: number;
} {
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

export function periodKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}
