import { CopyButton, Feedback } from "../components/Micro"
import { useCallback, useEffect, useState } from "react"
import type { FormEvent } from "react"
import type { PageProps } from "../types"
import { Icon } from "../components/ui"
import { CloudTopbar, cloudNavItems } from "../components/CloudTopbar"
import { SkeletonCards } from "../components/GlassLoaders"
import {
  CloudApiError,
  createAgentKey,
  createAgentPassport,
  createKey,
  createMachineKey,
  createWebhook,
  deleteMachineKey,
  deleteWebhook,
  createProjectKey,
  deleteSealedRecord,
  getStoredCloudEmail,
  getStoredCloudKey,
  listAgentKeys,
  listAgentPassports,
  listPassportReceipts,
  listChangeEvents,
  listKeys,
  listMachineKeys,
  listOrganisations,
  listProjectKeys,
  listProjects,
  listSealedRecords,
  listWebhooks,
  logout,
  revokeAgentKey,
  revokeAgentPassport,
  revokeKey,
  revokeProjectKey,
  rotateMachineKey,
  rotateProjectKey,
  setWebhookEnabled,
  testWebhook,
} from "../cloud-api"
import type {
  AgentScope,
  CloudAgentKey,
  CloudChangeEvent,
  CloudKey,
  CloudMachineKey,
  CloudOrganisation,
  CloudProject,
  CloudProjectKey,
  CloudSealedRecord,
  IssuedCloudKey,
  IssuedAgentKey,
  CloudAgentPassport,
  IssuedAgentPassport,
  PassportReceipt,
  PassportScope,
  IssuedMachineKey,
  IssuedProjectKey,
  MachineKeyScope,
  IssuedWebhook,
  CloudWebhook,
  ProjectKeyType,
} from "../cloud-api"
import { formatApiDate } from "./Cloud"

function errorText(err: unknown, fallback: string): string {
  return err instanceof CloudApiError ? err.message : fallback
}

const machineScopeOptions: { value: MachineKeyScope; label: string }[] = [
  { value: "projects:read", label: "Read project metadata" },
  { value: "records:read", label: "Read sealed records" },
  { value: "records:write", label: "Write sealed records" },
  { value: "records:delete", label: "Delete sealed records" },
  { value: "usage:read", label: "Read usage" },
]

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
  const [agentKeys, setAgentKeys] = useState<CloudAgentKey[]>([])
  const [agentName, setAgentName] = useState("")
  const [agentScope, setAgentScope] = useState<"metadata" | "usage">("metadata")
  const [createdAgentKey, setCreatedAgentKey] = useState<IssuedAgentKey | null>(null)
  const [webhooks, setWebhooks] = useState<CloudWebhook[]>([])
  const [webhookName, setWebhookName] = useState("")
  const [webhookUrl, setWebhookUrl] = useState("")
  const [createdWebhook, setCreatedWebhook] = useState<IssuedWebhook | null>(null)
  const [changes, setChanges] = useState<CloudChangeEvent[]>([])
  const [machineKeys, setMachineKeys] = useState<CloudMachineKey[]>([])
  const [organisations, setOrganisations] = useState<CloudOrganisation[]>([])
  const [machineName, setMachineName] = useState("")
  const [machineScopes, setMachineScopes] = useState<MachineKeyScope[]>([
    "projects:read",
    "records:read",
  ])
  const [machineProjectIds, setMachineProjectIds] = useState<string[]>([])
  const [machineOrganisationId, setMachineOrganisationId] = useState("")
  const [machineExpiresAt, setMachineExpiresAt] = useState("")
  const [createdMachineKey, setCreatedMachineKey] =
    useState<IssuedMachineKey | null>(null)
  const [machineCopied, setMachineCopied] = useState(false)
  const [machineBusy, setMachineBusy] = useState(false)
  const [machineError, setMachineError] = useState("")
  const [confirmingMachineId, setConfirmingMachineId] = useState("")
  const [passports, setPassports] = useState<CloudAgentPassport[]>([])
  const [passportEnabled, setPassportEnabled] = useState(false)
  const [passportName, setPassportName] = useState("")
  const [passportPreset, setPassportPreset] = useState<"context" | "operator">("operator")
  const [passportAllProjects, setPassportAllProjects] = useState(false)
  const [passportExpiryDays, setPassportExpiryDays] = useState(30)
  const [createdPassport, setCreatedPassport] = useState<IssuedAgentPassport | null>(null)
  const [passportPrompt, setPassportPrompt] = useState("")
  const [passportReceipts, setPassportReceipts] = useState<PassportReceipt[]>([])
  const [passportBusy, setPassportBusy] = useState(false)
  const [passportError, setPassportError] = useState("")

  const load = useCallback(async () => {
    try {
      const [
        accountKeys,
        projectList,
        scopedAgentKeys,
        passportState,
        scopedMachineKeys,
        organisationList,
      ] = await Promise.all([
        listKeys(),
        listProjects(),
        listAgentKeys().catch(() => []),
        listAgentPassports().catch(() => ({ enabled: false, protocol: "", passports: [] })),
        listMachineKeys()
          .then((list) => {
            setMachineError("")
            return list
          })
          .catch((err: unknown) => {
            setMachineError(
              errorText(err, "Machine keys could not load. Try again."),
            )
            return [] as CloudMachineKey[]
          }),
        listOrganisations().catch(() => [] as CloudOrganisation[]),
      ])
      setKeys(accountKeys)
      setAgentKeys(scopedAgentKeys)
      setPassports(passportState.passports)
      setPassportEnabled(passportState.enabled)
      setMachineKeys(scopedMachineKeys)
      setOrganisations(organisationList)
      setProjects(projectList)
      setMachineProjectIds((current) =>
        current.length > 0
          ? current.filter((id) => projectList.some((item) => item.id === id))
          : projectList[0]
            ? [projectList[0].id]
            : [],
      )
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

  const loadDeveloperSurfaces = useCallback(async () => {
    if (!projectId) {
      setWebhooks([])
      setChanges([])
      return
    }
    try {
      const [hooks, feed] = await Promise.all([
        listWebhooks(projectId).catch(() => []),
        listChangeEvents(projectId).catch(() => ({ events: [], nextSince: 0 })),
      ])
      setWebhooks(hooks)
      setChanges(feed.events)
    } catch {
      setWebhooks([])
      setChanges([])
    }
  }, [projectId])

  useEffect(() => {
    void loadDeveloperSurfaces()
  }, [loadDeveloperSurfaces])

  const toggleMachineScope = (scope: MachineKeyScope, checked: boolean) => {
    setMachineScopes((current) =>
      checked
        ? [...current, scope]
        : current.filter((item) => item !== scope),
    )
  }

  const toggleMachineProject = (id: string, checked: boolean) => {
    setMachineProjectIds((current) =>
      checked ? [...current, id] : current.filter((item) => item !== id),
    )
  }

  const handleCreateMachineKey = async (event: FormEvent) => {
    event.preventDefault()
    if (machineBusy) return
    if (machineScopes.length === 0 || machineProjectIds.length === 0) {
      setMachineError("Choose at least one scope and one project.")
      return
    }
    let expiresAt: string | undefined
    if (machineExpiresAt) {
      const expiry = new Date(machineExpiresAt)
      if (Number.isNaN(expiry.getTime()) || expiry.getTime() <= Date.now()) {
        setMachineError("Choose an expiry time in the future.")
        return
      }
      expiresAt = expiry.toISOString()
    }
    setMachineError("")
    setNotice("")
    setMachineBusy(true)
    try {
      const issued = await createMachineKey({
        name: machineName.trim() || "Machine key",
        scopes: machineScopes,
        projectIds: machineProjectIds,
        ...(machineOrganisationId
          ? { organisationId: machineOrganisationId }
          : {}),
        ...(expiresAt ? { expiresAt } : {}),
      })
      setCreatedMachineKey(issued)
      setMachineCopied(false)
      setMachineName("")
      setMachineExpiresAt("")
      setNotice(`Machine key “${issued.name}” created. Copy it now.`)
      setMachineKeys(await listMachineKeys())
    } catch (err) {
      setMachineError(errorText(err, "The machine key could not be created."))
    } finally {
      setMachineBusy(false)
    }
  }

  const handleCopyMachineKey = async () => {
    if (!createdMachineKey) return
    try {
      await navigator.clipboard.writeText(createdMachineKey.apiKey)
      setMachineCopied(true)
    } catch {
      setMachineCopied(false)
    }
  }

  const handleMachineKeyAction = async (
    key: CloudMachineKey,
    action: "revoke" | "rotate",
  ) => {
    if (machineBusy) return
    setMachineError("")
    setNotice("")
    setMachineBusy(true)
    try {
      if (action === "rotate") {
        const issued = await rotateMachineKey(key.id)
        setCreatedMachineKey(issued)
        setMachineCopied(false)
        setNotice(
          `Machine key “${key.name}” rotated. The old key stops working at once. Copy the new key now.`,
        )
      } else {
        await deleteMachineKey(key.id)
        setNotice(
          `Machine key “${key.name}” revoked. It stops working at once.`,
        )
      }
      setConfirmingMachineId("")
      setMachineKeys(await listMachineKeys())
    } catch (err) {
      setMachineError(errorText(err, "That machine key action failed."))
    } finally {
      setMachineBusy(false)
    }
  }

  const handleCreateAgentKey = async (event: FormEvent) => {
    event.preventDefault()
    if (creating) return
    setCreating(true)
    setError("")
    try {
      const scopes: AgentScope[] = agentScope === "usage"
        ? ["usage:read", "limits:read", "docs:read"]
        : ["usage:read", "projects:read", "collections:read", "keys:read", "billing:read", "limits:read", "docs:read"]
      const issued = await createAgentKey({
        name: agentName.trim() || "Coding agent",
        scopes,
        projectIds: projectId ? [projectId] : [],
      })
      setCreatedAgentKey(issued)
      setAgentName("")
      setAgentKeys(await listAgentKeys())
    } catch (err) {
      setError(errorText(err, "The agent key could not be created."))
    } finally {
      setCreating(false)
    }
  }

  const handleCreatePassport = async (event: FormEvent) => {
    event.preventDefault()
    if (passportBusy) return
    setPassportBusy(true)
    setPassportError("")
    try {
      const scopes: PassportScope[] = passportPreset === "context"
        ? ["context:read", "history:read", "projects:read", "usage:read", "docs:read", "receipts:read"]
        : ["context:read", "history:read", "projects:read", "collections:read", "usage:read", "keys:read", "billing:read", "limits:read", "docs:read", "receipts:read", "actions:propose"]
      const issued = await createAgentPassport({
        name: passportName.trim() || "AI operator",
        scopes,
        projectIds: passportAllProjects ? [] : projectId ? [projectId] : [],
        expiryDays: passportExpiryDays,
      })
      setCreatedPassport(issued.passport)
      setPassportPrompt(issued.pastePrompt)
      setPassportName("")
      const state = await listAgentPassports()
      setPassports(state.passports)
      setPassportEnabled(state.enabled)
      setNotice("Agent Passport created. Copy the paste prompt now. It is never shown again.")
    } catch (err) {
      setPassportError(errorText(err, "The Agent Passport could not be created."))
    } finally {
      setPassportBusy(false)
    }
  }

  const handlePassportAction = async (passport: CloudAgentPassport, action: "revoke" | "receipts") => {
    setPassportError("")
    try {
      if (action === "receipts") {
        setPassportReceipts(await listPassportReceipts(passport.id))
        return
      }
      await revokeAgentPassport(passport.id)
      const state = await listAgentPassports()
      setPassports(state.passports)
      setNotice(`Agent Passport “${passport.name}” revoked. Its sessions stop at once.`)
    } catch (err) {
      setPassportError(errorText(err, "That Agent Passport action failed."))
    }
  }

  const handleCreateWebhook = async (event: FormEvent) => {
    event.preventDefault()
    if (!projectId || creating) return
    setCreating(true)
    setError("")
    try {
      const issued = await createWebhook(projectId, {
        name: webhookName.trim() || "Sealed record receiver",
        url: webhookUrl.trim(),
        events: ["record.created", "record.updated", "record.deleted", "object.created", "object.updated", "object.deleted", "pack.created"],
      })
      setCreatedWebhook(issued)
      setWebhookName("")
      setWebhookUrl("")
      await loadDeveloperSurfaces()
    } catch (err) {
      setError(errorText(err, "The webhook could not be created."))
    } finally {
      setCreating(false)
    }
  }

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
            <label><span>PROJECT</span><select
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              aria-label="Project"
            >
              {projects.length === 0 ? <option value="">No projects yet</option> : null}
              {projects.map((project) => (
                <option key={project.id} value={project.id}>{project.name}</option>
              ))}
            </select></label>
            <label><span>KEY TYPE</span><select
              value={projectKeyType}
              onChange={(event) => setProjectKeyType(event.target.value as ProjectKeyType)}
              aria-label="Project key type"
            >
              <option value="publishable">Publishable browser key</option>
              <option value="secret">Secret server key</option>
            </select></label>
            <label><span>KEY NAME</span><input
              type="text"
              value={projectKeyName}
              onChange={(event) => setProjectKeyName(event.target.value)}
              placeholder="Key name"
              maxLength={80}
              aria-label="Project key name"
            /></label>
            {projectKeyType === "publishable" ? (
              <label><span>ALLOWED ORIGINS</span><input
                type="text"
                value={allowedOrigins}
                onChange={(event) => setAllowedOrigins(event.target.value)}
                placeholder="https://yourapp.example.com"
                aria-label="Allowed browser origins, comma separated"
              /></label>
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
                    <div className="cloud-meta-chips">
                      <span className="cloud-chip"><b>Type</b>{key.type}</span>
                      <span className="cloud-chip"><b>Prefix</b>{key.prefix}…</span>
                      <span className="cloud-chip"><b>Scopes</b>{key.scopes.join(", ")}</span>
                      {key.allowedOrigins.length ? <span className="cloud-chip"><b>Origins</b>{key.allowedOrigins.join(", ")}</span> : null}
                      <span className="cloud-chip"><b>Created</b>{formatApiDate(key.createdAt)}</span>
                      <span className="cloud-chip"><b>Last used</b>{formatApiDate(key.lastUsedAt)}</span>
                    </div>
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
            <span>AGENT PASSPORT</span>
            <b>{passportEnabled ? "AI ONLY MCP" : "GATED OFF"}</b>
          </div>
          <div className="cloud-info" role="note">
            <b>One paste. Your AI knows the account.</b>
            <p>
              The passport carries its own manifest, scopes, projects and rules.
              An MCP agent completes a cryptographic handshake and gets a
              15 minute session with context, history and hash chained receipts.
              A person cannot spend it in a browser. Writes stay proposals
              until you approve them.
            </p>
          </div>
          <Feedback message={passportError} kind="error" />
          <form className="cloud-create" onSubmit={handleCreatePassport}>
            <label><span>AGENT NAME</span><input type="text" value={passportName} onChange={(event) => setPassportName(event.target.value)} placeholder="Jarvis, Claude, Grok" maxLength={80} aria-label="Agent Passport name" /></label>
            <label><span>ACCESS</span><select value={passportPreset} onChange={(event) => setPassportPreset(event.target.value as "context" | "operator")} aria-label="Agent Passport access">
              <option value="operator">Operator context, history and proposals</option>
              <option value="context">Context and history only</option>
            </select></label>
            <label><span>PROJECTS</span><select value={passportAllProjects ? "all" : "selected"} onChange={(event) => setPassportAllProjects(event.target.value === "all")} aria-label="Agent Passport projects">
              <option value="selected">Selected project only</option>
              <option value="all">All accessible projects</option>
            </select></label>
            <label><span>EXPIRY DAYS</span><input type="number" min={1} max={90} value={passportExpiryDays} onChange={(event) => setPassportExpiryDays(Number(event.target.value))} aria-label="Agent Passport expiry days" /></label>
            <button className="btn" type="submit" disabled={passportBusy || !passportEnabled || (!passportAllProjects && !projectId)}>
              <Icon name="plus" /> {passportBusy ? "CREATING…" : passportEnabled ? "CREATE PASSPORT" : "PASSPORT GATED"}
            </button>
          </form>
          {createdPassport ? (
            <div className="cloud-key-box">
              <span>PASTE PROMPT FOR YOUR AI. COPY IT NOW, IT IS NEVER SHOWN AGAIN</span>
              <code>{passportPrompt}</code>
              <CopyButton text={passportPrompt} label="COPY PASTE PROMPT" />
            </div>
          ) : null}
          <div className="cloud-keys">
            {passports.length === 0 ? <p className="cloud-empty">No Agent Passports yet.</p> : passports.map((passport) => (
              <article className="cloud-key-row" key={passport.id}>
                <div className="cloud-project-main">
                  <b>{passport.name}</b>
                  <div className="cloud-meta-chips">
                    <span className="cloud-chip"><b>Protocol</b>{passport.protocol}</span>
                    <span className="cloud-chip"><b>Scopes</b>{passport.scopes.join(", ")}</span>
                    <span className="cloud-chip"><b>Projects</b>{passport.projectIds.length ? `${passport.projectIds.length} allowed` : "All accessible"}</span>
                    <span className="cloud-chip"><b>Expires</b>{formatApiDate(passport.expiresAt)}</span>
                    <span className="cloud-chip"><b>Last used</b>{formatApiDate(passport.lastUsedAt)}</span>
                  </div>
                </div>
                <span className={`cloud-status${passport.revokedAt ? " revoked" : ""}`}>{passport.revokedAt ? "REVOKED" : "ACTIVE"}</span>
                <div className="cloud-project-actions">
                  <button className="cloud-btn" type="button" onClick={() => void handlePassportAction(passport, "receipts")}>RECEIPTS</button>
                  {!passport.revokedAt ? <button className="cloud-btn danger" type="button" onClick={() => void handlePassportAction(passport, "revoke")}>REVOKE</button> : null}
                </div>
              </article>
            ))}
          </div>
          {passportReceipts.length ? (
            <div className="cloud-keys">
              {passportReceipts.slice(0, 10).map((receipt) => (
                <article className="cloud-key-row" key={receipt.id}>
                  <div className="cloud-project-main">
                    <b>{receipt.action}</b>
                    <span>{formatApiDate(receipt.createdAt)} · {receipt.receiptHash.slice(0, 16)}…</span>
                  </div>
                  <span className="cloud-status">RECEIPT</span>
                </article>
              ))}
            </div>
          ) : null}
        </section>

        <section className="cloud-panel">
          <div className="card-title">
            <span>AGENT KEYS</span>
            <b>READ ONLY MCP</b>
          </div>
          <div className="cloud-info" role="note"><b>Metadata only, by design</b><p>Give a coding agent metadata only. This key cannot write, export, delete, checkout or open project routes. It is limited to the selected project.</p></div>
          <form className="cloud-create" onSubmit={handleCreateAgentKey}>
            <label><span>AGENT NAME</span><input type="text" value={agentName} onChange={(event) => setAgentName(event.target.value)} placeholder="Agent name" maxLength={80} aria-label="Agent key name" /></label>
            <label><span>SCOPE</span><select value={agentScope} onChange={(event) => setAgentScope(event.target.value as "metadata" | "usage")} aria-label="Agent key scope">
              <option value="metadata">Metadata read</option>
              <option value="usage">Usage and limits only</option>
            </select></label>
            <button className="btn" type="submit" disabled={creating || !projectId}>
              <Icon name="plus" /> CREATE AGENT KEY
            </button>
          </form>
          {createdAgentKey ? (
            <div className="cloud-key-box">
              <span>YOUR AGENT KEY. COPY IT NOW, IT IS NEVER SHOWN AGAIN</span>
              <code>{createdAgentKey.apiKey}</code>
              <CopyButton text={createdAgentKey.apiKey} label="COPY KEY" />
            </div>
          ) : null}
          <div className="cloud-keys">
            {agentKeys.length === 0 ? <p className="cloud-empty">No agent keys yet.</p> : agentKeys.map((key) => (
              <article className="cloud-key-row" key={key.id}>
                <div className="cloud-project-main">
                  <b>{key.name}</b>
                  <div className="cloud-meta-chips">
                    <span className="cloud-chip"><b>Prefix</b>{key.prefix}…</span>
                    <span className="cloud-chip"><b>Scopes</b>{key.scopes.join(", ")}</span>
                    <span className="cloud-chip"><b>Projects</b>{key.projectIds.length ? `${key.projectIds.length} allowed` : "All accessible"}</span>
                    <span className="cloud-chip"><b>Last used</b>{formatApiDate(key.lastUsedAt)}</span>
                  </div>
                </div>
                <span className={`cloud-status${key.revokedAt ? " revoked" : ""}`}>{key.revokedAt ? "REVOKED" : "ACTIVE"}</span>
                {!key.revokedAt ? <button className="cloud-btn danger" type="button" onClick={() => void revokeAgentKey(key.id).then(async () => setAgentKeys(await listAgentKeys()))}>REVOKE</button> : null}
              </article>
            ))}
          </div>
        </section>

        <section className="cloud-panel">
          <div className="card-title">
            <span>MACHINE KEYS</span>
            <b>SCOPED SERVER ACCESS</b>
          </div>
          <div className="cloud-info" role="note">
            <b>Trusted servers and jobs</b>
            <p>
              Each machine key reaches only the scopes and projects you
              choose. Keep the plain key on the server. Rotate it at once if
              it may have leaked.
            </p>
          </div>
          <Feedback message={machineError} kind="error" />
          <form onSubmit={handleCreateMachineKey}>
            <div className="cloud-create">
              <label>
                <span>KEY NAME</span>
                <input
                  type="text"
                  value={machineName}
                  onChange={(event) => setMachineName(event.target.value)}
                  placeholder="Billing worker"
                  maxLength={80}
                  aria-label="Machine key name"
                />
              </label>
              <label>
                <span>ORGANISATION</span>
                <select
                  value={machineOrganisationId}
                  onChange={(event) =>
                    setMachineOrganisationId(event.target.value)
                  }
                  aria-label="Machine key organisation"
                >
                  <option value="">No organisation</option>
                  {organisations.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} ({item.role})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>EXPIRY</span>
                <input
                  type="datetime-local"
                  value={machineExpiresAt}
                  onChange={(event) => setMachineExpiresAt(event.target.value)}
                  aria-label="Machine key expiry"
                />
              </label>
            </div>
            <div className="card-title">
              <span>SCOPES</span>
              <b>{machineScopes.length} CHOSEN</b>
            </div>
            <div className="cloud-projects">
              {machineScopeOptions.map((option) => (
                <article className="cloud-project" key={option.value}>
                  <label className="cloud-check">
                    <input
                      type="checkbox"
                      checked={machineScopes.includes(option.value)}
                      onChange={(event) =>
                        toggleMachineScope(option.value, event.target.checked)
                      }
                    />
                    <span>{option.label}</span>
                  </label>
                  <span className="cloud-status">{option.value}</span>
                </article>
              ))}
            </div>
            <div className="card-title">
              <span>PROJECTS</span>
              <b>{machineProjectIds.length} CHOSEN</b>
            </div>
            {projects.length === 0 ? (
              <p className="cloud-empty">
                No projects yet. Create a project before issuing a machine key.
              </p>
            ) : (
              <div className="cloud-projects">
                {projects.map((item) => (
                  <article className="cloud-project" key={item.id}>
                    <label className="cloud-check">
                      <input
                        type="checkbox"
                        checked={machineProjectIds.includes(item.id)}
                        onChange={(event) =>
                          toggleMachineProject(item.id, event.target.checked)
                        }
                      />
                      <span>{item.name}</span>
                    </label>
                    {item.role ? (
                      <span className="cloud-status">
                        {item.role.toUpperCase()}
                      </span>
                    ) : null}
                  </article>
                ))}
              </div>
            )}
            <div className="cloud-create">
              <button
                className="btn"
                type="submit"
                disabled={
                  machineBusy ||
                  machineScopes.length === 0 ||
                  machineProjectIds.length === 0
                }
              >
                <Icon name="plus" />{" "}
                {machineBusy ? "WORKING…" : "CREATE MACHINE KEY"}
              </button>
            </div>
          </form>
          {createdMachineKey ? (
            <div className="cloud-key-box">
              <span>
                YOUR MACHINE KEY. COPY IT NOW, IT IS NEVER SHOWN AGAIN
              </span>
              <code>{createdMachineKey.apiKey}</code>
              <button
                className="cloud-btn accent"
                type="button"
                onClick={() => void handleCopyMachineKey()}
              >
                {machineCopied ? "COPIED" : "COPY KEY"}
              </button>
            </div>
          ) : null}
          <div className="cloud-keys">
            {machineKeys.length === 0 ? (
              <p className="cloud-empty">No machine keys yet.</p>
            ) : (
              machineKeys.map((key) => {
                const expired =
                  !key.revokedAt &&
                  key.expiresAt !== null &&
                  new Date(key.expiresAt).getTime() <= Date.now()
                const active = !key.revokedAt && !expired
                const projectNames = key.projectIds.map(
                  (id) =>
                    projects.find((item) => item.id === id)?.name ?? id,
                )
                const organisationName = key.organisationId
                  ? organisations.find(
                      (item) => item.id === key.organisationId,
                    )?.name ?? key.organisationId
                  : "None"
                return (
                  <article className="cloud-key-row" key={key.id}>
                    <div className="cloud-project-main">
                      <b>{key.name}</b>
                      <div className="cloud-meta-chips">
                        <span className="cloud-chip">
                          <b>Prefix</b>{key.prefix}…
                        </span>
                        <span className="cloud-chip">
                          <b>Scopes</b>{key.scopes.join(", ")}
                        </span>
                        <span className="cloud-chip">
                          <b>Projects</b>
                          {projectNames.length
                            ? projectNames.join(", ")
                            : "None"}
                        </span>
                        <span className="cloud-chip">
                          <b>Organisation</b>{organisationName}
                        </span>
                        <span className="cloud-chip">
                          <b>Expires</b>{formatApiDate(key.expiresAt)}
                        </span>
                        <span className="cloud-chip">
                          <b>Last used</b>{formatApiDate(key.lastUsedAt)}
                        </span>
                        <span className="cloud-chip">
                          <b>Created</b>{formatApiDate(key.createdAt)}
                        </span>
                      </div>
                    </div>
                    <span
                      className={`cloud-status${active ? "" : " revoked"}`}
                    >
                      {key.revokedAt
                        ? "REVOKED"
                        : expired
                          ? "EXPIRED"
                          : "ACTIVE"}
                    </span>
                    {active ? (
                      confirmingMachineId === key.id ? (
                        <div className="cloud-project-actions">
                          <span className="cloud-confirm-text">
                            Revoke this key?
                          </span>
                          <button
                            className="cloud-btn danger"
                            type="button"
                            disabled={machineBusy}
                            onClick={() =>
                              void handleMachineKeyAction(key, "revoke")
                            }
                          >
                            CONFIRM REVOKE
                          </button>
                          <button
                            className="cloud-btn"
                            type="button"
                            onClick={() => setConfirmingMachineId("")}
                          >
                            CANCEL
                          </button>
                        </div>
                      ) : (
                        <div className="cloud-project-actions">
                          <button
                            className="cloud-btn"
                            type="button"
                            disabled={machineBusy}
                            onClick={() =>
                              void handleMachineKeyAction(key, "rotate")
                            }
                          >
                            ROTATE
                          </button>
                          <button
                            className="cloud-btn danger"
                            type="button"
                            disabled={machineBusy}
                            onClick={() => setConfirmingMachineId(key.id)}
                          >
                            REVOKE
                          </button>
                        </div>
                      )
                    ) : null}
                  </article>
                )
              })
            )}
          </div>
        </section>

        <section className="cloud-panel">
          <div className="card-title">
            <span>WEBHOOKS</span>
            <b>SIGNED METADATA ONLY</b>
          </div>
          <div className="cloud-info" role="note"><b>Signed metadata, never content</b><p>Receive signed notices when sealed records, sealed files or change packs move. Payloads carry labels, ids, versions, sizes and times. Record content never leaves sealed storage.</p></div>
          <form className="cloud-create" onSubmit={handleCreateWebhook}>
            <label><span>RECEIVER NAME</span><input type="text" value={webhookName} onChange={(event) => setWebhookName(event.target.value)} placeholder="Receiver name" maxLength={80} aria-label="Webhook name" /></label>
            <label><span>HTTPS URL</span><input type="url" value={webhookUrl} onChange={(event) => setWebhookUrl(event.target.value)} placeholder="https://hooks.example.com/rizzbase" aria-label="Webhook https URL" /></label>
            <button className="btn" type="submit" disabled={creating || !projectId || !webhookUrl.trim()}>
              <Icon name="plus" /> CREATE WEBHOOK
            </button>
          </form>
          {createdWebhook ? (
            <div className="cloud-key-box">
              <span>WEBHOOK SECRET. COPY IT NOW, IT IS NEVER SHOWN AGAIN</span>
              <code>{createdWebhook.secret}</code>
              <CopyButton text={createdWebhook.secret} label="COPY SECRET" />
            </div>
          ) : null}
          <div className="cloud-keys">
            {webhooks.length === 0 ? <p className="cloud-empty">No webhooks for this project yet.</p> : webhooks.map((hook) => (
              <article className="cloud-key-row" key={hook.id}>
                <div className="cloud-project-main">
                  <b>{hook.name}</b>
                  <div className="cloud-meta-chips">
                    <span className="cloud-chip"><b>URL</b>{hook.url}</span>
                    <span className="cloud-chip"><b>Events</b>{hook.events.join(", ")}</span>
                    <span className="cloud-chip"><b>Failures</b>{hook.failureCount}</span>
                    <span className="cloud-chip"><b>Last status</b>{hook.lastStatus ?? "none"}</span>
                  </div>
                </div>
                <span className={`cloud-status${hook.enabled ? "" : " revoked"}`}>{hook.enabled ? "ENABLED" : "DISABLED"}</span>
                <div className="cloud-project-actions">
                  <button className="cloud-btn" type="button" onClick={() => void testWebhook(projectId, hook.id).then((delivery) => setNotice(delivery.delivered ? "Webhook test delivered." : `Webhook test failed. ${delivery.error ?? ""}`))}>TEST</button>
                  <button className="cloud-btn" type="button" onClick={() => void setWebhookEnabled(projectId, hook.id, !hook.enabled).then(loadDeveloperSurfaces)}>{hook.enabled ? "DISABLE" : "ENABLE"}</button>
                  <button className="cloud-btn danger" type="button" onClick={() => void deleteWebhook(projectId, hook.id).then(loadDeveloperSurfaces)}>DELETE</button>
                </div>
              </article>
            ))}
          </div>
        </section>

        <section className="cloud-panel">
          <div className="card-title">
            <span>SEALED CHANGE FEED</span>
            <b>{changes.length}</b>
          </div>
          <div className="cloud-keys">
            {changes.length === 0 ? <p className="cloud-empty">No sealed change events yet. New record, file and pack movement will appear here as metadata.</p> : changes.slice().reverse().map((event) => (
              <article className="cloud-key-row" key={event.id}>
                <div className="cloud-project-main">
                  <b>{event.type}</b>
                  <span>{event.collection ?? event.objectId ?? "project"} · {event.recordId ?? ""} · version {event.version ?? "none"} · {event.sizeBytes ?? 0} bytes</span>
                  <span>{event.actorKind} · {formatApiDate(event.createdAt)} · sequence {event.seq}</span>
                </div>
              </article>
            ))}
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

        <Feedback message={error} kind="error" />
        <Feedback message={notice} kind="notice" />

        <section className="cloud-panel">
          <div className="card-title">
            <span>YOUR KEYS</span>
            <b>{keys.length}</b>
          </div>
          {loading ? (
            <SkeletonCards label="Loading your keys…" />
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
                      <div className="cloud-meta-chips">
                        <span className="cloud-chip"><b>Created</b>{formatApiDate(key.createdAt)}</span>
                        <span className="cloud-chip"><b>Last used</b>{formatApiDate(key.lastUsedAt)}</span>
                      </div>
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
