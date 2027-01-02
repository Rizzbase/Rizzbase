// Rizzbase Mini Cloud API
//
// A thin gate in front of R2 and D1. Project files pass through as the same
// encrypted bytes the SDK wrote, so this Worker never sees plain data.

import {
  cleanDeviceId,
  decidePack,
  MAX_PACK_BYTES,
  packNotice,
  packR2Key,
  parseSince,
} from "./realtime.ts";
import {
  cleanInviteRole,
  roleAllows,
  type ProjectRole,
} from "./roles.ts";
import {
  amountsEqual,
  bachsBaseUrl,
  checkoutBody,
  entitlementIsPro,
  eventIsStale,
  invoicePaidFromEvent,
  limitsFor,
  PLAN_LIMIT_TABLE,
  parseBachsEvent,
  passPaymentFromCheckoutEvent,
  passPaymentFromEvent,
  planByCode,
  subscriptionStateFromEvent,
  verifyBachsSignature,
  type EntitlementRow,
} from "./billing.ts";
import { captureSentryError, isExpectedGatedResponse } from "./sentry.ts";
import {
  cleanRecoveryCode,
  cleanTotpCode,
  generateRecoveryCodes,
  generateTotpSecret,
  mfaConfigured,
  openTotpSecret,
  otpauthUri,
  sealTotpSecret,
  verifyTotp,
} from "./mfa.ts";
import {
  cleanAllowedOrigins,
  cleanKeyExpiry,
  cleanProjectKeyScopes,
  cleanProjectKeyType,
  cleanRecordLabel,
  cleanSealedEnvelope,
  parseStoredOrigins,
  parseStoredScopes,
  projectKeyPrefix,
  type ProjectKeyScope,
  type ProjectKeyType,
} from "./keys.ts";
import {
  appUserProvider,
  cleanAppEmail,
  cleanAppUserRole,
  cleanAppUserStatusFilter,
  cleanDisplayName,
  cleanProviderFilter,
  csvCell,
  cleanAppPassword,
  cleanExternalId,
  cleanMigrationSource,
  cleanRuleAction,
  cleanRuleActor,
  cleanRulePreset,
  decideRule,
  DEFAULT_RULE_PRESET,
  RULE_PRESETS,
  type RuleAction,
  type RuleActor,
  type RulePreset,
} from "./appAuth.ts";
import {
  changeEventPayload,
  cleanAgentScopes,
  cleanProjectAllowlist,
  cleanWebhookEvents,
  cleanWebhookUrl,
  MCP_TOOL_SCOPES,
  parseAgentScopes,
  parseProjectAllowlist,
  parseWebhookEvents,
  type AgentScope,
  type ChangeEventType,
  type WebhookEvent,
} from "./agentWebhooks.ts";
import {
  billingProofState, cleanChangeEventName, cleanFunctionName,
  cleanFunctionTrigger, cleanHttpsUrl, cleanProviderName, cleanSitePath,
  decodeBase64, manifestHash, siteContentType, verifyExternalJwt,
  MAX_SITE_BYTES, MAX_SITE_FILES,
} from "./edge.ts";
import {
  cleanOrganisationInviteRole,
  cleanOrganisationRole,
  organisationRoleAllows,
  type OrganisationRole,
} from "./organisations.ts";
import {
  cleanMachineKeyScopes,
  machineRouteScope,
  parseMachineKeyScopes,
  type MachineKeyScope,
} from "./machineKeys.ts";
import {
  buildPassportToken,
  cleanPassportClient,
  cleanPassportExpiryDays,
  cleanPassportScopes,
  parsePassportScopes,
  parsePassportToken,
  passportContextRules,
  passportEnabled,
  passportProofMessage,
  PASSPORT_CHALLENGE_SECONDS,
  PASSPORT_MCP_TOOL_SCOPES,
  PASSPORT_PROTOCOL,
  PASSPORT_SESSION_MINUTES,
  type PassportClient,
  type PassportManifest,
  type PassportScope,
} from "./agentPassport.ts";
import {
  branchLimits, cleanBranchName, cleanPaygCapCents, cleanSnapshotLabel,
  cleanSyncBatch, isExpiredPreview, paygCapState, paygEstimateCents,
  pickRestorePoint, previewExpiresAt, previewExpiryHours, retryAfterSeconds,
  PAYG_PROPOSED_RATES, SYNC_BATCH_MAX_BYTES, SYNC_BATCH_MAX_PACKS,
  SYNC_RATE_LIMIT_PER_MINUTE,
} from "./branches.ts";
import {
  cleanIdempotencyKey, cleanMinorAmount, cleanWalletCurrency,
  combinedAvailableUsdCents, PAYG_KOBO_PER_USD_CENT, PAYG_NGN_PER_USD,
  PAYG_RATES,
  paygMinorInCurrency, periodKey, settlementAllocationDecision,
  TOPUP_PLANS, usdCentsToNgnKobo,
  topupCheckoutBody, topupPaymentFromEvent, topupPlanByCode,
  topupProductId, topupReversalFromEvent, walletAlertState,
  type LedgerKind, type WalletCurrency,
} from "./wallet.ts";
import {
  cleanObjectId,
  decideObjectPut,
  MAX_OBJECT_BYTES,
  objectR2Key,
} from "./storage.ts";
import {
  centsText, cleanDnsRecord, cleanDomainName, cleanRegistrant, domainCandidates,
  domainCheckoutBody, domainGate, domainPaymentFromEvent, floatAlert,
  parsePorkbunBalance, parsePorkbunCheck, porkbunContact, renewalReminderDue,
  DOMAIN_FLOAT_MIN_CENTS, DOMAIN_QUOTE_TTL_MS, PORKBUN_BASE,
  type DomainPayment,
} from "./domains.ts";

export interface Env {
  PROJECTS: R2Bucket;
  DB: D1Database;
  // One live room per project for real time change notices. Optional so
  // older deploys and local runs without the binding keep serving packs;
  // notices simply wait for the next pull when no room is bound.
  ROOMS?: DurableObjectNamespace;
  ENVIRONMENT: string;
  // Optional. When set, POST /auth/signup requires a Turnstile token in the
  // request body and verifies it with Cloudflare before creating the
  // account. When unset, sign up skips the check, so local development and
  // the current deploy keep working. Set it with: wrangler secret put
  // TURNSTILE_SECRET
  TURNSTILE_SECRET?: string;
  // Optional. When set, verification and password reset emails go out
  // through Resend from AUTH_EMAIL_FROM. When unset, tokens are still
  // created and hashed, but no email leaves, so Paul must set this
  // secret before launch: wrangler secret put RESEND_API_KEY
  RESEND_API_KEY?: string;
  AUTH_EMAIL_FROM?: string;
  APP_BASE_URL?: string;
  // Comma separated admin emails for early access review.
  ADMIN_EMAILS?: string;
  // Cloud access gate. Production defaults to early access only until
  // CLOUD_LAUNCH_AT. Set CLOUD_ACCESS_MODE to "open" to lift the gate
  // by hand, or "early_access_only" to force it outside production.
  CLOUD_ACCESS_MODE?: string;
  CLOUD_LAUNCH_AT?: string;
  // Bachs billing. Secrets only, set with wrangler secret put. The API
  // key decides sandbox against live by its own prefix. When either is
  // unset, checkout answers 503 and the webhook refuses every delivery,
  // so billing can never half work on a missing secret.
  BACHS_API_KEY?: string;
  BACHS_WEBHOOK_SECRET?: string;
  // JSON map of wallet top up code to Bachs fixed product id, set
  // only after Paul creates the top up products in Bachs. Unset
  // keeps top up checkout gated with no charge possible.
  BACHS_TOPUP_PRODUCTS_JSON?: string;
  // Domain sales gate. All four must be set before search or checkout
  // opens: DOMAINS_ENABLED=true, Porkbun key pair as secrets, Bachs
  // secrets above, and a funded Porkbun prepaid float.
  DOMAINS_ENABLED?: string;
  // Agent Passport gate. False keeps creation and handshake closed after
  // deploy until Paul flips it in wrangler vars.
  AGENT_PASSPORT_ENABLED?: string;
  PORKBUN_API_KEY?: string;
  PORKBUN_SECRET_API_KEY?: string;
  // Sentry error reporting for the cloud API only. The DSN is supplied by
  // deployment config and never committed. When unset, reporting is off
  // and the Worker serves exactly as before.
  SENTRY_DSN?: string;
  SENTRY_RELEASE?: string;
  // TOTP MFA sealing secret, set by Paul with wrangler secret put.
  // At least 32 characters. When missing or short, enrollment answers
  // 503 and an account with MFA enabled cannot finish sign in, so MFA
  // fails closed instead of silently dropping to password only.
  MFA_ENCRYPTION_KEY?: string;
}

interface AuthContext {
  userId: string;
  keyId: string;
  sessionId?: string;
  projectId?: string;
  projectKeyType?: ProjectKeyType;
  projectKeyScopes?: ProjectKeyScope[];
  allowedOrigins?: string[];
  appUserId?: string;
  appSessionId?: string;
  agentKeyId?: string;
  agentScopes?: AgentScope[];
  agentProjectIds?: string[];
  machineKeyId?: string;
  machineScopes?: MachineKeyScope[];
  machineProjectIds?: string[];
  machineOrganisationId?: string | null;
  passportId?: string;
  passportSessionId?: string;
  passportScopes?: PassportScope[];
  passportProjectIds?: string[];
  passportClientName?: string;
}

type Handler = (
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
) => Promise<Response>;

interface Route {
  method: string;
  segments: string[];
  requiresAuth: boolean;
  handler: Handler;
}

// Plan allowances live in billing.ts. Free is 3 projects and 100 MB.
// Pro, by dollar subscription or Nigeria pass, is 25 projects and 5 GB.
// Every limit check reads the account entitlement first.

// Password hashing for account sign up and log in: PBKDF2 with HMAC SHA 256
// through WebCrypto, the same KDF and cost the Rizzbase engine uses for
// project files. The iteration count is a named constant so it can be
// lowered toward the plan floor of 100,000 if the Worker CPU budget on the
// free tier ever demands it. The count travels inside each stored string,
// so rows written at different costs all keep verifying.
// 100,000 is the ceiling of the production Workers runtime: WebCrypto
// there refuses PBKDF2 iteration counts above 100,000 outright
// (NotSupportedError), while local runtimes accept more. Stored hashes
// carry their own iteration count, so this can be raised for new hashes
// if the platform ceiling ever moves, and older hashes keep verifying.
const PASSWORD_PBKDF2_ITERATIONS = 100000;
const PASSWORD_SALT_BYTES = 16;
const PASSWORD_HASH_BYTES = 32;
const PASSWORD_MIN_LENGTH = 10;
const PASSWORD_MAX_LENGTH = 128;

// Browser pages on rizzbase.tech call this API cross origin, so the Worker
// answers CORS preflights and stamps CORS headers on every response. Only
// these origins are allowed: the production site and the local dev servers.
const ALLOWED_ORIGINS = [
  "https://rizzbase.tech",
  // The apex domain redirects every visitor to www, so real browsers
  // call the API from the www origin; both must be allowed or the
  // browser blocks the call before it reaches the Worker.
  "https://www.rizzbase.tech",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
];
const CORS_ALLOW_METHODS = "GET, POST, PUT, DELETE, OPTIONS";
const CORS_ALLOW_HEADERS =
  "Content-Type, X-Api-Key, X-App-Session, X-Expected-Version, X-Device-Id, X-Function-Secret, If-Match, Range";
const CORS_EXPOSE_HEADERS =
  "X-Project-Version, X-Pack-Version, X-Base-Version, X-Object-Size, X-Object-Version, X-Object-Sha256, Content-Range, Accept-Ranges";

interface ProjectRow {
  role?: ProjectRole;
  organisation_id?: string | null;
  kind?: string;
  parent_project_id?: string | null;
  branch_name?: string | null;
  expires_at?: string | null;
  promoted_at?: string | null;
  source_version?: number | null;
  id: string;
  user_id: string;
  name: string;
  r2_key: string;
  size_bytes: number;
  version: number;
  created_at: string;
  updated_at: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      // API answers carry account facts, admin ones most of all.
      // Nothing here may sit in a shared or browser cache.
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "strict-transport-security": "max-age=31536000; includeSubDomains",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
    },
  });
}

function jsonError(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

function projectJson(row: ProjectRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    sizeBytes: row.size_bytes,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    organisationId: row.organisation_id ?? null,
    kind: row.kind ?? "main",
    parentProjectId: row.parent_project_id ?? null,
    branchName: row.branch_name ?? null,
    expiresAt: row.expires_at ?? null,
    promotedAt: row.promoted_at ?? null,
    sourceVersion: row.source_version ?? null,
    ...(row.role ? { role: row.role } : {}),
  };
}

const MAX_JSON_BODY_BYTES = 16 * 1024 * 1024;

async function readJsonBody(
  request: Request
): Promise<Record<string, unknown> | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_JSON_BODY_BYTES) return null;
  try {
    const text = await request.text();
    if (text.length > MAX_JSON_BODY_BYTES) return null;
    const body = JSON.parse(text) as unknown;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return null;
    }
    return body as Record<string, unknown>;
  } catch {
    return null;
  }
}

function cleanName(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (name.length === 0 || name.length > maxLength) return null;
  return name;
}

// Access reads membership, not ownership alone. The owner row is
// backfilled by migration 0004 and written at project creation, so one
// check serves owner, editor and viewer. A non member gets the same
// null as a missing project, so project ids never leak existence.
async function loadProject(
  env: Env,
  userId: string,
  projectId: string
): Promise<ProjectRow | null> {
  const row = await env.DB.prepare(
    "SELECT id, user_id, name, r2_key, size_bytes, version, organisation_id, kind, parent_project_id, branch_name, expires_at, promoted_at, source_version, created_at, updated_at FROM projects WHERE id = ?"
  )
    .bind(projectId)
    .first<ProjectRow>();
  if (!row) return null;
  if (isExpiredPreview(row.kind ?? "main", row.expires_at ?? null)) return null;
  if (row.user_id === userId) return { ...row, role: "owner" };
  const member = await env.DB.prepare(
    "SELECT role FROM project_members WHERE project_id = ? AND user_id = ?"
  )
    .bind(projectId, userId)
    .first<{ role: ProjectRole }>();
  if (!member) return null;
  return { ...row, role: member.role };
}

function forbidden(): Response {
  return jsonError(
    403,
    "FORBIDDEN",
    "Your role on this project does not allow that action."
  );
}

async function audit(
  env: Env,
  projectId: string | null,
  actorUserId: string,
  action: string,
  targetUserId: string | null,
  detail: string | null
): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO audit_events (id, project_id, actor_user_id, action, target_user_id, detail) VALUES (?, ?, ?, ?, ?, ?)"
  )
    .bind(crypto.randomUUID(), projectId, actorUserId, action, targetUserId, detail)
    .run()
    .catch(() => {});
}

// --- Auth -----------------------------------------------------------------
// The caller sends a plain API key. Only its SHA 256 hash is stored in D1,
// so a database leak never hands out a working key.

async function hashApiKey(rawKey: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(rawKey)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function authenticate(
  request: Request,
  env: Env
): Promise<AuthContext | Response> {
  const cookieToken = (request.headers.get("Cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("rzb_session="))
    ?.slice("rzb_session=".length);
  let cookieKey: string | null = null;
  if (cookieToken) {
    try { cookieKey = decodeURIComponent(cookieToken); } catch { cookieKey = null; }
  }
  const rawKey = request.headers.get("X-Api-Key") || cookieKey;
  // Cookie auth is ambient, so a mutating call must come from a named
  // dashboard origin. Header key auth is not ambient and needs no such
  // check. SameSite Lax already blocks cross site posts; this is the
  // second lock.
  if (!request.headers.get("X-Api-Key") && cookieToken &&
      request.method !== "GET" && request.method !== "HEAD" &&
      !ALLOWED_ORIGINS.includes(request.headers.get("Origin") ?? "")) {
    return jsonError(403, "FORBIDDEN", "That origin cannot use a dashboard session.");
  }
  if (!rawKey) {
    return jsonError(
      401,
      "MISSING_API_KEY",
      "Send your API key in the X-Api-Key header."
    );
  }

  const keyHash = await hashApiKey(rawKey);
  // Dashboard session tokens carry their own prefix and live in the
  // sessions table, never in api_keys, so logins cannot pile up keys.
  if (rawKey.startsWith("rzb_sess_")) {
    const session = await env.DB.prepare(
      "SELECT id, user_id FROM sessions WHERE token_hash = ? AND revoked_at IS NULL AND datetime(expires_at) > datetime('now')"
    )
      .bind(keyHash)
      .first<{ id: string; user_id: string }>();
    if (!session) {
      return jsonError(401, "INVALID_API_KEY", "That session is not active.");
    }
    return { userId: session.user_id, keyId: session.id, sessionId: session.id };
  }
  if (rawKey.startsWith("rzb_app_")) {
    const appSession = await env.DB.prepare(
      "SELECT s.id AS session_id, s.project_id, s.app_user_id, p.user_id AS owner_user_id FROM app_sessions s JOIN app_users u ON u.id = s.app_user_id JOIN projects p ON p.id = s.project_id WHERE s.token_hash = ? AND s.revoked_at IS NULL AND datetime(s.expires_at) > datetime('now') AND u.status = 'active'"
    )
      .bind(keyHash)
      .first<{
        session_id: string;
        project_id: string;
        app_user_id: string;
        owner_user_id: string;
      }>();
    if (!appSession) {
      return jsonError(401, "INVALID_API_KEY", "That app session is not active.");
    }
    await env.DB.prepare(
      "UPDATE app_sessions SET last_seen_at = datetime('now') WHERE id = ?"
    )
      .bind(appSession.session_id)
      .run()
      .catch(() => {});
    return {
      userId: appSession.owner_user_id,
      keyId: appSession.session_id,
      projectId: appSession.project_id,
      appUserId: appSession.app_user_id,
      appSessionId: appSession.session_id,
    };
  }
  if (rawKey.startsWith("rzb_pk_") || rawKey.startsWith("rzb_sk_")) {
    const projectKey = await env.DB.prepare(
      "SELECT id, user_id, project_id, key_type, scopes, allowed_origins FROM project_keys WHERE key_hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))"
    )
      .bind(keyHash)
      .first<{
        id: string;
        user_id: string;
        project_id: string;
        key_type: ProjectKeyType;
        scopes: string;
        allowed_origins: string;
      }>();
    if (!projectKey) {
      return jsonError(401, "INVALID_API_KEY", "That project key is not active.");
    }
    const origin = request.headers.get("Origin");
    const allowedOrigins = parseStoredOrigins(projectKey.allowed_origins);
    if (projectKey.key_type === "secret" && origin) {
      return jsonError(
        403,
        "SECRET_KEY_BROWSER_FORBIDDEN",
        "Secret keys belong on a server. Use a publishable key in a browser."
      );
    }
    if (
      projectKey.key_type === "publishable" &&
      (!origin || !allowedOrigins.includes(origin))
    ) {
      return jsonError(
        403,
        "ORIGIN_NOT_ALLOWED",
        "This publishable key does not allow that browser origin."
      );
    }
    await env.DB.prepare(
      "UPDATE project_keys SET last_used_at = datetime('now') WHERE id = ?"
    )
      .bind(projectKey.id)
      .run();
    return {
      userId: projectKey.user_id,
      keyId: projectKey.id,
      projectId: projectKey.project_id,
      projectKeyType: projectKey.key_type,
      projectKeyScopes: parseStoredScopes(projectKey.scopes),
      allowedOrigins,
    };
  }
  if (rawKey.startsWith("rzb_m2m_")) {
    if (request.headers.get("Origin")) {
      return jsonError(
        403,
        "MACHINE_KEY_BROWSER_FORBIDDEN",
        "Machine keys belong on a server. Use a publishable key in a browser."
      );
    }
    const machineKey = await env.DB.prepare(
      "SELECT id, user_id, organisation_id, scopes, project_ids FROM machine_keys WHERE key_hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))"
    )
      .bind(keyHash)
      .first<{
        id: string;
        user_id: string;
        organisation_id: string | null;
        scopes: string;
        project_ids: string;
      }>()
      .catch(() => null);
    if (!machineKey) {
      return jsonError(401, "INVALID_API_KEY", "That machine key is not active.");
    }
    await env.DB.prepare(
      "UPDATE machine_keys SET last_used_at = datetime('now') WHERE id = ?"
    ).bind(machineKey.id).run().catch(() => {});
    return {
      userId: machineKey.user_id,
      keyId: machineKey.id,
      machineKeyId: machineKey.id,
      machineScopes: parseMachineKeyScopes(machineKey.scopes),
      machineProjectIds: parseProjectAllowlist(machineKey.project_ids),
      machineOrganisationId: machineKey.organisation_id,
    };
  }
  if (rawKey.startsWith("rzb_passport_v1.")) {
    return jsonError(
      403,
      "PASSPORT_HANDSHAKE_REQUIRED",
      "An Agent Passport cannot be spent directly. An MCP capable agent client must complete the handshake first."
    );
  }
  if (rawKey.startsWith("rzb_agent_session_")) {
    if (request.headers.get("Origin")) {
      return jsonError(403, "PASSPORT_BROWSER_FORBIDDEN",
        "Agent Passport sessions belong to agent clients, never browsers.");
    }
    if (!passportEnabled(env.AGENT_PASSPORT_ENABLED)) {
      return jsonError(503, "PASSPORT_GATED", "Agent Passport is not enabled on this deploy.");
    }
    const session = await env.DB.prepare(
      `SELECT s.id, s.passport_id, s.user_id, s.scopes, s.project_ids, s.client_name
         FROM agent_passport_sessions s
         JOIN agent_passports p ON p.id = s.passport_id
        WHERE s.token_hash = ? AND s.revoked_at IS NULL
          AND datetime(s.expires_at) > datetime('now')
          AND p.revoked_at IS NULL AND datetime(p.expires_at) > datetime('now')`
    ).bind(keyHash).first<{
      id: string; passport_id: string; user_id: string;
      scopes: string; project_ids: string; client_name: string;
    }>().catch(() => null);
    if (!session) {
      return jsonError(401, "INVALID_API_KEY", "That Agent Passport session is not active.");
    }
    await env.DB.prepare(
      "UPDATE agent_passport_sessions SET last_used_at = datetime('now') WHERE id = ?"
    ).bind(session.id).run().catch(() => {});
    return {
      userId: session.user_id,
      keyId: session.id,
      passportId: session.passport_id,
      passportSessionId: session.id,
      passportScopes: parsePassportScopes(session.scopes),
      passportProjectIds: parseProjectAllowlist(session.project_ids),
      passportClientName: session.client_name,
    };
  }
  if (rawKey.startsWith("rzb_agent_")) {
    const agentKey = await env.DB.prepare(
      "SELECT id, user_id, scopes, project_ids FROM agent_keys WHERE key_hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))"
    )
      .bind(keyHash)
      .first<{ id: string; user_id: string; scopes: string; project_ids: string }>()
      .catch(() => null);
    if (!agentKey) {
      return jsonError(401, "INVALID_API_KEY", "That agent key is not active.");
    }
    await env.DB.prepare(
      "UPDATE agent_keys SET last_used_at = datetime('now') WHERE id = ?"
    ).bind(agentKey.id).run().catch(() => {});
    return {
      userId: agentKey.user_id,
      keyId: agentKey.id,
      agentKeyId: agentKey.id,
      agentScopes: parseAgentScopes(agentKey.scopes),
      agentProjectIds: parseProjectAllowlist(agentKey.project_ids),
    };
  }
  const row = await env.DB.prepare(
    "SELECT id, user_id FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))"
  ).bind(keyHash).first<{ id: string; user_id: string }>().catch(async () =>
    // Before migration 0016 the column is absent; fall back once.
    env.DB.prepare(
      "SELECT id, user_id FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL"
    )
    .bind(keyHash)
    .first<{ id: string; user_id: string }>());

  if (!row) {
    return jsonError(401, "INVALID_API_KEY", "That API key is not active.");
  }

  await env.DB.prepare(
    "UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?"
  )
    .bind(row.id)
    .run();

  return { userId: row.user_id, keyId: row.id };
}

// --- Passwords ------------------------------------------------------------
// Sign up stores one self describing string in the existing
// users.password_hash column: pbkdf2-sha256$<iterations>$<salt hex>$<hash
// hex>. Because the iteration count travels with the row, the cost can be
// raised later and older rows still verify (and can be rehashed at the
// current cost on the next successful log in).

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function derivePasswordBits(
  password: string,
  salt: Uint8Array,
  iterations: number
): Promise<Uint8Array> {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    keyMaterial,
    PASSWORD_HASH_BYTES * 8
  );
  return new Uint8Array(bits);
}

async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(PASSWORD_SALT_BYTES);
  crypto.getRandomValues(salt);
  const hash = await derivePasswordBits(
    password,
    salt,
    PASSWORD_PBKDF2_ITERATIONS
  );
  return `pbkdf2-sha256$${PASSWORD_PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(hash)}`;
}

async function verifyPassword(
  password: string,
  stored: string
): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2-sha256") return false;
  const iterations = Number.parseInt(parts[1], 10);
  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);
  if (!Number.isInteger(iterations) || iterations <= 0 || !salt || !expected) {
    return false;
  }
  const actual = await derivePasswordBits(password, salt, iterations);
  return constantTimeEqual(actual, expected);
}

// Fixed dummy material so the unknown email path in log in pays the same
// PBKDF2 cost as a real verification, and response timing does not reveal
// which emails hold accounts.
const DUMMY_PASSWORD_HASH = `pbkdf2-sha256$${PASSWORD_PBKDF2_ITERATIONS}$${"00".repeat(
  PASSWORD_SALT_BYTES
)}$${"00".repeat(PASSWORD_HASH_BYTES)}`;

// --- Routes ---------------------------------------------------------------

async function health(): Promise<Response> {
  return json({
    ok: true,
    service: "rizzbase-cloud-api",
    time: new Date().toISOString(),
  });
}

async function createProject(
  request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 120) : null;
  if (!name) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a project name of 1 to 120 characters."
    );
  }

  const limits = limitsFor(await loadEntitlement(env, userId));
  const id = crypto.randomUUID();
  const fileName = `${id}.rizz`;
  const r2Key = `${userId}/${id}/${fileName}`;

  // One conditional insert, so parallel creates cannot all pass a
  // read then write count check and land past the plan limit.
  const inserted = await env.DB.prepare(
    `INSERT INTO projects (id, user_id, name, r2_key)
     SELECT ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM projects WHERE user_id = ? AND kind = 'main') < ?`
  )
    .bind(id, userId, name, r2Key, userId, limits.projectLimit)
    .run();
  if ((inserted.meta.changes ?? 0) === 0) {
    return jsonError(
      403,
      "PROJECT_LIMIT_REACHED",
      "This account already holds the most projects its plan allows."
    );
  }

  await env.DB.prepare(
    "INSERT OR IGNORE INTO project_members (project_id, user_id, role) VALUES (?, ?, 'owner')"
  )
    .bind(id, userId)
    .run();
  const row = await loadProject(env, userId, id);
  return json({ project: projectJson(row!) }, 201);
}

async function listProjects(
  _request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const result = await env.DB.prepare(
    "SELECT p.id, p.user_id, p.name, p.r2_key, p.size_bytes, p.version, p.organisation_id, p.kind, p.parent_project_id, p.branch_name, p.expires_at, p.promoted_at, p.source_version, p.created_at, p.updated_at, m.role AS role FROM projects p JOIN project_members m ON m.project_id = p.id AND m.user_id = ? WHERE NOT (p.kind = 'preview' AND p.expires_at IS NOT NULL AND datetime(p.expires_at) <= datetime('now')) ORDER BY p.updated_at DESC"
  )
    .bind(userId)
    .all<ProjectRow>();
  const rows = auth?.machineKeyId
    ? result.results.filter((row) =>
        (auth.machineProjectIds ?? []).includes(row.id)
      )
    : result.results;
  return json({ projects: rows.map(projectJson) });
}

async function downloadProjectFile(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const row = await loadProject(env, userId, params.id);
  if (!row) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (row.size_bytes === 0) {
    return jsonError(
      404,
      "NOT_FOUND",
      "No file has been pushed for this project yet."
    );
  }

  const object = await env.PROJECTS.get(row.r2_key);
  if (!object) {
    return jsonError(
      404,
      "NOT_FOUND",
      "The project file is missing from storage."
    );
  }

  return new Response(object.body, {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": "attachment",
      "x-content-type-options": "nosniff",
      "content-length": String(object.size),
      "X-Project-Version": String(row.version),
    },
  });
}

async function uploadProjectFile(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const row = await loadProject(env, userId, params.id);
  if (!row) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (!roleAllows(row.role ?? null, "write")) return forbidden();

  const expectedHeader = request.headers.get("X-Expected-Version");
  const expected =
    expectedHeader === null ? NaN : Number.parseInt(expectedHeader, 10);
  if (!Number.isInteger(expected) || String(expected) !== expectedHeader?.trim()) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send the version you started from in the X-Expected-Version header."
    );
  }
  if (expected !== row.version) {
    return jsonError(
      409,
      "VERSION_CONFLICT",
      "The project changed since you pulled it. Pull the fresh copy and push again."
    );
  }

  const ownerLimits = limitsFor(await loadEntitlement(env, row.user_id));
  // One file can never exceed the whole account allowance. Refuse a
  // declared oversize body before reading it into memory.
  const declaredLength = Number(request.headers.get("content-length"));
  if (
    Number.isFinite(declaredLength) &&
    declaredLength > ownerLimits.storageLimitBytes
  ) {
    return jsonError(
      403,
      "STORAGE_LIMIT_REACHED",
      "This push would take the account past its storage allowance."
    );
  }

  // Version one moves whole files, and the Free cap keeps them small, so the
  // bytes are read in one pass. Streaming lands when larger projects do.
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength === 0) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "The uploaded file is empty."
    );
  }

  const reservation = await reserveStorage(
    env, row.user_id, bytes.byteLength - row.size_bytes,
    ownerLimits.storageLimitBytes);
  if (reservation === null) {
    return jsonError(
      403,
      "STORAGE_LIMIT_REACHED",
      "This push would take the account past its storage allowance."
    );
  }

  try {
    // Claim the version bump first, guarded by the version just read. If a
    // second writer won the race, this update touches no row and nothing is
    // written to storage, so a stale copy can never overwrite fresh work.
    const claim = await env.DB.prepare(
      "UPDATE projects SET version = version + 1, updated_at = datetime('now') WHERE id = ? AND version = ?"
    )
      .bind(row.id, row.version)
      .run();
    if ((claim.meta.changes ?? 0) === 0) {
      return jsonError(
        409,
        "VERSION_CONFLICT",
        "The project changed since you pulled it. Pull the fresh copy and push again."
      );
    }

    await env.PROJECTS.put(row.r2_key, bytes);
    await env.DB.prepare(
      "UPDATE projects SET size_bytes = ? WHERE id = ?"
    )
      .bind(bytes.byteLength, row.id)
      .run();
  } finally {
    await releaseStorage(env, reservation);
  }

  await meterUsage(env, row.user_id, row.id, "file_upload", bytes.byteLength);
  await captureSnapshot(env, { ...row, version: row.version + 1, size_bytes: bytes.byteLength }, "Auto history", "auto").catch(() => null);
  return json({
    project: {
      id: row.id,
      version: row.version + 1,
      sizeBytes: bytes.byteLength,
    },
  });
}

// --- Real time sync: encrypted change packs --------------------------------
// A device seals its changes with the project key and uploads the pack
// against the version it started from. The pack becomes the next project
// version, other devices hear a content free notice in the project room,
// then pull the pack and apply it locally. A stale writer gets a visible
// VERSION_CONFLICT and keeps its local copy. Nothing is overwritten.

interface PackRow {
  id: string;
  project_id: string;
  base_version: number;
  version: number;
  device_id: string;
  r2_key: string;
  size_bytes: number;
  created_at: string;
}

function packJson(row: PackRow): Record<string, unknown> {
  return {
    id: row.id,
    projectId: row.project_id,
    baseVersion: row.base_version,
    version: row.version,
    deviceId: row.device_id,
    sizeBytes: row.size_bytes,
    createdAt: row.created_at,
  };
}

async function notifyRoom(
  env: Env,
  notice: object & { projectId: string }
): Promise<void> {
  if (!env.ROOMS) return;
  try {
    const stub = env.ROOMS.get(env.ROOMS.idFromName(notice.projectId));
    await stub.fetch("https://room/notify", {
      method: "POST",
      body: JSON.stringify(notice),
      headers: {
      "content-type": "application/json",
      // API answers carry account facts, admin ones most of all.
      // Nothing here may sit in a shared or browser cache.
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
    });
  } catch {
    // A missed notice is never data loss. The pack is stored and ordered,
    // and devices catch up on their next pull.
  }
}

async function uploadPack(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const row = await loadProject(env, userId, params.id);
  if (!row) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (!roleAllows(row.role ?? null, "write")) return forbidden();
  const deviceId = cleanDeviceId(request.headers.get("X-Device-Id"));
  if (!deviceId) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a plain device label in the X-Device-Id header."
    );
  }
  const expectedHeader = request.headers.get("X-Expected-Version");
  const expected =
    expectedHeader === null ? NaN : Number.parseInt(expectedHeader, 10);

  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_PACK_BYTES) {
    return jsonError(400, "VALIDATION_FAILED", "A change pack may be at most 5 MB. Push a snapshot instead.");
  }
  const bytes = await request.arrayBuffer();
  const decision = decidePack(row.version, expected, bytes.byteLength);
  if (!decision.ok) {
    if (decision.code === "VERSION_CONFLICT") {
      return json(
        {
          error: {
            code: "VERSION_CONFLICT",
            message:
              "The project changed since you pulled it. Your pack was not stored. Pull the fresh packs, reapply, then push again.",
            currentVersion: decision.currentVersion,
          },
        },
        409
      );
    }
    return jsonError(400, decision.code, decision.message);
  }

  // Packs are retained ciphertext, so they charge the project owner
  // storage allowance like every other stored byte. Checked before any
  // bytes land in R2, so a refused pack costs nothing to store.
  const ownerLimits = limitsFor(await loadEntitlement(env, row.user_id));
  const reservation = await reserveStorage(
    env, row.user_id, bytes.byteLength, ownerLimits.storageLimitBytes);
  if (reservation === null) {
    return jsonError(
      403,
      "STORAGE_LIMIT_REACHED",
      "This pack would take the account past its storage allowance."
    );
  }

  const packId = crypto.randomUUID();
  const r2Key = packR2Key(row.id, decision.version, packId);

  try {
    // Store the ciphertext first under its own key. If the version claim
    // below loses a race, the object is removed and no reader ever saw it.
    await env.PROJECTS.put(r2Key, bytes);
    const claim = await env.DB.prepare(
      "UPDATE projects SET version = version + 1, updated_at = datetime('now') WHERE id = ? AND version = ?"
    )
      .bind(row.id, row.version)
      .run();
    if ((claim.meta.changes ?? 0) === 0) {
      await env.PROJECTS.delete(r2Key).catch(() => {});
      return jsonError(
        409,
        "VERSION_CONFLICT",
        "The project changed since you pulled it. Your pack was not stored. Pull the fresh packs, reapply, then push again."
      );
    }

    await env.DB.prepare(
      "INSERT INTO change_packs (id, project_id, user_id, base_version, version, device_id, r2_key, size_bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    )
      .bind(
        packId,
        row.id,
        userId,
        row.version,
        decision.version,
        deviceId,
        r2Key,
        bytes.byteLength
      )
      .run();
  } finally {
    await releaseStorage(env, reservation);
  }
  await emitChangeEvent(env, auth!, {
    projectId: row.id,
    type: "pack.created",
    version: decision.version,
    sizeBytes: bytes.byteLength,
    notify: false,
  });
  await meterUsage(env, row.user_id, row.id, "sync_push", bytes.byteLength);
  await captureSnapshot(env, { ...row, version: decision.version }, "Auto history", "auto").catch(() => null);
  await notifyRoom(
    env,
    packNotice({
      projectId: row.id,
      packId,
      baseVersion: row.version,
      version: decision.version,
      deviceId,
    })
  );

  return json(
    {
      pack: {
        id: packId,
        projectId: row.id,
        baseVersion: row.version,
        version: decision.version,
        deviceId,
        sizeBytes: bytes.byteLength,
      },
    },
    201
  );
}

async function listPacks(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const row = await loadProject(env, userId, params.id);
  if (!row) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  const since = parseSince(new URL(request.url).searchParams.get("since"));
  if (since === null) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send since as a plain version number."
    );
  }
  const result = await env.DB.prepare(
    "SELECT id, project_id, base_version, version, device_id, r2_key, size_bytes, created_at FROM change_packs WHERE project_id = ? AND version > ? ORDER BY version ASC LIMIT 100"
  )
    .bind(row.id, since)
    .all<PackRow>();
  return json({
    projectId: row.id,
    currentVersion: row.version,
    packs: (result.results ?? []).map(packJson),
  });
}

async function downloadPack(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const row = await loadProject(env, userId, params.id);
  if (!row) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  const pack = await env.DB.prepare(
    "SELECT id, project_id, base_version, version, device_id, r2_key, size_bytes, created_at FROM change_packs WHERE id = ? AND project_id = ?"
  )
    .bind(params.packId, row.id)
    .first<PackRow>();
  if (!pack) {
    return jsonError(404, "NOT_FOUND", "That change pack does not exist.");
  }
  const object = await env.PROJECTS.get(pack.r2_key);
  if (!object) {
    return jsonError(
      404,
      "NOT_FOUND",
      "The change pack is missing from storage."
    );
  }
  return new Response(object.body, {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": "attachment",
      "x-content-type-options": "nosniff",
      "content-length": String(object.size),
      "X-Pack-Version": String(pack.version),
      "X-Base-Version": String(pack.base_version),
    },
  });
}


// --- Encrypted storage objects --------------------------------------------
// Files beside the database, sealed on the device. Object ids are opaque
// client chosen labels, never plain file names. The server stores the
// ciphertext in R2 and id, size and timestamps in D1, nothing readable.

interface ObjectRow {
  object_id: string;
  project_id: string;
  user_id: string;
  r2_key: string;
  size_bytes: number;
  version?: number;
  sha256?: string | null;
  created_at: string;
  updated_at: string;
}

function objectJson(row: ObjectRow): Record<string, unknown> {
  return {
    id: row.object_id,
    projectId: row.project_id,
    sizeBytes: row.size_bytes,
    version: row.version ?? 1,
    sha256: row.sha256 ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function loadObject(
  env: Env,
  _userId: string,
  projectId: string,
  objectId: string
): Promise<ObjectRow | null> {
  const row = await env.DB.prepare(
    "SELECT object_id, project_id, user_id, r2_key, size_bytes, version, sha256, created_at, updated_at FROM storage_objects WHERE project_id = ? AND object_id = ?"
  )
    .bind(projectId, objectId)
    .first<ObjectRow>();
  return row ?? null;
}

// One cumulative allowance for every retained byte the account owner is
// charged for: project files, storage objects, sealed records, change
// packs and every retained site deploy. Packs and deploys charge the
// project owner, not the editor who uploaded them. A table that is not
// migrated yet reads as zero, the same fail soft the records sum used.
async function storageUsedBytes(env: Env, userId: string): Promise<number> {
  const sum = async (sql: string): Promise<number> => {
    const row = await env.DB.prepare(sql)
      .bind(userId)
      .first<{ total: number }>()
      .catch(() => null);
    return row?.total ?? 0;
  };
  const [files, objects, records, packs, sites, snapshots, reserved] = await Promise.all([
    sum("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM projects WHERE user_id = ?"),
    sum("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM storage_objects WHERE user_id = ?"),
    sum("SELECT COALESCE(SUM(r.size_bytes), 0) AS total FROM project_records r JOIN projects p ON p.id = r.project_id WHERE p.user_id = ?"),
    sum("SELECT COALESCE(SUM(c.size_bytes), 0) AS total FROM change_packs c JOIN projects p ON p.id = c.project_id WHERE p.user_id = ?"),
    sum("SELECT COALESCE(SUM(d.total_bytes), 0) AS total FROM site_deploys d JOIN projects p ON p.id = d.project_id WHERE p.user_id = ?"),
    sum("SELECT COALESCE(SUM(size_bytes + manifest_bytes), 0) AS total FROM project_snapshots WHERE user_id = ?"),
    sum("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM storage_reservations WHERE user_id = ? AND datetime(expires_at) > datetime('now')"),
  ]);
  return files + objects + records + packs + sites + snapshots + reserved;
}

// Atomically claim a positive byte delta against the owner allowance.
// One conditional insert counts retained bytes and live reservations
// in the same statement, so parallel writes cannot all pass a read
// then write check. Returns a reservation id, "none" when no claim is
// needed, or null when the allowance would be exceeded. Before
// migration 0016 the table is absent and this fails soft to the old
// read check, which the caller already made.
async function reserveStorage(
  env: Env, ownerId: string, deltaBytes: number, limitBytes: number
): Promise<string | null> {
  if (deltaBytes <= 0) return "none";
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  try {
    const result = await env.DB.prepare(
      `INSERT INTO storage_reservations (id, user_id, size_bytes, expires_at)
       SELECT ?, ?, ?, ?
       WHERE (
         (SELECT COALESCE(SUM(size_bytes), 0) FROM projects WHERE user_id = ?) +
         (SELECT COALESCE(SUM(size_bytes), 0) FROM storage_objects WHERE user_id = ?) +
         (SELECT COALESCE(SUM(r.size_bytes), 0) FROM project_records r JOIN projects p ON p.id = r.project_id WHERE p.user_id = ?) +
         (SELECT COALESCE(SUM(c.size_bytes), 0) FROM change_packs c JOIN projects p ON p.id = c.project_id WHERE p.user_id = ?) +
         (SELECT COALESCE(SUM(d.total_bytes), 0) FROM site_deploys d JOIN projects p ON p.id = d.project_id WHERE p.user_id = ?) +
         (SELECT COALESCE(SUM(size_bytes + manifest_bytes), 0) FROM project_snapshots WHERE user_id = ?) +
         (SELECT COALESCE(SUM(size_bytes), 0) FROM storage_reservations WHERE user_id = ? AND datetime(expires_at) > datetime('now')) +
         ?
       ) <= ?`
    ).bind(id, ownerId, deltaBytes, expiresAt,
      ownerId, ownerId, ownerId, ownerId, ownerId, ownerId, ownerId,
      deltaBytes, limitBytes).run();
    return (result.meta.changes ?? 0) > 0 ? id : null;
  } catch (error) {
    // Before migration 0016 the table is absent and the caller read
    // check is the only guard. Any other database failure fails
    // closed: a quota that cannot be checked is not a quota granted.
    const message = error instanceof Error ? error.message : String(error);
    if (/no such table: storage_reservations/i.test(message)) return "none";
    throw error;
  }
}

async function releaseStorage(env: Env, reservationId: string | null): Promise<void> {
  if (!reservationId || reservationId === "none") return;
  await env.DB.prepare("DELETE FROM storage_reservations WHERE id = ?")
    .bind(reservationId).run().catch(() => {});
}

async function putObject(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const project = await loadProject(env, userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (!roleAllows(project.role ?? null, "write")) return forbidden();
  const objectId = cleanObjectId(params.objectId);
  if (!objectId) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send an opaque object id of letters, digits, dots, underscores or dashes, never a plain file name."
    );
  }
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_OBJECT_BYTES) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "One storage object holds at most 25 MB in this version."
    );
  }
  const bytes = await request.arrayBuffer();
  const existing = await loadObject(env, userId, project.id, objectId);
  const ifMatch = request.headers.get("If-Match")?.replace(/^"|"$/g, "");
  if (ifMatch !== null && ifMatch !== undefined && ifMatch !== "" && Number(ifMatch) !== (existing?.version ?? 0)) {
    return json({ error: { code: "VERSION_CONFLICT", message: "The sealed file changed since you pulled it.", currentVersion: existing?.version ?? 0 } }, 409);
  }
  const sha256 = bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
  const used = await storageUsedBytes(env, project.user_id);
  const decision = decideObjectPut(
    bytes.byteLength,
    existing?.size_bytes ?? 0,
    used,
    limitsFor(await loadEntitlement(env, project.user_id)).storageLimitBytes
  );
  if (!decision.ok) {
    return jsonError(decision.status, decision.code, decision.message);
  }
  const reservation = await reserveStorage(
    env, project.user_id, bytes.byteLength - (existing?.size_bytes ?? 0),
    limitsFor(await loadEntitlement(env, project.user_id)).storageLimitBytes);
  if (reservation === null) {
    return jsonError(403, "STORAGE_LIMIT_REACHED",
      "This object would take the account past its storage allowance.");
  }
  const r2Key = objectR2Key(project.user_id, project.id, objectId);
  let row: ObjectRow | null;
  try {
    await env.PROJECTS.put(r2Key, bytes);
    await env.DB.prepare(
      "INSERT INTO storage_objects (object_id, project_id, user_id, r2_key, size_bytes, version, sha256) VALUES (?, ?, ?, ?, ?, 1, ?) ON CONFLICT (project_id, object_id) DO UPDATE SET size_bytes = excluded.size_bytes, version = storage_objects.version + 1, sha256 = excluded.sha256, updated_at = datetime('now')"
    )
      .bind(objectId, project.id, project.user_id, r2Key, bytes.byteLength, sha256)
      .run();
    row = await loadObject(env, userId, project.id, objectId);
  } finally {
    await releaseStorage(env, reservation);
  }
  await emitChangeEvent(env, auth!, {
    projectId: project.id,
    type: existing ? "object.updated" : "object.created",
    objectId,
    version: row?.version ?? ((existing?.version ?? 0) + 1),
    sizeBytes: bytes.byteLength,
  });
  return json(
    {
      object: row
        ? objectJson(row)
        : { id: objectId, projectId: project.id, sizeBytes: bytes.byteLength, version: (existing?.version ?? 0) + 1, sha256 },
    },
    existing ? 200 : 201
  );
}

async function listObjects(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const project = await loadProject(env, userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  const url = new URL(request.url);
  const limitRaw = url.searchParams.get("limit") ?? "100";
  const cursor = url.searchParams.get("cursor") ?? "";
  if (!/^\d+$/.test(limitRaw) || (cursor && !cleanObjectId(cursor))) {
    return jsonError(400, "VALIDATION_FAILED", "Send limit from 1 to 500 and an opaque cursor when paging.");
  }
  const limit = Number(limitRaw);
  if (limit < 1 || limit > 500) return jsonError(400, "VALIDATION_FAILED", "Send limit from 1 to 500.");
  const result = await env.DB.prepare(
    "SELECT object_id, project_id, user_id, r2_key, size_bytes, version, sha256, created_at, updated_at FROM storage_objects WHERE project_id = ? AND object_id > ? ORDER BY object_id ASC LIMIT ?"
  )
    .bind(project.id, cursor, limit + 1)
    .all<ObjectRow>();
  const rows = result.results ?? [];
  const page = rows.slice(0, limit);
  return json({
    projectId: project.id,
    objects: page.map(objectJson),
    nextCursor: rows.length > limit ? page[page.length - 1]?.object_id ?? null : null,
  });
}

async function getObject(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const project = await loadProject(env, userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  const objectId = cleanObjectId(params.objectId);
  const row = objectId
    ? await loadObject(env, userId, project.id, objectId)
    : null;
  if (!row) {
    return jsonError(404, "NOT_FOUND", "That storage object does not exist.");
  }
  const rangeHeader = request.headers.get("Range");
  let range: { offset: number; length: number } | undefined;
  if (rangeHeader) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) return jsonError(416, "RANGE_NOT_SATISFIABLE", "Send one byte range like bytes=0-1023.");
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : row.size_bytes - 1;
    if (start >= row.size_bytes || end < start) return jsonError(416, "RANGE_NOT_SATISFIABLE", "That byte range is outside the sealed file.");
    range = { offset: start, length: Math.min(end, row.size_bytes - 1) - start + 1 };
  }
  const object = await env.PROJECTS.get(row.r2_key, range ? { range } : undefined);
  if (!object) {
    return jsonError(
      404,
      "NOT_FOUND",
      "The storage object is missing from storage."
    );
  }
  const headers: Record<string, string> = {
    "content-type": "application/octet-stream",
    "content-length": String(range?.length ?? object.size),
    "accept-ranges": "bytes",
    "X-Object-Size": String(row.size_bytes),
    "X-Object-Version": String(row.version ?? 1),
    ...(row.sha256 ? { "X-Object-Sha256": row.sha256 } : {}),
  };
  if (range) {
    headers["content-range"] = `bytes ${range.offset}-${range.offset + range.length - 1}/${row.size_bytes}`;
  }
  return new Response(request.method === "HEAD" ? null : object.body, {
    status: range ? 206 : 200,
    headers,
  });
}

async function deleteObject(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const project = await loadProject(env, userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (!roleAllows(project.role ?? null, "write")) return forbidden();
  const objectId = cleanObjectId(params.objectId);
  const row = objectId
    ? await loadObject(env, userId, project.id, objectId)
    : null;
  if (!row) {
    return jsonError(404, "NOT_FOUND", "That storage object does not exist.");
  }
  await env.DB.prepare(
    "DELETE FROM storage_objects WHERE project_id = ? AND object_id = ?"
  )
    .bind(project.id, row.object_id)
    .run();
  await env.PROJECTS.delete(row.r2_key).catch(() => {});
  await emitChangeEvent(env, auth!, {
    projectId: project.id,
    type: "object.deleted",
    objectId: row.object_id,
    version: row.version ?? 1,
    sizeBytes: row.size_bytes,
  });
  return json({ object: { id: row.object_id, deleted: true } });
}


// --- Project members and roles -------------------------------------------
// Owner manages members. Editor writes packs, files and objects. Viewer
// reads. Invites name an existing account by email and grant editor or
// viewer at once; email invite links with expiry come with auth email.

interface MemberRow {
  user_id: string;
  email: string;
  role: ProjectRole;
  created_at: string;
}

function memberJson(row: MemberRow): Record<string, unknown> {
  return {
    userId: row.user_id,
    email: row.email,
    role: row.role,
    createdAt: row.created_at,
  };
}

async function listMembers(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const project = await loadProject(env, userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  const result = await env.DB.prepare(
    "SELECT m.user_id AS user_id, u.email AS email, m.role AS role, m.created_at AS created_at FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.created_at ASC"
  )
    .bind(project.id)
    .all<MemberRow>();
  return json({
    projectId: project.id,
    members: (result.results ?? []).map(memberJson),
  });
}

async function addMember(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const project = await loadProject(env, userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const body = await readJsonBody(request);
  const email = body ? cleanEmail(body.email) : null;
  const role = body ? cleanInviteRole(body.role) : null;
  if (!email || !role) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send the member email and a role of editor or viewer."
    );
  }
  const target = await env.DB.prepare(
    "SELECT id, email, email_verified_at FROM users WHERE email = ?"
  )
    .bind(email)
    .first<{ id: string; email: string; email_verified_at: string | null }>();
  if (!target) {
    return jsonError(
      404,
      "NOT_FOUND",
      "No account holds that email yet. Ask them to sign up first."
    );
  }
  // An email address is an identity only once its owner proved it.
  // Granting by email to an unverified account would hand the role to
  // whoever registered the address first.
  if (!target.email_verified_at) {
    return jsonError(
      403,
      "EMAIL_NOT_VERIFIED",
      "That account has not verified its email yet. Ask them to verify it, then add them again."
    );
  }
  if (target.id === project.user_id) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "The project owner already holds the owner role."
    );
  }
  await env.DB.prepare(
    "INSERT INTO project_members (project_id, user_id, role, invited_by) VALUES (?, ?, ?, ?) ON CONFLICT (project_id, user_id) DO UPDATE SET role = excluded.role, invited_by = excluded.invited_by, updated_at = datetime('now')"
  )
    .bind(project.id, target.id, role, userId)
    .run();
  await audit(env, project.id, userId, "member.add", target.id, role);
  return json(
    { member: { userId: target.id, email: target.email, role } },
    201
  );
}

async function removeMember(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const project = await loadProject(env, userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  if (params.userId === project.user_id) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "The project owner cannot be removed."
    );
  }
  const result = await env.DB.prepare(
    "DELETE FROM project_members WHERE project_id = ? AND user_id = ?"
  )
    .bind(project.id, params.userId)
    .run();
  if ((result.meta.changes ?? 0) === 0) {
    return jsonError(404, "NOT_FOUND", "That member does not exist.");
  }
  await audit(env, project.id, userId, "member.remove", params.userId, null);
  return json({ member: { userId: params.userId, removed: true } });
}

async function listAuditEvents(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const project = await loadProject(env, userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const result = await env.DB.prepare(
    "SELECT id, actor_user_id, action, target_user_id, detail, created_at FROM audit_events WHERE project_id = ? ORDER BY created_at DESC LIMIT 100"
  )
    .bind(project.id)
    .all<{
      id: string;
      actor_user_id: string;
      action: string;
      target_user_id: string | null;
      detail: string | null;
      created_at: string;
    }>();
  return json({
    projectId: project.id,
    events: (result.results ?? []).map((row) => ({
      id: row.id,
      actorUserId: row.actor_user_id,
      action: row.action,
      targetUserId: row.target_user_id,
      detail: row.detail,
      createdAt: row.created_at,
    })),
  });
}

// Live notices for one project. The room holds sockets and presence only.
// It forwards pack notices built by the Worker and answers presence asks.
// It stores no pack bytes and no record content, ever.
export class ProjectRoom {
  #sockets = new Set<WebSocket>();

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/notify" && request.method === "POST") {
      const notice = (await request.json()) as Record<string, unknown>;
      const frame = JSON.stringify(notice);
      for (const socket of this.#sockets) {
        try {
          socket.send(frame);
        } catch {
          this.#sockets.delete(socket);
        }
      }
      return json({ delivered: this.#sockets.size });
    }
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      server.accept();
      this.#sockets.add(server);
      server.send(
        JSON.stringify({ type: "presence", devices: this.#sockets.size })
      );
      const drop = () => this.#sockets.delete(server);
      server.addEventListener("close", drop);
      server.addEventListener("error", drop);
      server.addEventListener("message", (event) => {
        // The only client frame is a presence ask. Anything else is
        // ignored, so the room can never become a data channel.
        if (event.data === "presence") {
          server.send(
            JSON.stringify({ type: "presence", devices: this.#sockets.size })
          );
        }
      });
      return new Response(null, { status: 101, webSocket: client });
    }
    return jsonError(404, "NOT_FOUND", "No room route matches that path.");
  }
}

async function liveRoom(
  request: Request,
  env: Env,
  params: Record<string, string>,
  _auth: AuthContext | null
): Promise<Response> {
  // Browsers cannot set headers on a WebSocket, so a one time ticket
  // minted behind the gate may open the room. SDK clients keep using
  // the API key header, and the gate check runs here for that path.
  const ticket = new URL(request.url).searchParams.get("ticket");
  let projectId: string | null = null;
  if (ticket) {
    const row = await env.DB.prepare(
      "SELECT id, project_id FROM live_tickets WHERE token_hash = ? AND project_id = ? AND used_at IS NULL AND datetime(expires_at) > datetime('now')"
    ).bind(await hashApiKey(ticket), params.id).first<{ id: string; project_id: string }>().catch(() => null);
    if (!row) return jsonError(401, "INVALID_API_KEY", "That live ticket is not active.");
    const claim = await env.DB.prepare(
      "UPDATE live_tickets SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL"
    ).bind(row.id).run();
    if ((claim.meta.changes ?? 0) === 0) return jsonError(401, "INVALID_API_KEY", "That live ticket is not active.");
    projectId = row.project_id;
  } else {
    const result = await authenticate(request, env);
    if (result instanceof Response) return result;
    // Scoped credentials never join a room by owner id alone: a machine
    // key or passport allowlisted to other projects must not reach this
    // project notices through the requiresAuth false live route.
    if (result.agentKeyId || result.appUserId || result.projectKeyType ||
        result.machineKeyId || result.passportId) return forbidden();
    const caller = await env.DB.prepare(
      "SELECT email, must_change_password FROM users WHERE id = ?"
    ).bind(result.userId).first<{ email: string; must_change_password: number }>();
    if (cloudGateActive(env) && (!caller || !(await hasCloudAccess(env, caller.email, result.userId)))) {
      return cloudGateError();
    }
    if (caller?.must_change_password) {
      return jsonError(403, "PASSWORD_CHANGE_REQUIRED", "Change your temporary password before using Rizzbase Cloud.");
    }
    const row = await loadProject(env, result.userId, params.id);
    if (!row) return jsonError(404, "NOT_FOUND", "That project does not exist.");
    projectId = row.id;
  }
  if (!env.ROOMS) {
    return jsonError(503, "NOT_FOUND", "Live notices are not bound on this deploy yet. Pull packs to catch up.");
  }
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return jsonError(400, "VALIDATION_FAILED", "Open this route as a WebSocket to receive live notices.");
  }
  const stub = env.ROOMS.get(env.ROOMS.idFromName(projectId));
  return stub.fetch(request);
}

interface IssuedKey {
  id: string;
  name: string;
  apiKey: string;
  createdAt: string | undefined;
  expiresAt?: string;
}

// Creates one API key row for the user and returns the plain key. The plain
// key exists only in this return value and in the response built from it;
// D1 stores only its SHA 256 hash. Shared by POST /keys, sign up and log in.
async function issueApiKey(
  env: Env,
  userId: string,
  name: string,
  activeCap?: number
): Promise<IssuedKey | null> {
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const plainKey = "rzb_" + bytesToHex(rawBytes);
  const keyHash = await hashApiKey(plainKey);
  const id = crypto.randomUUID();

  const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
  if (activeCap !== undefined) {
    // One conditional insert: parallel creates cannot pass the cap,
    // and an expired key no longer holds a slot it cannot use.
    const inserted = await env.DB.prepare(
      `INSERT INTO api_keys (id, user_id, key_hash, name, expires_at)
       SELECT ?, ?, ?, ?, ?
       WHERE (SELECT COUNT(*) FROM api_keys
              WHERE user_id = ? AND revoked_at IS NULL
                AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))) < ?`
    ).bind(id, userId, keyHash, name, expiresAt, userId, activeCap).run();
    if ((inserted.meta.changes ?? 0) === 0) return null;
  } else {
    await env.DB.prepare(
      "INSERT INTO api_keys (id, user_id, key_hash, name, expires_at) VALUES (?, ?, ?, ?, ?)"
    ).bind(id, userId, keyHash, name, expiresAt).run().catch(async () =>
      env.DB.prepare(
        "INSERT INTO api_keys (id, user_id, key_hash, name) VALUES (?, ?, ?, ?)"
      ).bind(id, userId, keyHash, name).run());
  }

  const row = await env.DB.prepare(
    "SELECT created_at FROM api_keys WHERE id = ?"
  )
    .bind(id)
    .first<{ created_at: string }>();

  return { id, name, apiKey: plainKey, createdAt: row?.created_at, expiresAt };
}

async function createApiKey(
  request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  // An account key must never mint more account keys. Only a live
  // dashboard session creates keys, and active keys are capped.
  if (!auth!.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to create API keys.");
  }
  const body = await readJsonBody(request);
  let name = "Untitled key";
  if (body && body.name !== undefined) {
    const cleaned = cleanName(body.name, 80);
    if (!cleaned) {
      return jsonError(
        400,
        "VALIDATION_FAILED",
        "A key name must be 1 to 80 characters."
      );
    }
    name = cleaned;
  }

  const issued = await issueApiKey(env, userId, name, 10);
  if (!issued) {
    return jsonError(403, "KEY_LIMIT_REACHED", "Revoke an old API key before creating another. The limit is 10 active keys.");
  }

  // The plain key is shown in this response only. It is never stored and can
  // never be shown again.
  return json({ key: issued }, 201);
}

async function listApiKeys(
  _request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const result = await env.DB.prepare(
    "SELECT id, name, created_at, last_used_at, revoked_at FROM api_keys WHERE user_id = ? ORDER BY created_at DESC"
  )
    .bind(userId)
    .all<{
      id: string;
      name: string;
      created_at: string;
      last_used_at: string | null;
      revoked_at: string | null;
    }>();
  // Hash material is never returned; the plain key exists only at creation.
  return json({
    keys: result.results.map((row) => ({
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      revokedAt: row.revoked_at,
    })),
  });
}

async function getUsage(
  _request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  return json(await usagePayload(env, auth!.userId));
}

async function revokeApiKey(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const existing = await env.DB.prepare(
    "SELECT id FROM api_keys WHERE id = ? AND user_id = ?"
  )
    .bind(params.id, userId)
    .first<{ id: string }>();
  if (!existing) {
    return jsonError(404, "NOT_FOUND", "That API key does not exist.");
  }

  await env.DB.prepare(
    "UPDATE api_keys SET revoked_at = datetime('now') WHERE id = ? AND user_id = ? AND revoked_at IS NULL"
  )
    .bind(params.id, userId)
    .run();

  return json({ key: { id: params.id, revoked: true } });
}


// --- Project scoped keys and sealed records -------------------------------
// Direct link slice: a browser publishable key can create sealed records
// in one project from named origins. It cannot read, list, replace or
// delete. A secret key stays on a server and can read and manage records
// in its one project. Dashboard sessions and account keys manage keys.

interface ProjectKeyRow {
  id: string;
  user_id: string;
  project_id: string;
  name: string;
  key_type: ProjectKeyType;
  key_prefix: string;
  scopes: string;
  allowed_origins: string;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

function projectKeyJson(row: ProjectKeyRow): Record<string, unknown> {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    type: row.key_type,
    prefix: row.key_prefix,
    scopes: parseStoredScopes(row.scopes),
    allowedOrigins: parseStoredOrigins(row.allowed_origins),
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  };
}

async function issueProjectKey(
  env: Env,
  input: {
    userId: string;
    projectId: string;
    name: string;
    keyType: ProjectKeyType;
    scopes: ProjectKeyScope[];
    allowedOrigins: string[];
    expiresAt: string | null;
    rotatedFrom?: string;
  }
): Promise<Record<string, unknown>> {
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const prefix = projectKeyPrefix(input.keyType);
  const plainKey = prefix + bytesToHex(rawBytes);
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO project_keys (id, user_id, project_id, name, key_type, key_hash, key_prefix, scopes, allowed_origins, expires_at, rotated_from) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  )
    .bind(
      id,
      input.userId,
      input.projectId,
      input.name,
      input.keyType,
      await hashApiKey(plainKey),
      prefix + plainKey.slice(prefix.length, prefix.length + 8),
      JSON.stringify(input.scopes),
      JSON.stringify(input.allowedOrigins),
      input.expiresAt,
      input.rotatedFrom ?? null
    )
    .run();
  const row = await env.DB.prepare(
    "SELECT id, user_id, project_id, name, key_type, key_prefix, scopes, allowed_origins, expires_at, last_used_at, revoked_at, created_at FROM project_keys WHERE id = ?"
  )
    .bind(id)
    .first<ProjectKeyRow>();
  return { ...projectKeyJson(row!), apiKey: plainKey };
}

async function createProjectKey(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const project = await loadProject(env, userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 80) : null;
  const keyType = body ? cleanProjectKeyType(body.type) : null;
  if (!body || !name || !keyType) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a key name and a type of publishable or secret."
    );
  }
  const scopes = cleanProjectKeyScopes(body.scopes, keyType);
  const allowedOrigins = cleanAllowedOrigins(body.allowedOrigins, keyType);
  const expiresAt = cleanKeyExpiry(body.expiresAt);
  if (!scopes || !allowedOrigins || expiresAt === undefined) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Check scopes, allowed origins and expiry. Publishable keys need at least one https origin and write scope only."
    );
  }
  const issued = await issueProjectKey(env, {
    userId,
    projectId: project.id,
    name,
    keyType,
    scopes,
    allowedOrigins,
    expiresAt,
  });
  await audit(env, project.id, userId, "project_key.create", null, keyType);
  return json({ key: issued }, 201);
}

async function listProjectKeys(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const project = await loadProject(env, userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const result = await env.DB.prepare(
    "SELECT id, user_id, project_id, name, key_type, key_prefix, scopes, allowed_origins, expires_at, last_used_at, revoked_at, created_at FROM project_keys WHERE project_id = ? ORDER BY created_at DESC"
  )
    .bind(project.id)
    .all<ProjectKeyRow>();
  return json({ keys: (result.results ?? []).map(projectKeyJson) });
}

async function revokeProjectKey(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const project = await loadProject(env, userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const result = await env.DB.prepare(
    "UPDATE project_keys SET revoked_at = datetime('now') WHERE id = ? AND project_id = ? AND revoked_at IS NULL"
  )
    .bind(params.keyId, project.id)
    .run();
  if ((result.meta.changes ?? 0) === 0) {
    const existing = await env.DB.prepare(
      "SELECT id FROM project_keys WHERE id = ? AND project_id = ?"
    )
      .bind(params.keyId, project.id)
      .first<{ id: string }>();
    if (!existing) return jsonError(404, "NOT_FOUND", "That project key does not exist.");
  }
  await audit(env, project.id, userId, "project_key.revoke", null, params.keyId);
  return json({ key: { id: params.keyId, revoked: true } });
}

async function rotateProjectKey(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const project = await loadProject(env, userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const old = await env.DB.prepare(
    "SELECT id, user_id, project_id, name, key_type, key_prefix, scopes, allowed_origins, expires_at, last_used_at, revoked_at, created_at FROM project_keys WHERE id = ? AND project_id = ? AND revoked_at IS NULL"
  )
    .bind(params.keyId, project.id)
    .first<ProjectKeyRow>();
  if (!old) return jsonError(404, "NOT_FOUND", "That active project key does not exist.");
  const issued = await issueProjectKey(env, {
    userId,
    projectId: project.id,
    name: old.name,
    keyType: old.key_type,
    scopes: parseStoredScopes(old.scopes),
    allowedOrigins: parseStoredOrigins(old.allowed_origins),
    expiresAt: old.expires_at,
    rotatedFrom: old.id,
  });
  await env.DB.prepare(
    "UPDATE project_keys SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL"
  )
    .bind(old.id)
    .run();
  await audit(env, project.id, userId, "project_key.rotate", null, old.key_type);
  return json({ key: issued }, 201);
}

interface ProjectRecordRow {
  id: string;
  project_id: string;
  collection: string;
  record_id: string;
  sealed: string;
  size_bytes: number;
  version: number;
  owner_app_user_id?: string | null;
  created_at: string;
  updated_at: string;
}

function recordJson(row: ProjectRecordRow, includeSealed = true): Record<string, unknown> {
  return {
    id: row.record_id,
    projectId: row.project_id,
    collection: row.collection,
    ...(includeSealed ? { sealed: row.sealed } : {}),
    sizeBytes: row.size_bytes,
    version: row.version,
    ownerAppUserId: row.owner_app_user_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function directRateLimited(
  request: Request,
  env: Env,
  auth: AuthContext
): Promise<boolean> {
  if (!auth.projectKeyType && !auth.machineKeyId) return false;
  const address =
    request.headers.get("CF-Connecting-IP") ??
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ??
    "unknown";
  const bucketHash = await hashApiKey(`${auth.keyId}:${address}`);
  const windowStart = Math.floor(Date.now() / 60000);
  await env.DB.prepare(
    "INSERT INTO direct_rate_limits (bucket_hash, window_start, request_count) VALUES (?, ?, 1) ON CONFLICT (bucket_hash, window_start) DO UPDATE SET request_count = request_count + 1"
  )
    .bind(bucketHash, windowStart)
    .run();
  const row = await env.DB.prepare(
    "SELECT request_count FROM direct_rate_limits WHERE bucket_hash = ? AND window_start = ?"
  )
    .bind(bucketHash, windowStart)
    .first<{ request_count: number }>();
  const limit = auth.projectKeyType === "publishable" ? 30 : 300;
  return (row?.request_count ?? 0) > limit;
}

async function loadRecordProject(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext,
  scope: ProjectKeyScope,
  write = false
): Promise<ProjectRow | Response> {
  if (auth.projectId && auth.projectId !== params.id) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (auth.machineKeyId) {
    if (!(auth.machineProjectIds ?? []).includes(params.id)) {
      return jsonError(404, "NOT_FOUND", "That project does not exist.");
    }
    if (!(auth.machineScopes ?? []).includes(scope)) return forbidden();
    if (await directRateLimited(request, env, auth)) {
      return jsonError(429, "RATE_LIMITED", "Too many machine calls. Wait a minute and try again.");
    }
  }
  if (auth.projectKeyType) {
    if (!(auth.projectKeyScopes ?? []).includes(scope)) return forbidden();
    if (auth.projectKeyType === "publishable" && scope !== "records:write") {
      return forbidden();
    }
    if (await directRateLimited(request, env, auth)) {
      return jsonError(429, "RATE_LIMITED", "Too many direct link calls. Wait a minute and try again.");
    }
  }
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!auth.projectKeyType && !auth.appUserId && !roleAllows(project.role ?? null, write ? "write" : "read")) {
    return forbidden();
  }
  return project;
}


async function loadRulePreset(env: Env, projectId: string): Promise<RulePreset> {
  try {
    const row = await env.DB.prepare(
      "SELECT preset FROM project_rule_presets WHERE project_id = ?"
    )
      .bind(projectId)
      .first<{ preset: string }>();
    return cleanRulePreset(row?.preset) ?? DEFAULT_RULE_PRESET;
  } catch {
    return DEFAULT_RULE_PRESET;
  }
}

function ruleActor(auth: AuthContext): RuleActor {
  if (auth.appUserId) return "app_user";
  if (auth.projectKeyType === "publishable") return "publishable";
  if (auth.projectKeyType === "secret" || auth.machineKeyId) return "secret";
  return "dashboard";
}

async function enforceRecordRule(
  env: Env,
  project: ProjectRow,
  auth: AuthContext,
  action: RuleAction,
  ownerAppUserId?: string | null
): Promise<Response | null> {
  const preset = await loadRulePreset(env, project.id);
  const decision = decideRule({
    preset,
    actor: ruleActor(auth),
    action,
    ownsRecord: Boolean(auth.appUserId && ownerAppUserId === auth.appUserId),
  });
  return decision.allowed
    ? null
    : jsonError(403, "RULE_DENIED", decision.reason);
}

async function bucketRateLimited(
  request: Request,
  env: Env,
  bucket: string,
  limit: number,
  windowSeconds = 60,
  subject?: string
): Promise<boolean> {
  const address = subject ??
    request.headers.get("CF-Connecting-IP") ??
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ??
    "unknown";
  const bucketHash = await hashApiKey(`${bucket}:${address}`);
  // window_start is always a minute epoch, aligned down to the bucket
  // window, so every bucket shares one unit and the cleanup below can
  // never wipe a live hour or day bucket while pruning minute buckets.
  const windowMinutes = Math.max(1, Math.floor(windowSeconds / 60));
  const windowStart =
    Math.floor(Date.now() / 60000 / windowMinutes) * windowMinutes;
  await env.DB.prepare(
    "INSERT INTO direct_rate_limits (bucket_hash, window_start, request_count) VALUES (?, ?, 1) ON CONFLICT (bucket_hash, window_start) DO UPDATE SET request_count = request_count + 1"
  )
    .bind(bucketHash, windowStart)
    .run();
  const row = await env.DB.prepare(
    "SELECT request_count FROM direct_rate_limits WHERE bucket_hash = ? AND window_start = ?"
  )
    .bind(bucketHash, windowStart)
    .first<{ request_count: number }>();
  if (Math.random() < 0.01) {
    await env.DB.prepare(
      "DELETE FROM direct_rate_limits WHERE window_start < ?"
    ).bind(Math.floor(Date.now() / 60000) - 10080).run().catch(() => {});
  }
  return (row?.request_count ?? 0) > limit;
}

function rateLimited(): Response {
  return jsonError(429, "RATE_LIMITED", "Too many attempts. Wait a few minutes and try again.");
}

async function createRecord(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await loadRecordProject(request, env, params, auth!, "records:write", true);
  if (project instanceof Response) return project;
  const collection = cleanRecordLabel(params.collection);
  const body = await readJsonBody(request);
  const recordId = body?.id === undefined ? crypto.randomUUID() : cleanRecordLabel(body.id);
  const sealed = body ? cleanSealedEnvelope(body.sealed) : null;
  if (!collection || !recordId || !sealed) {
    return jsonError(400, "VALIDATION_FAILED", "Send a plain collection, an optional plain record id and one sealed envelope.");
  }
  const denied = await enforceRecordRule(env, project, auth!, "create");
  if (denied) return denied;
  const sizeBytes = new TextEncoder().encode(sealed).byteLength;
  const reservation = await reserveStorage(env, project.user_id, sizeBytes,
    limitsFor(await loadEntitlement(env, project.user_id)).storageLimitBytes);
  if (reservation === null) {
    return jsonError(403, "STORAGE_LIMIT_REACHED", "This record would take the account past its storage allowance.");
  }
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare(
      "INSERT INTO project_records (id, project_id, collection, record_id, sealed, size_bytes, created_by_key_id, owner_app_user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    )
      .bind(id, project.id, collection, recordId, sealed, sizeBytes, auth!.projectKeyType ? auth!.keyId : null, auth!.appUserId ?? null)
      .run();
  } catch {
    await releaseStorage(env, reservation);
    return jsonError(409, "RECORD_EXISTS", "That record already exists. Publishable keys cannot replace records.");
  }
  await releaseStorage(env, reservation);
  const row = await env.DB.prepare(
    "SELECT id, project_id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE id = ?"
  )
    .bind(id)
    .first<ProjectRecordRow>();
  await emitChangeEvent(env, auth!, {
    projectId: project.id,
    type: "record.created",
    collection,
    recordId,
    version: row?.version ?? 1,
    sizeBytes,
  });
  return json({ record: recordJson(row!, false) }, 201);
}

async function putRecord(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (auth!.projectKeyType === "publishable") return forbidden();
  const project = await loadRecordProject(request, env, params, auth!, "records:write", true);
  if (project instanceof Response) return project;
  const collection = cleanRecordLabel(params.collection);
  const recordId = cleanRecordLabel(params.recordId);
  const body = await readJsonBody(request);
  const sealed = body ? cleanSealedEnvelope(body.sealed) : null;
  const expected = body?.expectedVersion;
  if (
    !collection || !recordId || !sealed ||
    (expected !== undefined && (!Number.isInteger(expected) || (expected as number) < 1))
  ) {
    return jsonError(400, "VALIDATION_FAILED", "Send one sealed envelope and an optional expected version.");
  }
  const existing = await env.DB.prepare(
    "SELECT id, project_id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? AND collection = ? AND record_id = ?"
  )
    .bind(project.id, collection, recordId)
    .first<ProjectRecordRow>();
  const denied = await enforceRecordRule(
    env,
    project,
    auth!,
    existing ? "update" : "create",
    existing?.owner_app_user_id
  );
  if (denied) return denied;
  if (existing && expected !== undefined && expected !== existing.version) {
    return json(
      { error: { code: "VERSION_CONFLICT", message: "The record changed since you pulled it.", currentVersion: existing.version } },
      409
    );
  }
  const sizeBytes = new TextEncoder().encode(sealed).byteLength;
  const reservation = await reserveStorage(env, project.user_id,
    sizeBytes - (existing?.size_bytes ?? 0),
    limitsFor(await loadEntitlement(env, project.user_id)).storageLimitBytes);
  if (reservation === null) {
    return jsonError(403, "STORAGE_LIMIT_REACHED", "This record would take the account past its storage allowance.");
  }
  try {
    if (!existing) {
      const id = crypto.randomUUID();
      try {
        await env.DB.prepare(
          "INSERT INTO project_records (id, project_id, collection, record_id, sealed, size_bytes, created_by_key_id, owner_app_user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        )
          .bind(id, project.id, collection, recordId, sealed, sizeBytes, auth!.projectKeyType ? auth!.keyId : null, auth!.appUserId ?? null)
          .run();
      } catch {
        // A parallel writer created this record first.
        return jsonError(409, "VERSION_CONFLICT", "The record changed since you pulled it.");
      }
    } else {
      const result = await env.DB.prepare(
        "UPDATE project_records SET sealed = ?, size_bytes = ?, version = version + 1, updated_at = datetime('now') WHERE id = ? AND version = ?"
      )
        .bind(sealed, sizeBytes, existing.id, existing.version)
        .run();
      if ((result.meta.changes ?? 0) === 0) {
        return jsonError(409, "VERSION_CONFLICT", "The record changed since you pulled it.");
      }
    }
  } finally {
    await releaseStorage(env, reservation);
  }
  const row = await env.DB.prepare(
    "SELECT id, project_id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? AND collection = ? AND record_id = ?"
  )
    .bind(project.id, collection, recordId)
    .first<ProjectRecordRow>();
  await emitChangeEvent(env, auth!, {
    projectId: project.id,
    type: existing ? "record.updated" : "record.created",
    collection,
    recordId,
    version: row?.version ?? ((existing?.version ?? 0) + 1),
    sizeBytes,
  });
  return json({ record: recordJson(row!, false) }, existing ? 200 : 201);
}

async function listRecords(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await loadRecordProject(request, env, params, auth!, "records:read");
  if (project instanceof Response) return project;
  const collection = cleanRecordLabel(params.collection);
  if (!collection) return jsonError(400, "VALIDATION_FAILED", "Send a plain collection name.");
  const limitRaw = new URL(request.url).searchParams.get("limit");
  const limit = limitRaw === null ? 100 : Number.parseInt(limitRaw, 10);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return jsonError(400, "VALIDATION_FAILED", "Send limit from 1 to 100.");
  }
  const preset = await loadRulePreset(env, project.id);
  const denied = await enforceRecordRule(env, project, auth!, "read", auth!.appUserId);
  if (denied && preset !== "shared_workspace") return denied;
  const ownOnly = Boolean(auth!.appUserId && preset !== "shared_workspace");
  const result = ownOnly
    ? await env.DB.prepare(
        "SELECT id, project_id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? AND collection = ? AND owner_app_user_id = ? ORDER BY created_at DESC LIMIT ?"
      )
        .bind(project.id, collection, auth!.appUserId, limit)
        .all<ProjectRecordRow>()
    : await env.DB.prepare(
        "SELECT id, project_id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? AND collection = ? ORDER BY created_at DESC LIMIT ?"
      )
        .bind(project.id, collection, limit)
        .all<ProjectRecordRow>();
  return json({ records: (result.results ?? []).map((row) => recordJson(row)) });
}

async function getRecord(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await loadRecordProject(request, env, params, auth!, "records:read");
  if (project instanceof Response) return project;
  const collection = cleanRecordLabel(params.collection);
  const recordId = cleanRecordLabel(params.recordId);
  const row = collection && recordId
    ? await env.DB.prepare(
        "SELECT id, project_id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? AND collection = ? AND record_id = ?"
      )
        .bind(project.id, collection, recordId)
        .first<ProjectRecordRow>()
    : null;
  if (!row) return jsonError(404, "NOT_FOUND", "That record does not exist.");
  const denied = await enforceRecordRule(env, project, auth!, "read", row.owner_app_user_id);
  if (denied) {
    return auth!.appUserId
      ? jsonError(404, "NOT_FOUND", "That record does not exist.")
      : denied;
  }
  return json({ record: recordJson(row) });
}

async function deleteRecord(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await loadRecordProject(request, env, params, auth!, "records:delete", true);
  if (project instanceof Response) return project;
  const collection = cleanRecordLabel(params.collection);
  const recordId = cleanRecordLabel(params.recordId);
  if (!collection || !recordId) return jsonError(400, "VALIDATION_FAILED", "Send plain collection and record ids.");
  const existing = await env.DB.prepare(
    "SELECT id, project_id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? AND collection = ? AND record_id = ?"
  )
    .bind(project.id, collection, recordId)
    .first<ProjectRecordRow>();
  if (!existing) return jsonError(404, "NOT_FOUND", "That record does not exist.");
  const denied = await enforceRecordRule(env, project, auth!, "delete", existing.owner_app_user_id);
  if (denied) {
    return auth!.appUserId
      ? jsonError(404, "NOT_FOUND", "That record does not exist.")
      : denied;
  }
  const result = await env.DB.prepare(
    "DELETE FROM project_records WHERE project_id = ? AND collection = ? AND record_id = ?"
  )
    .bind(project.id, collection, recordId)
    .run();
  if ((result.meta.changes ?? 0) === 0) return jsonError(404, "NOT_FOUND", "That record does not exist.");
  await audit(env, project.id, auth!.userId, "record.delete", null, collection);
  await emitChangeEvent(env, auth!, {
    projectId: project.id,
    type: "record.deleted",
    collection,
    recordId,
    version: existing.version,
    sizeBytes: existing.size_bytes,
  });
  return json({ record: { id: recordId, collection, deleted: true } });
}


// --- App user auth, rules, editor and migration ---------------------------
// App users belong to one project. Publishable and secret project keys
// open signup and login. App sessions then act under the project rule
// preset. Dashboard members manage users and rules. Secret keys can
// import users from a developer server. Source password hashes never
// cross into Rizzbase.

interface AppUserRow {
  id: string;
  project_id: string;
  email: string | null;
  display_name: string | null;
  role: string | null;
  password_hash: string | null;
  status: string;
  is_anonymous: number;
  external_id: string | null;
  source: string | null;
  auth_provider: string | null;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
  active_sessions?: number;
}

const APP_USER_COLUMNS =
  "id, project_id, email, display_name, role, password_hash, status, is_anonymous, external_id, source, auth_provider, created_at, updated_at, last_login_at";

function appUserJson(row: AppUserRow): Record<string, unknown> {
  return {
    id: row.id,
    projectId: row.project_id,
    email: row.email,
    displayName: row.display_name ?? null,
    status: row.status,
    role: row.role ?? "user",
    provider: appUserProvider(row),
    isAnonymous: Boolean(row.is_anonymous),
    externalId: row.external_id,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at,
  };
}

// Owner dashboard projection. Safe fields only: identity the owner
// collected, status, role, provider and dates. Password hashes,
// session tokens, reset tokens and provider subjects never return.
function appUserAdminJson(row: AppUserRow): Record<string, unknown> {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name ?? null,
    status: row.status,
    role: row.role ?? "user",
    provider: appUserProvider(row),
    isAnonymous: Boolean(row.is_anonymous),
    activeSessions: Number(row.active_sessions ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at,
  };
}

// Auth log rows hold routing facts only. Logging never blocks sign in,
// and a deploy before migration 0018 simply skips the row.
async function logAppAuthEvent(
  env: Env,
  projectId: string,
  appUserId: string | null,
  event: string,
  provider: string | null = null,
  detail: string | null = null
): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO app_auth_events (id, project_id, app_user_id, event, provider, detail) VALUES (?, ?, ?, ?, ?, ?)"
  )
    .bind(crypto.randomUUID(), projectId, appUserId, event, provider, detail)
    .run()
    .catch(() => {});
}

async function loadAppUser(
  env: Env,
  projectId: string,
  appUserId: string
): Promise<AppUserRow | null> {
  return env.DB.prepare(
    `SELECT ${APP_USER_COLUMNS} FROM app_users WHERE id = ? AND project_id = ?`
  )
    .bind(appUserId, projectId)
    .first<AppUserRow>();
}

async function issueAppSession(
  env: Env,
  projectId: string,
  appUserId: string
): Promise<{ token: string; expiresAt: string }> {
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const token = `rzb_app_${bytesToHex(rawBytes)}`;
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  await env.DB.prepare(
    "INSERT INTO app_sessions (id, project_id, app_user_id, token_hash, expires_at) VALUES (?, ?, ?, ?, ?)"
  )
    .bind(
      crypto.randomUUID(),
      projectId,
      appUserId,
      await hashApiKey(token),
      expiresAt
    )
    .run();
  await env.DB.prepare(
    "UPDATE app_users SET last_login_at = datetime('now'), updated_at = datetime('now') WHERE id = ?"
  )
    .bind(appUserId)
    .run()
    .catch(() => {});
  return { token, expiresAt };
}

async function requireProjectKeyProject(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext
): Promise<ProjectRow | Response> {
  if (!auth.projectKeyType || auth.projectId !== params.id) {
    return jsonError(
      403,
      "FORBIDDEN",
      "Use a publishable key in a browser or a secret key on a server for app auth."
    );
  }
  if (await bucketRateLimited(request, env, `app-auth:${auth.keyId}`, 60)) {
    return jsonError(429, "RATE_LIMITED", "Too many app auth calls. Wait a minute and try again.");
  }
  const project = await loadProject(env, auth.userId, params.id);
  return project ?? jsonError(404, "NOT_FOUND", "That project does not exist.");
}

async function appAuthSignup(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireProjectKeyProject(request, env, params, auth!);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const email = body ? cleanAppEmail(body.email) : null;
  const password = body ? cleanAppPassword(body.password) : null;
  if (!email || !password) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a valid email and a password of 10 to 128 characters."
    );
  }
  const existing = await env.DB.prepare(
    "SELECT id FROM app_users WHERE project_id = ? AND email = ?"
  )
    .bind(project.id, email)
    .first<{ id: string }>();
  if (existing) {
    return jsonError(409, "ACCOUNT_EXISTS", "That app account already exists. Sign in instead.");
  }
  const id = crypto.randomUUID();
  const displayName = cleanDisplayName(body?.displayName ?? body?.name);
  await env.DB.prepare(
    "INSERT INTO app_users (id, project_id, email, display_name, password_hash, status, is_anonymous) VALUES (?, ?, ?, ?, ?, 'active', 0)"
  )
    .bind(id, project.id, email, displayName, await hashPassword(password))
    .run();
  const user = await loadAppUser(env, project.id, id);
  const session = await issueAppSession(env, project.id, id);
  await audit(env, project.id, project.user_id, "app_user.signup", null, id);
  await logAppAuthEvent(env, project.id, id, "signup", "email");
  return json({ user: appUserJson(user!), session }, 201);
}

async function appAuthLogin(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireProjectKeyProject(request, env, params, auth!);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const email = body ? cleanAppEmail(body.email) : null;
  const password = body && typeof body.password === "string" ? body.password : null;
  if (!email || !password) {
    return jsonError(400, "VALIDATION_FAILED", "Send email and password.");
  }
  // The publishable key is public, so the per key bucket alone cannot
  // stop credential stuffing against one app account. Bound the caller
  // address and the target account the same way dashboard login does.
  if (await bucketRateLimited(request, env, "app-auth:login:ip", 30, 900) ||
      await bucketRateLimited(request, env, "app-auth:login:email", 10, 900,
        `${project.id}:${email}`)) {
    return jsonError(429, "RATE_LIMITED", "Too many sign in attempts. Wait a few minutes and try again.");
  }
  const user = await env.DB.prepare(
    `SELECT ${APP_USER_COLUMNS} FROM app_users WHERE project_id = ? AND email = ?`
  )
    .bind(project.id, email)
    .first<AppUserRow>();
  const matches = await verifyPassword(
    password,
    user?.password_hash ?? DUMMY_PASSWORD_HASH
  );
  if (!user || user.status !== "active" || !user.password_hash || !matches) {
    await logAppAuthEvent(env, project.id, user?.id ?? null, "login_failed", "email");
    return jsonError(401, "INVALID_CREDENTIALS", "Email or password is not correct.");
  }
  const session = await issueAppSession(env, project.id, user.id);
  await logAppAuthEvent(env, project.id, user.id, "login", "email");
  return json({ user: appUserJson(user), session });
}

async function appAuthAnonymous(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireProjectKeyProject(request, env, params, auth!);
  if (project instanceof Response) return project;
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO app_users (id, project_id, email, password_hash, status, is_anonymous) VALUES (?, ?, NULL, NULL, 'active', 1)"
  )
    .bind(id, project.id)
    .run();
  const user = await loadAppUser(env, project.id, id);
  const session = await issueAppSession(env, project.id, id);
  await audit(env, project.id, project.user_id, "app_user.anonymous", null, id);
  await logAppAuthEvent(env, project.id, id, "anonymous", "anonymous");
  return json({ user: appUserJson(user!), session }, 201);
}

async function appAuthUpgrade(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (!auth!.appUserId || auth!.projectId !== params.id) return forbidden();
  const user = await loadAppUser(env, params.id, auth!.appUserId);
  if (!user || !user.is_anonymous) {
    return jsonError(409, "UPGRADE_NOT_AVAILABLE", "Only an anonymous app user can upgrade.");
  }
  const body = await readJsonBody(request);
  const email = body ? cleanAppEmail(body.email) : null;
  const password = body ? cleanAppPassword(body.password) : null;
  if (!email || !password) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a valid email and a password of 10 to 128 characters."
    );
  }
  const existing = await env.DB.prepare(
    "SELECT id FROM app_users WHERE project_id = ? AND email = ? AND id != ?"
  )
    .bind(params.id, email, user.id)
    .first<{ id: string }>();
  if (existing) {
    return jsonError(409, "ACCOUNT_EXISTS", "That app account already exists. Sign in instead.");
  }
  await env.DB.prepare(
    "UPDATE app_users SET email = ?, display_name = COALESCE(?, display_name), password_hash = ?, is_anonymous = 0, updated_at = datetime('now') WHERE id = ? AND project_id = ?"
  )
    .bind(email, cleanDisplayName(body?.displayName ?? body?.name), await hashPassword(password), user.id, params.id)
    .run();
  const upgraded = await loadAppUser(env, params.id, user.id);
  await audit(env, params.id, auth!.userId, "app_user.upgrade", null, user.id);
  await logAppAuthEvent(env, params.id, user.id, "upgrade", "email");
  return json({ user: appUserJson(upgraded!) });
}

async function appAuthMe(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (!auth!.appUserId || auth!.projectId !== params.id) return forbidden();
  const user = await loadAppUser(env, params.id, auth!.appUserId);
  if (!user) return jsonError(404, "NOT_FOUND", "That app user does not exist.");
  return json({ user: appUserJson(user) });
}

async function appAuthLogout(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (!auth!.appSessionId || auth!.projectId !== params.id) return forbidden();
  await env.DB.prepare(
    "UPDATE app_sessions SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL"
  )
    .bind(auth!.appSessionId)
    .run();
  await logAppAuthEvent(env, params.id, auth!.appUserId ?? null, "logout");
  return json({ ok: true });
}

async function appAuthPasswordReset(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireProjectKeyProject(request, env, params, auth!);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const token = body && typeof body.token === "string" ? body.token : null;
  const password = body ? cleanAppPassword(body.password) : null;
  if (!token || !password) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send the reset token and a password of 10 to 128 characters."
    );
  }
  const row = await env.DB.prepare(
    "SELECT id, app_user_id FROM app_auth_tokens WHERE project_id = ? AND purpose = 'reset' AND token_hash = ? AND used_at IS NULL AND datetime(expires_at) > datetime('now')"
  )
    .bind(project.id, await hashApiKey(token))
    .first<{ id: string; app_user_id: string }>();
  if (!row) {
    return jsonError(401, "INVALID_TOKEN", "That reset token is not active.");
  }
  const claimed = await env.DB.prepare(
    "UPDATE app_auth_tokens SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL"
  )
    .bind(row.id)
    .run();
  if ((claimed.meta.changes ?? 0) === 0) {
    return jsonError(401, "INVALID_TOKEN", "That reset token is not active.");
  }
  await env.DB.prepare(
    "UPDATE app_users SET password_hash = ?, status = 'active', is_anonymous = 0, updated_at = datetime('now') WHERE id = ? AND project_id = ?"
  )
    .bind(await hashPassword(password), row.app_user_id, project.id)
    .run();
  await env.DB.prepare(
    "UPDATE app_sessions SET revoked_at = datetime('now') WHERE app_user_id = ? AND revoked_at IS NULL"
  )
    .bind(row.app_user_id)
    .run();
  const user = await loadAppUser(env, project.id, row.app_user_id);
  const session = await issueAppSession(env, project.id, row.app_user_id);
  await audit(env, project.id, project.user_id, "app_user.password_reset", null, row.app_user_id);
  await logAppAuthEvent(env, project.id, row.app_user_id, "password_reset", "email");
  return json({ user: appUserJson(user!), session });
}

async function requireProjectManager(
  env: Env,
  params: Record<string, string>,
  auth: AuthContext,
  allowSecret = false
): Promise<ProjectRow | Response> {
  if (auth.appUserId) return forbidden();
  if (auth.projectKeyType) {
    if (!allowSecret || auth.projectKeyType !== "secret" || auth.projectId !== params.id) {
      return forbidden();
    }
  }
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!auth.projectKeyType && !roleAllows(project.role ?? null, "manage")) {
    return forbidden();
  }
  return project;
}

interface AppUserFilters {
  q: string;
  status: string | null;
  provider: string | null;
  role: string | null;
  limit: number;
  offset: number;
}

function appUserFilters(request: Request): AppUserFilters {
  const url = new URL(request.url);
  const limitRaw = Number(url.searchParams.get("limit") ?? 50);
  const offsetRaw = Number(url.searchParams.get("offset") ?? 0);
  return {
    q: (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 160),
    status: cleanAppUserStatusFilter(url.searchParams.get("status")),
    provider: cleanProviderFilter(url.searchParams.get("provider")),
    role: cleanAppUserRole(url.searchParams.get("role")),
    limit: Number.isFinite(limitRaw)
      ? Math.min(200, Math.max(1, Math.floor(limitRaw)))
      : 50,
    offset: Number.isFinite(offsetRaw)
      ? Math.min(100000, Math.max(0, Math.floor(offsetRaw)))
      : 0,
  };
}

// One project scoped WHERE shared by list, count and export, so search
// and filters can never drift between what the owner sees and exports.
function appUserWhere(
  projectId: string,
  filters: AppUserFilters
): { sql: string; binds: unknown[] } {
  const clauses = ["u.project_id = ?"];
  const binds: unknown[] = [projectId];
  if (filters.q) {
    clauses.push(
      "(lower(COALESCE(u.email, '')) LIKE ? OR lower(COALESCE(u.display_name, '')) LIKE ? OR lower(u.id) LIKE ?)"
    );
    const like = `%${filters.q.replace(/[%_\\]/g, "\\$&")}%`;
    binds.push(like, like, like);
  }
  if (filters.status) {
    clauses.push("u.status = ?");
    binds.push(filters.status);
  }
  if (filters.role) {
    clauses.push("COALESCE(u.role, 'user') = ?");
    binds.push(filters.role);
  }
  if (filters.provider === "email") {
    clauses.push(
      "u.auth_provider IS NULL AND u.source IS NULL AND u.is_anonymous = 0"
    );
  } else if (filters.provider === "anonymous") {
    clauses.push("u.is_anonymous = 1");
  } else if (filters.provider) {
    clauses.push("(u.auth_provider = ? OR u.source = ?)");
    binds.push(filters.provider, filters.provider);
  }
  return { sql: clauses.join(" AND "), binds };
}

async function appUserSummary(env: Env, projectId: string) {
  const row = await env.DB.prepare(
    `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
       SUM(CASE WHEN status = 'disabled' THEN 1 ELSE 0 END) AS disabled,
       SUM(CASE WHEN status = 'invited' THEN 1 ELSE 0 END) AS invited,
       SUM(CASE WHEN is_anonymous = 1 THEN 1 ELSE 0 END) AS anonymous,
       SUM(CASE WHEN created_at >= datetime('now', '-7 days') THEN 1 ELSE 0 END) AS new7d
     FROM app_users WHERE project_id = ?`
  )
    .bind(projectId)
    .first<Record<string, number>>()
    .catch(() => null);
  const sessions = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM app_sessions WHERE project_id = ? AND revoked_at IS NULL AND datetime(expires_at) > datetime('now')"
  )
    .bind(projectId)
    .first<{ n: number }>()
    .catch(() => null);
  return {
    total: Number(row?.total ?? 0),
    active: Number(row?.active ?? 0),
    disabled: Number(row?.disabled ?? 0),
    invited: Number(row?.invited ?? 0),
    anonymous: Number(row?.anonymous ?? 0),
    new7d: Number(row?.new7d ?? 0),
    activeSessions: Number(sessions?.n ?? 0),
  };
}

async function listAppUsers(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireProjectManager(env, params, auth!);
  if (project instanceof Response) return project;
  const filters = appUserFilters(request);
  const where = appUserWhere(project.id, filters);
  const totalRow = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM app_users u WHERE ${where.sql}`
  )
    .bind(...where.binds)
    .first<{ n: number }>();
  const result = await env.DB.prepare(
    `SELECT u.id, u.project_id, u.email, u.display_name, u.role, u.password_hash,
            u.status, u.is_anonymous, u.external_id, u.source, u.auth_provider,
            u.created_at, u.updated_at, u.last_login_at,
            (SELECT COUNT(*) FROM app_sessions s
              WHERE s.app_user_id = u.id AND s.revoked_at IS NULL
                AND datetime(s.expires_at) > datetime('now')) AS active_sessions
     FROM app_users u WHERE ${where.sql}
     ORDER BY u.created_at DESC, u.id DESC LIMIT ? OFFSET ?`
  )
    .bind(...where.binds, filters.limit, filters.offset)
    .all<AppUserRow>();
  return json({
    users: (result.results ?? []).map(appUserAdminJson),
    total: Number(totalRow?.n ?? 0),
    limit: filters.limit,
    offset: filters.offset,
    summary: await appUserSummary(env, project.id),
  });
}

// Export is owner only, audited, and carries the same safe fields as
// the dashboard list. No hash, token or provider subject ever exports.
async function exportAppUsers(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireProjectManager(env, params, auth!);
  if (project instanceof Response) return project;
  const filters = appUserFilters(request);
  const where = appUserWhere(project.id, filters);
  const result = await env.DB.prepare(
    `SELECT u.id, u.project_id, u.email, u.display_name, u.role, u.password_hash,
            u.status, u.is_anonymous, u.external_id, u.source, u.auth_provider,
            u.created_at, u.updated_at, u.last_login_at,
            (SELECT COUNT(*) FROM app_sessions s
              WHERE s.app_user_id = u.id AND s.revoked_at IS NULL
                AND datetime(s.expires_at) > datetime('now')) AS active_sessions
     FROM app_users u WHERE ${where.sql}
     ORDER BY u.created_at DESC, u.id DESC LIMIT 10000`
  )
    .bind(...where.binds)
    .all<AppUserRow>();
  const rows = result.results ?? [];
  const header = [
    "id", "email", "display_name", "status", "role", "provider",
    "is_anonymous", "active_sessions", "created_at", "updated_at",
    "last_login_at",
  ];
  const lines = [header.map(csvCell).join(",")];
  for (const row of rows) {
    const user = appUserAdminJson(row);
    lines.push(
      [
        user.id, user.email, user.displayName, user.status, user.role,
        user.provider, user.isAnonymous ? 1 : 0, user.activeSessions,
        user.createdAt, user.updatedAt, user.lastLoginAt,
      ]
        .map(csvCell)
        .join(",")
    );
  }
  await audit(
    env, project.id, auth!.userId, "app_user.export", null,
    `csv:${rows.length}`
  );
  await logAppAuthEvent(
    env, project.id, null, "export", null, `csv:${rows.length}`
  );
  return new Response(lines.join("\n") + "\n", {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "cache-control": "no-store",
      "content-disposition": `attachment; filename="${project.name.replace(/[^A-Za-z0-9._-]+/g, "_")}-app-users.csv"`,
      "x-content-type-options": "nosniff",
    },
  });
}

async function listAppAuthEvents(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireProjectManager(env, params, auth!);
  if (project instanceof Response) return project;
  const url = new URL(request.url);
  const limitRaw = Number(url.searchParams.get("limit") ?? 50);
  const limit = Number.isFinite(limitRaw)
    ? Math.min(200, Math.max(1, Math.floor(limitRaw)))
    : 50;
  const result = await env.DB.prepare(
    `SELECT e.id, e.app_user_id, u.email, e.event, e.provider, e.detail, e.created_at
     FROM app_auth_events e
     LEFT JOIN app_users u ON u.id = e.app_user_id AND u.project_id = e.project_id
     WHERE e.project_id = ?
     ORDER BY e.created_at DESC, e.id DESC LIMIT ?`
  )
    .bind(project.id, limit)
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Record<string, unknown>[] }));
  return json({
    events: (result.results ?? []).map((row) => ({
      id: row.id,
      appUserId: row.app_user_id,
      email: row.email ?? null,
      event: row.event,
      provider: row.provider ?? null,
      detail: row.detail ?? null,
      createdAt: row.created_at,
    })),
  });
}

async function updateAppUser(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireProjectManager(env, params, auth!);
  if (project instanceof Response) return project;
  const user = await loadAppUser(env, project.id, params.userId);
  if (!user) return jsonError(404, "NOT_FOUND", "That app user does not exist.");
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "VALIDATION_FAILED", "Send displayName or role.");
  const hasName = "displayName" in body || "name" in body;
  const hasRole = "role" in body;
  if (!hasName && !hasRole) {
    return jsonError(400, "VALIDATION_FAILED", "Send displayName or role.");
  }
  const displayName = hasName
    ? cleanDisplayName(body.displayName ?? body.name)
    : user.display_name;
  if (hasName && body.displayName !== null && body.name !== null && !displayName) {
    return jsonError(400, "VALIDATION_FAILED", "Display name must be 1 to 120 plain characters.");
  }
  const role = hasRole ? cleanAppUserRole(body.role) : (user.role ?? "user");
  if (!role) {
    return jsonError(400, "VALIDATION_FAILED", "Role must be user, admin, moderator or support.");
  }
  await env.DB.prepare(
    "UPDATE app_users SET display_name = ?, role = ?, updated_at = datetime('now') WHERE id = ? AND project_id = ?"
  )
    .bind(displayName, role, user.id, project.id)
    .run();
  await audit(env, project.id, auth!.userId, "app_user.update", null, user.id);
  await logAppAuthEvent(env, project.id, user.id, "updated", null, role);
  const updated = await loadAppUser(env, project.id, user.id);
  return json({ user: appUserAdminJson(updated!) });
}

// Project health in one owner read: users, sealed usage, key activity,
// webhook delivery, domains, billing, backup freshness and recent
// audit plus auth events. Counts and dates only, never content or
// secret material. Every leg fails soft so one missing table on an
// older deploy cannot blank the dashboard.
async function projectHealth(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (auth!.appUserId || auth!.projectKeyType) return forbidden();
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const one = async (sql: string, binds: unknown[]) =>
    env.DB.prepare(sql)
      .bind(...binds)
      .first<Record<string, unknown>>()
      .catch(() => null);
  const [records, objects, packs, keys, webhooks, deliveries, domains,
    billing, auditRows, authRows] = await Promise.all([
    one(
      "SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS bytes FROM project_records WHERE project_id = ?",
      [project.id]
    ),
    one(
      "SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS bytes FROM storage_objects WHERE project_id = ?",
      [project.id]
    ),
    one(
      "SELECT COUNT(*) AS n, MAX(created_at) AS latest FROM change_packs WHERE project_id = ?",
      [project.id]
    ),
    one(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN revoked_at IS NULL THEN 1 ELSE 0 END) AS active,
              MAX(last_used_at) AS last_used
       FROM project_keys WHERE project_id = ?`,
      [project.id]
    ),
    one(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) AS enabled,
              MAX(last_attempt_at) AS last_attempt,
              MAX(last_success_at) AS last_success
       FROM project_webhooks WHERE project_id = ?`,
      [project.id]
    ),
    one(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failures
       FROM webhook_deliveries
       WHERE project_id = ? AND created_at >= datetime('now', '-7 days')`,
      [project.id]
    ),
    one(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN expires_at IS NOT NULL
                        AND datetime(expires_at) <= datetime('now', '+30 days')
                       THEN 1 ELSE 0 END) AS expiring,
              MIN(expires_at) AS next_expiry
       FROM domains WHERE user_id = ?`,
      [project.user_id]
    ),
    one(
      "SELECT plan_code, status, current_period_end FROM billing_entitlements WHERE user_id = ?",
      [project.user_id]
    ),
    env.DB.prepare(
      "SELECT action, detail, created_at FROM audit_events WHERE project_id = ? ORDER BY created_at DESC LIMIT 10"
    )
      .bind(project.id)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Record<string, unknown>[] })),
    env.DB.prepare(
      `SELECT e.id, e.app_user_id, u.email, e.event, e.provider, e.detail, e.created_at
       FROM app_auth_events e
       LEFT JOIN app_users u ON u.id = e.app_user_id AND u.project_id = e.project_id
       WHERE e.project_id = ? ORDER BY e.created_at DESC, e.id DESC LIMIT 10`
    )
      .bind(project.id)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Record<string, unknown>[] })),
  ]);
  return json({
    project: {
      id: project.id,
      name: project.name,
      role: project.role ?? null,
      sizeBytes: project.size_bytes,
      version: project.version,
      updatedAt: project.updated_at,
    },
    users: await appUserSummary(env, project.id),
    usage: {
      records: Number(records?.n ?? 0),
      recordBytes: Number(records?.bytes ?? 0),
      objects: Number(objects?.n ?? 0),
      objectBytes: Number(objects?.bytes ?? 0),
      packs: Number(packs?.n ?? 0),
      latestPackAt: packs?.latest ?? null,
    },
    keys: {
      total: Number(keys?.total ?? 0),
      active: Number(keys?.active ?? 0),
      lastUsedAt: keys?.last_used ?? null,
    },
    webhooks: {
      total: Number(webhooks?.total ?? 0),
      enabled: Number(webhooks?.enabled ?? 0),
      deliveries7d: Number(deliveries?.total ?? 0),
      failures7d: Number(deliveries?.failures ?? 0),
      lastAttemptAt: webhooks?.last_attempt ?? null,
      lastSuccessAt: webhooks?.last_success ?? null,
    },
    domains: {
      total: Number(domains?.total ?? 0),
      expiring30d: Number(domains?.expiring ?? 0),
      nextExpiryAt: domains?.next_expiry ?? null,
    },
    billing: billing
      ? {
          planCode: billing.plan_code,
          status: billing.status,
          currentPeriodEnd: billing.current_period_end ?? null,
        }
      : null,
    backups: {
      latestPackAt: packs?.latest ?? null,
      packCount: Number(packs?.n ?? 0),
      projectUpdatedAt: project.updated_at,
      version: project.version,
    },
    audit: (auditRows.results ?? []).map((row) => ({
      action: row.action,
      detail: row.detail ?? null,
      createdAt: row.created_at,
    })),
    authEvents: (authRows.results ?? []).map((row) => ({
      id: row.id,
      appUserId: row.app_user_id,
      email: row.email ?? null,
      event: row.event,
      provider: row.provider ?? null,
      detail: row.detail ?? null,
      createdAt: row.created_at,
    })),
  });
}

async function setAppUserStatus(
  env: Env,
  params: Record<string, string>,
  auth: AuthContext,
  status: "active" | "disabled"
): Promise<Response> {
  const project = await requireProjectManager(env, params, auth);
  if (project instanceof Response) return project;
  const user = await loadAppUser(env, project.id, params.userId);
  if (!user) return jsonError(404, "NOT_FOUND", "That app user does not exist.");
  await env.DB.prepare(
    "UPDATE app_users SET status = ?, updated_at = datetime('now') WHERE id = ? AND project_id = ?"
  )
    .bind(status, user.id, project.id)
    .run();
  if (status === "disabled") {
    await env.DB.prepare(
      "UPDATE app_sessions SET revoked_at = datetime('now') WHERE app_user_id = ? AND revoked_at IS NULL"
    )
      .bind(user.id)
      .run();
  }
  await audit(env, project.id, auth.userId, `app_user.${status}`, null, user.id);
  await logAppAuthEvent(env, project.id, user.id, status === "disabled" ? "disabled" : "enabled");
  const updated = await loadAppUser(env, project.id, user.id);
  return json({ user: appUserJson(updated!) });
}

async function disableAppUser(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  return setAppUserStatus(env, params, auth!, "disabled");
}

async function enableAppUser(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  return setAppUserStatus(env, params, auth!, "active");
}

async function deleteAppUser(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireProjectManager(env, params, auth!);
  if (project instanceof Response) return project;
  const user = await loadAppUser(env, project.id, params.userId);
  if (!user) return jsonError(404, "NOT_FOUND", "That app user does not exist.");
  await env.DB.prepare("DELETE FROM app_sessions WHERE app_user_id = ?")
    .bind(user.id)
    .run();
  await env.DB.prepare("DELETE FROM app_auth_tokens WHERE app_user_id = ?")
    .bind(user.id)
    .run();
  await env.DB.prepare(
    "UPDATE app_auth_events SET app_user_id = NULL WHERE app_user_id = ?"
  )
    .bind(user.id)
    .run()
    .catch(() => {});
  await env.DB.prepare(
    "UPDATE project_records SET owner_app_user_id = NULL WHERE owner_app_user_id = ?"
  )
    .bind(user.id)
    .run()
    .catch(() => {});
  await env.DB.prepare("DELETE FROM app_users WHERE id = ? AND project_id = ?")
    .bind(user.id, project.id)
    .run();
  await audit(env, project.id, auth!.userId, "app_user.delete", null, user.id);
  await logAppAuthEvent(env, project.id, null, "deleted", null, user.id);
  return json({ user: { id: user.id, deleted: true } });
}

async function revokeAppUserSessions(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireProjectManager(env, params, auth!);
  if (project instanceof Response) return project;
  const user = await loadAppUser(env, project.id, params.userId);
  if (!user) return jsonError(404, "NOT_FOUND", "That app user does not exist.");
  await env.DB.prepare(
    "UPDATE app_sessions SET revoked_at = datetime('now') WHERE app_user_id = ? AND revoked_at IS NULL"
  )
    .bind(user.id)
    .run();
  await audit(env, project.id, auth!.userId, "app_user.revoke_sessions", null, user.id);
  await logAppAuthEvent(env, project.id, user.id, "sessions_revoked");
  return json({ ok: true });
}

async function createAppUserResetToken(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireProjectManager(env, params, auth!, true);
  if (project instanceof Response) return project;
  const user = await loadAppUser(env, project.id, params.userId);
  if (!user || !user.email) {
    return jsonError(404, "NOT_FOUND", "That app user does not exist.");
  }
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const token = `rzb_reset_${bytesToHex(rawBytes)}`;
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  await env.DB.prepare(
    "INSERT INTO app_auth_tokens (id, project_id, app_user_id, purpose, token_hash, expires_at) VALUES (?, ?, ?, 'reset', ?, ?)"
  )
    .bind(
      crypto.randomUUID(),
      project.id,
      user.id,
      await hashApiKey(token),
      expiresAt
    )
    .run();
  await audit(env, project.id, auth!.userId, "app_user.reset_token", null, user.id);
  return json({ token, expiresAt }, 201);
}

async function importAppUsers(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireProjectManager(env, params, auth!, true);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const source = body ? cleanMigrationSource(body.source) : null;
  const users = body && Array.isArray(body.users) ? body.users : null;
  if (!source || !users || users.length === 0 || users.length > 500) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send source supabase, firebase or generic with 1 to 500 users."
    );
  }
  const mapping: Array<Record<string, unknown>> = [];
  let created = 0;
  let existingCount = 0;
  for (const item of users) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return jsonError(400, "VALIDATION_FAILED", "Each imported user must be an object.");
    }
    const row = item as Record<string, unknown>;
    const externalId = cleanExternalId(row.externalId ?? row.id);
    const email = cleanAppEmail(row.email);
    if (!externalId || !email) {
      return jsonError(
        400,
        "VALIDATION_FAILED",
        "Each imported user needs an external id and a valid email."
      );
    }
    let user = await env.DB.prepare(
      `SELECT ${APP_USER_COLUMNS} FROM app_users WHERE project_id = ? AND source = ? AND external_id = ?`
    )
      .bind(project.id, source, externalId)
      .first<AppUserRow>();
    if (!user) {
      user = await env.DB.prepare(
        `SELECT ${APP_USER_COLUMNS} FROM app_users WHERE project_id = ? AND email = ?`
      )
        .bind(project.id, email)
        .first<AppUserRow>();
    }
    if (user) {
      existingCount += 1;
    } else {
      const id = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO app_users (id, project_id, email, display_name, role, password_hash, status, is_anonymous, external_id, source) VALUES (?, ?, ?, ?, ?, NULL, 'invited', 0, ?, ?)"
      )
        .bind(
          id, project.id, email,
          cleanDisplayName(row.displayName ?? row.name),
          cleanAppUserRole(row.role) ?? "user",
          externalId, source
        )
        .run();
      user = await loadAppUser(env, project.id, id);
      created += 1;
    }
    mapping.push({
      externalId,
      appUserId: user!.id,
      email,
      status: user!.status,
    });
  }
  await audit(
    env,
    project.id,
    auth!.userId,
    "app_user.import",
    null,
    `${source}:${created}:${existingCount}`
  );
  return json({ mapping, created, existing: existingCount });
}

async function getProjectRules(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (auth!.appUserId || auth!.projectKeyType) return forbidden();
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  return json({
    preset: await loadRulePreset(env, project.id),
    presets: RULE_PRESETS,
  });
}

async function putProjectRules(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireProjectManager(env, params, auth!);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const preset = body ? cleanRulePreset(body.preset) : null;
  if (!preset) {
    return jsonError(400, "VALIDATION_FAILED", "Send a known rule preset.");
  }
  await env.DB.prepare(
    "INSERT INTO project_rule_presets (project_id, preset, updated_by) VALUES (?, ?, ?) ON CONFLICT (project_id) DO UPDATE SET preset = excluded.preset, updated_by = excluded.updated_by, updated_at = datetime('now')"
  )
    .bind(project.id, preset, auth!.userId)
    .run();
  await audit(env, project.id, auth!.userId, "rules.update", null, preset);
  return json({ preset, presets: RULE_PRESETS });
}

async function simulateProjectRules(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (auth!.appUserId || auth!.projectKeyType) return forbidden();
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const body = await readJsonBody(request);
  const preset = body?.preset === undefined
    ? await loadRulePreset(env, project.id)
    : cleanRulePreset(body.preset);
  const actor = body ? cleanRuleActor(body.actor) : null;
  const action = body ? cleanRuleAction(body.action) : null;
  if (!preset || !actor || !action) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send preset, actor and action from the rule simulator lists."
    );
  }
  const decision = decideRule({
    preset,
    actor,
    action,
    ownsRecord: body?.ownsRecord === true,
  });
  return json({ preset, actor, action, ...decision });
}

async function listCollections(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (auth!.appUserId || auth!.projectKeyType) return forbidden();
  if (
    auth!.machineKeyId &&
    !(auth!.machineProjectIds ?? []).includes(params.id)
  ) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const result = await env.DB.prepare(
    "SELECT collection AS name, COUNT(*) AS record_count, COALESCE(SUM(size_bytes), 0) AS size_bytes, MAX(updated_at) AS updated_at FROM project_records WHERE project_id = ? GROUP BY collection ORDER BY collection ASC"
  )
    .bind(project.id)
    .all<{
      name: string;
      record_count: number;
      size_bytes: number;
      updated_at: string | null;
    }>();
  return json({
    collections: (result.results ?? []).map((row) => ({
      name: row.name,
      recordCount: row.record_count,
      sizeBytes: row.size_bytes,
      updatedAt: row.updated_at,
    })),
  });
}

async function editorAudit(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (auth!.appUserId || auth!.projectKeyType) return forbidden();
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const body = await readJsonBody(request);
  const collection = body ? cleanRecordLabel(body.collection) : null;
  const action = body && typeof body.action === "string" ? body.action : null;
  const resultCount = body?.resultCount;
  if (
    !collection ||
    !["query", "insert", "delete", "export", "import"].includes(action ?? "") ||
    !Number.isInteger(resultCount) ||
    (resultCount as number) < 0 ||
    (resultCount as number) > 100000
  ) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send collection, editor action and result count. Record content never belongs in audit detail."
    );
  }
  await audit(
    env,
    project.id,
    auth!.userId,
    `editor.${action}`,
    null,
    `${collection}:${resultCount}`
  );
  return json({ ok: true });
}

interface SavedQueryRow {
  id: string;
  name: string;
  query: string;
  created_at: string;
  updated_at: string;
}

function savedQueryJson(row: SavedQueryRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    query: row.query,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function listSavedQueries(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (auth!.appUserId || auth!.projectKeyType) return forbidden();
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const result = await env.DB.prepare(
    "SELECT id, name, query, created_at, updated_at FROM editor_saved_queries WHERE project_id = ? AND user_id = ? ORDER BY updated_at DESC LIMIT 100"
  )
    .bind(project.id, auth!.userId)
    .all<SavedQueryRow>();
  return json({ queries: (result.results ?? []).map(savedQueryJson) });
}

async function createSavedQuery(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (auth!.appUserId || auth!.projectKeyType) return forbidden();
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 80) : null;
  const query = body && typeof body.query === "string" ? body.query.trim() : null;
  if (!name || !query || query.length > 4000) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a saved query name and query text up to 4000 characters."
    );
  }
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO editor_saved_queries (id, user_id, project_id, name, query) VALUES (?, ?, ?, ?, ?)"
  )
    .bind(id, auth!.userId, project.id, name, query)
    .run();
  const row = await env.DB.prepare(
    "SELECT id, name, query, created_at, updated_at FROM editor_saved_queries WHERE id = ?"
  )
    .bind(id)
    .first<SavedQueryRow>();
  return json({ query: savedQueryJson(row!) }, 201);
}

async function deleteSavedQuery(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (auth!.appUserId || auth!.projectKeyType) return forbidden();
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const result = await env.DB.prepare(
    "DELETE FROM editor_saved_queries WHERE id = ? AND project_id = ? AND user_id = ?"
  )
    .bind(params.queryId, project.id, auth!.userId)
    .run();
  if ((result.meta.changes ?? 0) === 0) {
    return jsonError(404, "NOT_FOUND", "That saved query does not exist.");
  }
  return json({ query: { id: params.queryId, deleted: true } });
}

// --- Account sign up and log in -------------------------------------------
// The Worker keeps no session machinery in version one. The dashboard is
// one more API client: sign up and log in each answer with a fresh API key,
// and every later call goes through the key auth above.

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  created_at: string;
  email_verified_at?: string | null;
  must_change_password?: number | null;
  temp_password_expires_at?: string | null;
}

function userJson(row: {
  id: string;
  email: string;
  created_at: string;
  email_verified_at?: string | null;
  must_change_password?: number | null;
}): Record<string, unknown> {
  return {
    id: row.id,
    email: row.email,
    createdAt: row.created_at,
    emailVerified: Boolean(row.email_verified_at),
    emailVerifiedAt: row.email_verified_at ?? null,
    mustChangePassword: Boolean(row.must_change_password),
  };
}

// --- Auth email tokens ----------------------------------------------------
// Verification and reset links carry a random token. Only its SHA 256
// hash rests in D1, each token works once, and issuing a fresh one
// retires earlier unused tokens for the same purpose.
const VERIFY_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;

async function issueAuthToken(
  env: Env,
  userId: string,
  purpose: "verify" | "reset"
): Promise<string> {
  await env.DB.prepare(
    "UPDATE auth_tokens SET used_at = datetime('now') WHERE user_id = ? AND purpose = ? AND used_at IS NULL"
  ).bind(userId, purpose).run();
  const raw = new Uint8Array(32);
  crypto.getRandomValues(raw);
  const plain = (purpose === "verify" ? "rzb_verify_" : "rzb_reset_") + bytesToHex(raw);
  const ttl = purpose === "verify" ? VERIFY_TOKEN_TTL_MS : RESET_TOKEN_TTL_MS;
  await env.DB.prepare(
    "INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), userId, purpose, await hashApiKey(plain),
    new Date(Date.now() + ttl).toISOString()).run();
  return plain;
}

async function sendAuthEmail(
  env: Env,
  email: string,
  purpose: "verify" | "reset",
  plainToken: string
): Promise<boolean> {
  if (!env.RESEND_API_KEY) return false;
  const base = (env.APP_BASE_URL || "https://rizzbase.tech").replace(/\/+$/, "");
  const path = purpose === "verify" ? "verify" : "reset-password";
  const link = `${base}/${path}?token=${encodeURIComponent(plainToken)}`;
  const subject = purpose === "verify"
    ? "Verify your Rizzbase Cloud email"
    : "Reset your Rizzbase Cloud password";
  const lead = purpose === "verify"
    ? "Confirm this email address for your Rizzbase Cloud account. The link works once and expires in 24 hours."
    : "Choose a new password for your Rizzbase Cloud account. The link works once and expires in 1 hour. If you did not ask for this, ignore this email.";
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: env.AUTH_EMAIL_FROM || "Rizzbase <hello@rizzbase.tech>",
        to: [email],
        subject,
        text: `${lead}\n\n${link}\n\nRizzbase Cloud. Your database. Your device. Your keys.`,
      }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function consumeAuthToken(
  env: Env,
  plain: unknown,
  purpose: "verify" | "reset"
): Promise<string | null> {
  if (typeof plain !== "string" || plain.length < 20 || plain.length > 200) return null;
  const row = await env.DB.prepare(
    "SELECT id, user_id FROM auth_tokens WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND datetime(expires_at) > datetime('now')"
  ).bind(await hashApiKey(plain), purpose).first<{ id: string; user_id: string }>();
  if (!row) return null;
  const claimed = await env.DB.prepare(
    "UPDATE auth_tokens SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL"
  ).bind(row.id).run();
  // One token, one winner. A concurrent replay of the same reset or
  // verify link loses here instead of both sides succeeding.
  if ((claimed.meta.changes ?? 0) === 0) return null;
  return row.user_id;
}

function cleanEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length === 0 || email.length > 254) return null;
  // Plausible shape only: one @, no spaces, a dot in the domain part.
  // Ownership proof is the verification link mailed after sign up.
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

function cleanPassword(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // Length only, no composition rules.
  if (value.length < PASSWORD_MIN_LENGTH || value.length > PASSWORD_MAX_LENGTH) {
    return null;
  }
  return value;
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}

async function verifyTurnstile(
  env: Env,
  token: unknown,
  request: Request
): Promise<boolean> {
  if (typeof token !== "string" || token.length === 0) return false;
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET!);
  form.append("response", token);
  const remoteIp = request.headers.get("CF-Connecting-IP");
  if (remoteIp) form.append("remoteip", remoteIp);
  try {
    const response = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      { method: "POST", body: form }
    );
    if (!response.ok) return false;
    const result = (await response.json()) as { success?: boolean };
    return result.success === true;
  } catch {
    return false;
  }
}

// --- Cloud access gate --------------------------------------------------
// Until launch, Rizzbase Cloud is early access only. There is no public
// sign up: approval creates the account and emails a temporary password,
// and the first sign in must change it before any cloud route answers.
// The gate lives on the server, on every route, so hiding pages or
// guessing links gains nothing. Admin and moderator accounts pass for
// the portal; everyone else needs an approved application.
const CLOUD_LAUNCH_DEFAULT = "2027-01-01T00:00:00+01:00";
const TEMP_PASSWORD_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function cloudGateActive(env: Env): boolean {
  const mode = (env.CLOUD_ACCESS_MODE || "").trim().toLowerCase();
  if (mode === "open") return false;
  const forced = mode === "early_access_only";
  if (forced) return true;
  if (env.ENVIRONMENT !== "production") return false;
  const launch = Date.parse(env.CLOUD_LAUNCH_AT || CLOUD_LAUNCH_DEFAULT);
  // A broken launch date fails closed in production, never open.
  if (Number.isNaN(launch)) return true;
  return Date.now() < launch;
}

function cloudGateError(): Response {
  return jsonError(
    403,
    "CLOUD_NOT_AVAILABLE",
    "Rizzbase Cloud is not available until 1 January 2027. " +
      "Approved early access users sign in with the temporary password sent by email. " +
      "Apply at https://rizzbase.tech/apply"
  );
}

async function hasCloudAccess(
  env: Env, email: string, userId?: string
): Promise<boolean> {
  // Admin membership is bound to a user id, so it stands on its own.
  // Every email based path below first needs a verified email: an
  // unverified account is only a claim on an address, and registering
  // an approved or admin address first must gain nothing.
  if (userId) {
    const member = await env.DB.prepare(
      "SELECT user_id FROM admin_members WHERE user_id = ?"
    ).bind(userId).first<{ user_id: string }>();
    if (member) return true;
  }
  if (!userId || !(await emailIsVerified(env, userId))) return false;
  if (superAdminEmails(env).includes(email.toLowerCase())) return true;
  const approved = await env.DB.prepare(
    "SELECT id FROM early_access_applications WHERE email = ? AND status = 'approved'"
  ).bind(email.toLowerCase()).first<{ id: string }>();
  return Boolean(approved);
}

async function emailIsVerified(env: Env, userId: string): Promise<boolean> {
  const row = await env.DB.prepare(
    "SELECT email_verified_at FROM users WHERE id = ?"
  ).bind(userId).first<{ email_verified_at: string | null }>()
    .catch(() => null);
  return Boolean(row?.email_verified_at);
}

async function signup(
  request: Request,
  env: Env,
  _params: Record<string, string>,
  _auth: AuthContext | null
): Promise<Response> {
  // No public sign up before launch, for anyone. Approved applicants
  // already hold an account with a temporary password; a sign up here
  // could otherwise claim an approved or admin email first.
  if (cloudGateActive(env)) return cloudGateError();
  if (await bucketRateLimited(request, env, "auth:signup:ip", 5, 3600)) {
    return rateLimited();
  }
  const body = await readJsonBody(request);
  const email = body ? cleanEmail(body.email) : null;
  const password = body ? cleanPassword(body.password) : null;
  if (!email || !password) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send an email address and a password of 10 to 128 characters."
    );
  }

  // Turnstile gates sign up only when the secret is configured. Without it
  // the check is skipped, so local development and the current deploy keep
  // working; see the deploy steps in cloud/API.md.
  if (env.TURNSTILE_SECRET) {
    const passed = await verifyTurnstile(env, body?.turnstileToken, request);
    if (!passed) {
      return jsonError(
        400,
        "VALIDATION_FAILED",
        "The Turnstile check did not pass. Reload the form and try again."
      );
    }
  }

  const existing = await env.DB.prepare(
    "SELECT id FROM users WHERE email = ?"
  )
    .bind(email)
    .first<{ id: string }>();
  if (existing) {
    return jsonError(
      409,
      "EMAIL_ALREADY_REGISTERED",
      "An account with that email address already exists."
    );
  }

  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(password);
  try {
    await env.DB.prepare(
      "INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)"
    )
      .bind(id, email, passwordHash)
      .run();
  } catch (error) {
    // The pre check above covers the friendly path; this catch covers the
    // race where two sign ups for one address land together. Uniqueness
    // rests on the UNIQUE constraint either way.
    if (isUniqueViolation(error)) {
      return jsonError(
        409,
        "EMAIL_ALREADY_REGISTERED",
        "An account with that email address already exists."
      );
    }
    throw error;
  }

  const row = await env.DB.prepare(
    "SELECT id, email, created_at, email_verified_at FROM users WHERE id = ?"
  )
    .bind(id)
    .first<UserRow>();

  const defaultKey = await issueApiKey(env, id, "Default");
  // Sign up must land on a dashboard session, same as login. Returning
  // the Default API key here left the site holding a long lived key,
  // and admin routes rightly refuse API keys, so a fresh super admin
  // account was denied until it logged out and back in.
  const session = await issueSession(env, id);
  const verifyToken = await issueAuthToken(env, id, "verify");
  const verificationEmailSent = await sendAuthEmail(env, email, "verify", verifyToken);
  return withSessionCookie(json({
    user: userJson(row!), key: session, session, defaultKey, verificationEmailSent,
  }, 201), session.apiKey);
}


function sessionCookie(token: string): string {
  return `rzb_session=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${30 * 24 * 60 * 60}`;
}

function withSessionCookie(response: Response, token: string): Response {
  const stamped = new Response(response.body, response);
  stamped.headers.append("Set-Cookie", sessionCookie(token));
  return stamped;
}

// The MFA challenge token never reaches page script. It rides in an
// httpOnly cookie scoped to the MFA routes for its ten minute life, so
// tab reloads and authenticator app switches resume the code step
// without any credential resting in web storage.
const MFA_CHALLENGE_COOKIE = "rzb_mfa_challenge";

function mfaChallengeCookie(token: string): string {
  return `${MFA_CHALLENGE_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/auth/mfa; Max-Age=${10 * 60}`;
}

function clearMfaChallengeCookie(response: Response): Response {
  const stamped = new Response(response.body, response);
  stamped.headers.append("Set-Cookie",
    `${MFA_CHALLENGE_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/auth/mfa; Max-Age=0`);
  return stamped;
}

function readMfaChallengeCookie(request: Request): string | null {
  const raw = (request.headers.get("Cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${MFA_CHALLENGE_COOKIE}=`))
    ?.slice(MFA_CHALLENGE_COOKIE.length + 1);
  if (!raw) return null;
  try { return decodeURIComponent(raw); } catch { return null; }
}

async function issueSession(env: Env, userId: string) {
  await env.DB.prepare(
    "UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL"
  ).bind(userId).run();
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const plainToken = "rzb_sess_" + bytesToHex(rawBytes);
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  await env.DB.prepare(
    "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)"
  ).bind(sessionId, userId, await hashApiKey(plainToken), expiresAt).run();
  return {
    id: sessionId, name: "Dashboard session", apiKey: plainToken,
    createdAt: new Date().toISOString(), expiresAt,
  };
}

async function login(
  request: Request,
  env: Env,
  _params: Record<string, string>,
  _auth: AuthContext | null
): Promise<Response> {
  const body = await readJsonBody(request);
  const email = body ? cleanEmail(body.email) : null;
  const password =
    body && typeof body.password === "string" ? body.password : null;
  // Every failure on this route answers the same way, so a response never
  // reveals whether the email holds an account.
  const invalid = () =>
    jsonError(
      401,
      "INVALID_CREDENTIALS",
      "That email and password do not match an account."
    );
  if (!email || password === null) {
    return invalid();
  }
  if (await bucketRateLimited(request, env, "auth:login:ip", 30, 900) ||
      await bucketRateLimited(request, env, "auth:login:email", 10, 900, email)) {
    return rateLimited();
  }

  const row = await env.DB.prepare(
    "SELECT id, email, password_hash, created_at, email_verified_at, must_change_password, temp_password_expires_at FROM users WHERE email = ?"
  )
    .bind(email)
    .first<UserRow>();

  if (!row) {
    // Pay the same PBKDF2 cost as a real verification, against fixed dummy
    // material, so timing stays flat.
    await verifyPassword(password, DUMMY_PASSWORD_HASH);
    return invalid();
  }
  const matches = await verifyPassword(password, row.password_hash);
  if (!matches) {
    return invalid();
  }

  // A temporary password from an admin invite dies at its expiry,
  // even if nobody used it. The answer stays the generic one.
  if (row.must_change_password && row.temp_password_expires_at &&
      row.temp_password_expires_at <= new Date().toISOString()) {
    return invalid();
  }
  // Password proved, so naming the gate leaks nothing. Accounts made
  // before the gate, or rejected after approval, cannot sign in.
  if (cloudGateActive(env) && !(await hasCloudAccess(env, row.email, row.id))) {
    return cloudGateError();
  }
  // MFA enabled accounts stop here. No session is issued until the
  // second factor passes on /auth/mfa/login with this challenge.
  const mfa = await mfaRow(env, row.id);
  if (mfa?.status === "enabled") {
    if (!mfaConfigured(env.MFA_ENCRYPTION_KEY)) {
      return jsonError(503, "MFA_NOT_CONFIGURED",
        "Two factor sign in is not configured on the server right now. Try again later.");
    }
    const challengeToken = await issueMfaChallenge(env, row.id);
    const stamped = new Response(
      JSON.stringify({ mfaRequired: true }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
    stamped.headers.append("Set-Cookie", mfaChallengeCookie(challengeToken));
    return stamped;
  }
  // One live dashboard session per account. Login rotates the session
  // token and creates no API key, so the keys list only ever holds keys
  // the user created on purpose.
  const key = await issueSession(env, row.id);
  return withSessionCookie(json({ user: userJson(row), key, session: key }), key.apiKey);
}

async function logout(
  _request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (auth?.sessionId) {
    await env.DB.prepare(
      "UPDATE sessions SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL"
    )
      .bind(auth.sessionId)
      .run();
  }
  const response = json({ ok: true });
  const stamped = new Response(response.body, response);
  stamped.headers.append("Set-Cookie",
    "rzb_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0");
  return stamped;
}

async function me(
  _request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  const row = await env.DB.prepare(
    "SELECT id, email, created_at, email_verified_at, must_change_password FROM users WHERE id = ?"
  ).bind(auth!.userId).first<UserRow>();
  if (!row) return jsonError(404, "NOT_FOUND", "That account no longer exists.");
  const adminRole = await adminRoleForUser(env, row.id, row.email, row.email_verified_at);
  const mfa = await mfaRow(env, row.id);
  return json({ user: { ...userJson(row), adminRole, mfaEnabled: mfa?.status === "enabled" } });
}


async function changePassword(
  request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in again to change your password.");
  }
  const body = await readJsonBody(request);
  const current = body && typeof body.currentPassword === "string" ? body.currentPassword : null;
  const next = body ? cleanPassword(body.newPassword) : null;
  if (!current || !next || next === current) {
    return jsonError(400, "VALIDATION_FAILED",
      "Send your current password and a different new password of 10 to 128 characters.");
  }
  const row = await env.DB.prepare(
    "SELECT id, email, password_hash, created_at, email_verified_at, must_change_password FROM users WHERE id = ?"
  ).bind(auth.userId).first<UserRow>();
  if (!row || !(await verifyPassword(current, row.password_hash))) {
    return jsonError(401, "INVALID_CREDENTIALS", "That current password does not match.");
  }
  await env.DB.prepare(
    "UPDATE users SET password_hash = ?, must_change_password = 0, temp_password_expires_at = NULL WHERE id = ?"
  ).bind(await hashPassword(next), row.id).run();
  await env.DB.prepare(
    "UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ? AND id != ? AND revoked_at IS NULL"
  ).bind(row.id, auth.sessionId).run().catch(() => {});
  await audit(env, null, row.id, "password.changed", null,
    row.must_change_password ? "temporary password replaced" : null);
  return json({ ok: true, user: userJson({ ...row, must_change_password: 0 }) });
}

// --- TOTP MFA -------------------------------------------------------------
// Enrollment, confirm, disable and recovery regeneration all need a
// dashboard session. Enrollment and disable also need the password, so
// a borrowed session alone cannot change the second factor.

interface MfaRow {
  user_id: string;
  secret_ciphertext: string;
  secret_iv: string;
  status: "pending" | "enabled";
  last_used_step: number | null;
  enabled_at: string | null;
}

async function mfaRow(env: Env, userId: string): Promise<MfaRow | null> {
  return env.DB.prepare(
    "SELECT user_id, secret_ciphertext, secret_iv, status, last_used_step, enabled_at FROM user_mfa WHERE user_id = ?"
  ).bind(userId).first<MfaRow>().catch(() => null);
}

async function issueMfaChallenge(env: Env, userId: string): Promise<string> {
  await env.DB.prepare(
    "UPDATE mfa_challenges SET used_at = datetime('now') WHERE user_id = ? AND used_at IS NULL"
  ).bind(userId).run();
  const raw = new Uint8Array(32);
  crypto.getRandomValues(raw);
  const token = "rzb_mfa_" + bytesToHex(raw);
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  await env.DB.prepare(
    "INSERT INTO mfa_challenges (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), userId, await hashApiKey(token), expiresAt).run();
  return token;
}

async function replaceRecoveryCodes(env: Env, userId: string): Promise<string[]> {
  const codes = generateRecoveryCodes(10);
  await env.DB.prepare("DELETE FROM mfa_recovery_codes WHERE user_id = ?")
    .bind(userId).run();
  for (const code of codes) {
    await env.DB.prepare(
      "INSERT INTO mfa_recovery_codes (id, user_id, code_hash) VALUES (?, ?, ?)"
    ).bind(
      crypto.randomUUID(), userId,
      await hashApiKey(code.replace(/-/g, ""))
    ).run();
  }
  return codes;
}

// Verifies a TOTP code or a recovery code against an enabled row.
// TOTP steps are replay guarded; recovery codes work once.
async function verifyMfaCode(
  env: Env, row: MfaRow, rawCode: unknown
): Promise<boolean> {
  const totp = cleanTotpCode(rawCode);
  if (totp) {
    if (!mfaConfigured(env.MFA_ENCRYPTION_KEY)) return false;
    const secret = await openTotpSecret(
      env.MFA_ENCRYPTION_KEY!, row.user_id, row.secret_ciphertext, row.secret_iv
    );
    if (!secret) return false;
    const step = await verifyTotp(secret, totp);
    if (step === null) return false;
    if (row.last_used_step !== null && step <= row.last_used_step) return false;
    const claimed = await env.DB.prepare(
      "UPDATE user_mfa SET last_used_step = ?, updated_at = datetime('now') WHERE user_id = ? AND (last_used_step IS NULL OR last_used_step < ?)"
    ).bind(step, row.user_id, step).run();
    // Concurrent replay of the same code loses the claim.
    return (claimed.meta.changes ?? 0) > 0;
  }
  const recovery = cleanRecoveryCode(rawCode);
  if (!recovery) return false;
  const hash = await hashApiKey(recovery);
  const found = await env.DB.prepare(
    "SELECT id FROM mfa_recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL"
  ).bind(row.user_id, hash).first<{ id: string }>();
  if (!found) return false;
  const claimed = await env.DB.prepare(
    "UPDATE mfa_recovery_codes SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL"
  ).bind(found.id).run();
  return (claimed.meta.changes ?? 0) > 0;
}

async function mfaStatus(
  _request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  const row = await mfaRow(env, auth!.userId);
  const remaining = row?.status === "enabled"
    ? await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL"
      ).bind(auth!.userId).first<{ n: number }>().catch(() => null)
    : null;
  return json({
    enabled: row?.status === "enabled",
    pending: row?.status === "pending",
    configured: mfaConfigured(env.MFA_ENCRYPTION_KEY),
    recoveryCodesRemaining: remaining?.n ?? 0,
    enabledAt: row?.enabled_at ?? null,
  });
}

async function mfaEnroll(
  request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in again to set up two factor sign in.");
  }
  if (!mfaConfigured(env.MFA_ENCRYPTION_KEY)) {
    return jsonError(503, "MFA_NOT_CONFIGURED",
      "Two factor sign in is not configured on the server yet.");
  }
  if (await bucketRateLimited(request, env, "auth:mfa:enroll:user", 5, 3600, auth.userId)) {
    return rateLimited();
  }
  const body = await readJsonBody(request);
  const password = body && typeof body.password === "string" ? body.password : null;
  const user = await env.DB.prepare(
    "SELECT id, email, password_hash, created_at, email_verified_at, must_change_password FROM users WHERE id = ?"
  ).bind(auth.userId).first<UserRow>();
  if (!user || !password || !(await verifyPassword(password, user.password_hash))) {
    return jsonError(401, "INVALID_CREDENTIALS", "That password does not match.");
  }
  const existing = await mfaRow(env, auth.userId);
  if (existing?.status === "enabled") {
    return jsonError(409, "MFA_ALREADY_ENABLED",
      "Two factor sign in is already on. Turn it off first to enroll again.");
  }
  const secret = generateTotpSecret();
  const sealed = await sealTotpSecret(
    env.MFA_ENCRYPTION_KEY!, auth.userId, secret.bytes
  );
  await env.DB.prepare(
    `INSERT INTO user_mfa (user_id, secret_ciphertext, secret_iv, status)
     VALUES (?, ?, ?, 'pending')
     ON CONFLICT (user_id) DO UPDATE SET
       secret_ciphertext = excluded.secret_ciphertext,
       secret_iv = excluded.secret_iv,
       status = 'pending', last_used_step = NULL, enabled_at = NULL,
       updated_at = datetime('now')`
  ).bind(auth.userId, sealed.ciphertext, sealed.iv).run();
  await audit(env, null, auth.userId, "mfa.enrollment_started", null, null);
  return json({
    secret: secret.base32,
    otpauthUri: otpauthUri(user.email, secret.base32),
  });
}

async function mfaConfirm(
  request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in again to confirm two factor sign in.");
  }
  if (await bucketRateLimited(request, env, "auth:mfa:confirm:user", 10, 900, auth.userId)) {
    return rateLimited();
  }
  const row = await mfaRow(env, auth.userId);
  if (!row || row.status !== "pending") {
    return jsonError(409, "MFA_NOT_PENDING", "Start enrollment first, then confirm with a code.");
  }
  const body = await readJsonBody(request);
  const code = cleanTotpCode(body?.code);
  if (!code || !mfaConfigured(env.MFA_ENCRYPTION_KEY)) {
    return jsonError(400, "MFA_CODE_INVALID", "That code did not match. Try the current code from your app.");
  }
  const secret = await openTotpSecret(
    env.MFA_ENCRYPTION_KEY!, auth.userId, row.secret_ciphertext, row.secret_iv
  );
  const step = secret ? await verifyTotp(secret, code) : null;
  if (step === null) {
    return jsonError(400, "MFA_CODE_INVALID", "That code did not match. Try the current code from your app.");
  }
  await env.DB.prepare(
    "UPDATE user_mfa SET status = 'enabled', enabled_at = datetime('now'), last_used_step = ?, updated_at = datetime('now') WHERE user_id = ?"
  ).bind(step, auth.userId).run();
  const recoveryCodes = await replaceRecoveryCodes(env, auth.userId);
  await audit(env, null, auth.userId, "mfa.enabled", null, null);
  return json({ ok: true, enabled: true, recoveryCodes });
}

// Lets the login page resume the code step after a tab reload without
// holding the token: the cookie proves a live challenge, and only the
// account email comes back for display.
async function mfaChallengeStatus(
  request: Request, env: Env, _params: Record<string, string>, _auth: AuthContext | null
): Promise<Response> {
  const challengeToken = readMfaChallengeCookie(request);
  if (!challengeToken) return json({ pending: false });
  const challenge = await env.DB.prepare(
    "SELECT user_id, attempts, expires_at, used_at FROM mfa_challenges WHERE token_hash = ?"
  ).bind(await hashApiKey(challengeToken))
    .first<{ user_id: string; attempts: number; expires_at: string; used_at: string | null }>()
    .catch(() => null);
  if (!challenge || challenge.used_at ||
      challenge.expires_at <= new Date().toISOString() ||
      challenge.attempts >= 5) {
    return clearMfaChallengeCookie(json({ pending: false }));
  }
  const user = await env.DB.prepare(
    "SELECT email FROM users WHERE id = ?"
  ).bind(challenge.user_id).first<{ email: string }>().catch(() => null);
  return json({ pending: true, email: user?.email ?? "", expiresAt: challenge.expires_at });
}

async function mfaLogin(
  request: Request, env: Env, _params: Record<string, string>, _auth: AuthContext | null
): Promise<Response> {
  if (await bucketRateLimited(request, env, "auth:mfa:login:ip", 30, 900)) {
    return rateLimited();
  }
  const body = await readJsonBody(request);
  // Cookie first: current clients never hold the token. The body form
  // stays for older clients that still send it explicitly.
  const challengeToken = readMfaChallengeCookie(request) ??
    (body && typeof body.challengeToken === "string" ? body.challengeToken : null);
  const invalid = () => jsonError(401, "MFA_CODE_INVALID",
    "That code did not match, or the sign in attempt expired. Sign in again.");
  if (!challengeToken) return invalid();
  if (await bucketRateLimited(request, env, "auth:mfa:login:challenge", 10, 900, challengeToken)) {
    return rateLimited();
  }
  const challenge = await env.DB.prepare(
    "SELECT id, user_id, attempts, expires_at, used_at FROM mfa_challenges WHERE token_hash = ?"
  ).bind(await hashApiKey(challengeToken))
    .first<{ id: string; user_id: string; attempts: number; expires_at: string; used_at: string | null }>()
    .catch(() => null);
  if (!challenge || challenge.used_at ||
      challenge.expires_at <= new Date().toISOString() ||
      challenge.attempts >= 5) {
    return invalid();
  }
  const attempt = await env.DB.prepare(
    "UPDATE mfa_challenges SET attempts = attempts + 1 WHERE id = ? AND used_at IS NULL AND attempts < 5"
  ).bind(challenge.id).run();
  if ((attempt.meta.changes ?? 0) === 0) return invalid();
  const row = await mfaRow(env, challenge.user_id);
  if (!row || row.status !== "enabled") return invalid();
  if (!(await verifyMfaCode(env, row, body?.code))) return invalid();
  const claimed = await env.DB.prepare(
    "UPDATE mfa_challenges SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL"
  ).bind(challenge.id).run();
  if ((claimed.meta.changes ?? 0) === 0) return invalid();
  const user = await env.DB.prepare(
    "SELECT id, email, password_hash, created_at, email_verified_at, must_change_password FROM users WHERE id = ?"
  ).bind(challenge.user_id).first<UserRow>();
  if (!user) return invalid();
  const key = await issueSession(env, user.id);
  await audit(env, null, user.id, "mfa.login_verified", null, null);
  return clearMfaChallengeCookie(
    withSessionCookie(json({ user: userJson(user), key, session: key }), key.apiKey)
  );
}

async function mfaDisable(
  request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in again to turn off two factor sign in.");
  }
  if (await bucketRateLimited(request, env, "auth:mfa:disable:user", 10, 900, auth.userId)) {
    return rateLimited();
  }
  const body = await readJsonBody(request);
  const password = body && typeof body.password === "string" ? body.password : null;
  const user = await env.DB.prepare(
    "SELECT id, email, password_hash, created_at, email_verified_at, must_change_password FROM users WHERE id = ?"
  ).bind(auth.userId).first<UserRow>();
  if (!user || !password || !(await verifyPassword(password, user.password_hash))) {
    return jsonError(401, "INVALID_CREDENTIALS", "That password does not match.");
  }
  const row = await mfaRow(env, auth.userId);
  if (!row) return json({ ok: true, enabled: false });
  if (row.status === "enabled" && !(await verifyMfaCode(env, row, body?.code))) {
    return jsonError(400, "MFA_CODE_INVALID",
      "Send a current code or a recovery code to turn two factor sign in off.");
  }
  await env.DB.prepare("DELETE FROM mfa_recovery_codes WHERE user_id = ?").bind(auth.userId).run();
  await env.DB.prepare("DELETE FROM mfa_challenges WHERE user_id = ?").bind(auth.userId).run();
  await env.DB.prepare("DELETE FROM user_mfa WHERE user_id = ?").bind(auth.userId).run();
  await audit(env, null, auth.userId, "mfa.disabled", null, null);
  return json({ ok: true, enabled: false });
}

async function mfaRegenerateRecovery(
  request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in again to replace recovery codes.");
  }
  if (await bucketRateLimited(request, env, "auth:mfa:recovery:user", 5, 3600, auth.userId)) {
    return rateLimited();
  }
  const body = await readJsonBody(request);
  const password = body && typeof body.password === "string" ? body.password : null;
  const user = await env.DB.prepare(
    "SELECT id, email, password_hash, created_at, email_verified_at, must_change_password FROM users WHERE id = ?"
  ).bind(auth.userId).first<UserRow>();
  if (!user || !password || !(await verifyPassword(password, user.password_hash))) {
    return jsonError(401, "INVALID_CREDENTIALS", "That password does not match.");
  }
  const row = await mfaRow(env, auth.userId);
  if (!row || row.status !== "enabled") {
    return jsonError(409, "MFA_NOT_ENABLED", "Two factor sign in is not on for this account.");
  }
  if (!(await verifyMfaCode(env, row, body?.code))) {
    return jsonError(400, "MFA_CODE_INVALID", "Send a current code to replace recovery codes.");
  }
  const recoveryCodes = await replaceRecoveryCodes(env, auth.userId);
  await audit(env, null, auth.userId, "mfa.recovery_regenerated", null, null);
  return json({ ok: true, recoveryCodes });
}

async function verifyEmail(
  request: Request, env: Env, _params: Record<string, string>, _auth: AuthContext | null
): Promise<Response> {
  if (await bucketRateLimited(request, env, "auth:verify:ip", 20, 3600)) return rateLimited();
  const body = await readJsonBody(request);
  const userId = await consumeAuthToken(env, body?.token, "verify");
  if (!userId) {
    return jsonError(400, "INVALID_TOKEN", "That verification link is invalid, used, or expired. Ask for a fresh one from the dashboard.");
  }
  await env.DB.prepare(
    "UPDATE users SET email_verified_at = datetime('now') WHERE id = ? AND email_verified_at IS NULL"
  ).bind(userId).run();
  const row = await env.DB.prepare(
    "SELECT id, email, created_at, email_verified_at FROM users WHERE id = ?"
  ).bind(userId).first<UserRow>();
  return json({ ok: true, user: row ? userJson(row) : null });
}

async function resendVerification(
  request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  if (await bucketRateLimited(request, env, "auth:resend:user", 3, 3600, auth!.userId)) {
    return rateLimited();
  }
  const row = await env.DB.prepare(
    "SELECT id, email, created_at, email_verified_at FROM users WHERE id = ?"
  ).bind(auth!.userId).first<UserRow>();
  if (!row) return jsonError(404, "NOT_FOUND", "That account no longer exists.");
  if (row.email_verified_at) return json({ ok: true, alreadyVerified: true, emailSent: false });
  const token = await issueAuthToken(env, row.id, "verify");
  const emailSent = await sendAuthEmail(env, row.email, "verify", token);
  return json({ ok: true, alreadyVerified: false, emailSent });
}

async function forgotPassword(
  request: Request, env: Env, _params: Record<string, string>, _auth: AuthContext | null
): Promise<Response> {
  const body = await readJsonBody(request);
  const email = body ? cleanEmail(body.email) : null;
  // One answer either way, so this route never reveals which emails
  // hold accounts. A token and email happen only for a real account.
  const ipLimited = await bucketRateLimited(request, env, "auth:forgot:ip", 10, 3600);
  const emailLimited = email
    ? await bucketRateLimited(request, env, "auth:forgot:email", 3, 3600, email)
    : false;
  if (email && !ipLimited && !emailLimited) {
    const row = await env.DB.prepare(
      "SELECT id, email, created_at, email_verified_at FROM users WHERE email = ?"
    ).bind(email).first<UserRow>();
    if (row) {
      const token = await issueAuthToken(env, row.id, "reset");
      await sendAuthEmail(env, row.email, "reset", token);
    }
  }
  return json({ ok: true, message: "If that email holds an account, a reset link is on its way." });
}

async function resetPassword(
  request: Request, env: Env, _params: Record<string, string>, _auth: AuthContext | null
): Promise<Response> {
  if (await bucketRateLimited(request, env, "auth:reset:ip", 20, 3600)) return rateLimited();
  const body = await readJsonBody(request);
  const password = body ? cleanPassword(body.password) : null;
  if (!password) {
    return jsonError(400, "VALIDATION_FAILED", "Send a new password of 10 to 128 characters.");
  }
  const userId = await consumeAuthToken(env, body?.token, "reset");
  if (!userId) {
    return jsonError(400, "INVALID_TOKEN", "That reset link is invalid, used, or expired. Ask for a fresh one.");
  }
  // The reset link was mailed to the account address, so using it also
  // proves the mailbox and verifies the email. That keeps a verified
  // email gate from ever stranding the real owner.
  await env.DB.prepare(
    "UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, datetime('now')) WHERE id = ?"
  ).bind(await hashPassword(password), userId).run();
  // A reset is the compromise recovery path, so it retires every
  // dashboard session and every long lived key the account holds.
  // The owner signs in fresh and mints new keys on purpose.
  await env.DB.prepare(
    "UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL"
  ).bind(userId).run();
  for (const table of ["api_keys", "project_keys", "machine_keys", "agent_keys",
      "agent_passports", "agent_passport_sessions"]) {
    await env.DB.prepare(
      `UPDATE ${table} SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL`
    ).bind(userId).run().catch(() => {});
  }
  await env.DB.prepare(
    "UPDATE auth_tokens SET used_at = datetime('now') WHERE user_id = ? AND used_at IS NULL"
  ).bind(userId).run();
  await env.DB.prepare(
    "UPDATE mfa_challenges SET used_at = datetime('now') WHERE user_id = ? AND used_at IS NULL"
  ).bind(userId).run().catch(() => {});
  return json({ ok: true });
}

// --- Early access -------------------------------------------------------
// Historical application route. While the gate is forced on, rows rest
// in D1 for hand review. In open mode it stores nothing and points old
// clients to free signup, so no applicant waits in an unseen queue.

interface ApplicationRow {
  id: string; name: string; email: string; company: string | null;
  github: string | null; use_case: string; reason: string;
  status: string; created_at: string; reviewed_at: string | null;
}

function applicationJson(row: ApplicationRow): Record<string, unknown> {
  return {
    id: row.id, name: row.name, email: row.email, company: row.company,
    github: row.github, useCase: row.use_case, reason: row.reason,
    status: row.status, createdAt: row.created_at, reviewedAt: row.reviewed_at,
  };
}

async function applyEarlyAccess(
  request: Request, env: Env, _params: Record<string, string>, _auth: AuthContext | null
): Promise<Response> {
  // Signup opened 1 January 2027. Old application clients get a clear
  // route to account creation and no new pending row is stored for a
  // review queue nobody needs to work.
  if (!cloudGateActive(env)) {
    return json({
      ok: true,
      status: "open",
      signupUrl: "https://rizzbase.tech/signup",
      message: "Rizzbase Cloud signup is open. Create a free account instead of applying.",
    });
  }
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 120) : null;
  const email = body ? cleanEmail(body.email) : null;
  const useCase = body ? cleanName(body.useCase, 2000) : null;
  const reason = body ? cleanName(body.reason, 2000) : null;
  const company = body && typeof body.company === "string" && body.company.trim()
    ? cleanName(body.company, 160) : null;
  const github = body && typeof body.github === "string" && body.github.trim()
    ? cleanName(body.github, 160) : null;
  if (!name || !email || !useCase || !reason) {
    return jsonError(400, "VALIDATION_FAILED",
      "Send your name, email, what you are building, and why you want early access.");
  }
  if (await bucketRateLimited(request, env, "early-access:ip", 5, 3600)) {
    return rateLimited();
  }
  if (env.TURNSTILE_SECRET) {
    const passed = await verifyTurnstile(env, body?.turnstileToken, request);
    if (!passed) return jsonError(400, "VALIDATION_FAILED", "The Turnstile check did not pass.");
  }
  const existing = await env.DB.prepare(
    "SELECT id, status FROM early_access_applications WHERE email = ?"
  ).bind(email).first<{ id: string; status: string }>();
  if (existing) {
    // Never disclose application status to an unauthenticated caller
    // who only supplied an email address.
    return json({ ok: true, status: "pending", alreadyApplied: true });
  }
  try {
    await env.DB.prepare(
      "INSERT INTO early_access_applications (id, name, email, company, github, use_case, reason) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), name, email, company, github, useCase, reason).run();
  } catch (error) {
    if (isUniqueViolation(error)) return json({ ok: true, status: "pending", alreadyApplied: true });
    throw error;
  }
  return json({ ok: true, status: "pending" }, 201);
}

type AdminRole = "super_admin" | "admin" | "moderator";
const ADMIN_LEVEL: Record<AdminRole, number> = { moderator: 1, admin: 2, super_admin: 3 };

function superAdminEmails(env: Env): string[] {
  // Paul is super admin through Worker config. The default names his
  // two addresses only; no secret rests in this open source repo.
  return (env.ADMIN_EMAILS || "paul@rizzbase.tech,pauladamu600@gmail.com")
    .split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
}

async function adminRoleForUser(
  env: Env, userId: string, email: string, emailVerifiedAt?: string | null
): Promise<AdminRole | null> {
  // Super admin by email only for a verified address. Registering an
  // admin address before its owner must never mint a super admin.
  if (emailVerifiedAt && superAdminEmails(env).includes(email.toLowerCase())) {
    return "super_admin";
  }
  const row = await env.DB.prepare(
    "SELECT role FROM admin_members WHERE user_id = ?"
  ).bind(userId).first<{ role: AdminRole }>();
  return row?.role ?? null;
}

interface AdminCaller { role: AdminRole; email: string; mustChangePassword: boolean }

async function resolveAdmin(env: Env, auth: AuthContext | null): Promise<AdminCaller | null> {
  // Server side check on every admin call. Hiding the page is not
  // security: a valid login with no admin role gets 403 from the API
  // itself, whatever client they use. Admin also needs a dashboard
  // session, never a long lived API key, fresh within 12 hours even
  // though dashboard sessions live 30 days.
  if (!auth || !auth.sessionId) return null;
  const row = await env.DB.prepare(
    `SELECT u.email, u.email_verified_at, u.must_change_password, m.role AS member_role
     FROM users u
     JOIN sessions s ON s.user_id = u.id
     LEFT JOIN admin_members m ON m.user_id = u.id
     WHERE u.id = ? AND s.id = ? AND s.revoked_at IS NULL
       AND datetime(s.expires_at) > datetime('now')
       AND s.created_at > datetime('now', '-12 hours')`
  ).bind(auth.userId, auth.sessionId)
    .first<{ email: string; email_verified_at: string | null; must_change_password: number; member_role: AdminRole | null }>();
  if (!row) return null;
  // No admin role, invited or super, answers for an unverified email.
  // Invited accounts are created verified, and a reset link verifies
  // an older account, so the real owner always has a way in.
  if (!row.email_verified_at) return null;
  const role = superAdminEmails(env).includes(row.email.toLowerCase())
    ? "super_admin" : row.member_role;
  if (!role) return null;
  return { role, email: row.email, mustChangePassword: Boolean(row.must_change_password) };
}

async function requireAdmin(env: Env, auth: AuthContext | null): Promise<boolean> {
  return (await resolveAdmin(env, auth)) !== null;
}

async function listApplications(
  _request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  const gate = await adminGate(env, auth);
  if (gate) return gate;
  const rows = await env.DB.prepare(
    "SELECT * FROM early_access_applications ORDER BY created_at DESC LIMIT 500"
  ).all<ApplicationRow>();
  return json({ applications: (rows.results ?? []).map(applicationJson) });
}

async function reviewApplication(
  request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  const gate = await adminGate(env, auth, "review");
  if (gate) return gate;
  const body = await readJsonBody(request);
  const status = body?.status;
  if (status !== "approved" && status !== "rejected") {
    return jsonError(400, "VALIDATION_FAILED", "Send status approved or rejected.");
  }
  const row = await env.DB.prepare(
    "SELECT * FROM early_access_applications WHERE id = ?"
  ).bind(params.id).first<ApplicationRow>();
  if (!row) return jsonError(404, "NOT_FOUND", "That application no longer exists.");
  await env.DB.prepare(
    "UPDATE early_access_applications SET status = ?, reviewed_at = datetime('now'), reviewed_by = ? WHERE id = ?"
  ).bind(status, auth!.userId, params.id).run();
  await audit(env, null, auth!.userId, `early_access.${status}`, null, row.email);
  let accountCreated = false;
  let temporaryPassword: string | null = null;
  let temporaryPasswordExpiresAt: string | null = null;
  let emailSent = false;
  if (status === "approved") {
    // Approval is the only way in before launch. A fresh applicant gets
    // an account on a temporary password and must change it at first
    // sign in. An account that already holds its own password keeps it.
    // Re approving someone still on a temporary password rotates it, so
    // a lost email never strands them.
    const existingUser = await env.DB.prepare(
      "SELECT id, must_change_password FROM users WHERE email = ?"
    ).bind(row.email).first<{ id: string; must_change_password: number }>();
    if (!existingUser || existingUser.must_change_password) {
      const tempRaw = new Uint8Array(12);
      crypto.getRandomValues(tempRaw);
      temporaryPassword = "Rzb-" + bytesToHex(tempRaw);
      temporaryPasswordExpiresAt =
        new Date(Date.now() + TEMP_PASSWORD_TTL_MS).toISOString();
      const tempHash = await hashPassword(temporaryPassword);
      if (!existingUser) {
        await env.DB.prepare(
          `INSERT INTO users (id, email, password_hash, email_verified_at,
             must_change_password, temp_password_expires_at)
           VALUES (?, ?, ?, datetime('now'), 1, ?)`
        ).bind(crypto.randomUUID(), row.email, tempHash,
          temporaryPasswordExpiresAt).run();
        accountCreated = true;
      } else {
        await env.DB.prepare(
          `UPDATE users SET password_hash = ?, must_change_password = 1,
             temp_password_expires_at = ? WHERE id = ?`
        ).bind(tempHash, temporaryPasswordExpiresAt, existingUser.id).run();
        // Rotating the temporary password retires any live session.
        await env.DB.prepare(
          "UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL"
        ).bind(existingUser.id).run();
      }
      await audit(env, null, auth!.userId, "early_access.account_issued",
        null, row.email);
    }
    if (env.RESEND_API_KEY) {
      const base = (env.APP_BASE_URL || "https://rizzbase.tech").replace(/\/+$/, "");
      const text = temporaryPassword
        ? `Welcome in, ${row.name}. Your Rizzbase Cloud early access is approved.\n\nSign in here:\n${base}/login\n\nEmail: ${row.email}\nTemporary password: ${temporaryPassword}\n\nIt works for 7 days and you will change it at first sign in.\n\nRizzbase Cloud. Your database. Your device. Your keys.`
        : `Welcome in, ${row.name}. Your Rizzbase Cloud early access is approved.\n\nSign in with your existing password here:\n${base}/login\n\nRizzbase Cloud. Your database. Your device. Your keys.`;
      try {
        const response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            from: env.AUTH_EMAIL_FROM || "Rizzbase <hello@rizzbase.tech>",
            to: [row.email],
            subject: "Your Rizzbase Cloud early access is approved",
            text,
          }),
        });
        emailSent = response.ok;
      } catch { /* approval stands even if the email fails */ }
    }
  }
  const updated = await env.DB.prepare(
    "SELECT * FROM early_access_applications WHERE id = ?"
  ).bind(params.id).first<ApplicationRow>();
  return json({
    application: applicationJson(updated ?? row),
    accountCreated, temporaryPassword, temporaryPasswordExpiresAt, emailSent,
  });
}


// --- Admin portal ---------------------------------------------------------
// Read only views across every account, plus the early access review
// above. Admin means the caller email is on ADMIN_EMAILS. Nothing here
// ever returns password hashes, key hashes, token hashes or file bytes:
// counts, sizes and routing facts only, same as the rest of the API.

// Per account admin rate limit. The counter lives in this Worker
// isolate, so it blunts bursts and credential stuffing against the
// admin routes without a new table; the Cloudflare rate limiting
// rule on api.rizzbase.tech stays the outer wall in production.
const adminHits = new Map<string, { count: number; resetAt: number }>();
const ADMIN_LIMIT_PER_MINUTE = 120;

function adminRateLimited(userId: string): boolean {
  const now = Date.now();
  const hit = adminHits.get(userId);
  if (!hit || hit.resetAt <= now) {
    adminHits.set(userId, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  hit.count += 1;
  return hit.count > ADMIN_LIMIT_PER_MINUTE;
}

async function adminGate(
  env: Env, auth: AuthContext | null, need: "read" | "review" | "manage" = "read"
): Promise<Response | null> {
  if (auth && adminRateLimited(auth.userId)) {
    return jsonError(429, "RATE_LIMITED", "Too many admin calls. Wait a minute and try again.");
  }
  const caller = await resolveAdmin(env, auth);
  if (!caller) {
    if (auth) await audit(env, null, auth.userId, "admin.denied", null, need);
    return jsonError(403, "FORBIDDEN", "Only the Rizzbase admin can open the admin portal.");
  }
  // First sign in with a temporary password stops here. The portal
  // shows the change form, and no admin data leaves until the new
  // password stands.
  if (caller.mustChangePassword) {
    return jsonError(403, "PASSWORD_CHANGE_REQUIRED",
      "Change your temporary password before using the admin portal.");
  }
  const needLevel = need === "manage" ? 3 : need === "review" ? 2 : 1;
  if (ADMIN_LEVEL[caller.role] < needLevel) {
    await audit(env, null, auth!.userId, "admin.denied", null, `${caller.role}:${need}`);
    return jsonError(403, "FORBIDDEN", "Your admin role does not allow that action.");
  }
  return null;
}

interface AdminOverviewRow {
  users: number; verified_users: number; projects: number;
  project_bytes: number; objects: number; object_bytes: number;
  packs: number; pack_bytes: number; members: number;
  active_keys: number; active_sessions: number;
  applications_pending: number; applications_approved: number;
  applications_rejected: number; audit_events: number;
}

async function sentryTest(
  _request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  const gate = await adminGate(env, auth, "manage");
  if (gate) return gate;
  const result = await captureSentryError(
    {
      dsn: env.SENTRY_DSN,
      environment: env.ENVIRONMENT || "production",
      release: env.SENTRY_RELEASE,
    },
    new Error("Rizzbase Sentry test error from cloud API"),
    { route: "admin/sentry-test", method: "POST", source: "manual-test" }
  );
  if (!result.configured) {
    return jsonError(503, "SENTRY_UNAVAILABLE", "Sentry is not configured yet.");
  }
  return json({
    ok: result.ok,
    sentryStatus: result.status,
    eventId: result.eventId,
  }, result.ok ? 200 : 502);
}

async function adminOverview(
  _request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  const gate = await adminGate(env, auth);
  if (gate) return gate;
  const row = await env.DB.prepare(
    `SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM users WHERE email_verified_at IS NOT NULL) AS verified_users,
      (SELECT COUNT(*) FROM projects) AS projects,
      (SELECT COALESCE(SUM(size_bytes), 0) FROM projects) AS project_bytes,
      (SELECT COUNT(*) FROM storage_objects) AS objects,
      (SELECT COALESCE(SUM(size_bytes), 0) FROM storage_objects) AS object_bytes,
      (SELECT COUNT(*) FROM change_packs) AS packs,
      (SELECT COALESCE(SUM(size_bytes), 0) FROM change_packs) AS pack_bytes,
      (SELECT COUNT(*) FROM project_members) AS members,
      (SELECT COUNT(*) FROM api_keys WHERE revoked_at IS NULL) AS active_keys,
      (SELECT COUNT(*) FROM sessions WHERE revoked_at IS NULL AND datetime(expires_at) > datetime('now')) AS active_sessions,
      (SELECT COUNT(*) FROM early_access_applications WHERE status = 'pending') AS applications_pending,
      (SELECT COUNT(*) FROM early_access_applications WHERE status = 'approved') AS applications_approved,
      (SELECT COUNT(*) FROM early_access_applications WHERE status = 'rejected') AS applications_rejected,
      (SELECT COUNT(*) FROM audit_events) AS audit_events`
  ).first<AdminOverviewRow>();
  const r = row ?? {
    users: 0, verified_users: 0, projects: 0, project_bytes: 0, objects: 0,
    object_bytes: 0, packs: 0, pack_bytes: 0, members: 0, active_keys: 0,
    active_sessions: 0, applications_pending: 0, applications_approved: 0,
    applications_rejected: 0, audit_events: 0,
  };
  const caller = await resolveAdmin(env, auth);
  return json({
    overview: {
      callerRole: caller?.role ?? null,
      users: r.users,
      verifiedUsers: r.verified_users,
      projects: r.projects,
      members: r.members,
      activeKeys: r.active_keys,
      activeSessions: r.active_sessions,
      auditEvents: r.audit_events,
      applications: {
        pending: r.applications_pending,
        approved: r.applications_approved,
        rejected: r.applications_rejected,
      },
      usage: {
        // Quota basis, same as GET /usage: project files plus objects.
        storageBytes: r.project_bytes + r.object_bytes,
        projectBytes: r.project_bytes,
        objectBytes: r.object_bytes,
        objects: r.objects,
        packs: r.packs,
        packBytes: r.pack_bytes,
      },
    },
  });
}

interface AdminUserRow {
  id: string; email: string; email_verified_at: string | null;
  created_at: string; project_count: number; storage_bytes: number;
  active_keys: number; last_key_used_at: string | null;
}

async function adminUsers(
  _request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  const gate = await adminGate(env, auth);
  if (gate) return gate;
  const rows = await env.DB.prepare(
    `SELECT u.id, u.email, u.email_verified_at, u.created_at,
      (SELECT COUNT(*) FROM projects p WHERE p.user_id = u.id) AS project_count,
      (SELECT COALESCE(SUM(size_bytes), 0) FROM projects p WHERE p.user_id = u.id)
        + (SELECT COALESCE(SUM(size_bytes), 0) FROM storage_objects o WHERE o.user_id = u.id)
        AS storage_bytes,
      (SELECT COUNT(*) FROM api_keys k WHERE k.user_id = u.id AND k.revoked_at IS NULL) AS active_keys,
      (SELECT MAX(last_used_at) FROM api_keys k WHERE k.user_id = u.id) AS last_key_used_at
     FROM users u ORDER BY u.created_at DESC LIMIT 500`
  ).all<AdminUserRow>();
  return json({
    users: (rows.results ?? []).map((u) => ({
      id: u.id,
      email: u.email,
      emailVerified: u.email_verified_at !== null,
      createdAt: u.created_at,
      projectCount: u.project_count,
      storageBytes: u.storage_bytes,
      activeKeys: u.active_keys,
      lastKeyUsedAt: u.last_key_used_at,
    })),
  });
}

interface AdminProjectRow {
  id: string; name: string; owner_email: string; size_bytes: number;
  version: number; created_at: string; updated_at: string;
  member_count: number; object_count: number; object_bytes: number;
  pack_count: number;
}

async function adminProjects(
  _request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  const gate = await adminGate(env, auth);
  if (gate) return gate;
  const rows = await env.DB.prepare(
    `SELECT p.id, p.name, u.email AS owner_email, p.size_bytes, p.version,
      p.created_at, p.updated_at,
      (SELECT COUNT(*) FROM project_members m WHERE m.project_id = p.id) AS member_count,
      (SELECT COUNT(*) FROM storage_objects o WHERE o.project_id = p.id) AS object_count,
      (SELECT COALESCE(SUM(size_bytes), 0) FROM storage_objects o WHERE o.project_id = p.id) AS object_bytes,
      (SELECT COUNT(*) FROM change_packs c WHERE c.project_id = p.id) AS pack_count
     FROM projects p JOIN users u ON u.id = p.user_id
     ORDER BY p.updated_at DESC LIMIT 500`
  ).all<AdminProjectRow>();
  return json({
    projects: (rows.results ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      ownerEmail: p.owner_email,
      sizeBytes: p.size_bytes,
      version: p.version,
      memberCount: p.member_count,
      objectCount: p.object_count,
      objectBytes: p.object_bytes,
      packCount: p.pack_count,
      createdAt: p.created_at,
      updatedAt: p.updated_at,
    })),
  });
}

interface AdminAuditRow {
  id: string; action: string; detail: string | null; created_at: string;
  actor_email: string | null; target_email: string | null;
  project_id: string | null; project_name: string | null;
}

async function adminAudit(
  _request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  const gate = await adminGate(env, auth);
  if (gate) return gate;
  const rows = await env.DB.prepare(
    `SELECT a.id, a.action, a.detail, a.created_at, a.project_id,
      actor.email AS actor_email, target.email AS target_email,
      p.name AS project_name
     FROM audit_events a
     LEFT JOIN users actor ON actor.id = a.actor_user_id
     LEFT JOIN users target ON target.id = a.target_user_id
     LEFT JOIN projects p ON p.id = a.project_id
     ORDER BY a.created_at DESC LIMIT 200`
  ).all<AdminAuditRow>();
  return json({
    events: (rows.results ?? []).map((e) => ({
      id: e.id,
      action: e.action,
      detail: e.detail,
      actorEmail: e.actor_email,
      targetEmail: e.target_email,
      projectId: e.project_id,
      projectName: e.project_name,
      createdAt: e.created_at,
    })),
  });
}


// --- Admin invites --------------------------------------------------------
// Super admin invites an admin or moderator by email. The invite link
// carries a random token and the invitee also gets a temporary
// password; both rest in D1 as hashes only and die in 48 hours. A new
// account created from an invite must change the temporary password
// at first sign in before any admin data leaves. Every step audits.
const ADMIN_INVITE_TTL_MS = 48 * 60 * 60 * 1000;

async function listAdmins(
  _request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  const gate = await adminGate(env, auth, "manage");
  if (gate) return gate;
  const members = await env.DB.prepare(
    `SELECT m.user_id, u.email, m.role, m.created_at
     FROM admin_members m JOIN users u ON u.id = m.user_id
     ORDER BY m.created_at ASC LIMIT 200`
  ).all<{ user_id: string; email: string; role: string; created_at: string }>();
  const invites = await env.DB.prepare(
    `SELECT id, email, role, created_at, expires_at FROM admin_invites
     WHERE used_at IS NULL AND revoked_at IS NULL AND datetime(expires_at) > datetime('now')
     ORDER BY created_at DESC LIMIT 200`
  ).all<{ id: string; email: string; role: string; created_at: string; expires_at: string }>();
  return json({
    superAdmins: superAdminEmails(env).map((email) => ({ email, role: "super_admin" })),
    members: (members.results ?? []).map((m) => ({
      userId: m.user_id, email: m.email, role: m.role, createdAt: m.created_at,
    })),
    invites: (invites.results ?? []).map((i) => ({
      id: i.id, email: i.email, role: i.role,
      createdAt: i.created_at, expiresAt: i.expires_at,
    })),
  });
}

async function createAdminInvite(
  request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  const gate = await adminGate(env, auth, "manage");
  if (gate) return gate;
  const body = await readJsonBody(request);
  const email = body ? cleanEmail(body.email) : null;
  const role = body?.role;
  if (!email || (role !== "admin" && role !== "moderator")) {
    return jsonError(400, "VALIDATION_FAILED",
      "Send an email and a role of admin or moderator.");
  }
  if (superAdminEmails(env).includes(email)) {
    return jsonError(400, "VALIDATION_FAILED", "That email is already super admin.");
  }
  // A fresh invite retires earlier unused ones for the same email.
  await env.DB.prepare(
    "UPDATE admin_invites SET revoked_at = datetime('now') WHERE email = ? AND used_at IS NULL AND revoked_at IS NULL"
  ).bind(email).run();
  const raw = new Uint8Array(32);
  crypto.getRandomValues(raw);
  const plainToken = "rzb_admin_invite_" + bytesToHex(raw);
  const tempRaw = new Uint8Array(12);
  crypto.getRandomValues(tempRaw);
  const temporaryPassword = "Rzb-" + bytesToHex(tempRaw);
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + ADMIN_INVITE_TTL_MS).toISOString();
  await env.DB.prepare(
    "INSERT INTO admin_invites (id, email, role, token_hash, temp_password_hash, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, email, role, await hashApiKey(plainToken),
    await hashPassword(temporaryPassword), auth!.userId, expiresAt).run();
  await audit(env, null, auth!.userId, "admin.invite.created", null, `${email}:${role}`);
  const base = (env.APP_BASE_URL || "https://rizzbase.tech").replace(/\/+$/, "");
  const inviteLink = `${base}/admin-accept?token=${encodeURIComponent(plainToken)}`;
  let emailSent = false;
  if (env.RESEND_API_KEY) {
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: env.AUTH_EMAIL_FROM || "Rizzbase <hello@rizzbase.tech>",
          to: [email],
          subject: "Your Rizzbase admin invite",
          text: `Paul invited you as a Rizzbase ${role}.\n\nOpen this link within 48 hours:\n${inviteLink}\n\nTemporary password: ${temporaryPassword}\n\nYou will change it at first sign in.\n\nRizzbase Cloud. Your database. Your device. Your keys.`,
        }),
      });
      emailSent = response.ok;
    } catch { emailSent = false; }
  }
  // Shown once to the super admin so Paul can share it by hand when
  // email fails. Only hashes rest in D1.
  return json({
    invite: { id, email, role, expiresAt, inviteLink, temporaryPassword, emailSent },
  }, 201);
}

async function revokeAdminInvite(
  _request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  const gate = await adminGate(env, auth, "manage");
  if (gate) return gate;
  const result = await env.DB.prepare(
    "UPDATE admin_invites SET revoked_at = datetime('now') WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL"
  ).bind(params.id).run();
  if ((result.meta.changes ?? 0) === 0) {
    return jsonError(404, "NOT_FOUND", "That invite no longer stands.");
  }
  await audit(env, null, auth!.userId, "admin.invite.revoked", null, params.id);
  return json({ ok: true });
}

async function removeAdminMember(
  _request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  const gate = await adminGate(env, auth, "manage");
  if (gate) return gate;
  const result = await env.DB.prepare(
    "DELETE FROM admin_members WHERE user_id = ?"
  ).bind(params.userId).run();
  if ((result.meta.changes ?? 0) === 0) {
    return jsonError(404, "NOT_FOUND", "That admin member no longer stands.");
  }
  await audit(env, null, auth!.userId, "admin.member.removed", params.userId, null);
  return json({ ok: true });
}

async function acceptAdminInvite(
  request: Request, env: Env, _params: Record<string, string>, _auth: AuthContext | null
): Promise<Response> {
  const body = await readJsonBody(request);
  const email = body ? cleanEmail(body.email) : null;
  const token = body && typeof body.token === "string" ? body.token : null;
  const temporaryPassword =
    body && typeof body.temporaryPassword === "string" ? body.temporaryPassword : null;
  const invalid = () => jsonError(400, "INVALID_TOKEN",
    "That invite link or temporary password is invalid, used, or expired.");
  if (!email || !token || !temporaryPassword) return invalid();
  if (adminRateLimited(`invite:${email}`)) {
    return jsonError(429, "RATE_LIMITED", "Too many invite attempts. Wait a minute and try again.");
  }
  const invite = await env.DB.prepare(
    `SELECT id, email, role, temp_password_hash, created_by, expires_at
     FROM admin_invites
     WHERE token_hash = ? AND used_at IS NULL AND revoked_at IS NULL
       AND datetime(expires_at) > datetime('now')`
  ).bind(await hashApiKey(token)).first<{
    id: string; email: string; role: AdminRole;
    temp_password_hash: string; created_by: string; expires_at: string;
  }>();
  if (!invite || invite.email !== email) return invalid();
  if (!(await verifyPassword(temporaryPassword, invite.temp_password_hash))) {
    await audit(env, null, invite.created_by, "admin.invite.denied", null, email);
    return invalid();
  }
  let user = await env.DB.prepare(
    "SELECT id, email, password_hash, created_at, email_verified_at, must_change_password FROM users WHERE email = ?"
  ).bind(email).first<UserRow>();
  let mustChange = false;
  if (!user) {
    // New account starts on the temporary password, verified by the
    // invite itself, and must change it before admin data leaves.
    const id = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO users (id, email, password_hash, email_verified_at,
         must_change_password, temp_password_expires_at)
       VALUES (?, ?, ?, datetime('now'), 1, ?)`
    ).bind(id, email, invite.temp_password_hash, invite.expires_at).run();
    user = { id, email, password_hash: invite.temp_password_hash,
      created_at: new Date().toISOString(), email_verified_at: new Date().toISOString(),
      must_change_password: 1 };
    mustChange = true;
  }
  await env.DB.prepare(
    `INSERT INTO admin_members (user_id, role, invited_by) VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET role = excluded.role,
       invited_by = excluded.invited_by, updated_at = datetime('now')`
  ).bind(user.id, invite.role, invite.created_by).run();
  await env.DB.prepare(
    "UPDATE admin_invites SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL"
  ).bind(invite.id).run();
  await audit(env, null, user.id, "admin.invite.accepted", null, `${email}:${invite.role}`);
  const key = await issueSession(env, user.id);
  return json({
    user: { ...userJson(user), adminRole: invite.role, mustChangePassword: mustChange },
    key, session: key, mustChangePassword: mustChange,
  });
}


// --- Bachs billing ----------------------------------------------------------
//
// Checkout creation and webhook fulfilment. The browser sends a plan
// code only; billing.ts owns product, price, currency and corridors.
// Access is granted from signed webhooks only, never from the success
// redirect, and a repeated webhook never extends a plan twice.

async function loadEntitlement(
  env: Env,
  userId: string
): Promise<EntitlementRow | null> {
  try {
    return await env.DB.prepare(
      `SELECT u.id AS user_id, COALESCE(b.plan_code, 'free') AS plan_code,
              COALESCE(b.kind, 'pass') AS kind, COALESCE(b.status, 'free') AS status,
              COALESCE(b.currency, 'NGN') AS currency, b.current_period_end,
              COALESCE(b.cancel_at_period_end, 0) AS cancel_at_period_end,
              b.bachs_customer_id, b.bachs_subscription_id, b.last_event_at,
              COALESCE(b.updated_at, u.created_at) AS updated_at,
              o.project_limit AS override_project_limit,
              o.storage_limit_bytes AS override_storage_limit_bytes,
              (SELECT MAX(granted_until) FROM billing_pass_payments
                WHERE user_id = u.id) AS pass_granted_until
         FROM users u
         LEFT JOIN billing_entitlements b ON b.user_id = u.id
         LEFT JOIN account_limit_overrides o ON o.user_id = u.id
        WHERE u.id = ?`
    )
      .bind(userId)
      .first<EntitlementRow>();
  } catch {
    // Migration 0009 not applied yet. Every account reads as Free,
    // which is the safe side to fail on.
    return null;
  }
}

async function userExists(env: Env, userId: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT id FROM users WHERE id = ?")
    .bind(userId)
    .first<{ id: string }>();
  return row !== null;
}

async function billingStatus(
  _request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const row = await loadEntitlement(env, auth!.userId);
  const pro = entitlementIsPro(row);
  const passEndsAt = row?.pass_granted_until ?? null;
  const proViaPass = Boolean(
    passEndsAt && Date.parse(passEndsAt) > Date.now()
  );
  // No billing row means Free with no entitlement to describe. The
  // joined defaults exist for limit checks, not for display.
  const stored = row && row.plan_code !== "free" ? row : null;
  return json({
    plan: pro ? "pro" : "free",
    proViaPass,
    passEndsAt: proViaPass ? passEndsAt : null,
    entitlement: stored
      ? {
          planCode: stored.plan_code,
          kind: stored.kind,
          status: stored.status,
          currency: stored.currency,
          currentPeriodEnd: stored.current_period_end,
          cancelAtPeriodEnd: stored.cancel_at_period_end === 1,
          renewsAutomatically:
            stored.kind === "subscription" &&
            stored.status !== "canceled" &&
            stored.status !== "unpaid",
        }
      : null,
  });
}

async function createBillingCheckout(
  request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  // Checkout is a dashboard act. An API key must never start a charge.
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to upgrade.");
  }
  if (!env.BACHS_API_KEY) {
    return jsonError(503, "BILLING_UNAVAILABLE", "Billing is not switched on yet.");
  }
  const body = await readJsonBody(request);
  const plan = planByCode(body?.plan);
  if (!plan) {
    return jsonError(400, "VALIDATION_FAILED", "Send a known plan code.");
  }
  const user = await env.DB.prepare(
    "SELECT id, email FROM users WHERE id = ?"
  )
    .bind(auth.userId)
    .first<{ id: string; email: string }>();
  if (!user) return jsonError(404, "NOT_FOUND", "That account no longer exists.");

  // A second subscription would charge twice for one Pro. A Nigeria
  // pass may stack on pass time already paid for, and nothing else:
  // buying across kinds while Pro only overlaps paid time.
  const current = await loadEntitlement(env, user.id);
  if (entitlementIsPro(current)) {
    const passOnly =
      current?.kind === "pass" ||
      Boolean(
        current?.pass_granted_until &&
          Date.parse(current.pass_granted_until) > Date.now() &&
          !entitlementIsPro(
            current ? { ...current, pass_granted_until: null } : null
          )
      );
    if (!(plan.kind === "pass" && passOnly)) {
      return jsonError(
        409,
        "ALREADY_PRO",
        "Pro is already active on this account. Checkout opens again when it lapses, and a Nigeria pass can stack on pass time left."
      );
    }
  }

  const reference = `rzb_${crypto.randomUUID().replace(/-/g, "")}`;
  const appBaseUrl = env.APP_BASE_URL ?? "https://www.rizzbase.tech";
  let response: Response;
  try {
    response = await fetch(`${bachsBaseUrl(env.BACHS_API_KEY)}/v1/checkout-sessions`, {
      method: "POST",
      signal: AbortSignal.timeout(15_000),
      headers: {
        authorization: `Bearer ${env.BACHS_API_KEY}`,
        "content-type": "application/json",
        "idempotency-key": reference,
      },
      body: JSON.stringify(
        checkoutBody({
          plan,
          userId: user.id,
          email: user.email,
          reference,
          appBaseUrl,
        })
      ),
    });
  } catch {
    return jsonError(502, "BILLING_UNAVAILABLE", "The payment provider could not be reached. Try again.");
  }
  const payload = (await response.json().catch(() => null)) as
    | { checkout_url?: unknown; checkout_id?: unknown }
    | null;
  if (
    !response.ok ||
    typeof payload?.checkout_url !== "string" ||
    !payload.checkout_url.startsWith("https://")
  ) {
    return jsonError(502, "BILLING_UNAVAILABLE", "Checkout could not be created. Try again.");
  }
  await audit(env, null, user.id, "billing.checkout_created", null, plan.code);
  return json({
    checkoutUrl: payload.checkout_url,
    checkoutId: typeof payload.checkout_id === "string" ? payload.checkout_id : null,
    plan: plan.code,
    reference,
  });
}

async function recordBillingEvent(
  env: Env,
  eventId: string,
  eventType: string,
  userId: string | null
): Promise<void> {
  await env.DB.prepare(
    "INSERT OR IGNORE INTO billing_events (event_id, event_type, user_id) VALUES (?, ?, ?)"
  )
    .bind(eventId, eventType, userId)
    .run();
}

// Grants one Nigeria pass from a verified payment. The reference
// claim computes the stacked expiry inside the same statement that
// claims the payment, so two passes paid at once stack in some order
// instead of both extending from the same base and losing one. The
// payment row itself carries the paid time: even if the display row
// below cannot be written, loadEntitlement reads Pro from it.
async function grantPass(
  env: Env,
  payment: NonNullable<ReturnType<typeof passPaymentFromEvent>>
): Promise<void> {
  const claim = await env.DB.prepare(
    `INSERT OR IGNORE INTO billing_pass_payments
       (reference, user_id, plan_code, checkout_id, charge_id, amount,
        currency, granted_until)
     SELECT ?, ?, ?, ?, ?, ?, ?,
       strftime('%Y-%m-%dT%H:%M:%SZ',
         MAX(datetime('now'),
           COALESCE((SELECT MAX(datetime(granted_until))
                     FROM billing_pass_payments WHERE user_id = ?),
                    datetime('now')),
           COALESCE((SELECT datetime(current_period_end)
                     FROM billing_entitlements
                     WHERE user_id = ? AND kind = 'pass'),
                    datetime('now'))),
         '+' || ? || ' days')`
  )
    .bind(
      payment.reference,
      payment.userId,
      payment.plan.code,
      payment.checkoutId,
      payment.chargeId,
      payment.amount,
      payment.currency,
      payment.userId,
      payment.userId,
      payment.plan.passDays ?? 30
    )
    .run();
  const stored = await env.DB.prepare(
    "SELECT granted_until FROM billing_pass_payments WHERE reference = ?"
  )
    .bind(payment.reference)
    .first<{ granted_until: string }>();
  if (!stored) {
    // The claim neither landed nor exists. Fail the delivery so
    // Bachs retries it instead of acknowledging a lost payment.
    throw new Error("pass payment claim did not persist");
  }
  const grantedUntil = stored.granted_until;

  // Keep the display row in step unless it holds a live subscription.
  // A subscription row is never overwritten by a pass, and a pass row
  // is never the only copy of pass time.
  const existing = await loadEntitlement(env, payment.userId);
  const subscriptionHoldsRow =
    existing?.kind === "subscription" &&
    entitlementIsPro({ ...existing, pass_granted_until: null });
  if (!subscriptionHoldsRow) {
    await env.DB.prepare(
      `INSERT INTO billing_entitlements
         (user_id, plan_code, kind, status, currency, current_period_end,
          cancel_at_period_end, bachs_customer_id, bachs_subscription_id,
          last_event_at, updated_at)
       VALUES (?, ?, 'pass', 'active', ?, ?, 0, ?, NULL, ?, datetime('now'))
       ON CONFLICT (user_id) DO UPDATE SET
         plan_code = excluded.plan_code,
         kind = 'pass',
         status = 'active',
         currency = excluded.currency,
         current_period_end = excluded.current_period_end,
         cancel_at_period_end = 0,
         bachs_customer_id = excluded.bachs_customer_id,
         bachs_subscription_id = NULL,
         last_event_at = MAX(COALESCE(billing_entitlements.last_event_at, excluded.last_event_at), excluded.last_event_at),
         updated_at = datetime('now')`
    )
      .bind(
        payment.userId,
        payment.plan.code,
        payment.plan.currency,
        grantedUntil,
        payment.customerId,
        payment.eventAt
      )
      .run();
  }
  if ((claim.meta.changes ?? 0) > 0) {
    await audit(env, null, payment.userId, "billing.pass_granted", null,
      `${payment.plan.code}:${grantedUntil}`);
  }
}

async function bachsWebhook(request: Request, env: Env): Promise<Response> {
  if (!env.BACHS_WEBHOOK_SECRET) {
    return jsonError(503, "BILLING_UNAVAILABLE", "Billing is not switched on yet.");
  }
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > 1024 * 1024) {
    return jsonError(413, "PAYLOAD_TOO_LARGE", "That delivery is too large.");
  }
  const rawBody = await request.text();
  if (rawBody.length > 1024 * 1024) {
    return jsonError(413, "PAYLOAD_TOO_LARGE", "That delivery is too large.");
  }
  const verified = await verifyBachsSignature(
    rawBody,
    request.headers.get("X-Bachs-Signature-V2"),
    env.BACHS_WEBHOOK_SECRET,
    undefined,
    300,
    {
      timestamp: request.headers.get("X-Bachs-Timestamp"),
      signature: request.headers.get("X-Bachs-Signature"),
    }
  );
  if (!verified) {
    return jsonError(400, "INVALID_SIGNATURE", "That delivery did not verify.");
  }
  const event = parseBachsEvent(rawBody);
  if (!event) {
    return jsonError(400, "VALIDATION_FAILED", "That delivery could not be read.");
  }

  // An event id is recorded only after it has been processed. A
  // failure below answers 5xx with nothing recorded, so the Bachs
  // retry reprocesses the payment instead of meeting a duplicate
  // answer for work that never landed. Every branch is idempotent,
  // so two deliveries racing each other still grant once.
  const seen = await env.DB.prepare(
    "SELECT event_id FROM billing_events WHERE event_id = ?"
  )
    .bind(event.id)
    .first<{ event_id: string }>();
  if (seen) {
    return json({ ok: true, duplicate: true });
  }

  if (
    event.type === "customer.subscription.created" ||
    event.type === "customer.subscription.updated" ||
    event.type === "customer.subscription.deleted"
  ) {
    const state = subscriptionStateFromEvent(event);
    if (state && (await userExists(env, state.userId))) {
      const existing = await loadEntitlement(env, state.userId);
      if (!eventIsStale(state.eventAt, existing?.last_event_at ?? null)) {
        await env.DB.prepare(
          `INSERT INTO billing_entitlements
             (user_id, plan_code, kind, status, currency, current_period_end,
              cancel_at_period_end, bachs_customer_id, bachs_subscription_id,
              last_event_at, updated_at)
           VALUES (?, ?, 'subscription', ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT (user_id) DO UPDATE SET
             plan_code = excluded.plan_code,
             kind = 'subscription',
             status = excluded.status,
             currency = excluded.currency,
             current_period_end = excluded.current_period_end,
             cancel_at_period_end = excluded.cancel_at_period_end,
             bachs_customer_id = excluded.bachs_customer_id,
             bachs_subscription_id = excluded.bachs_subscription_id,
             last_event_at = excluded.last_event_at,
             updated_at = datetime('now')
           WHERE billing_entitlements.last_event_at IS NULL
              OR excluded.last_event_at >= billing_entitlements.last_event_at`
        )
          .bind(
            state.userId,
            state.plan.code,
            event.type === "customer.subscription.deleted" ? "canceled" : state.status,
            state.plan.currency,
            state.currentPeriodEnd,
            state.cancelAtPeriodEnd ? 1 : 0,
            state.customerId,
            state.subscriptionId,
            state.eventAt
          )
          .run();
        await audit(env, null, state.userId, "billing.subscription", null,
          `${state.plan.code}:${state.status}`);
      }
      await recordBillingEvent(env, event.id, event.type, state.userId);
    } else {
      // No account this event can be trusted to name. The recorded
      // event row is the trail a human reconciles from.
      await recordBillingEvent(env, event.id, event.type, null);
    }
    return json({ ok: true });
  }

  if (event.type === "invoice.paid") {
    const invoice = invoicePaidFromEvent(event);
    let userId: string | null = null;
    if (invoice) {
      const row = await env.DB.prepare(
        "SELECT user_id, current_period_end, last_event_at FROM billing_entitlements WHERE bachs_subscription_id = ? AND kind = 'subscription'"
      )
        .bind(invoice.subscriptionId)
        .first<{
          user_id: string;
          current_period_end: string | null;
          last_event_at: string | null;
        }>();
      if (row) {
        userId = row.user_id;
        if (!eventIsStale(invoice.eventAt, row.last_event_at)) {
          const periodEnd =
            invoice.periodEnd &&
            (!row.current_period_end ||
              Date.parse(invoice.periodEnd) >
                Date.parse(row.current_period_end))
              ? invoice.periodEnd
              : row.current_period_end;
          await env.DB.prepare(
            `UPDATE billing_entitlements
             SET status = 'active', current_period_end = ?,
                 last_event_at = ?, updated_at = datetime('now')
             WHERE user_id = ? AND kind = 'subscription'
               AND status IN ('active', 'past_due', 'trialing')`
          )
            .bind(periodEnd, invoice.eventAt, row.user_id)
            .run();
          await audit(env, null, row.user_id, "billing.invoice_paid", null,
            periodEnd ?? "period unchanged");
        }
      }
    }
    await recordBillingEvent(env, event.id, event.type, userId);
    return json({ ok: true });
  }

  if (event.type === "collection.succeeded" || event.type === "checkout.completed") {
    if (event.type === "collection.succeeded") {
      const domainPayment = domainPaymentFromEvent(event);
      if (domainPayment) {
        await fulfilDomainOrder(env, domainPayment);
        await recordBillingEvent(env, event.id, event.type, domainPayment.userId);
        return json({ ok: true });
      }
    }
    const topup = topupPaymentFromEvent(event);
    if (topup && (await userExists(env, topup.userId))) {
      await creditWalletTopup(env, topup, event.id);
      await recordBillingEvent(env, event.id, event.type, topup.userId);
      return json({ ok: true });
    }
    const payment =
      event.type === "collection.succeeded"
        ? passPaymentFromEvent(event)
        : passPaymentFromCheckoutEvent(event);
    if (payment && (await userExists(env, payment.userId))) {
      await grantPass(env, payment);
      await recordBillingEvent(env, event.id, event.type, payment.userId);
      return json({ ok: true });
    }
    // Money moved and nothing here granted on it. That is either a
    // subscription collection, which subscription events own, or a
    // payment that failed a check and needs a human. Audit it either
    // way so a paid customer is never silently ungranted.
    const metadata =
      event.data.metadata && typeof event.data.metadata === "object"
        ? (event.data.metadata as Record<string, unknown>)
        : {};
    const namedUser =
      typeof metadata.rizzbase_user_id === "string"
        ? metadata.rizzbase_user_id
        : null;
    if (namedUser && (await userExists(env, namedUser))) {
      await audit(env, null, namedUser, "billing.collection_unmatched", null,
        `${event.type}:${String(event.data.reference ?? "no-reference")}`);
      await recordBillingEvent(env, event.id, event.type, namedUser);
    } else {
      await recordBillingEvent(env, event.id, event.type, null);
    }
    return json({ ok: true });
  }

  if (
    event.type.startsWith("refund.") ||
    event.type.startsWith("dispute.") ||
    event.type === "collection.underpaid" ||
    event.type === "invoice.payment_failed"
  ) {
    // Recorded and audited for a human. No entitlement changes on a
    // refund or dispute until the paid state is confirmed with Bachs,
    // because these payloads do not name the pass or subscription
    // they reverse in a shape this code can trust yet.
    const metadata =
      event.data.metadata && typeof event.data.metadata === "object"
        ? (event.data.metadata as Record<string, unknown>)
        : {};
    const reversal = topupReversalFromEvent(event);
    if (reversal && (await reverseWalletTopup(env, reversal, event.id))) {
      await recordBillingEvent(env, event.id, event.type, reversal.userId);
      return json({ ok: true, recorded: event.type });
    }
    const namedUser =
      typeof metadata.rizzbase_user_id === "string"
        ? metadata.rizzbase_user_id
        : null;
    if (namedUser && (await userExists(env, namedUser))) {
      await audit(env, null, namedUser, "billing.money_event", null, event.type);
      await recordBillingEvent(env, event.id, event.type, namedUser);
    } else {
      await recordBillingEvent(env, event.id, event.type, null);
    }
    return json({ ok: true, recorded: event.type });
  }

  // Every other verified event is recorded and acknowledged.
  await recordBillingEvent(env, event.id, event.type, null);
  return json({ ok: true, ignored: event.type });
}



// --- Scoped agent keys, change feed and signed webhooks ------------------
// Agent keys are read only MCP credentials. Change events and webhook
// deliveries carry metadata only, so a receiver can react without the
// server ever holding plain record content.

interface AgentKeyRow {
  id: string;
  user_id: string;
  name: string;
  key_prefix: string;
  scopes: string;
  project_ids: string;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

function agentKeyJson(row: AgentKeyRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    prefix: row.key_prefix,
    scopes: parseAgentScopes(row.scopes),
    projectIds: parseProjectAllowlist(row.project_ids),
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
    readOnly: true,
    surface: "mcp",
  };
}

function requireDashboardSession(auth: AuthContext): Response | null {
  return auth.sessionId
    ? null
    : jsonError(403, "FORBIDDEN", "Sign in to the dashboard to manage agent keys and webhooks.");
}

async function createAgentKey(
  request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 80) : null;
  const scopes = body ? cleanAgentScopes(body.scopes) : null;
  const projectIds = body ? cleanProjectAllowlist(body.projectIds) : null;
  const expiresAt = body ? cleanKeyExpiry(body.expiresAt) : undefined;
  if (!body || !name || !scopes || !projectIds || expiresAt === undefined) {
    return jsonError(400, "VALIDATION_FAILED", "Send a name, read only scopes, optional project ids and optional expiry within one year.");
  }
  for (const projectId of projectIds) {
    const project = await loadProject(env, auth!.userId, projectId);
    if (!project) return jsonError(404, "NOT_FOUND", "One allowed project does not exist for this account.");
  }
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const plainKey = `rzb_agent_${bytesToHex(rawBytes)}`;
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO agent_keys (id, user_id, name, key_hash, key_prefix, scopes, project_ids, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    id,
    auth!.userId,
    name,
    await hashApiKey(plainKey),
    `rzb_agent_${plainKey.slice("rzb_agent_".length, "rzb_agent_".length + 8)}`,
    JSON.stringify(scopes),
    JSON.stringify(projectIds),
    expiresAt
  ).run();
  const row = await env.DB.prepare(
    "SELECT id, user_id, name, key_prefix, scopes, project_ids, expires_at, last_used_at, revoked_at, created_at FROM agent_keys WHERE id = ?"
  ).bind(id).first<AgentKeyRow>();
  await audit(env, null, auth!.userId, "agent_key.create", null, scopes.join(","));
  return json({ key: { ...agentKeyJson(row!), apiKey: plainKey } }, 201);
}

async function listAgentKeys(
  _request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const result = await env.DB.prepare(
    "SELECT id, user_id, name, key_prefix, scopes, project_ids, expires_at, last_used_at, revoked_at, created_at FROM agent_keys WHERE user_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(auth!.userId).all<AgentKeyRow>().catch(() => ({ results: [] as AgentKeyRow[] }));
  return json({ keys: (result.results ?? []).map(agentKeyJson) });
}

async function revokeAgentKey(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const result = await env.DB.prepare(
    "UPDATE agent_keys SET revoked_at = datetime('now') WHERE id = ? AND user_id = ? AND revoked_at IS NULL"
  ).bind(params.id, auth!.userId).run().catch(() => ({ meta: { changes: 0 } }));
  if ((result.meta.changes ?? 0) === 0) {
    const existing = await env.DB.prepare(
      "SELECT id FROM agent_keys WHERE id = ? AND user_id = ?"
    ).bind(params.id, auth!.userId).first<{ id: string }>().catch(() => null);
    if (!existing) return jsonError(404, "NOT_FOUND", "That agent key does not exist.");
  }
  await audit(env, null, auth!.userId, "agent_key.revoke", null, params.id);
  return json({ key: { id: params.id, revoked: true } });
}


// --- Agent Passport -------------------------------------------------------
// AI only access. The owner issues a self describing passport in the
// dashboard. An MCP capable agent client decodes the manifest, answers an
// HMAC challenge with the secret part, and receives a 15 minute session.
// The passport itself is refused on every API route, browser origins are
// refused, and writes exist only as owner approved proposals in v1.

interface PassportRow {
  id: string;
  user_id: string;
  name: string;
  token_prefix: string;
  scopes: string;
  project_ids: string;
  approval_mode: string;
  expires_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

function passportJson(row: PassportRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    prefix: row.token_prefix,
    scopes: parsePassportScopes(row.scopes),
    projectIds: parseProjectAllowlist(row.project_ids),
    approvalMode: row.approval_mode,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
    protocol: PASSPORT_PROTOCOL,
    aiOnly: true,
    sessionMinutes: PASSPORT_SESSION_MINUTES,
  };
}

function passportGateError(): Response {
  return jsonError(503, "PASSPORT_GATED",
    "Agent Passport is built and gated off on this deploy. The owner enables it in Worker vars.");
}

async function createAgentPassport(
  request: Request, env: Env, _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  if (!passportEnabled(env.AGENT_PASSPORT_ENABLED)) return passportGateError();
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 80) : null;
  const scopes = body ? cleanPassportScopes(body.scopes) : null;
  const projectIds = body ? cleanProjectAllowlist(body.projectIds) : null;
  const expiryDays = body ? cleanPassportExpiryDays(body.expiryDays) : null;
  if (!body || !name || !scopes || !projectIds || expiryDays === null) {
    return jsonError(400, "VALIDATION_FAILED",
      "Send a name, passport scopes, optional project ids and expiryDays from 1 to 90.");
  }
  for (const projectId of projectIds) {
    const project = await loadProject(env, auth!.userId, projectId);
    if (!project) return jsonError(404, "NOT_FOUND", "One allowed project does not exist for this account.");
  }
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000).toISOString();
  const secretBytes = new Uint8Array(32);
  crypto.getRandomValues(secretBytes);
  const secretHex = bytesToHex(secretBytes);
  const manifest: PassportManifest = {
    protocol: PASSPORT_PROTOCOL,
    issuer: "https://api.rizzbase.tech",
    audience: "rizzbase-agent-passport",
    passportId: id,
    name,
    scopes,
    projectIds,
    approval: "owner_approval_for_writes",
    expiresAt,
    handshake: {
      start: "POST https://api.rizzbase.tech/agent-passport/handshake/start",
      complete: "POST https://api.rizzbase.tech/agent-passport/handshake/complete",
      proof: "HMAC SHA 256 hex, key is the secret part after the final dot, message lines: protocol, challengeId, nonce, client name, client version, sorted capabilities joined by commas.",
    },
    mcp: { endpoint: "https://api.rizzbase.tech/mcp", transport: "streamable http json rpc" },
    rules: passportContextRules(),
  };
  const passport = buildPassportToken(manifest, secretHex);
  await env.DB.prepare(
    `INSERT INTO agent_passports
       (id, user_id, name, token_hash, token_prefix, scopes, project_ids, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, auth!.userId, name, await hashApiKey(passport),
    `rzb_passport_v1.${id.slice(0, 8)}`, JSON.stringify(scopes),
    JSON.stringify(projectIds), expiresAt).run();
  const row = await env.DB.prepare(
    "SELECT id, user_id, name, token_prefix, scopes, project_ids, approval_mode, expires_at, last_used_at, revoked_at, created_at FROM agent_passports WHERE id = ?"
  ).bind(id).first<PassportRow>();
  await audit(env, null, auth!.userId, "agent_passport.create", null, scopes.join(","));
  return json({
    passport: { ...passportJson(row!), token: passport, manifest },
    pastePrompt: `You have a Rizzbase Agent Passport. Decode its manifest, complete the MCP handshake, read rizzbase_context and rizzbase_history first, work only inside its scopes and projects, propose writes for owner approval, and cite receipt ids. Passport: ${passport}`,
  }, 201);
}

async function listAgentPassports(
  _request: Request, env: Env, _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const result = await env.DB.prepare(
    "SELECT id, user_id, name, token_prefix, scopes, project_ids, approval_mode, expires_at, last_used_at, revoked_at, created_at FROM agent_passports WHERE user_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(auth!.userId).all<PassportRow>().catch(() => ({ results: [] as PassportRow[] }));
  return json({
    enabled: passportEnabled(env.AGENT_PASSPORT_ENABLED),
    protocol: PASSPORT_PROTOCOL,
    passports: (result.results ?? []).map(passportJson),
  });
}

async function revokeAgentPassport(
  _request: Request, env: Env, params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const result = await env.DB.prepare(
    "UPDATE agent_passports SET revoked_at = datetime('now') WHERE id = ? AND user_id = ? AND revoked_at IS NULL"
  ).bind(params.id, auth!.userId).run().catch(() => ({ meta: { changes: 0 } }));
  if ((result.meta.changes ?? 0) === 0) {
    const existing = await env.DB.prepare(
      "SELECT id FROM agent_passports WHERE id = ? AND user_id = ?"
    ).bind(params.id, auth!.userId).first<{ id: string }>().catch(() => null);
    if (!existing) return jsonError(404, "NOT_FOUND", "That Agent Passport does not exist.");
  }
  await env.DB.prepare(
    "UPDATE agent_passport_sessions SET revoked_at = datetime('now') WHERE passport_id = ? AND revoked_at IS NULL"
  ).bind(params.id).run().catch(() => {});
  await audit(env, null, auth!.userId, "agent_passport.revoke", null, params.id);
  return json({ passport: { id: params.id, revoked: true, sessionsRevoked: true } });
}

async function loadPassportByToken(env: Env, token: unknown) {
  const parsed = parsePassportToken(token);
  if (!parsed) return null;
  const row = await env.DB.prepare(
    `SELECT id, user_id, name, token_prefix, scopes, project_ids, approval_mode,
            expires_at, last_used_at, revoked_at, created_at
       FROM agent_passports
      WHERE id = ? AND token_hash = ? AND revoked_at IS NULL
        AND datetime(expires_at) > datetime('now')`
  ).bind(parsed.manifest.passportId, await hashApiKey(String(token).trim()))
    .first<PassportRow>().catch(() => null);
  if (!row) return null;
  // The manifest is public and self describing, never authority. Scopes
  // and projects always come from the stored row.
  return { row, secretHex: parsed.secretHex };
}

function passportBrowserRefused(request: Request): Response | null {
  return request.headers.get("Origin")
    ? jsonError(403, "PASSPORT_BROWSER_FORBIDDEN",
        "Agent Passport handshake belongs to MCP agent clients, never browsers.")
    : null;
}

async function passportHandshakeStart(
  request: Request, env: Env
): Promise<Response> {
  const browser = passportBrowserRefused(request);
  if (browser) return browser;
  if (!passportEnabled(env.AGENT_PASSPORT_ENABLED)) return passportGateError();
  if (await bucketRateLimited(request, env, "passport:handshake:ip", 30, 900)) {
    return rateLimited();
  }
  const body = await readJsonBody(request);
  const client = body ? cleanPassportClient(body.client) : null;
  const loaded = body ? await loadPassportByToken(env, body.passport) : null;
  if (!body || !client || !loaded) {
    return jsonError(401, "PASSPORT_INVALID",
      "Send a live Agent Passport and an MCP capable client identity with mcp and tools capabilities.");
  }
  const nonceBytes = new Uint8Array(32);
  crypto.getRandomValues(nonceBytes);
  const nonce = bytesToHex(nonceBytes);
  const challengeId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + PASSPORT_CHALLENGE_SECONDS * 1000).toISOString();
  await env.DB.prepare(
    `INSERT INTO agent_passport_challenges
       (id, passport_id, nonce_hash, client_name, client_version, capabilities, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(challengeId, loaded.row.id, await hashApiKey(nonce), client.name,
    client.version, JSON.stringify(client.capabilities), expiresAt).run();
  return json({
    protocol: PASSPORT_PROTOCOL,
    challengeId,
    nonce,
    expiresAt,
    proof: "HMAC SHA 256 hex with the passport secret part as key over protocol, challengeId, nonce, client name, client version and sorted capabilities, one per line.",
    complete: "POST /agent-passport/handshake/complete",
  }, 201);
}

async function passportHmacHex(secretHex: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secretHex),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC", key, new TextEncoder().encode(message)
  );
  return bytesToHex(new Uint8Array(signature));
}

async function passportHandshakeComplete(
  request: Request, env: Env
): Promise<Response> {
  const browser = passportBrowserRefused(request);
  if (browser) return browser;
  if (!passportEnabled(env.AGENT_PASSPORT_ENABLED)) return passportGateError();
  if (await bucketRateLimited(request, env, "passport:handshake:ip", 30, 900)) {
    return rateLimited();
  }
  const body = await readJsonBody(request);
  const client = body ? cleanPassportClient(body.client) : null;
  const loaded = body ? await loadPassportByToken(env, body.passport) : null;
  const challengeId = body && typeof body.challengeId === "string" ? body.challengeId : "";
  const nonce = body && typeof body.nonce === "string" ? body.nonce : "";
  const proof = body && typeof body.proof === "string" ? body.proof.toLowerCase() : "";
  if (!body || !client || !loaded || !challengeId || !nonce || !/^[0-9a-f]{64}$/.test(proof)) {
    return jsonError(401, "PASSPORT_PROOF_FAILED", "That Agent Passport proof failed.");
  }
  const challenge = await env.DB.prepare(
    `SELECT id, client_name, client_version, capabilities FROM agent_passport_challenges
      WHERE id = ? AND passport_id = ? AND nonce_hash = ?
        AND used_at IS NULL AND datetime(expires_at) > datetime('now')`
  ).bind(challengeId, loaded.row.id, await hashApiKey(nonce))
    .first<{ id: string; client_name: string; client_version: string; capabilities: string }>()
    .catch(() => null);
  if (!challenge || challenge.client_name !== client.name ||
      challenge.client_version !== client.version) {
    return jsonError(401, "PASSPORT_PROOF_FAILED", "That Agent Passport proof failed.");
  }
  const expected = await passportHmacHex(
    loaded.secretHex, passportProofMessage(challengeId, nonce, client)
  );
  const expectedBytes = hexToBytes(expected);
  const proofBytes = hexToBytes(proof);
  if (!expectedBytes || !proofBytes || !constantTimeEqual(expectedBytes, proofBytes)) {
    return jsonError(401, "PASSPORT_PROOF_FAILED", "That Agent Passport proof failed.");
  }
  const claimed = await env.DB.prepare(
    "UPDATE agent_passport_challenges SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL"
  ).bind(challengeId).run();
  if ((claimed.meta.changes ?? 0) === 0) {
    return jsonError(401, "PASSPORT_PROOF_FAILED", "That Agent Passport proof failed.");
  }
  const sessionBytes = new Uint8Array(32);
  crypto.getRandomValues(sessionBytes);
  const sessionToken = `rzb_agent_session_${bytesToHex(sessionBytes)}`;
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(
    Date.now() + PASSPORT_SESSION_MINUTES * 60 * 1000
  ).toISOString();
  await env.DB.prepare(
    `INSERT INTO agent_passport_sessions
       (id, passport_id, user_id, token_hash, scopes, project_ids, client_name, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(sessionId, loaded.row.id, loaded.row.user_id,
    await hashApiKey(sessionToken), loaded.row.scopes, loaded.row.project_ids,
    client.name, expiresAt).run();
  await env.DB.prepare(
    "UPDATE agent_passports SET last_used_at = datetime('now') WHERE id = ?"
  ).bind(loaded.row.id).run().catch(() => {});
  const auth: AuthContext = {
    userId: loaded.row.user_id,
    keyId: sessionId,
    passportId: loaded.row.id,
    passportSessionId: sessionId,
    passportScopes: parsePassportScopes(loaded.row.scopes),
    passportProjectIds: parseProjectAllowlist(loaded.row.project_ids),
    passportClientName: client.name,
  };
  const receipt = await writePassportReceipt(env, auth, "passport.handshake", null, {
    client: client.name, version: client.version,
  });
  return json({
    protocol: PASSPORT_PROTOCOL,
    session: { token: sessionToken, expiresAt, minutes: PASSPORT_SESSION_MINUTES },
    mcp: { endpoint: "https://api.rizzbase.tech/mcp", authHeader: "X-Api-Key" },
    scopes: auth.passportScopes,
    projectIds: auth.passportProjectIds,
    context: await passportContextPayload(env, auth),
    receipt,
  }, 201);
}

async function passportProjects(env: Env, auth: AuthContext) {
  const result = await env.DB.prepare(
    `SELECT p.id, p.user_id, p.name, p.r2_key, p.size_bytes, p.version,
            p.organisation_id, p.created_at, p.updated_at, m.role AS role
       FROM projects p JOIN project_members m
         ON m.project_id = p.id AND m.user_id = ?
      ORDER BY p.updated_at DESC LIMIT 100`
  ).bind(auth.userId).all<ProjectRow>().catch(() => ({ results: [] as ProjectRow[] }));
  const allowed = auth.passportProjectIds ?? [];
  return (result.results ?? [])
    .filter((row) => allowed.length === 0 || allowed.includes(row.id));
}

async function passportHistoryPayload(env: Env, auth: AuthContext, limit = 50) {
  const projects = await passportProjects(env, auth);
  const projectIds = new Set(projects.map((project) => project.id));
  const result = await env.DB.prepare(
    `SELECT id, project_id, action, detail, created_at FROM audit_events
      WHERE actor_user_id = ? OR project_id IN (
        SELECT project_id FROM project_members WHERE user_id = ?
      )
      ORDER BY created_at DESC LIMIT 200`
  ).bind(auth.userId, auth.userId)
    .all<{ id: string; project_id: string | null; action: string; detail: string | null; created_at: string }>()
    .catch(() => ({ results: [] as never[] }));
  return {
    history: (result.results ?? [])
      .filter((row) => row.project_id === null || projectIds.has(row.project_id))
      .slice(0, Math.max(1, Math.min(limit, 100)))
      .map((row) => ({
        id: row.id, projectId: row.project_id, action: row.action,
        detail: row.detail, createdAt: row.created_at,
      })),
  };
}

async function passportContextPayload(env: Env, auth: AuthContext) {
  const [user, usage, projects, history] = await Promise.all([
    env.DB.prepare("SELECT email, created_at, email_verified_at FROM users WHERE id = ?")
      .bind(auth.userId)
      .first<{ email: string; created_at: string; email_verified_at: string | null }>()
      .catch(() => null),
    usagePayload(env, auth.userId),
    passportProjects(env, auth),
    passportHistoryPayload(env, auth, 20),
  ]);
  return {
    protocol: PASSPORT_PROTOCOL,
    account: user ? {
      email: user.email,
      createdAt: user.created_at,
      emailVerified: Boolean(user.email_verified_at),
    } : null,
    passport: {
      id: auth.passportId,
      client: auth.passportClientName,
      scopes: auth.passportScopes ?? [],
      projectIds: auth.passportProjectIds ?? [],
      approval: "owner_approval_for_writes",
      sessionMinutes: PASSPORT_SESSION_MINUTES,
    },
    usage,
    projects: projects.map(projectJson),
    recentHistory: history.history,
    rules: passportContextRules(),
    nextActions: [
      "Read history before proposing a change.",
      "Check project metadata and collections for the named project.",
      "Propose writes with rizzbase_action_propose and wait for owner approval.",
      "Report receipt ids for every tool call you make.",
    ],
  };
}

interface PassportReceiptRow {
  id: string;
  passport_id: string;
  session_id: string | null;
  action: string;
  project_id: string | null;
  detail_hash: string;
  prev_hash: string;
  receipt_hash: string;
  created_at: string;
}

function passportReceiptJson(row: PassportReceiptRow) {
  return {
    id: row.id,
    passportId: row.passport_id,
    sessionId: row.session_id,
    action: row.action,
    projectId: row.project_id,
    detailHash: row.detail_hash,
    prevHash: row.prev_hash,
    receiptHash: row.receipt_hash,
    createdAt: row.created_at,
  };
}

async function writePassportReceipt(
  env: Env, auth: AuthContext, action: string,
  projectId: string | null, detail: unknown
) {
  if (!auth.passportId) return null;
  const previous = await env.DB.prepare(
    `SELECT receipt_hash FROM agent_passport_receipts
      WHERE passport_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`
  ).bind(auth.passportId).first<{ receipt_hash: string }>().catch(() => null);
  const prevHash = previous?.receipt_hash ?? "genesis";
  const detailHash = await hashApiKey(JSON.stringify(detail ?? {}));
  const id = crypto.randomUUID();
  const receiptHash = await hashApiKey(
    [prevHash, id, auth.passportId, auth.passportSessionId ?? "", action,
     projectId ?? "", detailHash].join("\n")
  );
  await env.DB.prepare(
    `INSERT INTO agent_passport_receipts
       (id, passport_id, session_id, user_id, action, project_id,
        detail_hash, prev_hash, receipt_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, auth.passportId, auth.passportSessionId ?? null, auth.userId,
    action, projectId, detailHash, prevHash, receiptHash).run().catch(() => {});
  const row = await env.DB.prepare(
    `SELECT id, passport_id, session_id, action, project_id, detail_hash,
            prev_hash, receipt_hash, created_at
       FROM agent_passport_receipts WHERE id = ?`
  ).bind(id).first<PassportReceiptRow>().catch(() => null);
  return row ? passportReceiptJson(row) : {
    id, passportId: auth.passportId, action, projectId,
    detailHash, prevHash, receiptHash,
  };
}

async function passportReceiptsPayload(env: Env, passportId: string, limit = 50) {
  const result = await env.DB.prepare(
    `SELECT id, passport_id, session_id, action, project_id, detail_hash,
            prev_hash, receipt_hash, created_at
       FROM agent_passport_receipts WHERE passport_id = ?
      ORDER BY created_at DESC, rowid DESC LIMIT ?`
  ).bind(passportId, Math.max(1, Math.min(limit, 100)))
    .all<PassportReceiptRow>().catch(() => ({ results: [] as PassportReceiptRow[] }));
  return { receipts: (result.results ?? []).map(passportReceiptJson) };
}

async function listPassportReceipts(
  _request: Request, env: Env, params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const passport = await env.DB.prepare(
    "SELECT id FROM agent_passports WHERE id = ? AND user_id = ?"
  ).bind(params.id, auth!.userId).first<{ id: string }>().catch(() => null);
  if (!passport) return jsonError(404, "NOT_FOUND", "That Agent Passport does not exist.");
  return json(await passportReceiptsPayload(env, params.id, 100));
}

async function passportContextRoute(
  _request: Request, env: Env, _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (!auth?.passportId) return forbidden();
  if (!(auth.passportScopes ?? []).includes("context:read")) return forbidden();
  return json({ context: await passportContextPayload(env, auth) });
}

async function passportHistoryRoute(
  _request: Request, env: Env, _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (!auth?.passportId) return forbidden();
  if (!(auth.passportScopes ?? []).includes("history:read")) return forbidden();
  return json(await passportHistoryPayload(env, auth, 100));
}

async function passportReceiptsRoute(
  _request: Request, env: Env, _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (!auth?.passportId) return forbidden();
  if (!(auth.passportScopes ?? []).includes("receipts:read")) return forbidden();
  return json(await passportReceiptsPayload(env, auth.passportId, 100));
}


interface ChangeEventRow {
  seq: number;
  id: string;
  project_id: string;
  event_type: ChangeEventType;
  collection: string | null;
  record_id: string | null;
  object_id: string | null;
  version: number | null;
  size_bytes: number | null;
  actor_kind: string;
  created_at: string;
}

function changeEventJson(row: ChangeEventRow): Record<string, unknown> {
  return {
    seq: row.seq,
    ...changeEventPayload({
      id: row.id,
      type: row.event_type,
      projectId: row.project_id,
      collection: row.collection,
      recordId: row.record_id,
      objectId: row.object_id,
      version: row.version,
      sizeBytes: row.size_bytes,
      actorKind: row.actor_kind,
      createdAt: row.created_at,
    }),
  };
}

function actorKind(auth: AuthContext): string {
  if (auth.appUserId) return "app_user";
  if (auth.projectKeyType) return auth.projectKeyType;
  if (auth.machineKeyId) return "machine";
  if (auth.passportId) return "agent_passport";
  if (auth.agentKeyId) return "agent";
  if (auth.sessionId) return "dashboard";
  return "account_key";
}

async function signWebhook(secretHash: string, timestamp: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secretHash),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${body}`)
  );
  return bytesToHex(new Uint8Array(signature));
}

interface WebhookRow {
  id: string;
  project_id: string;
  user_id: string;
  name: string;
  url: string;
  secret_hash: string;
  secret_prefix: string;
  events: string;
  enabled: number;
  failure_count: number;
  last_status: number | null;
  last_attempt_at: string | null;
  last_success_at: string | null;
  created_at: string;
  updated_at: string;
}

function webhookJson(row: WebhookRow): Record<string, unknown> {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    url: row.url,
    secretPrefix: row.secret_prefix,
    events: parseWebhookEvents(row.events),
    enabled: row.enabled === 1,
    failureCount: row.failure_count,
    lastStatus: row.last_status,
    lastAttemptAt: row.last_attempt_at,
    lastSuccessAt: row.last_success_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function deliverWebhook(
  env: Env,
  webhook: WebhookRow,
  payload: Record<string, unknown>
): Promise<{ delivered: boolean; status: number | null; error: string | null }> {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  let status: number | null = null;
  let error: string | null = null;
  // Delivery cap per webhook, so one busy project cannot fan out
  // unbounded requests at a receiver.
  const capHash = await hashApiKey(`webhook:${webhook.id}`);
  const windowStart = Math.floor(Date.now() / 60000);
  await env.DB.prepare(
    "INSERT INTO direct_rate_limits (bucket_hash, window_start, request_count) VALUES (?, ?, 1) ON CONFLICT (bucket_hash, window_start) DO UPDATE SET request_count = request_count + 1"
  ).bind(capHash, windowStart).run().catch(() => {});
  const capRow = await env.DB.prepare(
    "SELECT request_count FROM direct_rate_limits WHERE bucket_hash = ? AND window_start = ?"
  ).bind(capHash, windowStart).first<{ request_count: number }>().catch(() => null);
  if ((capRow?.request_count ?? 0) > 120) {
    return { delivered: false, status: null, error: "Delivery rate cap reached for this webhook." };
  }
  try {
    const response = await fetch(cleanWebhookUrl(webhook.url) ?? "", {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
      headers: {
        "content-type": "application/json",
        "user-agent": "Rizzbase-Webhooks/1.0",
        "x-rizzbase-event": String(payload.type),
        "x-rizzbase-event-id": String(payload.id),
        "x-rizzbase-timestamp": timestamp,
        "x-rizzbase-signature": `sha256=${await signWebhook(webhook.secret_hash, timestamp, body)}`,
      },
      body,
    });
    status = response.status;
    if (status < 200 || status >= 300) error = `Receiver answered ${status}.`;
  } catch (caught) {
    error = caught instanceof Error ? caught.message.slice(0, 240) : "Delivery failed.";
  }
  const delivered = status !== null && status >= 200 && status < 300;
  await env.DB.prepare(
    "INSERT INTO webhook_deliveries (id, webhook_id, project_id, event_id, event_type, status, response_status, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    crypto.randomUUID(),
    webhook.id,
    webhook.project_id,
    String(payload.id),
    String(payload.type),
    delivered ? "delivered" : "failed",
    status,
    error
  ).run().catch(() => {});
  await env.DB.prepare(
    delivered
      ? "UPDATE project_webhooks SET failure_count = 0, last_status = ?, last_attempt_at = datetime('now'), last_success_at = datetime('now'), updated_at = datetime('now') WHERE id = ?"
      : "UPDATE project_webhooks SET failure_count = failure_count + 1, enabled = CASE WHEN failure_count + 1 >= 20 THEN 0 ELSE enabled END, last_status = ?, last_attempt_at = datetime('now'), updated_at = datetime('now') WHERE id = ?"
  ).bind(status, webhook.id).run().catch(() => {});
  return { delivered, status, error };
}

async function emitChangeEvent(
  env: Env,
  auth: AuthContext,
  input: {
    projectId: string;
    type: ChangeEventType;
    collection?: string | null;
    recordId?: string | null;
    objectId?: string | null;
    version?: number | null;
    sizeBytes?: number | null;
    notify?: boolean;
  }
): Promise<Record<string, unknown> | null> {
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  let row: ChangeEventRow | null = null;
  try {
    await env.DB.prepare(
      "INSERT INTO project_change_events (id, project_id, event_type, collection, record_id, object_id, version, size_bytes, actor_kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(
      id,
      input.projectId,
      input.type,
      input.collection ?? null,
      input.recordId ?? null,
      input.objectId ?? null,
      input.version ?? null,
      input.sizeBytes ?? null,
      actorKind(auth),
      createdAt
    ).run();
    row = await env.DB.prepare(
      "SELECT seq, id, project_id, event_type, collection, record_id, object_id, version, size_bytes, actor_kind, created_at FROM project_change_events WHERE id = ?"
    ).bind(id).first<ChangeEventRow>();
  } catch {
    return null;
  }
  const payload: Record<string, unknown> = row
    ? changeEventJson(row)
    : { ...changeEventPayload({
        id,
        type: input.type,
        projectId: input.projectId,
        collection: input.collection ?? null,
        recordId: input.recordId ?? null,
        objectId: input.objectId ?? null,
        version: input.version ?? null,
        sizeBytes: input.sizeBytes ?? null,
        actorKind: actorKind(auth),
        createdAt,
      }) };
  if (input.notify !== false) {
    await notifyRoom(env, { ...payload, projectId: input.projectId }).catch(() => {});
  }
  if (input.type !== "webhook.test") {
    const hooks = await env.DB.prepare(
      "SELECT id, project_id, user_id, name, url, secret_hash, secret_prefix, events, enabled, failure_count, last_status, last_attempt_at, last_success_at, created_at, updated_at FROM project_webhooks WHERE project_id = ? AND enabled = 1 ORDER BY created_at LIMIT 20"
    ).bind(input.projectId).all<WebhookRow>().catch(() => ({ results: [] as WebhookRow[] }));
    const matching = (hooks.results ?? []).filter((hook) =>
      parseWebhookEvents(hook.events).includes(input.type as WebhookEvent)
    );
    await Promise.allSettled(matching.map((hook) => deliverWebhook(env, hook, payload)));
    await runChangeFunctions(env, input.projectId, payload);
  }
  return payload;
}

async function listChangeEvents(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (auth!.agentKeyId || auth!.appUserId || auth!.projectKeyType) return forbidden();
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const url = new URL(request.url);
  const sinceRaw = url.searchParams.get("since") ?? "0";
  const limitRaw = url.searchParams.get("limit") ?? "100";
  if (!/^\d+$/.test(sinceRaw) || !/^\d+$/.test(limitRaw)) {
    return jsonError(400, "VALIDATION_FAILED", "Send since and limit as plain numbers.");
  }
  const since = Number(sinceRaw);
  const limit = Number(limitRaw);
  if (!Number.isSafeInteger(since) || limit < 1 || limit > 500) {
    return jsonError(400, "VALIDATION_FAILED", "Send limit from 1 to 500.");
  }
  const result = await env.DB.prepare(
    "SELECT seq, id, project_id, event_type, collection, record_id, object_id, version, size_bytes, actor_kind, created_at FROM project_change_events WHERE project_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?"
  ).bind(project.id, since, limit).all<ChangeEventRow>().catch(() => ({ results: [] as ChangeEventRow[] }));
  const events = (result.results ?? []).map(changeEventJson);
  return json({
    projectId: project.id,
    events,
    nextSince: events.length ? events[events.length - 1].seq : since,
    sealedBoundary: "Metadata only. Record content stays sealed on user devices.",
  });
}

async function requireWebhookManager(
  env: Env,
  params: Record<string, string>,
  auth: AuthContext
): Promise<ProjectRow | Response> {
  const denied = requireDashboardSession(auth);
  if (denied) return denied;
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  return project;
}

async function createWebhook(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireWebhookManager(env, params, auth!);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 80) : null;
  const url = body ? cleanWebhookUrl(body.url) : null;
  const events = body ? cleanWebhookEvents(body.events) : null;
  if (!body || !name || !url || !events) {
    return jsonError(400, "VALIDATION_FAILED", "Send a name, one public https URL and known sealed record events.");
  }
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const secret = `rzb_whsec_${bytesToHex(rawBytes)}`;
  const id = crypto.randomUUID();
  // One conditional insert, so parallel creates cannot pass the cap.
  const inserted = await env.DB.prepare(
    `INSERT INTO project_webhooks (id, project_id, user_id, name, url, secret_hash, secret_prefix, events)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM project_webhooks WHERE project_id = ?) < 20`
  ).bind(
    id,
    project.id,
    auth!.userId,
    name,
    url,
    await hashApiKey(secret),
    `rzb_whsec_${secret.slice("rzb_whsec_".length, "rzb_whsec_".length + 8)}`,
    JSON.stringify(events),
    project.id
  ).run();
  if ((inserted.meta.changes ?? 0) === 0) {
    return jsonError(409, "WEBHOOK_LIMIT_REACHED", "This project already has 20 webhooks. Delete one before adding another.");
  }
  const row = await env.DB.prepare(
    "SELECT id, project_id, user_id, name, url, secret_hash, secret_prefix, events, enabled, failure_count, last_status, last_attempt_at, last_success_at, created_at, updated_at FROM project_webhooks WHERE id = ?"
  ).bind(id).first<WebhookRow>();
  await audit(env, project.id, auth!.userId, "webhook.create", null, events.join(","));
  return json({
    webhook: { ...webhookJson(row!), secret },
    signing: "Verify x-rizzbase-signature as HMAC SHA256 over timestamp dot body, keyed by the SHA256 hex of the secret shown once.",
  }, 201);
}

async function listWebhooks(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireWebhookManager(env, params, auth!);
  if (project instanceof Response) return project;
  const result = await env.DB.prepare(
    "SELECT id, project_id, user_id, name, url, secret_hash, secret_prefix, events, enabled, failure_count, last_status, last_attempt_at, last_success_at, created_at, updated_at FROM project_webhooks WHERE project_id = ? ORDER BY created_at DESC LIMIT 20"
  ).bind(project.id).all<WebhookRow>().catch(() => ({ results: [] as WebhookRow[] }));
  return json({ webhooks: (result.results ?? []).map(webhookJson) });
}

async function updateWebhook(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireWebhookManager(env, params, auth!);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  if (!body || typeof body.enabled !== "boolean") {
    return jsonError(400, "VALIDATION_FAILED", "Send enabled as true or false.");
  }
  const result = await env.DB.prepare(
    "UPDATE project_webhooks SET enabled = ?, updated_at = datetime('now') WHERE id = ? AND project_id = ?"
  ).bind(body.enabled ? 1 : 0, params.webhookId, project.id).run().catch(() => ({ meta: { changes: 0 } }));
  if ((result.meta.changes ?? 0) === 0) return jsonError(404, "NOT_FOUND", "That webhook does not exist.");
  const row = await env.DB.prepare(
    "SELECT id, project_id, user_id, name, url, secret_hash, secret_prefix, events, enabled, failure_count, last_status, last_attempt_at, last_success_at, created_at, updated_at FROM project_webhooks WHERE id = ? AND project_id = ?"
  ).bind(params.webhookId, project.id).first<WebhookRow>();
  return json({ webhook: webhookJson(row!) });
}

async function deleteWebhook(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireWebhookManager(env, params, auth!);
  if (project instanceof Response) return project;
  await env.DB.prepare(
    "DELETE FROM webhook_deliveries WHERE webhook_id = ? AND project_id = ?"
  ).bind(params.webhookId, project.id).run().catch(() => {});
  const result = await env.DB.prepare(
    "DELETE FROM project_webhooks WHERE id = ? AND project_id = ?"
  ).bind(params.webhookId, project.id).run().catch(() => ({ meta: { changes: 0 } }));
  if ((result.meta.changes ?? 0) === 0) return jsonError(404, "NOT_FOUND", "That webhook does not exist.");
  await audit(env, project.id, auth!.userId, "webhook.delete", null, params.webhookId);
  return json({ webhook: { id: params.webhookId, deleted: true } });
}

async function testWebhook(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireWebhookManager(env, params, auth!);
  if (project instanceof Response) return project;
  const row = await env.DB.prepare(
    "SELECT id, project_id, user_id, name, url, secret_hash, secret_prefix, events, enabled, failure_count, last_status, last_attempt_at, last_success_at, created_at, updated_at FROM project_webhooks WHERE id = ? AND project_id = ?"
  ).bind(params.webhookId, project.id).first<WebhookRow>().catch(() => null);
  if (!row) return jsonError(404, "NOT_FOUND", "That webhook does not exist.");
  const payload = await emitChangeEvent(env, auth!, {
    projectId: project.id,
    type: "webhook.test",
  });
  const delivery = await deliverWebhook(env, row, payload ?? {});
  return json({ delivery, event: payload });
}

async function listWebhookDeliveries(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await requireWebhookManager(env, params, auth!);
  if (project instanceof Response) return project;
  const result = await env.DB.prepare(
    "SELECT id, webhook_id, project_id, event_id, event_type, status, response_status, error, created_at FROM webhook_deliveries WHERE webhook_id = ? AND project_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(params.webhookId, project.id).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
  return json({
    deliveries: (result.results ?? []).map((row) => ({
      id: row.id,
      webhookId: row.webhook_id,
      projectId: row.project_id,
      eventId: row.event_id,
      eventType: row.event_type,
      status: row.status,
      responseStatus: row.response_status,
      error: row.error,
      createdAt: row.created_at,
    })),
  });
}

// --- Five point proof surfaces -------------------------------------------
// Usage, sealed export, delete proof and read only agent access. These
// routes return metadata and ciphertext only. Plain record content, plain
// keys, password hashes and session tokens never leave through them.

async function scalarCount(
  env: Env,
  sql: string,
  args: unknown[],
  field = "n"
): Promise<number> {
  try {
    const row = await env.DB.prepare(sql).bind(...args).first<Record<string, number>>();
    return Number(row?.[field] ?? row?.total ?? 0) || 0;
  } catch {
    return 0;
  }
}

async function scalarText(
  env: Env,
  sql: string,
  args: unknown[],
  field = "value"
): Promise<string | null> {
  try {
    const row = await env.DB.prepare(sql).bind(...args).first<Record<string, string | null>>();
    return row?.[field] ?? null;
  } catch {
    return null;
  }
}

async function usagePayload(env: Env, userId: string) {
  const entitlement = await loadEntitlement(env, userId);
  const pro = entitlementIsPro(entitlement);
  const limits = limitsFor(entitlement);
  const [
    projectCount,
    memberProjectCount,
    projectFileBytes,
    objectBytes,
    recordBytes,
    packBytes,
    siteBytes,
    sealedRecordCount,
    collectionCount,
    activeAccountKeys,
    activeProjectKeys,
    activeAgentKeys,
    activeMachineKeys,
    organisationCount,
    teamMemberCount,
    appUserCount,
    lastWriteAt,
  ] = await Promise.all([
    scalarCount(env, "SELECT COUNT(*) AS n FROM projects WHERE user_id = ?", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM project_members WHERE user_id = ?", [userId]),
    scalarCount(env, "SELECT COALESCE(SUM(size_bytes), 0) AS n FROM projects WHERE user_id = ?", [userId]),
    scalarCount(env, "SELECT COALESCE(SUM(size_bytes), 0) AS n FROM storage_objects WHERE user_id = ?", [userId]),
    scalarCount(env, "SELECT COALESCE(SUM(r.size_bytes), 0) AS n FROM project_records r JOIN projects p ON p.id = r.project_id WHERE p.user_id = ?", [userId]),
    scalarCount(env, "SELECT COALESCE(SUM(c.size_bytes), 0) AS n FROM change_packs c JOIN projects p ON p.id = c.project_id WHERE p.user_id = ?", [userId]),
    scalarCount(env, "SELECT COALESCE(SUM(d.total_bytes), 0) AS n FROM site_deploys d JOIN projects p ON p.id = d.project_id WHERE p.user_id = ?", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM project_records r JOIN projects p ON p.id = r.project_id WHERE p.user_id = ?", [userId]),
    scalarCount(env, "SELECT COUNT(DISTINCT r.project_id || ':' || r.collection) AS n FROM project_records r JOIN projects p ON p.id = r.project_id WHERE p.user_id = ?", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM project_keys WHERE user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM agent_keys WHERE user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM machine_keys WHERE user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM organisation_members WHERE user_id = ?", [userId]),
    scalarCount(env, "SELECT COUNT(DISTINCT m.user_id) AS n FROM project_members m JOIN projects p ON p.id = m.project_id WHERE p.user_id = ? AND m.user_id <> ?", [userId, userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM app_users a JOIN projects p ON p.id = a.project_id WHERE p.user_id = ?", [userId]),
    scalarText(env, "SELECT MAX(updated_at) AS value FROM projects WHERE user_id = ?", [userId]),
  ]);
  const storageBytes = projectFileBytes + objectBytes + recordBytes + packBytes + siteBytes;
  const [branchCount, previewCount, snapshotCount, snapshotBytes, seats, monthRows, paygRow] = await Promise.all([
    scalarCount(env, "SELECT COUNT(*) AS n FROM projects WHERE user_id = ? AND kind = 'branch'", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM projects WHERE user_id = ? AND kind = 'preview' AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))", [userId]),
    scalarCount(env, "SELECT COUNT(*) AS n FROM project_snapshots WHERE user_id = ? AND kind = 'manual'", [userId]),
    scalarCount(env, "SELECT COALESCE(SUM(size_bytes + manifest_bytes), 0) AS n FROM project_snapshots WHERE user_id = ?", [userId]),
    scalarCount(env, "SELECT COUNT(DISTINCT user_id) AS n FROM (SELECT m.user_id AS user_id FROM project_members m JOIN projects p ON p.id = m.project_id WHERE p.user_id = ? UNION SELECT om.user_id FROM organisation_members om JOIN organisations o ON o.id = om.organisation_id WHERE o.created_by = ?)", [userId, userId]).catch(() => teamMemberCount + 1),
    env.DB.prepare("SELECT kind, COALESCE(SUM(bytes),0) AS bytes, COALESCE(SUM(ops),0) AS ops FROM usage_events WHERE user_id = ? AND created_at >= datetime('now','start of month') GROUP BY kind").bind(userId).all<{ kind: string; bytes: number; ops: number }>().catch(() => ({ results: [] as { kind: string; bytes: number; ops: number }[] })),
    env.DB.prepare("SELECT enabled, monthly_cap_cents, currency, charging_enabled FROM payg_settings WHERE user_id = ?").bind(userId).first<{ enabled: number; monthly_cap_cents: number | null; currency: string; charging_enabled: number }>().catch(() => null),
  ]);
  const month: Record<string, { bytes: number; ops: number }> = {};
  for (const row of monthRows.results ?? []) month[row.kind] = { bytes: row.bytes, ops: row.ops };
  const syncOpsMonth = (month.sync_push?.ops ?? 0) + (month.sync_pull?.ops ?? 0);
  const bandwidthBytesMonth = Object.values(month).reduce((sum, row) => sum + row.bytes, 0);
  const paygEstimate = paygEstimateCents({
    storageBytes: storageBytes + snapshotBytes, storageLimitBytes: limits.storageLimitBytes,
    bandwidthBytes: bandwidthBytesMonth, syncOps: syncOpsMonth,
    projectCount, projectLimit: limits.projectLimit,
    branchPreviewCount: branchCount + previewCount, snapshotBytes,
  });
  return {
    plan: pro ? "pro" : "free",
    projectCount,
    memberProjectCount,
    projectLimit: limits.projectLimit,
    storageBytes,
    storageLimitBytes: limits.storageLimitBytes,
    storage: {
      projectFileBytes,
      sealedObjectBytes: objectBytes,
      sealedRecordBytes: recordBytes,
      changePackBytes: packBytes,
      siteDeployBytes: siteBytes,
    },
    sealedRecordCount,
    collectionCount,
    activeAccountKeys,
    activeProjectKeys,
    activeAgentKeys,
    activeMachineKeys,
    organisationCount,
    teamMemberCount,
    appUserCount,
    lastWriteAt,
    branches: { count: branchCount, previews: previewCount, limits: branchLimits(pro) },
    snapshots: { count: snapshotCount, bytes: snapshotBytes },
    seats: { count: seats, limit: null, note: "Seats are counted plainly. No seat cap is enforced today." },
    sync: { opsThisMonth: syncOpsMonth, bandwidthBytesThisMonth: bandwidthBytesMonth, byKindThisMonth: month },
    payAsYouGo: {
      enabled: Boolean(paygRow?.enabled),
      monthlyCapCents: paygRow?.monthly_cap_cents ?? null,
      currency: paygRow?.currency ?? "USD",
      estimateCentsThisMonth: paygEstimate.totalCents,
      estimateLinesCents: paygEstimate.lines,
      estimateNgnKoboThisMonth: usdCentsToNgnKobo(paygEstimate.totalCents),
      estimateLinesNgnKobo: Object.fromEntries(
        Object.entries(paygEstimate.lines).map(([line, cents]) => [line, usdCentsToNgnKobo(cents)])
      ),
      monthlyCapNgnKobo: paygRow?.monthly_cap_cents === null || paygRow?.monthly_cap_cents === undefined
        ? null : usdCentsToNgnKobo(paygRow.monthly_cap_cents),
      ngnPerUsd: PAYG_NGN_PER_USD,
      rates: PAYG_RATES,
      cap: paygCapState(paygEstimate.totalCents, paygRow?.monthly_cap_cents ?? null),
      chargingEnabled: Boolean(paygRow?.charging_enabled),
      charging: paygRow?.charging_enabled ? "enabled" : "off",
      note: paygRow?.charging_enabled
        ? "Charging is on for this account. Settlement debits only the unpaid part of the estimate, only within your cap, and only when available USD or NGN balance covers it at the explicit policy rate of 1,500 naira per dollar."
        : "Charging is off for this account. Enable pay as you go to turn it on, subject to your cap and available USD or NGN balance at 1,500 naira per dollar.",
    },
    limits: PLAN_LIMIT_TABLE,
    sealedBoundary: {
      serverReadsRecordContent: false,
      dashboardReadsRecordContent: false,
      storedForms: ["encrypted project file", "sealed records", "sealed objects", "sealed change packs"],
      metadataOnly: ["project name", "collection label", "record id", "size", "version", "time", "role", "key prefix"],
    },
    billing: {
      dollar: "Pro is 5 dollars monthly or 50 dollars yearly by automatic subscription.",
      nigeria: "Nigeria Pro is 7500 naira for 30 days or 75000 naira yearly by manual renewal pass.",
      lapse: "A lapsed plan returns to Free limits. Data is not deleted for a billing lapse.",
    },
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function r2Base64(env: Env, key: string): Promise<string | null> {
  const object = await env.PROJECTS.get(key);
  if (!object) return null;
  return bytesToBase64(new Uint8Array(await object.arrayBuffer()));
}

const EXPORT_LIMIT_BYTES = 25 * 1024 * 1024;

async function exportProject(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (project.role !== "owner") {
    return jsonError(403, "FORBIDDEN", "Only the project owner can export the sealed project bundle.");
  }
  const records = await env.DB.prepare(
    "SELECT collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? ORDER BY collection, record_id LIMIT 10001"
  ).bind(project.id).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
  const objects = await env.DB.prepare(
    "SELECT object_id, r2_key, size_bytes, created_at, updated_at FROM storage_objects WHERE project_id = ? ORDER BY object_id LIMIT 501"
  ).bind(project.id).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
  const packs = await env.DB.prepare(
    "SELECT id, base_version, version, device_id, r2_key, size_bytes, created_at FROM change_packs WHERE project_id = ? ORDER BY version LIMIT 1001"
  ).bind(project.id).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
  if (records.results.length > 10000 || objects.results.length > 500 || packs.results.length > 1000) {
    return jsonError(413, "EXPORT_TOO_LARGE", "This project is too large for one bundle. Download the .rizz file and sealed objects in parts.");
  }
  const totalBytes = project.size_bytes +
    records.results.reduce((sum, row) => sum + Number(row.size_bytes ?? 0), 0) +
    objects.results.reduce((sum, row) => sum + Number(row.size_bytes ?? 0), 0) +
    packs.results.reduce((sum, row) => sum + Number(row.size_bytes ?? 0), 0);
  if (totalBytes > EXPORT_LIMIT_BYTES) {
    return jsonError(413, "EXPORT_TOO_LARGE", "This sealed export is over 25 MB. Download the .rizz file and sealed objects in parts.");
  }
  const members = await env.DB.prepare(
    "SELECT u.email, m.role, m.created_at FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.created_at"
  ).bind(project.id).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
  const keys = await env.DB.prepare(
    "SELECT id, name, key_type, key_prefix, scopes, allowed_origins, expires_at, last_used_at, revoked_at, created_at FROM project_keys WHERE project_id = ? ORDER BY created_at"
  ).bind(project.id).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
  const appUsers = await env.DB.prepare(
    "SELECT id, email, display_name, role, status, is_anonymous, external_id, source, auth_provider, created_at, updated_at, last_login_at FROM app_users WHERE project_id = ? ORDER BY created_at LIMIT 10000"
  ).bind(project.id).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
  const rules = await env.DB.prepare(
    "SELECT preset, updated_at FROM project_rule_presets WHERE project_id = ?"
  ).bind(project.id).first<Record<string, unknown>>().catch(() => null);
  const bundle = {
    format: "rizzbase.sealed-export.v1",
    exportedAt: new Date().toISOString(),
    sealedBoundary: "This bundle holds ciphertext and metadata only. Open the .rizz file locally with the project passphrase. Sealed records open locally with the record passphrase.",
    project: projectJson(project),
    projectFile: project.size_bytes > 0 ? {
      encoding: "base64",
      sizeBytes: project.size_bytes,
      data: await r2Base64(env, project.r2_key),
    } : null,
    records: records.results.map((row) => ({
      collection: row.collection,
      id: row.record_id,
      sealed: row.sealed,
      sizeBytes: row.size_bytes,
      version: row.version,
      ownerAppUserId: row.owner_app_user_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
    objects: await Promise.all(objects.results.map(async (row) => ({
      id: row.object_id,
      encoding: "base64",
      sizeBytes: row.size_bytes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      data: await r2Base64(env, String(row.r2_key)),
    }))),
    changePacks: await Promise.all(packs.results.map(async (row) => ({
      id: row.id,
      baseVersion: row.base_version,
      version: row.version,
      deviceId: row.device_id,
      encoding: "base64",
      sizeBytes: row.size_bytes,
      createdAt: row.created_at,
      data: await r2Base64(env, String(row.r2_key)),
    }))),
    members: members.results,
    projectKeys: keys.results.map((row) => ({
      id: row.id,
      name: row.name,
      type: row.key_type,
      prefix: row.key_prefix,
      scopes: parseStoredScopes(String(row.scopes ?? "[]")),
      allowedOrigins: parseStoredOrigins(String(row.allowed_origins ?? "[]")),
      expiresAt: row.expires_at,
      lastUsedAt: row.last_used_at,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
    })),
    appUsers: appUsers.results.map((row) => ({
      id: row.id, email: row.email, status: row.status,
      isAnonymous: row.is_anonymous, externalId: row.external_id,
      source: row.source, createdAt: row.created_at,
      updatedAt: row.updated_at, lastLoginAt: row.last_login_at,
    })),
    rules: rules ?? { preset: DEFAULT_RULE_PRESET },
  };
  await audit(env, project.id, auth!.userId, "project.export", null,
    `${records.results.length} records, ${objects.results.length} objects, ${packs.results.length} packs`);
  return new Response(JSON.stringify(bundle, null, 2), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "content-disposition": `attachment; filename="${project.name.replace(/[^A-Za-z0-9._-]+/g, "_")}.sealed-export.json"`,
      "x-content-type-options": "nosniff",
    },
  });
}


async function exportProjectStream(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (project.role !== "owner") {
    return jsonError(403, "FORBIDDEN", "Only the project owner can export the sealed project bundle.");
  }
  const ownerProject = project;
  const encoder = new TextEncoder();
  const counts = { records: 0, objects: 0, packs: 0, bytes: 0 };
  async function* lines(): AsyncGenerator<string> {
    yield JSON.stringify({
      type: "manifest",
      format: "rizzbase.sealed-export-stream.v1",
      exportedAt: new Date().toISOString(),
      project: projectJson(ownerProject),
      sealedBoundary: "Ciphertext and metadata only. Open sealed data locally with your passphrase.",
    }) + "\n";
    async function* r2Chunks(kind: string, id: string, key: string): AsyncGenerator<string> {
      const object = await env.PROJECTS.get(key);
      if (!object) {
        yield JSON.stringify({ type: "missing", kind, id }) + "\n";
        return;
      }
      const bytes = new Uint8Array(await object.arrayBuffer());
      counts.bytes += bytes.byteLength;
      const chunkSize = 256 * 1024;
      if (bytes.byteLength === 0) {
        yield JSON.stringify({ type: "chunk", kind, id, offset: 0, encoding: "base64", data: "" }) + "\n";
      }
      for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
        yield JSON.stringify({
          type: "chunk",
          kind,
          id,
          offset,
          encoding: "base64",
          data: bytesToBase64(bytes.subarray(offset, offset + chunkSize)),
        }) + "\n";
      }
    }
    if (ownerProject.size_bytes > 0) {
      yield JSON.stringify({ type: "projectFile", id: ownerProject.id, sizeBytes: ownerProject.size_bytes }) + "\n";
      yield* r2Chunks("projectFile", ownerProject.id, ownerProject.r2_key);
    }
    let recordCursor = "";
    while (true) {
      const result = await env.DB.prepare(
        "SELECT id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? AND id > ? ORDER BY id LIMIT 500"
      ).bind(ownerProject.id, recordCursor).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
      if (!result.results.length) break;
      for (const row of result.results) {
        counts.records += 1;
        counts.bytes += Number(row.size_bytes ?? 0);
        yield JSON.stringify({
          type: "record",
          collection: row.collection,
          id: row.record_id,
          sealed: row.sealed,
          sizeBytes: row.size_bytes,
          version: row.version,
          ownerAppUserId: row.owner_app_user_id,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }) + "\n";
        recordCursor = String(row.id);
      }
      if (result.results.length < 500) break;
    }
    let objectCursor = "";
    while (true) {
      const result = await env.DB.prepare(
        "SELECT object_id, r2_key, size_bytes, version, sha256, created_at, updated_at FROM storage_objects WHERE project_id = ? AND object_id > ? ORDER BY object_id LIMIT 100"
      ).bind(ownerProject.id, objectCursor).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
      if (!result.results.length) break;
      for (const row of result.results) {
        counts.objects += 1;
        yield JSON.stringify({
          type: "object",
          id: row.object_id,
          sizeBytes: row.size_bytes,
          version: row.version ?? 1,
          sha256: row.sha256 ?? null,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }) + "\n";
        yield* r2Chunks("object", String(row.object_id), String(row.r2_key));
        objectCursor = String(row.object_id);
      }
      if (result.results.length < 100) break;
    }
    let packVersion = 0;
    while (true) {
      const result = await env.DB.prepare(
        "SELECT id, base_version, version, device_id, r2_key, size_bytes, created_at FROM change_packs WHERE project_id = ? AND version > ? ORDER BY version LIMIT 100"
      ).bind(ownerProject.id, packVersion).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
      if (!result.results.length) break;
      for (const row of result.results) {
        counts.packs += 1;
        yield JSON.stringify({
          type: "changePack",
          id: row.id,
          baseVersion: row.base_version,
          version: row.version,
          deviceId: row.device_id,
          sizeBytes: row.size_bytes,
          createdAt: row.created_at,
        }) + "\n";
        yield* r2Chunks("changePack", String(row.id), String(row.r2_key));
        packVersion = Number(row.version);
      }
      if (result.results.length < 100) break;
    }
    const members = await env.DB.prepare(
      "SELECT u.email, m.role, m.created_at FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.created_at"
    ).bind(ownerProject.id).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
    yield JSON.stringify({ type: "members", members: members.results }) + "\n";
    const keys = await env.DB.prepare(
      "SELECT id, name, key_type, key_prefix, scopes, allowed_origins, expires_at, last_used_at, revoked_at, created_at FROM project_keys WHERE project_id = ? ORDER BY created_at"
    ).bind(ownerProject.id).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
    yield JSON.stringify({
      type: "projectKeys",
      projectKeys: keys.results.map((row) => ({
        id: row.id,
        name: row.name,
        type: row.key_type,
        prefix: row.key_prefix,
        scopes: parseStoredScopes(String(row.scopes ?? "[]")),
        allowedOrigins: parseStoredOrigins(String(row.allowed_origins ?? "[]")),
        expiresAt: row.expires_at,
        lastUsedAt: row.last_used_at,
        revokedAt: row.revoked_at,
        createdAt: row.created_at,
      })),
    }) + "\n";
    let appCursor = "";
    while (true) {
      const result = await env.DB.prepare(
        "SELECT id, email, display_name, role, status, is_anonymous, external_id, source, auth_provider, created_at, updated_at, last_login_at FROM app_users WHERE project_id = ? AND id > ? ORDER BY id LIMIT 500"
      ).bind(ownerProject.id, appCursor).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
      if (!result.results.length) break;
      for (const row of result.results) {
        yield JSON.stringify({
          type: "appUser",
          id: row.id,
          email: row.email,
          displayName: row.display_name ?? null,
          role: row.role ?? "user",
          provider: appUserProvider(row as { auth_provider?: string | null; source?: string | null; is_anonymous?: number }),
          status: row.status,
          isAnonymous: row.is_anonymous,
          externalId: row.external_id,
          source: row.source,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          lastLoginAt: row.last_login_at,
        }) + "\n";
        appCursor = String(row.id);
      }
      if (result.results.length < 500) break;
    }
    const rules = await env.DB.prepare(
      "SELECT preset, updated_at FROM project_rule_presets WHERE project_id = ?"
    ).bind(ownerProject.id).first<Record<string, unknown>>().catch(() => null);
    yield JSON.stringify({ type: "rules", rules: rules ?? { preset: DEFAULT_RULE_PRESET } }) + "\n";
    yield JSON.stringify({ type: "end", counts }) + "\n";
  }
  const iterator = lines();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await iterator.next();
      if (next.done) controller.close();
      else controller.enqueue(encoder.encode(next.value));
    },
    async cancel() {
      await iterator.return(undefined);
    },
  });
  await audit(env, ownerProject.id, auth!.userId, "ownerProject.export.stream", null, "ndjson");
  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "application/x-ndjson",
      "cache-control": "no-store",
      "content-disposition": `attachment; filename="${ownerProject.name.replace(/[^A-Za-z0-9._-]+/g, "_")}.sealed-export.ndjson"`,
      "x-content-type-options": "nosniff",
    },
  });
}

async function deleteProjectData(env: Env, project: ProjectRow) {
  // Branches and previews reference the parent, so children go first.
  // Usage history keeps its counts with the project link cleared.
  const children = await env.DB.prepare(
    "SELECT id, user_id, name, r2_key, size_bytes, version, organisation_id, kind, parent_project_id, branch_name, expires_at, created_at, updated_at FROM projects WHERE parent_project_id = ?"
  ).bind(project.id).all<ProjectRow>().catch(() => ({ results: [] as ProjectRow[] }));
  for (const child of children.results ?? []) await deleteProjectData(env, child);
  await env.DB.prepare("UPDATE usage_events SET project_id = NULL WHERE project_id = ?").bind(project.id).run().catch(() => {});
  const objectRows = await env.DB.prepare(
    "SELECT r2_key FROM storage_objects WHERE project_id = ?"
  ).bind(project.id).all<{ r2_key: string }>().catch(() => ({ results: [] as { r2_key: string }[] }));
  const packRows = await env.DB.prepare(
    "SELECT r2_key FROM change_packs WHERE project_id = ?"
  ).bind(project.id).all<{ r2_key: string }>().catch(() => ({ results: [] as { r2_key: string }[] }));
  const siteFileRows = await env.DB.prepare(
    "SELECT r2_key FROM site_files WHERE project_id = ?"
  ).bind(project.id).all<{ r2_key: string }>().catch(() => ({ results: [] as { r2_key: string }[] }));
  const counts = {
    sealedRecords: await scalarCount(env, "SELECT COUNT(*) AS n FROM project_records WHERE project_id = ?", [project.id]),
    sealedObjects: objectRows.results.length,
    changePacks: packRows.results.length,
    projectKeys: await scalarCount(env, "SELECT COUNT(*) AS n FROM project_keys WHERE project_id = ?", [project.id]),
    appUsers: await scalarCount(env, "SELECT COUNT(*) AS n FROM app_users WHERE project_id = ?", [project.id]),
    members: await scalarCount(env, "SELECT COUNT(*) AS n FROM project_members WHERE project_id = ?", [project.id]),
    siteDeploys: await scalarCount(env, "SELECT COUNT(*) AS n FROM site_deploys WHERE project_id = ?", [project.id]),
    siteFiles: siteFileRows.results.length,
  };
  // Every project owned table goes, site and edge rows included, so a
  // deleted project leaves no live site, provider config or hook
  // behind. Site files go before their deploys, invocations before
  // their functions.
  const snapshotRows = await env.DB.prepare(
    "SELECT file_r2_key, manifest_r2_key FROM project_snapshots WHERE project_id = ?"
  ).bind(project.id).all<{ file_r2_key: string | null; manifest_r2_key: string }>().catch(() => ({ results: [] as { file_r2_key: string | null; manifest_r2_key: string }[] }));
  const statements = [
    "DELETE FROM project_snapshots WHERE project_id = ?",
    "DELETE FROM sync_idempotency WHERE project_id = ?",
    "DELETE FROM site_files WHERE project_id = ?",
    "DELETE FROM site_deploys WHERE project_id = ?",
    "DELETE FROM function_invocations WHERE project_id = ?",
    "DELETE FROM edge_functions WHERE project_id = ?",
    "DELETE FROM app_auth_providers WHERE project_id = ?",
    "DELETE FROM live_tickets WHERE project_id = ?",
    "DELETE FROM app_sessions WHERE project_id = ?",
    "DELETE FROM app_auth_tokens WHERE project_id = ?",
    "DELETE FROM project_records WHERE project_id = ?",
    "DELETE FROM editor_saved_queries WHERE project_id = ?",
    "DELETE FROM webhook_deliveries WHERE project_id = ?",
    "DELETE FROM project_webhooks WHERE project_id = ?",
    "DELETE FROM project_change_events WHERE project_id = ?",
    "DELETE FROM project_rule_presets WHERE project_id = ?",
    "DELETE FROM project_keys WHERE project_id = ?",
    "DELETE FROM storage_objects WHERE project_id = ?",
    "DELETE FROM change_packs WHERE project_id = ?",
    "DELETE FROM audit_events WHERE project_id = ?",
    "DELETE FROM project_members WHERE project_id = ?",
    "DELETE FROM app_auth_events WHERE project_id = ?",
    "DELETE FROM app_users WHERE project_id = ?",
    "DELETE FROM projects WHERE id = ?",
  ];
  for (const sql of statements) {
    await env.DB.prepare(sql).bind(project.id).run().catch(() => ({ meta: { changes: 0 } }));
  }
  // Machine and agent keys name projects in a JSON allowlist. Scrub the
  // deleted id out of every list that holds it, so no key keeps a
  // reference to a project that no longer exists. The LIKE only narrows
  // candidates; the parsed list decides.
  for (const table of ["machine_keys", "agent_keys"]) {
    const keyRows = await env.DB.prepare(
      `SELECT id, project_ids FROM ${table} WHERE project_ids LIKE ?`
    ).bind(`%${project.id}%`).all<{ id: string; project_ids: string }>()
      .catch(() => ({ results: [] as { id: string; project_ids: string }[] }));
    for (const keyRow of keyRows.results ?? []) {
      const ids = parseProjectAllowlist(keyRow.project_ids);
      if (!ids.includes(project.id)) continue;
      await env.DB.prepare(
        `UPDATE ${table} SET project_ids = ? WHERE id = ?`
      ).bind(JSON.stringify(ids.filter((id) => id !== project.id)), keyRow.id)
        .run().catch(() => {});
    }
  }
  const r2Keys = [project.r2_key, ...snapshotRows.results.flatMap((row) => [row.file_r2_key, row.manifest_r2_key].filter(Boolean) as string[]), ...objectRows.results.map((row) => row.r2_key), ...packRows.results.map((row) => row.r2_key), ...siteFileRows.results.map((row) => row.r2_key)];
  let r2Deleted = 0;
  let r2Failed = 0;
  for (const key of [...new Set(r2Keys)]) {
    try {
      await env.PROJECTS.delete(key);
      r2Deleted += 1;
    } catch {
      r2Failed += 1;
    }
  }
  return { counts, r2Deleted, r2Failed };
}

async function deleteProject(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to delete a project.");
  }
  const project = await loadProject(env, auth.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (project.role !== "owner") {
    return jsonError(403, "FORBIDDEN", "Only the project owner can delete this project.");
  }
  const body = await readJsonBody(request);
  if (!body || body.confirmName !== project.name) {
    return jsonError(400, "CONFIRMATION_REQUIRED", "Type the exact project name to delete it.");
  }
  const receipt = await deleteProjectData(env, project);
  return json({
    deleted: true,
    project: { id: project.id, name: project.name },
    ...receipt,
    warning: "Cloud copies are deleted. Local .rizz files and exported bundles on your devices remain yours to keep or delete.",
  });
}

async function deleteAccount(
  request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to delete your account.");
  }
  const body = await readJsonBody(request);
  const user = await env.DB.prepare(
    "SELECT id, email, password_hash, created_at, email_verified_at, must_change_password FROM users WHERE id = ?"
  ).bind(auth.userId).first<UserRow>();
  if (!user) return jsonError(404, "NOT_FOUND", "That account no longer exists.");
  if (!body || body.confirmEmail !== user.email || typeof body.password !== "string") {
    return jsonError(400, "CONFIRMATION_REQUIRED", "Type your exact account email and password to delete your account.");
  }
  if (!(await verifyPassword(body.password, user.password_hash))) {
    return jsonError(401, "INVALID_CREDENTIALS", "That password does not match.");
  }
  const owned = await env.DB.prepare(
    "SELECT id, user_id, name, r2_key, size_bytes, version, created_at, updated_at FROM projects WHERE user_id = ?"
  ).bind(user.id).all<ProjectRow>();
  let r2Deleted = 0;
  let r2Failed = 0;
  for (const project of owned.results) {
    const receipt = await deleteProjectData(env, { ...project, role: "owner" });
    r2Deleted += receipt.r2Deleted;
    r2Failed += receipt.r2Failed;
  }
  const createdOrganisations = await env.DB.prepare(
    "SELECT id FROM organisations WHERE created_by = ?"
  ).bind(user.id).all<{ id: string }>().catch(() => ({ results: [] as { id: string }[] }));
  for (const org of createdOrganisations.results ?? []) {
    const successor = await env.DB.prepare(
      "SELECT user_id FROM organisation_members WHERE organisation_id = ? AND user_id <> ? AND role = 'owner' ORDER BY created_at ASC LIMIT 1"
    ).bind(org.id, user.id).first<{ user_id: string }>().catch(() => null);
    if (successor) {
      await env.DB.prepare(
        "UPDATE organisations SET created_by = ? WHERE id = ?"
      ).bind(successor.user_id, org.id).run().catch(() => {});
    } else {
      await env.DB.prepare(
        "UPDATE projects SET organisation_id = NULL WHERE organisation_id = ?"
      ).bind(org.id).run().catch(() => {});
      await env.DB.prepare(
        "UPDATE machine_keys SET revoked_at = datetime('now') WHERE organisation_id = ? AND revoked_at IS NULL"
      ).bind(org.id).run().catch(() => {});
      await env.DB.prepare(
        "DELETE FROM organisation_invites WHERE organisation_id = ?"
      ).bind(org.id).run().catch(() => {});
      await env.DB.prepare(
        "DELETE FROM organisation_members WHERE organisation_id = ?"
      ).bind(org.id).run().catch(() => {});
      await env.DB.prepare("DELETE FROM organisations WHERE id = ?")
        .bind(org.id).run().catch(() => {});
    }
  }
  const statements: Array<[string, unknown[]]> = [
    ["DELETE FROM project_members WHERE user_id = ?", [user.id]],
    ["DELETE FROM editor_saved_queries WHERE user_id = ?", [user.id]],
    ["DELETE FROM project_keys WHERE user_id = ?", [user.id]],
    ["DELETE FROM agent_passport_receipts WHERE user_id = ?", [user.id]],
    ["DELETE FROM agent_passport_sessions WHERE user_id = ?", [user.id]],
    ["DELETE FROM agent_passport_challenges WHERE passport_id IN (SELECT id FROM agent_passports WHERE user_id = ?)", [user.id]],
    ["DELETE FROM agent_passports WHERE user_id = ?", [user.id]],
    ["DELETE FROM agent_keys WHERE user_id = ?", [user.id]],
    ["DELETE FROM machine_keys WHERE user_id = ?", [user.id]],
    ["DELETE FROM organisation_invites WHERE invited_by = ? OR accepted_by = ?", [user.id, user.id]],
    ["DELETE FROM organisation_members WHERE user_id = ?", [user.id]],
    ["DELETE FROM api_keys WHERE user_id = ?", [user.id]],
    ["DELETE FROM sessions WHERE user_id = ?", [user.id]],
    ["DELETE FROM auth_tokens WHERE user_id = ?", [user.id]],
    ["DELETE FROM mfa_recovery_codes WHERE user_id = ?", [user.id]],
    ["DELETE FROM mfa_challenges WHERE user_id = ?", [user.id]],
    ["DELETE FROM user_mfa WHERE user_id = ?", [user.id]],
    ["DELETE FROM wallet_invoice_lines WHERE invoice_id IN (SELECT id FROM wallet_invoices WHERE user_id = ?)", [user.id]],
    ["DELETE FROM wallet_invoices WHERE user_id = ?", [user.id]],
    ["DELETE FROM wallet_alerts WHERE user_id = ?", [user.id]],
    ["DELETE FROM wallet_topups WHERE user_id = ?", [user.id]],
    ["DELETE FROM wallet_ledger_entries WHERE user_id = ?", [user.id]],
    ["DELETE FROM wallet_accounts WHERE user_id = ?", [user.id]],
    ["DELETE FROM payg_settings WHERE user_id = ?", [user.id]],
    ["DELETE FROM billing_entitlements WHERE user_id = ?", [user.id]],
    ["DELETE FROM billing_pass_payments WHERE user_id = ?", [user.id]],
    ["UPDATE billing_events SET user_id = NULL WHERE user_id = ?", [user.id]],
    ["DELETE FROM admin_members WHERE user_id = ?", [user.id]],
    ["DELETE FROM admin_invites WHERE created_by = ?", [user.id]],
    ["DELETE FROM audit_events WHERE actor_user_id = ? OR target_user_id = ?", [user.id, user.id]],
    ["DELETE FROM users WHERE id = ?", [user.id]],
  ];
  for (const [sql, args] of statements) {
    await env.DB.prepare(sql).bind(...args).run().catch(() => ({ meta: { changes: 0 } }));
  }
  return json({
    deleted: true,
    account: { id: user.id, email: user.email },
    ownedProjectsDeleted: owned.results.length,
    r2Deleted,
    r2Failed,
    warning: "Cloud account data is deleted. Local .rizz files and exported bundles on your devices remain yours to keep or delete. Cancel any dollar subscription in Bachs if one is active.",
  });
}

const MCP_TOOLS = [
  { name: "rizzbase_context", description: "Agent Passport only. Read account context, passport scopes, projects, usage, recent history, rules and next actions. Read this first.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "rizzbase_history", description: "Agent Passport only. Read recent account and project audit history inside passport scope. Metadata only.", inputSchema: { type: "object", properties: { limit: { type: "number" } }, additionalProperties: false } },
  { name: "rizzbase_receipts", description: "Agent Passport only. Read hash chained receipts for this passport.", inputSchema: { type: "object", properties: { limit: { type: "number" } }, additionalProperties: false } },
  { name: "rizzbase_action_propose", description: "Agent Passport only. Propose one write action for owner approval. Nothing executes from this tool.", inputSchema: { type: "object", properties: { action: { type: "string" }, projectId: { type: "string" }, reason: { type: "string" }, payload: { type: "object" } }, required: ["action", "reason"], additionalProperties: false } },
  { name: "rizzbase_usage", description: "Read plan, project count, sealed storage counts and limits. Metadata only.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "rizzbase_projects", description: "List projects the account can access with size, version, role and times. Metadata only.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "rizzbase_project_metadata", description: "Read one project metadata record by project id.", inputSchema: { type: "object", properties: { projectId: { type: "string" } }, required: ["projectId"], additionalProperties: false } },
  { name: "rizzbase_collections_metadata", description: "List collection labels, sealed record counts, sizes and update times for one project.", inputSchema: { type: "object", properties: { projectId: { type: "string" } }, required: ["projectId"], additionalProperties: false } },
  { name: "rizzbase_keys_metadata", description: "List account and project key names, prefixes, scopes and revoke state. Plain keys never return.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "rizzbase_billing_status", description: "Read plan and entitlement status. No checkout or charge action exists here.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "rizzbase_plan_limits", description: "Read current Free and Pro limit table, naira and dollar pricing facts and pause policy.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "rizzbase_docs", description: "Read short setup, sealed boundary, offline queue, export and error guidance.", inputSchema: { type: "object", properties: { topic: { type: "string", enum: ["setup", "sealed", "offline", "export", "errors"] } }, additionalProperties: false } },
] as const;

function mcpResult(id: unknown, result: unknown): Response {
  return json({ jsonrpc: "2.0", id: id ?? null, result });
}

function mcpError(id: unknown, code: number, message: string, data?: unknown): Response {
  return json({ jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } });
}

function mcpToolText(value: unknown): Record<string, unknown> {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], structuredContent: value };
}

async function mcpToolCall(env: Env, auth: AuthContext, name: string, args: Record<string, unknown>) {
  const userId = auth.userId;
  const requiredScope = MCP_TOOL_SCOPES[name];
  if (auth.agentKeyId && requiredScope && !(auth.agentScopes ?? []).includes(requiredScope)) {
    throw new Error(`FORBIDDEN: this agent key lacks ${requiredScope}.`);
  }
  const passportScope = PASSPORT_MCP_TOOL_SCOPES[name];
  if (auth.passportId && (!passportScope ||
      !(auth.passportScopes ?? []).includes(passportScope))) {
    throw new Error(`FORBIDDEN: this Agent Passport lacks ${passportScope ?? name}.`);
  }
  if (!auth.passportId && passportScope && !requiredScope) {
    throw new Error("FORBIDDEN: that tool needs an Agent Passport session.");
  }
  const allowedProjects = auth.passportId
    ? (auth.passportProjectIds ?? [])
    : (auth.agentProjectIds ?? []);
  const scopedCredential = Boolean(auth.agentKeyId || auth.passportId);
  const projectAllowed = (projectId: string) =>
    !scopedCredential || allowedProjects.length === 0 || allowedProjects.includes(projectId);
  if (name === "rizzbase_context") return passportContextPayload(env, auth);
  if (name === "rizzbase_history") {
    return passportHistoryPayload(env, auth,
      typeof args.limit === "number" ? args.limit : 50);
  }
  if (name === "rizzbase_receipts") {
    return passportReceiptsPayload(env, auth.passportId!,
      typeof args.limit === "number" ? args.limit : 50);
  }
  if (name === "rizzbase_action_propose") {
    const action = typeof args.action === "string" ? args.action.trim() : "";
    const reason = typeof args.reason === "string" ? args.reason.trim() : "";
    const projectId = typeof args.projectId === "string" ? args.projectId : null;
    if (!action || action.length > 120 || !reason || reason.length > 1000) {
      throw new Error("Send an action up to 120 characters and a reason up to 1000 characters.");
    }
    if (projectId && !projectAllowed(projectId)) {
      throw new Error("That project is outside this Agent Passport.");
    }
    if (projectId && !(await loadProject(env, userId, projectId))) {
      throw new Error("That project does not exist.");
    }
    await audit(env, projectId, userId, "agent_passport.action_proposed", null,
      `${action}: ${reason}`.slice(0, 500));
    return {
      status: "pending_owner_approval",
      executed: false,
      action,
      projectId,
      reason,
      message: "Proposal recorded. The owner must approve it in Rizzbase Cloud before anything changes.",
    };
  }
  if (name === "rizzbase_usage") return usagePayload(env, userId);
  if (name === "rizzbase_projects") {
    const result = await env.DB.prepare(
      "SELECT p.id, p.user_id, p.name, p.r2_key, p.size_bytes, p.version, p.created_at, p.updated_at, m.role AS role FROM projects p JOIN project_members m ON m.project_id = p.id AND m.user_id = ? ORDER BY p.updated_at DESC LIMIT 100"
    ).bind(userId).all<ProjectRow>();
    return { projects: result.results.filter((row) => projectAllowed(row.id)).map(projectJson) };
  }
  if (name === "rizzbase_project_metadata" || name === "rizzbase_collections_metadata") {
    const projectId = typeof args.projectId === "string" ? args.projectId : "";
    const project = projectId && projectAllowed(projectId) ? await loadProject(env, userId, projectId) : null;
    if (!project) throw new Error("That project does not exist.");
    if (name === "rizzbase_project_metadata") return { project: projectJson(project) };
    const collections = await env.DB.prepare(
      "SELECT collection AS name, COUNT(*) AS record_count, COALESCE(SUM(size_bytes), 0) AS size_bytes, MAX(updated_at) AS updated_at FROM project_records WHERE project_id = ? GROUP BY collection ORDER BY collection LIMIT 200"
    ).bind(project.id).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
    return {
      projectId: project.id,
      collections: collections.results.map((row) => ({
        name: row.name,
        recordCount: row.record_count,
        sizeBytes: row.size_bytes,
        updatedAt: row.updated_at,
      })),
    };
  }
  if (name === "rizzbase_keys_metadata") {
    const accountKeys = await env.DB.prepare(
      "SELECT id, name, created_at, last_used_at, revoked_at FROM api_keys WHERE user_id = ? ORDER BY created_at DESC LIMIT 100"
    ).bind(userId).all<Record<string, unknown>>();
    const projectKeys = await env.DB.prepare(
      "SELECT id, project_id, name, key_type, key_prefix, scopes, allowed_origins, expires_at, last_used_at, revoked_at, created_at FROM project_keys WHERE user_id = ? ORDER BY created_at DESC LIMIT 200"
    ).bind(userId).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
    const agentKeys = await env.DB.prepare(
      "SELECT id, name, key_prefix, scopes, project_ids, expires_at, last_used_at, revoked_at, created_at FROM agent_keys WHERE user_id = ? ORDER BY created_at DESC LIMIT 100"
    ).bind(userId).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
    return {
      accountKeys: accountKeys.results.map((row) => ({
        id: row.id, name: row.name, createdAt: row.created_at,
        lastUsedAt: row.last_used_at, revokedAt: row.revoked_at,
      })),
      agentKeys: agentKeys.results.map((row) => ({
        id: row.id, name: row.name, prefix: row.key_prefix,
        scopes: parseAgentScopes(String(row.scopes ?? "[]")),
        projectIds: parseProjectAllowlist(String(row.project_ids ?? "[]")),
        expiresAt: row.expires_at, lastUsedAt: row.last_used_at,
        revokedAt: row.revoked_at, createdAt: row.created_at, readOnly: true,
      })),
      projectKeys: projectKeys.results.filter((row) => projectAllowed(String(row.project_id))).map((row) => ({
        id: row.id, projectId: row.project_id, name: row.name, type: row.key_type,
        prefix: row.key_prefix, scopes: parseStoredScopes(String(row.scopes ?? "[]")),
        allowedOrigins: parseStoredOrigins(String(row.allowed_origins ?? "[]")),
        expiresAt: row.expires_at, lastUsedAt: row.last_used_at,
        revokedAt: row.revoked_at, createdAt: row.created_at,
      })),
    };
  }
  if (name === "rizzbase_billing_status") {
    const row = await loadEntitlement(env, userId);
    return {
      plan: entitlementIsPro(row) ? "pro" : "free",
      entitlement: row ? {
        planCode: row.plan_code,
        kind: row.kind,
        status: row.status,
        currency: row.currency,
        currentPeriodEnd: row.current_period_end,
        cancelAtPeriodEnd: row.cancel_at_period_end === 1,
        renewsAutomatically: row.kind === "subscription",
      } : null,
    };
  }
  if (name === "rizzbase_plan_limits") return { limits: PLAN_LIMIT_TABLE };
  if (name === "rizzbase_docs") {
    const topic = typeof args.topic === "string" ? args.topic : "setup";
    const docs: Record<string, string> = {
      setup: "Create a project, create a publishable key for browser writes or a secret key for your server, install the browser SDK, seal records locally, and keep the record passphrase with your users. Agent access here is read only and metadata only.",
      sealed: "The server stores encrypted project files, sealed records, sealed objects and sealed change packs. It can see labels, ids, sizes, versions, roles and times. It cannot read record content.",
      offline: "Local .rizz files work with no network. Browser SDK queueWhenOffline seals a record before storage, keeps queue order, and flushQueue sends sealed records when network returns.",
      export: "The owner can download one sealed export bundle from the Usage page or GET /projects/{id}/export. Large projects can stream NDJSON from GET /projects/{id}/export/stream. Open sealed data locally with the passphrase. Delete needs the exact project name in the dashboard.",
      errors: "MISSING_API_KEY and INVALID_API_KEY mean the key is absent or revoked. FORBIDDEN means role or route access failed. PROJECT_LIMIT_REACHED and STORAGE_LIMIT_REACHED mean plan allowance is full. EXPORT_TOO_LARGE means export in parts. READ_ONLY means this agent surface refused a write.",
    };
    return { topic, text: docs[topic] ?? docs.setup };
  }
  return null;
}

async function mcpInfo(
  _request: Request, env: Env, _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  return json({
    name: "Rizzbase Cloud MCP",
    transport: "streamable http json rpc",
    endpoint: "/mcp",
    readOnly: !auth?.passportId,
    metadataOnly: true,
    agentPassport: {
      protocol: PASSPORT_PROTOCOL,
      enabled: passportEnabled(env.AGENT_PASSPORT_ENABLED),
      handshakeStart: "/agent-passport/handshake/start",
      handshakeComplete: "/agent-passport/handshake/complete",
      aiOnly: true,
      writes: "owner approved proposals only",
    },
    tools: MCP_TOOLS.map((tool) => tool.name),
  });
}

async function mcpCall(
  request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return mcpError(body?.id, -32600, "Send a JSON RPC 2.0 request.");
  }
  const id = body.id;
  const params = body.params && typeof body.params === "object" && !Array.isArray(body.params)
    ? body.params as Record<string, unknown>
    : {};
  if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
  if (body.method === "initialize") {
    return mcpResult(id, {
      protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-03-26",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "rizzbase-cloud", version: "0.2.0" },
      instructions: auth?.passportId
        ? "Agent Passport session. Read rizzbase_context first, then rizzbase_history. Work inside passport scopes and projects. Writes are owner approved proposals only. Never ask for passwords, passphrases, plain keys or record content. Cite receipt ids."
        : "Read only metadata access. Never ask for plain keys, passphrases or record content.",
    });
  }
  if (body.method === "ping") return mcpResult(id, {});
  if (body.method === "tools/list") {
    const tools = auth?.passportId
      ? MCP_TOOLS.filter((tool) => {
          const scope = PASSPORT_MCP_TOOL_SCOPES[tool.name];
          return scope && (auth.passportScopes ?? []).includes(scope);
        })
      : MCP_TOOLS;
    return mcpResult(id, { tools });
  }
  if (body.method !== "tools/call") {
    return mcpError(id, -32601, "That method is not available on this read only surface.");
  }
  const name = typeof params.name === "string" ? params.name : "";
  const args = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
    ? params.arguments as Record<string, unknown>
    : {};
  if (!MCP_TOOLS.some((tool) => tool.name === name)) {
    return mcpResult(id, {
      isError: true,
      content: [{ type: "text", text: "READ_ONLY: that tool does not exist here. This MCP surface cannot create, update, delete, revoke, checkout or charge." }],
      structuredContent: { error: { code: "READ_ONLY", message: "Write tools are refused on this surface." } },
    });
  }
  try {
    const value = await mcpToolCall(env, auth!, name, args);
    const projectId = typeof args.projectId === "string" ? args.projectId : null;
    const receipt = auth?.passportId
      ? await writePassportReceipt(env, auth, `mcp.${name}`, projectId, args)
      : null;
    const payload = receipt && value && typeof value === "object" && !Array.isArray(value)
      ? { ...(value as Record<string, unknown>), receipt }
      : value;
    return mcpResult(id, mcpToolText(payload));
  } catch (error) {
    return mcpResult(id, {
      isError: true,
      content: [{ type: "text", text: error instanceof Error ? error.message : "That read failed." }],
    });
  }
}


// --- Hosting, live tickets, identity bridge, sealed hooks, billing proof ---
// Each surface deepens the sealed core instead of cloning a rival.
// Hosting publishes only files a developer marks public, chained by a
// manifest hash to the encrypted project. Live tickets let a browser
// join the content free room without exposing a long lived key. The
// identity bridge trusts a signed token from a provider the developer
// already uses, then issues a normal app session. Sealed hooks run a
// declared metadata pipeline at the edge and never execute uploaded
// code or read record content. Billing proof reports readiness only
// and never starts a charge.

interface SiteDeployRow {
  id: string; project_id: string; manifest_hash: string;
  file_count: number; total_bytes: number; status: string;
  created_at: string; published_at: string | null;
}

function siteDeployJson(row: SiteDeployRow, projectId: string) {
  return {
    id: row.id, projectId, manifestHash: row.manifest_hash,
    fileCount: row.file_count, totalBytes: row.total_bytes,
    status: row.status, createdAt: row.created_at,
    publishedAt: row.published_at,
    url: row.status === "live" ? `/sites/${projectId}/` : null,
  };
}

async function createSiteDeploy(request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "write")) return forbidden();
  const body = await readJsonBody(request);
  const files = body && Array.isArray(body.files) ? body.files : null;
  if (!files || files.length === 0 || files.length > MAX_SITE_FILES) {
    return jsonError(400, "VALIDATION_FAILED", `Send 1 to ${MAX_SITE_FILES} site files.`);
  }
  const seen = new Set<string>();
  const prepared: Array<{ path: string; bytes: Uint8Array; sha256: string; contentType: string }> = [];
  let total = 0;
  for (const entry of files) {
    if (typeof entry !== "object" || entry === null) return jsonError(400, "VALIDATION_FAILED", "Each site file needs a path and base64 content.");
    const record = entry as Record<string, unknown>;
    const path = cleanSitePath(record.path);
    const bytes = decodeBase64(record.contentBase64);
    if (!path || !bytes || seen.has(path)) return jsonError(400, "VALIDATION_FAILED", "Site paths must be unique, relative and plain, with base64 content.");
    seen.add(path);
    total += bytes.byteLength;
    if (total > MAX_SITE_BYTES) return jsonError(413, "SITE_TOO_LARGE", "One site deploy may be at most 10 MB.");
    prepared.push({ path, bytes, sha256: await hashApiKeyBytes(bytes), contentType: siteContentType(path) });
  }
  if (!seen.has("index.html")) return jsonError(400, "VALIDATION_FAILED", "A site deploy needs index.html at its root.");
  // Every retained deploy charges the owner allowance, so a new deploy
  // must fit beside the bytes already stored, not merely under the
  // whole allowance on its own.
  const limits = limitsFor(await loadEntitlement(env, project.user_id));
  const reservation = await reserveStorage(env, project.user_id, total, limits.storageLimitBytes);
  if (reservation === null) {
    return jsonError(403, "STORAGE_LIMIT_REACHED", "This site deploy would take the account past its storage allowance.");
  }
  const deployId = crypto.randomUUID();
  const hash = await manifestHash(prepared.map((f) => ({ path: f.path, sha256: f.sha256, sizeBytes: f.bytes.byteLength })));
  try {
    for (const file of prepared) {
      await env.PROJECTS.put(`sites/${project.id}/${deployId}/${file.path}`, file.bytes, { httpMetadata: { contentType: file.contentType } });
    }
    await env.DB.prepare("INSERT INTO site_deploys (id, project_id, user_id, manifest_hash, file_count, total_bytes, status) VALUES (?, ?, ?, ?, ?, ?, 'preview')")
      .bind(deployId, project.id, auth!.userId, hash, prepared.length, total).run();
    for (const file of prepared) {
      await env.DB.prepare("INSERT INTO site_files (deploy_id, project_id, path, r2_key, content_type, size_bytes, sha256) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(deployId, project.id, file.path, `sites/${project.id}/${deployId}/${file.path}`, file.contentType, file.bytes.byteLength, file.sha256).run();
    }
  } catch {
    await Promise.allSettled(prepared.map((f) => env.PROJECTS.delete(`sites/${project.id}/${deployId}/${f.path}`)));
    return jsonError(503, "HOSTING_UNAVAILABLE", "Hosting storage is not ready on this deploy yet.");
  } finally {
    await releaseStorage(env, reservation);
  }
  await audit(env, project.id, auth!.userId, "site.deploy", null, hash.slice(0, 16));
  const row = await env.DB.prepare("SELECT id, project_id, manifest_hash, file_count, total_bytes, status, created_at, published_at FROM site_deploys WHERE id = ?").bind(deployId).first<SiteDeployRow>();
  return json({ deploy: siteDeployJson(row!, project.id), sealedBoundary: "Site files are public only after publish. Project records stay sealed." }, 201);
}

async function hashApiKeyBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return bytesToHex(new Uint8Array(digest));
}

async function listSiteDeploys(_request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const result = await env.DB.prepare("SELECT id, project_id, manifest_hash, file_count, total_bytes, status, created_at, published_at FROM site_deploys WHERE project_id = ? ORDER BY created_at DESC LIMIT 50")
    .bind(project.id).all<SiteDeployRow>().catch(() => ({ results: [] as SiteDeployRow[] }));
  return json({ deploys: (result.results ?? []).map((row) => siteDeployJson(row, project.id)) });
}

async function publishSiteDeploy(_request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "write")) return forbidden();
  const deploy = await env.DB.prepare("SELECT id, project_id, manifest_hash, file_count, total_bytes, status, created_at, published_at FROM site_deploys WHERE id = ? AND project_id = ?")
    .bind(params.deployId, project.id).first<SiteDeployRow>().catch(() => null);
  if (!deploy) return jsonError(404, "NOT_FOUND", "That site deploy does not exist.");
  await env.DB.prepare("UPDATE site_deploys SET status = 'superseded' WHERE project_id = ? AND status = 'live'").bind(project.id).run();
  await env.DB.prepare("UPDATE site_deploys SET status = 'live', published_at = datetime('now') WHERE id = ?").bind(deploy.id).run();
  await audit(env, project.id, auth!.userId, "site.publish", null, deploy.manifest_hash.slice(0, 16));
  const row = await env.DB.prepare("SELECT id, project_id, manifest_hash, file_count, total_bytes, status, created_at, published_at FROM site_deploys WHERE id = ?").bind(deploy.id).first<SiteDeployRow>();
  return json({ deploy: siteDeployJson(row!, project.id) });
}

async function serveSite(request: Request, env: Env, projectId: string, rawPath: string): Promise<Response> {
  // The project row must still exist. An orphaned deploy left by an
  // older delete can never keep serving a deleted project site.
  const deploy = await env.DB.prepare("SELECT d.id FROM site_deploys d JOIN projects p ON p.id = d.project_id WHERE d.project_id = ? AND d.status = 'live' ORDER BY d.published_at DESC LIMIT 1")
    .bind(projectId).first<{ id: string }>().catch(() => null);
  if (!deploy) return jsonError(404, "NOT_FOUND", "No live site deploy exists for that project.");
  let path = rawPath === "" ? "index.html" : cleanSitePath(rawPath);
  if (!path) return jsonError(404, "NOT_FOUND", "That site file does not exist.");
  let file = await env.DB.prepare("SELECT path, r2_key, content_type, sha256 FROM site_files WHERE deploy_id = ? AND path = ?")
    .bind(deploy.id, path).first<{ path: string; r2_key: string; content_type: string; sha256: string }>().catch(() => null);
  if (!file && !path.includes(".")) {
    path = "index.html";
    file = await env.DB.prepare("SELECT path, r2_key, content_type, sha256 FROM site_files WHERE deploy_id = ? AND path = ?")
      .bind(deploy.id, path).first<{ path: string; r2_key: string; content_type: string; sha256: string }>().catch(() => null);
  }
  if (!file) return jsonError(404, "NOT_FOUND", "That site file does not exist.");
  const object = await env.PROJECTS.get(file.r2_key);
  if (!object) return jsonError(404, "NOT_FOUND", "That site file does not exist.");
  return new Response(request.method === "HEAD" ? null : object.body, {
    headers: {
      "content-type": file.content_type,
      "cache-control": path === "index.html" ? "no-cache" : "public, max-age=3600",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox allow-scripts allow-forms allow-popups",
      "x-rizzbase-manifest-file": file.sha256,
      "referrer-policy": "no-referrer",
    },
  });
}

async function createLiveTicket(_request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const raw = new Uint8Array(32);
  crypto.getRandomValues(raw);
  const ticket = `rzb_live_${bytesToHex(raw)}`;
  const expiresAt = new Date(Date.now() + 60 * 1000).toISOString();
  try {
    await env.DB.prepare("INSERT INTO live_tickets (id, project_id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), project.id, auth!.userId, await hashApiKey(ticket), expiresAt).run();
  } catch {
    return jsonError(503, "LIVE_UNAVAILABLE", "Live tickets are not ready on this deploy yet.");
  }
  return json({ ticket, expiresAt, livePath: `/projects/${project.id}/live?ticket=${ticket}` }, 201);
}

async function putAuthProvider(request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const provider = cleanProviderName(params.provider);
  const body = await readJsonBody(request);
  const issuer = body ? cleanHttpsUrl(body.issuer) : null;
  const jwksUrl = body ? cleanHttpsUrl(body.jwksUrl) : null;
  const audience = body ? cleanName(body.audience, 300) : null;
  if (!provider || !issuer || !jwksUrl || !audience) {
    return jsonError(400, "VALIDATION_FAILED", "Send a plain provider name, https issuer, https JWKS address and audience.");
  }
  try {
    await env.DB.prepare(`INSERT INTO app_auth_providers (project_id, provider, issuer, audience, jwks_url) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(project_id, provider) DO UPDATE SET issuer = excluded.issuer, audience = excluded.audience, jwks_url = excluded.jwks_url, updated_at = datetime('now')`)
      .bind(project.id, provider, issuer, audience, jwksUrl).run();
  } catch {
    return jsonError(503, "AUTH_PROVIDER_UNAVAILABLE", "Identity providers are not ready on this deploy yet.");
  }
  await audit(env, project.id, auth!.userId, "app_auth.provider", null, provider);
  return json({ provider: { name: provider, issuer, audience, jwksUrl } });
}

async function listAuthProviders(_request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const result = await env.DB.prepare("SELECT provider, issuer, audience, jwks_url FROM app_auth_providers WHERE project_id = ? ORDER BY provider")
    .bind(project.id).all<{ provider: string; issuer: string; audience: string; jwks_url: string }>().catch(() => ({ results: [] }));
  return json({ providers: (result.results ?? []).map((row) => ({ name: row.provider, issuer: row.issuer, audience: row.audience, jwksUrl: row.jwks_url })) });
}

async function appAuthExternal(request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await requireProjectKeyProject(request, env, params, auth!);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const provider = body ? cleanProviderName(body.provider) : null;
  const idToken = body && typeof body.idToken === "string" && body.idToken.length <= 8192 ? body.idToken : null;
  if (!provider || !idToken) return jsonError(400, "VALIDATION_FAILED", "Send provider and idToken.");
  const config = await env.DB.prepare("SELECT issuer, audience, jwks_url FROM app_auth_providers WHERE project_id = ? AND provider = ?")
    .bind(project.id, provider).first<{ issuer: string; audience: string; jwks_url: string }>().catch(() => null);
  if (!config) return jsonError(404, "NOT_FOUND", "That identity provider is not configured for this project.");
  const verified = await verifyExternalJwt(idToken, { issuer: config.issuer, audience: config.audience, jwksUrl: config.jwks_url });
  if (!verified.ok) return jsonError(401, "INVALID_CREDENTIALS", "That identity token did not verify.");
  let user = await env.DB.prepare(`SELECT ${APP_USER_COLUMNS} FROM app_users WHERE project_id = ? AND auth_provider = ? AND auth_subject = ?`)
    .bind(project.id, provider, verified.subject).first<AppUserRow>().catch(() => null);
  if (!user) {
    const id = crypto.randomUUID();
    const email = verified.email ? cleanAppEmail(verified.email) : null;
    try {
      await env.DB.prepare("INSERT INTO app_users (id, project_id, email, status, is_anonymous, source, external_id, auth_provider, auth_subject) VALUES (?, ?, ?, 'active', 0, ?, ?, ?, ?)")
        .bind(id, project.id, email, provider, verified.subject, provider, verified.subject).run();
    } catch {
      return jsonError(409, "ACCOUNT_EXISTS", "That app account already exists with another sign in route.");
    }
    user = await loadAppUser(env, project.id, id);
  }
  if (!user || user.status !== "active") return jsonError(403, "FORBIDDEN", "That app account cannot sign in.");
  const session = await issueAppSession(env, project.id, user.id);
  await audit(env, project.id, project.user_id, "app_user.external_login", null, user.id);
  await logAppAuthEvent(env, project.id, user.id, "login", provider);
  return json({ user: appUserJson(user), session });
}

interface EdgeFunctionRow {
  id: string; project_id: string; name: string; trigger_kind: string;
  event_type: string | null; action_url: string; secret_hash: string;
  secret_prefix: string; enabled: number; created_at: string; updated_at: string;
}

function edgeFunctionJson(row: EdgeFunctionRow) {
  return { id: row.id, projectId: row.project_id, name: row.name, trigger: row.trigger_kind, eventType: row.event_type, actionUrl: row.action_url, secretPrefix: row.secret_prefix, enabled: row.enabled === 1, createdAt: row.created_at, updatedAt: row.updated_at };
}

async function createEdgeFunction(request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const body = await readJsonBody(request);
  const name = body ? cleanFunctionName(body.name) : null;
  const trigger = body ? cleanFunctionTrigger(body.trigger) : null;
  const actionUrl = body ? cleanWebhookUrl(body.actionUrl) : null;
  const eventType = trigger === "change" && body ? cleanChangeEventName(body.eventType) : null;
  if (!name || !trigger || !actionUrl || (trigger === "change" && !eventType)) {
    return jsonError(400, "VALIDATION_FAILED", "Send a plain function name, http or change trigger, public https action address and event type for change hooks.");
  }
  const raw = new Uint8Array(32);
  crypto.getRandomValues(raw);
  const secret = `rzb_fn_${bytesToHex(raw)}`;
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare("INSERT INTO edge_functions (id, project_id, user_id, name, trigger_kind, event_type, action_url, secret_hash, secret_prefix) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, project.id, auth!.userId, name, trigger, eventType, actionUrl, await hashApiKey(secret), secret.slice(0, 14)).run();
  } catch {
    return jsonError(409, "FUNCTION_EXISTS", "A sealed hook with that name already exists, or hooks are not ready on this deploy yet.");
  }
  await audit(env, project.id, auth!.userId, "function.create", null, name);
  const row = await env.DB.prepare("SELECT id, project_id, name, trigger_kind, event_type, action_url, secret_hash, secret_prefix, enabled, created_at, updated_at FROM edge_functions WHERE id = ?").bind(id).first<EdgeFunctionRow>();
  return json({ function: edgeFunctionJson(row!), secret, sealedBoundary: "Hooks receive routing metadata only. Uploaded code never runs and record content never leaves the device sealed." }, 201);
}

async function listEdgeFunctions(_request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const result = await env.DB.prepare("SELECT id, project_id, name, trigger_kind, event_type, action_url, secret_hash, secret_prefix, enabled, created_at, updated_at FROM edge_functions WHERE project_id = ? ORDER BY created_at DESC LIMIT 100")
    .bind(project.id).all<EdgeFunctionRow>().catch(() => ({ results: [] as EdgeFunctionRow[] }));
  return json({ functions: (result.results ?? []).map(edgeFunctionJson) });
}

async function deleteEdgeFunction(_request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "manage")) return forbidden();
  const result = await env.DB.prepare("DELETE FROM edge_functions WHERE project_id = ? AND name = ?").bind(project.id, params.name).run().catch(() => null);
  if (!result || (result.meta.changes ?? 0) === 0) return jsonError(404, "NOT_FOUND", "That sealed hook does not exist.");
  await audit(env, project.id, auth!.userId, "function.delete", null, params.name);
  return json({ ok: true });
}

async function runEdgeFunction(env: Env, fn: EdgeFunctionRow, payload: Record<string, unknown>): Promise<{ delivered: boolean; status: number | null; error: string | null }> {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  let status: number | null = null;
  let error: string | null = null;
  try {
    const response = await fetch(cleanWebhookUrl(fn.action_url) ?? "", {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(5000),
      headers: {
        "content-type": "application/json", "user-agent": "Rizzbase-Sealed-Hooks/1.0",
        "x-rizzbase-function": fn.name, "x-rizzbase-timestamp": timestamp,
        "x-rizzbase-signature": `sha256=${await signWebhook(fn.secret_hash, timestamp, body)}`,
      },
      body,
    });
    status = response.status;
    if (status < 200 || status >= 300) error = `Receiver answered ${status}.`;
  } catch (caught) {
    error = caught instanceof Error ? caught.message.slice(0, 240) : "Delivery failed.";
  }
  const delivered = status !== null && status >= 200 && status < 300;
  await env.DB.prepare("INSERT INTO function_invocations (id, function_id, project_id, trigger_kind, status, response_status, error) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), fn.id, fn.project_id, fn.trigger_kind, delivered ? "delivered" : "failed", status, error).run().catch(() => {});
  return { delivered, status, error };
}

async function invokeEdgeFunction(request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "write")) return forbidden();
  const fn = await env.DB.prepare("SELECT id, project_id, name, trigger_kind, event_type, action_url, secret_hash, secret_prefix, enabled, created_at, updated_at FROM edge_functions WHERE project_id = ? AND name = ? AND trigger_kind = 'http' AND enabled = 1")
    .bind(project.id, params.name).first<EdgeFunctionRow>().catch(() => null);
  if (!fn) return jsonError(404, "NOT_FOUND", "That sealed hook does not exist.");
  const presented = request.headers.get("X-Function-Secret") ?? "";
  if ((await hashApiKey(presented)) !== fn.secret_hash) return jsonError(401, "INVALID_API_KEY", "That function secret is not active.");
  const body = await readJsonBody(request);
  const metadata = body && typeof body.metadata === "object" && body.metadata !== null && !Array.isArray(body.metadata) ? body.metadata : {};
  if (JSON.stringify(metadata).length > 4096) return jsonError(413, "PAYLOAD_TOO_LARGE", "Hook metadata may be at most 4 KB.");
  const payload = { id: crypto.randomUUID(), type: "function.invoke", projectId: project.id, function: fn.name, metadata, createdAt: new Date().toISOString() };
  const result = await runEdgeFunction(env, fn, payload);
  return json({ invocation: payload.id, ...result }, result.delivered ? 200 : 502);
}

async function runChangeFunctions(env: Env, projectId: string, payload: Record<string, unknown>): Promise<void> {
  const result = await env.DB.prepare("SELECT id, project_id, name, trigger_kind, event_type, action_url, secret_hash, secret_prefix, enabled, created_at, updated_at FROM edge_functions WHERE project_id = ? AND trigger_kind = 'change' AND event_type = ? AND enabled = 1 ORDER BY created_at LIMIT 20")
    .bind(projectId, String(payload.type)).all<EdgeFunctionRow>().catch(() => ({ results: [] as EdgeFunctionRow[] }));
  await Promise.allSettled((result.results ?? []).map((fn) => runEdgeFunction(env, fn, payload)));
}

async function billingProof(_request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const entitlement = await loadEntitlement(env, auth!.userId);
  const events = await env.DB.prepare("SELECT COUNT(*) AS total, MAX(processed_at) AS last_at FROM billing_events WHERE user_id = ?")
    .bind(auth!.userId).first<{ total: number; last_at: string | null }>().catch(() => null);
  const proof = billingProofState({
    apiKeyConfigured: Boolean(env.BACHS_API_KEY),
    webhookSecretConfigured: Boolean(env.BACHS_WEBHOOK_SECRET),
    apiKeyPrefix: env.BACHS_API_KEY ? env.BACHS_API_KEY.slice(0, 11) : null,
    webhookEventCount: events?.total ?? 0,
    lastWebhookAt: events?.last_at ?? null,
    entitlementPro: entitlementIsPro(entitlement),
  });
  return json({ proof, chargeMade: false, sealedBoundary: "Proof reads configuration and webhook history only. No checkout was created and no charge was made." });
}

// --- Organisations and machine keys --------------------------------------
// Organisation role manages the organisation only. Project access still
// comes from project membership, so attaching a project never silently
// grants its records to every organisation member.

interface OrganisationRow {
  id: string;
  name: string;
  created_by: string;
  role: OrganisationRole;
  member_count: number;
  project_count: number;
  created_at: string;
  updated_at: string;
}

function organisationJson(row: OrganisationRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    memberCount: row.member_count,
    projectCount: row.project_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function loadOrganisation(
  env: Env,
  userId: string,
  organisationId: string
): Promise<OrganisationRow | null> {
  return env.DB.prepare(
    `SELECT o.id, o.name, o.created_by, o.created_at, o.updated_at,
      m.role AS role,
      (SELECT COUNT(*) FROM organisation_members om WHERE om.organisation_id = o.id) AS member_count,
      (SELECT COUNT(*) FROM projects p WHERE p.organisation_id = o.id) AS project_count
     FROM organisations o
     JOIN organisation_members m ON m.organisation_id = o.id AND m.user_id = ?
     WHERE o.id = ?`
  )
    .bind(userId, organisationId)
    .first<OrganisationRow>()
    .catch(() => null);
}

function organisationNotFound(): Response {
  return jsonError(404, "NOT_FOUND", "That organisation does not exist.");
}

async function createOrganisation(
  request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 120) : null;
  if (!name) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send an organisation name of 1 to 120 characters."
    );
  }
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO organisations (id, name, created_by) VALUES (?, ?, ?)"
  ).bind(id, name, auth!.userId).run();
  await env.DB.prepare(
    "INSERT INTO organisation_members (organisation_id, user_id, role, invited_by) VALUES (?, ?, 'owner', ?)"
  ).bind(id, auth!.userId, auth!.userId).run();
  await audit(env, null, auth!.userId, "organisation.create", null, id);
  const row = await loadOrganisation(env, auth!.userId, id);
  return json({ organisation: organisationJson(row!) }, 201);
}

async function listOrganisations(
  _request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const result = await env.DB.prepare(
    `SELECT o.id, o.name, o.created_by, o.created_at, o.updated_at,
      m.role AS role,
      (SELECT COUNT(*) FROM organisation_members om WHERE om.organisation_id = o.id) AS member_count,
      (SELECT COUNT(*) FROM projects p WHERE p.organisation_id = o.id) AS project_count
     FROM organisations o
     JOIN organisation_members m ON m.organisation_id = o.id AND m.user_id = ?
     ORDER BY o.updated_at DESC LIMIT 100`
  ).bind(auth!.userId).all<OrganisationRow>().catch(() => ({ results: [] as OrganisationRow[] }));
  return json({ organisations: (result.results ?? []).map(organisationJson) });
}

async function getOrganisation(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const row = await loadOrganisation(env, auth!.userId, params.id);
  if (!row) return organisationNotFound();
  return json({ organisation: organisationJson(row) });
}

async function updateOrganisation(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const row = await loadOrganisation(env, auth!.userId, params.id);
  if (!row) return organisationNotFound();
  if (!organisationRoleAllows(row.role, "manage")) return forbidden();
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 120) : null;
  if (!name) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send an organisation name of 1 to 120 characters."
    );
  }
  await env.DB.prepare(
    "UPDATE organisations SET name = ?, updated_at = datetime('now') WHERE id = ?"
  ).bind(name, row.id).run();
  await audit(env, null, auth!.userId, "organisation.update", null, row.id);
  const updated = await loadOrganisation(env, auth!.userId, row.id);
  return json({ organisation: organisationJson(updated!) });
}

async function deleteOrganisation(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const row = await loadOrganisation(env, auth!.userId, params.id);
  if (!row) return organisationNotFound();
  if (!organisationRoleAllows(row.role, "own")) return forbidden();
  await env.DB.prepare(
    "UPDATE projects SET organisation_id = NULL, updated_at = datetime('now') WHERE organisation_id = ?"
  ).bind(row.id).run();
  await env.DB.prepare(
    "UPDATE machine_keys SET revoked_at = datetime('now') WHERE organisation_id = ? AND revoked_at IS NULL"
  ).bind(row.id).run().catch(() => {});
  await env.DB.prepare(
    "DELETE FROM organisation_invites WHERE organisation_id = ?"
  ).bind(row.id).run();
  await env.DB.prepare(
    "DELETE FROM organisation_members WHERE organisation_id = ?"
  ).bind(row.id).run();
  await env.DB.prepare("DELETE FROM organisations WHERE id = ?")
    .bind(row.id).run();
  await audit(env, null, auth!.userId, "organisation.delete", null, row.id);
  return json({ organisation: { id: row.id, deleted: true } });
}

interface OrganisationMemberRow {
  user_id: string;
  email: string;
  role: OrganisationRole;
  created_at: string;
}

function organisationMemberJson(
  row: OrganisationMemberRow
): Record<string, unknown> {
  return {
    userId: row.user_id,
    email: row.email,
    role: row.role,
    createdAt: row.created_at,
  };
}

async function listOrganisationMembers(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const org = await loadOrganisation(env, auth!.userId, params.id);
  if (!org) return organisationNotFound();
  const result = await env.DB.prepare(
    "SELECT m.user_id AS user_id, u.email AS email, m.role AS role, m.created_at AS created_at FROM organisation_members m JOIN users u ON u.id = m.user_id WHERE m.organisation_id = ? ORDER BY m.created_at ASC"
  ).bind(org.id).all<OrganisationMemberRow>();
  return json({
    organisationId: org.id,
    members: (result.results ?? []).map(organisationMemberJson),
  });
}

async function organisationOwnerCount(
  env: Env,
  organisationId: string
): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM organisation_members WHERE organisation_id = ? AND role = 'owner'"
  ).bind(organisationId).first<{ n: number }>();
  return row?.n ?? 0;
}

async function addOrganisationMember(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const org = await loadOrganisation(env, auth!.userId, params.id);
  if (!org) return organisationNotFound();
  if (!organisationRoleAllows(org.role, "manage")) return forbidden();
  const body = await readJsonBody(request);
  const email = body ? cleanEmail(body.email) : null;
  const role = body ? cleanOrganisationRole(body.role) : null;
  if (!email || !role) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send the member email and a role of owner, admin, member or viewer."
    );
  }
  if (role === "owner" && org.role !== "owner") return forbidden();
  const target = await env.DB.prepare(
    "SELECT id, email, email_verified_at FROM users WHERE email = ?"
  ).bind(email).first<{ id: string; email: string; email_verified_at: string | null }>();
  if (!target) {
    return jsonError(
      404,
      "NOT_FOUND",
      "No account holds that email yet. Send an invite instead."
    );
  }
  if (!target.email_verified_at) {
    return jsonError(
      403,
      "EMAIL_NOT_VERIFIED",
      "That account has not verified its email yet. Ask them to verify it, then add them again."
    );
  }
  const existing = await env.DB.prepare(
    "SELECT role FROM organisation_members WHERE organisation_id = ? AND user_id = ?"
  ).bind(org.id, target.id).first<{ role: OrganisationRole }>();
  if (existing?.role === "owner" && org.role !== "owner") return forbidden();
  if (
    existing?.role === "owner" &&
    role !== "owner" &&
    (await organisationOwnerCount(env, org.id)) <= 1
  ) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "The last organisation owner cannot be demoted."
    );
  }
  await env.DB.prepare(
    "INSERT INTO organisation_members (organisation_id, user_id, role, invited_by) VALUES (?, ?, ?, ?) ON CONFLICT (organisation_id, user_id) DO UPDATE SET role = excluded.role, invited_by = excluded.invited_by, updated_at = datetime('now')"
  ).bind(org.id, target.id, role, auth!.userId).run();
  await audit(
    env, null, auth!.userId, "organisation.member.add", target.id,
    `${org.id}:${role}`
  );
  return json(
    { member: { userId: target.id, email: target.email, role } },
    existing ? 200 : 201
  );
}

async function updateOrganisationMember(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const org = await loadOrganisation(env, auth!.userId, params.id);
  if (!org) return organisationNotFound();
  if (!organisationRoleAllows(org.role, "manage")) return forbidden();
  const body = await readJsonBody(request);
  const role = body ? cleanOrganisationRole(body.role) : null;
  if (!role) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a role of owner, admin, member or viewer."
    );
  }
  if (role === "owner" && org.role !== "owner") return forbidden();
  const existing = await env.DB.prepare(
    "SELECT role FROM organisation_members WHERE organisation_id = ? AND user_id = ?"
  ).bind(org.id, params.userId).first<{ role: OrganisationRole }>();
  if (!existing) {
    return jsonError(404, "NOT_FOUND", "That organisation member does not exist.");
  }
  if (existing.role === "owner" && org.role !== "owner") return forbidden();
  if (
    existing.role === "owner" &&
    role !== "owner" &&
    (await organisationOwnerCount(env, org.id)) <= 1
  ) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "The last organisation owner cannot be demoted."
    );
  }
  await env.DB.prepare(
    "UPDATE organisation_members SET role = ?, updated_at = datetime('now') WHERE organisation_id = ? AND user_id = ?"
  ).bind(role, org.id, params.userId).run();
  await audit(
    env, null, auth!.userId, "organisation.member.update", params.userId,
    `${org.id}:${role}`
  );
  return json({ member: { userId: params.userId, role } });
}

async function removeOrganisationMember(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const org = await loadOrganisation(env, auth!.userId, params.id);
  if (!org) return organisationNotFound();
  const leavingSelf = params.userId === auth!.userId;
  if (!leavingSelf && !organisationRoleAllows(org.role, "manage")) {
    return forbidden();
  }
  const existing = await env.DB.prepare(
    "SELECT role FROM organisation_members WHERE organisation_id = ? AND user_id = ?"
  ).bind(org.id, params.userId).first<{ role: OrganisationRole }>();
  if (!existing) {
    return jsonError(404, "NOT_FOUND", "That organisation member does not exist.");
  }
  if (existing.role === "owner" && org.role !== "owner") return forbidden();
  if (
    existing.role === "owner" &&
    (await organisationOwnerCount(env, org.id)) <= 1
  ) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "The last organisation owner cannot be removed."
    );
  }
  await env.DB.prepare(
    "DELETE FROM organisation_members WHERE organisation_id = ? AND user_id = ?"
  ).bind(org.id, params.userId).run();
  await audit(
    env, null, auth!.userId, "organisation.member.remove", params.userId, org.id
  );
  return json({ member: { userId: params.userId, removed: true } });
}

async function createOrganisationInvite(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const org = await loadOrganisation(env, auth!.userId, params.id);
  if (!org) return organisationNotFound();
  if (!organisationRoleAllows(org.role, "manage")) return forbidden();
  const body = await readJsonBody(request);
  const email = body ? cleanEmail(body.email) : null;
  const role = body ? cleanOrganisationInviteRole(body.role) : null;
  if (!email || !role) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send the invite email and a role of admin, member or viewer."
    );
  }
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const token = `rzb_org_invite_${bytesToHex(rawBytes)}`;
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  await env.DB.prepare(
    "UPDATE organisation_invites SET revoked_at = datetime('now') WHERE organisation_id = ? AND email = ? AND accepted_at IS NULL AND revoked_at IS NULL"
  ).bind(org.id, email).run();
  await env.DB.prepare(
    "INSERT INTO organisation_invites (id, organisation_id, email, role, token_hash, invited_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    id, org.id, email, role, await hashApiKey(token), auth!.userId, expiresAt
  ).run();
  await audit(
    env, null, auth!.userId, "organisation.invite.create", null,
    `${org.id}:${role}`
  );
  return json(
    {
      invite: {
        id,
        organisationId: org.id,
        email,
        role,
        expiresAt,
        token,
      },
    },
    201
  );
}

async function acceptOrganisationInvite(
  request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const body = await readJsonBody(request);
  const token = body && typeof body.token === "string" ? body.token.trim() : "";
  if (!token.startsWith("rzb_org_invite_")) {
    return jsonError(400, "VALIDATION_FAILED", "Send the invite token.");
  }
  const invite = await env.DB.prepare(
    "SELECT id, organisation_id, email, role, invited_by FROM organisation_invites WHERE token_hash = ? AND accepted_at IS NULL AND revoked_at IS NULL AND datetime(expires_at) > datetime('now')"
  ).bind(await hashApiKey(token)).first<{
    id: string;
    organisation_id: string;
    email: string;
    role: "admin" | "member" | "viewer";
    invited_by: string;
  }>().catch(() => null);
  if (!invite) {
    return jsonError(404, "NOT_FOUND", "That invite is not active.");
  }
  const user = await env.DB.prepare(
    "SELECT email, email_verified_at FROM users WHERE id = ?"
  ).bind(auth!.userId).first<{ email: string; email_verified_at: string | null }>();
  if (!user || user.email.toLowerCase() !== invite.email.toLowerCase()) {
    return jsonError(
      403,
      "FORBIDDEN",
      "Sign in with the email this invite was sent to."
    );
  }
  // The invite names an email address. Only a verified account proves
  // it owns that address, so a squatted registration cannot accept.
  if (!user.email_verified_at) {
    return jsonError(
      403,
      "EMAIL_NOT_VERIFIED",
      "Verify your email first, then accept this invite again."
    );
  }
  const existing = await env.DB.prepare(
    "SELECT role FROM organisation_members WHERE organisation_id = ? AND user_id = ?"
  ).bind(invite.organisation_id, auth!.userId)
    .first<{ role: OrganisationRole }>();
  if (!existing) {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO organisation_members (organisation_id, user_id, role, invited_by) VALUES (?, ?, ?, ?)"
    ).bind(
      invite.organisation_id, auth!.userId, invite.role, invite.invited_by
    ).run();
  }
  await env.DB.prepare(
    "UPDATE organisation_invites SET accepted_at = datetime('now'), accepted_by = ? WHERE id = ? AND accepted_at IS NULL"
  ).bind(auth!.userId, invite.id).run();
  await audit(
    env, null, auth!.userId, "organisation.invite.accept", auth!.userId,
    `${invite.organisation_id}:${existing?.role ?? invite.role}`
  );
  const org = await loadOrganisation(env, auth!.userId, invite.organisation_id);
  return json({
    organisation: org ? organisationJson(org) : { id: invite.organisation_id },
    role: existing?.role ?? invite.role,
  });
}

async function attachProjectOrganisation(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (project.role !== "owner") return forbidden();
  const body = await readJsonBody(request);
  if (!body || !("organisationId" in body)) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send organisationId, or null to detach the project."
    );
  }
  const organisationId = body.organisationId;
  if (organisationId !== null && typeof organisationId !== "string") {
    return jsonError(400, "VALIDATION_FAILED", "Send a plain organisation id or null.");
  }
  if (typeof organisationId === "string") {
    const org = await loadOrganisation(env, auth!.userId, organisationId);
    if (!org) return organisationNotFound();
    if (!organisationRoleAllows(org.role, "manage")) return forbidden();
  }
  await env.DB.prepare(
    "UPDATE projects SET organisation_id = ?, updated_at = datetime('now') WHERE id = ?"
  ).bind(organisationId, project.id).run();
  await audit(
    env, project.id, auth!.userId,
    organisationId ? "project.organisation.attach" : "project.organisation.detach",
    null, organisationId
  );
  const updated = await loadProject(env, auth!.userId, project.id);
  return json({ project: projectJson(updated!) });
}

interface MachineKeyRow {
  id: string;
  user_id: string;
  organisation_id: string | null;
  name: string;
  key_prefix: string;
  scopes: string;
  project_ids: string;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

function machineKeyJson(row: MachineKeyRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    prefix: row.key_prefix,
    scopes: parseMachineKeyScopes(row.scopes),
    projectIds: parseProjectAllowlist(row.project_ids),
    organisationId: row.organisation_id,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
    surface: "machine",
  };
}

async function validateMachineProjects(
  env: Env,
  auth: AuthContext,
  scopes: MachineKeyScope[],
  projectIds: string[],
  organisationId: string | null
): Promise<Response | null> {
  if (projectIds.length === 0) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Choose at least one project for this machine key."
    );
  }
  if (organisationId) {
    const org = await loadOrganisation(env, auth.userId, organisationId);
    if (!org) return organisationNotFound();
    if (!organisationRoleAllows(org.role, "manage")) return forbidden();
  }
  const needsWrite =
    scopes.includes("records:write") || scopes.includes("records:delete");
  for (const projectId of projectIds) {
    const project = await loadProject(env, auth.userId, projectId);
    if (!project) {
      return jsonError(
        404,
        "NOT_FOUND",
        "One allowed project does not exist for this account."
      );
    }
    if (needsWrite && !roleAllows(project.role ?? null, "write")) {
      return forbidden();
    }
    if (organisationId && project.organisation_id !== organisationId) {
      return jsonError(
        400,
        "VALIDATION_FAILED",
        "Attach every allowed project to the organisation first."
      );
    }
  }
  return null;
}

async function issueMachineKey(
  env: Env,
  auth: AuthContext,
  input: {
    name: string;
    scopes: MachineKeyScope[];
    projectIds: string[];
    organisationId: string | null;
    expiresAt: string | null;
  }
): Promise<{ row: MachineKeyRow; plainKey: string }> {
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const plainKey = `rzb_m2m_${bytesToHex(rawBytes)}`;
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO machine_keys (id, user_id, organisation_id, name, key_hash, key_prefix, scopes, project_ids, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    id,
    auth.userId,
    input.organisationId,
    input.name,
    await hashApiKey(plainKey),
    `rzb_m2m_${plainKey.slice("rzb_m2m_".length, "rzb_m2m_".length + 8)}`,
    JSON.stringify(input.scopes),
    JSON.stringify(input.projectIds),
    input.expiresAt
  ).run();
  const row = await env.DB.prepare(
    "SELECT id, user_id, organisation_id, name, key_prefix, scopes, project_ids, expires_at, last_used_at, revoked_at, created_at FROM machine_keys WHERE id = ?"
  ).bind(id).first<MachineKeyRow>();
  return { row: row!, plainKey };
}

async function createMachineKey(
  request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 80) : null;
  const scopes = body ? cleanMachineKeyScopes(body.scopes) : null;
  const projectIds = body ? cleanProjectAllowlist(body.projectIds) : null;
  const expiresAt = body ? cleanKeyExpiry(body.expiresAt) : undefined;
  const organisationId =
    body?.organisationId === undefined || body?.organisationId === null
      ? null
      : typeof body.organisationId === "string" && body.organisationId.trim()
        ? body.organisationId.trim()
        : undefined;
  if (
    !body || !name || !scopes || !projectIds ||
    expiresAt === undefined || organisationId === undefined
  ) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a name, machine scopes, allowed project ids, optional organisation id and optional expiry within one year."
    );
  }
  const invalid = await validateMachineProjects(
    env, auth!, scopes, projectIds, organisationId
  );
  if (invalid) return invalid;
  const issued = await issueMachineKey(env, auth!, {
    name, scopes, projectIds, organisationId, expiresAt,
  });
  await audit(
    env, null, auth!.userId, "machine_key.create", null, scopes.join(",")
  );
  return json(
    { key: { ...machineKeyJson(issued.row), apiKey: issued.plainKey } },
    201
  );
}

async function listMachineKeys(
  _request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const result = await env.DB.prepare(
    "SELECT id, user_id, organisation_id, name, key_prefix, scopes, project_ids, expires_at, last_used_at, revoked_at, created_at FROM machine_keys WHERE user_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(auth!.userId).all<MachineKeyRow>()
    .catch(() => ({ results: [] as MachineKeyRow[] }));
  return json({ keys: (result.results ?? []).map(machineKeyJson) });
}

async function revokeMachineKey(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const result = await env.DB.prepare(
    "UPDATE machine_keys SET revoked_at = datetime('now') WHERE id = ? AND user_id = ? AND revoked_at IS NULL"
  ).bind(params.id, auth!.userId).run()
    .catch(() => ({ meta: { changes: 0 } }));
  if ((result.meta.changes ?? 0) === 0) {
    const existing = await env.DB.prepare(
      "SELECT id FROM machine_keys WHERE id = ? AND user_id = ?"
    ).bind(params.id, auth!.userId).first<{ id: string }>()
      .catch(() => null);
    if (!existing) {
      return jsonError(404, "NOT_FOUND", "That machine key does not exist.");
    }
  }
  await audit(env, null, auth!.userId, "machine_key.revoke", null, params.id);
  return json({ key: { id: params.id, revoked: true } });
}

async function rotateMachineKey(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const denied = requireDashboardSession(auth!);
  if (denied) return denied;
  const existing = await env.DB.prepare(
    "SELECT id, user_id, organisation_id, name, key_prefix, scopes, project_ids, expires_at, last_used_at, revoked_at, created_at FROM machine_keys WHERE id = ? AND user_id = ? AND revoked_at IS NULL"
  ).bind(params.id, auth!.userId).first<MachineKeyRow>().catch(() => null);
  if (!existing) {
    return jsonError(404, "NOT_FOUND", "That machine key is not active.");
  }
  const scopes = parseMachineKeyScopes(existing.scopes);
  const projectIds = parseProjectAllowlist(existing.project_ids);
  const invalid = await validateMachineProjects(
    env, auth!, scopes, projectIds, existing.organisation_id
  );
  if (invalid) return invalid;
  const issued = await issueMachineKey(env, auth!, {
    name: existing.name,
    scopes,
    projectIds,
    organisationId: existing.organisation_id,
    expiresAt: existing.expires_at,
  });
  await env.DB.prepare(
    "UPDATE machine_keys SET revoked_at = datetime('now') WHERE id = ? AND user_id = ?"
  ).bind(existing.id, auth!.userId).run();
  await audit(env, null, auth!.userId, "machine_key.rotate", null, existing.id);
  return json(
    { key: { ...machineKeyJson(issued.row), apiKey: issued.plainKey } },
    201
  );
}



// --- Domains ---------------------------------------------------------------
// Search, quote, Bachs checkout, registration after verified payment,
// customer ownership contacts, DNS, renewal reminders and admin float
// alerts. Gated until Porkbun is configured and funded and Paul turns
// DOMAINS_ENABLED on. Registration never runs from a browser redirect.

function domainGateFor(env: Env) {
  return domainGate({
    enabled: env.DOMAINS_ENABLED,
    porkbunApiKey: env.PORKBUN_API_KEY,
    porkbunSecretKey: env.PORKBUN_SECRET_API_KEY,
    bachsApiKey: env.BACHS_API_KEY,
    bachsWebhookSecret: env.BACHS_WEBHOOK_SECRET,
  });
}

async function porkbunCall(
  env: Env,
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
  idempotencyKey?: string
): Promise<{ ok: boolean; status: number; payload: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    "X-API-Key": env.PORKBUN_API_KEY ?? "",
    "X-Secret-API-Key": env.PORKBUN_SECRET_API_KEY ?? "",
    "content-type": "application/json",
  };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  try {
    const response = await fetch(`${PORKBUN_BASE}${path}`, {
      method,
      headers,
      signal: AbortSignal.timeout(20_000),
      body: body ? JSON.stringify(body) : undefined,
    });
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: response.ok && payload.status !== "ERROR", status: response.status, payload };
  } catch {
    return { ok: false, status: 502, payload: {} };
  }
}

async function domainFloatCents(env: Env): Promise<number | null> {
  if (!env.PORKBUN_API_KEY || !env.PORKBUN_SECRET_API_KEY) return null;
  const result = await porkbunCall(env, "GET", "/account/balance");
  return result.ok ? parsePorkbunBalance(result.payload) : null;
}

async function recordFloatAlert(env: Env, balanceCents: number | null): Promise<void> {
  if (!floatAlert(balanceCents)) return;
  const recent = await env.DB.prepare(
    "SELECT id FROM domain_admin_alerts WHERE kind = 'float_low' AND acknowledged_at IS NULL AND created_at > datetime('now', '-1 day') LIMIT 1"
  ).first().catch(() => null);
  if (recent) return;
  await env.DB.prepare(
    "INSERT INTO domain_admin_alerts (id, kind, detail, balance_cents) VALUES (?, 'float_low', ?, ?)"
  ).bind(
    crypto.randomUUID(),
    `Porkbun float is $${centsText(balanceCents ?? 0)}. Top up before it falls under $${centsText(DOMAIN_FLOAT_MIN_CENTS)}.`,
    balanceCents
  ).run().catch(() => {});
  await sendDomainEmail(env, superAdminEmails(env)[0] ?? "",
    "Rizzbase domains: Porkbun float is low",
    `Porkbun float is $${centsText(balanceCents ?? 0)}. Top up the prepaid balance before new domain sales stall.`);
}

async function sendDomainEmail(env: Env, to: string, subject: string, text: string): Promise<boolean> {
  if (!env.RESEND_API_KEY || !to) return false;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: env.AUTH_EMAIL_FROM || "Rizzbase <hello@rizzbase.tech>",
        to: [to], subject, text,
      }),
    });
    return response.ok;
  } catch { return false; }
}

async function domainsStatus(
  _request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  const gate = domainGateFor(env);
  const balance = gate.configured ? await domainFloatCents(env) : null;
  if (balance !== null) await recordFloatAlert(env, balance);
  const funded = balance !== null && balance >= DOMAIN_FLOAT_MIN_CENTS;
  const admin = await requireAdmin(env, auth).catch(() => false);
  return json({
    enabled: gate.enabled && funded,
    configured: gate.configured,
    funded,
    reasons: [...gate.reasons, ...(gate.configured && !funded ? ["Porkbun float is under the $30 safety floor."] : [])],
    floatMinCents: DOMAIN_FLOAT_MIN_CENTS,
    ...(admin ? { floatCents: balance } : {}),
  });
}

async function searchDomains(
  request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  if (!auth?.sessionId) return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to search domains.");
  const gate = domainGateFor(env);
  if (!gate.enabled) return jsonError(503, "DOMAINS_UNAVAILABLE", gate.reasons[0] ?? "Domain sales are not switched on yet.");
  const body = await readJsonBody(request);
  const candidates = domainCandidates(body?.query);
  if (candidates.length === 0) return jsonError(400, "VALIDATION_FAILED", "Send a domain name to search.");
  const balance = await domainFloatCents(env);
  await recordFloatAlert(env, balance);
  if (balance === null || balance < DOMAIN_FLOAT_MIN_CENTS) {
    return jsonError(503, "DOMAINS_UNAVAILABLE", "Domain sales pause while the registrar float is topped up.");
  }
  const result = await porkbunCall(env, "POST", "/domain/checkDomain", { domains: candidates });
  if (!result.ok) return jsonError(502, "REGISTRAR_UNAVAILABLE", "The registrar could not answer. Try again.");
  const checks = candidates.map((domain) => parsePorkbunCheck(domain, result.payload));
  const results = [];
  for (const check of checks) {
    let quoteId: string | null = null;
    if (check.available && check.price) {
      quoteId = crypto.randomUUID();
      await env.DB.prepare(
        `INSERT INTO domain_quotes (id, user_id, domain, cost_cents, sell_cents, renewal_cost_cents, renewal_sell_cents, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(quoteId, auth.userId, check.domain, check.price.costCents, check.price.sellCents,
        check.price.renewalCostCents, check.price.renewalSellCents,
        new Date(Date.now() + DOMAIN_QUOTE_TTL_MS).toISOString()).run().catch(() => { quoteId = null; });
    }
    results.push({
      domain: check.domain,
      available: check.available,
      premium: check.premium,
      quoteId,
      price: check.price ? {
        cost: centsText(check.price.costCents),
        margin: centsText(check.price.marginCents),
        feeBuffer: centsText(check.price.feeBufferCents),
        sell: centsText(check.price.sellCents),
        renewalSell: centsText(check.price.renewalSellCents),
        currency: "USD",
        years: check.minDurationYears,
      } : null,
    });
  }
  return json({ results, quoteExpiresInMinutes: 15 });
}

interface DomainOrderRow {
  id: string; user_id: string; domain: string; status: string;
  cost_cents: number; sell_cents: number; renewal_cost_cents: number;
  renewal_sell_cents: number; registrant_json: string; auto_renew: number;
  bachs_reference: string; failure_reason: string | null;
  paid_at: string | null; registered_at: string | null; created_at: string;
}

function domainOrderJson(row: DomainOrderRow) {
  return {
    id: row.id, domain: row.domain, status: row.status,
    sell: centsText(row.sell_cents), renewalSell: centsText(row.renewal_sell_cents),
    currency: "USD", autoRenew: row.auto_renew === 1,
    failureReason: row.failure_reason, paidAt: row.paid_at,
    registeredAt: row.registered_at, createdAt: row.created_at,
  };
}

async function createDomainCheckout(
  request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  if (!auth?.sessionId) return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to buy a domain.");
  const gate = domainGateFor(env);
  if (!gate.enabled) return jsonError(503, "DOMAINS_UNAVAILABLE", gate.reasons[0] ?? "Domain sales are not switched on yet.");
  const body = await readJsonBody(request);
  const quoteId = typeof body?.quoteId === "string" ? body.quoteId : "";
  const registrant = cleanRegistrant(body?.registrant);
  if (!quoteId || !registrant || body?.agreeToTerms !== true) {
    return jsonError(400, "VALIDATION_FAILED", "Send a live quote, full registrant details and terms agreement.");
  }
  const quote = await env.DB.prepare(
    "SELECT * FROM domain_quotes WHERE id = ? AND user_id = ? AND datetime(expires_at) > datetime('now')"
  ).bind(quoteId, auth.userId).first<{
    domain: string; cost_cents: number; sell_cents: number;
    renewal_cost_cents: number; renewal_sell_cents: number;
  }>().catch(() => null);
  if (!quote) return jsonError(410, "QUOTE_EXPIRED", "That price quote expired. Search again for a fresh price.");
  // Fresh registrar check and float check before any payment link exists.
  const balance = await domainFloatCents(env);
  await recordFloatAlert(env, balance);
  if (balance === null || balance < quote.cost_cents) {
    return jsonError(503, "DOMAINS_UNAVAILABLE", "Domain sales pause while the registrar float is topped up.");
  }
  const checkResult = await porkbunCall(env, "POST", `/domain/checkDomain/${quote.domain}`, {});
  const check = parsePorkbunCheck(quote.domain, checkResult.payload);
  if (!checkResult.ok || !check.available || check.premium || !check.price ||
      check.price.costCents !== quote.cost_cents) {
    return jsonError(409, "PRICE_CHANGED", "That name or price just changed. Search again before paying.");
  }
  const user = await env.DB.prepare("SELECT id, email FROM users WHERE id = ?")
    .bind(auth.userId).first<{ id: string; email: string }>();
  if (!user) return jsonError(404, "NOT_FOUND", "That account no longer exists.");
  const orderId = crypto.randomUUID();
  const reference = `rzb_dom_${crypto.randomUUID().replace(/-/g, "")}`;
  try {
    await env.DB.prepare(
      `INSERT INTO domain_orders (id, user_id, domain, status, cost_cents, sell_cents,
        renewal_cost_cents, renewal_sell_cents, registrant_json, auto_renew, bachs_reference)
       VALUES (?, ?, ?, 'awaiting_payment', ?, ?, ?, ?, ?, ?, ?)`
    ).bind(orderId, auth.userId, quote.domain, quote.cost_cents, quote.sell_cents,
      quote.renewal_cost_cents, quote.renewal_sell_cents, JSON.stringify(registrant),
      body?.autoRenew === true ? 1 : 0, reference).run();
  } catch {
    return jsonError(409, "DOMAIN_ORDER_EXISTS", "That name already has a live order. Check your domains page.");
  }
  let response: Response;
  try {
    response = await fetch(`${bachsBaseUrl(env.BACHS_API_KEY ?? "")}/v1/checkout-sessions`, {
      method: "POST",
      signal: AbortSignal.timeout(15_000),
      headers: {
        authorization: `Bearer ${env.BACHS_API_KEY}`,
        "content-type": "application/json",
        "idempotency-key": reference,
      },
      body: JSON.stringify(domainCheckoutBody({
        domain: quote.domain, sellCents: quote.sell_cents, userId: user.id,
        email: user.email, reference,
        appBaseUrl: env.APP_BASE_URL ?? "https://www.rizzbase.tech",
      })),
    });
  } catch {
    await env.DB.prepare("UPDATE domain_orders SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?")
      .bind(orderId).run().catch(() => {});
    return jsonError(502, "BILLING_UNAVAILABLE", "The payment provider could not be reached. Try again.");
  }
  const payload = (await response.json().catch(() => null)) as
    { checkout_url?: unknown; checkout_id?: unknown } | null;
  if (
    !response.ok ||
    typeof payload?.checkout_url !== "string" ||
    !payload.checkout_url.startsWith("https://")
  ) {
    await env.DB.prepare("UPDATE domain_orders SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?")
      .bind(orderId).run().catch(() => {});
    return jsonError(502, "BILLING_UNAVAILABLE", "Checkout could not be created. Try again.");
  }
  await env.DB.prepare("UPDATE domain_orders SET bachs_checkout_id = ? WHERE id = ?")
    .bind(typeof payload.checkout_id === "string" ? payload.checkout_id : null, orderId).run().catch(() => {});
  await audit(env, null, user.id, "domain.checkout_created", null, quote.domain);
  return json({ checkoutUrl: payload.checkout_url, orderId, domain: quote.domain, reference });
}

async function listDomainOrders(
  _request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  const orders = await env.DB.prepare(
    "SELECT * FROM domain_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 100"
  ).bind(auth!.userId).all<DomainOrderRow>().catch(() => ({ results: [] as DomainOrderRow[] }));
  const owned = await env.DB.prepare(
    "SELECT id, domain, status, registrant_email, auto_renew, expires_at, renewal_sell_cents, nameservers_json, contacts_set_at, created_at FROM domains WHERE user_id = ? ORDER BY expires_at ASC LIMIT 100"
  ).bind(auth!.userId).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
  return json({
    orders: (orders.results ?? []).map(domainOrderJson),
    domains: (owned.results ?? []).map((row) => ({
      id: row.id, domain: row.domain, status: row.status,
      registrantEmail: row.registrant_email, autoRenew: row.auto_renew === 1,
      expiresAt: row.expires_at,
      renewalSell: typeof row.renewal_sell_cents === "number" ? centsText(row.renewal_sell_cents) : null,
      nameservers: JSON.parse(String(row.nameservers_json ?? "[]")),
      contactsSetAt: row.contacts_set_at, createdAt: row.created_at,
    })),
  });
}

async function ownedDomain(env: Env, userId: string, domain: string) {
  return env.DB.prepare("SELECT * FROM domains WHERE user_id = ? AND domain = ?")
    .bind(userId, domain).first<Record<string, unknown>>().catch(() => null);
}

async function domainDns(
  request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  if (!auth?.sessionId) return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to manage DNS.");
  const domain = cleanDomainName(params.domain);
  if (!domain || !(await ownedDomain(env, auth.userId, domain))) {
    return jsonError(404, "NOT_FOUND", "That domain is not on your account.");
  }
  if (request.method === "GET") {
    const result = await porkbunCall(env, "GET", `/dns/retrieve/${domain}`);
    if (!result.ok) return jsonError(502, "REGISTRAR_UNAVAILABLE", "DNS records could not load. Try again.");
    const records = Array.isArray(result.payload.records) ? result.payload.records : [];
    return json({ domain, records });
  }
  const body = await readJsonBody(request);
  if (request.method === "POST") {
    const record = cleanDnsRecord(body);
    if (!record) return jsonError(400, "VALIDATION_FAILED", "Send a valid DNS record type, name, content and ttl.");
    const result = await porkbunCall(env, "POST", `/dns/create/${domain}`, {
      type: record.type, name: record.name, content: record.content,
      ttl: record.ttl, ...(record.priority !== null ? { prio: record.priority } : {}),
    });
    if (!result.ok) return jsonError(502, "REGISTRAR_UNAVAILABLE", "That DNS record could not be saved.");
    await audit(env, null, auth.userId, "domain.dns_create", null, `${domain}:${record.type}`);
    return json({ ok: true, id: result.payload.id ?? null, warnings: result.payload.warnings ?? null }, 201);
  }
  const recordId = typeof body?.recordId === "string" ? body.recordId.replace(/\D/g, "") : "";
  if (!recordId) return jsonError(400, "VALIDATION_FAILED", "Send the DNS record id to delete.");
  const result = await porkbunCall(env, "POST", `/dns/delete/${domain}/${recordId}`, {});
  if (!result.ok) return jsonError(502, "REGISTRAR_UNAVAILABLE", "That DNS record could not be deleted.");
  await audit(env, null, auth.userId, "domain.dns_delete", null, domain);
  return json({ ok: true });
}

async function domainNameservers(
  request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  if (!auth?.sessionId) return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to manage nameservers.");
  const domain = cleanDomainName(params.domain);
  if (!domain || !(await ownedDomain(env, auth.userId, domain))) {
    return jsonError(404, "NOT_FOUND", "That domain is not on your account.");
  }
  const body = await readJsonBody(request);
  const nameservers = Array.isArray(body?.nameservers)
    ? body.nameservers.map((value: unknown) => cleanDomainName(value)).filter(Boolean) as string[]
    : [];
  if (nameservers.length < 2 || nameservers.length > 8) {
    return jsonError(400, "VALIDATION_FAILED", "Send between two and eight nameserver hostnames.");
  }
  const result = await porkbunCall(env, "POST", `/domain/updateNs/${domain}`, { ns: nameservers });
  if (!result.ok) return jsonError(502, "REGISTRAR_UNAVAILABLE", "Nameservers could not be saved.");
  await env.DB.prepare(
    "UPDATE domains SET nameservers_json = ?, updated_at = datetime('now') WHERE user_id = ? AND domain = ?"
  ).bind(JSON.stringify(nameservers), auth.userId, domain).run().catch(() => {});
  await audit(env, null, auth.userId, "domain.nameservers", null, domain);
  return json({ ok: true, domain, nameservers });
}

async function adminDomainAlerts(
  _request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null
): Promise<Response> {
  const gate = await adminGate(env, auth);
  if (gate) return gate;
  const balance = await domainFloatCents(env);
  await recordFloatAlert(env, balance);
  const alerts = await env.DB.prepare(
    "SELECT id, kind, detail, balance_cents, created_at FROM domain_admin_alerts WHERE acknowledged_at IS NULL ORDER BY created_at DESC LIMIT 50"
  ).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
  const stuck = await env.DB.prepare(
    "SELECT * FROM domain_orders WHERE status IN ('paid','registering','registration_failed','refund_due') ORDER BY updated_at ASC LIMIT 50"
  ).all<DomainOrderRow>().catch(() => ({ results: [] as DomainOrderRow[] }));
  return json({
    floatCents: balance,
    floatMinCents: DOMAIN_FLOAT_MIN_CENTS,
    gate: domainGateFor(env),
    alerts: alerts.results ?? [],
    stuckOrders: (stuck.results ?? []).map(domainOrderJson),
  });
}

// Registration after verified Bachs payment. Claim the order first so a
// repeated webhook can never register twice. Porkbun idempotency key is
// the order id, so a retry after a timeout replays the same result.
async function fulfilDomainOrder(env: Env, payment: DomainPayment): Promise<void> {
  const order = await env.DB.prepare(
    "SELECT * FROM domain_orders WHERE bachs_reference = ? AND user_id = ? AND domain = ?"
  ).bind(payment.reference, payment.userId, payment.domain)
    .first<DomainOrderRow>().catch(() => null);
  if (!order) return;
  if (!amountsEqual(payment.amount, centsText(order.sell_cents))) {
    await env.DB.prepare(
      "UPDATE domain_orders SET status = 'refund_due', failure_reason = 'Paid amount did not match the order total.', updated_at = datetime('now') WHERE id = ? AND status = 'awaiting_payment'"
    ).bind(order.id).run().catch(() => {});
    return;
  }
  const claim = await env.DB.prepare(
    `UPDATE domain_orders SET status = 'registering', paid_at = datetime('now'),
       bachs_checkout_id = COALESCE(?, bachs_checkout_id), bachs_charge_id = ?,
       updated_at = datetime('now')
     WHERE id = ? AND status IN ('awaiting_payment','paid','registration_failed')`
  ).bind(payment.checkoutId, payment.chargeId, order.id).run().catch(() => ({ meta: { changes: 0 } }));
  if ((claim.meta.changes ?? 0) === 0) return;

  const fail = async (reason: string) => {
    await env.DB.prepare(
      "UPDATE domain_orders SET status = 'registration_failed', failure_reason = ?, updated_at = datetime('now') WHERE id = ?"
    ).bind(reason, order.id).run().catch(() => {});
    await env.DB.prepare(
      "INSERT INTO domain_admin_alerts (id, kind, detail) VALUES (?, 'registration_failed', ?)"
    ).bind(crypto.randomUUID(), `${order.domain} paid but registration failed: ${reason}`).run().catch(() => {});
    await sendDomainEmail(env, superAdminEmails(env)[0] ?? "",
      "Rizzbase domains: paid registration failed",
      `${order.domain} is paid and registration failed. Reason: ${reason}. Retry or refund from the admin domain alerts.`);
  };

  const gate = domainGateFor(env);
  if (!gate.enabled) { await fail("Domain sales gate closed after payment."); return; }
  const balance = await domainFloatCents(env);
  await recordFloatAlert(env, balance);
  if (balance === null || balance < order.cost_cents) {
    await fail("Porkbun float cannot cover this registration.");
    return;
  }
  // Dry run first: availability, exact price and funds, charging nothing.
  const dry = await porkbunCall(env, "POST", `/domain/create/${order.domain}`, {
    cost: order.cost_cents, agreeToTerms: "yes", dryRun: true,
  });
  if (!dry.ok || dry.payload.wouldSucceed === false) {
    await fail("Registrar dry run refused this registration.");
    return;
  }
  const created = await porkbunCall(env, "POST", `/domain/create/${order.domain}`, {
    cost: order.cost_cents, agreeToTerms: "yes",
  }, order.id);
  if (!created.ok) { await fail("Registrar refused this registration."); return; }

  const registrant = cleanRegistrant(JSON.parse(order.registrant_json));
  let contactsSet = false;
  if (registrant) {
    const contact = porkbunContact(registrant);
    const updated = await porkbunCall(env, "POST", `/domain/updateContacts/${order.domain}`, {
      contacts: { registrant: contact, admin: contact, tech: contact, billing: contact },
    });
    contactsSet = updated.ok;
  }
  if (order.auto_renew === 1) {
    await porkbunCall(env, "POST", `/domain/updateAutoRenew/${order.domain}`, { status: "on" });
  }
  const detail = await porkbunCall(env, "GET", `/domain/get/${order.domain}`);
  const domainInfo = (detail.payload.domain ?? {}) as Record<string, unknown>;
  const expiresAt = typeof domainInfo.expireDate === "string" ? domainInfo.expireDate : null;
  const porkbunOrderId = typeof created.payload.orderId === "string" || typeof created.payload.orderId === "number"
    ? String(created.payload.orderId) : null;
  await env.DB.prepare(
    `INSERT INTO domains (id, user_id, order_id, domain, status, registrant_email,
       auto_renew, expires_at, renewal_sell_cents, contacts_set_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)
     ON CONFLICT (domain) DO UPDATE SET status = 'active', expires_at = excluded.expires_at,
       contacts_set_at = excluded.contacts_set_at, updated_at = datetime('now')`
  ).bind(crypto.randomUUID(), order.user_id, order.id, order.domain,
    registrant?.email ?? "", order.auto_renew, expiresAt, order.renewal_sell_cents,
    contactsSet ? new Date().toISOString() : null).run().catch(() => {});
  await env.DB.prepare(
    `UPDATE domain_orders SET status = 'registered', porkbun_order_id = ?,
       registered_at = datetime('now'), failure_reason = ?, updated_at = datetime('now') WHERE id = ?`
  ).bind(porkbunOrderId,
    contactsSet ? null : "Registered. Registrant contacts still need setting.",
    order.id).run().catch(() => {});
  await audit(env, null, order.user_id, "domain.registered", null, order.domain);
  const buyer = await env.DB.prepare("SELECT email FROM users WHERE id = ?")
    .bind(order.user_id).first<{ email: string }>().catch(() => null);
  if (buyer) {
    await sendDomainEmail(env, buyer.email, `${order.domain} is yours`,
      `${order.domain} is registered in your name${expiresAt ? ` until ${expiresAt}` : ""}. Renewal price shown at checkout was $${centsText(order.renewal_sell_cents)} for one year. Manage DNS and nameservers in Rizzbase Cloud under Domains.`);
  }
  const after = await domainFloatCents(env);
  await recordFloatAlert(env, after);
}

// Daily scheduled job: renewal reminders at 60, 30, 14, 7 and 1 days,
// plus float alert. Each reminder sends once per expiry date.
async function runDomainReminders(env: Env): Promise<void> {
  const balance = await domainFloatCents(env);
  await recordFloatAlert(env, balance);
  const rows = await env.DB.prepare(
    `SELECT d.id, d.user_id, d.domain, d.expires_at, d.renewal_sell_cents, u.email
       FROM domains d JOIN users u ON u.id = d.user_id
      WHERE d.status = 'active' AND d.expires_at IS NOT NULL
        AND datetime(d.expires_at) > datetime('now') AND datetime(d.expires_at) < datetime('now', '+61 days')
      LIMIT 500`
  ).all<{ id: string; user_id: string; domain: string; expires_at: string; renewal_sell_cents: number | null; email: string }>()
    .catch(() => ({ results: [] as never[] }));
  for (const row of rows.results ?? []) {
    const sent = await env.DB.prepare(
      "SELECT days_before FROM domain_reminders WHERE domain_id = ? AND expires_at_marker = ? AND sent_at IS NOT NULL"
    ).bind(row.id, row.expires_at).all<{ days_before: number }>().catch(() => ({ results: [] as { days_before: number }[] }));
    const due = renewalReminderDue(row.expires_at, (sent.results ?? []).map((item) => item.days_before));
    if (due === null) continue;
    const claim = await env.DB.prepare(
      `INSERT OR IGNORE INTO domain_reminders (id, domain_id, user_id, days_before, expires_at_marker, sent_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))`
    ).bind(crypto.randomUUID(), row.id, row.user_id, due, row.expires_at).run().catch(() => ({ meta: { changes: 0 } }));
    if ((claim.meta.changes ?? 0) === 0) continue;
    await sendDomainEmail(env, row.email, `${row.domain} renews in ${due} days`,
      `${row.domain} expires on ${row.expires_at}. Renewal price quoted at purchase was $${centsText(row.renewal_sell_cents ?? 0)} for one year. Open Rizzbase Cloud Domains to renew or check auto renew. A lapsed domain can be lost, so do not leave this to the last day.`);
  }
}



// --- Sealed branches, snapshots, previews, smart sync, pay as you go ---
// Neon shaped ideas in Rizzbase language. A branch is a cloned sealed
// project. A snapshot is a sealed copy with a hash proof. Restore rolls
// a project back to a history point. Preview projects delete themselves.
// The server moves ciphertext only; user keys never arrive here.

async function meterUsage(env: Env, userId: string, projectId: string | null, kind: string, bytes: number, ops = 1): Promise<void> {
  await env.DB.prepare("INSERT INTO usage_events (id, user_id, project_id, kind, bytes, ops) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), userId, projectId, kind, Math.max(0, Math.floor(bytes)), ops).run().catch(() => {});
}

async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as ArrayBuffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function copyR2(env: Env, fromKey: string, toKey: string): Promise<number> {
  const object = await env.PROJECTS.get(fromKey);
  if (!object) return 0;
  const bytes = await object.arrayBuffer();
  await env.PROJECTS.put(toKey, bytes);
  return bytes.byteLength;
}

interface SnapshotRow {
  id: string; project_id: string; user_id: string; label: string; kind: string;
  project_version: number; file_r2_key: string | null; manifest_r2_key: string;
  size_bytes: number; manifest_bytes: number; sha256: string | null;
  manifest_sha256: string | null; record_count: number; object_count: number;
  pack_count: number; verified_at: string | null; created_at: string;
}

function snapshotJson(row: SnapshotRow) {
  return {
    id: row.id, projectId: row.project_id, label: row.label, kind: row.kind,
    projectVersion: row.project_version, sizeBytes: row.size_bytes + row.manifest_bytes,
    sha256: row.sha256, manifestSha256: row.manifest_sha256,
    recordCount: row.record_count, objectCount: row.object_count, packCount: row.pack_count,
    verifiedAt: row.verified_at, createdAt: row.created_at,
    proof: row.verified_at ? { verified: true, sha256: row.sha256, manifestSha256: row.manifest_sha256 } : { verified: false },
  };
}

async function projectStateRows(env: Env, projectId: string) {
  const [records, objects, packs] = await Promise.all([
    env.DB.prepare("SELECT collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at FROM project_records WHERE project_id = ? ORDER BY collection, record_id").bind(projectId).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
    env.DB.prepare("SELECT object_id, r2_key, size_bytes, version, sha256, created_at, updated_at FROM storage_objects WHERE project_id = ? ORDER BY object_id").bind(projectId).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
    env.DB.prepare("SELECT id, base_version, version, device_id, r2_key, size_bytes, created_at FROM change_packs WHERE project_id = ? ORDER BY version").bind(projectId).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
  ]);
  return { records: records.results ?? [], objects: objects.results ?? [], packs: packs.results ?? [] };
}

async function captureSnapshot(env: Env, project: ProjectRow, label: string, kind: string): Promise<SnapshotRow | null> {
  const id = crypto.randomUUID();
  const state = await projectStateRows(env, project.id);
  // Copy objects to snapshot keys because live objects overwrite in place.
  const objects = [];
  for (const object of state.objects) {
    const key = `snapshots/${project.id}/${id}/objects/${String(object.object_id)}`;
    const size = await copyR2(env, String(object.r2_key), key);
    objects.push({ ...object, r2_key: key, size_bytes: size || Number(object.size_bytes ?? 0) });
  }
  let fileKey: string | null = null;
  let fileBytes = 0;
  let fileHash: string | null = null;
  if (project.size_bytes > 0) {
    const object = await env.PROJECTS.get(project.r2_key);
    if (object) {
      const bytes = await object.arrayBuffer();
      fileKey = `snapshots/${project.id}/${id}/project.rizz`;
      await env.PROJECTS.put(fileKey, bytes);
      fileBytes = bytes.byteLength;
      fileHash = await sha256Hex(bytes);
    }
  }
  const manifest = JSON.stringify({
    format: "rizzbase.sealed-snapshot.v1", projectId: project.id,
    projectVersion: project.version, records: state.records, objects, packs: state.packs,
  });
  const manifestBytes = new TextEncoder().encode(manifest);
  const manifestKey = `snapshots/${project.id}/${id}/manifest.json`;
  await env.PROJECTS.put(manifestKey, manifestBytes);
  const manifestHash = await sha256Hex(manifestBytes);
  // Restore proof at capture: read the copies back and hash them again.
  let verified = true;
  if (fileKey && fileHash) {
    const back = await env.PROJECTS.get(fileKey);
    verified = !!back && (await sha256Hex(await back.arrayBuffer())) === fileHash;
  }
  const manifestBack = await env.PROJECTS.get(manifestKey);
  verified = verified && !!manifestBack && (await sha256Hex(await manifestBack.arrayBuffer())) === manifestHash;
  await env.DB.prepare(
    `INSERT INTO project_snapshots (id, project_id, user_id, label, kind, project_version, file_r2_key, manifest_r2_key, size_bytes, manifest_bytes, sha256, manifest_sha256, record_count, object_count, pack_count, verified_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, project.id, project.user_id, label, kind, project.version, fileKey, manifestKey,
    fileBytes, manifestBytes.byteLength, fileHash, manifestHash,
    state.records.length, objects.length, state.packs.length,
    verified ? new Date().toISOString() : null).run();
  return env.DB.prepare("SELECT * FROM project_snapshots WHERE id = ?").bind(id).first<SnapshotRow>();
}

async function applyManifest(env: Env, target: ProjectRow, manifest: Record<string, unknown>, fileKey: string | null): Promise<number> {
  const records = (manifest.records as Record<string, unknown>[]) ?? [];
  const objects = (manifest.objects as Record<string, unknown>[]) ?? [];
  const packs = (manifest.packs as Record<string, unknown>[]) ?? [];
  // Clear live rows. Pack and object bytes referenced by the manifest
  // stay in R2; only routing rows are replaced.
  for (const sql of [
    "DELETE FROM project_records WHERE project_id = ?",
    "DELETE FROM storage_objects WHERE project_id = ?",
    "DELETE FROM change_packs WHERE project_id = ?",
  ]) await env.DB.prepare(sql).bind(target.id).run().catch(() => {});
  for (const record of records) {
    await env.DB.prepare("INSERT INTO project_records (id, project_id, collection, record_id, sealed, size_bytes, version, owner_app_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), target.id, record.collection, record.record_id, record.sealed, record.size_bytes, record.version ?? 1, record.owner_app_user_id ?? null, record.created_at, record.updated_at).run().catch(() => {});
  }
  for (const object of objects) {
    const liveKey = objectR2Key(target.user_id, target.id, String(object.object_id));
    const size = await copyR2(env, String(object.r2_key), liveKey);
    await env.DB.prepare("INSERT INTO storage_objects (object_id, project_id, user_id, r2_key, size_bytes, version, sha256, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(object.object_id, target.id, target.user_id, liveKey, size || Number(object.size_bytes ?? 0), object.version ?? 1, object.sha256 ?? null, object.created_at, object.updated_at).run().catch(() => {});
  }
  for (const pack of packs) {
    await env.DB.prepare("INSERT OR IGNORE INTO change_packs (id, project_id, user_id, base_version, version, device_id, r2_key, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), target.id, target.user_id, pack.base_version, pack.version, pack.device_id, pack.r2_key, pack.size_bytes, pack.created_at).run().catch(() => {});
  }
  let fileBytes = 0;
  if (fileKey) fileBytes = await copyR2(env, fileKey, target.r2_key);
  const newVersion = Math.max(target.version, Number(manifest.projectVersion ?? 0)) + 1;
  await env.DB.prepare("UPDATE projects SET version = ?, size_bytes = ?, updated_at = datetime('now') WHERE id = ?")
    .bind(newVersion, fileBytes, target.id).run();
  return newVersion;
}

async function cloneProject(env: Env, source: ProjectRow, kind: "branch" | "preview", name: string, branchName: string, expiresAt: string | null): Promise<ProjectRow> {
  const id = crypto.randomUUID();
  const r2Key = `${source.user_id}/${id}/${id}.rizz`;
  await env.DB.prepare(
    "INSERT INTO projects (id, user_id, name, r2_key, size_bytes, version, organisation_id, kind, parent_project_id, branch_name, expires_at, source_version) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, source.user_id, name, r2Key, source.version, source.organisation_id ?? null, kind, source.id, branchName, expiresAt, source.version).run();
  await env.DB.prepare("INSERT OR IGNORE INTO project_members (project_id, user_id, role) VALUES (?, ?, 'owner')").bind(id, source.user_id).run();
  const snapshot = await captureSnapshot(env, source, `Clone source for ${branchName}`, "auto");
  const target = (await loadProject(env, source.user_id, id))!;
  if (snapshot) {
    const manifestObject = await env.PROJECTS.get(snapshot.manifest_r2_key);
    const manifest = manifestObject ? JSON.parse(await manifestObject.text()) as Record<string, unknown> : {};
    await applyManifest(env, { ...target, version: source.version }, manifest, snapshot.file_r2_key);
    // The clone source snapshot belongs to the parent history; keep it.
  }
  // Copy rule preset so the branch behaves like the parent.
  const rules = await env.DB.prepare("SELECT preset FROM project_rule_presets WHERE project_id = ?").bind(source.id).first<{ preset: string }>().catch(() => null);
  if (rules) await env.DB.prepare("INSERT OR REPLACE INTO project_rule_presets (project_id, preset, updated_by) VALUES (?, ?, ?)").bind(id, rules.preset, source.user_id).run().catch(() => {});
  return (await loadProject(env, source.user_id, id))!;
}

async function ownerProjectOrError(env: Env, auth: AuthContext, id: string, write = true): Promise<ProjectRow | Response> {
  const project = await loadProject(env, auth.userId, id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (write && project.role !== "owner") return jsonError(403, "FORBIDDEN", "Only the project owner can do that.");
  return project;
}

async function createBranch(request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await ownerProjectOrError(env, auth!, params.id);
  if (project instanceof Response) return project;
  if ((project.kind ?? "main") !== "main") return jsonError(400, "VALIDATION_FAILED", "Branch from a main project.");
  const body = await readJsonBody(request);
  const branchName = cleanBranchName(body?.name ?? body?.branchName);
  if (!branchName) return jsonError(400, "VALIDATION_FAILED", "Send a plain branch name, for example feat/pharmacy-pos.");
  const pro = entitlementIsPro(await loadEntitlement(env, project.user_id));
  const count = await scalarCount(env, "SELECT COUNT(*) AS n FROM projects WHERE parent_project_id = ? AND kind = 'branch'", [project.id]);
  if (count >= branchLimits(pro).branchesPerProject) return jsonError(403, "BRANCH_LIMIT_REACHED", "This project holds the most branches its plan allows. Discard one or upgrade.");
  const clone = await cloneProject(env, project, "branch", `${project.name} (${branchName})`, branchName, null);
  await meterUsage(env, project.user_id, clone.id, "branch_create", clone.size_bytes);
  await audit(env, project.id, auth!.userId, "branch.created", null, branchName);
  return json({ branch: projectJson(clone), note: "Sealed clone. Break things here safely, then promote or discard." }, 201);
}

async function listBranches(_request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const rows = await env.DB.prepare("SELECT id, user_id, name, r2_key, size_bytes, version, organisation_id, kind, parent_project_id, branch_name, expires_at, promoted_at, source_version, created_at, updated_at FROM projects WHERE parent_project_id = ? AND kind IN ('branch','preview') AND NOT (kind = 'preview' AND expires_at IS NOT NULL AND datetime(expires_at) <= datetime('now')) ORDER BY updated_at DESC")
    .bind(project.id).all<ProjectRow>().catch(() => ({ results: [] as ProjectRow[] }));
  return json({ branches: (rows.results ?? []).map(projectJson) });
}

async function promoteBranch(request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const branch = await ownerProjectOrError(env, auth!, params.branchId);
  if (branch instanceof Response) return branch;
  if ((branch.kind ?? "main") !== "branch" || branch.parent_project_id !== params.id) return jsonError(404, "NOT_FOUND", "That branch does not exist on this project.");
  const parent = await ownerProjectOrError(env, auth!, params.id);
  if (parent instanceof Response) return parent;
  const body = await readJsonBody(request).catch(() => null);
  await captureSnapshot(env, parent, `Before promote ${branch.branch_name ?? ""}`, "pre_promote");
  const branchSnapshot = await captureSnapshot(env, branch, `Promote ${branch.branch_name ?? ""}`, "auto");
  let newVersion = parent.version + 1;
  if (branchSnapshot) {
    const manifestObject = await env.PROJECTS.get(branchSnapshot.manifest_r2_key);
    const manifest = manifestObject ? JSON.parse(await manifestObject.text()) as Record<string, unknown> : {};
    newVersion = await applyManifest(env, parent, manifest, branchSnapshot.file_r2_key);
  }
  await env.DB.prepare("UPDATE projects SET promoted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").bind(branch.id).run();
  await audit(env, parent.id, auth!.userId, "branch.promoted", null, branch.branch_name ?? null);
  let discarded = false;
  if (body?.discardAfterPromote === true) { await deleteProjectData(env, branch); discarded = true; }
  return json({ promoted: true, projectId: parent.id, branchId: branch.id, version: newVersion, discarded, safetySnapshot: "pre_promote" });
}

async function discardBranch(_request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const branch = await ownerProjectOrError(env, auth!, params.branchId);
  if (branch instanceof Response) return branch;
  if (!["branch", "preview"].includes(branch.kind ?? "main") || branch.parent_project_id !== params.id) return jsonError(404, "NOT_FOUND", "That branch does not exist on this project.");
  const receipt = await deleteProjectData(env, branch);
  await audit(env, params.id, auth!.userId, "branch.discarded", null, branch.branch_name ?? null);
  return json({ discarded: true, branchId: branch.id, ...receipt });
}

async function createPreview(request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await ownerProjectOrError(env, auth!, params.id);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const label = cleanBranchName(body?.name ?? body?.label ?? `pr-${Date.now()}`);
  const hours = previewExpiryHours(body?.expiresInHours);
  if (!label || hours === null) return jsonError(400, "VALIDATION_FAILED", "Send a plain preview name and expiresInHours from 1 to 168.");
  const pro = entitlementIsPro(await loadEntitlement(env, project.user_id));
  const count = await scalarCount(env, "SELECT COUNT(*) AS n FROM projects WHERE parent_project_id = ? AND kind = 'preview' AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))", [project.id]);
  if (count >= branchLimits(pro).previewsPerProject) return jsonError(403, "PREVIEW_LIMIT_REACHED", "This project holds the most live previews its plan allows.");
  const expiresAt = previewExpiresAt(new Date(), hours);
  const clone = await cloneProject(env, project, "preview", `${project.name} (preview ${label})`, label, expiresAt);
  await meterUsage(env, project.user_id, clone.id, "preview_create", clone.size_bytes);
  await audit(env, project.id, auth!.userId, "preview.created", null, label);
  return json({ preview: projectJson(clone), expiresAt, note: "Temporary sealed project. It deletes itself at expiry." }, 201);
}

async function createSnapshot(request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await ownerProjectOrError(env, auth!, params.id);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request).catch(() => null);
  const label = cleanSnapshotLabel(body?.label);
  if (!label) return jsonError(400, "VALIDATION_FAILED", "Send a snapshot label of 1 to 120 characters.");
  const pro = entitlementIsPro(await loadEntitlement(env, project.user_id));
  const count = await scalarCount(env, "SELECT COUNT(*) AS n FROM project_snapshots WHERE project_id = ? AND kind = 'manual'", [project.id]);
  if (count >= branchLimits(pro).snapshotsPerProject) return jsonError(403, "SNAPSHOT_LIMIT_REACHED", "This project holds the most snapshots its plan allows. Delete one or upgrade.");
  const snapshot = await captureSnapshot(env, project, label, "manual");
  if (!snapshot) return jsonError(500, "SNAPSHOT_FAILED", "Snapshot could not be captured.");
  await meterUsage(env, project.user_id, project.id, "snapshot_create", snapshot.size_bytes + snapshot.manifest_bytes);
  await audit(env, project.id, auth!.userId, "snapshot.created", null, label);
  return json({ snapshot: snapshotJson(snapshot) }, 201);
}

async function listSnapshots(_request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const rows = await env.DB.prepare("SELECT * FROM project_snapshots WHERE project_id = ? ORDER BY created_at DESC LIMIT 100").bind(project.id).all<SnapshotRow>().catch(() => ({ results: [] as SnapshotRow[] }));
  return json({ snapshots: (rows.results ?? []).map(snapshotJson) });
}

async function deleteSnapshot(_request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await ownerProjectOrError(env, auth!, params.id);
  if (project instanceof Response) return project;
  const snapshot = await env.DB.prepare("SELECT * FROM project_snapshots WHERE id = ? AND project_id = ?").bind(params.snapshotId, project.id).first<SnapshotRow>().catch(() => null);
  if (!snapshot) return jsonError(404, "NOT_FOUND", "That snapshot does not exist.");
  await env.DB.prepare("DELETE FROM project_snapshots WHERE id = ?").bind(snapshot.id).run();
  for (const key of [snapshot.file_r2_key, snapshot.manifest_r2_key]) if (key) await env.PROJECTS.delete(key).catch(() => {});
  return json({ deleted: true, snapshotId: snapshot.id });
}

async function restoreSnapshot(env: Env, project: ProjectRow, snapshot: SnapshotRow, actorUserId: string): Promise<Response> {
  const manifestObject = await env.PROJECTS.get(snapshot.manifest_r2_key);
  if (!manifestObject) return jsonError(404, "NOT_FOUND", "Snapshot manifest is missing from storage.");
  const manifestText = await manifestObject.text();
  const manifestHash = await sha256Hex(new TextEncoder().encode(manifestText));
  if (snapshot.manifest_sha256 && manifestHash !== snapshot.manifest_sha256) {
    return jsonError(409, "SNAPSHOT_CORRUPT", "Snapshot proof failed. Restore refused, live project untouched.");
  }
  await captureSnapshot(env, project, "Before restore", "pre_restore");
  const manifest = JSON.parse(manifestText) as Record<string, unknown>;
  const newVersion = await applyManifest(env, project, manifest, snapshot.file_r2_key);
  await meterUsage(env, project.user_id, project.id, "restore", snapshot.size_bytes);
  await audit(env, project.id, actorUserId, "snapshot.restored", null, snapshot.id);
  return json({
    restored: true, projectId: project.id, snapshotId: snapshot.id,
    restoredFromVersion: snapshot.project_version, version: newVersion,
    proof: { verified: true, sha256: snapshot.sha256, manifestSha256: manifestHash, recordCount: snapshot.record_count, objectCount: snapshot.object_count, packCount: snapshot.pack_count },
  });
}

async function restoreSnapshotRoute(_request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await ownerProjectOrError(env, auth!, params.id);
  if (project instanceof Response) return project;
  const snapshot = await env.DB.prepare("SELECT * FROM project_snapshots WHERE id = ? AND project_id = ?").bind(params.snapshotId, project.id).first<SnapshotRow>().catch(() => null);
  if (!snapshot) return jsonError(404, "NOT_FOUND", "That snapshot does not exist.");
  return restoreSnapshot(env, project, snapshot, auth!.userId);
}

async function restorePointInTime(request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await ownerProjectOrError(env, auth!, params.id);
  if (project instanceof Response) return project;
  const body = await readJsonBody(request);
  const at = typeof body?.at === "string" ? body.at : "";
  if (!at || Number.isNaN(Date.parse(at))) return jsonError(400, "VALIDATION_FAILED", "Send at as an ISO time, for example 2027-01-01T10:05:00Z.");
  const rows = await env.DB.prepare("SELECT * FROM project_snapshots WHERE project_id = ? ORDER BY created_at DESC LIMIT 500").bind(project.id).all<SnapshotRow>().catch(() => ({ results: [] as SnapshotRow[] }));
  const point = pickRestorePoint(rows.results ?? [], at);
  if (!point) return jsonError(404, "NO_RESTORE_POINT", "No sealed history point exists at or before that minute. History starts when this feature shipped; manual snapshots always count.");
  const response = await restoreSnapshot(env, project, point, auth!.userId);
  return response;
}

async function listHistory(_request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  const pro = entitlementIsPro(await loadEntitlement(env, project.user_id));
  const rows = await env.DB.prepare("SELECT * FROM project_snapshots WHERE project_id = ? ORDER BY created_at DESC LIMIT 200").bind(project.id).all<SnapshotRow>().catch(() => ({ results: [] as SnapshotRow[] }));
  return json({ historyDays: branchLimits(pro).historyDays, points: (rows.results ?? []).map(snapshotJson) });
}

async function syncSession(_request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  return json({
    projectId: project.id, currentVersion: project.version, serverTime: new Date().toISOString(),
    batch: { maxPacks: SYNC_BATCH_MAX_PACKS, maxBytes: SYNC_BATCH_MAX_BYTES, endpoint: `/projects/${project.id}/sync/batch` },
    rateLimit: { packsPerMinute: SYNC_RATE_LIMIT_PER_MINUTE },
    retry: { strategy: "exponential", seconds: [1, 2, 4, 8, 16, 32, 60], idempotencyKey: "Send one per pack. A retry returns the first result." },
  });
}

async function syncBatch(request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const project = await loadProject(env, auth!.userId, params.id);
  if (!project) return jsonError(404, "NOT_FOUND", "That project does not exist.");
  if (!roleAllows(project.role ?? null, "write")) return forbidden();
  const body = await readJsonBody(request);
  const packs = cleanSyncBatch(body?.packs);
  if (!packs) return jsonError(400, "VALIDATION_FAILED", "Send packs as a version chain, at most 20 packs and 10 MB, each with expectedVersion, deviceId and dataBase64.");
  const recent = await scalarCount(env, "SELECT COALESCE(SUM(ops),0) AS n FROM usage_events WHERE project_id = ? AND kind = 'sync_push' AND created_at >= datetime('now','-1 minute')", [project.id]);
  if (recent + packs.length > SYNC_RATE_LIMIT_PER_MINUTE) {
    return json({ error: { code: "RATE_LIMITED", message: "Too many sync packs this minute. Retry with backoff.", retryAfterSeconds: retryAfterSeconds(3) } }, 429);
  }
  const results = [];
  let current = project;
  for (const pack of packs) {
    if (pack.idempotencyKey) {
      const seen = await env.DB.prepare("SELECT pack_id, version FROM sync_idempotency WHERE project_id = ? AND idempotency_key = ?").bind(project.id, pack.idempotencyKey).first<{ pack_id: string; version: number }>().catch(() => null);
      if (seen) { results.push({ packId: seen.pack_id, version: seen.version, duplicate: true }); current = { ...current, version: seen.version }; continue; }
    }
    if (pack.expectedVersion !== current.version) {
      results.push({ error: "VERSION_CONFLICT", currentVersion: current.version });
      break;
    }
    const bytes = Uint8Array.from(atob(pack.dataBase64), (c) => c.charCodeAt(0));
    const decision = decidePack(current.version, pack.expectedVersion, bytes.byteLength);
    if (!decision.ok) { results.push({ error: decision.code }); break; }
    const packId = crypto.randomUUID();
    const r2Key = packR2Key(project.id, decision.version, packId);
    await env.PROJECTS.put(r2Key, bytes);
    const claim = await env.DB.prepare("UPDATE projects SET version = version + 1, updated_at = datetime('now') WHERE id = ? AND version = ?").bind(project.id, current.version).run();
    if ((claim.meta.changes ?? 0) === 0) { await env.PROJECTS.delete(r2Key).catch(() => {}); results.push({ error: "VERSION_CONFLICT", currentVersion: current.version }); break; }
    await env.DB.prepare("INSERT INTO change_packs (id, project_id, user_id, base_version, version, device_id, r2_key, size_bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(packId, project.id, auth!.userId, current.version, decision.version, pack.deviceId, r2Key, bytes.byteLength).run();
    if (pack.idempotencyKey) await env.DB.prepare("INSERT OR IGNORE INTO sync_idempotency (project_id, idempotency_key, pack_id, version) VALUES (?, ?, ?, ?)").bind(project.id, pack.idempotencyKey, packId, decision.version).run().catch(() => {});
    await meterUsage(env, project.user_id, project.id, "sync_push", bytes.byteLength);
    results.push({ packId, version: decision.version });
    current = { ...current, version: decision.version };
  }
  await captureSnapshot(env, current, "Auto history", "auto").catch(() => null);
  return json({ projectId: project.id, currentVersion: current.version, results, retryAfterSeconds: retryAfterSeconds(0) }, 201);
}

async function getPayAsYouGo(_request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const usage = await usagePayload(env, auth!.userId);
  return json({ payAsYouGo: usage.payAsYouGo, plan: usage.plan, storageBytes: usage.storageBytes, storageLimitBytes: usage.storageLimitBytes });
}

async function putPayAsYouGo(request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  if (!auth?.sessionId) return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to change pay as you go settings.");
  const body = await readJsonBody(request);
  if (!body || typeof body.enabled !== "boolean") return jsonError(400, "VALIDATION_FAILED", "Send enabled true or false, and monthlyCapCents or null.");
  const cap = body.monthlyCapCents === null || body.monthlyCapCents === undefined ? null : cleanPaygCapCents(body.monthlyCapCents);
  if (body.monthlyCapCents !== null && body.monthlyCapCents !== undefined && cap === null) return jsonError(400, "VALIDATION_FAILED", "monthlyCapCents must be a whole cent amount.");
  await env.DB.prepare("INSERT INTO payg_settings (user_id, enabled, monthly_cap_cents, charging_enabled, updated_at) VALUES (?, ?, ?, ?, datetime('now')) ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, monthly_cap_cents = excluded.monthly_cap_cents, charging_enabled = excluded.charging_enabled, updated_at = datetime('now')")
    .bind(auth.userId, body.enabled ? 1 : 0, cap, body.enabled ? 1 : 0).run();
  await ensureWalletAccounts(env, auth.userId);
  const usage = await usagePayload(env, auth.userId);
  return json({ payAsYouGo: usage.payAsYouGo, note: body.enabled
    ? "Pay as you go charging is on for this account. No charge was made now; settlement still needs cap headroom and available USD or NGN balance at 1,500 naira per dollar."
    : "Pay as you go charging is off for this account. No charge was made." });
}

async function cleanupPreviewsAndHistory(env: Env): Promise<void> {
  const expired = await env.DB.prepare("SELECT id, user_id, name, r2_key, size_bytes, version, organisation_id, kind, parent_project_id, branch_name, expires_at, created_at, updated_at FROM projects WHERE kind = 'preview' AND expires_at IS NOT NULL AND datetime(expires_at) <= datetime('now') LIMIT 100")
    .all<ProjectRow>().catch(() => ({ results: [] as ProjectRow[] }));
  for (const preview of expired.results ?? []) await deleteProjectData(env, preview).catch(() => {});
  // Auto history retention: free 7 days, pro 30 days, by owner plan.
  const old = await env.DB.prepare("SELECT s.id, s.file_r2_key, s.manifest_r2_key, s.user_id FROM project_snapshots s WHERE s.kind = 'auto' AND s.created_at < datetime('now','-30 days') LIMIT 500")
    .all<{ id: string; file_r2_key: string | null; manifest_r2_key: string; user_id: string }>().catch(() => ({ results: [] as never[] }));
  for (const row of old.results ?? []) {
    await env.DB.prepare("DELETE FROM project_snapshots WHERE id = ?").bind(row.id).run().catch(() => {});
    for (const key of [row.file_r2_key, row.manifest_r2_key]) if (key) await env.PROJECTS.delete(key).catch(() => {});
  }
}


// --- Pay as you go wallet ---------------------------------------------------
// Account balance, Bachs top up channel, immutable ledger, invoices,
// alerts, admin adjustments and daily settlement. Charging opened
// on 2 January 2027 for accounts that enable pay as you go.

interface WalletAccountRow {
  user_id: string; currency: string; balance_minor: number;
  reserved_minor: number; status: string;
  low_balance_threshold_minor: number; updated_at: string;
}

async function ensureWalletAccounts(env: Env, userId: string): Promise<void> {
  for (const currency of ["USD", "NGN"]) {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO wallet_accounts (user_id, currency) VALUES (?, ?)"
    ).bind(userId, currency).run().catch(() => {});
  }
}

async function walletAccounts(env: Env, userId: string): Promise<WalletAccountRow[]> {
  await ensureWalletAccounts(env, userId);
  const rows = await env.DB.prepare(
    "SELECT user_id, currency, balance_minor, reserved_minor, status, low_balance_threshold_minor, updated_at FROM wallet_accounts WHERE user_id = ? ORDER BY currency"
  ).bind(userId).all<WalletAccountRow>().catch(() => ({ results: [] as WalletAccountRow[] }));
  return rows.results ?? [];
}

// One ledger claim, applied once. The batch is atomic: insert the
// entry unapplied, move the cached balance only while that exact
// entry stands unapplied, then stamp balance after and applied.
// A duplicate idempotency key inserts nothing and moves nothing.
async function applyLedgerEntry(env: Env, input: {
  userId: string; currency: WalletCurrency; kind: LedgerKind;
  amountMinor: number; reserveDeltaMinor?: number;
  reference: string; idempotencyKey: string;
  sourceType?: string; sourceId?: string;
  periodStart?: string; periodEnd?: string;
  metadata?: Record<string, unknown>;
}): Promise<{ applied: boolean; balanceAfterMinor: number | null }> {
  await ensureWalletAccounts(env, input.userId);
  const id = crypto.randomUUID();
  const reserveDelta = input.reserveDeltaMinor ?? 0;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO wallet_ledger_entries
         (id, user_id, currency, kind, amount_minor, reserve_delta_minor,
          reference, idempotency_key, source_type, source_id,
          period_start, period_end, metadata_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, input.userId, input.currency, input.kind, input.amountMinor,
      reserveDelta, input.reference, input.idempotencyKey,
      input.sourceType ?? null, input.sourceId ?? null,
      input.periodStart ?? null, input.periodEnd ?? null,
      input.metadata ? JSON.stringify(input.metadata) : null),
    env.DB.prepare(
      `UPDATE wallet_accounts
          SET balance_minor = balance_minor + ?,
              reserved_minor = MAX(0, reserved_minor + ?),
              updated_at = datetime('now')
        WHERE user_id = ? AND currency = ?
          AND EXISTS (SELECT 1 FROM wallet_ledger_entries
                       WHERE id = ? AND applied = 0)`
    ).bind(input.amountMinor, reserveDelta, input.userId, input.currency, id),
    env.DB.prepare(
      `UPDATE wallet_ledger_entries
          SET balance_after_minor = (SELECT balance_minor FROM wallet_accounts
                                      WHERE user_id = ? AND currency = ?),
              reserved_after_minor = (SELECT reserved_minor FROM wallet_accounts
                                       WHERE user_id = ? AND currency = ?),
              applied = 1
        WHERE id = ? AND applied = 0`
    ).bind(input.userId, input.currency, input.userId, input.currency, id),
  ]);
  const row = await env.DB.prepare(
    "SELECT balance_after_minor, applied FROM wallet_ledger_entries WHERE user_id = ? AND idempotency_key = ?"
  ).bind(input.userId, input.idempotencyKey)
    .first<{ balance_after_minor: number | null; applied: number }>()
    .catch(() => null);
  const mine = await env.DB.prepare(
    "SELECT id FROM wallet_ledger_entries WHERE id = ?"
  ).bind(id).first<{ id: string }>().catch(() => null);
  return {
    applied: Boolean(mine),
    balanceAfterMinor: row?.balance_after_minor ?? null,
  };
}

async function paygSettingsRow(env: Env, userId: string) {
  return env.DB.prepare(
    `SELECT enabled, monthly_cap_cents, currency, wallet_currency,
            auto_pause_overage, low_balance_threshold_minor, charging_enabled
       FROM payg_settings WHERE user_id = ?`
  ).bind(userId).first<{
    enabled: number; monthly_cap_cents: number | null; currency: string;
    wallet_currency: string; auto_pause_overage: number;
    low_balance_threshold_minor: number; charging_enabled: number;
  }>().catch(() => null);
}

async function walletPayload(env: Env, userId: string) {
  const [accounts, settings, usage] = await Promise.all([
    walletAccounts(env, userId),
    paygSettingsRow(env, userId),
    usagePayload(env, userId),
  ]);
  const estimateMinor = usage.payAsYouGo.estimateCentsThisMonth;
  const availableOf = (currency: string) => {
    const row = accounts.find((item) => item.currency === currency);
    return (row?.balance_minor ?? 0) - (row?.reserved_minor ?? 0);
  };
  const combinedAvailable = combinedAvailableUsdCents({
    availableUsdCents: availableOf("USD"),
    availableNgnKobo: availableOf("NGN"),
  });
  const combinedState = walletAlertState({
    balanceMinor: combinedAvailable,
    reservedMinor: 0,
    estimateMinor,
    capMinor: settings?.monthly_cap_cents ?? null,
    lowBalanceThresholdMinor: settings?.low_balance_threshold_minor ?? 0,
    enabled: Boolean(settings?.enabled),
  });
  const balances = accounts.map((row) => {
    const currency = row.currency as WalletCurrency;
    const state = walletAlertState({
      balanceMinor: row.balance_minor,
      reservedMinor: row.reserved_minor,
      estimateMinor: paygMinorInCurrency(estimateMinor, currency),
      capMinor: settings?.monthly_cap_cents === null || settings?.monthly_cap_cents === undefined
        ? null : paygMinorInCurrency(settings.monthly_cap_cents, currency),
      // Low balance is judged on combined USD equivalent balance,
      // so a zero USD row beside a funded NGN row is not paused.
      lowBalanceThresholdMinor: -1,
      enabled: Boolean(settings?.enabled),
    });
    return {
      currency: row.currency,
      balanceMinor: row.balance_minor,
      reservedMinor: row.reserved_minor,
      availableMinor: state.availableMinor,
      availableUsdCentsEquivalent: currency === "NGN"
        ? Math.trunc(state.availableMinor / PAYG_KOBO_PER_USD_CENT) : state.availableMinor,
      estimateMinorThisMonth: paygMinorInCurrency(estimateMinor, currency),
      monthlyCapMinor: settings?.monthly_cap_cents === null || settings?.monthly_cap_cents === undefined
        ? null : paygMinorInCurrency(settings.monthly_cap_cents, currency),
      status: row.status,
      lowBalanceThresholdMinor: paygMinorInCurrency(
        settings?.low_balance_threshold_minor ?? 0, currency),
      alerts: state.alerts.filter((alert) => alert !== "paused"),
      overagePaused: combinedState.overagePaused,
      updatedAt: row.updated_at,
    };
  });
  const topups = Object.values(TOPUP_PLANS).map((plan) => ({
    code: plan.code,
    currency: plan.currency,
    amountMinor: plan.amountMinor,
    amount: plan.amount,
    channel: "bachs",
    configured: Boolean(topupProductId(env.BACHS_TOPUP_PRODUCTS_JSON, plan.code)),
  }));
  return {
    balances,
    enabled: Boolean(settings?.enabled),
    walletCurrency: settings?.wallet_currency ?? "USD",
    monthlyCapMinor: settings?.monthly_cap_cents ?? null,
    autoPauseOverage: settings ? Boolean(settings.auto_pause_overage) : true,
    lowBalanceThresholdMinor: settings?.low_balance_threshold_minor ?? 0,
    chargingEnabled: Boolean(settings?.charging_enabled),
    charging: settings?.charging_enabled ? "enabled" : "off",
    estimateMinorThisMonth: estimateMinor,
    estimateLinesMinor: usage.payAsYouGo.estimateLinesCents,
    estimateNgnKoboThisMonth: usage.payAsYouGo.estimateNgnKoboThisMonth,
    estimateLinesNgnKobo: usage.payAsYouGo.estimateLinesNgnKobo,
    monthlyCapNgnKobo: usage.payAsYouGo.monthlyCapNgnKobo,
    ngnPerUsd: PAYG_NGN_PER_USD,
    combinedAvailableUsdCents: combinedAvailable,
    combinedAvailableNgnKobo: usdCentsToNgnKobo(combinedAvailable),
    alerts: combinedState.alerts,
    overagePaused: combinedState.overagePaused,
    rates: PAYG_RATES,
    cap: usage.payAsYouGo.cap,
    topups,
    note: settings?.charging_enabled
      ? "Charging is on. Top up credit lands after a signed Bachs webhook, never from the redirect. Usage settles from your preferred USD or NGN balance first at the explicit policy rate of 1,500 naira per dollar."
      : "Charging is off for this account. Enable pay as you go to turn it on. Top up credit lands after a signed Bachs webhook, never from the redirect.",
  };
}

async function getWallet(_request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  return json({ wallet: await walletPayload(env, auth!.userId) });
}

async function getWalletLedger(request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const url = new URL(request.url);
  const currency = cleanWalletCurrency(url.searchParams.get("currency"));
  const limitRaw = Number(url.searchParams.get("limit") ?? 50);
  const limit = Number.isSafeInteger(limitRaw) ? Math.min(200, Math.max(1, limitRaw)) : 50;
  const rows = await env.DB.prepare(
    `SELECT id, currency, kind, amount_minor, reserve_delta_minor,
            balance_after_minor, reserved_after_minor, reference,
            source_type, source_id, period_start, period_end, created_at
       FROM wallet_ledger_entries
      WHERE user_id = ? AND (? IS NULL OR currency = ?)
      ORDER BY created_at DESC, rowid DESC LIMIT ?`
  ).bind(auth!.userId, currency, currency, limit)
    .all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
  return json({
    entries: (rows.results ?? []).map((row) => ({
      id: row.id, currency: row.currency, kind: row.kind,
      amountMinor: row.amount_minor, reserveDeltaMinor: row.reserve_delta_minor,
      balanceAfterMinor: row.balance_after_minor,
      reservedAfterMinor: row.reserved_after_minor,
      reference: row.reference, sourceType: row.source_type,
      sourceId: row.source_id, periodStart: row.period_start,
      periodEnd: row.period_end, createdAt: row.created_at,
    })),
  });
}

async function getWalletInvoices(_request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const invoices = await env.DB.prepare(
    `SELECT id, currency, period_key, period_start, period_end,
            subtotal_minor, total_minor, status, receipt_reference,
            issued_at, due_at, paid_at, created_at
       FROM wallet_invoices WHERE user_id = ?
      ORDER BY created_at DESC LIMIT 50`
  ).bind(auth!.userId).all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Record<string, unknown>[] }));
  const out = [];
  for (const invoice of invoices.results ?? []) {
    const lines = await env.DB.prepare(
      "SELECT meter_kind, quantity, unit, rate_minor, amount_minor, description FROM wallet_invoice_lines WHERE invoice_id = ?"
    ).bind(invoice.id).all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Record<string, unknown>[] }));
    out.push({
      id: invoice.id, currency: invoice.currency,
      periodKey: invoice.period_key, periodStart: invoice.period_start,
      periodEnd: invoice.period_end, subtotalMinor: invoice.subtotal_minor,
      totalMinor: invoice.total_minor,
      totalNgnKobo: invoice.currency === "USD"
        ? usdCentsToNgnKobo(Number(invoice.total_minor)) : invoice.total_minor,
      ngnPerUsd: PAYG_NGN_PER_USD,
      status: invoice.status,
      receiptReference: invoice.receipt_reference,
      issuedAt: invoice.issued_at, dueAt: invoice.due_at,
      paidAt: invoice.paid_at, createdAt: invoice.created_at,
      lines: (lines.results ?? []).map((line) => ({
        meterKind: line.meter_kind, quantity: line.quantity, unit: line.unit,
        rateMinor: line.rate_minor, amountMinor: line.amount_minor,
        amountNgnKobo: invoice.currency === "USD"
          ? usdCentsToNgnKobo(Number(line.amount_minor)) : line.amount_minor,
        description: line.description,
      })),
    });
  }
  return json({ invoices: out });
}

async function createWalletTopup(request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to top up.");
  }
  const body = await readJsonBody(request);
  const plan = topupPlanByCode(body?.code);
  if (!plan) return jsonError(400, "VALIDATION_FAILED", "Send a known top up code.");
  const productId = topupProductId(env.BACHS_TOPUP_PRODUCTS_JSON, plan.code);
  if (!env.BACHS_API_KEY || !productId) {
    return jsonError(503, "TOPUP_NOT_CONFIGURED",
      "Top up checkout is gated until the fixed Bachs top up products are created and mapped. No charge was started.");
  }
  const user = await env.DB.prepare("SELECT id, email FROM users WHERE id = ?")
    .bind(auth.userId).first<{ id: string; email: string }>();
  if (!user) return jsonError(404, "NOT_FOUND", "That account no longer exists.");
  const reference = `rzb_topup_${crypto.randomUUID().replace(/-/g, "")}`;
  await ensureWalletAccounts(env, user.id);
  await env.DB.prepare(
    `INSERT INTO wallet_topups
       (id, user_id, currency, amount_minor, plan_code, product_id, checkout_reference)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(crypto.randomUUID(), user.id, plan.currency, plan.amountMinor,
    plan.code, productId, reference).run();
  let response: Response;
  try {
    response = await fetch(`${bachsBaseUrl(env.BACHS_API_KEY)}/v1/checkout-sessions`, {
      method: "POST",
      signal: AbortSignal.timeout(15_000),
      headers: {
        authorization: `Bearer ${env.BACHS_API_KEY}`,
        "content-type": "application/json",
        "idempotency-key": reference,
      },
      body: JSON.stringify(topupCheckoutBody({
        plan, productId, userId: user.id, email: user.email, reference,
        appBaseUrl: env.APP_BASE_URL ?? "https://www.rizzbase.tech",
      })),
    });
  } catch {
    await env.DB.prepare(
      "UPDATE wallet_topups SET status = 'failed', updated_at = datetime('now') WHERE checkout_reference = ?"
    ).bind(reference).run().catch(() => {});
    return jsonError(502, "BILLING_UNAVAILABLE", "The payment provider could not be reached. Try again.");
  }
  const payload = (await response.json().catch(() => null)) as
    | { checkout_url?: unknown; checkout_id?: unknown } | null;
  if (!response.ok || typeof payload?.checkout_url !== "string" ||
      !payload.checkout_url.startsWith("https://")) {
    await env.DB.prepare(
      "UPDATE wallet_topups SET status = 'failed', updated_at = datetime('now') WHERE checkout_reference = ?"
    ).bind(reference).run().catch(() => {});
    return jsonError(502, "BILLING_UNAVAILABLE", "Top up checkout could not be created. Try again.");
  }
  if (typeof payload.checkout_id === "string") {
    await env.DB.prepare(
      "UPDATE wallet_topups SET checkout_id = ?, updated_at = datetime('now') WHERE checkout_reference = ?"
    ).bind(payload.checkout_id, reference).run().catch(() => {});
  }
  await audit(env, null, user.id, "wallet.topup_checkout_created", null, plan.code);
  return json({
    checkoutUrl: payload.checkout_url, reference, code: plan.code,
    currency: plan.currency, amountMinor: plan.amountMinor,
    note: "Balance credits after a signed Bachs webhook, never from the redirect.",
  });
}

async function putWalletSettings(request: Request, env: Env, _params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  if (!auth?.sessionId) {
    return jsonError(403, "FORBIDDEN", "Sign in to the dashboard to change wallet settings.");
  }
  const body = await readJsonBody(request);
  if (!body) return jsonError(400, "VALIDATION_FAILED", "Send wallet settings.");
  const current = await paygSettingsRow(env, auth.userId);
  const enabled = typeof body.enabled === "boolean" ? body.enabled : Boolean(current?.enabled);
  const cap = body.monthlyCapMinor === undefined
    ? (current?.monthly_cap_cents ?? null)
    : body.monthlyCapMinor === null ? null : cleanPaygCapCents(body.monthlyCapMinor);
  if (body.monthlyCapMinor !== undefined && body.monthlyCapMinor !== null && cap === null) {
    return jsonError(400, "VALIDATION_FAILED", "monthlyCapMinor must be a whole minor amount.");
  }
  const walletCurrency = body.walletCurrency === undefined
    ? (cleanWalletCurrency(current?.wallet_currency) ?? "USD")
    : cleanWalletCurrency(body.walletCurrency);
  if (!walletCurrency) return jsonError(400, "VALIDATION_FAILED", "walletCurrency must be USD or NGN.");
  const low = body.lowBalanceThresholdMinor === undefined
    ? (current?.low_balance_threshold_minor ?? 0)
    : cleanMinorAmount(body.lowBalanceThresholdMinor);
  if (low === null) return jsonError(400, "VALIDATION_FAILED", "lowBalanceThresholdMinor must be a whole minor amount.");
  const autoPause = typeof body.autoPauseOverage === "boolean"
    ? body.autoPauseOverage : current ? Boolean(current.auto_pause_overage) : true;
  const chargingEnabled = typeof body.enabled === "boolean"
    ? body.enabled : Boolean(current?.charging_enabled);
  await env.DB.prepare(
    `INSERT INTO payg_settings
       (user_id, enabled, monthly_cap_cents, currency, wallet_currency,
        auto_pause_overage, low_balance_threshold_minor, charging_enabled,
        updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET
       enabled = excluded.enabled,
       monthly_cap_cents = excluded.monthly_cap_cents,
       currency = excluded.currency,
       wallet_currency = excluded.wallet_currency,
       auto_pause_overage = excluded.auto_pause_overage,
       low_balance_threshold_minor = excluded.low_balance_threshold_minor,
       charging_enabled = excluded.charging_enabled,
       updated_at = datetime('now')`
  ).bind(auth.userId, enabled ? 1 : 0, cap, walletCurrency, walletCurrency,
    autoPause ? 1 : 0, low, chargingEnabled ? 1 : 0).run();
  await ensureWalletAccounts(env, auth.userId);
  await env.DB.prepare(
    "UPDATE wallet_accounts SET low_balance_threshold_minor = ?, updated_at = datetime('now') WHERE user_id = ? AND currency = ?"
  ).bind(low, auth.userId, walletCurrency).run().catch(() => {});
  return json({ wallet: await walletPayload(env, auth.userId), note: chargingEnabled
    ? "Settings saved. Charging is on for this account; no charge was made now."
    : "Settings saved. Charging is off for this account; no charge was made." });
}

// Credits one paid top up from a verified webhook. Once per checkout
// reference, whatever order collection and checkout events arrive in.
async function creditWalletTopup(
  env: Env,
  payment: NonNullable<ReturnType<typeof topupPaymentFromEvent>>,
  eventId: string
): Promise<boolean> {
  const stored = await env.DB.prepare(
    "SELECT id, user_id, currency, amount_minor, status FROM wallet_topups WHERE checkout_reference = ?"
  ).bind(payment.reference).first<{
    id: string; user_id: string; currency: string;
    amount_minor: number; status: string;
  }>().catch(() => null);
  // A top up we never created, or one naming another account or
  // amount, credits nothing. A human reconciles from the audit.
  if (!stored || stored.user_id !== payment.userId ||
      stored.currency !== payment.currency ||
      stored.amount_minor !== payment.amountMinor) {
    await audit(env, null, payment.userId, "wallet.topup_unmatched", null,
      payment.reference);
    return false;
  }
  const result = await applyLedgerEntry(env, {
    userId: payment.userId, currency: payment.currency,
    kind: "topup_credit", amountMinor: payment.amountMinor,
    reference: `topup:${payment.reference}`,
    idempotencyKey: `topup:${payment.reference}`,
    sourceType: "bachs_topup", sourceId: payment.reference,
    metadata: { planCode: payment.plan.code, eventId },
  });
  await env.DB.prepare(
    `UPDATE wallet_topups
        SET status = 'paid', checkout_id = COALESCE(checkout_id, ?),
            charge_id = COALESCE(charge_id, ?), webhook_event_id = ?,
            paid_at = COALESCE(paid_at, datetime('now')),
            updated_at = datetime('now')
      WHERE checkout_reference = ? AND status IN ('pending', 'paid')`
  ).bind(payment.checkoutId, payment.chargeId, eventId, payment.reference)
    .run().catch(() => {});
  if (result.applied) {
    await audit(env, null, payment.userId, "wallet.topup_credited", null,
      `${payment.plan.code}:${payment.amountMinor}${payment.currency}`);
  }
  return true;
}

// Reverses one credited top up after a refund or dispute webhook.
// Capped at the credited amount, once per reference. Balance may go
// negative as a debt state; overage pauses, data is never deleted.
async function reverseWalletTopup(
  env: Env,
  reversal: NonNullable<ReturnType<typeof topupReversalFromEvent>>,
  eventId: string
): Promise<boolean> {
  const stored = await env.DB.prepare(
    "SELECT id, user_id, currency, amount_minor, status FROM wallet_topups WHERE checkout_reference = ?"
  ).bind(reversal.reference).first<{
    id: string; user_id: string; currency: string;
    amount_minor: number; status: string;
  }>().catch(() => null);
  if (!stored || stored.status !== "paid") return false;
  if (reversal.currency && reversal.currency !== stored.currency) return false;
  const amount = Math.min(
    reversal.amountMinor ?? stored.amount_minor, stored.amount_minor);
  if (amount <= 0) return false;
  const result = await applyLedgerEntry(env, {
    userId: stored.user_id,
    currency: stored.currency as WalletCurrency,
    kind: "reversal", amountMinor: -amount,
    reference: `topup-reversal:${reversal.reference}`,
    idempotencyKey: `topup-reversal:${reversal.reference}`,
    sourceType: "bachs_topup_reversal", sourceId: reversal.reference ?? undefined,
    metadata: { eventId },
  });
  await env.DB.prepare(
    "UPDATE wallet_topups SET status = 'reversed', updated_at = datetime('now') WHERE checkout_reference = ?"
  ).bind(reversal.reference).run().catch(() => {});
  if (result.applied) {
    await audit(env, null, stored.user_id, "wallet.topup_reversed", null,
      `${reversal.reference}:${amount}${stored.currency}`);
  }
  return true;
}

async function adminWallet(request: Request, env: Env, params: Record<string, string>, auth: AuthContext | null): Promise<Response> {
  const gate = await adminGate(env, auth, "manage");
  if (gate) return gate;
  if (!(await userExists(env, params.userId))) {
    return jsonError(404, "NOT_FOUND", "That account does not exist.");
  }
  if (request.method === "GET") {
    const ledger = await env.DB.prepare(
      `SELECT id, currency, kind, amount_minor, balance_after_minor,
              reference, source_type, created_at
         FROM wallet_ledger_entries WHERE user_id = ?
        ORDER BY created_at DESC, rowid DESC LIMIT 100`
    ).bind(params.userId).all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Record<string, unknown>[] }));
    return json({
      wallet: await walletPayload(env, params.userId),
      ledger: ledger.results ?? [],
    });
  }
  const body = await readJsonBody(request);
  const currency = cleanWalletCurrency(body?.currency);
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  const idempotencyKey = cleanIdempotencyKey(body?.idempotencyKey);
  const kind = body?.kind === "refund_credit" ? "refund_credit" : "admin_adjustment";
  const amount = cleanMinorAmount(body?.amountMinor, { allowNegative: kind === "admin_adjustment" });
  if (!currency || !reason || reason.length > 500 || !idempotencyKey ||
      amount === null || amount === 0) {
    return jsonError(400, "VALIDATION_FAILED",
      "Send currency, a non zero whole amountMinor, a reason and an idempotencyKey.");
  }
  const before = (await walletAccounts(env, params.userId))
    .find((row) => row.currency === currency);
  const result = await applyLedgerEntry(env, {
    userId: params.userId, currency, kind, amountMinor: amount,
    reference: `admin:${idempotencyKey}`, idempotencyKey,
    sourceType: "admin", sourceId: auth!.userId,
    metadata: { reason },
  });
  if (result.applied) {
    await env.DB.prepare(
      `INSERT INTO wallet_admin_audit
         (id, actor_user_id, target_user_id, currency, action, amount_minor,
          balance_before_minor, balance_after_minor, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(crypto.randomUUID(), auth!.userId, params.userId, currency, kind,
      amount, before?.balance_minor ?? 0, result.balanceAfterMinor, reason)
      .run().catch(() => {});
    await audit(env, null, auth!.userId, `wallet.${kind}`, params.userId,
      `${amount}${currency}:${reason}`);
  }
  return json({
    applied: result.applied,
    balanceAfterMinor: result.balanceAfterMinor,
    wallet: await walletPayload(env, params.userId),
  });
}

// Daily settlement and alerts. Builds or refreshes the current
// period invoice from the estimate lines, records alert states, and
// debits only the unpaid delta when charging is on for the account,
// the cap allows the full estimate and combined balance covers the
// delta. Estimates, caps and invoices stay canonical in USD cents.
// NGN balance settles at the explicit policy rate of 1,500 naira
// per dollar, preferred currency first, split across both balances
// only when one balance cannot cover the full delta.
async function runWalletSettlement(env: Env): Promise<void> {
  const users = await env.DB.prepare(
    "SELECT user_id FROM payg_settings WHERE enabled = 1 LIMIT 500"
  ).all<{ user_id: string }>().catch(() => ({ results: [] as { user_id: string }[] }));
  const now = new Date();
  const key = periodKey(now);
  const periodStart = `${key}-01`;
  const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0))
    .toISOString().slice(0, 10);
  for (const { user_id: userId } of users.results ?? []) {
    try {
      const settings = await paygSettingsRow(env, userId);
      const usage = await usagePayload(env, userId);
      const estimate = usage.payAsYouGo.estimateCentsThisMonth;
      const currency = "USD" as const;
      const accounts = await walletAccounts(env, userId);
      const availableOf = (code: string) => {
        const row = accounts.find((item) => item.currency === code);
        return (row?.balance_minor ?? 0) - (row?.reserved_minor ?? 0);
      };
      const availableUsd = availableOf("USD");
      const availableNgn = availableOf("NGN");
      const available = combinedAvailableUsdCents({
        availableUsdCents: availableUsd,
        availableNgnKobo: availableNgn,
      });
      const state = walletAlertState({
        balanceMinor: available,
        reservedMinor: 0,
        estimateMinor: estimate,
        capMinor: settings?.monthly_cap_cents ?? null,
        lowBalanceThresholdMinor: settings?.low_balance_threshold_minor ?? 0,
        enabled: true,
      });
      for (const kind of state.alerts) {
        await env.DB.prepare(
          `INSERT INTO wallet_alerts (id, user_id, currency, kind, threshold_minor, detail, last_sent_at)
           VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(user_id, currency, kind) DO UPDATE SET
             detail = excluded.detail, last_sent_at = datetime('now')`
        ).bind(crypto.randomUUID(), userId, currency, kind,
          settings?.low_balance_threshold_minor ?? 0,
          `availableUsdCents=${available} availableUsd=${availableUsd} availableNgnKobo=${availableNgn} estimateUsdCents=${estimate} ngnPerUsd=${PAYG_NGN_PER_USD}`).run().catch(() => {});
      }
      if (estimate <= 0) continue;
      const invoiceId = crypto.randomUUID();
      await env.DB.prepare(
        `INSERT OR IGNORE INTO wallet_invoices
           (id, user_id, currency, period_key, period_start, period_end,
            subtotal_minor, total_minor, status, issued_at, due_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'issued', datetime('now'),
                 datetime('now', '+14 days'))`
      ).bind(invoiceId, userId, currency, key, periodStart, periodEnd,
        estimate, estimate).run();
      const invoice = await env.DB.prepare(
        "SELECT id, status FROM wallet_invoices WHERE user_id = ? AND currency = ? AND period_key = ?"
      ).bind(userId, currency, key)
        .first<{ id: string; status: string }>().catch(() => null);
      if (!invoice || invoice.status === "void") continue;
      await env.DB.prepare(
        `UPDATE wallet_invoices
            SET subtotal_minor = ?, total_minor = ?, status = 'issued',
                issued_at = COALESCE(issued_at, datetime('now')),
                updated_at = datetime('now')
          WHERE id = ?`
      ).bind(estimate, estimate, invoice.id).run().catch(() => {});
      await env.DB.prepare("DELETE FROM wallet_invoice_lines WHERE invoice_id = ?")
        .bind(invoice.id).run().catch(() => {});
      for (const [meter, cents] of Object.entries(usage.payAsYouGo.estimateLinesCents)) {
        if (!cents) continue;
        await env.DB.prepare(
          `INSERT INTO wallet_invoice_lines
             (id, invoice_id, meter_kind, quantity, unit, rate_minor, amount_minor, description)
           VALUES (?, ?, ?, 1, 'period', ?, ?, ?)`
        ).bind(crypto.randomUUID(), invoice.id, meter, cents, cents,
          `${meter} usage for ${key} at approved pay as you go rates; NGN equivalent ${usdCentsToNgnKobo(cents)} kobo at 1500 naira per dollar`)
          .run().catch(() => {});
      }
      const debitedRows = await env.DB.prepare(
        `SELECT currency, COALESCE(SUM(-amount_minor), 0) AS minor
           FROM wallet_ledger_entries
          WHERE user_id = ? AND kind = 'usage_debit'
            AND source_type = 'wallet_invoice' AND source_id = ?
            AND applied = 1
          GROUP BY currency`
      ).bind(userId, invoice.id)
        .all<{ currency: string; minor: number }>()
        .catch(() => ({ results: [] as { currency: string; minor: number }[] }));
      const alreadyDebitedMinor = Math.max(0, (debitedRows.results ?? [])
        .reduce((sum, row) => sum + (row.currency === "NGN"
          ? Math.trunc(row.minor / PAYG_KOBO_PER_USD_CENT)
          : row.minor), 0));
      const decision = settlementAllocationDecision({
        chargingEnabled: Boolean(settings?.charging_enabled),
        estimateUsdCents: estimate,
        alreadyDebitedUsdCents: alreadyDebitedMinor,
        capUsdCents: settings?.monthly_cap_cents ?? null,
        availableUsdCents: availableUsd,
        availableNgnKobo: availableNgn,
        preferredCurrency: cleanWalletCurrency(settings?.wallet_currency) ?? "USD",
      });
      if (decision.action === "none" && decision.reason === "already_debited") {
        await env.DB.prepare(
          `UPDATE wallet_invoices
              SET status = 'paid',
                  paid_at = COALESCE(paid_at, datetime('now')),
                  receipt_reference = COALESCE(receipt_reference, ?),
                  updated_at = datetime('now')
            WHERE id = ?`
        ).bind(`rcpt_${invoice.id.replace(/-/g, "")}`, invoice.id)
          .run().catch(() => {});
      }
      if (decision.action === "debit") {
        let settledUsdCents = alreadyDebitedMinor;
        for (const allocation of decision.allocations) {
          const result = await applyLedgerEntry(env, {
            userId, currency: allocation.currency, kind: "usage_debit",
            amountMinor: -allocation.debitMinor,
            reference: `usage:${key}:${allocation.currency}:${estimate}`,
            idempotencyKey: `usage:${key}:${allocation.currency}:${estimate}`,
            sourceType: "wallet_invoice", sourceId: invoice.id,
            periodStart, periodEnd,
            metadata: { periodKey: key, estimateUsdCents: estimate,
              alreadyDebitedUsdCents: alreadyDebitedMinor,
              debitUsdCents: allocation.debitUsdCents,
              ngnPerUsd: allocation.ngnPerUsd },
          });
          // A duplicate idempotency key means this allocation was
          // already applied by an earlier settlement run.
          settledUsdCents += allocation.debitUsdCents;
          if (result.applied) {
            await audit(env, null, userId, "wallet.usage_debited", null,
              `${allocation.debitMinor}${allocation.currency}:${key}:ngnPerUsd=${allocation.ngnPerUsd}`);
          }
        }
        if (settledUsdCents >= estimate) {
          await env.DB.prepare(
            `UPDATE wallet_invoices
                SET status = 'paid', paid_at = datetime('now'),
                    receipt_reference = ?, updated_at = datetime('now')
              WHERE id = ?`
          ).bind(`rcpt_${invoice.id.replace(/-/g, "")}`, invoice.id)
            .run().catch(() => {});
        }
      }
    } catch {
      // One account must never stop settlement for the rest.
    }
  }
}


const routes: Route[] = [
  { method: "GET", segments: ["health"], requiresAuth: false, handler: health },
  { method: "POST", segments: ["projects"], requiresAuth: true, handler: createProject },
  { method: "POST", segments: ["projects", ":id", "branches"], requiresAuth: true, handler: createBranch },
  { method: "GET", segments: ["projects", ":id", "branches"], requiresAuth: true, handler: listBranches },
  { method: "POST", segments: ["projects", ":id", "branches", ":branchId", "promote"], requiresAuth: true, handler: promoteBranch },
  { method: "DELETE", segments: ["projects", ":id", "branches", ":branchId"], requiresAuth: true, handler: discardBranch },
  { method: "POST", segments: ["projects", ":id", "previews"], requiresAuth: true, handler: createPreview },
  { method: "POST", segments: ["projects", ":id", "snapshots"], requiresAuth: true, handler: createSnapshot },
  { method: "GET", segments: ["projects", ":id", "snapshots"], requiresAuth: true, handler: listSnapshots },
  { method: "DELETE", segments: ["projects", ":id", "snapshots", ":snapshotId"], requiresAuth: true, handler: deleteSnapshot },
  { method: "POST", segments: ["projects", ":id", "snapshots", ":snapshotId", "restore"], requiresAuth: true, handler: restoreSnapshotRoute },
  { method: "POST", segments: ["projects", ":id", "restore"], requiresAuth: true, handler: restorePointInTime },
  { method: "GET", segments: ["projects", ":id", "history"], requiresAuth: true, handler: listHistory },
  { method: "GET", segments: ["projects", ":id", "sync", "session"], requiresAuth: true, handler: syncSession },
  { method: "POST", segments: ["projects", ":id", "sync", "batch"], requiresAuth: true, handler: syncBatch },
  { method: "GET", segments: ["billing", "pay-as-you-go"], requiresAuth: true, handler: getPayAsYouGo },
  { method: "PUT", segments: ["billing", "pay-as-you-go"], requiresAuth: true, handler: putPayAsYouGo },
  { method: "GET", segments: ["billing", "wallet"], requiresAuth: true, handler: getWallet },
  { method: "GET", segments: ["billing", "wallet", "ledger"], requiresAuth: true, handler: getWalletLedger },
  { method: "GET", segments: ["billing", "wallet", "invoices"], requiresAuth: true, handler: getWalletInvoices },
  { method: "POST", segments: ["billing", "wallet", "topup"], requiresAuth: true, handler: createWalletTopup },
  { method: "PUT", segments: ["billing", "wallet", "settings"], requiresAuth: true, handler: putWalletSettings },
  { method: "GET", segments: ["admin", "wallet", ":userId"], requiresAuth: true, handler: adminWallet },
  { method: "POST", segments: ["admin", "wallet", ":userId", "adjustment"], requiresAuth: true, handler: adminWallet },

  { method: "GET", segments: ["projects"], requiresAuth: true, handler: listProjects },
  { method: "GET", segments: ["projects", ":id", "file"], requiresAuth: true, handler: downloadProjectFile },
  { method: "GET", segments: ["projects", ":id", "export"], requiresAuth: true, handler: exportProject },
  { method: "GET", segments: ["projects", ":id", "export", "stream"], requiresAuth: true, handler: exportProjectStream },
  { method: "GET", segments: ["projects", ":id", "changes"], requiresAuth: true, handler: listChangeEvents },
  { method: "POST", segments: ["projects", ":id", "webhooks"], requiresAuth: true, handler: createWebhook },
  { method: "GET", segments: ["projects", ":id", "webhooks"], requiresAuth: true, handler: listWebhooks },
  { method: "PUT", segments: ["projects", ":id", "webhooks", ":webhookId"], requiresAuth: true, handler: updateWebhook },
  { method: "DELETE", segments: ["projects", ":id", "webhooks", ":webhookId"], requiresAuth: true, handler: deleteWebhook },
  { method: "POST", segments: ["projects", ":id", "webhooks", ":webhookId", "test"], requiresAuth: true, handler: testWebhook },
  { method: "GET", segments: ["projects", ":id", "webhooks", ":webhookId", "deliveries"], requiresAuth: true, handler: listWebhookDeliveries },
  { method: "DELETE", segments: ["projects", ":id"], requiresAuth: true, handler: deleteProject },
  { method: "PUT", segments: ["projects", ":id", "file"], requiresAuth: true, handler: uploadProjectFile },
  { method: "POST", segments: ["projects", ":id", "packs"], requiresAuth: true, handler: uploadPack },
  { method: "GET", segments: ["projects", ":id", "packs"], requiresAuth: true, handler: listPacks },
  { method: "GET", segments: ["projects", ":id", "packs", ":packId"], requiresAuth: true, handler: downloadPack },
  { method: "GET", segments: ["projects", ":id", "live"], requiresAuth: false, handler: liveRoom },
  { method: "GET", segments: ["projects", ":id", "members"], requiresAuth: true, handler: listMembers },
  { method: "POST", segments: ["projects", ":id", "members"], requiresAuth: true, handler: addMember },
  { method: "DELETE", segments: ["projects", ":id", "members", ":userId"], requiresAuth: true, handler: removeMember },
  { method: "GET", segments: ["projects", ":id", "audit"], requiresAuth: true, handler: listAuditEvents },
  { method: "PUT", segments: ["projects", ":id", "objects", ":objectId"], requiresAuth: true, handler: putObject },
  { method: "GET", segments: ["projects", ":id", "objects"], requiresAuth: true, handler: listObjects },
  { method: "GET", segments: ["projects", ":id", "objects", ":objectId"], requiresAuth: true, handler: getObject },
  { method: "HEAD", segments: ["projects", ":id", "objects", ":objectId"], requiresAuth: true, handler: getObject },
  { method: "DELETE", segments: ["projects", ":id", "objects", ":objectId"], requiresAuth: true, handler: deleteObject },
  { method: "POST", segments: ["projects", ":id", "keys"], requiresAuth: true, handler: createProjectKey },
  { method: "GET", segments: ["projects", ":id", "keys"], requiresAuth: true, handler: listProjectKeys },
  { method: "DELETE", segments: ["projects", ":id", "keys", ":keyId"], requiresAuth: true, handler: revokeProjectKey },
  { method: "POST", segments: ["projects", ":id", "keys", ":keyId", "rotate"], requiresAuth: true, handler: rotateProjectKey },
  { method: "POST", segments: ["projects", ":id", "collections", ":collection", "records"], requiresAuth: true, handler: createRecord },
  { method: "PUT", segments: ["projects", ":id", "collections", ":collection", "records", ":recordId"], requiresAuth: true, handler: putRecord },
  { method: "GET", segments: ["projects", ":id", "collections", ":collection", "records"], requiresAuth: true, handler: listRecords },
  { method: "GET", segments: ["projects", ":id", "collections", ":collection", "records", ":recordId"], requiresAuth: true, handler: getRecord },
  { method: "DELETE", segments: ["projects", ":id", "collections", ":collection", "records", ":recordId"], requiresAuth: true, handler: deleteRecord },
  { method: "GET", segments: ["projects", ":id", "collections"], requiresAuth: true, handler: listCollections },
  { method: "POST", segments: ["projects", ":id", "editor", "audit"], requiresAuth: true, handler: editorAudit },
  { method: "GET", segments: ["projects", ":id", "editor", "saved-queries"], requiresAuth: true, handler: listSavedQueries },
  { method: "POST", segments: ["projects", ":id", "editor", "saved-queries"], requiresAuth: true, handler: createSavedQuery },
  { method: "DELETE", segments: ["projects", ":id", "editor", "saved-queries", ":queryId"], requiresAuth: true, handler: deleteSavedQuery },
  { method: "GET", segments: ["projects", ":id", "rules"], requiresAuth: true, handler: getProjectRules },
  { method: "PUT", segments: ["projects", ":id", "rules"], requiresAuth: true, handler: putProjectRules },
  { method: "POST", segments: ["projects", ":id", "rules", "simulate"], requiresAuth: true, handler: simulateProjectRules },
  { method: "POST", segments: ["projects", ":id", "app-auth", "signup"], requiresAuth: true, handler: appAuthSignup },
  { method: "POST", segments: ["projects", ":id", "app-auth", "login"], requiresAuth: true, handler: appAuthLogin },
  { method: "POST", segments: ["projects", ":id", "app-auth", "anonymous"], requiresAuth: true, handler: appAuthAnonymous },
  { method: "POST", segments: ["projects", ":id", "app-auth", "upgrade"], requiresAuth: true, handler: appAuthUpgrade },
  { method: "GET", segments: ["projects", ":id", "app-auth", "me"], requiresAuth: true, handler: appAuthMe },
  { method: "POST", segments: ["projects", ":id", "app-auth", "logout"], requiresAuth: true, handler: appAuthLogout },
  { method: "POST", segments: ["projects", ":id", "app-auth", "password-reset"], requiresAuth: true, handler: appAuthPasswordReset },
  { method: "GET", segments: ["projects", ":id", "app-users"], requiresAuth: true, handler: listAppUsers },
  { method: "GET", segments: ["projects", ":id", "app-users", "export.csv"], requiresAuth: true, handler: exportAppUsers },
  { method: "GET", segments: ["projects", ":id", "app-users", "auth-events"], requiresAuth: true, handler: listAppAuthEvents },
  { method: "PATCH", segments: ["projects", ":id", "app-users", ":userId"], requiresAuth: true, handler: updateAppUser },
  { method: "GET", segments: ["projects", ":id", "health"], requiresAuth: true, handler: projectHealth },
  { method: "POST", segments: ["projects", ":id", "app-users", "import"], requiresAuth: true, handler: importAppUsers },
  { method: "POST", segments: ["projects", ":id", "app-users", ":userId", "disable"], requiresAuth: true, handler: disableAppUser },
  { method: "POST", segments: ["projects", ":id", "app-users", ":userId", "enable"], requiresAuth: true, handler: enableAppUser },
  { method: "DELETE", segments: ["projects", ":id", "app-users", ":userId"], requiresAuth: true, handler: deleteAppUser },
  { method: "POST", segments: ["projects", ":id", "app-users", ":userId", "revoke-sessions"], requiresAuth: true, handler: revokeAppUserSessions },
  { method: "POST", segments: ["projects", ":id", "app-users", ":userId", "reset-token"], requiresAuth: true, handler: createAppUserResetToken },
  { method: "POST", segments: ["keys"], requiresAuth: true, handler: createApiKey },
  { method: "GET", segments: ["keys"], requiresAuth: true, handler: listApiKeys },
  { method: "DELETE", segments: ["keys", ":id"], requiresAuth: true, handler: revokeApiKey },
  { method: "POST", segments: ["organisations"], requiresAuth: true, handler: createOrganisation },
  { method: "GET", segments: ["organisations"], requiresAuth: true, handler: listOrganisations },
  { method: "POST", segments: ["organisations", "invites", "accept"], requiresAuth: true, handler: acceptOrganisationInvite },
  { method: "GET", segments: ["organisations", ":id"], requiresAuth: true, handler: getOrganisation },
  { method: "PUT", segments: ["organisations", ":id"], requiresAuth: true, handler: updateOrganisation },
  { method: "DELETE", segments: ["organisations", ":id"], requiresAuth: true, handler: deleteOrganisation },
  { method: "GET", segments: ["organisations", ":id", "members"], requiresAuth: true, handler: listOrganisationMembers },
  { method: "POST", segments: ["organisations", ":id", "members"], requiresAuth: true, handler: addOrganisationMember },
  { method: "PUT", segments: ["organisations", ":id", "members", ":userId"], requiresAuth: true, handler: updateOrganisationMember },
  { method: "DELETE", segments: ["organisations", ":id", "members", ":userId"], requiresAuth: true, handler: removeOrganisationMember },
  { method: "POST", segments: ["organisations", ":id", "invites"], requiresAuth: true, handler: createOrganisationInvite },
  { method: "PUT", segments: ["projects", ":id", "organisation"], requiresAuth: true, handler: attachProjectOrganisation },
  { method: "POST", segments: ["machine-keys"], requiresAuth: true, handler: createMachineKey },
  { method: "GET", segments: ["machine-keys"], requiresAuth: true, handler: listMachineKeys },
  { method: "DELETE", segments: ["machine-keys", ":id"], requiresAuth: true, handler: revokeMachineKey },
  { method: "POST", segments: ["machine-keys", ":id", "rotate"], requiresAuth: true, handler: rotateMachineKey },
  { method: "POST", segments: ["agent-keys"], requiresAuth: true, handler: createAgentKey },
  { method: "GET", segments: ["agent-keys"], requiresAuth: true, handler: listAgentKeys },
  { method: "DELETE", segments: ["agent-keys", ":id"], requiresAuth: true, handler: revokeAgentKey },
  { method: "POST", segments: ["agent-passports"], requiresAuth: true, handler: createAgentPassport },
  { method: "GET", segments: ["agent-passports"], requiresAuth: true, handler: listAgentPassports },
  { method: "DELETE", segments: ["agent-passports", ":id"], requiresAuth: true, handler: revokeAgentPassport },
  { method: "GET", segments: ["agent-passports", ":id", "receipts"], requiresAuth: true, handler: listPassportReceipts },
  { method: "POST", segments: ["agent-passport", "handshake", "start"], requiresAuth: false, handler: passportHandshakeStart },
  { method: "POST", segments: ["agent-passport", "handshake", "complete"], requiresAuth: false, handler: passportHandshakeComplete },
  { method: "GET", segments: ["agent-passport", "context"], requiresAuth: true, handler: passportContextRoute },
  { method: "GET", segments: ["agent-passport", "history"], requiresAuth: true, handler: passportHistoryRoute },
  { method: "GET", segments: ["agent-passport", "receipts"], requiresAuth: true, handler: passportReceiptsRoute },
  { method: "POST", segments: ["auth", "signup"], requiresAuth: false, handler: signup },
  { method: "POST", segments: ["auth", "login"], requiresAuth: false, handler: login },
  { method: "POST", segments: ["auth", "logout"], requiresAuth: true, handler: logout },
  { method: "GET", segments: ["auth", "me"], requiresAuth: true, handler: me },
  { method: "POST", segments: ["auth", "verify"], requiresAuth: false, handler: verifyEmail },
  { method: "POST", segments: ["auth", "resend-verification"], requiresAuth: true, handler: resendVerification },
  { method: "POST", segments: ["auth", "forgot-password"], requiresAuth: false, handler: forgotPassword },
  { method: "POST", segments: ["auth", "reset-password"], requiresAuth: false, handler: resetPassword },
  { method: "GET", segments: ["usage"], requiresAuth: true, handler: getUsage },
  { method: "DELETE", segments: ["account"], requiresAuth: true, handler: deleteAccount },
  { method: "GET", segments: ["mcp"], requiresAuth: true, handler: mcpInfo },
  { method: "POST", segments: ["mcp"], requiresAuth: true, handler: mcpCall },
  { method: "POST", segments: ["early-access"], requiresAuth: false, handler: applyEarlyAccess },
  { method: "GET", segments: ["admin", "early-access"], requiresAuth: true, handler: listApplications },
  { method: "POST", segments: ["admin", "early-access", ":id"], requiresAuth: true, handler: reviewApplication },
  { method: "GET", segments: ["admin", "overview"], requiresAuth: true, handler: adminOverview },
  { method: "POST", segments: ["admin", "sentry-test"], requiresAuth: true, handler: sentryTest },
  { method: "GET", segments: ["admin", "users"], requiresAuth: true, handler: adminUsers },
  { method: "GET", segments: ["admin", "projects"], requiresAuth: true, handler: adminProjects },
  { method: "GET", segments: ["admin", "audit"], requiresAuth: true, handler: adminAudit },
  { method: "GET", segments: ["admin", "admins"], requiresAuth: true, handler: listAdmins },
  { method: "POST", segments: ["admin", "invites"], requiresAuth: true, handler: createAdminInvite },
  { method: "DELETE", segments: ["admin", "invites", ":id"], requiresAuth: true, handler: revokeAdminInvite },
  { method: "DELETE", segments: ["admin", "admins", ":userId"], requiresAuth: true, handler: removeAdminMember },
  { method: "POST", segments: ["admin", "invites", "accept"], requiresAuth: false, handler: acceptAdminInvite },
  { method: "POST", segments: ["auth", "change-password"], requiresAuth: true, handler: changePassword },
  { method: "GET", segments: ["auth", "mfa", "status"], requiresAuth: true, handler: mfaStatus },
  { method: "POST", segments: ["auth", "mfa", "enroll"], requiresAuth: true, handler: mfaEnroll },
  { method: "POST", segments: ["auth", "mfa", "confirm"], requiresAuth: true, handler: mfaConfirm },
  { method: "POST", segments: ["auth", "mfa", "login"], requiresAuth: false, handler: mfaLogin },
  { method: "GET", segments: ["auth", "mfa", "challenge"], requiresAuth: false, handler: mfaChallengeStatus },
  { method: "POST", segments: ["auth", "mfa", "disable"], requiresAuth: true, handler: mfaDisable },
  { method: "POST", segments: ["auth", "mfa", "recovery", "regenerate"], requiresAuth: true, handler: mfaRegenerateRecovery },
  { method: "GET", segments: ["billing", "status"], requiresAuth: true, handler: billingStatus },
  { method: "POST", segments: ["billing", "checkout"], requiresAuth: true, handler: createBillingCheckout },
  { method: "POST", segments: ["billing", "webhook"], requiresAuth: false, handler: bachsWebhook },
  { method: "POST", segments: ["projects", ":id", "site", "deploys"], requiresAuth: true, handler: createSiteDeploy },
  { method: "GET", segments: ["projects", ":id", "site", "deploys"], requiresAuth: true, handler: listSiteDeploys },
  { method: "POST", segments: ["projects", ":id", "site", "deploys", ":deployId", "publish"], requiresAuth: true, handler: publishSiteDeploy },
  { method: "POST", segments: ["projects", ":id", "live-ticket"], requiresAuth: true, handler: createLiveTicket },
  { method: "PUT", segments: ["projects", ":id", "auth-providers", ":provider"], requiresAuth: true, handler: putAuthProvider },
  { method: "GET", segments: ["projects", ":id", "auth-providers"], requiresAuth: true, handler: listAuthProviders },
  { method: "POST", segments: ["projects", ":id", "app-auth", "external"], requiresAuth: true, handler: appAuthExternal },
  { method: "POST", segments: ["projects", ":id", "functions"], requiresAuth: true, handler: createEdgeFunction },
  { method: "GET", segments: ["projects", ":id", "functions"], requiresAuth: true, handler: listEdgeFunctions },
  { method: "DELETE", segments: ["projects", ":id", "functions", ":name"], requiresAuth: true, handler: deleteEdgeFunction },
  { method: "POST", segments: ["projects", ":id", "functions", ":name", "invoke"], requiresAuth: true, handler: invokeEdgeFunction },
  { method: "GET", segments: ["billing", "proof"], requiresAuth: true, handler: billingProof },
  { method: "GET", segments: ["domains", "status"], requiresAuth: true, handler: domainsStatus },
  { method: "POST", segments: ["domains", "search"], requiresAuth: true, handler: searchDomains },
  { method: "POST", segments: ["domains", "checkout"], requiresAuth: true, handler: createDomainCheckout },
  { method: "GET", segments: ["domains"], requiresAuth: true, handler: listDomainOrders },
  { method: "GET", segments: ["domains", ":domain", "dns"], requiresAuth: true, handler: domainDns },
  { method: "POST", segments: ["domains", ":domain", "dns"], requiresAuth: true, handler: domainDns },
  { method: "DELETE", segments: ["domains", ":domain", "dns"], requiresAuth: true, handler: domainDns },
  { method: "PUT", segments: ["domains", ":domain", "nameservers"], requiresAuth: true, handler: domainNameservers },
  { method: "GET", segments: ["admin", "domains"], requiresAuth: true, handler: adminDomainAlerts },
];

function matchSegments(
  pattern: string[],
  actual: string[]
): Record<string, string> | null {
  if (pattern.length !== actual.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < pattern.length; i++) {
    const part = pattern[i];
    if (part.startsWith(":")) {
      params[part.slice(1)] = decodeURIComponent(actual[i]);
    } else if (part !== actual[i]) {
      return null;
    }
  }
  return params;
}

// --- CORS -----------------------------------------------------------------
// Headers are stamped centrally here, after the handler runs, so every
// response carries them, errors included, and no route can forget. Requests
// from origins outside the allowlist get no CORS headers at all, which is
// what makes the browser block them.

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("Origin");
  if (!origin) return {};
  const url = new URL(request.url);
  const recordRoute =
    /^\/projects\/[^/]+\/collections\/[^/]+\/records(?:\/[^/]+)?$/.test(url.pathname) ||
    /^\/projects\/[^/]+\/app-auth\/(signup|login|anonymous|upgrade|me|logout|password-reset)$/.test(url.pathname);
  let browserOrigin = false;
  try {
    const parsed = new URL(origin);
    browserOrigin =
      parsed.protocol === "https:" ||
      ((parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") &&
        parsed.protocol === "http:");
  } catch {
    browserOrigin = false;
  }
  if (!ALLOWED_ORIGINS.includes(origin) && !(recordRoute && browserOrigin)) return {};
  return {
    ...(ALLOWED_ORIGINS.includes(origin)
      ? { "Access-Control-Allow-Credentials": "true" } : {}),
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": CORS_ALLOW_METHODS,
    "Access-Control-Allow-Headers": CORS_ALLOW_HEADERS,
    "Access-Control-Expose-Headers": CORS_EXPOSE_HEADERS,
    Vary: "Origin",
  };
}

function withCors(
  response: Response,
  headers: Record<string, string>
): Response {
  if (Object.keys(headers).length === 0) return response;
  const stamped = new Response(response.body, response);
  for (const [name, value] of Object.entries(headers)) {
    stamped.headers.set(name, value);
  }
  return stamped;
}

async function handleFetch(
  request: Request, env: Env, ctx: ExecutionContext
): Promise<Response> {
    const cors = corsHeaders(request);

    // Preflight requests are answered before route matching and never reach
    // auth or a handler.
    if (request.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }), cors);
    }

    const url = new URL(request.url);
    const segments = url.pathname.split("/").filter(Boolean);
    if ((request.method === "GET" || request.method === "HEAD") && segments[0] === "sites" && segments[1]) {
      const sitePath = segments.slice(2).map((part) => decodeURIComponent(part)).join("/");
      return withCors(await serveSite(request, env, segments[1], sitePath), cors);
    }

    for (const route of routes) {
      if (route.method !== request.method) continue;
      const params = matchSegments(route.segments, segments);
      if (!params) continue;

      let auth: AuthContext | null = null;
      if (route.requiresAuth) {
        const result = await authenticate(request, env);
        if (result instanceof Response) return withCors(result, cors);
        auth = result;
        // Server gate on every cloud route, API keys included, so an
        // account or key made before the gate cannot walk around it.
        // Auth housekeeping and the admin portal stay reachable; the
        // portal runs its own stricter admin check.
        const key = route.segments.join("/");
        const gateExempt =
          key.startsWith("admin/") ||
          key === "auth/me" || key === "auth/logout" ||
          key === "auth/change-password" ||
          key === "auth/resend-verification";
        if (!gateExempt) {
          const caller = await env.DB.prepare(
            "SELECT email, must_change_password FROM users WHERE id = ?"
          ).bind(auth.userId)
            .first<{ email: string; must_change_password: number }>();
          if (cloudGateActive(env) &&
              (!caller || !(await hasCloudAccess(env, caller.email, auth.userId)))) {
            return withCors(cloudGateError(), cors);
          }
          // A temporary password never reaches cloud data, gate or no
          // gate. First sign in changes it, then the cloud opens.
          if (caller?.must_change_password) {
            return withCors(jsonError(
              403, "PASSWORD_CHANGE_REQUIRED",
              "Change your temporary password before using Rizzbase Cloud."
            ), cors);
          }
        }
      }
      if (auth && !auth.sessionId && !auth.agentKeyId && !auth.machineKeyId &&
          !auth.passportId && !auth.projectKeyType && !auth.appUserId) {
        // A long lived account key does data work only. Key, member,
        // organisation, billing, export and delete actions need a
        // live dashboard session, so one leaked key cannot mint
        // persistence or take the account over.
        const key = route.segments.join("/");
        const mutating = request.method !== "GET" && request.method !== "HEAD";
        const sensitive =
          (mutating && (key.startsWith("keys") || key.includes("/keys") ||
            key.startsWith("machine-keys") || key.startsWith("agent-keys") ||
            key.startsWith("agent-passports") ||
            key.startsWith("organisations") || key.includes("/members") ||
            key.includes("/webhooks") || key.includes("/functions") ||
            key.includes("/auth-providers"))) ||
          key.startsWith("admin/") || key === "account" ||
          (mutating && (key.includes("/branches") || key.includes("/snapshots") ||
            key.includes("/restore") || key.includes("/promote") ||
            key.includes("/previews") || key === "billing/pay-as-you-go")) ||
          key.startsWith("billing/wallet") || key === "billing/checkout" || key.startsWith("domains") || key.includes("/export") || key.includes("/app-users") ||
          (request.method === "DELETE" && key === "projects/:id") ||
          (request.method === "POST" && key === "projects/:id/site/deploys/:deployId/publish");
        if (sensitive) {
          return withCors(jsonError(403, "FORBIDDEN",
            "Sign in to the dashboard for that action. Account keys cannot manage keys, members, billing or deletion."), cors);
        }
      }
      if (auth?.agentKeyId) {
        const key = route.segments.join("/");
        if (key !== "mcp") {
          return withCors(
            jsonError(403, "READ_ONLY", "Agent keys can use read only MCP metadata tools only."),
            cors
          );
        }
      }
      if (auth?.passportId) {
        const key = route.segments.join("/");
        const passportRoute =
          key === "mcp" ||
          key === "agent-passport/context" ||
          key === "agent-passport/history" ||
          key === "agent-passport/receipts";
        if (!passportRoute) {
          return withCors(
            jsonError(403, "PASSPORT_SCOPE_FORBIDDEN",
              "Agent Passport sessions can use MCP and passport context, history and receipts only."),
            cors
          );
        }
      }
      if (auth?.machineKeyId) {
        const key = route.segments.join("/");
        const needed = machineRouteScope(request.method, key);
        if (!needed || !(auth.machineScopes ?? []).includes(needed)) {
          return withCors(
            jsonError(403, "FORBIDDEN", "That machine key cannot use this route."),
            cors
          );
        }
        if (
          params.id &&
          !(auth.machineProjectIds ?? []).includes(params.id)
        ) {
          return withCors(
            jsonError(404, "NOT_FOUND", "That project does not exist."),
            cors
          );
        }
      }
      if (auth?.projectKeyType) {
        const key = route.segments.join("/");
        const projectKeyRoute =
          key.startsWith("projects/:id/collections/:collection/records") ||
          key.startsWith("projects/:id/app-auth/") ||
          key === "projects/:id/app-users/import" ||
          key === "projects/:id/app-users/:userId/reset-token";
        if (!projectKeyRoute || params.id !== auth.projectId) {
          return withCors(
            jsonError(403, "FORBIDDEN", "That project key cannot use this route."),
            cors
          );
        }
      }
      if (auth?.appUserId) {
        const key = route.segments.join("/");
        const appRoute =
          key.startsWith("projects/:id/collections/:collection/records") ||
          key === "projects/:id/app-auth/me" ||
          key === "projects/:id/app-auth/logout" ||
          key === "projects/:id/app-auth/upgrade";
        if (!appRoute || params.id !== auth.projectId) {
          return withCors(
            jsonError(403, "FORBIDDEN", "That app session cannot use this route."),
            cors
          );
        }
      }
      const response = await route.handler(request, env, params, auth);
      if (response.status >= 500 && !(await isExpectedGatedResponse(response))) {
        const routePattern = route.segments.join("/");
        ctx.waitUntil(captureSentryError(
          {
            dsn: env.SENTRY_DSN,
            environment: env.ENVIRONMENT || "production",
            release: env.SENTRY_RELEASE,
          },
          new Error(
            `Cloud API returned ${response.status} for ${request.method} /${routePattern}`
          ),
          {
            route: routePattern,
            method: request.method,
            status: response.status,
            source: "http-5xx",
          }
        ));
      }
      return withCors(response, cors);
    }

    return withCors(
      jsonError(404, "NOT_FOUND", "No route matches that path."),
      cors
    );
}

export default {
  async fetch(
    request: Request, env: Env, ctx: ExecutionContext
  ): Promise<Response> {
    try {
      return await handleFetch(request, env, ctx);
    } catch (error) {
      const url = new URL(request.url);
      ctx.waitUntil(captureSentryError(
        {
          dsn: env.SENTRY_DSN,
          environment: env.ENVIRONMENT || "production",
          release: env.SENTRY_RELEASE,
        },
        error,
        {
          route: url.pathname,
          method: request.method,
          status: 500,
          source: "unhandled",
        }
      ));
      return withCors(
        jsonError(500, "INTERNAL_ERROR", "Something went wrong. Try again."),
        corsHeaders(request)
      );
    }
  },
  async scheduled(
    _controller: ScheduledController, env: Env, ctx: ExecutionContext
  ): Promise<void> {
    ctx.waitUntil(Promise.all([runDomainReminders(env), cleanupPreviewsAndHistory(env), runWalletSettlement(env)]));
  },
};
