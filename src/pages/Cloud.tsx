import { Feedback, PopNumber, Reveal } from "../components/Micro"
import { useCallback, useEffect, useRef, useState } from "react"
import type { ChangeEvent, FormEvent } from "react"
import type { PageProps } from "../types"
import { Icon } from "../components/ui"
import { CloudTopbar, cloudNavItems } from "../components/CloudTopbar"
import { SkeletonCards } from "../components/GlassLoaders"
import {
  changePassword,
  CloudApiError,
  createProject,
  downloadFile,
  getStoredCloudEmail,
  getMe,
  getStoredCloudKey,
  getUsage,
  listProjects,
  logout,
  pushFile,
  resendVerification,
} from "../cloud-api"
import type { CloudProject, CloudUsage, CloudUser } from "../cloud-api"

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function formatApiDate(value: string | null): string {
  if (!value) return "Never"
  const iso = value.includes("T") ? value : `${value.replace(" ", "T")}Z`
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof CloudApiError ? err.message : fallback
}

// Rizzbase Cloud dashboard (/cloud). Reached by direct link or right
// after log in and sign up; nothing on the public site links here. A
// browser with no stored key is sent to log in.
export default function Cloud({ theme, toggle, go }: PageProps) {
  const [usage, setUsage] = useState<CloudUsage | null>(null)
  const [projects, setProjects] = useState<CloudProject[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState("")
  const [actionError, setActionError] = useState("")
  const [notice, setNotice] = useState("")
  const [newName, setNewName] = useState("")
  const [creating, setCreating] = useState(false)
  const [busyId, setBusyId] = useState("")
  const [me, setMe] = useState<CloudUser | null>(null)
  const [resending, setResending] = useState(false)
  const [mustChange, setMustChange] = useState(false)
  const [currentPassword, setCurrentPassword] = useState("")
  const [newPassword, setNewPassword] = useState("")
  const [changing, setChanging] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const pushTargetRef = useRef<CloudProject | null>(null)

  const load = useCallback(async () => {
    try {
      const meResult = await getMe().catch(() => null)
      setMe(meResult)
      // A temporary password stops here. The server refuses every
      // cloud route until it changes, so show only the change form.
      if (meResult?.mustChangePassword) {
        setMustChange(true)
        setLoadError("")
        return
      }
      setMustChange(false)
      const [usageResult, projectResult] = await Promise.all([
        getUsage(),
        listProjects(),
      ])
      setUsage(usageResult)
      setProjects(projectResult)
      setLoadError("")
    } catch (err) {
      setLoadError(errorText(err, "The dashboard could not load. Try again."))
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

  const handleChangePassword = async (event: FormEvent) => {
    event.preventDefault()
    if (changing) return
    setActionError("")
    setChanging(true)
    try {
      await changePassword(currentPassword, newPassword)
      setCurrentPassword("")
      setNewPassword("")
      setMustChange(false)
      await load()
    } catch (err) {
      setActionError(errorText(err, "The password could not be changed."))
    } finally {
      setChanging(false)
    }
  }

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault()
    const name = newName.trim()
    if (!name || creating) return
    setActionError("")
    setNotice("")
    setCreating(true)
    try {
      await createProject(name)
      setNewName("")
      setNotice(`Project “${name}” created. Push its .rizz file to sync it.`)
      await load()
    } catch (err) {
      setActionError(errorText(err, "The project could not be created."))
    } finally {
      setCreating(false)
    }
  }

  const handleDownload = async (project: CloudProject) => {
    setActionError("")
    setNotice("")
    setBusyId(project.id)
    try {
      const { blob, version } = await downloadFile(project.id)
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement("a")
      const safeName = project.name.replace(/[^\w.-]+/g, "_") || "project"
      anchor.href = url
      anchor.download = safeName.endsWith(".rizz") ? safeName : `${safeName}.rizz`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
      setNotice(
        version === null
          ? `Downloaded “${project.name}”.`
          : `Downloaded “${project.name}” at version ${version}.`,
      )
    } catch (err) {
      setActionError(errorText(err, "The file could not be downloaded."))
    } finally {
      setBusyId("")
    }
  }

  const startPush = (project: CloudProject) => {
    pushTargetRef.current = project
    fileInputRef.current?.click()
  }

  const handlePushFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    const project = pushTargetRef.current
    event.target.value = ""
    if (!file || !project) return
    setActionError("")
    setNotice("")
    setBusyId(project.id)
    try {
      const result = await pushFile(project.id, file, project.version)
      setNotice(
        `Pushed “${project.name}”: now at version ${result.version}, ${formatBytes(result.sizeBytes)}.`,
      )
      await load()
    } catch (err) {
      setActionError(errorText(err, "The push failed."))
    } finally {
      setBusyId("")
    }
  }

  const handleLogout = async () => {
    await logout()
  }

  const handleResend = async () => {
    setActionError("")
    setNotice("")
    setResending(true)
    try {
      const result = await resendVerification()
      setNotice(
        result.alreadyVerified
          ? "Your email is already verified."
          : result.emailSent
            ? "Verification link sent. It works once and expires in 24 hours."
            : "A fresh link was created, but email sending is not configured yet.",
      )
      if (result.alreadyVerified) setMe(await getMe().catch(() => me))
    } catch (err) {
      setActionError(errorText(err, "The verification email could not be sent."))
    } finally {
      setResending(false)
    }
  }

  if (!getStoredCloudKey()) return null

  const projectPct = usage
    ? Math.min(100, (usage.projectCount / Math.max(1, usage.projectLimit)) * 100)
    : 0
  const storagePct = usage
    ? Math.min(100, (usage.storageBytes / Math.max(1, usage.storageLimitBytes)) * 100)
    : 0

  return (
    <main className="cloud-page">
      <CloudTopbar
        theme={theme}
        toggle={toggle}
        go={go}
        email={getStoredCloudEmail() ?? ""}
        items={cloudNavItems("main")}
      />

      <div className="cloud-wrap">
        <div className="cloud-heading">
          <span className="cloud-kicker">RIZZBASE CLOUD</span>
          <h1>
            YOUR <span>PROJECTS.</span>
          </h1>
          <p>Encrypted .rizz files, synced through the mini cloud. The server only ever stores ciphertext.</p>
        </div>

        {mustChange ? (
          <section className="cloud-panel">
            <div className="card-title">
              <span>CHANGE YOUR TEMPORARY PASSWORD</span>
              <b>FIRST SIGN IN</b>
            </div>
            <p>
              Your account arrived on a temporary password. Set your own
              password now; the cloud opens straight after.
            </p>
            <form onSubmit={handleChangePassword}>
              <label>
                <span>TEMPORARY PASSWORD</span>
                <input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  placeholder="From your approval email"
                />
              </label>
              <label>
                <span>NEW PASSWORD</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={10}
                  maxLength={128}
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  placeholder="10 to 128 characters"
                />
              </label>
              <Feedback message={actionError} kind="error" />
              <button className="btn" type="submit" disabled={changing}>
                {changing ? "CHANGING…" : "SET MY PASSWORD"} <Icon name="arrow" />
              </button>
            </form>
          </section>
        ) : null}

        {!mustChange && me && me.emailVerified === false ? (
          <p className="cloud-warning" role="status">
            Verify {me.email} to secure this account.{" "}
            <button
              className="cloud-btn"
              type="button"
              disabled={resending}
              onClick={() => void handleResend()}
            >
              {resending ? "SENDING…" : "RESEND LINK"}
            </button>
          </p>
        ) : null}

        {usage ? (
          <Reveal><section className="cloud-usage" aria-label="Plan usage">
            <div className="cloud-meter">
              <div className="cloud-meter-head">
                <span>PROJECTS</span>
                <b>
                  <PopNumber value={`${usage.projectCount} of ${usage.projectLimit}`} />
                </b>
              </div>
              <div className="cloud-meter-track" role="progressbar" aria-label="Projects used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(projectPct)}>
                <i style={{ width: `${projectPct}%` }} />
              </div>
            </div>
            <div className="cloud-meter">
              <div className="cloud-meter-head">
                <span>STORAGE</span>
                <b>
                  <PopNumber value={`${formatBytes(usage.storageBytes)} of ${formatBytes(usage.storageLimitBytes)}`} />
                </b>
              </div>
              <div className="cloud-meter-track" role="progressbar" aria-label="Storage used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(storagePct)}>
                <i style={{ width: `${storagePct}%` }} />
              </div>
            </div>
            <div className="cloud-actions">
              <button className="cloud-btn accent" type="button" onClick={() => window.location.assign("/cloud/billing")}>
                {usage.plan === "pro" ? "VIEW BILLING" : "UPGRADE TO PRO"}
              </button>
            </div>
          </section></Reveal>
        ) : null}

        {!mustChange ? (
        <>
        <section className="cloud-panel">
          <div className="card-title">
            <span>NEW PROJECT</span>
            <b>{usage?.plan === "pro" ? "PRO" : "FREE TIER"}</b>
          </div>
          <form className="cloud-create" onSubmit={handleCreate}>
            <input
              type="text"
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="Project name"
              maxLength={120}
              aria-label="Project name"
            />
            <button className="btn" type="submit" disabled={creating || !newName.trim()}>
              <Icon name="plus" /> {creating ? "CREATING…" : "CREATE PROJECT"}
            </button>
          </form>
        </section>

        <Feedback message={loadError} kind="error" />
        {loadError ? (
          <button className="cloud-btn" type="button" onClick={() => { setLoading(true); void load() }}>
            TRY AGAIN
          </button>
        ) : null}
        <Feedback message={actionError} kind="error" />
        <Feedback message={notice} kind="notice" />

        <section className="cloud-panel">
          <div className="card-title">
            <span>PROJECTS</span>
            <b>{projects.length}</b>
          </div>
          {loading ? (
            <SkeletonCards label="Loading your Projects…" />
          ) : loadError && projects.length === 0 ? (
            <p className="cloud-empty">
              Projects could not load, so this list may be incomplete. Use Try again above.
            </p>
          ) : projects.length === 0 ? (
            <p className="cloud-empty">
              No Projects yet. Create one above, then push its .rizz file from Studio or an SDK.
            </p>
          ) : (
            <div className="cloud-projects">
              {projects.map((project) => (
                <article className="cloud-project" key={project.id}>
                  <div className="cloud-project-main">
                    <b>{project.name}</b>
                    <span>
                      {formatBytes(project.sizeBytes)} · version {project.version} · updated{" "}
                      {formatApiDate(project.updatedAt)}
                      {project.role ? ` · ${project.role}` : ""}
                    </span>
                  </div>
                  <div className="cloud-project-actions">
                    <button
                      className="cloud-btn"
                      type="button"
                      disabled={busyId === project.id || project.sizeBytes === 0}
                      onClick={() => void handleDownload(project)}
                    >
                      DOWNLOAD
                    </button>
                    <button
                      className="cloud-btn"
                      type="button"
                      onClick={() => {
                        window.location.assign(`/cloud/members?project=${encodeURIComponent(project.id)}`)
                      }}
                    >
                      MEMBERS
                    </button>
                    <button
                      className="cloud-btn accent"
                      type="button"
                      disabled={busyId === project.id || project.role === "viewer"}
                      onClick={() => startPush(project)}
                    >
                      PUSH FILE
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
        </>
        ) : null}
        <input
          ref={fileInputRef}
          type="file"
          accept=".rizz"
          hidden
          onChange={(event) => void handlePushFile(event)}
        />
      </div>
    </main>
  )
}
