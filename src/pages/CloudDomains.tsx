import { Feedback } from "../components/Micro"
import { useCallback, useEffect, useState } from "react"
import type { FormEvent } from "react"
import type { PageProps } from "../types"
import { CloudTopbar, cloudNavItems } from "../components/CloudTopbar"
import { LiquidLoader } from "../components/GlassLoaders"
import {
  CloudApiError, createDomainCheckout, createDomainDns, deleteDomainDns,
  getDomainStatus, getStoredCloudEmail, getStoredCloudKey, listDomainDns,
  listDomains, searchDomains, setDomainNameservers,
} from "../cloud-api"
import type {
  DomainDnsRecord, DomainOrder, DomainSearchResult, DomainStatus,
  OwnedDomain, RegistrantInput,
} from "../cloud-api"
import { formatApiDate } from "./Cloud"

function errText(err: unknown, fallback: string): string {
  return err instanceof CloudApiError ? err.message : fallback
}

const EMPTY_REGISTRANT: RegistrantInput = {
  name: "", email: "", phone: "", address: "", city: "", state: "",
  postalCode: "", country: "NG",
}

export default function CloudDomains({ theme, toggle, go }: PageProps) {
  const [status, setStatus] = useState<DomainStatus | null>(null)
  const [orders, setOrders] = useState<DomainOrder[]>([])
  const [owned, setOwned] = useState<OwnedDomain[]>([])
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<DomainSearchResult[]>([])
  const [selected, setSelected] = useState<DomainSearchResult | null>(null)
  const [registrant, setRegistrant] = useState<RegistrantInput>(EMPTY_REGISTRANT)
  const [autoRenew, setAutoRenew] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [dnsDomain, setDnsDomain] = useState("")
  const [dnsRecords, setDnsRecords] = useState<DomainDnsRecord[]>([])
  const [dnsForm, setDnsForm] = useState({ type: "A", name: "", content: "", ttl: 600 })
  const [nameservers, setNameservers] = useState("")

  const load = useCallback(async () => {
    try {
      const [statusResult, listResult] = await Promise.all([
        getDomainStatus().catch(() => null),
        listDomains().catch(() => ({ orders: [], domains: [] })),
      ])
      setStatus(statusResult)
      setOrders(listResult.orders)
      setOwned(listResult.domains)
      if (listResult.domains[0]) setDnsDomain(listResult.domains[0].domain)
    } catch (err) {
      setError(errText(err, "Domains could not load. Try again."))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!getStoredCloudKey()) { window.location.assign("/login"); return }
    const params = new URLSearchParams(window.location.search)
    if (params.get("checkout") === "success") {
      setNotice("Payment received by Bachs. Registration runs from the verified payment notice. Refresh in a minute.")
    }
    if (params.get("checkout") === "cancelled") setNotice("Checkout cancelled. Nothing was charged or registered.")
    void load()
  }, [load])

  const search = async (event: FormEvent) => {
    event.preventDefault()
    setBusy("search"); setError(""); setSelected(null)
    try {
      setResults(await searchDomains(query))
    } catch (err) {
      setError(errText(err, "Search failed. Try again."))
    } finally { setBusy("") }
  }

  const checkout = async (event: FormEvent) => {
    event.preventDefault()
    if (!selected?.quoteId) return
    setBusy("checkout"); setError("")
    try {
      const result = await createDomainCheckout({
        quoteId: selected.quoteId, registrant, autoRenew,
      })
      window.location.assign(result.checkoutUrl)
    } catch (err) {
      setError(errText(err, "Checkout could not start. Search again for a fresh quote."))
      setBusy("")
    }
  }

  const loadDns = async () => {
    if (!dnsDomain) return
    setBusy("dns"); setError("")
    try {
      setDnsRecords(await listDomainDns(dnsDomain))
    } catch (err) {
      setError(errText(err, "DNS records could not load."))
    } finally { setBusy("") }
  }

  const enabled = status?.enabled === true
  const field = (label: string, key: keyof RegistrantInput, props: Record<string, string> = {}) => (
    <label key={key}>
      <span>{label}</span>
      <input
        required
        value={registrant[key]}
        onChange={(e) => setRegistrant({ ...registrant, [key]: e.target.value })}
        {...props}
      />
    </label>
  )

  return (
    <main className="cloud-page">
      <CloudTopbar theme={theme} toggle={toggle} go={go} email={getStoredCloudEmail() ?? ""} items={cloudNavItems("domains")} />
      <div className="cloud-wrap">
        <div className="cloud-heading">
          <span className="cloud-kicker">RIZZBASE CLOUD</span>
          <h1>YOUR <span>DOMAINS.</span></h1>
          <p>Buy a domain inside Cloud, registered in your name, with the renewal price shown before you pay. Connect DNS or point nameservers to Cloudflare from the same page.</p>
        </div>

        <Feedback message={error} kind="error" />
        <Feedback message={notice} kind="notice" />
        {loading ? <LiquidLoader label="Loading domains…" /> : null}

        {!loading && !enabled ? (
          <section className="cloud-panel domain-gate">
            <div className="card-title"><span>DOMAIN SALES</span><b>OPENING SOON</b></div>
            <p className="cloud-empty">
              Domain purchase is built and gated. Sales open once the registrar account is funded and switched on, so nobody can pay for a name we cannot register yet.
            </p>
            <div className="cloud-rows">
              <div className="cloud-row"><span>Registrar</span><b>Porkbun, prepaid float</b></div>
              <div className="cloud-row"><span>Payment</span><b>Bachs, pay first</b></div>
              <div className="cloud-row"><span>Ownership</span><b>Registered in your name</b></div>
              <div className="cloud-row"><span>Pricing</span><b>Cost, margin and renewal shown</b></div>
            </div>
          </section>
        ) : null}

        <section className="cloud-panel">
          <div className="card-title"><span>FIND A NAME</span><b>{enabled ? "LIVE PRICES" : "GATED"}</b></div>
          <form className="domain-search" onSubmit={search}>
            <input
              aria-label="Domain name"
              placeholder="yourbusiness or yourbusiness.com"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              disabled={!enabled}
              required
            />
            <button className="cloud-btn accent" type="submit" disabled={!enabled || busy === "search"}>
              {busy === "search" ? "CHECKING…" : "SEARCH"}
            </button>
          </form>
          {results.length > 0 ? (
            <div className="cloud-rows domain-results">
              {results.map((result) => (
                <div className="cloud-row" key={result.domain}>
                  <span>
                    {result.domain}
                    <small>
                      {result.premium
                        ? "Premium name. Not sold here."
                        : result.available && result.price
                          ? `Registrar $${result.price.cost} · margin $${result.price.margin} · renewal $${result.price.renewalSell} a year`
                          : "Taken"}
                    </small>
                  </span>
                  {result.available && result.price && result.quoteId ? (
                    <span className="cloud-row-actions">
                      <b>${result.price.sell}</b>
                      <button
                        className="cloud-btn accent"
                        type="button"
                        onClick={() => setSelected(result)}
                      >
                        {selected?.domain === result.domain ? "SELECTED" : "BUY"}
                      </button>
                    </span>
                  ) : <b>{result.premium ? "PREMIUM" : "TAKEN"}</b>}
                </div>
              ))}
            </div>
          ) : (
            <p className="cloud-empty">Quotes hold for 15 minutes. The price you see is the price Bachs charges, and the renewal price is printed beside it before payment.</p>
          )}
        </section>

        {selected?.price ? (
          <section className="cloud-panel">
            <div className="card-title"><span>REGISTER {selected.domain.toUpperCase()}</span><b>${selected.price.sell}</b></div>
            <p className="cloud-empty">
              One year, registered in the name below. Renewal is ${selected.price.renewalSell} a year at the current quote. You pay Bachs first. Registration runs only after verified payment, and a failed registration is refunded or retried by us, never left silent.
            </p>
            <form className="cloud-form domain-form" onSubmit={checkout}>
              <div className="domain-grid">
                {field("FULL NAME", "name", { autoComplete: "name" })}
                {field("EMAIL", "email", { type: "email", autoComplete: "email" })}
                {field("PHONE WITH COUNTRY CODE", "phone", { type: "tel", placeholder: "+234…" })}
                {field("ADDRESS", "address", { autoComplete: "street-address" })}
                {field("CITY", "city")}
                {field("STATE", "state")}
                {field("POSTAL CODE", "postalCode")}
                {field("COUNTRY CODE", "country", { maxLength: "2", placeholder: "NG" })}
              </div>
              <label className="cloud-check">
                <input type="checkbox" checked={autoRenew} onChange={(e) => setAutoRenew(e.target.checked)} />
                <span>Turn on auto renew at the registrar</span>
              </label>
              <button className="btn" type="submit" disabled={busy === "checkout"}>
                {busy === "checkout" ? "OPENING CHECKOUT…" : `PAY $${selected.price.sell} WITH BACHS`}
              </button>
            </form>
          </section>
        ) : null}

        <section className="cloud-panel">
          <div className="card-title"><span>YOUR DOMAINS</span><b>{owned.length}</b></div>
          {owned.length === 0 ? (
            <p className="cloud-empty">No domains yet. Bought names land here with expiry, renewal price and DNS controls.</p>
          ) : (
            <div className="cloud-rows">
              {owned.map((domain) => (
                <div className="cloud-row" key={domain.id}>
                  <span>
                    {domain.domain}
                    <small>
                      {domain.status} · expires {domain.expiresAt ? formatApiDate(domain.expiresAt) : "pending"} · registrant {domain.registrantEmail}
                    </small>
                  </span>
                  <b>{domain.renewalSell ? `$${domain.renewalSell} / year` : ""}</b>
                </div>
              ))}
            </div>
          )}
          {orders.length > 0 ? (
            <>
              <div className="card-title domain-subtitle"><span>ORDERS</span><b>{orders.length}</b></div>
              <div className="cloud-rows">
                {orders.map((order) => (
                  <div className="cloud-row" key={order.id}>
                    <span>
                      {order.domain}
                      <small>{order.status.replace(/_/g, " ")} · {formatApiDate(order.createdAt)}{order.failureReason ? ` · ${order.failureReason}` : ""}</small>
                    </span>
                    <b>${order.sell}</b>
                  </div>
                ))}
              </div>
            </>
          ) : null}
        </section>

        {owned.length > 0 ? (
          <section className="cloud-panel">
            <div className="card-title"><span>DNS AND NAMESERVERS</span><b>YOUR ZONE</b></div>
            <div className="cloud-picker">
              <label>
                <span>DOMAIN</span>
                <select value={dnsDomain} onChange={(e) => setDnsDomain(e.target.value)} aria-label="Domain for DNS">
                  {owned.map((domain) => <option key={domain.id} value={domain.domain}>{domain.domain}</option>)}
                </select>
              </label>
              <button className="cloud-btn" type="button" disabled={busy === "dns"} onClick={() => void loadDns()}>
                {busy === "dns" ? "LOADING…" : "LOAD RECORDS"}
              </button>
            </div>
            {dnsRecords.length > 0 ? (
              <div className="cloud-rows">
                {dnsRecords.map((record) => (
                  <div className="cloud-row" key={String(record.id)}>
                    <span className="cloud-mono">
                      {record.type} {record.name || "@"}
                      <small>{record.content} · ttl {record.ttl}</small>
                    </span>
                    <button
                      className="cloud-btn danger"
                      type="button"
                      onClick={() => {
                        if (!window.confirm(`Delete ${record.type} record ${record.name || "@"}?`)) return
                        void deleteDomainDns(dnsDomain, String(record.id))
                          .then(async () => { setNotice("DNS record deleted."); await loadDns() })
                          .catch((err) => setError(errText(err, "That record could not be deleted.")))
                      }}
                    >
                      DELETE
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
            <form
              className="cloud-form domain-form"
              onSubmit={(event) => {
                event.preventDefault()
                setBusy("dns-add"); setError("")
                void createDomainDns(dnsDomain, dnsForm)
                  .then(async () => { setNotice("DNS record saved."); setDnsForm({ ...dnsForm, content: "" }); await loadDns() })
                  .catch((err) => setError(errText(err, "That DNS record could not be saved.")))
                  .finally(() => setBusy(""))
              }}
            >
              <div className="domain-grid">
                <label>
                  <span>TYPE</span>
                  <select value={dnsForm.type} onChange={(e) => setDnsForm({ ...dnsForm, type: e.target.value })}>
                    {["A", "AAAA", "CNAME", "MX", "TXT", "NS", "CAA", "ALIAS"].map((type) => (
                      <option key={type} value={type}>{type}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>NAME</span>
                  <input placeholder="@ or www" value={dnsForm.name} onChange={(e) => setDnsForm({ ...dnsForm, name: e.target.value })} />
                </label>
                <label>
                  <span>CONTENT</span>
                  <input required placeholder="192.0.2.10 or target.example.com" value={dnsForm.content} onChange={(e) => setDnsForm({ ...dnsForm, content: e.target.value })} />
                </label>
                <label>
                  <span>TTL SECONDS</span>
                  <input type="number" min={60} max={86400} value={dnsForm.ttl} onChange={(e) => setDnsForm({ ...dnsForm, ttl: Number(e.target.value) })} />
                </label>
              </div>
              <button className="cloud-btn accent" type="submit" disabled={busy === "dns-add"}>
                {busy === "dns-add" ? "SAVING…" : "ADD RECORD"}
              </button>
            </form>
            <form
              className="cloud-form domain-form"
              onSubmit={(event) => {
                event.preventDefault()
                const list = nameservers.split(/[\s,]+/).filter(Boolean)
                setBusy("ns"); setError("")
                void setDomainNameservers(dnsDomain, list)
                  .then(() => setNotice("Nameservers saved. DNS now answers from the new provider once delegation spreads."))
                  .catch((err) => setError(errText(err, "Nameservers could not be saved.")))
                  .finally(() => setBusy(""))
              }}
            >
              <label>
                <span>NAMESERVERS, ONE PER LINE</span>
                <textarea
                  rows={3}
                  placeholder={"ns1.example.net\nns2.example.net"}
                  value={nameservers}
                  onChange={(e) => setNameservers(e.target.value)}
                />
              </label>
              <p className="cloud-empty">Pointing nameservers to Cloudflare moves DNS control there. Records above stop answering once delegation spreads.</p>
              <button className="cloud-btn" type="submit" disabled={busy === "ns"}>
                {busy === "ns" ? "SAVING…" : "SAVE NAMESERVERS"}
              </button>
            </form>
          </section>
        ) : null}

        <section className="cloud-panel">
          <div className="card-title"><span>HOW OWNERSHIP WORKS</span><b>NO TRAP</b></div>
          <div className="cloud-rows">
            <div className="cloud-row"><span>Registrant</span><b>Your name and email</b></div>
            <div className="cloud-row"><span>Renewal reminders</span><b>60, 30, 14, 7 and 1 days</b></div>
            <div className="cloud-row"><span>Transfer out</span><b>Ask us, auth code is yours</b></div>
            <div className="cloud-row"><span>Failed registration</span><b>Retry or refund, alerted at once</b></div>
          </div>
        </section>
      </div>
    </main>
  )
}
