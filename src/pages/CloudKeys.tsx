import { useCallback, useEffect, useState } from "react"
import type { FormEvent } from "react"
import type { PageProps } from "../types"
import { Icon } from "../components/ui"
import { CloudTopbar, cloudNavItems } from "../components/CloudTopbar"
import {
  CloudApiError,
  createKey,
  createProjectKey,
  deleteSealedRecord,
  getStoredCloudEmail,
  getStoredCloudKey,
  listKeys,
  listProjectKeys,
  listProjects,
  listSealedRecords,
  logout,
  revokeKey,
  revokeProjectKey,
  rotateProjectKey,
} from "../cloud-api"
import type {
  CloudKey,
  CloudProject,
  CloudProjectKey,
  CloudSealedRecord,
  IssuedCloudKey,
  IssuedProjectKey,
  ProjectKeyType,
} from "../cloud-api"
import { formatApiDate } from "./Cloud"

function errorText(err: unknown, fallback: string): string {
  return err instanceof CloudApiError ? err.message : fallback
}

// Rizzbase Cloud API keys (/cloud/keys). Reached from inside the cloud
// dashboard only; nothing on the public site links here.
export default function CloudKeys({ theme, toggle, go }: PageProps) {
  const [keys, setKeys] = useState<CloudKey[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [newName, setNewName] = useState("")
  const [creating, setCreating] = useState(false)
  const [createdKey, setCreatedKey] = useState<IssuedCloudKey | null>(null)
  const [copied, setCopied] = useState(false)
  const [confirmingId, setConfirmingId] = useState("")
  const [busyId, setBusyId] = useState("")
  const [projects, setProjects] = useState<CloudProject[]>([])
  const [projectId, setProjectId] = useState("")
  const [projectKeys, setProjectKeys] = useState<CloudProjectKey[]>([])
  const [projectKeyName, setProjectKeyName] = useState("")
  const [projectKeyType, setProjectKeyType] = useState<ProjectKeyType>("publishable")
  const [allowedOrigins, setAllowedOrigins] = useState("")
  const [createdProjectKey, setCreatedProjectKey] = useState<IssuedProjectKey | null>(null)
  const [collection, setCollection] = useState("waitlist")
  const [records, setRecords] = useState<CloudSealedRecord[]>([])

  const load = useCallback(async () => {
    try {
      const [accountKeys, projectList] = await Promise.all([listKeys(), listProjects()])
      setKeys(accountKeys)
      setProjects(projectList)
      setProjectId((current) => current || projectList[0]?.id || "")
      setError("")
    } catch (err) {
      setError(errorText(err, "The key list could not load. Try again."))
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

  const loadProjectKeys = useCallback(async () => {
    if (!projectId) {
      setProjectKeys([])
      return
    }
    try {
      setProjectKeys(await listProjectKeys(projectId))
    } catch (err) {
      setError(errorText(err, "Project keys could not load."))
    }
  }, [projectId])

  useEffect(() => {
    void loadProjectKeys()
  }, [loadProjectKeys])

  const handleCreateProjectKey = async (event: FormEvent) => {
    event.preventDefault()
    if (!projectId || creating) return
    setError("")
    setNotice("")
    setCreating(true)
    try {
      const origins = allowedOrigins
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean)
      const issued = await createProjectKey(projectId, {
        name: projectKeyName.trim() || (projectKeyType === "publishable" ? "Browser app" : "Server app"),
        type: projectKeyType,
        allowedOrigins: projectKeyType === "publishable" ? origins : [],
      })
      setCreatedProjectKey(issued)
      setProjectKeyName("")
      await loadProjectKeys()
    } catch (err) {
      setError(errorText(err, "The project key could not be created."))
    } finally {
      setCreating(false)
    }
  }

  const handleProjectKeyAction = async (
    key: CloudProjectKey,
    action: "revoke" | "rotate",
  ) => {
    if (!projectId) return
    setError("")
    setNotice("")
    setBusyId(key.id)
    try {
      if (action === "rotate") {
        setCreatedProjectKey(await rotateProjectKey(projectId, key.id))
        setNotice(`Key “${key.name}” rotated. The old key stops working at once.`)
      } else {
        await revokeProjectKey(projectId, key.id)
        setNotice(`Key “${key.name}” revoked. It stops working at once.`)
      }
      setConfirmingId("")
      await loadProjectKeys()
    } catch (err) {
      setError(errorText(err, "That project key action failed."))
    } finally {
      setBusyId("")
    }
  }

  const handleLoadRecords = async () => {
    if (!projectId || !collection.trim()) return
    setError("")
    try {
      setRecords(await listSealedRecords(projectId, collection.trim()))
    } catch (err) {
      setError(errorText(err, "Sealed records could not load."))
    }
  }

  const handleDeleteRecord = async (record: CloudSealedRecord) => {
    if (!projectId) return
    setBusyId(record.id)
    try {
      await deleteSealedRecord(projectId, record.collection, record.id)
      setRecords((current) => current.filter((item) => item.id !== record.id))
      setNotice(`Sealed record “${record.id}” deleted.`)
    } catch (err) {
      setError(errorText(err, "That sealed record could not be deleted."))
    } finally {
      setBusyId("")
    }
  }

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault()
    const name = newName.trim()
    if (!name || creating) return
    setError("")
    setNotice("")
    setCreating(true)
    try {
      const issued = await createKey(name)
      setCreatedKey(issued)
      setCopied(false)
      setNewName("")
      await load()
    } catch (err) {
      setError(errorText(err, "The key could not be created."))
    } finally {
      setCreating(false)
    }
  }

  const handleCopyProjectKey = async () => {
    if (!createdProjectKey) return
    try {
      await navigator.clipboard.writeText(createdProjectKey.apiKey)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  const handleCopy = async () => {
    if (!createdKey) return
    try {
      await navigator.clipboard.writeText(createdKey.apiKey)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  const handleRevoke = async (key: CloudKey) => {
    setError("")
    setNotice("")
    setBusyId(key.id)
    try {
      await revokeKey(key.id)
      setConfirmingId("")
      setNotice(`Key “${key.name}” revoked. It stops working at once.`)
      await load()
    } catch (err) {
      setError(errorText(err, "The key could not be revoked."))
    } finally {
      setBusyId("")
    }
  }

  if (!getStoredCloudKey()) return null

  return (
    <main className="cloud-page">
      <CloudTopbar
        theme={theme}
        toggle={toggle}
        go={go}
        email={getStoredCloudEmail() ?? ""}
        items={cloudNavItems("keys")}
      />

      <div className="cloud-wrap">
        <div className="cloud-heading">
          <span className="cloud-kicker">RIZZBASE CLOUD</span>
          <h1>
            API <span>KEYS.</span>
          </h1>
          <p>Project keys link one app directly to one project. Publishable keys create sealed records from named browser origins. Secret keys stay on servers. Plain keys show once.</p>
        </div>

        <p className="cloud-warning" role="note">
          Publishable keys cannot read records. Secret keys must never ship in browser or mobile code.
        </p>

        <section className="cloud-panel">
          <div className="card-title">
            <span>PROJECT KEYS</span>
            <b>DIRECT LINK</b>
          </div>
          <form className="cloud-create" onSubmit={handleCreateProjectKey}>
            <select
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              aria-label="Project"
            >
              {projects.length === 0 ? <option value="">No projects yet</option> : null}
              {projects.map((project) => (
                <option key={project.id} value={project.id}>{project.name}</option>
              ))}
            </select>
            <select
              value={projectKeyType}
              onChange={(event) => setProjectKeyType(event.target.value as ProjectKeyType)}
              aria-label="Project key type"
            >
              <option value="publishable">Publishable browser key</option>
              <option value="secret">Secret server key</option>
            </select>
            <input
              type="text"
              value={projectKeyName}
              onChange={(event) => setProjectKeyName(event.target.value)}
              placeholder="Key name"
              maxLength={80}
              aria-label="Project key name"
            />
            {projectKeyType === "publishable" ? (
              <input
                type="text"
                value={allowedOrigins}
                onChange={(event) => setAllowedOrigins(event.target.value)}
                placeholder="https://yourapp.example.com"
                aria-label="Allowed browser origins, comma separated"
              />
            ) : null}
            <button className="btn" type="submit" disabled={creating || !projectId}>
              <Icon name="plus" /> {creating ? "CREATING…" : "CREATE PROJECT KEY"}
            </button>
          </form>
          {createdProjectKey ? (
            <div className="cloud-key-box">
              <span>YOUR NEW {createdProjectKey.type.toUpperCase()} KEY. COPY IT NOW, IT IS NEVER SHOWN AGAIN</span>
              <code>{createdProjectKey.apiKey}</code>
              <button className="cloud-btn accent" type="button" onClick={handleCopyProjectKey}>
                {copied ? "COPIED" : "COPY KEY"}
              </button>
            </div>
          ) : null}
          <div className="cloud-keys">
            {projectKeys.length === 0 ? (
              <p className="cloud-empty">No project keys for this project yet.</p>
            ) : projectKeys.map((key) => {
              const active = !key.revokedAt
              return (
                <article className="cloud-key-row" key={key.id}>
                  <div className="cloud-project-main">
                    <b>{key.name}</b>
                    <span>
                      {key.type} · {key.prefix}… · {key.scopes.join(", ")}
                      {key.allowedOrigins.length ? ` · ${key.allowedOrigins.join(", ")}` : ""}
                    </span>
                    <span>created {formatApiDate(key.createdAt)} · last used {formatApiDate(key.lastUsedAt)}</span>
                  </div>
                  <span className={`cloud-status${active ? "" : " revoked"}`}>{active ? "ACTIVE" : "REVOKED"}</span>
                  {active ? (
                    <div className="cloud-project-actions">
                      <button className="cloud-btn" type="button" disabled={busyId === key.id} onClick={() => void handleProjectKeyAction(key, "rotate")}>ROTATE</button>
                      <button className="cloud-btn danger" type="button" disabled={busyId === key.id} onClick={() => void handleProjectKeyAction(key, "revoke")}>REVOKE</button>
                    </div>
                  ) : null}
                </article>
              )
            })}
          </div>
        </section>

        <section className="cloud-panel">
          <div className="card-title">
            <span>SEALED RECORDS</span>
            <b>{records.length}</b>
          </div>
          <div className="cloud-create">
            <input
              type="text"
              value={collection}
              onChange={(event) => setCollection(event.target.value)}
              placeholder="Collection, e.g. waitlist"
              aria-label="Sealed record collection"
            />
            <button className="btn" type="button" disabled={!projectId} onClick={() => void handleLoadRecords()}>
              LOAD RECORDS
            </button>
          </div>
          <div className="cloud-keys">
            {records.length === 0 ? (
              <p className="cloud-empty">Load a collection to see sealed record metadata. Record content stays sealed.</p>
            ) : records.map((record) => (
              <article className="cloud-key-row" key={`${record.collection}:${record.id}`}>
                <div className="cloud-project-main">
                  <b>{record.id}</b>
                  <span>{record.collection} · version {record.version} · {record.sizeBytes} bytes · {formatApiDate(record.createdAt)}</span>
                </div>
                <button className="cloud-btn danger" type="button" disabled={busyId === record.id} onClick={() => void handleDeleteRecord(record)}>DELETE</button>
              </article>
            ))}
          </div>
        </section>

        <section className="cloud-panel">
          <div className="card-title">
            <span>NEW KEY</span>
            <b>SHOWN ONCE</b>
          </div>
          <form className="cloud-create" onSubmit={handleCreate}>
            <input
              type="text"
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="Key name, e.g. Laptop SDK"
              maxLength={80}
              aria-label="Key name"
            />
            <button className="btn" type="submit" disabled={creating}>
              <Icon name="plus" /> {creating ? "CREATING…" : "CREATE KEY"}
            </button>
          </form>
          {createdKey ? (
            <div className="cloud-key-box">
              <span>
                YOUR NEW KEY — COPY IT NOW, IT IS NEVER SHOWN AGAIN
              </span>
              <code>{createdKey.apiKey}</code>
              <button className="cloud-btn accent" type="button" onClick={handleCopy}>
                {copied ? "COPIED" : "COPY KEY"}
              </button>
            </div>
          ) : null}
        </section>

        {error ? (
          <p className="cloud-error" role="alert">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p className="cloud-notice" role="status">
            {notice}
          </p>
        ) : null}

        <section className="cloud-panel">
          <div className="card-title">
            <span>YOUR KEYS</span>
            <b>{keys.length}</b>
          </div>
          {loading ? (
            <p className="cloud-empty">Loading your keys…</p>
          ) : keys.length === 0 ? (
            <p className="cloud-empty">No keys yet.</p>
          ) : (
            <div className="cloud-keys">
              {keys.map((key) => {
                const active = !key.revokedAt
                return (
                  <article className="cloud-key-row" key={key.id}>
                    <div className="cloud-project-main">
                      <b>{key.name}</b>
                      <span>
                        created {formatApiDate(key.createdAt)} · last used{" "}
                        {formatApiDate(key.lastUsedAt)}
                      </span>
                    </div>
                    <span className={`cloud-status${active ? "" : " revoked"}`}>
                      {active ? "ACTIVE" : "REVOKED"}
                    </span>
                    {active ? (
                      confirmingId === key.id ? (
                        <div className="cloud-project-actions">
                          <span className="cloud-confirm-text">Revoke this key?</span>
                          <button
                            className="cloud-btn danger"
                            type="button"
                            disabled={busyId === key.id}
                            onClick={() => void handleRevoke(key)}
                          >
                            CONFIRM REVOKE
                          </button>
                          <button
                            className="cloud-btn"
                            type="button"
                            onClick={() => setConfirmingId("")}
                          >
                            CANCEL
                          </button>
                        </div>
                      ) : (
                        <button
                          className="cloud-btn"
                          type="button"
                          onClick={() => setConfirmingId(key.id)}
                        >
                          REVOKE
                        </button>
                      )
                    ) : null}
                  </article>
                )
              })}
            </div>
          )}
        </section>
      </div>
    </main>
  )
}
