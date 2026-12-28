import assert from "node:assert/strict";
import test from "node:test";
import {
  canTransition,
  cleanDnsRecord,
  cleanDomainName,
  cleanRegistrant,
  domainCandidates,
  domainCheckoutBody,
  domainGate,
  domainPaymentFromEvent,
  floatAlert,
  parsePorkbunBalance,
  parsePorkbunCheck,
  porkbunContact,
  priceDomain,
  renewalReminderDue,
} from "../src/domains.ts";

test("gate stays closed until keys, Bachs and switch are all present", () => {
  assert.equal(domainGate({}).enabled, false);
  assert.equal(domainGate({
    enabled: "true", porkbunApiKey: "pk", porkbunSecretKey: "sk",
    bachsApiKey: "sk_live_x",
  }).enabled, false);
  assert.equal(domainGate({
    enabled: "true", porkbunApiKey: "pk", porkbunSecretKey: "sk",
    bachsApiKey: "sk_live_x", bachsWebhookSecret: "whsec",
  }).enabled, true);
});

test("candidates expand a bare name and keep an exact name first", () => {
  assert.equal(domainCandidates("rizzbase")[0], "rizzbase.com");
  assert.equal(domainCandidates("rizzbase.tech")[0], "rizzbase.tech");
  assert.deepEqual(domainCandidates("!!!"), []);
  assert.equal(cleanDomainName("https://Example.COM/path"), "example.com");
  assert.equal(cleanDomainName("not a domain"), null);
  assert.equal(cleanDomainName("-bad.com"), null);
});

test("pricing shows cost margin buffer and renewal, never flat", () => {
  const price = priceDomain(1181, 1181);
  assert.equal(price.costCents, 1181);
  assert.ok(price.marginCents >= 300);
  assert.ok(price.sellCents > price.costCents + price.marginCents);
  assert.equal(price.sellCents % 100, 99);
  assert.equal(price.renewalSellCents, price.sellCents);
  const cheap = priceDomain(199, 1299);
  assert.ok(cheap.renewalSellCents > cheap.sellCents);
});

test("porkbun batch check parses availability premium and renewal", () => {
  const payload = { domains: {
    "rizzbase.com": { avail: "yes", price: "11.81", premium: "no",
      additional: { renewal: { price: "11.81" } } },
    "gold.com": { avail: "yes", price: "900.00", premium: "yes",
      additional: { renewal: { price: "900.00" } } },
    "taken.com": { avail: "no" },
  } };
  const free = parsePorkbunCheck("rizzbase.com", payload);
  assert.equal(free.available, true);
  assert.equal(free.price.costCents, 1181);
  const premium = parsePorkbunCheck("gold.com", payload);
  assert.equal(premium.premium, true);
  assert.equal(premium.price, null);
  assert.equal(parsePorkbunCheck("taken.com", payload).available, false);
});

test("float balance parses and alerts under the floor", () => {
  assert.equal(parsePorkbunBalance({ balance: "42.50" }), 4250);
  assert.equal(floatAlert(2999), true);
  assert.equal(floatAlert(3000), false);
  assert.equal(floatAlert(null), false);
});

test("registrant is the customer and phone splits for porkbun", () => {
  const registrant = cleanRegistrant({
    name: "Paul Adamu", email: "Paul@Example.com", phone: "+2348012345678",
    address: "1 Main Street", city: "Jos", state: "Plateau",
    postalCode: "930001", country: "ng",
  });
  assert.equal(registrant.email, "paul@example.com");
  assert.equal(registrant.country, "NG");
  const contact = porkbunContact(registrant);
  assert.equal(contact.phoneCountryCode, "234");
  assert.equal(contact.phone, "8012345678");
  assert.equal(cleanRegistrant({ name: "x" }), null);
});

test("dns records validate by type", () => {
  assert.equal(cleanDnsRecord({ type: "A", name: "@", content: "192.0.2.10", ttl: 600 }).name, "");
  assert.equal(cleanDnsRecord({ type: "A", name: "www", content: "example.com" }), null);
  assert.equal(cleanDnsRecord({ type: "CNAME", name: "www", content: "example.com" }).type, "CNAME");
  assert.equal(cleanDnsRecord({ type: "MX", name: "", content: "mail.example.com" }).priority, 10);
  assert.equal(cleanDnsRecord({ type: "TXT", name: "", content: "v=spf1 -all", ttl: 30 }), null);
});

test("bachs checkout is raw pricing decided on the server", () => {
  const body = domainCheckoutBody({
    domain: "rizzbase.com", sellCents: 1899, userId: "u1",
    email: "paul@example.com", reference: "rzb_dom_1",
    appBaseUrl: "https://www.rizzbase.tech/",
  });
  assert.deepEqual(body.pricing, { currency: "USD", amount: "18.99" });
  assert.equal(body.product_cart, undefined);
  assert.equal(body.metadata.kind, "domain_order");
  assert.equal(body.success_url, "https://www.rizzbase.tech/cloud/domains?checkout=success");
});

test("domain payment event reads only domain orders in USD", () => {
  const event = { type: "collection.succeeded", data: {
    reference: "rzb_dom_1", amount: "18.99", currency: "USD",
    checkout_id: "chk_1", charge_id: "chg_1",
    metadata: { kind: "domain_order", rizzbase_user_id: "u1", domain: "rizzbase.com" },
  } };
  assert.equal(domainPaymentFromEvent(event).domain, "rizzbase.com");
  assert.equal(domainPaymentFromEvent({ ...event, data: { ...event.data, currency: "NGN" } }), null);
  assert.equal(domainPaymentFromEvent({ type: "checkout.completed", data: event.data }), null);
});

test("renewal reminders fire once per mark", () => {
  const expiry = new Date(Date.now() + 29 * 86400000).toISOString();
  assert.equal(renewalReminderDue(expiry, []), 30);
  assert.equal(renewalReminderDue(expiry, [30]), null);
  assert.equal(renewalReminderDue("not a date", []), null);
});

test("order transitions never skip payment", () => {
  assert.equal(canTransition("awaiting_payment", "registered"), false);
  assert.equal(canTransition("awaiting_payment", "paid"), true);
  assert.equal(canTransition("registering", "registered"), true);
  assert.equal(canTransition("registration_failed", "registering"), true);
  assert.equal(canTransition("registered", "registering"), false);
});
