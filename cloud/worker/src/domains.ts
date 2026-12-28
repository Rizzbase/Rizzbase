// Domain purchase for Rizzbase Cloud, through Porkbun.
//
// Money and ownership rules that live here:
// - Customer pays first through Bachs. Registration runs only from a
//   verified Bachs webhook, never from a browser redirect.
// - Porkbun registration spends prepaid account credit. The feature
//   stays gated until Paul configures keys, funds the float and turns
//   DOMAINS_ENABLED on. No gate, no search, no checkout, no register.
// - Price is never a flat promise. Every quote shows registrar cost,
//   our margin and the renewal price before payment.
// - The customer is the registrant. Contacts are set to the customer
//   after registration and the order record keeps proof of that step.
// - Premium names are refused. Porkbun cannot register them by API.

export const DOMAIN_TLDS = ["com", "net", "org", "io", "dev", "app", "tech", "co", "xyz", "online", "site", "store"] as const;
export const DOMAIN_FLOAT_MIN_CENTS = 3000;
export const DOMAIN_QUOTE_TTL_MS = 15 * 60 * 1000;
export const PORKBUN_BASE = "https://api.porkbun.com/api/json/v3";

export interface DomainGateInput {
  enabled?: string;
  porkbunApiKey?: string;
  porkbunSecretKey?: string;
  bachsApiKey?: string;
  bachsWebhookSecret?: string;
}

export interface DomainGate {
  enabled: boolean;
  configured: boolean;
  reasons: string[];
}

export function domainGate(input: DomainGateInput): DomainGate {
  const reasons: string[] = [];
  if (input.enabled !== "true") reasons.push("Domain sales are switched off.");
  if (!input.porkbunApiKey || !input.porkbunSecretKey) reasons.push("Porkbun API keys are not configured.");
  if (!input.bachsApiKey || !input.bachsWebhookSecret) reasons.push("Bachs checkout is not configured.");
  return {
    enabled: reasons.length === 0,
    configured: Boolean(input.porkbunApiKey && input.porkbunSecretKey),
    reasons,
  };
}

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function cleanDomainName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
  if (name.length < 4 || name.length > 253 || !name.includes(".")) return null;
  const labels = name.split(".");
  if (labels.length < 2 || labels.some((label) => !LABEL.test(label))) return null;
  const tld = labels[labels.length - 1];
  if (!/^[a-z]{2,24}$/.test(tld)) return null;
  return name;
}

export function domainCandidates(value: unknown): string[] {
  if (typeof value !== "string") return [];
  const raw = value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const exact = cleanDomainName(raw);
  if (exact) {
    const base = exact.split(".")[0];
    const rest = DOMAIN_TLDS.filter((tld) => `${base}.${tld}` !== exact).map((tld) => `${base}.${tld}`);
    return [exact, ...rest].slice(0, 12);
  }
  const base = raw.replace(/\..*$/, "").replace(/[^a-z0-9-]/g, "");
  if (!LABEL.test(base)) return [];
  return DOMAIN_TLDS.map((tld) => `${base}.${tld}`);
}

export function moneyCents(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value * 100);
  if (typeof value !== "string") return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

export function centsText(cents: number): string {
  return (cents / 100).toFixed(2);
}

export interface DomainPrice {
  costCents: number;
  marginCents: number;
  feeBufferCents: number;
  sellCents: number;
  renewalCostCents: number;
  renewalSellCents: number;
}

// Margin is the larger of $3 or 25 percent of registrar cost, plus a
// payment fee buffer of 6 percent and 50 cents. The sell price rounds
// up to the next 99 cents so the buffer is never eaten by rounding.
export function priceDomain(costCents: number, renewalCostCents: number): DomainPrice {
  const sell = (cost: number) => {
    const margin = Math.max(300, Math.ceil(cost * 0.25));
    const fee = Math.ceil((cost + margin) * 0.06) + 50;
    const raw = cost + margin + fee;
    return { margin, fee, sell: Math.ceil((raw - 99) / 100) * 100 + 99 };
  };
  const first = sell(costCents);
  const renewal = sell(renewalCostCents);
  return {
    costCents,
    marginCents: first.margin,
    feeBufferCents: first.fee,
    sellCents: first.sell,
    renewalCostCents,
    renewalSellCents: renewal.sell,
  };
}

export interface PorkbunCheck {
  domain: string;
  available: boolean;
  premium: boolean;
  price: DomainPrice | null;
  minDurationYears: number;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

export function parsePorkbunCheck(domain: string, payload: unknown): PorkbunCheck {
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
    price: available && !premium && cost !== null && renewalCost !== null
      ? priceDomain(cost, renewalCost)
      : null,
    minDurationYears: typeof entry.minDuration === "number" ? entry.minDuration : 1,
  };
}

export function parsePorkbunBalance(payload: unknown): number | null {
  const root = record(payload);
  return moneyCents(root.balance ?? record(root.response).balance);
}

export function floatAlert(balanceCents: number | null, minCents = DOMAIN_FLOAT_MIN_CENTS): boolean {
  return balanceCents !== null && balanceCents < minCents;
}

export interface Registrant {
  name: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

function cleanText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function cleanRegistrant(value: unknown): Registrant | null {
  const input = record(value);
  const registrant: Registrant = {
    name: cleanText(input.name, 120),
    email: cleanText(input.email, 254).toLowerCase(),
    phone: cleanText(input.phone, 32),
    address: cleanText(input.address, 200),
    city: cleanText(input.city, 100),
    state: cleanText(input.state, 100),
    postalCode: cleanText(input.postalCode, 24),
    country: cleanText(input.country, 2).toUpperCase(),
  };
  if (registrant.name.length < 2) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(registrant.email)) return null;
  if (!/^\+?[0-9 ()-]{7,32}$/.test(registrant.phone)) return null;
  if (!registrant.address || !registrant.city || !registrant.state || !registrant.postalCode) return null;
  if (!/^[A-Z]{2}$/.test(registrant.country)) return null;
  return registrant;
}

// Porkbun splits phone into country code and national number.
export function porkbunContact(registrant: Registrant): Record<string, string> {
  const digits = registrant.phone.replace(/\D/g, "");
  const countryCode = registrant.phone.trim().startsWith("+") && digits.length > 10
    ? digits.slice(0, digits.length - 10)
    : "234";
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
    country: registrant.country,
  };
}

export const DNS_TYPES = ["A", "AAAA", "CNAME", "MX", "TXT", "NS", "CAA", "ALIAS"] as const;
export type DnsType = (typeof DNS_TYPES)[number];

export interface DnsRecordInput {
  type: DnsType;
  name: string;
  content: string;
  ttl: number;
  priority: number | null;
}

export function cleanDnsRecord(value: unknown): DnsRecordInput | null {
  const input = record(value);
  const type = cleanText(input.type, 10).toUpperCase() as DnsType;
  if (!DNS_TYPES.includes(type)) return null;
  const name = cleanText(input.name, 253).toLowerCase().replace(/\.$/, "");
  if (name && name !== "@" && name.split(".").some((label) => label !== "*" && !LABEL.test(label))) return null;
  const content = cleanText(input.content, 2048);
  if (!content || /[\r\n]/.test(content)) return null;
  if ((type === "A" && !/^\d{1,3}(\.\d{1,3}){3}$/.test(content)) ||
      (type === "CNAME" && !cleanDomainName(content)) ||
      (type === "MX" && !cleanDomainName(content)) ||
      (type === "NS" && !cleanDomainName(content)) ||
      (type === "ALIAS" && !cleanDomainName(content))) return null;
  const ttl = typeof input.ttl === "number" ? Math.trunc(input.ttl) : 600;
  if (ttl < 60 || ttl > 86400) return null;
  const priority = type === "MX"
    ? (typeof input.priority === "number" ? Math.trunc(input.priority) : 10)
    : null;
  if (priority !== null && (priority < 0 || priority > 65535)) return null;
  return { type, name: name === "@" ? "" : name, content, ttl, priority };
}

export function domainCheckoutBody(input: {
  domain: string;
  sellCents: number;
  userId: string;
  email: string;
  reference: string;
  appBaseUrl: string;
}): Record<string, unknown> {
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
      domain: input.domain,
    },
    success_url: `${base}/cloud/domains?checkout=success`,
    cancel_url: `${base}/cloud/domains?checkout=cancelled`,
    expires_in_minutes: 60,
  };
}

export interface DomainPayment {
  userId: string;
  reference: string;
  domain: string;
  amount: string;
  currency: string;
  checkoutId: string | null;
  chargeId: string | null;
}

export function domainPaymentFromEvent(event: {
  type: string;
  data: Record<string, unknown>;
}): DomainPayment | null {
  if (event.type !== "collection.succeeded") return null;
  const metadata = record(event.data.metadata);
  if (metadata.kind !== "domain_order") return null;
  const text = (value: unknown) => typeof value === "string" && value ? value : null;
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
    chargeId: text(event.data.charge_id),
  };
}

export const RENEWAL_REMINDER_DAYS = [60, 30, 14, 7, 1] as const;

export function renewalReminderDue(
  expiresAt: string,
  sentDays: number[],
  now: Date = new Date(),
): number | null {
  const expiry = Date.parse(expiresAt);
  if (Number.isNaN(expiry)) return null;
  const daysLeft = Math.ceil((expiry - now.getTime()) / 86400000);
  const nearest = [...RENEWAL_REMINDER_DAYS].reverse()
    .find((mark) => daysLeft <= mark && daysLeft > 0);
  if (nearest === undefined || sentDays.includes(nearest)) return null;
  return nearest;
}

export type DomainOrderStatus =
  | "awaiting_payment" | "paid" | "registering" | "registered"
  | "registration_failed" | "refund_due" | "cancelled" | "expired";

const TRANSITIONS: Record<DomainOrderStatus, DomainOrderStatus[]> = {
  awaiting_payment: ["paid", "cancelled", "expired"],
  paid: ["registering", "refund_due"],
  registering: ["registered", "registration_failed"],
  registration_failed: ["registering", "refund_due"],
  registered: [],
  refund_due: [],
  cancelled: [],
  expired: [],
};

export function canTransition(from: DomainOrderStatus, to: DomainOrderStatus): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}
