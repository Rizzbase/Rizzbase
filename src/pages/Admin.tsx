import { useCallback, useEffect, useMemo, useState } from "react"
import type { PageProps } from "../types"
import { Logo, ThemeToggle } from "../components/ui"
import {
  CloudApiError, getAdminOverview, getStoredCloudEmail, getStoredCloudKey,
  listAdminAudit, listAdminProjects, listAdminUsers, listApplications,
  logout, reviewApplication,
  type AdminAuditEvent, type AdminOverview, type AdminProject,
  type AdminUser, type EarlyAccessApplication,
} from "../cloud-api"

// Admin portal (/admin). Unlisted, no public link. The API only answers
// for admin accounts. Counts, sizes and routing facts only: the API
// never sends password hashes, key hashes or file bytes to this page.
type Tab = "overview" | "applicants" | "users" | "projects" | "usage" | "audit"
const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "applicants", label: "Applicants" },
  { id: "users", label: "Users" },
  { id: "projects", label: "Projects" },
  { id: "usage", label: "Usage" },
  { id: "audit", label: "Audit" },
]

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function formatDate(value: string | null): string {
  if (!value) return "never"
  const date = new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

export default function Admin({ theme, toggle, go }: PageProps) {
  const [tab, setTab] = useState<Tab>("overview")
  const [overview, setOverview] = useState<AdminOverview | null>(null)
  const [apps, setApps] = useState<EarlyAccessApplication[]>([])
  const [users, setUsers] = useState<AdminUser[]>([])
  const [projects, setProjects] = useState<AdminProject[]>([])
  const [events, setEvents] = useState<AdminAuditEvent[]>([])
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState("")
  const [query, setQuery] = useState("")

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [o, a, u, p, e] = await Promise.all([
        getAdminOverview(), listApplications(), listAdminUsers(),
        listAdminProjects(), listAdminAudit(),
      ])
      setOverview(o); setApps(a); setUsers(u); setProjects(p); setEvents(e)
      setError("")
    } catch (err) {
      setError(err instanceof CloudApiError ? err.message : "Could not load the admin portal.")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!getStoredCloudKey()) {
      window.location.assign("/login")
      return
    }
    void load()
  }, [load])

  const review = async (id: string, status: "approved" | "rejected") => {
    setBusy(id)
    try {
      const updated = await reviewApplication(id, status)
      setApps((rows) => rows.map((r) => (r.id === id ? updated : r)))
      setOverview((o) => o ? {
        ...o,
        applications: {
          ...o.applications,
          pending: Math.max(0, o.applications.pending - 1),
          [status]: o.applications[status] + 1,
        },
      } : o)
      void listAdminAudit().then(setEvents).catch(() => {})
    } catch (err) {
      setError(err instanceof CloudApiError ? err.message : "Review failed.")
    } finally {
      setBusy("")
    }
  }

  const needle = query.trim().toLowerCase()
  const shownApps = useMemo(() => apps.filter((a) => !needle ||
    [a.name, a.email, a.company ?? "", a.github ?? "", a.status]
      .join(" ").toLowerCase().includes(needle)), [apps, needle])
  const shownUsers = useMemo(() =>
    users.filter((u) => !needle || u.email.toLowerCase().includes(needle)),
    [users, needle])
  const shownProjects = useMemo(() => projects.filter((p) => !needle ||
    `${p.name} ${p.ownerEmail}`.toLowerCase().includes(needle)), [projects, needle])
  const topUsers = useMemo(() =>
    [...users].sort((a, b) => b.storageBytes - a.storageBytes).slice(0, 10), [users])
  const topProjects = useMemo(() => [...projects]
    .sort((a, b) => b.sizeBytes + b.objectBytes - (a.sizeBytes + a.objectBytes))
    .slice(0, 10), [projects])

  const stats: [string, string][] = overview ? [
    ["Users", String(overview.users)],
    ["Verified", String(overview.verifiedUsers)],
    ["Projects", String(overview.projects)],
    ["Members", String(overview.members)],
    ["Pending applicants", String(overview.applications.pending)],
    ["Approved", String(overview.applications.approved)],
    ["Rejected", String(overview.applications.rejected)],
    ["Storage", formatBytes(overview.usage.storageBytes)],
    ["Objects", String(overview.usage.objects)],
    ["Change packs", String(overview.usage.packs)],
    ["Active keys", String(overview.activeKeys)],
    ["Active sessions", String(overview.activeSessions)],
  ] : []

  return (
    <main className="cloud-page admin-page">
      <header className="cloud-topbar">
        <Logo onClick={() => go("home")} onDark={theme === "dark"} />
        <div className="cloud-topbar-actions">
          <span className="cloud-email">{getStoredCloudEmail() ?? ""}</span>
          <button className="cloud-nav-btn" type="button" onClick={() => void load()}>Refresh</button>
          <button className="cloud-nav-btn" type="button" onClick={() => void logout()}>Log out</button>
          <ThemeToggle theme={theme} toggle={toggle} />
        </div>
      </header>

      <div className="cloud-wrap admin-wrap">
        <div className="cloud-heading">
          <span className="cloud-kicker">RIZZBASE ADMIN</span>
          <h1>Admin <span>portal</span></h1>
          <p>Applicants, users, projects, usage and audit for Rizzbase Cloud. Nothing here can read a project file: the server holds ciphertext only.</p>
        </div>

        {error ? <p className="cloud-error" role="alert">{error}</p> : null}
        {loading ? <p className="cloud-empty">Loading the portal…</p> : null}

        <nav className="admin-tabs" aria-label="Admin sections">
          {TABS.map((t) => (
            <button key={t.id} type="button"
              className={tab === t.id ? "cloud-btn accent" : "cloud-btn"}
              aria-pressed={tab === t.id} onClick={() => setTab(t.id)}>
              {t.label}
              {t.id === "applicants" && overview && overview.applications.pending > 0
                ? ` (${overview.applications.pending})` : ""}
            </button>
          ))}
        </nav>

        {tab === "applicants" || tab === "users" || tab === "projects" ? (
          <label className="admin-search">
            <span>SEARCH</span>
            <input value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="Name, email or project" />
          </label>
        ) : null}

        {tab === "overview" && overview ? (
          <section className="admin-stats" aria-label="Totals">
            {stats.map(([label, value]) => (
              <div className="cloud-meter admin-stat" key={label}>
                <span>{label}</span><b>{value}</b>
              </div>
            ))}
          </section>
        ) : null}

        {tab === "applicants" ? (
          <section className="cloud-panel">
            <div className="card-title">Early access applicants <b>{shownApps.length}</b></div>
            {shownApps.length === 0 && !loading ? <p className="cloud-empty">No applications match.</p> : null}
            {shownApps.map((a) => (
              <article className="cloud-project admin-row" key={a.id}>
                <div className="cloud-project-main">
                  <b>{a.name}</b> <span className="cloud-status">{a.status}</span>
                  <span>{a.email}{a.company ? ` · ${a.company}` : ""}{a.github ? ` · ${a.github}` : ""}</span>
                  <span><b>Building:</b> {a.useCase}</span>
                  <span><b>Why:</b> {a.reason}</span>
                  <span>Applied {formatDate(a.createdAt)}{a.reviewedAt ? ` · reviewed ${formatDate(a.reviewedAt)}` : ""}</span>
                </div>
                {a.status === "pending" ? (
                  <div className="cloud-project-actions">
                    <button type="button" className="cloud-btn accent" disabled={busy === a.id}
                      onClick={() => void review(a.id, "approved")}>Approve</button>
                    <button type="button" className="cloud-btn danger" disabled={busy === a.id}
                      onClick={() => void review(a.id, "rejected")}>Reject</button>
                  </div>
                ) : null}
              </article>
            ))}
          </section>
        ) : null}

        {tab === "users" ? (
          <section className="cloud-panel">
            <div className="card-title">Users <b>{shownUsers.length}</b></div>
            {shownUsers.length === 0 && !loading ? <p className="cloud-empty">No users match.</p> : null}
            {shownUsers.map((u) => (
              <article className="cloud-project admin-row" key={u.id}>
                <div className="cloud-project-main">
                  <b>{u.email}</b>{" "}
                  <span className="cloud-status">{u.emailVerified ? "verified" : "unverified"}</span>
                  <span>{u.projectCount} projects · {formatBytes(u.storageBytes)} · {u.activeKeys} active keys</span>
                  <span>Joined {formatDate(u.createdAt)} · key last used {formatDate(u.lastKeyUsedAt)}</span>
                </div>
              </article>
            ))}
          </section>
        ) : null}

        {tab === "projects" ? (
          <section className="cloud-panel">
            <div className="card-title">Projects <b>{shownProjects.length}</b></div>
            {shownProjects.length === 0 && !loading ? <p className="cloud-empty">No projects match.</p> : null}
            {shownProjects.map((p) => (
              <article className="cloud-project admin-row" key={p.id}>
                <div className="cloud-project-main">
                  <b>{p.name}</b> <span className="cloud-status">v{p.version}</span>
                  <span>Owner {p.ownerEmail}</span>
                  <span>{formatBytes(p.sizeBytes)} file · {p.objectCount} objects ({formatBytes(p.objectBytes)}) · {p.packCount} packs · {p.memberCount} members</span>
                  <span>Updated {formatDate(p.updatedAt)}</span>
                </div>
              </article>
            ))}
          </section>
        ) : null}

        {tab === "usage" && overview ? (
          <>
            <section className="admin-stats" aria-label="Usage totals">
              {([
                ["Quota storage", formatBytes(overview.usage.storageBytes)],
                ["Project files", formatBytes(overview.usage.projectBytes)],
                ["Storage objects", `${overview.usage.objects} · ${formatBytes(overview.usage.objectBytes)}`],
                ["Change packs", `${overview.usage.packs} · ${formatBytes(overview.usage.packBytes)}`],
              ] as [string, string][]).map(([label, value]) => (
                <div className="cloud-meter admin-stat" key={label}>
                  <span>{label}</span><b>{value}</b>
                </div>
              ))}
            </section>
            <section className="cloud-panel">
              <div className="card-title">Heaviest users</div>
              {topUsers.map((u) => (
                <article className="cloud-project admin-row" key={u.id}>
                  <div className="cloud-project-main">
                    <b>{u.email}</b>
                    <span>{formatBytes(u.storageBytes)} across {u.projectCount} projects</span>
                  </div>
                </article>
              ))}
            </section>
            <section className="cloud-panel">
              <div className="card-title">Heaviest projects</div>
              {topProjects.map((p) => (
                <article className="cloud-project admin-row" key={p.id}>
                  <div className="cloud-project-main">
                    <b>{p.name}</b>
                    <span>{formatBytes(p.sizeBytes + p.objectBytes)} · owner {p.ownerEmail}</span>
                  </div>
                </article>
              ))}
            </section>
          </>
        ) : null}

        {tab === "audit" ? (
          <section className="cloud-panel">
            <div className="card-title">Audit log <b>{events.length}</b></div>
            {events.length === 0 && !loading ? <p className="cloud-empty">No audit events yet.</p> : null}
            {events.map((e) => (
              <article className="cloud-project admin-row" key={e.id}>
                <div className="cloud-project-main">
                  <b>{e.action}</b>
                  <span>
                    {e.actorEmail ?? "unknown actor"}
                    {e.targetEmail ? ` → ${e.targetEmail}` : ""}
                    {e.projectName ? ` · ${e.projectName}` : ""}
                    {e.detail ? ` · ${e.detail}` : ""}
                  </span>
                  <span>{formatDate(e.createdAt)}</span>
                </div>
              </article>
            ))}
          </section>
        ) : null}
      </div>
    </main>
  )
}
