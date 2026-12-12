import { useCallback, useEffect, useState } from "react"
import type { FormEvent } from "react"
import type { PageProps } from "../types"
import { Icon, Logo, ThemeToggle } from "../components/ui"
import {
  CloudApiError,
  addMember,
  getStoredCloudEmail,
  getStoredCloudKey,
  listAudit,
  listMembers,
  listProjects,
  logout,
  removeMember,
} from "../cloud-api"
import type { CloudAuditEvent, CloudMember, CloudProject } from "../cloud-api"
import { formatApiDate } from "./Cloud"

function errorText(err: unknown, fallback: string): string {
  return err instanceof CloudApiError ? err.message : fallback
}

// Project members (/#/cloud/members). Owner manages editor and viewer
// roles by email and reads the audit log. Every member may read the
// list. The server enforces roles on every route; this page only
// mirrors that, it never grants anything by itself.
export default function CloudMembers({ theme, toggle, go }: PageProps) {
  const [projects, setProjects] = useState<CloudProject[]>([])
  const [projectId, setProjectId] = useState("")
  const [members, setMembers] = useState<CloudMember[]>([])
  const [events, setEvents] = useState<CloudAuditEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [email, setEmail] = useState("")
  const [role, setRole] = useState<"editor" | "viewer">("viewer")
  const [busy, setBusy] = useState(false)
  const [confirmingId, setConfirmingId] = useState("")

  const project = projects.find((p) => p.id === projectId) ?? null
  const isOwner = project?.role === "owner" || project?.role === undefined

  const loadMembers = useCallback(async (id: string, owner: boolean) => {
    setMembers(await listMembers(id))
    setEvents(owner ? await listAudit(id).catch(() => []) : [])
  }, [])

  const load = useCallback(async () => {
    try {
      const list = await listProjects()
      setProjects(list)
      const wanted = new URLSearchParams(
        window.location.hash.split("?")[1] ?? "",
      ).get("project")
      const first = list.find((p) => p.id === wanted) ?? list[0]
      if (first) {
        setProjectId(first.id)
        await loadMembers(first.id, first.role === "owner" || !first.role)
      }
      setError("")
    } catch (err) {
      setError(errorText(err, "The members page could not load. Try again."))
    } finally {
      setLoading(false)
    }
  }, [loadMembers])

  useEffect(() => {
    if (!getStoredCloudKey()) {
      window.location.hash = "/login"
      return
    }
    void load()
  }, [load])

  const pickProject = async (id: string) => {
    setProjectId(id)
    setError("")
    setNotice("")
    setConfirmingId("")
    const picked = projects.find((p) => p.id === id)
    try {
      await loadMembers(id, picked?.role === "owner" || !picked?.role)
    } catch (err) {
      setError(errorText(err, "Members could not load. Try again."))
    }
  }

  const handleAdd = async (event: FormEvent) => {
    event.preventDefault()
    const target = email.trim()
    if (!target || !projectId || busy) return
    setError("")
    setNotice("")
    setBusy(true)
    try {
      await addMember(projectId, target, role)
      setEmail("")
      setNotice(`${target} is now ${role} on this project.`)
      await loadMembers(projectId, isOwner)
    } catch (err) {
      setError(errorText(err, "That member could not be added."))
    } finally {
      setBusy(false)
    }
  }

  const handleRemove = async (member: CloudMember) => {
    setError("")
    setNotice("")
    setBusy(true)
    try {
      await removeMember(projectId, member.userId)
      setConfirmingId("")
      setNotice(`${member.email} was removed from this project.`)
      await loadMembers(projectId, isOwner)
    } catch (err) {
      setError(errorText(err, "That member could not be removed."))
    } finally {
      setBusy(false)
    }
  }

  if (!getStoredCloudKey()) return null

  return (
    <main className="cloud-page">
      <header className="cloud-topbar">
        <Logo onClick={() => go("home")} onDark={theme === "dark"} />
        <div className="cloud-topbar-actions">
          <span className="cloud-email">{getStoredCloudEmail() ?? ""}</span>
          <button
            className="cloud-nav-btn"
            type="button"
            onClick={() => {
              window.location.hash = "/cloud"
            }}
          >
            PROJECTS
          </button>
          <button
            className="cloud-nav-btn"
            type="button"
            onClick={() => {
              window.location.hash = "/cloud/keys"
            }}
          >
            API KEYS
          </button>
          <button className="cloud-nav-btn" type="button" onClick={() => void logout()}>
            LOG OUT
          </button>
          <ThemeToggle theme={theme} toggle={toggle} />
        </div>
      </header>

      <div className="cloud-wrap">
        <div className="cloud-heading">
          <span className="cloud-kicker">RIZZBASE CLOUD</span>
          <h1>
            PROJECT <span>MEMBERS.</span>
          </h1>
          <p>
            Owners manage members. Editors write encrypted files, packs and
            objects. Viewers read only. The server still only ever stores
            ciphertext.
          </p>
        </div>

        {error ? (
          <p className="cloud-error" role="alert">{error}</p>
        ) : null}
        {notice ? (
          <p className="cloud-notice" role="status">{notice}</p>
        ) : null}

        <section className="cloud-panel">
          <div className="card-title">
            <span>PROJECT</span>
            <b>{project?.role?.toUpperCase() ?? ""}</b>
          </div>
          <div className="cloud-create">
            <select
              value={projectId}
              onChange={(event) => void pickProject(event.target.value)}
              aria-label="Project"
              disabled={loading || projects.length === 0}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.role ? ` (${p.role})` : ""}
                </option>
              ))}
            </select>
          </div>
          {loading ? (
            <p className="cloud-empty">Loading members…</p>
          ) : projects.length === 0 ? (
            <p className="cloud-empty">
              No Projects yet. Create one on the projects page first.
            </p>
          ) : (
            <div className="cloud-projects">
              {members.map((member) => (
                <article className="cloud-project" key={member.userId}>
                  <div className="cloud-project-main">
                    <b>{member.email}</b>
                    <span>joined {formatApiDate(member.createdAt)}</span>
                  </div>
                  <span className="cloud-status">{member.role.toUpperCase()}</span>
                  {isOwner && member.role !== "owner" ? (
                    confirmingId === member.userId ? (
                      <span className="cloud-project-actions">
                        <span className="cloud-confirm-text">Remove?</span>
                        <button
                          className="cloud-btn danger"
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRemove(member)}
                        >
                          YES
                        </button>
                        <button
                          className="cloud-btn"
                          type="button"
                          onClick={() => setConfirmingId("")}
                        >
                          KEEP
                        </button>
                      </span>
                    ) : (
                      <button
                        className="cloud-btn"
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmingId(member.userId)}
                      >
                        REMOVE
                      </button>
                    )
                  ) : null}
                </article>
              ))}
            </div>
          )}
        </section>

        {isOwner && projects.length > 0 ? (
          <section className="cloud-panel">
            <div className="card-title">
              <span>ADD MEMBER</span>
              <b>OWNER ONLY</b>
            </div>
            <form className="cloud-create" onSubmit={handleAdd}>
              <input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="teammate@example.com"
                aria-label="Member email"
                required
              />
              <select
                value={role}
                onChange={(event) =>
                  setRole(event.target.value as "editor" | "viewer")
                }
                aria-label="Role"
              >
                <option value="viewer">Viewer, reads only</option>
                <option value="editor">Editor, writes too</option>
              </select>
              <button className="btn" type="submit" disabled={busy}>
                <Icon name="plus" /> {busy ? "ADDING…" : "ADD MEMBER"}
              </button>
            </form>
            <p className="cloud-empty">
              They need a Rizzbase Cloud account with that email first.
              Adding an existing member updates their role.
            </p>
          </section>
        ) : null}

        {isOwner && events.length > 0 ? (
          <section className="cloud-panel">
            <div className="card-title">
              <span>AUDIT LOG</span>
              <b>{events.length}</b>
            </div>
            <div className="cloud-projects">
              {events.map((event) => (
                <article className="cloud-project" key={event.id}>
                  <div className="cloud-project-main">
                    <b>{event.action}</b>
                    <span>
                      {formatApiDate(event.createdAt)}
                      {event.detail ? ` · ${event.detail}` : ""}
                    </span>
                  </div>
                </article>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </main>
  )
}
