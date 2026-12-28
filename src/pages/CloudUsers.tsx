import { Feedback } from "../components/Micro"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { FormEvent } from "react"
import type { PageProps } from "../types"
import { CloudTopbar, cloudNavItems } from "../components/CloudTopbar"
import { LiquidLoader } from "../components/GlassLoaders"
import {
  CloudApiError, deleteAppUser, disableAppUser, enableAppUser,
  exportAppUsersCsv, getProjectHealth, getStoredCloudEmail,
  getStoredCloudKey, listAppUserAuthEvents, listAppUsersPage,
  listProjects, revokeAppUserSessions, updateAppUser,
} from "../cloud-api"
import type {
  CloudAppUser, CloudAppUserAuthEvent, CloudAppUserPage,
  CloudProject, CloudProjectHealth,
} from "../cloud-api"
import { formatApiDate, formatBytes } from "./Cloud"
import "./cloud-users.css"

const PAGE_SIZE = 25
const STATUS_OPTIONS = ["active", "disabled", "invited"]
const PROVIDER_OPTIONS = ["email", "google", "github", "apple", "anonymous", "supabase", "firebase", "generic"]
const ROLE_OPTIONS = ["user", "admin", "moderator", "support"]

function errText(err: unknown, fallback: string): string {
  return err instanceof CloudApiError ? err.message : fallback
}

function pretty(value: string | null | undefined): string {
  if (!value) return "Not set"
  const text = value.replace(/[._]+/g, " ").trim()
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "Not set"
}

function userLabel(user: CloudAppUser): string {
  return user.displayName || user.email || (user.isAnonymous ? "Anonymous user" : user.id)
}

function initials(user: CloudAppUser): string {
  const label = user.displayName || user.email || "A"
  const parts = label.replace(/@.*$/, "").split(/[\s._]+/).filter(Boolean)
  const letters = parts.slice(0, 2).map((part) => part.charAt(0)).join("")
  return (letters || "A").toUpperCase()
}

interface Filters {
  q: string
  status: string
  provider: string
  role: string
}

const EMPTY_FILTERS: Filters = { q: "", status: "", provider: "", role: "" }

export default function CloudUsers({ theme, toggle, go }: PageProps) {
  const [projects, setProjects] = useState<CloudProject[]>([])
  const [projectId, setProjectId] = useState("")
  const [page, setPage] = useState<CloudAppUserPage | null>(null)
  const [health, setHealth] = useState<CloudProjectHealth | null>(null)
  const [healthError, setHealthError] = useState("")
  const [events, setEvents] = useState<CloudAppUserAuthEvent[]>([])
  const [draftQ, setDraftQ] = useState("")
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS)
  const [offset, setOffset] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingUsers, setLoadingUsers] = useState(false)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [editingId, setEditingId] = useState("")
  const [editName, setEditName] = useState("")
  const [editRole, setEditRole] = useState("user")
  const requestRef = useRef(0)
  const sideRef = useRef(0)

  const ownerProjects = useMemo(
    () => projects.filter((project) => project.role === "owner"),
    [projects],
  )
  const project = ownerProjects.find((item) => item.id === projectId) ?? null
  const summary = page?.summary ?? health?.users ?? null
  const filtersActive = Boolean(filters.q || filters.status || filters.provider || filters.role)

  const loadUsers = useCallback(async () => {
    if (!projectId) return
    const ticket = ++requestRef.current
    setLoadingUsers(true)
    try {
      const result = await listAppUsersPage(projectId, {
        ...filters, limit: PAGE_SIZE, offset,
      })
      if (ticket !== requestRef.current) return
      if (result.total > 0 && offset >= result.total) {
        setOffset(Math.max(0, result.total - PAGE_SIZE))
        return
      }
      setPage(result)
      setError("")
    } catch (err) {
      if (ticket !== requestRef.current) return
      setError(errText(err, "Users could not load. Try again."))
    } finally {
      if (ticket === requestRef.current) setLoadingUsers(false)
    }
  }, [projectId, filters, offset])

  const loadSide = useCallback(async () => {
    if (!projectId) return
    const ticket = ++sideRef.current
    const [healthResult, eventsResult] = await Promise.all([
      getProjectHealth(projectId).catch((err: unknown) => {
        if (ticket === sideRef.current) {
          setHealthError(errText(err, "Project health could not load."))
        }
        return null
      }),
      listAppUserAuthEvents(projectId, 50).catch(() => null),
    ])
    if (ticket !== sideRef.current) return
    if (healthResult) {
      setHealth(healthResult)
      setHealthError("")
    }
    setEvents(eventsResult ?? healthResult?.authEvents ?? [])
  }, [projectId])

  useEffect(() => {
    if (!getStoredCloudKey()) { window.location.assign("/login"); return }
    void listProjects()
      .then((result) => {
        setProjects(result)
        const wanted = new URLSearchParams(window.location.search).get("project") ?? ""
        const owners = result.filter((item) => item.role === "owner")
        const chosen = owners.find((item) => item.id === wanted) ?? owners[0]
        if (chosen) setProjectId(chosen.id)
      })
      .catch((err) => setError(errText(err, "Projects could not load. Try again.")))
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => { void loadUsers() }, [loadUsers])
  useEffect(() => { void loadSide() }, [loadSide])

  const pickProject = (next: string) => {
    setProjectId(next)
    setPage(null)
    setHealth(null)
    setEvents([])
    setOffset(0)
    setEditingId("")
    setNotice("")
  }

  const applyFilter = (patch: Partial<Filters>) => {
    setFilters((current) => ({ ...current, ...patch }))
    setOffset(0)
  }

  const search = (event: FormEvent) => {
    event.preventDefault()
    applyFilter({ q: draftQ.trim() })
  }

  const clearFilters = () => {
    setDraftQ("")
    setFilters(EMPTY_FILTERS)
    setOffset(0)
  }

  const refreshAll = async () => {
    await Promise.all([loadUsers(), loadSide()])
  }

  const runAction = async (
    user: CloudAppUser,
    action: () => Promise<void>,
    done: string,
    fallback: string,
  ) => {
    if (!project) return
    setBusy(user.id); setError(""); setNotice("")
    try {
      await action()
      setNotice(done)
      await refreshAll()
    } catch (err) {
      setError(errText(err, fallback))
    } finally {
      setBusy("")
    }
  }

  const startEdit = (user: CloudAppUser) => {
    setEditingId(user.id)
    setEditName(user.displayName ?? "")
    setEditRole(user.role || "user")
  }

  const saveEdit = async (user: CloudAppUser) => {
    if (!project) return
    setBusy(user.id); setError(""); setNotice("")
    try {
      const updated = await updateAppUser(project.id, user.id, {
        displayName: editName.trim() ? editName.trim() : null,
        role: editRole,
      })
      setPage((current) => current ? {
        ...current,
        users: current.users.map((item) =>
          item.id === user.id ? { ...item, ...updated } : item),
      } : current)
      setEditingId("")
      setNotice("User saved.")
      await loadSide()
    } catch (err) {
      setError(errText(err, "That user could not be saved."))
    } finally {
      setBusy("")
    }
  }

  const exportCsv = async () => {
    if (!project) return
    setBusy("export"); setError(""); setNotice("")
    try {
      const blob = await exportAppUsersCsv(project.id, filters)
      const url = URL.createObjectURL(blob)
      const link = document.createElement("a")
      link.href = url
      link.download = `${project.name.replace(/[^\w ]+/g, "").trim() || "project"} users.csv`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      setNotice("Export downloaded. The export was recorded in the audit log.")
      await loadSide()
    } catch (err) {
      setError(errText(err, "The export could not be created. Try again."))
    } finally {
      setBusy("")
    }
  }

  const total = page?.total ?? 0
  const shownFrom = total === 0 ? 0 : offset + 1
  const shownTo = Math.min(offset + (page?.users.length ?? 0), total)

  const statCards = summary ? [
    ["Total users", summary.total, "Every app account"],
    ["Active", summary.active, "Able to sign in"],
    ["Disabled", summary.disabled, "Blocked from sign in"],
    ["Invited", summary.invited, "Waiting to join"],
    ["Anonymous", summary.anonymous, "No email attached"],
    ["Active sessions", summary.activeSessions, "Signed in right now"],
    ["New in 7 days", summary.new7d, "Joined this week"],
  ] as const : []

  return (
    <main className="cloud-page">
      <CloudTopbar theme={theme} toggle={toggle} go={go} email={getStoredCloudEmail() ?? ""} items={cloudNavItems("users")} />
      <div className="cloud-wrap">
        <div className="cloud-heading">
          <span className="cloud-kicker">RIZZBASE CLOUD</span>
          <h1>YOUR <span>USERS.</span></h1>
          <p>People who sign in to your app, in one place. Search them, change a role, end sessions or remove an account without touching their sealed records.</p>
        </div>

        <Feedback message={error} kind="error" />
        <Feedback message={notice} kind="notice" />
        {loading ? <LiquidLoader label="Loading users…" /> : null}

        {!loading && ownerProjects.length === 0 ? (
          <section className="cloud-panel">
            <div className="card-title"><span>OWNER ACCESS ONLY</span><b>NO PROJECT TO MANAGE</b></div>
            <p className="cloud-empty">
              {projects.length === 0
                ? "You have no projects yet. Create a project first, then the people who sign in to your app will appear here for you to manage."
                : "User management is open to project owners only. You can reach projects here as an editor or viewer, but only the owner can view, edit, disable or delete the people who sign in to the app. Ask the project owner to make the change, or create a project of your own."}
            </p>
            <div className="cloud-actions cu-actions">
              <a className="cloud-btn accent" href="/cloud">GO TO OVERVIEW</a>
              <a className="cloud-btn" href="/cloud/members">PROJECT MEMBERS</a>
            </div>
          </section>
        ) : null}

        {!loading && project ? (
          <>
            <p className="cloud-empty cu-privacy">
              This page shows safe account fields only, such as email, display name, role, provider and session counts. Passwords, password hashes and session tokens are never shown here.
            </p>

            <section className="cloud-panel">
              <div className="card-title"><span>PROJECT</span><b>OWNER</b></div>
              <div className="cloud-picker">
                <label>
                  <span>PROJECT YOU OWN</span>
                  <select
                    value={project.id}
                    onChange={(event) => pickProject(event.target.value)}
                    aria-label="Project you own"
                  >
                    {ownerProjects.map((item) => (
                      <option key={item.id} value={item.id}>{item.name}</option>
                    ))}
                  </select>
                </label>
                <button
                  className="cloud-btn accent"
                  type="button"
                  disabled={busy === "export"}
                  onClick={() => void exportCsv()}
                >
                  {busy === "export" ? "EXPORTING…" : "EXPORT CSV"}
                </button>
                <button
                  className="cloud-btn"
                  type="button"
                  disabled={loadingUsers}
                  onClick={() => void refreshAll().then(() => setNotice("Users refreshed."))}
                >
                  REFRESH
                </button>
              </div>
              <p className="cloud-empty">
                Only projects you own appear here. Export follows the search and filters below, and every export is recorded in the audit log.
              </p>
            </section>

            {statCards.length > 0 ? (
              <div className="cu-stats" aria-label="User summary">
                {statCards.map(([label, value, hint]) => (
                  <div className="cu-stat" key={label}>
                    <span>{label}</span>
                    <b>{value}</b>
                    <small>{hint}</small>
                  </div>
                ))}
              </div>
            ) : null}

            <section className="cloud-panel">
              <div className="card-title">
                <span>APP USERS</span>
                <b>{loadingUsers ? "LOADING" : `${total} FOUND`}</b>
              </div>
              <div className="cu-toolbar">
                <form className="cu-search" onSubmit={search}>
                  <input
                    aria-label="Search users"
                    placeholder="Search by name or email"
                    value={draftQ}
                    onChange={(event) => setDraftQ(event.target.value)}
                  />
                  <button className="cloud-btn accent" type="submit" disabled={loadingUsers}>
                    SEARCH
                  </button>
                  {filtersActive ? (
                    <button className="cloud-btn" type="button" onClick={clearFilters}>
                      CLEAR
                    </button>
                  ) : null}
                </form>
                <div className="cu-filters">
                  <label>
                    <span>STATUS</span>
                    <select
                      value={filters.status}
                      onChange={(event) => applyFilter({ status: event.target.value })}
                      aria-label="Filter by status"
                    >
                      <option value="">All statuses</option>
                      {STATUS_OPTIONS.map((option) => (
                        <option key={option} value={option}>{pretty(option)}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>PROVIDER</span>
                    <select
                      value={filters.provider}
                      onChange={(event) => applyFilter({ provider: event.target.value })}
                      aria-label="Filter by provider"
                    >
                      <option value="">All providers</option>
                      {PROVIDER_OPTIONS.map((option) => (
                        <option key={option} value={option}>{pretty(option)}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>ROLE</span>
                    <select
                      value={filters.role}
                      onChange={(event) => applyFilter({ role: event.target.value })}
                      aria-label="Filter by role"
                    >
                      <option value="">All roles</option>
                      {ROLE_OPTIONS.map((option) => (
                        <option key={option} value={option}>{pretty(option)}</option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>

              {page && page.users.length === 0 && !loadingUsers ? (
                <p className="cloud-empty">
                  {filtersActive
                    ? "No users match this search. Clear the filters to see everyone again."
                    : "No app users yet. People appear here once they sign in to your app, or once you import them on the Migrate page."}
                </p>
              ) : (
                <div className="cu-users">
                  {(page?.users ?? []).map((user) => {
                    const disabled = user.status.toLowerCase() === "disabled"
                    const invited = user.status.toLowerCase() === "invited"
                    const roleChoices = ROLE_OPTIONS.includes(editRole)
                      ? ROLE_OPTIONS
                      : [editRole, ...ROLE_OPTIONS]
                    return (
                      <article className="cu-user" key={user.id}>
                        <div className="cu-user-main">
                          <span className="cu-avatar" aria-hidden="true">{initials(user)}</span>
                          <div className="cu-user-id">
                            <span className="cu-user-name">{userLabel(user)}</span>
                            <span className="cu-user-email">
                              {user.email ?? "No email on this account"}
                            </span>
                            <span className="cu-badges">
                              <span className={`cu-badge${disabled ? " is-disabled" : invited ? " is-invited" : ""}`}>
                                {pretty(user.status)}
                              </span>
                              <span className="cu-badge is-plain">
                                {pretty(user.provider ?? user.source)}
                              </span>
                              <span className="cu-badge is-plain">
                                {pretty(user.role ?? "user")}
                              </span>
                              {user.isAnonymous ? (
                                <span className="cu-badge is-plain">Anonymous</span>
                              ) : null}
                            </span>
                          </div>
                        </div>
                        <dl className="cu-meta">
                          <div>
                            <dt>Active sessions</dt>
                            <dd>{user.activeSessions ?? 0}</dd>
                          </div>
                          <div>
                            <dt>Joined</dt>
                            <dd>{formatApiDate(user.createdAt)}</dd>
                          </div>
                          <div>
                            <dt>Last sign in</dt>
                            <dd>{formatApiDate(user.lastLoginAt)}</dd>
                          </div>
                          <div>
                            <dt>Updated</dt>
                            <dd>{formatApiDate(user.updatedAt ?? null)}</dd>
                          </div>
                        </dl>

                        {editingId === user.id ? (
                          <form
                            className="cu-edit"
                            onSubmit={(event) => {
                              event.preventDefault()
                              void saveEdit(user)
                            }}
                          >
                            <label>
                              <span>DISPLAY NAME</span>
                              <input
                                value={editName}
                                onChange={(event) => setEditName(event.target.value)}
                                placeholder="Name shown in your app"
                                maxLength={120}
                              />
                            </label>
                            <label>
                              <span>ROLE</span>
                              <select
                                value={editRole}
                                onChange={(event) => setEditRole(event.target.value)}
                                aria-label="User role"
                              >
                                {roleChoices.map((option) => (
                                  <option key={option} value={option}>{pretty(option)}</option>
                                ))}
                              </select>
                            </label>
                            <span className="cu-edit-actions">
                              <button className="cloud-btn accent" type="submit" disabled={busy === user.id}>
                                {busy === user.id ? "SAVING…" : "SAVE"}
                              </button>
                              <button
                                className="cloud-btn"
                                type="button"
                                disabled={busy === user.id}
                                onClick={() => setEditingId("")}
                              >
                                CANCEL
                              </button>
                            </span>
                          </form>
                        ) : (
                          <div className="cu-user-actions">
                            <button
                              className="cloud-btn"
                              type="button"
                              disabled={busy === user.id}
                              onClick={() => startEdit(user)}
                            >
                              EDIT
                            </button>
                            <button
                              className="cloud-btn"
                              type="button"
                              disabled={busy === user.id}
                              onClick={() => void runAction(
                                user,
                                () => disabled
                                  ? enableAppUser(project.id, user.id)
                                  : disableAppUser(project.id, user.id),
                                disabled ? "User enabled. They can sign in again." : "User disabled. New sign in is blocked.",
                                "That user could not be updated.",
                              )}
                            >
                              {disabled ? "ENABLE" : "DISABLE"}
                            </button>
                            <button
                              className="cloud-btn"
                              type="button"
                              disabled={busy === user.id}
                              onClick={() => void runAction(
                                user,
                                () => revokeAppUserSessions(project.id, user.id),
                                "Sessions revoked. Current devices are signed out.",
                                "Those sessions could not be revoked.",
                              )}
                            >
                              REVOKE SESSIONS
                            </button>
                            <button
                              className="cloud-btn danger"
                              type="button"
                              disabled={busy === user.id}
                              onClick={() => {
                                if (!window.confirm(`Delete ${userLabel(user)}? Their sign in record is removed for good.`)) return
                                void runAction(
                                  user,
                                  () => deleteAppUser(project.id, user.id),
                                  "User deleted.",
                                  "That user could not be deleted.",
                                )
                              }}
                            >
                              DELETE
                            </button>
                          </div>
                        )}
                      </article>
                    )
                  })}
                </div>
              )}

              <div className="cu-pagination">
                <p>
                  {total === 0
                    ? "Nothing to show"
                    : `Showing ${shownFrom} to ${shownTo} of ${total} users`}
                </p>
                <span className="cu-pagination-actions">
                  <button
                    className="cloud-btn"
                    type="button"
                    disabled={loadingUsers || offset === 0}
                    onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  >
                    PREVIOUS
                  </button>
                  <button
                    className="cloud-btn"
                    type="button"
                    disabled={loadingUsers || offset + PAGE_SIZE >= total}
                    onClick={() => setOffset(offset + PAGE_SIZE)}
                  >
                    NEXT
                  </button>
                </span>
              </div>
            </section>

            <section className="cloud-panel">
              <div className="card-title"><span>PROJECT HEALTH</span><b>{health ? pretty(health.project.role).toUpperCase() : "LOADING"}</b></div>
              {healthError && !health ? <p className="cloud-empty">{healthError}</p> : null}
              {health ? (
                <>
                  <div className="cu-health-grid">
                    <div className="cu-health-card">
                      <h3>Project</h3>
                      <dl className="cu-meta">
                        <div><dt>Name</dt><dd>{health.project.name}</dd></div>
                        <div><dt>Your role</dt><dd>{pretty(health.project.role)}</dd></div>
                        <div><dt>File size</dt><dd>{formatBytes(health.project.sizeBytes)}</dd></div>
                        <div><dt>Version</dt><dd>{health.project.version}</dd></div>
                        <div><dt>Updated</dt><dd>{formatApiDate(health.project.updatedAt)}</dd></div>
                      </dl>
                    </div>
                    <div className="cu-health-card">
                      <h3>Usage</h3>
                      <dl className="cu-meta">
                        <div><dt>Records</dt><dd>{health.usage.records}</dd></div>
                        <div><dt>Record size</dt><dd>{formatBytes(health.usage.recordBytes)}</dd></div>
                        <div><dt>Objects</dt><dd>{health.usage.objects}</dd></div>
                        <div><dt>Object size</dt><dd>{formatBytes(health.usage.objectBytes)}</dd></div>
                        <div><dt>Change packs</dt><dd>{health.usage.packs}</dd></div>
                        <div><dt>Latest pack</dt><dd>{formatApiDate(health.usage.latestPackAt)}</dd></div>
                      </dl>
                      <a className="cloud-btn" href="/cloud/usage">OPEN USAGE</a>
                    </div>
                    <div className="cu-health-card">
                      <h3>Keys</h3>
                      <dl className="cu-meta">
                        <div><dt>Total keys</dt><dd>{health.keys.total}</dd></div>
                        <div><dt>Active keys</dt><dd>{health.keys.active}</dd></div>
                        <div><dt>Last used</dt><dd>{formatApiDate(health.keys.lastUsedAt)}</dd></div>
                      </dl>
                      <a className="cloud-btn" href="/cloud/keys">OPEN KEYS</a>
                    </div>
                    <div className="cu-health-card">
                      <h3>Webhooks</h3>
                      <dl className="cu-meta">
                        <div><dt>Total</dt><dd>{health.webhooks.total}</dd></div>
                        <div><dt>Enabled</dt><dd>{health.webhooks.enabled}</dd></div>
                        <div><dt>Deliveries in 7 days</dt><dd>{health.webhooks.deliveries7d}</dd></div>
                        <div><dt>Failures in 7 days</dt><dd>{health.webhooks.failures7d}</dd></div>
                        <div><dt>Last attempt</dt><dd>{formatApiDate(health.webhooks.lastAttemptAt)}</dd></div>
                        <div><dt>Last success</dt><dd>{formatApiDate(health.webhooks.lastSuccessAt)}</dd></div>
                      </dl>
                    </div>
                    <div className="cu-health-card">
                      <h3>Domains</h3>
                      <dl className="cu-meta">
                        <div><dt>Total domains</dt><dd>{health.domains.total}</dd></div>
                        <div><dt>Expiring in 30 days</dt><dd>{health.domains.expiring30d}</dd></div>
                        <div><dt>Next expiry</dt><dd>{formatApiDate(health.domains.nextExpiryAt)}</dd></div>
                      </dl>
                      <a className="cloud-btn" href="/cloud/domains">OPEN DOMAINS</a>
                    </div>
                    <div className="cu-health-card">
                      <h3>Billing</h3>
                      {health.billing ? (
                        <dl className="cu-meta">
                          <div><dt>Plan</dt><dd>{pretty(health.billing.planCode)}</dd></div>
                          <div><dt>Status</dt><dd>{pretty(health.billing.status)}</dd></div>
                          <div><dt>Period ends</dt><dd>{formatApiDate(health.billing.currentPeriodEnd)}</dd></div>
                        </dl>
                      ) : (
                        <p className="cloud-empty">No paid plan on this account right now.</p>
                      )}
                      <a className="cloud-btn" href="/cloud/billing">OPEN BILLING</a>
                    </div>
                    <div className="cu-health-card">
                      <h3>Backups</h3>
                      <dl className="cu-meta">
                        <div><dt>Latest pack</dt><dd>{formatApiDate(health.backups.latestPackAt)}</dd></div>
                        <div><dt>Pack count</dt><dd>{health.backups.packCount}</dd></div>
                        <div><dt>Project updated</dt><dd>{formatApiDate(health.backups.projectUpdatedAt)}</dd></div>
                        <div><dt>Version</dt><dd>{health.backups.version}</dd></div>
                      </dl>
                    </div>
                  </div>
                  <div className="card-title cu-subtitle"><span>RECENT AUDIT</span><b>{health.audit.length}</b></div>
                  {health.audit.length === 0 ? (
                    <p className="cloud-empty">No audit entries yet. Exports and account changes land here.</p>
                  ) : (
                    <div className="cloud-rows">
                      {health.audit.map((entry, index) => (
                        <div className="cloud-row cu-log-row" key={`${entry.createdAt}-${index}`}>
                          <span>
                            {pretty(entry.action)}
                            {entry.detail ? <small>{entry.detail}</small> : null}
                          </span>
                          <b>{formatApiDate(entry.createdAt)}</b>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : null}
            </section>

            <section className="cloud-panel">
              <div className="card-title"><span>AUTH LOGS</span><b>{events.length}</b></div>
              {events.length === 0 ? (
                <p className="cloud-empty">No sign in activity yet. Sign in, sign out and session events for this project land here.</p>
              ) : (
                <div className="cloud-rows">
                  {events.map((event) => (
                    <div className="cloud-row cu-log-row" key={event.id}>
                      <span>
                        {pretty(event.event)}
                        <small>
                          {[event.email ?? "No email", pretty(event.provider), event.detail]
                            .filter(Boolean)
                            .join(" · ")}
                        </small>
                      </span>
                      <b>{formatApiDate(event.createdAt)}</b>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        ) : null}
      </div>
    </main>
  )
}
