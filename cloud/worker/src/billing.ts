// Bachs billing for Rizzbase Cloud.
//
// Money rules that live here and nowhere else:
// - The browser sends a plan code only. Product, price, currency, payment
//   corridors and expiry are decided on the server from this table.
// - Dollar Pro is a Bachs subscription (USD card only today) and renews
//   automatically. Nigeria Pro is a one time pass paid by transfer or
//   Nigerian card, renewed by hand. It is never sold as automatic.
// - Access is granted from signed webhooks only, never from a redirect.
// - A repeated webhook never extends a plan twice. Event ids are stored
//   once, and a Nigeria pass is fulfilled once per checkout reference.
//
// Secrets never live in this file. The API key and the webhook signing
// secret arrive through Worker secrets: BACHS_API_KEY and
// BACHS_WEBHOOK_SECRET. Product ids below are public catalog ids created
// in the Bachs dashboard on 15 December 2026; they are not secrets.

export type PlanCode =
  | "pro_monthly_usd"
  | "pro_yearly_usd"
  | "pro_pass_30d_ngn"
  | "pro_pass_year_ngn";

export interface Plan {
  code: PlanCode;
  productId: string;
  name: string;
  kind: "subscription" | "pass";
  currency: "USD" | "NGN";
  // Decimal string, exactly as Bachs states money. Never a float.
  amount: string;
  corridors: string[];
  // Pass length in days. Subscriptions take their period from Bachs.
  passDays: number | null;
}

export const PLANS: Record<PlanCode, Plan> = {
  pro_monthly_usd: {
    code: "pro_monthly_usd",
    productId: "prod_af51f26c09d14f62b578",
    name: "Rizzbase Cloud Pro Monthly",
    kind: "subscription",
    currency: "USD",
    amount: "5.00",
    corridors: ["USD_CARD"],
    passDays: null,
  },
  pro_yearly_usd: {
    code: "pro_yearly_usd",
    productId: "prod_4f56926702234131b114",
    name: "Rizzbase Cloud Pro Yearly",
    kind: "subscription",
    currency: "USD",
    amount: "50.00",
    corridors: ["USD_CARD"],
    passDays: null,
  },
  pro_pass_30d_ngn: {
    code: "pro_pass_30d_ngn",
    productId: "prod_a44b0c7c4e5d47318c13",
    name: "Rizzbase Cloud Pro Nigeria 30 Day Pass",
    kind: "pass",
    currency: "NGN",
    amount: "7500.00",
    corridors: ["NGN_BANK_TRANSFER", "NGN_CARD"],
    passDays: 30,
  },
  pro_pass_year_ngn: {
    code: "pro_pass_year_ngn",
    productId: "prod_4150f145393343eea5de",
    name: "Rizzbase Cloud Pro Nigeria Yearly Pass",
    kind: "pass",
    currency: "NGN",
    amount: "75000.00",
    corridors: ["NGN_BANK_TRANSFER", "NGN_CARD"],
    passDays: 365,
  },
};

export function planByCode(value: unknown): Plan | null {
  if (typeof value !== "string") return null;
  return (PLANS as Record<string, Plan>)[value] ?? null;
}

export function planByProductId(productId: unknown): Plan | null {
  if (typeof productId !== "string") return null;
  for (const plan of Object.values(PLANS)) {
    if (plan.productId === productId) return plan;
  }
  return null;
}

// Plan allowances. Free is the launch allowance already enforced. Pro is
// the settled spec figure; the dashboard reads the same numbers through
// the usage route, so the two can never drift apart.
export const FREE_LIMITS = {
  projectLimit: 3,
  storageLimitBytes: 100 * 1024 * 1024,
};
export const PRO_LIMITS = {
  projectLimit: 25,
  storageLimitBytes: 5 * 1024 * 1024 * 1024,
};

// Published plan facts for the usage page and agent tools. Team seats and
// project keys have no numeric cap in current code, so null is the honest
// value. A future cap must land in enforcement and this table together.
export const PLAN_LIMIT_TABLE = {
  free: {
    ...FREE_LIMITS,
    teamSeatsPerProject: null,
    projectKeysPerProject: null,
    inactivityPause: false,
    dollarPrice: "0",
    nairaPrice: "0",
    renewal: "none",
  },
  pro: {
    ...PRO_LIMITS,
    teamSeatsPerProject: null,
    projectKeysPerProject: null,
    inactivityPause: false,
    dollarPrice: "5 monthly or 50 yearly",
    nairaPrice: "7500 for 30 days or 75000 yearly",
    renewal: "Dollar subscription renews automatically. Nigeria pass renews by hand.",
  },
} as const;

export interface EntitlementRow {
  user_id: string;
  plan_code: string;
  kind: string;
  status: string;
  currency: string;
  current_period_end: string | null;
  cancel_at_period_end: number;
  bachs_customer_id: string | null;
  bachs_subscription_id: string | null;
  last_event_at: string | null;
  updated_at: string;
  override_project_limit?: number | null;
  override_storage_limit_bytes?: number | null;
  // Latest Nigeria pass expiry from billing_pass_payments. A pass is
  // paid time in its own right: it keeps Pro on even when the single
  // entitlement row currently holds subscription state, so one kind
  // of payment can never overwrite the other kind's paid time.
  pass_granted_until?: string | null;
}

// Access follows the stored state, read at request time. A lapsed plan
// drops the account back to Free limits. Data is never deleted for a
// billing lapse; writes past the Free allowance simply stop.
export function entitlementIsPro(
  row: EntitlementRow | null,
  now: Date = new Date()
): boolean {
  if (!row) return false;
  if (row.pass_granted_until) {
    const passEnd = Date.parse(row.pass_granted_until);
    if (!Number.isNaN(passEnd) && passEnd > now.getTime()) return true;
  }
  if (row.kind === "pass") {
    return (
      row.status === "active" &&
      row.current_period_end !== null &&
      Date.parse(row.current_period_end) > now.getTime()
    );
  }
  // Subscription. Trialing and active hold Pro: Bachs renewals send
  // invoice.paid with no subscription update, so status, not the
  // stored period end, decides access while a subscription lives.
  // Past due keeps Pro while Bachs retries the card at 1, 3 and 5 day
  // gaps, bounded by the paid period end plus ten days, so the last
  // retry lands before access drops and a dead card cannot hold Pro
  // forever. Canceled keeps Pro only until the paid period ends.
  // Everything else, unpaid and paused included, is Free.
  if (row.status === "trialing" || row.status === "active") return true;
  if (!row.current_period_end) return false;
  const end = Date.parse(row.current_period_end);
  if (Number.isNaN(end)) return false;
  if (row.status === "past_due") {
    return end + 10 * 24 * 60 * 60 * 1000 > now.getTime();
  }
  if (row.status === "canceled") return end > now.getTime();
  return false;
}

export function limitsFor(row: EntitlementRow | null, now?: Date) {
  const base = entitlementIsPro(row, now) ? PRO_LIMITS : FREE_LIMITS;
  if (!row) return base;
  return {
    projectLimit: row.override_project_limit && row.override_project_limit > 0 ? row.override_project_limit : base.projectLimit,
    storageLimitBytes: row.override_storage_limit_bytes && row.override_storage_limit_bytes > 0 ? row.override_storage_limit_bytes : base.storageLimitBytes,
  };
}

// --- Checkout --------------------------------------------------------------

export interface CheckoutInput {
  plan: Plan;
  userId: string;
  email: string;
  reference: string;
  appBaseUrl: string;
}

// The exact body sent to POST /v1/checkout-sessions. Metadata carries the
// Rizzbase user id and plan code; Bachs copies it onto the subscription,
// so every later webhook names the account it belongs to. The reference
// is unique per checkout and is the fulfilment key for Nigeria passes.
export function checkoutBody(input: CheckoutInput): Record<string, unknown> {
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
      plan_code: input.plan.code,
    },
    success_url: `${base}/cloud/billing?checkout=success`,
    cancel_url: `${base}/cloud/billing?checkout=cancelled`,
    expires_in_minutes: 60,
  };
}

// Sandbox keys talk to the sandbox host, live keys to production. The key
// itself decides, so a sandbox key can never charge real money by being
// pointed at the wrong base URL.
export function bachsBaseUrl(apiKey: string): string {
  return apiKey.startsWith("sk_sandbox_")
    ? "https://sandbox-api.bachs.io"
    : "https://api.bachs.io";
}

// --- Webhook signature ------------------------------------------------------

// Bachs signs "{timestamp}.{raw_body}" with HMAC SHA 256. The V2 header
// carries t= and one v1= per currently valid secret, so a rotation window
// verifies against either secret. Verification runs on the raw body
// before any JSON parsing, and the timestamp must be fresh so a captured
// delivery cannot be replayed days later.
export async function verifyBachsSignature(
  rawBody: string,
  signatureV2: string | null,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  toleranceSeconds = 300,
  v1Headers?: { timestamp: string | null; signature: string | null }
): Promise<boolean> {
  if (!secret) return false;
  // V2 is preferred. The V1 pair carries the same digest with the
  // timestamp in its own header, so it verifies under exactly the
  // same secret and freshness rules when V2 is absent.
  if (!signatureV2 && v1Headers?.timestamp && v1Headers?.signature) {
    signatureV2 = `t=${v1Headers.timestamp},v1=${v1Headers.signature}`;
  }
  if (!signatureV2) return false;
  let timestamp: string | null = null;
  const signatures: string[] = [];
  for (const part of signatureV2.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t") timestamp = value;
    if (key === "v1" && value) signatures.push(value.toLowerCase());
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
  const expected = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return signatures.some((candidate) => timingSafeEqualHex(candidate, expected));
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

// --- Webhook events ---------------------------------------------------------

export interface BachsEvent {
  id: string;
  type: string;
  created_at: string;
  organization_id?: string;
  data: Record<string, unknown>;
}

export function parseBachsEvent(rawBody: string): BachsEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const event = value as Record<string, unknown>;
  if (
    typeof event.id !== "string" ||
    typeof event.type !== "string" ||
    typeof event.created_at !== "string" ||
    !event.data ||
    typeof event.data !== "object"
  ) {
    return null;
  }
  return event as unknown as BachsEvent;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function metadataOf(data: Record<string, unknown>): Record<string, unknown> {
  const metadata = data.metadata;
  return metadata && typeof metadata === "object"
    ? (metadata as Record<string, unknown>)
    : {};
}

export interface SubscriptionState {
  userId: string;
  plan: Plan;
  status: string;
  customerId: string | null;
  subscriptionId: string;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  eventAt: string;
}

// Reads one customer.subscription.* event into the full state to store.
// The plan is resolved from our own metadata first and the product id
// second; an event naming neither is not ours to grant on.
export function subscriptionStateFromEvent(
  event: BachsEvent
): SubscriptionState | null {
  const data = event.data;
  const metadata = metadataOf(data);
  const userId = str(metadata.rizzbase_user_id);
  const subscriptionId = str(data.id) ?? str(data.subscription_id);
  const status = str(data.status);
  if (!userId || !subscriptionId || !status) return null;

  const product = data.product as Record<string, unknown> | undefined;
  const items = Array.isArray(data.items) ? data.items : [];
  const firstItem = (items[0] ?? {}) as Record<string, unknown>;
  const productId = str(product?.id) ?? str(product?.product_id) ??
    str(firstItem.product_id);
  // The product Bachs is actually billing decides the plan. Metadata
  // is our own label from checkout and only fills in when the event
  // carries no product. A subscription for some other product in the
  // same Bachs account grants nothing here, whatever its metadata
  // says. Amount is not checked: existing subscribers keep the price
  // they signed up with when catalog prices change.
  const plan = productId
    ? planByProductId(productId)
    : planByCode(metadata.plan_code);
  if (!plan || plan.kind !== "subscription") return null;
  const currency = str(data.currency);
  if (currency && currency !== plan.currency) return null;

  const customer = data.customer as Record<string, unknown> | undefined;
  return {
    userId,
    plan,
    status,
    customerId: str(customer?.customer_id) ?? str(customer?.id),
    subscriptionId,
    currentPeriodEnd: str(data.current_period_end),
    cancelAtPeriodEnd: data.cancel_at_period_end === true,
    eventAt: event.created_at,
  };
}

export interface PassPayment {
  userId: string;
  plan: Plan;
  reference: string;
  checkoutId: string | null;
  chargeId: string | null;
  customerId: string | null;
  amount: string;
  currency: string;
  eventAt: string;
}

// Reads one collection.succeeded event for a Nigeria pass. Every fact is
// checked against the plan table: product, amount and currency must all
// match, and the metadata must name the account. A payment that fails
// any check grants nothing. Subscription collections return null here;
// subscription events own that state.
export function passPaymentFromEvent(event: BachsEvent): PassPayment | null {
  if (event.type !== "collection.succeeded") return null;
  const data = event.data;
  // Bachs charge states on this event are SUCCEEDED, ACCEPTED and
  // OVERPAID. Anything else named here did not collect the money.
  const chargeStatus = str(data.status);
  if (
    chargeStatus &&
    !["SUCCEEDED", "ACCEPTED", "OVERPAID"].includes(chargeStatus)
  ) {
    return null;
  }
  return passPaymentCore(event, data);
}

// checkout.completed is the second fulfilment signal for a paid
// checkout. Either event can arrive first and the checkout reference
// claim grants once, so handling both only covers a missed delivery.
// Only a paid, one time checkout counts: a free checkout and a
// subscription checkout grant no pass here.
export function passPaymentFromCheckoutEvent(
  event: BachsEvent
): PassPayment | null {
  if (event.type !== "checkout.completed") return null;
  const data = event.data;
  if (str(data.payment_status) !== "paid") return null;
  const mode = str(data.mode);
  if (mode && mode !== "payment") return null;
  return passPaymentCore(event, data);
}

function passPaymentCore(
  event: BachsEvent,
  data: Record<string, unknown>
): PassPayment | null {
  const metadata = metadataOf(data);
  const userId = str(metadata.rizzbase_user_id);
  const reference = str(data.reference);
  const amount = str(data.amount);
  const currency = str(data.currency);
  if (!userId || !reference || !amount || !currency) return null;

  const products = Array.isArray(data.products) ? data.products : [];
  const productIds = products
    .map((item) =>
      item && typeof item === "object"
        ? str((item as Record<string, unknown>).product_id)
        : null
    )
    .filter(Boolean) as string[];
  const plan =
    planByCode(metadata.plan_code) ??
    productIds.map((id) => planByProductId(id)).find(Boolean) ??
    null;
  if (!plan || plan.kind !== "pass") return null;
  if (productIds.length > 0 && !productIds.includes(plan.productId)) {
    return null;
  }
  if (currency !== plan.currency) return null;
  // At least the plan price. An overpayment is still a payment; an
  // underpayment, accepted or not, grants nothing.
  if (!amountsAtLeast(amount, plan.amount)) return null;

  const customer = data.customer as Record<string, unknown> | undefined;
  return {
    userId,
    plan,
    reference,
    checkoutId:
      str(data.checkout_id) ??
      (event.type === "checkout.completed" ? str(data.id) : null),
    chargeId: str(data.charge_id),
    customerId: str(customer?.id) ?? str(customer?.customer_id),
    amount,
    currency,
    eventAt: event.created_at,
  };
}

export interface InvoicePaidState {
  subscriptionId: string;
  periodEnd: string | null;
  eventAt: string;
}

// A renewal sends invoice.paid and no subscription update, so this
// event is what moves the stored period end and brings a past due
// subscription back to active. It is matched to the account by the
// stored Bachs subscription id, never by metadata alone.
export function invoicePaidFromEvent(
  event: BachsEvent
): InvoicePaidState | null {
  if (event.type !== "invoice.paid") return null;
  const data = event.data;
  const subscription =
    data.subscription && typeof data.subscription === "object"
      ? (data.subscription as Record<string, unknown>)
      : {};
  const subscriptionId =
    str(data.subscription_id) ?? str(subscription.id) ??
    str(subscription.subscription_id);
  if (!subscriptionId) return null;
  const periodEnd =
    str(data.period_end) ?? str(data.billing_period_end) ??
    str(data.current_period_end) ?? str(subscription.current_period_end);
  return {
    subscriptionId,
    periodEnd:
      periodEnd && !Number.isNaN(Date.parse(periodEnd)) ? periodEnd : null,
    eventAt: event.created_at,
  };
}

// Decimal string comparison without floats, for at least checks:
// "7500", "7500.0" and "7500.00" are the same money.
export function amountsAtLeast(a: string, b: string): boolean {
  const parts = (value: string): [string, string] | null => {
    const match = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
    if (!match) return null;
    return [match[1].replace(/^0+(?=\d)/, ""), match[2] ?? ""];
  };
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

export function amountsEqual(a: string, b: string): boolean {
  const norm = (value: string): string | null => {
    const match = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
    if (!match) return null;
    const whole = match[1].replace(/^0+(?=\d)/, "");
    const fraction = (match[2] ?? "").replace(/0+$/, "");
    return fraction ? `${whole}.${fraction}` : whole;
  };
  const left = norm(a);
  const right = norm(b);
  return left !== null && left === right;
}

// Pass expiry stacks on time already paid for. Renewing early never
// burns the days left on the current pass.
export function passExpiry(
  currentPeriodEnd: string | null,
  passDays: number,
  now: Date = new Date()
): string {
  const current = currentPeriodEnd ? Date.parse(currentPeriodEnd) : NaN;
  const start = Number.isNaN(current) || current < now.getTime()
    ? now.getTime()
    : current;
  return new Date(start + passDays * 24 * 60 * 60 * 1000).toISOString();
}

// An event older than the state already stored must not overwrite it.
// Bachs delivers at least once and out of order.
export function eventIsStale(
  eventAt: string,
  storedEventAt: string | null
): boolean {
  if (!storedEventAt) return false;
  const incoming = Date.parse(eventAt);
  const stored = Date.parse(storedEventAt);
  if (Number.isNaN(incoming) || Number.isNaN(stored)) return false;
  return incoming < stored;
}
