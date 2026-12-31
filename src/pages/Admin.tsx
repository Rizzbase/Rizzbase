import { Feedback, PopNumber } from "../components/Micro"
import { useCallback, useEffect, useMemo, useState } from "react"
import type { PageProps } from "../types"
import { CloudTopbar } from "../components/CloudTopbar"
import {
  CloudApiError, changePassword, createAdminInvite, getAdminOverview,
  getMe, getStoredCloudEmail, getStoredCloudKey, listAdminAudit,
  listAdminProjects, listAdminUsers, listAdmins, listApplications,
  logout, removeAdminMember, reviewApplication, revokeAdminInvite,
  type AdminAuditEvent, type AdminInviteRow, type AdminMemberRow,
  type AdminOverview, type AdminProject, type AdminRole, type AdminUser,
  type CreatedAdminInvite, type EarlyAccessApplication,
} from "../cloud-api"

// Admin portal (/admin). Unlisted, no public link. The API only answers
// for admin accounts. Counts, sizes and routing facts only: the API
// never sends password hashes, key hashes or file bytes to this page.
type Tab = "overview" | "applicants" | "users" | "projects" | "usage" | "audit" | "admins"
const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "applicants", label: "Applicants" },
  { id: "users", label: "Users" },
  { id: "projects", label: "Projects" },
  { id: "usage", label: "Usage" },
  { id: "audit", label: "Audit" },
  { id: "admins", label: "Admins" },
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
  const [denied, setDenied] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState("")
  const [query, setQuery] = useState("")
  const [mustChange, setMustChange] = useState(false)
  const [currentPassword, setCurrentPassword] = useState("")
  const [newPassword, setNewPassword] = useState("")
  const [superAdmins, setSuperAdmins] = useState<{ email: string; role: AdminRole }[]>([])
  const [members, setMembers] = useState<AdminMemberRow[]>([])
  const [invites, setInvites] = useState<AdminInviteRow[]>([])
  const [inviteEmail, setInviteEmail] = useState("")
  const [inviteRole, setInviteRole] = useState<"admin" | "moderator">("moderator")
  const [createdInvite, setCreatedInvite] = useState<CreatedAdminInvite | null>(null)
  const [reviewNotice, setReviewNotice] = useState("")

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const me = await getMe()
      if (me.mustChangePassword) {
        setMustChange(true)
        setError("")
        return
      }
      setMustChange(false)
      const [o, a, u, p, e] = await Promise.all([
        getAdminOverview(), listApplications(), listAdminUsers(),
        listAdminProjects(), listAdminAudit(),
      ])
      setOverview(o); setApps(a); setUsers(u); setProjects(p); setEvents(e)
      if (o.callerRole === "super_admin") {
        const admins = await listAdmins()
        setSuperAdmins(admins.superAdmins)
        setMembers(admins.members)
        setInvites(admins.invites)
      }
      setError("")
      setDenied(false)
    } catch (err) {
      // A refused account sees a plain Access denied screen. No tabs,
      // no portal chrome, nothing to poke at.
      if (err instanceof CloudApiError && err.status === 403 && err.code === "FORBIDDEN") {
        setDenied(true)
        setError("")
      } else {
        setError(err instanceof CloudApiError ? err.message : "Could not load the admin portal.")
      }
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
    if (status === "rejected" && !window.confirm("Reject this application? The applicant will not get access.")) return
    setBusy(id)
    try {
      const result = await reviewApplication(id, status)
      const updated = result.application
      setApps((rows) => rows.map((r) => (r.id === id ? updated : r)))
      setReviewNotice(
        status === "approved" && result.temporaryPassword
          ? `${result.emailSent ? "Approval emailed. " : "Email did not leave. "}` +
            `Temporary password for ${updated.email}, shown once: ${result.temporaryPassword}`
          : status === "approved"
            ? `Approved ${updated.email}. They sign in with their existing password.`
            : "",
      )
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

  const submitPasswordChange = async () => {
    setBusy("password")
    try {
      await changePassword(currentPassword, newPassword)
      setCurrentPassword(""); setNewPassword("")
      await load()
    } catch (err) {
      setError(err instanceof CloudApiError ? err.message : "Password change failed.")
    } finally { setBusy("") }
  }

  const submitInvite = async () => {
    setBusy("invite")
    try {
      const invite = await createAdminInvite(inviteEmail, inviteRole)
      setCreatedInvite(invite)
      setInviteEmail("")
      const admins = await listAdmins()
      setMembers(admins.members); setInvites(admins.invites)
    } catch (err) {
      setError(err instanceof CloudApiError ? err.message : "Invite failed.")
    } finally { setBusy("") }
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

  if (denied) {
    return (
      <main className="cloud-page admin-page">
        <CloudTopbar
          theme={theme}
          toggle={toggle}
          go={go}
          email={getStoredCloudEmail() ?? ""}
          items={[{ label: "Log out", onClick: () => void logout() }]}
        />
        <div className="cloud-wrap admin-wrap">
          <div className="cloud-heading">
            <h1>Access <span>denied</span></h1>
            <p>This account is not an admin. Sign in with an admin account to open the portal.</p>
            <div className="cloud-actions">
              <button className="cloud-btn accent" type="button" onClick={() => window.location.assign("/cloud")}>OPEN DASHBOARD</button>
              <button className="cloud-btn" type="button" onClick={() => void logout()}>LOG OUT AND SWITCH ACCOUNT</button>
            </div>
          </div>
        </div>
      </main>
    )
  }

  return (
    <main className="cloud-page admin-page">
      <CloudTopbar
        theme={theme}
        toggle={toggle}
        go={go}
        email={getStoredCloudEmail() ?? ""}
        items={[
          { label: "Refresh", onClick: () => void load() },
          { label: "Log out", onClick: () => void logout() },
        ]}
      />

      <div className="cloud-wrap admin-wrap">
        <div className="cloud-heading">
          <span className="cloud-kicker">RIZZBASE ADMIN</span>
          <h1>Admin <span>portal</span></h1>
          <p>Applicants, users, projects, usage and audit for Rizzbase Cloud. Nothing here can read a project file: the server holds ciphertext only.</p>
        </div>

        <Feedback message={error} kind="error" />
        {error ? (
          <button className="cloud-btn" type="button" onClick={() => void load()}>TRY AGAIN</button>
        ) : null}
        <Feedback message={reviewNotice} kind="notice" />
        {reviewNotice ? (
          <div className="cloud-actions">
            <button className="cloud-btn" type="button" onClick={() => { void navigator.clipboard?.writeText(reviewNotice) }}>COPY NOTICE</button>
            <button className="cloud-btn" type="button" onClick={() => setReviewNotice("")}>DISMISS</button>
          </div>
        ) : null}
        {loading ? <p className="cloud-empty">Loading the portal…</p> : null}

        {overview || mustChange ? (
        <nav className="admin-tabs" aria-label="Admin sections">
          {TABS.filter((t) => t.id !== "admins" || overview?.callerRole === "super_admin").map((t) => (
            <button key={t.id} type="button"
              className={tab === t.id ? "cloud-btn accent" : "cloud-btn"}
              aria-pressed={tab === t.id} onClick={() => setTab(t.id)}>
              {t.label}
              {t.id === "applicants" && overview && overview.applications.pending > 0
                ? ` (${overview.applications.pending})` : ""}
            </button>
          ))}
        </nav>
        ) : null}

        {tab === "applicants" || tab === "users" || tab === "projects" ? (
          <label className="admin-search">
            <span>SEARCH</span>
            <input value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="Name, email or project" />
            {query ? (
              <button className="cloud-btn" type="button" onClick={() => setQuery("")}>CLEAR SEARCH</button>
            ) : null}
          </label>
        ) : null}

        {tab === "overview" && overview && !mustChange ? (
          <section className="admin-stats" aria-label="Totals">
            {stats.map(([label, value]) => (
              <div className="cloud-meter admin-stat" key={label}>
                <span>{label}</span><b><PopNumber value={value} /></b>
              </div>
            ))}
          </section>
        ) : null}

        {tab === "applicants" && !mustChange ? (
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
                {a.status === "pending" && overview?.callerRole !== "moderator" ? (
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

        {tab === "users" && !mustChange ? (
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

        {tab === "projects" && !mustChange ? (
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

        {tab === "usage" && overview && !mustChange ? (
          <>
            <section className="admin-stats" aria-label="Usage totals">
              {([
                ["Quota storage", formatBytes(overview.usage.storageBytes)],
                ["Project files", formatBytes(overview.usage.projectBytes)],
                ["Storage objects", `${overview.usage.objects} · ${formatBytes(overview.usage.objectBytes)}`],
                ["Change packs", `${overview.usage.packs} · ${formatBytes(overview.usage.packBytes)}`],
              ] as [string, string][]).map(([label, value]) => (
                <div className="cloud-meter admin-stat" key={label}>
                  <span>{label}</span><b><PopNumber value={value} /></b>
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


        {mustChange ? (
          <section className="cloud-panel">
            <div className="card-title">Set your password</div>
            <p className="cloud-empty">
              Your temporary password stops here. Set your own password to open the portal.
            </p>
            <label className="admin-search">
              <span>TEMPORARY PASSWORD</span>
              <input type="password" value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)} autoComplete="current-password" />
            </label>
            <label className="admin-search">
              <span>NEW PASSWORD</span>
              <input type="password" value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" />
            </label>
            <div className="cloud-project-actions">
              <button type="button" className="cloud-btn accent" disabled={busy === "password"}
                onClick={() => void submitPasswordChange()}>
                Set password and open portal
              </button>
            </div>
          </section>
        ) : null}

        {tab === "audit" && !mustChange ? (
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

        {tab === "admins" && !mustChange && overview?.callerRole === "super_admin" ? (
          <>
            <section className="cloud-panel">
              <div className="card-title">Invite an admin or moderator</div>
              <p className="cloud-empty">
                The invite link and temporary password die in 48 hours. A new
                account must change the temporary password at first sign in.
                Moderators read only. Admins also approve applicants. Only
                super admin manages admins.
              </p>
              <label className="admin-search">
                <span>EMAIL</span>
                <input type="email" value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)} placeholder="name@example.com" />
              </label>
              <label className="admin-search">
                <span>ROLE</span>
                <select value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as "admin" | "moderator")}>
                  <option value="moderator">Moderator, read only</option>
                  <option value="admin">Admin, can approve applicants</option>
                </select>
              </label>
              <div className="cloud-project-actions">
                <button type="button" className="cloud-btn accent"
                  disabled={busy === "invite" || !inviteEmail}
                  onClick={() => void submitInvite()}>
                  Create invite
                </button>
              </div>
              {createdInvite ? (
                <div className="cloud-key-box">
                  <p className="cloud-empty">
                    {createdInvite.emailSent ? "Invite emailed. " : "Email did not leave. "}
                    Share these once, they will not show again:
                  </p>
                  <code>{createdInvite.inviteLink}</code>
                  <code>Temporary password: {createdInvite.temporaryPassword}</code>
                </div>
              ) : null}
            </section>
            <section className="cloud-panel">
              <div className="card-title">Admins</div>
              {superAdmins.map((a) => (
                <article className="cloud-project admin-row" key={a.email}>
                  <div className="cloud-project-main">
                    <b>{a.email}</b> <span className="cloud-status">super admin</span>
                  </div>
                </article>
              ))}
              {members.map((m) => (
                <article className="cloud-project admin-row" key={m.userId}>
                  <div className="cloud-project-main">
                    <b>{m.email}</b> <span className="cloud-status">{m.role}</span>
                    <span>Since {formatDate(m.createdAt)}</span>
                  </div>
                  <div className="cloud-project-actions">
                    <button type="button" className="cloud-btn danger"
                      onClick={() => { if (window.confirm("Remove this admin? They will lose portal access at once.")) void removeAdminMember(m.userId).then(load) }}>
                      Remove
                    </button>
                  </div>
                </article>
              ))}
              {invites.map((i) => (
                <article className="cloud-project admin-row" key={i.id}>
                  <div className="cloud-project-main">
                    <b>{i.email}</b> <span className="cloud-status">invite pending · {i.role}</span>
                    <span>Expires {formatDate(i.expiresAt)}</span>
                  </div>
                  <div className="cloud-project-actions">
                    <button type="button" className="cloud-btn danger"
                      onClick={() => { if (window.confirm("Revoke this invite? The link and temporary password will stop working.")) void revokeAdminInvite(i.id).then(load) }}>
                      Revoke invite
                    </button>
                  </div>
                </article>
              ))}
            </section>
          </>
        ) : null}

      </div>
    </main>
  )
}
