import { Feedback, PopNumber, Reveal } from "../components/Micro"
import { useEffect, useState } from "react"
import type { PageProps } from "../types"
import { CloudTopbar, cloudNavItems } from "../components/CloudTopbar"
import { LiquidLoader } from "../components/GlassLoaders"
import {
  clearCloudSession, CloudApiError, deleteAccount, deleteProject,
  createWalletTopup, exportProject, exportProjectStream, getStoredCloudEmail,
  getStoredCloudKey, getUsage, getWallet, getWalletInvoices, getWalletLedger,
  listProjects, putPayAsYouGo, putWalletSettings,
} from "../cloud-api"
import type { CloudProject, CloudUsage, CloudWallet, CloudWalletInvoice, CloudWalletLedgerEntry } from "../cloud-api"
import { formatApiDate, formatBytes } from "./Cloud"

function errorText(err: unknown, fallback: string): string {
  return err instanceof CloudApiError ? err.message : fallback
}

const MCP_PROMPT = `Connect to Rizzbase Cloud MCP at https://api.rizzbase.tech/mcp with my scoped agent key in the X-Api-Key header. Use read only tools only. Show usage, projects, collections, keys metadata, billing status and plan limits. Never ask for a passphrase, a plain key, or record content.`

function storageLabel(bytes: number) { return bytes >= 1024 * 1024 * 1024 ? `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB` : formatBytes(bytes); }
function moneyLabel(minor: number, currency: string) {
  const sign = minor < 0 ? "-" : ""
  const value = (Math.abs(minor) / 100).toFixed(2)
  return currency === "NGN" ? `${sign}₦${Number(value).toLocaleString()}` : `${sign}$${value}`
}

export default function CloudUsage({ theme, toggle, go }: PageProps) {
  const [usage, setUsage] = useState<CloudUsage | null>(null)
  const [projects, setProjects] = useState<CloudProject[]>([])
  const [projectId, setProjectId] = useState("")
  const [confirmName, setConfirmName] = useState("")
  const [confirmEmail, setConfirmEmail] = useState("")
  const [password, setPassword] = useState("")
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [paygCap, setPaygCap] = useState("")
  const [wallet, setWallet] = useState<CloudWallet | null>(null)
  const [ledger, setLedger] = useState<CloudWalletLedgerEntry[]>([])
  const [invoices, setInvoices] = useState<CloudWalletInvoice[]>([])
  const [lowBalance, setLowBalance] = useState("")

  const load = async () => {
    const [usageResult, projectResult, walletResult, ledgerResult, invoiceResult] =
      await Promise.all([getUsage(), listProjects(), getWallet().catch(() => null),
        getWalletLedger().catch(() => []), getWalletInvoices().catch(() => [])])
    setUsage(usageResult)
    setWallet(walletResult)
    setLedger(ledgerResult)
    setInvoices(invoiceResult)
    setProjects(projectResult)
    setProjectId((current) =>
      projectResult.some((project) => project.id === current)
        ? current
        : projectResult[0]?.id ?? "",
    )
  }

  useEffect(() => {
    if (!getStoredCloudKey()) {
      window.location.assign("/login")
      return
    }
    void load()
      .catch((err) => setError(errorText(err, "Usage could not load. Try again.")))
      .finally(() => setLoading(false))
  }, [])

  const project = projects.find((item) => item.id === projectId) ?? null
  const percent = usage
    ? Math.min(100, Math.round((usage.storageBytes / usage.storageLimitBytes) * 100))
    : 0

  const saveBlob = (blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = name
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    URL.revokeObjectURL(url)
  }

  const runExport = async () => {
    if (!project) return
    setBusy("export")
    setError("")
    try {
      const blob = await exportProject(project.id)
      saveBlob(blob, `${project.name.replace(/[^A-Za-z0-9._-]+/g, "_")}.sealed-export.json`)
      setNotice("Sealed export downloaded. It holds ciphertext and metadata only. Open the .rizz file locally with your project passphrase.")
    } catch (err) {
      setError(errorText(err, "Export failed. Try again."))
    } finally {
      setBusy("")
    }
  }

  const runStreamExport = async () => {
    if (!project) return
    setBusy("streamExport")
    setError("")
    try {
      const blob = await exportProjectStream(project.id)
      saveBlob(blob, `${project.name.replace(/[^A-Za-z0-9._-]+/g, "_")}.sealed-export.ndjson`)
      setNotice("Streamed sealed export downloaded. Large projects move in NDJSON lines with ciphertext and metadata only.")
    } catch (err) {
      setError(errorText(err, "Streamed export failed. Try again."))
    } finally {
      setBusy("")
    }
  }

  const runDeleteProject = async () => {
    if (!project || confirmName !== project.name) return
    if (!window.confirm(`Delete ${project.name} from Rizzbase Cloud for good? Local files on your devices stay yours.`)) return
    setBusy("deleteProject")
    setError("")
    try {
      const receipt = await deleteProject(project.id, confirmName)
      setConfirmName("")
      setNotice(`Project deleted. ${receipt.r2Deleted} sealed storage items removed. ${receipt.warning}`)
      await load()
    } catch (err) {
      setError(errorText(err, "Project delete failed. Try again."))
    } finally {
      setBusy("")
    }
  }

  const runDeleteAccount = async () => {
    if (!window.confirm("Delete your Rizzbase Cloud account and owned cloud projects for good?")) return
    setBusy("deleteAccount")
    setError("")
    try {
      const receipt = await deleteAccount(confirmEmail, password)
      setNotice(`Account deleted. ${receipt.ownedProjectsDeleted ?? 0} owned projects removed. ${receipt.warning}`)
      clearCloudSession()
      window.setTimeout(() => window.location.assign("/login"), 1800)
    } catch (err) {
      setError(errorText(err, "Account delete failed. Try again."))
    } finally {
      setBusy("")
      setPassword("")
    }
  }

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(MCP_PROMPT)
      setNotice("Agent setup prompt copied. Paste it into your coding agent and add your scoped agent key through its secret setting.")
    } catch {
      setError("Copy failed. Select the prompt text and copy it by hand.")
    }
  }

  return (
    <main className="cloud-page">
      <CloudTopbar theme={theme} toggle={toggle} go={go} email={getStoredCloudEmail() ?? ""} items={cloudNavItems("usage")} />
      <div className="cloud-wrap cloud-usage-wrap">
        <div className="cloud-heading cloud-editor-heading">
          <span className="cloud-kicker">RIZZBASE CLOUD</span>
          <h1>USAGE AND <span>PROOF.</span></h1>
          <p>See what your plan allows, what the server can see, and how to leave with your sealed data. Record content stays on your devices.</p>
        </div>
        <p className="cloud-laptop-note">Open this page on a laptop to view it fully. Export and delete actions stay available here with care.</p>
        <Feedback message={error} kind="error" />
        <Feedback message={notice} kind="notice" />
        {loading ? <LiquidLoader label="Loading usage…" /> : null}

        {usage ? (
          <>
            <section className="cloud-panel">
              <div className="card-title"><span>CURRENT USAGE</span><b>{(usage.plan ?? "free").toUpperCase()}</b></div>
              <Reveal className="cloud-editor-body cloud-usage-grid">
                <div className="cloud-usage-stat"><span>Projects</span><b><PopNumber value={`${usage.projectCount} of ${usage.projectLimit}`} /></b><small>{usage.memberProjectCount ?? usage.projectCount} projects you can access</small></div>
                <div className="cloud-usage-stat"><span>Sealed storage</span><b><PopNumber value={`${formatBytes(usage.storageBytes)} of ${storageLabel(usage.storageLimitBytes)}`} /></b><small>{percent} percent used</small></div>
                <div className="cloud-usage-stat"><span>Sealed records</span><b><PopNumber value={usage.sealedRecordCount ?? 0} /></b><small>{usage.collectionCount ?? 0} collections</small></div>
                <div className="cloud-usage-stat"><span>Active keys</span><b><PopNumber value={(usage.activeAccountKeys ?? 0) + (usage.activeProjectKeys ?? 0) + (usage.activeAgentKeys ?? 0)} /></b><small>{usage.activeProjectKeys ?? 0} project keys · {usage.activeAgentKeys ?? 0} agent keys</small></div>
                <div className="cloud-usage-stat"><span>Team members</span><b><PopNumber value={usage.teamMemberCount ?? 0} /></b><small>Across projects you own</small></div>
                <div className="cloud-usage-stat"><span>Last project write</span><b>{usage.lastWriteAt ? formatApiDate(usage.lastWriteAt) : "None yet"}</b><small>{usage.appUserCount ?? 0} app users</small></div>
              </Reveal>
              <div className="cloud-editor-body">
                <div className="cloud-usage-bar" aria-label={`Storage ${percent} percent used`}><span style={{ width: `${percent}%` }} /></div>
                <div className="cloud-rows">
                  <div className="cloud-row"><span>Encrypted project files</span><b>{formatBytes(usage.storage?.projectFileBytes ?? 0)}</b></div>
                  <div className="cloud-row"><span>Sealed records</span><b>{formatBytes(usage.storage?.sealedRecordBytes ?? 0)}</b></div>
                  <div className="cloud-row"><span>Sealed objects</span><b>{formatBytes(usage.storage?.sealedObjectBytes ?? 0)}</b></div>
                  <div className="cloud-row"><span>Branches and previews</span><b>{usage.branches?.count ?? 0} branches · {usage.branches?.previews ?? 0} previews</b></div>
                  <div className="cloud-row"><span>Snapshots</span><b>{usage.snapshots?.count ?? 0} · {formatBytes(usage.snapshots?.bytes ?? 0)}</b></div>
                  <div className="cloud-row"><span>Seats</span><b>{usage.seats?.count ?? 0} counted, no cap enforced</b></div>
                  <div className="cloud-row"><span>Sync this month</span><b>{usage.sync?.opsThisMonth ?? 0} operations · {formatBytes(usage.sync?.bandwidthBytesThisMonth ?? 0)} bandwidth</b></div>
                </div>
              </div>
            </section>

            <section className="cloud-panel">
              <div className="card-title"><span>SEALED BOUNDARY</span><b>SERVER CANNOT READ RECORDS</b></div>
              <div className="cloud-editor-body cloud-usage-two">
                <div>
                  <h2>Stored sealed</h2>
                  <ul>{(usage.sealedBoundary?.storedForms ?? []).map((item) => <li key={item}>{item}</li>)}</ul>
                </div>
                <div>
                  <h2>Metadata only</h2>
                  <ul>{(usage.sealedBoundary?.metadataOnly ?? []).map((item) => <li key={item}>{item}</li>)}</ul>
                </div>
              </div>
              <p className="cloud-empty">This dashboard can show names, labels, sizes, versions, roles and times. It cannot show record content. Open records locally with your passphrase.</p>
            </section>

            <section className="cloud-panel">
              <div className="card-title"><span>PLAN LIMITS</span><b>NO INACTIVITY PAUSE IN CURRENT CODE</b></div>
              <div className="cloud-editor-body cloud-table-wrap">
                <table className="cloud-table">
                  <thead><tr><th>Plan</th><th>Projects</th><th>Storage</th><th>Team seats</th><th>Project keys</th><th>Price</th><th>Renewal</th></tr></thead>
                  <tbody>
                    <tr><td>Free</td><td>{usage.limits?.free.projectLimit ?? 3}</td><td>{storageLabel(usage.limits?.free.storageLimitBytes ?? 100 * 1024 * 1024)}</td><td>No numeric cap in current code</td><td>No numeric cap in current code</td><td>Free</td><td>None</td></tr>
                    <tr><td>Pro</td><td>{usage.limits?.pro.projectLimit ?? 25}</td><td>{storageLabel(usage.limits?.pro.storageLimitBytes ?? 5 * 1024 * 1024 * 1024)}</td><td>No numeric cap in current code</td><td>No numeric cap in current code</td><td>$5 monthly or ₦7,500 for 30 days</td><td>Dollar renews automatically. Nigeria pass renews by hand.</td></tr>
                  </tbody>
                </table>
                <p className="cloud-empty">A lapsed plan returns to Free limits. Data is not deleted for a billing lapse. Writes past the Free allowance stop until you upgrade or remove sealed data.</p>
              </div>
            </section>

            {usage.payAsYouGo ? (
            <section className="cloud-panel">
              <div className="card-title"><span>PAY AS YOU GO FOR HEAVY BUILDERS</span><b>{usage.payAsYouGo.enabled ? "METERING ON" : "METERING OFF"}</b></div>
              <div className="cloud-editor-body">
                <p className="cloud-empty">Usage is metered plainly before any bill. Estimate this month at approved rates: ${(usage.payAsYouGo.estimateCentsThisMonth / 100).toFixed(2)} ({moneyLabel(usage.payAsYouGo.estimateNgnKoboThisMonth ?? usage.payAsYouGo.estimateCentsThisMonth * 1500, "NGN")} at the explicit policy rate of ₦1,500 per $1). Rates: storage $0.25 (₦375) per GB month, bandwidth $0.15 (₦225) per GB, sync $0.75 (₦1,125) per 100k operations, extra project $1.50 (₦2,250) monthly, branch or preview $0.75 (₦1,125) monthly, snapshot storage $0.25 (₦375) per GB month. Enabling pay as you go turns charging on for this account. Settlement debits only the unpaid part of the estimate, only within your cap, from your preferred USD or NGN balance first.</p>
                <div className="cloud-rows">
                  {Object.entries(usage.payAsYouGo.estimateLinesCents).map(([line, cents]) => (
                    <div className="cloud-row" key={line}><span>{line}</span><b>${(cents / 100).toFixed(2)} · {moneyLabel(usage.payAsYouGo?.estimateLinesNgnKobo?.[line] ?? cents * 1500, "NGN")}</b></div>
                  ))}
                  <div className="cloud-row"><span>Monthly cap</span><b>{usage.payAsYouGo.monthlyCapCents === null ? "No cap set" : `$${(usage.payAsYouGo.monthlyCapCents / 100).toFixed(2)} · ${moneyLabel(usage.payAsYouGo.monthlyCapNgnKobo ?? usage.payAsYouGo.monthlyCapCents * 1500, "NGN")}`}</b></div>
                </div>
                <div className="cloud-actions">
                  <input className="cloud-field" value={paygCap} onChange={(e) => setPaygCap(e.target.value)} placeholder="Cap in dollars, for example 20" aria-label="Monthly cap in dollars" />
                  <button className="cloud-btn accent" type="button" disabled={busy === "payg"} onClick={() => { setBusy("payg"); const cap = paygCap.trim() ? Math.round(Number(paygCap) * 100) : null; void putPayAsYouGo(true, cap).then(async () => { setNotice("Pay as you go charging and cap saved. No charge was made now."); await load() }).catch((err) => setError(errorText(err, "Save failed."))).finally(() => setBusy("")) }}>ENABLE CHARGING WITH CAP</button>
                  <button className="cloud-btn" type="button" disabled={busy === "payg"} onClick={() => { setBusy("payg"); void putPayAsYouGo(false, usage.payAsYouGo?.monthlyCapCents ?? null).then(async () => { setNotice("Pay as you go charging off."); await load() }).catch((err) => setError(errorText(err, "Save failed."))).finally(() => setBusy("")) }}>TURN OFF</button>
                </div>
              </div>
            </section>
            ) : null}

            {wallet ? (
            <section className="cloud-panel">
              <div className="card-title"><span>ACCOUNT BALANCE</span><b>{wallet.chargingEnabled ? "CHARGING ON" : "CHARGING OFF"}</b></div>
              <div className="cloud-editor-body">
                <p className="cloud-empty">{wallet.note} Dollar and naira balances stay separate. Conversion is explicit at ₦1,500 per $1, never silent or market based.</p>
                <div className="cloud-rows">
                  {wallet.balances.map((balance) => (
                    <div className="cloud-row" key={balance.currency}>
                      <span>{balance.currency} balance · reserved {moneyLabel(balance.reservedMinor, balance.currency)}{balance.alerts.length ? ` · ${balance.alerts.join(", ")}` : ""}</span>
                      <b>{moneyLabel(balance.availableMinor, balance.currency)} available</b>
                    </div>
                  ))}
                  <div className="cloud-row"><span>Combined available</span><b>{moneyLabel(wallet.combinedAvailableUsdCents ?? 0, "USD")} · {moneyLabel(wallet.combinedAvailableNgnKobo ?? 0, "NGN")}{wallet.alerts?.length ? ` · ${wallet.alerts.join(", ")}` : ""}</b></div>
                  <div className="cloud-row"><span>Estimate this month</span><b>{moneyLabel(wallet.estimateMinorThisMonth, "USD")} · {moneyLabel(wallet.estimateNgnKoboThisMonth ?? wallet.estimateMinorThisMonth * 1500, "NGN")}</b></div>
                  <div className="cloud-row"><span>Monthly cap</span><b>{wallet.monthlyCapMinor === null ? "No cap set" : `${moneyLabel(wallet.monthlyCapMinor, "USD")} · ${moneyLabel(wallet.monthlyCapNgnKobo ?? wallet.monthlyCapMinor * 1500, "NGN")}`}</b></div>
                  <div className="cloud-row"><span>Settlement currency first</span><b>{wallet.walletCurrency} at ₦1,500 per $1</b></div>
                  <div className="cloud-row"><span>Rates</span><b>Storage $0.25/₦375 per GB · Bandwidth $0.15/₦225 per GB · Sync $0.75/₦1,125 per 100k · Extra project $1.50/₦2,250 · Branch or preview $0.75/₦1,125 · Snapshots $0.25/₦375 per GB</b></div>
                </div>
                <div className="cloud-actions">
                  {wallet.topups.map((topup) => (
                    <button className="cloud-btn" type="button" key={topup.code}
                      disabled={!topup.configured || busy === topup.code}
                      title={topup.configured ? "Top up through Bachs" : "Top up checkout opens after the fixed Bachs products are created and mapped"}
                      onClick={() => { setBusy(topup.code); void createWalletTopup(topup.code).then((result) => { window.location.assign(result.checkoutUrl) }).catch((err) => setError(errorText(err, "Top up could not start."))).finally(() => setBusy("")) }}>
                      TOP UP {moneyLabel(topup.amountMinor, topup.currency)}
                    </button>
                  ))}
                </div>
                <div className="cloud-actions">
                  {(["USD", "NGN"] as const).map((currency) => (
                    <button className={wallet.walletCurrency === currency ? "cloud-btn accent" : "cloud-btn"} type="button" key={currency}
                      disabled={busy === "walletCurrency"}
                      onClick={() => { setBusy("walletCurrency"); void putWalletSettings({ walletCurrency: currency }).then(async () => { setNotice(`${currency} balance settles first at ₦1,500 per $1. No charge was made now.`); await load() }).catch((err) => setError(errorText(err, "Save failed."))).finally(() => setBusy("")) }}>
                      SETTLE {currency} FIRST
                    </button>
                  ))}
                </div>
                <div className="cloud-actions">
                  <input className="cloud-field" value={lowBalance} onChange={(e) => setLowBalance(e.target.value)} placeholder="Low balance alert in dollars, for example 5" aria-label="Low balance alert in dollars" />
                  <button className="cloud-btn accent" type="button" disabled={busy === "walletSettings"}
                    onClick={() => { setBusy("walletSettings"); const threshold = lowBalance.trim() ? Math.round(Number(lowBalance) * 100) : 0; void putWalletSettings({ lowBalanceThresholdMinor: threshold, autoPauseOverage: true }).then(async () => { setNotice("Wallet alert saved. Overage pauses at zero balance or cap. Reads, export and delete stay open."); await load() }).catch((err) => setError(errorText(err, "Save failed."))).finally(() => setBusy("")) }}>
                    SAVE LOW BALANCE ALERT
                  </button>
                </div>
                <h2>Ledger</h2>
                {ledger.length ? (
                  <div className="cloud-rows">
                    {ledger.slice(0, 20).map((entry) => (
                      <div className="cloud-row" key={entry.id}>
                        <span>{entry.kind} · {formatApiDate(entry.createdAt)}</span>
                        <b>{moneyLabel(entry.amountMinor, entry.currency)}{entry.balanceAfterMinor !== null ? ` · balance ${moneyLabel(entry.balanceAfterMinor, entry.currency)}` : ""}</b>
                      </div>
                    ))}
                  </div>
                ) : <p className="cloud-empty">No ledger entries yet. Top ups, usage debits, refunds and reversals will stand here and never be edited.</p>}
                <h2>Invoices</h2>
                {invoices.length ? (
                  <div className="cloud-rows">
                    {invoices.slice(0, 12).map((invoice) => (
                      <div className="cloud-row" key={invoice.id}>
                        <span>{invoice.periodKey} · {invoice.status}{invoice.receiptReference ? ` · receipt ${invoice.receiptReference}` : ""}</span>
                        <b>{moneyLabel(invoice.totalMinor, invoice.currency)}{invoice.currency === "USD" ? ` · ${moneyLabel(invoice.totalNgnKobo ?? invoice.totalMinor * 1500, "NGN")}` : ""}</b>
                      </div>
                    ))}
                  </div>
                ) : <p className="cloud-empty">No invoices yet. A monthly invoice builds from metered usage lines before any debit.</p>}
              </div>
            </section>
            ) : null}

            <section className="cloud-panel">
              <div className="card-title"><span>OFFLINE FIRST</span><b>LOCAL FILE KEEPS WORKING</b></div>
              <div className="cloud-editor-body">
                <p className="cloud-empty">Your local .rizz file opens with no network. Browser writes can seal first, wait in an offline queue, then flush in order when network returns. Queue storage holds ciphertext and routing labels only.</p>
                <pre className="cloud-code">{`await client.put("notes", "one", value, { queueWhenOffline: true })\nwindow.addEventListener("online", () => client.flushQueue())`}</pre>
              </div>
            </section>

            <section className="cloud-panel">
              <div className="card-title"><span>AGENT ACCESS</span><b>READ ONLY MCP</b></div>
              <div className="cloud-editor-body">
                <p className="cloud-empty">Coding agents can read usage, project metadata, collection counts, key metadata, billing status and plan limits. Write tools are refused. Plain keys and record content never return.</p>
                <pre className="cloud-code">{MCP_PROMPT}</pre>
                <div className="cloud-actions"><button className="cloud-btn accent" type="button" onClick={() => void copyPrompt()}>COPY AGENT PROMPT</button></div>
              </div>
            </section>

            <section className="cloud-panel">
              <div className="card-title"><span>EXPORT AND DELETE</span><b>NO LOCK IN</b></div>
              <div className="cloud-editor-body cloud-editor-form">
                <label className="cloud-field"><span>PROJECT</span>
                  <select value={project?.id ?? ""} onChange={(event) => { setProjectId(event.target.value); setConfirmName("") }}>
                    {projects.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.role ?? "member"})</option>)}
                  </select>
                </label>
                <p className="cloud-empty">Export gives one sealed bundle with the encrypted project file, sealed records, sealed objects, sealed change packs, members, key metadata, app user metadata and rules. Large projects can stream the full sealed export as NDJSON without the one bundle cap.</p>
                <div className="cloud-actions">
                  <button className="cloud-btn accent" type="button" disabled={!project || project.role !== "owner" || busy === "export"} onClick={() => void runExport()}>DOWNLOAD SEALED EXPORT</button>
                  <button className="cloud-btn" type="button" disabled={!project || project.role !== "owner" || busy === "streamExport"} onClick={() => void runStreamExport()}>STREAM LARGE EXPORT</button>
                  <button className="cloud-btn" type="button" onClick={() => window.location.assign("/cloud/data")}>DOWNLOAD .RIZZ FILE</button>
                </div>
                <label className="cloud-field"><span>TYPE PROJECT NAME TO DELETE</span>
                  <input value={confirmName} onChange={(event) => setConfirmName(event.target.value)} placeholder={project?.name ?? "Project name"} />
                </label>
                <p className="cloud-empty">Project delete removes cloud records, objects, packs, keys, app users, members and the encrypted project file. Local files and exports on your devices remain yours.</p>
                <div className="cloud-actions">
                  <button className="cloud-btn danger" type="button" disabled={!project || project.role !== "owner" || confirmName !== project.name || busy === "deleteProject"} onClick={() => void runDeleteProject()}>DELETE PROJECT</button>
                </div>
              </div>
            </section>

            <section className="cloud-panel">
              <div className="card-title"><span>DELETE ACCOUNT</span><b>FINAL STEP</b></div>
              <div className="cloud-editor-body cloud-editor-form">
                <p className="cloud-empty">Export first. Account delete removes owned cloud projects, keys, sessions and account data. Cancel any active dollar subscription in Bachs. Local files remain yours.</p>
                <label className="cloud-field"><span>ACCOUNT EMAIL</span><input value={confirmEmail} onChange={(event) => setConfirmEmail(event.target.value)} autoComplete="email" /></label>
                <label className="cloud-field"><span>PASSWORD</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" /></label>
                <div className="cloud-actions">
                  <button className="cloud-btn danger" type="button" disabled={!confirmEmail || !password || busy === "deleteAccount"} onClick={() => void runDeleteAccount()}>DELETE ACCOUNT</button>
                </div>
              </div>
            </section>
          </>
        ) : null}
      </div>
    </main>
  )
}
