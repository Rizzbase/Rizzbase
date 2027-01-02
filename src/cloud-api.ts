// Typed client for the Rizzbase mini cloud API (api.rizzbase.tech).
// Shaped like src/studio-api.ts: one module, plain functions, typed results.
// The dashboard session lives in an httpOnly cookie set by the API,
// never in script readable storage. Local storage holds only the
// email and a non secret signed in marker for route guards.

export interface CloudUser {
  id: string
  email: string
  createdAt: string
  emailVerified?: boolean
  emailVerifiedAt?: string | null
  mustChangePassword?: boolean
  adminRole?: AdminRole | null
  mfaEnabled?: boolean
}

export type CloudRole = "owner" | "editor" | "viewer"

export interface CloudMember {
  userId: string
  email: string
  role: CloudRole
  createdAt: string
}

export interface CloudAuditEvent {
  id: string
  action: string
  actorUserId: string
  targetUserId: string | null
  detail: string | null
  createdAt: string
}

export interface CloudProject {
  id: string
  name: string
  sizeBytes: number
  version: number
  createdAt: string
  updatedAt: string
  role?: CloudRole
  organisationId?: string | null
  kind?: "main" | "branch" | "preview"
  parentProjectId?: string | null
  branchName?: string | null
  expiresAt?: string | null
  promotedAt?: string | null
  sourceVersion?: number | null
}

export interface CloudSnapshot {
  id: string; projectId: string; label: string; kind: string
  projectVersion: number; sizeBytes: number; sha256: string | null
  recordCount: number; objectCount: number; packCount: number
  verifiedAt: string | null; createdAt: string
  proof?: { verified: boolean; sha256?: string | null }
}

export interface CloudPayAsYouGo {
  enabled: boolean; monthlyCapCents: number | null; currency: string
  monthlyCapNgnKobo?: number | null; ngnPerUsd?: number
  estimateCentsThisMonth: number; estimateLinesCents: Record<string, number>
  estimateNgnKoboThisMonth?: number; estimateLinesNgnKobo?: Record<string, number>
  rates: Record<string, unknown>; charging: string; note: string
  cap?: { capped: boolean; percentOfCap: number | null; action: string }
}

export interface CloudKey {
  id: string
  name: string
  createdAt: string
  lastUsedAt: string | null
  revokedAt: string | null
}

export interface IssuedCloudKey {
  id: string
  name: string
  apiKey: string
  createdAt?: string
}

export interface CloudPlanLimit {
  projectLimit: number
  storageLimitBytes: number
  teamSeatsPerProject: number | null
  projectKeysPerProject: number | null
  inactivityPause: boolean
  dollarPrice: string
  nairaPrice: string
  renewal: string
}

export interface CloudUsage {
  plan?: "free" | "pro"
  projectCount: number
  memberProjectCount?: number
  projectLimit: number
  storageBytes: number
  storageLimitBytes: number
  storage?: {
    projectFileBytes: number
    sealedObjectBytes: number
    sealedRecordBytes: number
  }
  sealedRecordCount?: number
  collectionCount?: number
  activeAccountKeys?: number
  activeProjectKeys?: number
  activeAgentKeys?: number
  teamMemberCount?: number
  appUserCount?: number
  lastWriteAt?: string | null
  limits?: { free: CloudPlanLimit; pro: CloudPlanLimit }
  sealedBoundary?: {
    serverReadsRecordContent: boolean
    dashboardReadsRecordContent: boolean
    storedForms: string[]
    metadataOnly: string[]
  }
  billing?: { dollar: string; nigeria: string; lapse: string }
  branches?: { count: number; previews: number; limits: Record<string, number> }
  snapshots?: { count: number; bytes: number }
  seats?: { count: number; limit: number | null; note: string }
  sync?: { opsThisMonth: number; bandwidthBytesThisMonth: number }
  payAsYouGo?: CloudPayAsYouGo
}

export interface CloudAuthResult {
  user: CloudUser
  key: IssuedCloudKey
}

export interface CloudMfaChallenge {
  mfaRequired: true
}

export interface CloudMfaStatus {
  enabled: boolean
  pending: boolean
  configured: boolean
  recoveryCodesRemaining: number
  enabledAt: string | null
}

export class CloudApiError extends Error {
  code: string
  status: number

  constructor(code: string, message: string, status: number) {
    super(message)
    this.name = "CloudApiError"
    this.code = code
    this.status = status
  }
}

// Pinned in code. A stored override could send session traffic to
// another server, so no override is read ever again.
const DEFAULT_API_BASE = "https://api.rizzbase.tech"
const KEY_STORAGE = "rizzbase-cloud-key"
const EMAIL_STORAGE = "rizzbase-cloud-email"
const SESSION_MARKER = "cookie"

export function cloudApiBase(): string {
  return DEFAULT_API_BASE
}

export function getStoredCloudKey(): string | null {
  const stored = localStorage.getItem(KEY_STORAGE)
  if (!stored) return null
  // Sessions stored by older builds were raw tokens. They still work
  // as header auth until the next login replaces them with the
  // cookie marker, so nobody is signed out by this change.
  return stored
}

export function getStoredCloudEmail(): string | null {
  return localStorage.getItem(EMAIL_STORAGE)
}

export function storeCloudSession(email: string, _apiKey?: string): void {
  // The token itself is in the httpOnly cookie. Only the marker rests
  // here, so script injection finds nothing worth stealing.
  localStorage.setItem(KEY_STORAGE, SESSION_MARKER)
  localStorage.setItem(EMAIL_STORAGE, email)
  localStorage.removeItem("rizzbase-cloud-api-base")
}

export function clearCloudSession(): void {
  localStorage.removeItem(KEY_STORAGE)
  localStorage.removeItem(EMAIL_STORAGE)
}

function goToLogin(): void {
  if (window.location.pathname !== "/login") {
    window.location.assign("/login")
  }
}

// Shared failure path: a 401 on an authed call means the stored key stopped
// working, so the session is cleared and the browser lands on log in.
function handleUnauthorized(auth: boolean): void {
  if (!auth) return
  clearCloudSession()
  goToLogin()
}

async function readError(response: Response): Promise<CloudApiError> {
  let code = "REQUEST_FAILED"
  let message = `The cloud API answered with status ${response.status}.`
  try {
    const body = (await response.json()) as {
      error?: { code?: string; message?: string }
    }
    if (body.error?.code) code = body.error.code
    if (body.error?.message) message = body.error.message
  } catch {
    // Non JSON error body: keep the generic message.
  }
  return new CloudApiError(code, message, response.status)
}

interface RequestOptions {
  method?: string
  body?: unknown
  auth?: boolean
  headers?: Record<string, string>
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const auth = options.auth !== false
  const headers: Record<string, string> = { ...(options.headers ?? {}) }
  if (options.body !== undefined) headers["Content-Type"] = "application/json"
  if (auth) {
    const key = getStoredCloudKey()
    if (key && key !== SESSION_MARKER) headers["X-Api-Key"] = key
  }
  const response = await fetch(`${cloudApiBase()}${path}`, {
    credentials: "include",
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  })
  if (!response.ok) {
    if (response.status === 401) handleUnauthorized(auth)
    throw await readError(response)
  }
  return (await response.json()) as T
}

export async function signup(
  email: string,
  password: string,
  turnstileToken?: string,
): Promise<CloudAuthResult> {
  const body: Record<string, unknown> = { email, password }
  if (turnstileToken) body.turnstileToken = turnstileToken
  return request<CloudAuthResult>("/auth/signup", {
    method: "POST",
    body,
    auth: false,
  })
}

export async function login(
  email: string,
  password: string,
): Promise<CloudAuthResult | CloudMfaChallenge> {
  return request<CloudAuthResult | CloudMfaChallenge>("/auth/login", {
    method: "POST",
    body: { email, password },
    auth: false,
  })
}

// The challenge token lives in an httpOnly cookie set by the login
// call. Page script sends only the code, so no credential is ever
// held or stored by the browser tab.
export async function loginMfa(code: string): Promise<CloudAuthResult> {
  return request<CloudAuthResult>("/auth/mfa/login", {
    method: "POST",
    body: { code },
    auth: false,
  })
}

export async function getMfaChallengeStatus(): Promise<{
  pending: boolean
  email?: string
  expiresAt?: string
}> {
  return request("/auth/mfa/challenge", { auth: false })
}

export async function getMfaStatus(): Promise<CloudMfaStatus> {
  return request<CloudMfaStatus>("/auth/mfa/status")
}

export async function enrollMfa(
  password: string,
): Promise<{ secret: string; otpauthUri: string }> {
  return request("/auth/mfa/enroll", { method: "POST", body: { password } })
}

export async function confirmMfa(
  code: string,
): Promise<{ ok: boolean; enabled: boolean; recoveryCodes: string[] }> {
  return request("/auth/mfa/confirm", { method: "POST", body: { code } })
}

export async function disableMfa(
  password: string,
  code: string,
): Promise<{ ok: boolean; enabled: boolean }> {
  return request("/auth/mfa/disable", {
    method: "POST",
    body: { password, code },
  })
}

export async function regenerateMfaRecovery(
  password: string,
  code: string,
): Promise<{ ok: boolean; recoveryCodes: string[] }> {
  return request("/auth/mfa/recovery/regenerate", {
    method: "POST",
    body: { password, code },
  })
}

// Log out revokes the dashboard session on the server first (best
// effort), then clears local storage and routes to log in. Login
// rotates a session token and never mints an API key.
export async function logout(): Promise<void> {
  try {
    await request<{ ok: boolean }>("/auth/logout", { method: "POST", body: {} })
  } catch {
    // Best effort: a dead session or an offline API must not block log out.
  }
  clearCloudSession()
  goToLogin()
}

export async function getMe(): Promise<CloudUser> {
  const body = await request<{ user: CloudUser }>("/auth/me")
  return body.user
}

export async function verifyEmail(token: string): Promise<CloudUser | null> {
  const body = await request<{ ok: boolean; user: CloudUser | null }>(
    "/auth/verify",
    { method: "POST", body: { token }, auth: false },
  )
  return body.user
}

export async function resendVerification(): Promise<{
  alreadyVerified: boolean
  emailSent: boolean
}> {
  return request("/auth/resend-verification", { method: "POST", body: {} })
}

export async function forgotPassword(email: string): Promise<string> {
  const body = await request<{ ok: boolean; message: string }>(
    "/auth/forgot-password",
    { method: "POST", body: { email }, auth: false },
  )
  return body.message
}

export async function resetPassword(
  token: string,
  password: string,
): Promise<void> {
  await request<{ ok: boolean }>("/auth/reset-password", {
    method: "POST",
    body: { token, password },
    auth: false,
  })
}

export async function listMembers(projectId: string): Promise<CloudMember[]> {
  const body = await request<{ members: CloudMember[] }>(
    `/projects/${encodeURIComponent(projectId)}/members`,
  )
  return body.members
}

export async function addMember(
  projectId: string,
  email: string,
  role: "editor" | "viewer",
): Promise<CloudMember> {
  const body = await request<{ member: CloudMember }>(
    `/projects/${encodeURIComponent(projectId)}/members`,
    { method: "POST", body: { email, role } },
  )
  return body.member
}

export async function removeMember(
  projectId: string,
  userId: string,
): Promise<void> {
  await request<{ ok: boolean }>(
    `/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
    { method: "DELETE" },
  )
}

export async function listAudit(
  projectId: string,
): Promise<CloudAuditEvent[]> {
  const body = await request<{ events: CloudAuditEvent[] }>(
    `/projects/${encodeURIComponent(projectId)}/audit`,
  )
  return body.events
}

export async function listProjects(): Promise<CloudProject[]> {
  const body = await request<{ projects: CloudProject[] }>("/projects")
  return body.projects
}

export async function createProject(name: string): Promise<CloudProject> {
  const body = await request<{ project: CloudProject }>("/projects", {
    method: "POST",
    body: { name },
  })
  return body.project
}

export interface DownloadedProjectFile {
  blob: Blob
  version: number | null
}

export async function downloadFile(
  projectId: string,
): Promise<DownloadedProjectFile> {
  const key = getStoredCloudKey()
  const headers: Record<string, string> = {}
  if (key && key !== SESSION_MARKER) headers["X-Api-Key"] = key
  const response = await fetch(
    `${cloudApiBase()}/projects/${encodeURIComponent(projectId)}/file`,
    { headers, credentials: "include" },
  )
  if (!response.ok) {
    if (response.status === 401) handleUnauthorized(true)
    throw await readError(response)
  }
  const versionHeader = response.headers.get("X-Project-Version")
  const version = versionHeader === null ? null : Number.parseInt(versionHeader, 10)
  return { blob: await response.blob(), version: Number.isNaN(version) ? null : version }
}

export interface PushResult {
  id: string
  version: number
  sizeBytes: number
}

export async function pushFile(
  projectId: string,
  file: Blob,
  expectedVersion: number,
): Promise<PushResult> {
  const key = getStoredCloudKey()
  const headers: Record<string, string> = {
    "X-Expected-Version": String(expectedVersion),
  }
  if (key && key !== SESSION_MARKER) headers["X-Api-Key"] = key
  const response = await fetch(
    `${cloudApiBase()}/projects/${encodeURIComponent(projectId)}/file`,
    { method: "PUT", headers, body: file, credentials: "include" },
  )
  if (!response.ok) {
    if (response.status === 401) handleUnauthorized(true)
    throw await readError(response)
  }
  const body = (await response.json()) as { project: PushResult }
  return body.project
}

export async function listKeys(): Promise<CloudKey[]> {
  const body = await request<{ keys: CloudKey[] }>("/keys")
  return body.keys
}

export async function createKey(name: string): Promise<IssuedCloudKey> {
  const body = await request<{ key: IssuedCloudKey }>("/keys", {
    method: "POST",
    body: { name },
  })
  return body.key
}

export async function revokeKey(id: string): Promise<void> {
  await request<{ key: { id: string; revoked: boolean } }>(
    `/keys/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  )
}

export type ProjectKeyType = "publishable" | "secret"
export type ProjectKeyScope = "records:write" | "records:read" | "records:delete"

export interface CloudProjectKey {
  id: string
  projectId: string
  name: string
  type: ProjectKeyType
  prefix: string
  scopes: ProjectKeyScope[]
  allowedOrigins: string[]
  expiresAt: string | null
  lastUsedAt: string | null
  revokedAt: string | null
  createdAt: string
}

export interface IssuedProjectKey extends CloudProjectKey {
  apiKey: string
}

export interface CloudSealedRecord {
  id: string
  projectId: string
  collection: string
  sealed?: string
  sizeBytes: number
  version: number
  createdAt: string
  updatedAt: string
}

export async function listProjectKeys(projectId: string): Promise<CloudProjectKey[]> {
  const body = await request<{ keys: CloudProjectKey[] }>(
    `/projects/${encodeURIComponent(projectId)}/keys`,
  )
  return body.keys
}

export async function createProjectKey(
  projectId: string,
  input: {
    name: string
    type: ProjectKeyType
    scopes?: ProjectKeyScope[]
    allowedOrigins?: string[]
    expiresAt?: string | null
  },
): Promise<IssuedProjectKey> {
  const body = await request<{ key: IssuedProjectKey }>(
    `/projects/${encodeURIComponent(projectId)}/keys`,
    { method: "POST", body: input },
  )
  return body.key
}

export async function revokeProjectKey(projectId: string, keyId: string): Promise<void> {
  await request<{ key: { id: string; revoked: boolean } }>(
    `/projects/${encodeURIComponent(projectId)}/keys/${encodeURIComponent(keyId)}`,
    { method: "DELETE" },
  )
}

export async function rotateProjectKey(
  projectId: string,
  keyId: string,
): Promise<IssuedProjectKey> {
  const body = await request<{ key: IssuedProjectKey }>(
    `/projects/${encodeURIComponent(projectId)}/keys/${encodeURIComponent(keyId)}/rotate`,
    { method: "POST", body: {} },
  )
  return body.key
}

export async function listSealedRecords(
  projectId: string,
  collection: string,
): Promise<CloudSealedRecord[]> {
  const body = await request<{ records: CloudSealedRecord[] }>(
    `/projects/${encodeURIComponent(projectId)}/collections/${encodeURIComponent(collection)}/records?limit=100`,
  )
  return body.records
}

export async function deleteSealedRecord(
  projectId: string,
  collection: string,
  recordId: string,
): Promise<void> {
  await request<{ record: { deleted: boolean } }>(
    `/projects/${encodeURIComponent(projectId)}/collections/${encodeURIComponent(collection)}/records/${encodeURIComponent(recordId)}`,
    { method: "DELETE" },
  )
}

export async function getUsage(): Promise<CloudUsage> {
  return request<CloudUsage>("/usage")
}


export async function listBranches(projectId: string): Promise<CloudProject[]> {
  const body = await request<{ branches: CloudProject[] }>(`/projects/${encodeURIComponent(projectId)}/branches`)
  return body.branches
}
export async function createBranch(projectId: string, name: string): Promise<CloudProject> {
  const body = await request<{ branch: CloudProject }>(`/projects/${encodeURIComponent(projectId)}/branches`, { method: "POST", body: { name } })
  return body.branch
}
export async function promoteBranch(projectId: string, branchId: string): Promise<unknown> {
  return request(`/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branchId)}/promote`, { method: "POST", body: {} })
}
export async function discardBranch(projectId: string, branchId: string): Promise<unknown> {
  return request(`/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branchId)}`, { method: "DELETE" })
}
export async function createPreview(projectId: string, name: string, expiresInHours = 72): Promise<CloudProject> {
  const body = await request<{ preview: CloudProject }>(`/projects/${encodeURIComponent(projectId)}/previews`, { method: "POST", body: { name, expiresInHours } })
  return body.preview
}
export async function listSnapshots(projectId: string): Promise<CloudSnapshot[]> {
  const body = await request<{ snapshots: CloudSnapshot[] }>(`/projects/${encodeURIComponent(projectId)}/snapshots`)
  return body.snapshots
}
export async function createSnapshot(projectId: string, label: string): Promise<CloudSnapshot> {
  const body = await request<{ snapshot: CloudSnapshot }>(`/projects/${encodeURIComponent(projectId)}/snapshots`, { method: "POST", body: { label } })
  return body.snapshot
}
export async function restoreSnapshot(projectId: string, snapshotId: string): Promise<unknown> {
  return request(`/projects/${encodeURIComponent(projectId)}/snapshots/${encodeURIComponent(snapshotId)}/restore`, { method: "POST", body: {} })
}
export async function restorePointInTime(projectId: string, at: string): Promise<unknown> {
  return request(`/projects/${encodeURIComponent(projectId)}/restore`, { method: "POST", body: { at } })
}
export async function deleteSnapshot(projectId: string, snapshotId: string): Promise<unknown> {
  return request(`/projects/${encodeURIComponent(projectId)}/snapshots/${encodeURIComponent(snapshotId)}`, { method: "DELETE" })
}
export async function putPayAsYouGo(enabled: boolean, monthlyCapCents: number | null): Promise<{ payAsYouGo: CloudPayAsYouGo }> {
  return request("/billing/pay-as-you-go", { method: "PUT", body: { enabled, monthlyCapCents } })
}

export interface CloudWalletBalance {
  currency: string; balanceMinor: number; reservedMinor: number
  availableMinor: number; availableUsdCentsEquivalent?: number
  estimateMinorThisMonth?: number; monthlyCapMinor?: number | null
  status: string; lowBalanceThresholdMinor: number
  alerts: string[]; overagePaused: boolean; updatedAt: string
}
export interface CloudWalletTopup {
  code: string; currency: string; amountMinor: number; amount: string
  channel: string; configured: boolean
}
export interface CloudWallet {
  balances: CloudWalletBalance[]; enabled: boolean; walletCurrency: string
  monthlyCapMinor: number | null; autoPauseOverage: boolean
  lowBalanceThresholdMinor: number; chargingEnabled: boolean; charging: string
  estimateMinorThisMonth: number; estimateLinesMinor: Record<string, number>
  estimateNgnKoboThisMonth?: number; estimateLinesNgnKobo?: Record<string, number>
  monthlyCapNgnKobo?: number | null; ngnPerUsd?: number
  combinedAvailableUsdCents?: number; combinedAvailableNgnKobo?: number
  alerts?: string[]; overagePaused?: boolean
  rates: Record<string, unknown>; topups: CloudWalletTopup[]; note: string
}
export interface CloudWalletLedgerEntry {
  id: string; currency: string; kind: string; amountMinor: number
  balanceAfterMinor: number | null; reference: string; createdAt: string
}
export interface CloudWalletInvoice {
  id: string; currency: string; periodKey: string; totalMinor: number
  totalNgnKobo?: number; ngnPerUsd?: number
  status: string; receiptReference: string | null; createdAt: string
  lines: Array<{ meterKind: string; amountMinor: number; amountNgnKobo?: number; description: string }>
}
export async function getWallet(): Promise<CloudWallet> {
  const body = await request<{ wallet: CloudWallet }>("/billing/wallet")
  return body.wallet
}
export async function getWalletLedger(): Promise<CloudWalletLedgerEntry[]> {
  const body = await request<{ entries: CloudWalletLedgerEntry[] }>("/billing/wallet/ledger?limit=50")
  return body.entries
}
export async function getWalletInvoices(): Promise<CloudWalletInvoice[]> {
  const body = await request<{ invoices: CloudWalletInvoice[] }>("/billing/wallet/invoices")
  return body.invoices
}
export async function createWalletTopup(code: string): Promise<{ checkoutUrl: string; reference: string }> {
  return request("/billing/wallet/topup", { method: "POST", body: { code } })
}
export async function putWalletSettings(settings: {
  enabled?: boolean; monthlyCapMinor?: number | null; walletCurrency?: string
  lowBalanceThresholdMinor?: number; autoPauseOverage?: boolean
}): Promise<{ wallet: CloudWallet; note: string }> {
  return request("/billing/wallet/settings", { method: "PUT", body: settings })
}

export async function exportProject(projectId: string): Promise<Blob> {
  const key = getStoredCloudKey()
  const response = await fetch(
    `${cloudApiBase()}/projects/${encodeURIComponent(projectId)}/export`,
    { headers: key && key !== SESSION_MARKER ? { "X-Api-Key": key } : {}, credentials: "include" },
  )
  if (!response.ok) {
    if (response.status === 401) handleUnauthorized(true)
    throw await readError(response)
  }
  return response.blob()
}

export interface DeleteReceipt {
  deleted: boolean
  r2Deleted: number
  r2Failed: number
  warning: string
  counts?: Record<string, number>
  ownedProjectsDeleted?: number
}

export async function deleteProject(
  projectId: string,
  confirmName: string,
): Promise<DeleteReceipt> {
  return request<DeleteReceipt>(`/projects/${encodeURIComponent(projectId)}`, {
    method: "DELETE",
    body: { confirmName },
  })
}

export async function deleteAccount(
  confirmEmail: string,
  password: string,
): Promise<DeleteReceipt> {
  return request<DeleteReceipt>("/account", {
    method: "DELETE",
    body: { confirmEmail, password },
  })
}

export interface EarlyAccessApplication {
  id: string
  name: string
  email: string
  company: string | null
  github: string | null
  useCase: string
  reason: string
  status: "pending" | "approved" | "rejected"
  createdAt: string
  reviewedAt: string | null
}

export async function applyEarlyAccess(input: {
  name: string
  email: string
  company?: string
  github?: string
  useCase: string
  reason: string
}): Promise<{ status: string }> {
  return request("/early-access", { method: "POST", body: input, auth: false })
}

export async function listApplications(): Promise<EarlyAccessApplication[]> {
  const body = await request<{ applications: EarlyAccessApplication[] }>(
    "/admin/early-access",
  )
  return body.applications
}

export interface ReviewResult {
  application: EarlyAccessApplication
  accountCreated: boolean
  temporaryPassword: string | null
  temporaryPasswordExpiresAt: string | null
  emailSent: boolean
}

export async function reviewApplication(
  id: string,
  status: "approved" | "rejected",
): Promise<ReviewResult> {
  return request<ReviewResult>(
    `/admin/early-access/${encodeURIComponent(id)}`,
    { method: "POST", body: { status } },
  )
}

export interface AdminOverview {
  callerRole: AdminRole | null
  users: number
  verifiedUsers: number
  projects: number
  members: number
  activeKeys: number
  activeSessions: number
  auditEvents: number
  applications: { pending: number; approved: number; rejected: number }
  usage: {
    storageBytes: number
    projectBytes: number
    objectBytes: number
    objects: number
    packs: number
    packBytes: number
  }
}

export interface AdminUser {
  id: string
  email: string
  emailVerified: boolean
  createdAt: string
  projectCount: number
  storageBytes: number
  activeKeys: number
  lastKeyUsedAt: string | null
}

export interface AdminProject {
  id: string
  name: string
  ownerEmail: string
  sizeBytes: number
  version: number
  memberCount: number
  objectCount: number
  objectBytes: number
  packCount: number
  createdAt: string
  updatedAt: string
}

export interface AdminAuditEvent {
  id: string
  action: string
  detail: string | null
  actorEmail: string | null
  targetEmail: string | null
  projectId: string | null
  projectName: string | null
  createdAt: string
}

export async function getAdminOverview(): Promise<AdminOverview> {
  const body = await request<{ overview: AdminOverview }>("/admin/overview")
  return body.overview
}

export async function listAdminUsers(): Promise<AdminUser[]> {
  const body = await request<{ users: AdminUser[] }>("/admin/users")
  return body.users
}

export async function listAdminProjects(): Promise<AdminProject[]> {
  const body = await request<{ projects: AdminProject[] }>("/admin/projects")
  return body.projects
}

export async function listAdminAudit(): Promise<AdminAuditEvent[]> {
  const body = await request<{ events: AdminAuditEvent[] }>("/admin/audit")
  return body.events
}

export type AdminRole = "super_admin" | "admin" | "moderator"

export interface AdminMemberRow {
  userId: string
  email: string
  role: AdminRole
  createdAt: string
}

export interface AdminInviteRow {
  id: string
  email: string
  role: AdminRole
  createdAt: string
  expiresAt: string
}

export interface CreatedAdminInvite extends AdminInviteRow {
  inviteLink: string
  temporaryPassword: string
  emailSent: boolean
}

export async function listAdmins(): Promise<{
  superAdmins: { email: string; role: AdminRole }[]
  members: AdminMemberRow[]
  invites: AdminInviteRow[]
}> {
  return request("/admin/admins")
}

export async function createAdminInvite(
  email: string,
  role: "admin" | "moderator",
): Promise<CreatedAdminInvite> {
  const body = await request<{ invite: CreatedAdminInvite }>("/admin/invites", {
    method: "POST",
    body: { email, role },
  })
  return body.invite
}

export async function revokeAdminInvite(id: string): Promise<void> {
  await request<{ ok: boolean }>(`/admin/invites/${encodeURIComponent(id)}`, {
    method: "DELETE",
  })
}

export async function removeAdminMember(userId: string): Promise<void> {
  await request<{ ok: boolean }>(`/admin/admins/${encodeURIComponent(userId)}`, {
    method: "DELETE",
  })
}

export async function acceptAdminInvite(input: {
  token: string
  email: string
  temporaryPassword: string
}): Promise<CloudAuthResult & { mustChangePassword: boolean }> {
  return request("/admin/invites/accept", {
    method: "POST",
    body: input,
    auth: false,
  })
}

export async function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  await request<{ ok: boolean }>("/auth/change-password", {
    method: "POST",
    body: { currentPassword, newPassword },
  })
}

export interface CloudObject {
  id: string
  projectId: string
  sizeBytes: number
  createdAt: string
  updatedAt: string
}

export async function listObjects(projectId: string): Promise<CloudObject[]> {
  const body = await request<{ objects: CloudObject[] }>(
    `/projects/${encodeURIComponent(projectId)}/objects`,
  )
  return body.objects
}

export async function downloadObject(projectId: string, objectId: string): Promise<Blob> {
  const key = getStoredCloudKey()
  const headers: Record<string, string> = {}
  if (key && key !== SESSION_MARKER) headers["X-Api-Key"] = key
  const response = await fetch(
    `${cloudApiBase()}/projects/${encodeURIComponent(projectId)}/objects/${encodeURIComponent(objectId)}`,
    { headers, credentials: "include" },
  )
  if (!response.ok) {
    if (response.status === 401) handleUnauthorized(true)
    throw await readError(response)
  }
  return response.blob()
}

export async function deleteObject(projectId: string, objectId: string): Promise<void> {
  await request<{ object: { id: string; deleted: boolean } }>(
    `/projects/${encodeURIComponent(projectId)}/objects/${encodeURIComponent(objectId)}`,
    { method: "DELETE" },
  )
}

export interface CloudPack {
  id: string
  projectId: string
  baseVersion: number
  version: number
  deviceId: string
  sizeBytes: number
  createdAt: string
}

export async function listPacks(
  projectId: string,
): Promise<{ currentVersion: number; packs: CloudPack[] }> {
  return request(`/projects/${encodeURIComponent(projectId)}/packs`)
}

export type BillingPlanCode =
  | "pro_monthly_usd"
  | "pro_yearly_usd"
  | "pro_pass_30d_ngn"
  | "pro_pass_year_ngn"

export interface BillingEntitlement {
  planCode: string
  kind: string
  status: string
  currency: string
  currentPeriodEnd: string | null
  cancelAtPeriodEnd: boolean
  renewsAutomatically: boolean
}

export interface BillingStatus {
  plan: "free" | "pro"
  proViaPass?: boolean
  passEndsAt?: string | null
  entitlement: BillingEntitlement | null
}

export async function getBillingStatus(): Promise<BillingStatus> {
  return request<BillingStatus>("/billing/status")
}

// The browser sends a plan code only. The server decides product, price,
// currency and payment corridors, then answers with the Bachs checkout
// address to open. Checkout needs a dashboard session, never an API key.
export async function createBillingCheckout(
  plan: BillingPlanCode,
): Promise<{ checkoutUrl: string; checkoutId: string | null; plan: string; reference: string }> {
  return request("/billing/checkout", { method: "POST", body: { plan } })
}

// Editor, rules and app user additions. Record bodies stay sealed in the
// browser. These calls carry metadata, sealed text and account labels only.

export interface CloudCollectionSummary {
  name: string
  recordCount: number
  sizeBytes: number
  updatedAt: string
}

export async function listCollections(
  projectId: string,
): Promise<CloudCollectionSummary[]> {
  const body = await request<{ collections: CloudCollectionSummary[] }>(
    `/projects/${encodeURIComponent(projectId)}/collections`,
  )
  return body.collections
}

export async function listSealedRecordsWithLimit(
  projectId: string,
  collection: string,
  limit: number,
): Promise<CloudSealedRecord[]> {
  const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit) || 100))
  const body = await request<{ records: CloudSealedRecord[] }>(
    `/projects/${encodeURIComponent(projectId)}/collections/${encodeURIComponent(collection)}/records?limit=${safeLimit}`,
  )
  return body.records
}

export async function putSealedRecord(
  projectId: string,
  collection: string,
  recordId: string,
  sealed: string,
  expectedVersion?: number,
): Promise<CloudSealedRecord> {
  const body = await request<{ record?: CloudSealedRecord } & Partial<CloudSealedRecord>>(
    `/projects/${encodeURIComponent(projectId)}/collections/${encodeURIComponent(collection)}/records/${encodeURIComponent(recordId)}`,
    {
      method: "PUT",
      body:
        expectedVersion === undefined
          ? { sealed }
          : { sealed, expectedVersion },
    },
  )
  return (body.record ?? body) as CloudSealedRecord
}

export async function recordEditorAudit(
  projectId: string,
  input: { collection: string; action: string; resultCount: number },
): Promise<void> {
  await request<{ ok: boolean }>(
    `/projects/${encodeURIComponent(projectId)}/editor/audit`,
    { method: "POST", body: input },
  )
}

export interface CloudSavedQuery {
  id: string
  name: string
  query: string
  createdAt: string
  updatedAt: string
}

export async function listSavedQueries(
  projectId: string,
): Promise<CloudSavedQuery[]> {
  const body = await request<{ queries: CloudSavedQuery[] }>(
    `/projects/${encodeURIComponent(projectId)}/editor/saved-queries`,
  )
  return body.queries
}

export async function createSavedQuery(
  projectId: string,
  input: { name: string; query: string },
): Promise<CloudSavedQuery> {
  const body = await request<
    { query?: CloudSavedQuery; savedQuery?: CloudSavedQuery } & Partial<CloudSavedQuery>
  >(`/projects/${encodeURIComponent(projectId)}/editor/saved-queries`, {
    method: "POST",
    body: input,
  })
  return (body.query ?? body.savedQuery ?? body) as CloudSavedQuery
}

export async function deleteSavedQuery(
  projectId: string,
  queryId: string,
): Promise<void> {
  await request<{ ok: boolean }>(
    `/projects/${encodeURIComponent(projectId)}/editor/saved-queries/${encodeURIComponent(queryId)}`,
    { method: "DELETE" },
  )
}

export interface CloudRulesPreset {
  id: string
  label: string
  description: string
}

export interface CloudRules {
  preset: string
  presets: CloudRulesPreset[]
}

export type CloudRuleActor = "publishable" | "app_user" | "secret" | "dashboard"
export type CloudRuleAction = "create" | "read" | "update" | "delete"

export async function getProjectRules(projectId: string): Promise<CloudRules> {
  return request<CloudRules>(`/projects/${encodeURIComponent(projectId)}/rules`)
}

export async function updateProjectRules(
  projectId: string,
  preset: string,
): Promise<CloudRules> {
  const body = await request<Partial<CloudRules>>(
    `/projects/${encodeURIComponent(projectId)}/rules`,
    {
      method: "PUT",
      body: { preset },
    },
  )
  return body.presets && body.preset ? (body as CloudRules) : getProjectRules(projectId)
}

export async function simulateProjectRules(
  projectId: string,
  input: {
    preset: string
    actor: CloudRuleActor
    action: CloudRuleAction
    ownsRecord: boolean
  },
): Promise<{ allowed: boolean; reason: string }> {
  return request(`/projects/${encodeURIComponent(projectId)}/rules/simulate`, {
    method: "POST",
    body: input,
  })
}

export interface CloudAppUser {
  id: string
  email: string | null
  status: string
  isAnonymous: boolean
  externalId: string | null
  source: string | null
  createdAt: string
  lastLoginAt: string | null
  displayName?: string | null
  role?: string | null
  provider?: string | null
  activeSessions?: number
  updatedAt?: string | null
}

export interface CloudAppUserSummary {
  total: number
  active: number
  disabled: number
  invited: number
  anonymous: number
  activeSessions: number
  new7d: number
}

export interface CloudAppUserQuery {
  q?: string
  status?: string
  provider?: string
  role?: string
  limit?: number
  offset?: number
}

export interface CloudAppUserPage {
  users: CloudAppUser[]
  total: number
  limit: number
  offset: number
  summary: CloudAppUserSummary
}

export interface CloudAppUserAuthEvent {
  id: string
  appUserId: string | null
  email: string | null
  event: string
  provider: string | null
  detail: string | null
  createdAt: string
}

export interface CloudProjectHealth {
  project: {
    id: string
    name: string
    role: string
    sizeBytes: number
    version: number
    updatedAt: string
  }
  users: CloudAppUserSummary
  usage: {
    records: number
    recordBytes: number
    objects: number
    objectBytes: number
    packs: number
    latestPackAt: string | null
  }
  keys: { total: number; active: number; lastUsedAt: string | null }
  webhooks: {
    total: number
    enabled: number
    deliveries7d: number
    failures7d: number
    lastAttemptAt: string | null
    lastSuccessAt: string | null
  }
  domains: { total: number; expiring30d: number; nextExpiryAt: string | null }
  billing: {
    planCode: string
    status: string
    currentPeriodEnd: string | null
  } | null
  backups: {
    latestPackAt: string | null
    packCount: number
    projectUpdatedAt: string | null
    version: number
  }
  audit: { action: string; detail: string | null; createdAt: string }[]
  authEvents: CloudAppUserAuthEvent[]
}

function appUserParams(query: CloudAppUserQuery): string {
  const params = new URLSearchParams()
  if (query.q?.trim()) params.set("q", query.q.trim())
  if (query.status) params.set("status", query.status)
  if (query.provider) params.set("provider", query.provider)
  if (query.role) params.set("role", query.role)
  if (query.limit !== undefined) params.set("limit", String(query.limit))
  if (query.offset !== undefined) params.set("offset", String(query.offset))
  const text = params.toString()
  return text ? `?${text}` : ""
}

export async function listAppUsersPage(
  projectId: string,
  query: CloudAppUserQuery = {},
): Promise<CloudAppUserPage> {
  return request<CloudAppUserPage>(
    `/projects/${encodeURIComponent(projectId)}/app-users${appUserParams(query)}`,
  )
}

// Kept for CloudDashboard, which expects the plain array.
export async function listAppUsers(projectId: string): Promise<CloudAppUser[]> {
  const body = await request<{ users: CloudAppUser[] }>(
    `/projects/${encodeURIComponent(projectId)}/app-users`,
  )
  return body.users
}

export async function exportAppUsersCsv(
  projectId: string,
  query: Pick<CloudAppUserQuery, "q" | "status" | "provider" | "role"> = {},
): Promise<Blob> {
  const key = getStoredCloudKey()
  const headers: Record<string, string> = {}
  if (key && key !== SESSION_MARKER) headers["X-Api-Key"] = key
  const response = await fetch(
    `${cloudApiBase()}/projects/${encodeURIComponent(projectId)}/app-users/export.csv${appUserParams(query)}`,
    { headers, credentials: "include" },
  )
  if (!response.ok) {
    if (response.status === 401) handleUnauthorized(true)
    throw await readError(response)
  }
  return response.blob()
}

export async function listAppUserAuthEvents(
  projectId: string,
  limit = 50,
): Promise<CloudAppUserAuthEvent[]> {
  const body = await request<{ events: CloudAppUserAuthEvent[] }>(
    `/projects/${encodeURIComponent(projectId)}/app-users/auth-events?limit=${limit}`,
  )
  return body.events
}

export async function updateAppUser(
  projectId: string,
  userId: string,
  input: { displayName: string | null; role: string },
): Promise<CloudAppUser> {
  const body = await request<{ user: CloudAppUser }>(
    `/projects/${encodeURIComponent(projectId)}/app-users/${encodeURIComponent(userId)}`,
    { method: "PATCH", body: input },
  )
  return body.user
}

export async function getProjectHealth(
  projectId: string,
): Promise<CloudProjectHealth> {
  return request<CloudProjectHealth>(
    `/projects/${encodeURIComponent(projectId)}/health`,
  )
}

async function appUserAction(
  projectId: string,
  userId: string,
  action: "disable" | "enable" | "revoke-sessions",
): Promise<void> {
  await request<{ ok: boolean }>(
    `/projects/${encodeURIComponent(projectId)}/app-users/${encodeURIComponent(userId)}/${action}`,
    { method: "POST", body: {} },
  )
}

export async function disableAppUser(
  projectId: string,
  userId: string,
): Promise<void> {
  return appUserAction(projectId, userId, "disable")
}

export async function enableAppUser(
  projectId: string,
  userId: string,
): Promise<void> {
  return appUserAction(projectId, userId, "enable")
}

export async function revokeAppUserSessions(
  projectId: string,
  userId: string,
): Promise<void> {
  return appUserAction(projectId, userId, "revoke-sessions")
}

export async function deleteAppUser(
  projectId: string,
  userId: string,
): Promise<void> {
  await request<{ ok: boolean }>(
    `/projects/${encodeURIComponent(projectId)}/app-users/${encodeURIComponent(userId)}`,
    { method: "DELETE" },
  )
}

export interface CloudAppUserImportResult {
  mapping: {
    externalId: string
    appUserId: string
    email: string | null
    status: string
  }[]
  created: number
  existing: number
}

export async function importAppUsers(
  projectId: string,
  input: {
    source: string
    users: { externalId: string; email: string }[]
  },
): Promise<CloudAppUserImportResult> {
  return request(`/projects/${encodeURIComponent(projectId)}/app-users/import`, {
    method: "POST",
    body: input,
  })
}

export type AgentScope =
  | "usage:read" | "projects:read" | "collections:read" | "keys:read"
  | "billing:read" | "limits:read" | "docs:read"

export interface CloudAgentKey {
  id: string
  name: string
  prefix: string
  scopes: AgentScope[]
  projectIds: string[]
  expiresAt: string | null
  lastUsedAt: string | null
  revokedAt: string | null
  createdAt: string
  readOnly: true
  surface: "mcp"
}

export interface IssuedAgentKey extends CloudAgentKey {
  apiKey: string
}

export async function listAgentKeys(): Promise<CloudAgentKey[]> {
  const body = await request<{ keys: CloudAgentKey[] }>("/agent-keys")
  return body.keys
}

export async function createAgentKey(input: {
  name: string
  scopes: AgentScope[]
  projectIds: string[]
}): Promise<IssuedAgentKey> {
  const body = await request<{ key: IssuedAgentKey }>("/agent-keys", {
    method: "POST",
    body: input,
  })
  return body.key
}

export async function revokeAgentKey(id: string): Promise<void> {
  await request(`/agent-keys/${encodeURIComponent(id)}`, { method: "DELETE" })
}

export type PassportScope =
  | "context:read" | "history:read" | "usage:read" | "projects:read"
  | "collections:read" | "keys:read" | "billing:read" | "limits:read"
  | "docs:read" | "receipts:read" | "actions:propose"

export interface CloudAgentPassport {
  id: string
  name: string
  prefix: string
  scopes: PassportScope[]
  projectIds: string[]
  approvalMode: string
  expiresAt: string
  lastUsedAt: string | null
  revokedAt: string | null
  createdAt: string
  protocol: string
  aiOnly: true
  sessionMinutes: number
}

export interface IssuedAgentPassport extends CloudAgentPassport {
  token: string
  manifest: Record<string, unknown>
}

export interface PassportReceipt {
  id: string
  passportId: string
  sessionId: string | null
  action: string
  projectId: string | null
  detailHash: string
  prevHash: string
  receiptHash: string
  createdAt: string
}

export async function listAgentPassports(): Promise<{
  enabled: boolean
  protocol: string
  passports: CloudAgentPassport[]
}> {
  return request("/agent-passports")
}

export async function createAgentPassport(input: {
  name: string
  scopes: PassportScope[]
  projectIds: string[]
  expiryDays: number
}): Promise<{ passport: IssuedAgentPassport; pastePrompt: string }> {
  return request("/agent-passports", { method: "POST", body: input })
}

export async function revokeAgentPassport(id: string): Promise<void> {
  await request(`/agent-passports/${encodeURIComponent(id)}`, { method: "DELETE" })
}

export async function listPassportReceipts(id: string): Promise<PassportReceipt[]> {
  const body = await request<{ receipts: PassportReceipt[] }>(
    `/agent-passports/${encodeURIComponent(id)}/receipts`,
  )
  return body.receipts
}

export type WebhookEvent =
  | "record.created" | "record.updated" | "record.deleted"
  | "object.created" | "object.updated" | "object.deleted" | "pack.created"

export interface CloudWebhook {
  id: string
  projectId: string
  name: string
  url: string
  secretPrefix: string
  events: WebhookEvent[]
  enabled: boolean
  failureCount: number
  lastStatus: number | null
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  createdAt: string
  updatedAt: string
}

export interface IssuedWebhook extends CloudWebhook {
  secret: string
}

export interface CloudChangeEvent {
  seq: number
  id: string
  type: string
  projectId: string
  collection: string | null
  recordId: string | null
  objectId: string | null
  version: number | null
  sizeBytes: number | null
  actorKind: string
  createdAt: string
}

export async function listWebhooks(projectId: string): Promise<CloudWebhook[]> {
  const body = await request<{ webhooks: CloudWebhook[] }>(
    `/projects/${encodeURIComponent(projectId)}/webhooks`,
  )
  return body.webhooks
}

export async function createWebhook(
  projectId: string,
  input: { name: string; url: string; events: WebhookEvent[] },
): Promise<IssuedWebhook> {
  const body = await request<{ webhook: IssuedWebhook }>(
    `/projects/${encodeURIComponent(projectId)}/webhooks`,
    { method: "POST", body: input },
  )
  return body.webhook
}

export async function setWebhookEnabled(
  projectId: string,
  webhookId: string,
  enabled: boolean,
): Promise<CloudWebhook> {
  const body = await request<{ webhook: CloudWebhook }>(
    `/projects/${encodeURIComponent(projectId)}/webhooks/${encodeURIComponent(webhookId)}`,
    { method: "PUT", body: { enabled } },
  )
  return body.webhook
}

export async function deleteWebhook(projectId: string, webhookId: string): Promise<void> {
  await request(
    `/projects/${encodeURIComponent(projectId)}/webhooks/${encodeURIComponent(webhookId)}`,
    { method: "DELETE" },
  )
}

export async function testWebhook(
  projectId: string,
  webhookId: string,
): Promise<{ delivered: boolean; status: number | null; error: string | null }> {
  const body = await request<{ delivery: { delivered: boolean; status: number | null; error: string | null } }>(
    `/projects/${encodeURIComponent(projectId)}/webhooks/${encodeURIComponent(webhookId)}/test`,
    { method: "POST", body: {} },
  )
  return body.delivery
}

export async function listChangeEvents(
  projectId: string,
  since = 0,
): Promise<{ events: CloudChangeEvent[]; nextSince: number }> {
  return request(
    `/projects/${encodeURIComponent(projectId)}/changes?since=${since}&limit=100`,
  )
}

export async function exportProjectStream(projectId: string): Promise<Blob> {
  const key = getStoredCloudKey()
  const response = await fetch(
    `${cloudApiBase()}/projects/${encodeURIComponent(projectId)}/export/stream`,
    { headers: key && key !== SESSION_MARKER ? { "X-Api-Key": key } : {}, credentials: "include" },
  )
  if (!response.ok) {
    if (response.status === 401) handleUnauthorized(true)
    throw await readError(response)
  }
  return response.blob()
}

// Organisations and machine keys. Organisation roles are owner, admin,
// member and viewer. Machine keys are scoped server credentials. The
// plain machine key is returned once when a key is created or rotated.

export type OrganisationRole = "owner" | "admin" | "member" | "viewer"

export interface CloudOrganisation {
  id: string
  name: string
  role: OrganisationRole
  memberCount: number
  projectCount: number
  createdAt: string
  updatedAt: string
}

export interface CloudOrganisationMember {
  userId: string
  email: string
  role: OrganisationRole
  createdAt: string
}

export interface CloudOrganisationInvite {
  id: string
  organisationId: string
  email: string
  role: OrganisationRole
  expiresAt: string
  token: string
}

export interface CloudOrganisationInviteAcceptance {
  ok?: boolean
  organisation?: CloudOrganisation
  member?: CloudOrganisationMember
}

export interface CloudProjectOrganisationLink {
  ok?: boolean
  project?: CloudProject
  organisationId?: string | null
}

export async function listOrganisations(): Promise<CloudOrganisation[]> {
  const body = await request<
    { organisations: CloudOrganisation[] } | CloudOrganisation[]
  >("/organisations")
  return Array.isArray(body) ? body : body.organisations
}

export async function createOrganisation(
  name: string,
): Promise<CloudOrganisation> {
  const body = await request<
    { organisation: CloudOrganisation } | CloudOrganisation
  >("/organisations", { method: "POST", body: { name } })
  return "organisation" in body ? body.organisation : body
}

export async function getOrganisation(
  organisationId: string,
): Promise<CloudOrganisation> {
  const body = await request<
    { organisation: CloudOrganisation } | CloudOrganisation
  >(`/organisations/${encodeURIComponent(organisationId)}`)
  return "organisation" in body ? body.organisation : body
}

export async function updateOrganisation(
  organisationId: string,
  name: string,
): Promise<CloudOrganisation> {
  const body = await request<
    { organisation: CloudOrganisation } | CloudOrganisation
  >(`/organisations/${encodeURIComponent(organisationId)}`, {
    method: "PUT",
    body: { name },
  })
  return "organisation" in body ? body.organisation : body
}

export async function deleteOrganisation(
  organisationId: string,
): Promise<void> {
  await request<{ ok: boolean }>(
    `/organisations/${encodeURIComponent(organisationId)}`,
    { method: "DELETE" },
  )
}

export async function listOrganisationMembers(
  organisationId: string,
): Promise<CloudOrganisationMember[]> {
  const body = await request<
    { members: CloudOrganisationMember[] } | CloudOrganisationMember[]
  >(`/organisations/${encodeURIComponent(organisationId)}/members`)
  return Array.isArray(body) ? body : body.members
}

export async function addOrganisationMember(
  organisationId: string,
  email: string,
  role: OrganisationRole,
): Promise<CloudOrganisationMember> {
  const body = await request<
    { member: CloudOrganisationMember } | CloudOrganisationMember
  >(`/organisations/${encodeURIComponent(organisationId)}/members`, {
    method: "POST",
    body: { email, role },
  })
  return "member" in body ? body.member : body
}

export async function updateOrganisationMember(
  organisationId: string,
  userId: string,
  role: OrganisationRole,
): Promise<CloudOrganisationMember> {
  const body = await request<
    { member: CloudOrganisationMember } | CloudOrganisationMember
  >(
    `/organisations/${encodeURIComponent(organisationId)}/members/${encodeURIComponent(userId)}`,
    { method: "PUT", body: { role } },
  )
  return "member" in body ? body.member : body
}

export async function removeOrganisationMember(
  organisationId: string,
  userId: string,
): Promise<void> {
  await request<{ ok: boolean }>(
    `/organisations/${encodeURIComponent(organisationId)}/members/${encodeURIComponent(userId)}`,
    { method: "DELETE" },
  )
}

export async function createOrganisationInvite(
  organisationId: string,
  email: string,
  role: OrganisationRole,
): Promise<CloudOrganisationInvite> {
  const body = await request<{ invite: CloudOrganisationInvite }>(
    `/organisations/${encodeURIComponent(organisationId)}/invites`,
    { method: "POST", body: { email, role } },
  )
  return body.invite
}

export async function acceptOrganisationInvite(
  token: string,
): Promise<CloudOrganisationInviteAcceptance> {
  return request<CloudOrganisationInviteAcceptance>(
    "/organisations/invites/accept",
    { method: "POST", body: { token } },
  )
}

export async function setProjectOrganisation(
  projectId: string,
  organisationId: string | null,
): Promise<CloudProjectOrganisationLink> {
  return request<CloudProjectOrganisationLink>(
    `/projects/${encodeURIComponent(projectId)}/organisation`,
    { method: "PUT", body: { organisationId } },
  )
}

export const attachProjectToOrganisation = setProjectOrganisation

export type MachineKeyScope =
  | "projects:read"
  | "records:read"
  | "records:write"
  | "records:delete"
  | "usage:read"

export interface CloudMachineKey {
  id: string
  name: string
  prefix: string
  scopes: MachineKeyScope[]
  projectIds: string[]
  organisationId: string | null
  expiresAt: string | null
  lastUsedAt: string | null
  revokedAt: string | null
  createdAt: string
}

export interface IssuedMachineKey extends CloudMachineKey {
  apiKey: string
}

export interface CreateMachineKeyInput {
  name: string
  scopes: MachineKeyScope[]
  projectIds: string[]
  organisationId?: string | null
  expiresAt?: string | null
}

export async function listMachineKeys(): Promise<CloudMachineKey[]> {
  const body = await request<
    { keys: CloudMachineKey[] } | { machineKeys: CloudMachineKey[] } | CloudMachineKey[]
  >("/machine-keys")
  if (Array.isArray(body)) return body
  return "keys" in body ? body.keys : body.machineKeys
}

export async function createMachineKey(
  input: CreateMachineKeyInput,
): Promise<IssuedMachineKey> {
  const body = await request<
    { key: IssuedMachineKey } | { machineKey: IssuedMachineKey } | IssuedMachineKey
  >("/machine-keys", { method: "POST", body: input })
  if ("key" in body) return body.key
  if ("machineKey" in body) return body.machineKey
  return body
}

export async function deleteMachineKey(id: string): Promise<void> {
  await request<{ ok: boolean }>(`/machine-keys/${encodeURIComponent(id)}`, {
    method: "DELETE",
  })
}

export const revokeMachineKey = deleteMachineKey

export async function rotateMachineKey(
  id: string,
): Promise<IssuedMachineKey> {
  const body = await request<
    { key: IssuedMachineKey } | { machineKey: IssuedMachineKey } | IssuedMachineKey
  >(`/machine-keys/${encodeURIComponent(id)}/rotate`, {
    method: "POST",
    body: {},
  })
  if ("key" in body) return body.key
  if ("machineKey" in body) return body.machineKey
  return body
}

// --- Domains ---------------------------------------------------------------
// Search, quote, checkout and DNS for domains bought inside Cloud.
// Prices come from the server quote only. The browser never names a
// price, and registration runs from the Bachs webhook, not this client.

export interface DomainStatus {
  enabled: boolean
  configured: boolean
  funded: boolean
  reasons: string[]
  floatMinCents: number
  floatCents?: number | null
}

export interface DomainSearchResult {
  domain: string
  available: boolean
  premium: boolean
  quoteId: string | null
  price: {
    cost: string
    margin: string
    feeBuffer: string
    sell: string
    renewalSell: string
    currency: string
    years: number
  } | null
}

export interface DomainOrder {
  id: string
  domain: string
  status: string
  sell: string
  renewalSell: string
  currency: string
  autoRenew: boolean
  failureReason: string | null
  paidAt: string | null
  registeredAt: string | null
  createdAt: string
}

export interface OwnedDomain {
  id: string
  domain: string
  status: string
  registrantEmail: string
  autoRenew: boolean
  expiresAt: string | null
  renewalSell: string | null
  nameservers: string[]
  contactsSetAt: string | null
  createdAt: string
}

export interface RegistrantInput {
  name: string
  email: string
  phone: string
  address: string
  city: string
  state: string
  postalCode: string
  country: string
}

export async function getDomainStatus(): Promise<DomainStatus> {
  return request<DomainStatus>("/domains/status")
}

export async function searchDomains(query: string): Promise<DomainSearchResult[]> {
  const body = await request<{ results: DomainSearchResult[] }>("/domains/search", {
    method: "POST",
    body: { query },
  })
  return body.results
}

export async function createDomainCheckout(input: {
  quoteId: string
  registrant: RegistrantInput
  autoRenew: boolean
}): Promise<{ checkoutUrl: string; orderId: string; domain: string }> {
  return request("/domains/checkout", {
    method: "POST",
    body: { ...input, agreeToTerms: true },
  })
}

export async function listDomains(): Promise<{ orders: DomainOrder[]; domains: OwnedDomain[] }> {
  return request("/domains")
}

export interface DomainDnsRecord {
  id: string
  name: string
  type: string
  content: string
  ttl: string | number
  prio?: string | number
}

export async function listDomainDns(domain: string): Promise<DomainDnsRecord[]> {
  const body = await request<{ records: DomainDnsRecord[] }>(
    `/domains/${encodeURIComponent(domain)}/dns`,
  )
  return body.records
}

export async function createDomainDns(
  domain: string,
  record: { type: string; name: string; content: string; ttl: number; priority?: number },
): Promise<void> {
  await request(`/domains/${encodeURIComponent(domain)}/dns`, {
    method: "POST",
    body: record,
  })
}

export async function deleteDomainDns(domain: string, recordId: string): Promise<void> {
  await request(`/domains/${encodeURIComponent(domain)}/dns`, {
    method: "DELETE",
    body: { recordId },
  })
}

export async function setDomainNameservers(domain: string, nameservers: string[]): Promise<void> {
  await request(`/domains/${encodeURIComponent(domain)}/nameservers`, {
    method: "PUT",
    body: { nameservers },
  })
}
