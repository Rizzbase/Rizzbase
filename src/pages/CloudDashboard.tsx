import { Feedback } from "../components/Micro"
import { useCallback, useEffect, useState } from "react"
import type { FormEvent } from "react"
import type { PageProps } from "../types"
import { CloudTopbar, cloudNavItems } from "../components/CloudTopbar"
import QrCode from "../components/QrCode"
import { DotMatrixLoader, LiquidLoader } from "../components/GlassLoaders"
import {
  changePassword, CloudApiError, confirmMfa, deleteAppUser, deleteObject,
  disableAppUser, disableMfa, downloadFile, downloadObject, enableAppUser,
  enrollMfa, getMe, getMfaStatus, getProjectRules,
  getStoredCloudEmail, getStoredCloudKey, getUsage, listAppUsers, listAudit,
  listKeys, listMembers, listObjects, listPacks, listProjects,
  regenerateMfaRecovery, resendVerification, revokeAppUserSessions,
  simulateProjectRules, updateProjectRules,
  createBranch, createPreview, createSnapshot, deleteSnapshot, discardBranch,
  listBranches, listSnapshots, promoteBranch, restorePointInTime, restoreSnapshot,
} from "../cloud-api"
import type {
  CloudAppUser, CloudAuditEvent, CloudKey, CloudMember, CloudMfaStatus,
  CloudObject, CloudSnapshot,
  CloudPack, CloudProject, CloudRole, CloudRuleAction, CloudRuleActor,
  CloudRules, CloudUsage, CloudUser,
} from "../cloud-api"
import { formatApiDate, formatBytes } from "./Cloud"

export type CloudSection = "data" | "storage" | "realtime" | "rules" | "auth"

const TITLES: Record<CloudSection, [string, string, string]> = {
  data: ["YOUR", "DATA.", "Every project is one encrypted .rizz file. This page shows size, version and role. Record contents stay sealed on your devices, so the server and this dashboard cannot read them."],
  storage: ["ENCRYPTED", "STORAGE.", "Files beside your database, sealed on the device before upload. The dashboard lists opaque object ids, sizes and dates only. Plain names and contents never reach the server."],
  realtime: ["REALTIME", "SYNC.", "Devices push encrypted change packs. Other devices get a content free notice, pull the pack and decrypt locally. A stale write is refused, never silently overwritten."],
  rules: ["ACCESS", "RULES.", "Deny by default. Owners manage members, editors write, viewers read. Rules govern who may act because the server cannot inspect encrypted records."],
  auth: ["ACCOUNT", "AUTH.", "Your sign in, email verification, sessions and API keys. Put a key in your app server environment, for example on Vercel, and your app writes to your project through the SDK."],
}

function errText(err: unknown, fallback: string): string {
  return err instanceof CloudApiError ? err.message : fallback
}

// Setting up two factor sign in means leaving for the authenticator
// app, and phones often kill or reload the browser tab meanwhile.
// The pending setup key and freshly issued recovery codes therefore
// survive in sessionStorage until confirmed, dismissed or the tab
// closes, instead of vanishing with React state on reload. They are
// never written to localStorage and never leave this browser tab.
const MFA_SETUP_KEY = "rizzbase-mfa-setup"
const MFA_RECOVERY_KEY = "rizzbase-mfa-recovery"

function readSession<T>(key: string): T | null {
  try {
    const raw = sessionStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

function writeSession(key: string, value: unknown) {
  try {
    if (value === null) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage can be unavailable in private modes. Setup still works.
  }
}

type SavedMfaSetup = { secret: string; uri: string }

// Recovery codes are already in this tab, shown once by the server.
// The download is built here with a Blob so the codes never make
// another network trip. The file is plain text by design, because a
// recovery file you cannot open in an emergency is useless, so the
// filename and the file itself both say to move it offline or into a
// password manager and clear it out of the Downloads folder.
function downloadRecoveryCodes(codes: string[], accountEmail: string) {
  const lines = [
    "Rizzbase Cloud recovery codes",
    "",
    "KEEP THIS FILE OFFLINE. Anyone holding a code below can finish",
    "signing in to this account with the password. Each code works once.",
    "Move this file into a password manager or offline storage, then",
    "delete the copy in your Downloads folder. Never send it to anyone.",
    "Rizzbase will never ask you for a recovery code.",
    "",
    ...(accountEmail ? [`Account: ${accountEmail}`] : []),
    `Saved: ${new Date().toISOString().slice(0, 10)}`,
    "",
    ...codes,
    "",
  ]
  const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = "rizzbase-recovery-codes-KEEP-OFFLINE.txt"
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const ACTIONS = [
  ["read", "Read project file, packs and objects"],
  ["write", "Push file, packs and objects, delete objects"],
  ["manage", "Add or remove members, read audit log"],
] as const
const RANK: Record<CloudRole, number> = { viewer: 1, editor: 2, owner: 3 }
const NEED: Record<string, number> = { read: 1, write: 2, manage: 3 }

export default function CloudDashboard({ theme, toggle, go, section }: PageProps & { section: CloudSection }) {
  const [projects, setProjects] = useState<CloudProject[]>([])
  const [projectId, setProjectId] = useState(() => new URLSearchParams(window.location.search).get("project") ?? "")
  const [usage, setUsage] = useState<CloudUsage | null>(null)
  const [me, setMe] = useState<CloudUser | null>(null)
  const [objects, setObjects] = useState<CloudObject[]>([])
  const [packs, setPacks] = useState<CloudPack[]>([])
  const [branches, setBranches] = useState<CloudProject[]>([])
  const [snapshots, setSnapshots] = useState<CloudSnapshot[]>([])
  const [branchName, setBranchName] = useState("")
  const [snapshotLabel, setSnapshotLabel] = useState("")
  const [restoreAt, setRestoreAt] = useState("")
  const [currentVersion, setCurrentVersion] = useState<number | null>(null)
  const [members, setMembers] = useState<CloudMember[]>([])
  const [audit, setAudit] = useState<CloudAuditEvent[]>([])
  const [keys, setKeys] = useState<CloudKey[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState("")
  const [simRole, setSimRole] = useState<CloudRole>("editor")
  const [simAction, setSimAction] = useState<string>("write")
  const [currentPassword, setCurrentPassword] = useState("")
  const [newPassword, setNewPassword] = useState("")
  const [projectRules, setProjectRules] = useState<CloudRules | null>(null)
  const [rulePreset, setRulePreset] = useState("")
  const [ruleActor, setRuleActor] = useState<CloudRuleActor>("publishable")
  const [ruleAction, setRuleAction] = useState<CloudRuleAction>("create")
  const [ruleOwns, setRuleOwns] = useState(false)
  const [ruleResult, setRuleResult] = useState<{ allowed: boolean; reason: string } | null>(null)
  const [appUsers, setAppUsers] = useState<CloudAppUser[]>([])
  const [mfaStatus, setMfaStatus] = useState<CloudMfaStatus | null>(null)
  const [mfaPassword, setMfaPassword] = useState("")
  const [mfaCode, setMfaCode] = useState("")
  const [savedSetup] = useState<SavedMfaSetup | null>(() =>
    readSession<SavedMfaSetup>(MFA_SETUP_KEY),
  )
  const [mfaSecret, setMfaSecret] = useState(savedSetup?.secret ?? "")
  const [mfaUri, setMfaUri] = useState(savedSetup?.uri ?? "")
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>(
    () => readSession<string[]>(MFA_RECOVERY_KEY) ?? [],
  )

  const project = projects.find((p) => p.id === projectId) ?? projects[0] ?? null

  const loadSection = useCallback(async (pid: string) => {
    if (!pid) return
    if (section === "data") {
      setBranches(await listBranches(pid).catch(() => []))
      setSnapshots(await listSnapshots(pid).catch(() => []))
    }
    if (section === "storage") setObjects(await listObjects(pid))
    if (section === "realtime") {
      const result = await listPacks(pid)
      setPacks([...result.packs].reverse())
      setCurrentVersion(result.currentVersion)
    }
    if (section === "rules") {
      setMembers(await listMembers(pid).catch(() => []))
      setAudit(await listAudit(pid).catch(() => []))
      const rules = await getProjectRules(pid).catch(() => null)
      setProjectRules(rules)
      if (rules) setRulePreset(rules.preset)
      setRuleResult(null)
    }
    if (section === "auth") {
      setAppUsers(await listAppUsers(pid).catch(() => []))
      setMfaStatus(await getMfaStatus().catch(() => null))
    }
  }, [section])

  const load = useCallback(async () => {
    try {
      const [projectResult, usageResult, meResult] = await Promise.all([
        listProjects(), getUsage().catch(() => null), getMe().catch(() => null),
      ])
      setProjects(projectResult)
      setUsage(usageResult)
      setMe(meResult)
      const pid = projectResult.some((p) => p.id === projectId) ? projectId : projectResult[0]?.id ?? ""
      if (pid && pid !== projectId) setProjectId(pid)
      if (section === "auth") {
        setKeys(await listKeys().catch(() => []))
        setMfaStatus(await getMfaStatus().catch(() => null))
      }
      await loadSection(pid)
      setError("")
    } catch (err) {
      setError(errText(err, "This page could not load. Try again."))
    } finally {
      setLoading(false)
    }
  }, [loadSection, projectId, section])

  useEffect(() => {
    if (!getStoredCloudKey()) { window.location.assign("/login"); return }
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section])

  useEffect(() => {
    if (section !== "realtime" || !project) return
    const timer = window.setInterval(() => {
      if (document.hidden) return
      void loadSection(project.id).catch(() => {})
    }, 10000)
    return () => window.clearInterval(timer)
  }, [section, project, loadSection])

  const pickProject = (pid: string) => {
    setProjectId(pid)
    window.history.replaceState(null, "", `/cloud/${section}?project=${encodeURIComponent(pid)}`)
    setLoading(true)
    void loadSection(pid).catch((err) => setError(errText(err, "That project could not load."))).finally(() => setLoading(false))
  }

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

  const copy = async (text: string, label: string) => {
    try { await navigator.clipboard.writeText(text); setNotice(`${label} copied.`) }
    catch { setError("Copy failed. Select the text and copy it by hand.") }
  }

  const [head, accent, blurb] = TITLES[section]
  const simAllowed = RANK[simRole] >= NEED[simAction]

  return (
    <main className="cloud-page">
      <CloudTopbar theme={theme} toggle={toggle} go={go} email={getStoredCloudEmail() ?? ""} items={cloudNavItems(section)} />
      <div className="cloud-wrap">
        <div className="cloud-heading">
          <span className="cloud-kicker">RIZZBASE CLOUD</span>
          <h1>{head} <span>{accent}</span></h1>
          <p>{blurb}</p>
        </div>

        {section !== "auth" && projects.length > 0 ? (
          <section className="cloud-panel cloud-picker">
            <label>
              <span>PROJECT</span>
              <select value={project?.id ?? ""} onChange={(e) => pickProject(e.target.value)} aria-label="Project">
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}{p.role ? ` (${p.role})` : ""}</option>)}
              </select>
            </label>
            {project ? <button className="cloud-btn" type="button" onClick={() => void copy(project.id, "Project id")}>COPY PROJECT ID</button> : null}
          </section>
        ) : null}

        <Feedback message={error} kind="error" />
        <Feedback message={notice} kind="notice" />
        {loading ? <LiquidLoader label="Loading project…" /> : null}
        {busy ? <DotMatrixLoader label="Working on your project…" /> : null}
        {!loading && section !== "auth" && projects.length === 0 ? (
          <p className="cloud-empty">No projects yet. Create one on the Overview page, then push its .rizz file from Studio or an SDK.</p>
        ) : null}

        {section === "data" && project ? (
          <>
            <section className="cloud-panel">
              <div className="card-title"><span>{project.name.toUpperCase()}</span><b>{project.role ?? "MEMBER"}</b></div>
              <div className="cloud-rows">
                <div className="cloud-row"><span>Encrypted file size</span><b>{formatBytes(project.sizeBytes)}</b></div>
                <div className="cloud-row"><span>Version</span><b>{project.version}</b></div>
                <div className="cloud-row"><span>Created</span><b>{formatApiDate(project.createdAt)}</b></div>
                <div className="cloud-row"><span>Updated</span><b>{formatApiDate(project.updatedAt)}</b></div>
                {usage ? <div className="cloud-row"><span>Account storage</span><b>{formatBytes(usage.storageBytes)} of {formatBytes(usage.storageLimitBytes)}</b></div> : null}
              </div>
              <div className="cloud-actions">
                <button className="cloud-btn" type="button" disabled={busy === "dl" || project.sizeBytes === 0} onClick={() => {
                  setBusy("dl")
                  void downloadFile(project.id).then(({ blob }) => { saveBlob(blob, `${project.name.replace(/[^\w.-]+/g, "_")}.rizz`); setNotice("Encrypted file downloaded. Open it locally with your passphrase.") })
                    .catch((err) => setError(errText(err, "Download failed."))).finally(() => setBusy(""))
                }}>DOWNLOAD .RIZZ</button>
                <button className="cloud-btn" type="button" onClick={() => window.location.assign("/cloud")}>PUSH A FILE</button>
              </div>
              <p className="cloud-empty">To see records such as waitlist names, open the file in Studio or your app with the project passphrase. Names are never readable here, by design.</p>
            </section>
            <section className="cloud-panel">
              <div className="card-title"><span>SEALED BRANCHES AND PREVIEWS</span><b>{branches.length}</b></div>
              <p className="cloud-empty">Clone this sealed project, break things safely, then promote or discard. Preview projects delete themselves. Ciphertext only, your keys never leave your devices.</p>
              <div className="cloud-actions">
                <input className="cloud-field" value={branchName} onChange={(e) => setBranchName(e.target.value)} placeholder="feat/pharmacy-pos" aria-label="Branch name" />
                <button className="cloud-btn accent" type="button" disabled={!branchName || busy === "branch"} onClick={() => { setBusy("branch"); void createBranch(project.id, branchName).then(async () => { setNotice("Sealed branch created."); setBranchName(""); await loadSection(project.id) }).catch((err) => setError(errText(err, "Branch failed."))).finally(() => setBusy("")) }}>CREATE BRANCH</button>
                <button className="cloud-btn" type="button" disabled={!branchName || busy === "preview"} onClick={() => { setBusy("preview"); void createPreview(project.id, branchName).then(async () => { setNotice("Preview project created. It deletes itself in 72 hours."); setBranchName(""); await loadSection(project.id) }).catch((err) => setError(errText(err, "Preview failed."))).finally(() => setBusy("")) }}>CREATE PREVIEW</button>
              </div>
              <div className="cloud-rows">
                {branches.map((b) => (
                  <div className="cloud-row" key={b.id}>
                    <span>{b.branchName ?? b.name}<small>{b.kind} · v{b.version}{b.expiresAt ? ` · expires ${formatApiDate(b.expiresAt)}` : ""}</small></span>
                    <span className="cloud-row-actions">
                      {b.kind === "branch" ? <button className="cloud-btn" type="button" disabled={busy === b.id} onClick={() => { if (!window.confirm("Promote this branch over the main project? A safety snapshot is taken first.")) return; setBusy(b.id); void promoteBranch(project.id, b.id).then(async () => { setNotice("Branch promoted. Safety snapshot saved."); await load() }).catch((err) => setError(errText(err, "Promote failed."))).finally(() => setBusy("")) }}>PROMOTE</button> : null}
                      <button className="cloud-btn danger" type="button" disabled={busy === b.id} onClick={() => { if (!window.confirm("Discard this sealed clone?")) return; setBusy(b.id); void discardBranch(project.id, b.id).then(async () => { setNotice("Clone discarded."); await loadSection(project.id) }).catch((err) => setError(errText(err, "Discard failed."))).finally(() => setBusy("")) }}>DISCARD</button>
                    </span>
                  </div>
                ))}
              </div>
            </section>
            <section className="cloud-panel">
              <div className="card-title"><span>SNAPSHOTS AND RESTORE</span><b>{snapshots.length}</b></div>
              <p className="cloud-empty">One click sealed backup with hash proof. Restore rolls back to a snapshot or the nearest history point at or before a minute. A safety snapshot is taken before every restore.</p>
              <div className="cloud-actions">
                <input className="cloud-field" value={snapshotLabel} onChange={(e) => setSnapshotLabel(e.target.value)} placeholder="Before risky release" aria-label="Snapshot label" />
                <button className="cloud-btn accent" type="button" disabled={busy === "snapshot"} onClick={() => { setBusy("snapshot"); void createSnapshot(project.id, snapshotLabel || "Snapshot").then(async () => { setNotice("Sealed snapshot created and verified."); setSnapshotLabel(""); await loadSection(project.id) }).catch((err) => setError(errText(err, "Snapshot failed."))).finally(() => setBusy("")) }}>SNAPSHOT NOW</button>
                <input className="cloud-field" type="datetime-local" value={restoreAt} onChange={(e) => setRestoreAt(e.target.value)} aria-label="Restore to minute" />
                <button className="cloud-btn" type="button" disabled={!restoreAt || busy === "pitr"} onClick={() => { if (!window.confirm("Restore to that minute? A safety snapshot is taken first.")) return; setBusy("pitr"); void restorePointInTime(project.id, new Date(restoreAt).toISOString()).then(async () => { setNotice("Project restored to that minute."); await load() }).catch((err) => setError(errText(err, "Restore failed."))).finally(() => setBusy("")) }}>RESTORE TO MINUTE</button>
              </div>
              <div className="cloud-rows">
                {snapshots.slice(0, 20).map((snap) => (
                  <div className="cloud-row" key={snap.id}>
                    <span>{snap.label}<small>{snap.kind} · v{snap.projectVersion} · {formatBytes(snap.sizeBytes)} · {snap.proof?.verified ? "proof verified" : "proof pending"} · {formatApiDate(snap.createdAt)}</small></span>
                    <span className="cloud-row-actions">
                      <button className="cloud-btn" type="button" disabled={busy === snap.id} onClick={() => { if (!window.confirm("Restore this snapshot? A safety snapshot is taken first.")) return; setBusy(snap.id); void restoreSnapshot(project.id, snap.id).then(async () => { setNotice("Snapshot restored with proof."); await load() }).catch((err) => setError(errText(err, "Restore failed."))).finally(() => setBusy("")) }}>RESTORE</button>
                      <button className="cloud-btn danger" type="button" disabled={busy === snap.id} onClick={() => { if (!window.confirm("Delete this snapshot?")) return; setBusy(snap.id); void deleteSnapshot(project.id, snap.id).then(async () => { setNotice("Snapshot deleted."); await loadSection(project.id) }).catch((err) => setError(errText(err, "Delete failed."))).finally(() => setBusy("")) }}>DELETE</button>
                    </span>
                  </div>
                ))}
              </div>
            </section>
            <section className="cloud-panel">
              <div className="card-title"><span>CONNECT YOUR APP</span><b>API KEY</b></div>
              <p className="cloud-empty">Create a key on the API Keys page, set it as an environment variable on your app server, for example in Vercel, and keep it out of browser code. Your server writes through the SDK, the SDK seals every record before upload, and only ciphertext reaches the cloud.</p>
              <pre className="cloud-code">{`RIZZBASE_API_KEY=your_key_here\nRIZZBASE_PROJECT_ID=${project.id}`}</pre>
              <div className="cloud-actions">
                <button className="cloud-btn accent" type="button" onClick={() => window.location.assign("/cloud/keys")}>GET AN API KEY</button>
                <button className="cloud-btn" type="button" onClick={() => void copy(`RIZZBASE_PROJECT_ID=${project.id}`, "Project line")}>COPY ENV LINE</button>
              </div>
            </section>
            <section className="cloud-panel">
              <div className="card-title"><span>ALL PROJECTS</span><b>{projects.length}</b></div>
              <div className="cloud-rows">
                {projects.map((p) => (
                  <button key={p.id} type="button" className="cloud-row cloud-row-btn" onClick={() => pickProject(p.id)}>
                    <span>{p.name}</span><b>{formatBytes(p.sizeBytes)} · v{p.version}</b>
                  </button>
                ))}
              </div>
            </section>
          </>
        ) : null}

        {section === "storage" && project ? (
          <section className="cloud-panel">
            <div className="card-title"><span>OBJECTS</span><b>{objects.length}</b></div>
            {objects.length === 0 ? <p className="cloud-empty">No storage objects yet. Your app uploads sealed files through the SDK. Each object can be up to 25 MB and counts against your storage allowance.</p> : (
              <div className="cloud-rows">
                {objects.map((object) => (
                  <div className="cloud-row" key={object.id}>
                    <span className="cloud-mono">{object.id}<small>{formatBytes(object.sizeBytes)} · updated {formatApiDate(object.updatedAt)}</small></span>
                    <span className="cloud-row-actions">
                      <button className="cloud-btn" type="button" disabled={busy === object.id} onClick={() => {
                        setBusy(object.id)
                        void downloadObject(project.id, object.id).then((blob) => { saveBlob(blob, `${object.id}.sealed`); setNotice("Sealed object downloaded. Decrypt it locally with your project key.") })
                          .catch((err) => setError(errText(err, "Download failed."))).finally(() => setBusy(""))
                      }}>DOWNLOAD</button>
                      <button className="cloud-btn danger" type="button" disabled={busy === object.id || project.role === "viewer"} onClick={() => {
                        if (!window.confirm(`Delete object ${object.id}? The sealed bytes are removed and the space returns to your allowance.`)) return
                        setBusy(object.id)
                        void deleteObject(project.id, object.id).then(async () => { setNotice("Object deleted."); await loadSection(project.id) })
                          .catch((err) => setError(errText(err, "Delete failed."))).finally(() => setBusy(""))
                      }}>DELETE</button>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : null}

        {section === "realtime" && project ? (
          <section className="cloud-panel">
            <div className="card-title"><span>CHANGE PACKS</span><b>{currentVersion === null ? "" : `VERSION ${currentVersion}`}</b></div>
            <p className="cloud-empty">This list refreshes every 10 seconds. Live notices carry only pack id, version and device label, never record content. A device that misses a notice catches up from this pack list, so a missed notice is never data loss.</p>
            {packs.length === 0 ? <p className="cloud-empty">No change packs yet. When a device syncs through the SDK, its sealed pack lands here as the next version.</p> : (
              <div className="cloud-rows">
                {packs.map((pack) => (
                  <div className="cloud-row" key={pack.id}>
                    <span>Version {pack.version}<small>from version {pack.baseVersion} · device {pack.deviceId} · {formatApiDate(pack.createdAt)}</small></span>
                    <b>{formatBytes(pack.sizeBytes)}</b>
                  </div>
                ))}
              </div>
            )}
            <div className="cloud-actions">
              <button className="cloud-btn" type="button" onClick={() => void loadSection(project.id).then(() => setNotice("Pack list refreshed.")).catch((err) => setError(errText(err, "Refresh failed.")))}>REFRESH NOW</button>
            </div>
          </section>
        ) : null}

        {section === "rules" && project ? (
          <>
            <section className="cloud-panel">
              <div className="card-title"><span>ROLE MATRIX</span><b>DENY BY DEFAULT</b></div>
              <div className="cloud-rows">
                {ACTIONS.map(([action, label]) => (
                  <div className="cloud-row" key={action}><span>{label}</span><b>{action === "read" ? "Owner, editor, viewer" : action === "write" ? "Owner, editor" : "Owner only"}</b></div>
                ))}
                <div className="cloud-row"><span>Anyone not a member</span><b>Sees the same answer as a missing project</b></div>
              </div>
              <p className="cloud-empty">Presets in plain words. Private app: only you as owner. Shared workspace: trusted people as editors. Read only sharing: viewers who can pull but never push. Set people and roles on the Members page.</p>
              <div className="cloud-actions">
                <button className="cloud-btn accent" type="button" onClick={() => window.location.assign(`/cloud/members?project=${encodeURIComponent(project.id)}`)}>MANAGE MEMBERS</button>
              </div>
            </section>
            <section className="cloud-panel">
              <div className="card-title"><span>RULE SIMULATOR</span><b>TRY IT</b></div>
              <div className="cloud-picker">
                <label><span>ROLE</span>
                  <select value={simRole} onChange={(e) => setSimRole(e.target.value as CloudRole)} aria-label="Simulated role">
                    <option value="owner">Owner</option><option value="editor">Editor</option><option value="viewer">Viewer</option>
                  </select>
                </label>
                <label><span>ACTION</span>
                  <select value={simAction} onChange={(e) => setSimAction(e.target.value)} aria-label="Simulated action">
                    {ACTIONS.map(([action, label]) => <option key={action} value={action}>{label}</option>)}
                  </select>
                </label>
              </div>
              <p className={simAllowed ? "cloud-notice micro-toast" : "cloud-error micro-toast micro-shake"} role="status">
                {simAllowed ? `Allowed. A ${simRole} may do this on ${project.name}.` : `Denied. A ${simRole} may not do this. The server answers 403 and stores nothing.`}
              </p>
            </section>
            <section className="cloud-panel">
              <div className="card-title"><span>APP RULE PRESET</span><b>{projectRules?.preset ?? "LOADING"}</b></div>
              <div className="cloud-editor-body cloud-rules-grid">
                <p className="cloud-empty">Choose how publishable keys, app users, secret keys and dashboard members may act on sealed records. The server checks the actor and ownership labels. It still cannot read record bodies.</p>
                {projectRules ? projectRules.presets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={`cloud-preset-btn${rulePreset === preset.id ? " active" : ""}`}
                    aria-pressed={rulePreset === preset.id}
                    onClick={() => setRulePreset(preset.id)}
                  >
                    <span>{preset.label}</span>
                    <small>{preset.description}</small>
                  </button>
                )) : <p className="cloud-empty">Rule presets could not load for this project yet.</p>}
                <div className="cloud-actions">
                  <button className="cloud-btn accent" type="button" disabled={!projectRules || !rulePreset || busy === "rules" || project.role !== "owner"} onClick={() => {
                    setBusy("rules")
                    void updateProjectRules(project.id, rulePreset)
                      .then((rules) => { setProjectRules(rules); setRulePreset(rules.preset); setNotice("Rule preset saved.") })
                      .catch((err) => setError(errText(err, "That rule preset could not be saved.")))
                      .finally(() => setBusy(""))
                  }}>{busy === "rules" ? "SAVING…" : "SAVE PRESET"}</button>
                </div>
                {project.role !== "owner" ? <p className="cloud-empty">Only the project owner may change the preset.</p> : null}
              </div>
            </section>
            <section className="cloud-panel">
              <div className="card-title"><span>SERVER RULE SIMULATOR</span><b>TRY IT</b></div>
              <div className="cloud-editor-body cloud-editor-form">
                <div className="cloud-editor-three">
                  <label className="cloud-field" htmlFor="rule-actor"><span>ACTOR</span>
                    <select id="rule-actor" value={ruleActor} onChange={(e) => setRuleActor(e.target.value as CloudRuleActor)}>
                      <option value="publishable">Publishable key</option>
                      <option value="app_user">App user</option>
                      <option value="secret">Secret key</option>
                      <option value="dashboard">Dashboard member</option>
                    </select>
                  </label>
                  <label className="cloud-field" htmlFor="rule-action"><span>ACTION</span>
                    <select id="rule-action" value={ruleAction} onChange={(e) => setRuleAction(e.target.value as CloudRuleAction)}>
                      <option value="create">Create</option>
                      <option value="read">Read</option>
                      <option value="update">Update</option>
                      <option value="delete">Delete</option>
                    </select>
                  </label>
                  <label className="cloud-check">
                    <input type="checkbox" checked={ruleOwns} onChange={(e) => setRuleOwns(e.target.checked)} />
                    <span>Actor owns the record</span>
                  </label>
                </div>
                <div className="cloud-actions">
                  <button className="cloud-btn" type="button" disabled={!rulePreset || busy === "simulate"} onClick={() => {
                    setBusy("simulate")
                    void simulateProjectRules(project.id, { preset: rulePreset, actor: ruleActor, action: ruleAction, ownsRecord: ruleOwns })
                      .then(setRuleResult)
                      .catch((err) => setError(errText(err, "That rule check could not run.")))
                      .finally(() => setBusy(""))
                  }}>{busy === "simulate" ? "CHECKING…" : "CHECK RULE"}</button>
                </div>
                {ruleResult ? (
                  <p className={ruleResult.allowed ? "cloud-notice micro-toast" : "cloud-error micro-toast micro-shake"} role="status">
                    {ruleResult.allowed ? "Allowed. " : "Denied. "}{ruleResult.reason}
                  </p>
                ) : null}
              </div>
            </section>
            <section className="cloud-panel">
              <div className="card-title"><span>MEMBERS</span><b>{members.length}</b></div>
              {members.length === 0 ? <p className="cloud-empty">Members load for project members. Owners manage the list on the Members page.</p> : (
                <div className="cloud-rows">{members.map((m) => <div className="cloud-row" key={m.userId}><span>{m.email}</span><b>{m.role}</b></div>)}</div>
              )}
            </section>
            <section className="cloud-panel">
              <div className="card-title"><span>AUDIT LOG</span><b>{audit.length}</b></div>
              {audit.length === 0 ? <p className="cloud-empty">No audit events shown. The audit log is owner only and records membership and access changes.</p> : (
                <div className="cloud-rows">{audit.map((event) => <div className="cloud-row" key={event.id}><span>{event.action}{event.detail ? ` · ${event.detail}` : ""}</span><b>{formatApiDate(event.createdAt)}</b></div>)}</div>
              )}
            </section>
          </>
        ) : null}

        {section === "auth" ? (
          <>
            <section className="cloud-panel">
              <div className="card-title"><span>YOUR ACCOUNT</span><b>{me?.emailVerified ? "VERIFIED" : "CHECK EMAIL"}</b></div>
              <div className="cloud-rows">
                <div className="cloud-row"><span>Email</span><b>{me?.email ?? getStoredCloudEmail() ?? ""}</b></div>
                <div className="cloud-row"><span>Email verified</span><b>{me?.emailVerified ? "Yes" : "Not yet"}</b></div>
                <div className="cloud-row"><span>Account created</span><b>{me ? formatApiDate(me.createdAt) : ""}</b></div>
                <div className="cloud-row"><span>Dashboard session</span><b>One live session, expires in 30 days, log out revokes it</b></div>
                <div className="cloud-row"><span>API keys</span><b>{keys.filter((k) => !k.revokedAt).length} active</b></div>
              </div>
              <div className="cloud-actions">
                {me && !me.emailVerified ? (
                  <button className="cloud-btn" type="button" disabled={busy === "verify"} onClick={() => {
                    setBusy("verify")
                    void resendVerification().then((r) => setNotice(r.alreadyVerified ? "Your email is already verified." : r.emailSent ? "Verification link sent. It works once and expires in 24 hours." : "A fresh link was created, but email sending is not configured yet."))
                      .catch((err) => setError(errText(err, "The verification email could not be sent."))).finally(() => setBusy(""))
                  }}>RESEND VERIFICATION</button>
                ) : null}
                <button className="cloud-btn accent" type="button" onClick={() => window.location.assign("/cloud/keys")}>MANAGE API KEYS</button>
                <button className="cloud-btn" type="button" onClick={() => window.location.assign("/cloud/members")}>PROJECT MEMBERS</button>
              </div>
              <p className="cloud-empty">Keys belong on your app server, never in browser code or a public repo. A revoked key fails at once on every route. Your project passphrase is separate and never leaves your devices.</p>
            </section>
            <section className="cloud-panel">
              <div className="card-title"><span>APP USERS</span><b>{appUsers.length}</b></div>
              <div className="cloud-editor-body cloud-app-users">
                {projects.length > 0 ? (
                  <label className="cloud-field" htmlFor="app-users-project"><span>PROJECT</span>
                    <select id="app-users-project" value={project?.id ?? ""} onChange={(e) => pickProject(e.target.value)}>
                      {projects.map((p) => <option key={p.id} value={p.id}>{p.name}{p.role ? ` (${p.role})` : ""}</option>)}
                    </select>
                  </label>
                ) : null}
                <p className="cloud-empty">People who sign in to your app. Disable blocks new sign in. Revoke sessions signs current devices out. Delete removes the app user record.</p>
                {appUsers.length === 0 ? <p className="cloud-empty">No app users yet. Import them on the Migrate page or let your app create them.</p> : (
                  <div className="cloud-rows">
                    {appUsers.map((user) => {
                      const label = user.email ?? (user.isAnonymous ? "Anonymous user" : user.id)
                      const disabled = user.status.toLowerCase() === "disabled"
                      return (
                        <div className="cloud-row" key={user.id}>
                          <span>{label}<small>{user.status} · {user.source ?? "Rizzbase"} · created {formatApiDate(user.createdAt)} · last sign in {formatApiDate(user.lastLoginAt)}{user.externalId ? ` · external id ${user.externalId}` : ""}</small></span>
                          <span className="cloud-row-actions">
                            <button className="cloud-btn" type="button" disabled={!project || busy === user.id} onClick={() => {
                              if (!project) return
                              setBusy(user.id)
                              void (disabled ? enableAppUser(project.id, user.id) : disableAppUser(project.id, user.id))
                                .then(async () => { setNotice(disabled ? "App user enabled." : "App user disabled."); await loadSection(project.id) })
                                .catch((err) => setError(errText(err, "That app user could not be updated.")))
                                .finally(() => setBusy(""))
                            }}>{disabled ? "ENABLE" : "DISABLE"}</button>
                            <button className="cloud-btn" type="button" disabled={!project || busy === user.id} onClick={() => {
                              if (!project) return
                              setBusy(user.id)
                              void revokeAppUserSessions(project.id, user.id)
                                .then(() => setNotice("App user sessions revoked."))
                                .catch((err) => setError(errText(err, "Those sessions could not be revoked.")))
                                .finally(() => setBusy(""))
                            }}>REVOKE SESSIONS</button>
                            <button className="cloud-btn danger" type="button" disabled={!project || busy === user.id} onClick={() => {
                              if (!project || !window.confirm(`Delete app user ${label}? Their sign in record is removed.`)) return
                              setBusy(user.id)
                              void deleteAppUser(project.id, user.id)
                                .then(async () => { setNotice("App user deleted."); await loadSection(project.id) })
                                .catch((err) => setError(errText(err, "That app user could not be deleted.")))
                                .finally(() => setBusy(""))
                            }}>DELETE</button>
                          </span>
                        </div>
                      )
                    })}
                  </div>
                )}
                <div className="cloud-actions">
                  <button className="cloud-btn" type="button" onClick={() => window.location.assign("/cloud/migrate")}>IMPORT APP USERS</button>
                  <button className="cloud-btn" type="button" disabled={!project} onClick={() => { if (project) void loadSection(project.id).then(() => setNotice("App users refreshed.")).catch((err) => setError(errText(err, "App users could not refresh."))) }}>REFRESH</button>
                </div>
              </div>
            </section>

            <section className="cloud-panel">
              <div className="card-title"><span>TWO FACTOR SIGN IN</span><b>{mfaStatus?.enabled ? "ON" : "OFF"}</b></div>
              <div className="cloud-editor-body">
                <p className="cloud-empty">
                  {mfaStatus?.enabled
                    ? `Authenticator code required at sign in. ${mfaStatus.recoveryCodesRemaining} recovery codes left.`
                    : mfaStatus && !mfaStatus.configured
                      ? "Two factor sign in is built but the server sealing secret is not set yet, so enrollment is closed."
                      : "Add an authenticator app code on top of your password. The secret is sealed on the server and shown once."}
                </p>
                {mfaSecret ? (
                  <>
                    <p className="cloud-empty">Scan this QR code with your authenticator app, then enter the current code. On this phone, the button opens your authenticator instead. The setup key below works too if scanning is not possible.</p>
                    <div style={{ display: "flex", justifyContent: "center", padding: "6px 0 2px" }}>
                      <QrCode value={mfaUri} label="QR code to add Rizzbase to your authenticator app" />
                    </div>
                    <p className="cloud-empty" style={{ wordBreak: "break-all" }}><code>{mfaSecret.replace(/(.{4})/g, "$1 ").trim()}</code></p>
                    <div className="cloud-actions">
                      <a className="cloud-btn accent" href={mfaUri}>OPEN AUTHENTICATOR</a>
                      <button className="cloud-btn" type="button" onClick={() => { void navigator.clipboard?.writeText(mfaSecret); setNotice("Setup key copied.") }}>COPY KEY</button>
                      <button className="cloud-btn" type="button" onClick={() => { setMfaSecret(""); setMfaUri(""); setMfaCode(""); writeSession(MFA_SETUP_KEY, null); setNotice("Setup cancelled. Start again when ready.") }}>CANCEL SETUP</button>
                    </div>
                    <p className="cloud-empty">Switching apps is safe. This setup stays on this tab until you confirm or cancel, even if the page reloads.</p>
                  </>
                ) : null}
                {recoveryCodes.length > 0 ? (
                  <>
                    <p className="cloud-empty">Recovery codes. Save them now, each works once and they will not be shown again. Download the file or copy them, then move your copy offline or into a password manager. The file is plain text, so do not leave it sitting in Downloads.</p>
                    <p className="cloud-empty" style={{ whiteSpace: "pre-wrap", wordBreak: "break-all" }}><code>{recoveryCodes.join("\n")}</code></p>
                    <div className="cloud-actions">
                      <button className="cloud-btn accent" type="button" onClick={() => { downloadRecoveryCodes(recoveryCodes, me?.email ?? getStoredCloudEmail() ?? ""); setNotice("Recovery codes file downloaded. Move it offline or into a password manager, then delete it from Downloads.") }}>DOWNLOAD RECOVERY CODES</button>
                      <button className="cloud-btn" type="button" onClick={() => { void navigator.clipboard?.writeText(recoveryCodes.join("\n")); setNotice("Recovery codes copied.") }}>COPY RECOVERY CODES</button>
                      <button className="cloud-btn" type="button" onClick={() => { setRecoveryCodes([]); writeSession(MFA_RECOVERY_KEY, null); setNotice("Recovery codes hidden. Keep your saved copy safe.") }}>I SAVED THEM</button>
                    </div>
                  </>
                ) : null}
                <form className="cloud-form" onSubmit={(event: FormEvent) => {
                  event.preventDefault()
                  setBusy("mfa")
                  const action = mfaSecret
                    ? confirmMfa(mfaCode.trim()).then((r) => {
                        setRecoveryCodes(r.recoveryCodes); writeSession(MFA_RECOVERY_KEY, r.recoveryCodes)
                        setMfaSecret(""); setMfaUri(""); writeSession(MFA_SETUP_KEY, null)
                        setMfaCode(""); setMfaPassword(""); setNotice("Two factor sign in is on. Save your recovery codes.")
                      })
                    : mfaStatus?.enabled
                      ? disableMfa(mfaPassword, mfaCode.trim()).then(() => {
                          setMfaCode(""); setMfaPassword(""); setRecoveryCodes([]); writeSession(MFA_RECOVERY_KEY, null)
                          setNotice("Two factor sign in is off.")
                        })
                      : enrollMfa(mfaPassword).then((r) => {
                          setMfaSecret(r.secret); setMfaUri(r.otpauthUri); setMfaPassword("")
                          writeSession(MFA_SETUP_KEY, { secret: r.secret, uri: r.otpauthUri })
                          setNotice("QR code ready. Scan it with your authenticator, then confirm with a code.")
                        })
                  void action
                    .then(async () => setMfaStatus(await getMfaStatus().catch(() => mfaStatus)))
                    .catch((err) => setError(errText(err, "Two factor sign in could not be updated.")))
                    .finally(() => setBusy(""))
                }}>
                  {!mfaSecret ? (
                    <label><span>PASSWORD</span><input type="password" autoComplete="current-password" required value={mfaPassword} onChange={(e) => setMfaPassword(e.target.value)} /></label>
                  ) : null}
                  {mfaSecret || mfaStatus?.enabled ? (
                    <label><span>{mfaStatus?.enabled && !mfaSecret ? "CODE OR RECOVERY CODE" : "AUTHENTICATOR CODE"}</span><input type="text" inputMode="numeric" autoComplete="one-time-code" required value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} placeholder="6 digit code" /></label>
                  ) : null}
                  <button className="btn" type="submit" disabled={busy === "mfa" || (mfaStatus !== null && !mfaStatus.configured && !mfaStatus.enabled)}>
                    {busy === "mfa" ? "WORKING…" : mfaSecret ? "CONFIRM AND TURN ON" : mfaStatus?.enabled ? "TURN OFF" : "SET UP TWO FACTOR"}
                  </button>
                </form>
                {mfaStatus?.enabled ? (
                  <form className="cloud-form" onSubmit={(event: FormEvent) => {
                    event.preventDefault()
                    setBusy("mfa-recovery")
                    void regenerateMfaRecovery(mfaPassword, mfaCode.trim())
                      .then(async (r) => {
                        setRecoveryCodes(r.recoveryCodes); writeSession(MFA_RECOVERY_KEY, r.recoveryCodes)
                        setMfaPassword(""); setMfaCode("")
                        setNotice("New recovery codes ready. Old codes no longer work.")
                        setMfaStatus(await getMfaStatus().catch(() => mfaStatus))
                      })
                      .catch((err) => setError(errText(err, "Recovery codes could not be replaced.")))
                      .finally(() => setBusy(""))
                  }}>
                    <p className="cloud-empty">Replace recovery codes with your password and a current code in the fields above.</p>
                    <button className="cloud-btn" type="submit" disabled={busy === "mfa-recovery"}>
                      {busy === "mfa-recovery" ? "WORKING…" : "REPLACE RECOVERY CODES"}
                    </button>
                  </form>
                ) : null}
              </div>
            </section>
            <section className="cloud-panel">
              <div className="card-title"><span>CHANGE PASSWORD</span><b>ACCOUNT</b></div>
              <form className="cloud-form" onSubmit={(event: FormEvent) => {
                event.preventDefault()
                setBusy("password")
                void changePassword(currentPassword, newPassword).then(() => { setCurrentPassword(""); setNewPassword(""); setNotice("Password changed.") })
                  .catch((err) => setError(errText(err, "The password could not be changed."))).finally(() => setBusy(""))
              }}>
                <label><span>CURRENT PASSWORD</span><input type="password" autoComplete="current-password" required value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} /></label>
                <label><span>NEW PASSWORD</span><input type="password" autoComplete="new-password" required minLength={10} maxLength={128} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="10 to 128 characters" /></label>
                <button className="btn" type="submit" disabled={busy === "password"}>{busy === "password" ? "CHANGING…" : "CHANGE PASSWORD"}</button>
              </form>
            </section>
          </>
        ) : null}
      </div>
    </main>
  )
}
