import { Feedback } from "../components/Micro"
import { useCallback, useEffect, useState } from "react"
import type { PageProps } from "../types"
import { CloudTopbar, cloudNavItems } from "../components/CloudTopbar"
import { LiquidLoader } from "../components/GlassLoaders"
import {
  CloudApiError,
  createBillingCheckout,
  getBillingStatus,
  getStoredCloudEmail,
  getStoredCloudKey,
  getUsage,
} from "../cloud-api"
import type { BillingPlanCode, BillingStatus, CloudUsage } from "../cloud-api"
import { formatApiDate, formatBytes } from "./Cloud"

function errorText(err: unknown, fallback: string): string {
  return err instanceof CloudApiError ? err.message : fallback
}

type BillingCurrency = "USD" | "NGN"

interface PlanCard {
  code: BillingPlanCode
  currency: BillingCurrency
  title: string
  price: string
  cadence: string
  detail: string
  confirm: string
}

// Prices shown here are display copy only. The server decides product,
// price, currency and payment corridors from the plan code, so a changed
// page can never change what is charged.
const PLANS: PlanCard[] = [
  {
    code: "pro_monthly_usd",
    currency: "USD",
    title: "PRO MONTHLY",
    price: "$5",
    cadence: "per month, USD card",
    detail: "Renews automatically. Cancel any time and Pro stays until the paid period ends.",
    confirm: "Start Pro at $5 per month on a USD card? It renews automatically until you cancel.",
  },
  {
    code: "pro_yearly_usd",
    currency: "USD",
    title: "PRO YEARLY",
    price: "$50",
    cadence: "per year, USD card",
    detail: "Renews automatically. Two months free against paying monthly.",
    confirm: "Start Pro at $50 per year on a USD card? It renews automatically until you cancel.",
  },
  {
    code: "pro_pass_30d_ngn",
    currency: "NGN",
    title: "NIGERIA 30 DAY PASS",
    price: "₦7,500",
    cadence: "one payment, 30 days",
    detail: "Pay by bank transfer or Nigerian card. No automatic renewal. Pay again when the pass ends.",
    confirm: "Buy the Nigeria pass for ₦7,500? It gives 30 days of Pro and does not renew automatically.",
  },
  {
    code: "pro_pass_year_ngn",
    currency: "NGN",
    title: "NIGERIA YEARLY PASS",
    price: "₦75,000",
    cadence: "one payment, one year",
    detail: "Pay by bank transfer or Nigerian card. No automatic renewal. Pay again when the pass ends.",
    confirm: "Buy the Nigeria yearly pass for ₦75,000? It gives one year of Pro and does not renew automatically.",
  },
]

const PLAN_NAMES: Record<string, string> = {
  pro_monthly_usd: "Pro Monthly, $5",
  pro_yearly_usd: "Pro Yearly, $50",
  pro_pass_30d_ngn: "Nigeria 30 Day Pass, ₦7,500",
  pro_pass_year_ngn: "Nigeria Yearly Pass, ₦75,000",
}

// Rizzbase Cloud billing (/cloud/billing). Shows the stored plan from
// GET /billing/status and starts checkout through POST /billing/checkout.
// Access is granted by the signed Bachs webhook only, never by landing
// back on this page, so after a successful checkout this page re-reads
// status a few times while the webhook lands.
export default function CloudBilling({ theme, toggle, go }: PageProps) {
  const [status, setStatus] = useState<BillingStatus | null>(null)
  const [usage, setUsage] = useState<CloudUsage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [busyPlan, setBusyPlan] = useState<BillingPlanCode | "">("")
  // Start in the currency the visitor most likely pays in, then let the
  // toggle decide. Only the selected currency plans are shown, so dollar
  // automatic renewal and naira manual passes never compete on screen.
  const [currency, setCurrency] = useState<BillingCurrency>(() =>
    Intl.DateTimeFormat().resolvedOptions().timeZone === "Africa/Lagos" ? "NGN" : "USD",
  )

  const load = useCallback(async () => {
    const [statusResult, usageResult] = await Promise.all([
      getBillingStatus(),
      getUsage().catch(() => null),
    ])
    setStatus(statusResult)
    setUsage(usageResult)
    return statusResult
  }, [])

  useEffect(() => {
    if (!getStoredCloudKey()) {
      window.location.assign("/login")
      return
    }
    const checkout = new URLSearchParams(window.location.search).get("checkout")
    if (checkout === "cancelled") {
      setNotice("Checkout cancelled. Nothing was charged and your plan is unchanged.")
    }
    let cancelled = false
    void (async () => {
      try {
        const first = await load()
        if (checkout === "success" && !cancelled) {
          if (first.plan === "pro") {
            setNotice("Payment received. Pro is active on your account.")
          } else {
            setNotice("Checkout finished. Waiting for the payment confirmation to switch Pro on. This page checks again by itself.")
            // The webhook usually lands in seconds. Poll a few times,
            // then leave the honest waiting message in place.
            for (let attempt = 0; attempt < 6 && !cancelled; attempt += 1) {
              await new Promise((resolve) => window.setTimeout(resolve, 3000))
              const next = await load().catch(() => null)
              if (next?.plan === "pro") {
                setNotice("Payment confirmed. Pro is active on your account.")
                break
              }
            }
          }
        }
        setError("")
      } catch (err) {
        if (!cancelled) setError(errorText(err, "Billing could not load. Try again."))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [load])

  const startCheckout = async (plan: PlanCard) => {
    if (busyPlan) return
    if (!window.confirm(plan.confirm)) return
    setError("")
    setNotice("")
    setBusyPlan(plan.code)
    try {
      const result = await createBillingCheckout(plan.code)
      window.location.assign(result.checkoutUrl)
    } catch (err) {
      setError(errorText(err, "Checkout could not be created. Try again."))
      setBusyPlan("")
    }
  }

  const entitlement = status?.entitlement ?? null
  const isPro = status?.plan === "pro"
  // A Nigeria pass stacks on pass time left, so pass holders can renew
  // early. Every other Pro checkout stays closed, and checkout also
  // stays closed while the plan state is unknown, so a failed status
  // load can never sell a second Pro. The server enforces both rules;
  // this only keeps the page honest about them.
  const proViaPass = Boolean(status?.proViaPass)
  const planDisabled = (plan: PlanCard) =>
    busyPlan !== "" ||
    !status ||
    (isPro && !(proViaPass && plan.currency === "NGN"))
  const visiblePlans = PLANS.filter((plan) => plan.currency === currency)

  return (
    <main className="cloud-page">
      <CloudTopbar
        theme={theme}
        toggle={toggle}
        go={go}
        email={getStoredCloudEmail() ?? ""}
        items={cloudNavItems("billing")}
      />
      <div className="cloud-wrap">
        <div className="cloud-heading">
          <span className="cloud-kicker">RIZZBASE CLOUD</span>
          <h1>YOUR <span>BILLING.</span></h1>
          <p>
            Free gives 3 projects and 100 MB. Pro gives 25 projects and 5 GB.
            Pay in dollars with automatic renewal, or in naira with a pass you
            renew by hand. A lapsed plan drops back to Free limits and never
            deletes your data.
          </p>
        </div>

        <Feedback message={error} kind="error" />
        <Feedback message={notice} kind="notice" />
        {loading ? <LiquidLoader label="Loading your plan…" /> : null}

        {!loading && status ? (
          <section className="cloud-panel">
            <div className="card-title">
              <span>CURRENT PLAN</span>
              <b>{isPro ? "PRO" : "FREE"}</b>
            </div>
            <div className="cloud-rows">
              <div className="cloud-row">
                <span>Plan</span>
                <b>{entitlement ? PLAN_NAMES[entitlement.planCode] ?? entitlement.planCode : "Free"}</b>
              </div>
              {entitlement ? (
                <>
                  <div className="cloud-row">
                    <span>Status</span>
                    <b>{entitlement.status}</b>
                  </div>
                  <div className="cloud-row">
                    <span>{entitlement.renewsAutomatically ? "Renews" : "Pass ends"}</span>
                    <b>{entitlement.currentPeriodEnd ? formatApiDate(entitlement.currentPeriodEnd) : "Not set yet"}</b>
                  </div>
                  <div className="cloud-row">
                    <span>Renewal</span>
                    <b>
                      {entitlement.cancelAtPeriodEnd
                        ? "Cancelled. Pro stays until the paid period ends."
                        : entitlement.renewsAutomatically
                          ? "Automatic, by USD card"
                          : "By hand. Buy another pass before it ends."}
                    </b>
                  </div>
                </>
              ) : null}
              {usage ? (
                <>
                  <div className="cloud-row">
                    <span>Projects</span>
                    <b>{usage.projectCount} of {usage.projectLimit}</b>
                  </div>
                  <div className="cloud-row">
                    <span>Storage</span>
                    <b>{formatBytes(usage.storageBytes)} of {formatBytes(usage.storageLimitBytes)}</b>
                  </div>
                </>
              ) : null}
            </div>
            {isPro && proViaPass ? (
              <p className="cloud-empty">
                Your Nigeria pass is active until{" "}
                {status?.passEndsAt ? formatApiDate(status.passEndsAt) : "its end date"}.
                Buying another pass stacks on the time left. Dollar checkout
                opens when the pass lapses.
              </p>
            ) : isPro ? (
              <p className="cloud-empty">
                Pro is active, so checkout is closed here. That stops a second
                payment overwriting the plan you already paid for.
              </p>
            ) : null}
            {!loading && !status ? (
              <p className="cloud-empty">
                Your plan could not be read, so checkout is closed until it
                loads. Use Refresh plan below.
              </p>
            ) : null}
          </section>
        ) : null}

        {!loading ? (
          <section className="cloud-panel" aria-label="Choose payment currency">
            <div className="card-title">
              <span>HOW DO YOU WANT TO PAY?</span>
              <b>{currency === "USD" ? "DOLLARS" : "NAIRA"}</b>
            </div>
            <div
              role="group"
              aria-label="Payment currency"
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))",
                gap: 12,
                padding: "0 20px 20px",
              }}
            >
              <button
                className={currency === "USD" ? "cloud-btn accent" : "cloud-btn"}
                type="button"
                aria-pressed={currency === "USD"}
                onClick={() => setCurrency("USD")}
                style={{ minHeight: 56, whiteSpace: "normal" }}
              >
                Pay in dollars
                <span style={{ display: "block", fontWeight: 600, opacity: 0.85 }}>
                  USD card, renews automatically
                </span>
              </button>
              <button
                className={currency === "NGN" ? "cloud-btn accent" : "cloud-btn"}
                type="button"
                aria-pressed={currency === "NGN"}
                onClick={() => setCurrency("NGN")}
                style={{ minHeight: 56, whiteSpace: "normal" }}
              >
                Pay in naira
                <span style={{ display: "block", fontWeight: 600, opacity: 0.85 }}>
                  Bank transfer or Nigerian card, renew by hand
                </span>
              </button>
            </div>
          </section>
        ) : null}

        {!loading ? (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
              gap: 16,
            }}
          >
            <section className="cloud-panel">
              <div className="card-title"><span>FREE</span><b>₦0 / $0</b></div>
              <div className="cloud-rows">
                <div className="cloud-row"><span>Projects</span><b>3</b></div>
                <div className="cloud-row"><span>Storage</span><b>100 MB</b></div>
                <div className="cloud-row"><span>Sync, storage, keys</span><b>Included</b></div>
              </div>
              <p className="cloud-empty">
                {isPro ? "Your account returns here if Pro lapses. Data is kept." : "Your current plan. No card needed."}
              </p>
            </section>
            {visiblePlans.map((plan) => (
              <section className="cloud-panel" key={plan.code}>
                <div className="card-title"><span>{plan.title}</span><b>{plan.price}</b></div>
                <div className="cloud-rows">
                  <div className="cloud-row"><span>Price</span><b>{plan.price} {plan.cadence}</b></div>
                  <div className="cloud-row"><span>Projects</span><b>25</b></div>
                  <div className="cloud-row"><span>Storage</span><b>5 GB</b></div>
                </div>
                <p className="cloud-empty">{plan.detail}</p>
                <div className="cloud-actions">
                  <button
                    className="cloud-btn accent"
                    type="button"
                    disabled={planDisabled(plan)}
                    onClick={() => void startCheckout(plan)}
                  >
                    {busyPlan === plan.code
                      ? "OPENING CHECKOUT…"
                      : isPro && proViaPass && plan.currency === "NGN"
                        ? `STACK ${plan.price}`
                        : isPro
                          ? "PRO ACTIVE"
                          : `PAY ${plan.price}`}
                  </button>
                </div>
              </section>
            ))}
          </div>
        ) : null}

        <section className="cloud-panel">
          <div className="card-title"><span>HOW PAYMENT WORKS</span><b>BACHS</b></div>
          <p className="cloud-empty">
            Checkout opens on Bachs, our payment provider. Card and bank
            details go to Bachs, never to Rizzbase. Pro switches on only when
            Bachs confirms the payment to our server, so closing the checkout
            tab early cannot lose a paid plan. Dollar plans renew
            automatically. Naira passes never renew automatically and stack on
            any paid time left when you buy again. See <a href="/terms/">Terms</a>, <a href="/privacy/">Privacy</a>, and <a href="/refunds/">Refund Policy</a>.
          </p>
          <div className="cloud-actions">
            <button
              className="cloud-btn"
              type="button"
              onClick={() => {
                setLoading(true)
                void load()
                  .then(() => setNotice("Plan refreshed."))
                  .catch((err) => setError(errorText(err, "Billing could not load. Try again.")))
                  .finally(() => setLoading(false))
              }}
            >
              REFRESH PLAN
            </button>
            <button className="cloud-btn" type="button" onClick={() => window.location.assign("/cloud")}>
              BACK TO OVERVIEW
            </button>
          </div>
        </section>
      </div>
    </main>
  )
}
