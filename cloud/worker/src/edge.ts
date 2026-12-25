// Pure edge logic for hosted sites, external sign in, functions and the
// billing proof. Nothing here touches storage or secrets. Callers own all
// reads and writes, and this module only decides whether a value is safe
// to act on and what it means.

export const MAX_SITE_FILES = 100;
export const MAX_SITE_BYTES = 10 * 1024 * 1024;

const MAX_SITE_PATH_LENGTH = 200;
const MAX_URL_LENGTH = 2048;
const MAX_TOKEN_LENGTH = 8192;
const CLOCK_SKEW_SECONDS = 60;

// A site path is relative to the site root. The caller decides what an
// empty or root request means, so this never invents an index file name.
export function cleanSitePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let path = value.trim();
  if (path.startsWith("/")) path = path.slice(1);
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  if (path.length === 0 || path.length > MAX_SITE_PATH_LENGTH) return null;
  if (path.includes("\\")) return null;
  if (!/^[A-Za-z0-9/._-]+$/.test(path)) return null;
  for (const segment of path.split("/")) {
    if (segment === "" || segment === "." || segment === "..") return null;
  }
  return path;
}

const CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8",
  webmanifest: "application/manifest+json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  pdf: "application/pdf",
  wasm: "application/wasm",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  zip: "application/zip",
};

export function siteContentType(path: unknown): string {
  if (typeof path !== "string") return "application/octet-stream";
  const name = path.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "application/octet-stream";
  const extension = name.slice(dot + 1).toLowerCase();
  return CONTENT_TYPES[extension] ?? "application/octet-stream";
}

// Strict base64 for uploaded site bytes. Both alphabets are accepted, but
// never mixed in one value, and padding may only close the value.
export function decodeBase64(value: unknown): Uint8Array | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text === "") return new Uint8Array(0);
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) return null;
  const hasStandard = /[+/]/.test(text);
  const hasUrlSafe = /[-_]/.test(text);
  if (hasStandard && hasUrlSafe) return null;
  const core = text.replace(/=+$/, "");
  if (core.length % 4 === 1) return null;
  if (text.includes("=") && text.length % 4 !== 0) return null;
  const standard = core.replace(/-/g, "+").replace(/_/g, "/");
  const padded = standard + "=".repeat((4 - (standard.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

export interface SiteManifestFile {
  path: string;
  sha256: string;
  sizeBytes: number;
}

// One hash for a whole site manifest. Entries are sorted before hashing,
// so the order a client lists files in never changes the result.
export async function manifestHash(
  files: SiteManifestFile[]
): Promise<string> {
  const sorted = [...files].sort((a, b) => {
    if (a.path !== b.path) return a.path < b.path ? -1 : 1;
    const aHash = a.sha256.toLowerCase();
    const bHash = b.sha256.toLowerCase();
    if (aHash !== bHash) return aHash < bHash ? -1 : 1;
    return a.sizeBytes - b.sizeBytes;
  });
  const text = sorted
    .map((file) =>
      JSON.stringify([file.path, file.sha256.toLowerCase(), file.sizeBytes])
    )
    .join("\n");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function cleanProviderName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim().toLowerCase();
  return /^[a-z][a-z0-9_-]{0,31}$/.test(name) ? name : null;
}

// Only public https URLs pass: no credentials, fragment, non standard
// port, local name, or private or reserved address literal. A public
// name can still resolve inward in theory, so callers also fetch with
// manual redirects, a timeout and a response size cap.
export function isPublicHttpsHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host.includes(".") || host.includes("_") || host.includes(":")) return false;
  if (host === "localhost" || host.endsWith(".localhost") ||
      host.endsWith(".local") || host.endsWith(".internal") ||
      host.endsWith(".home") || host.endsWith(".lan") ||
      host === "metadata.google.internal") return false;
  const parts = host.split(".");
  if (parts.length === 4 && parts.every((part) => /^\d+$/.test(part))) {
    const nums = parts.map(Number);
    if (nums.some((num) => num > 255)) return false;
    const [a, b, c] = nums;
    return !(
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0 && c === 0) ||
      (a === 192 && b === 0 && c === 2) ||
      (a === 192 && b === 88 && c === 99) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113) ||
      a >= 224
    );
  }
  // Numeric forms that are not plain dotted quads are refused, so an
  // encoded address cannot slip past the literal checks above.
  if (/^[0-9.]+$/.test(host) || /^0x[0-9a-f.]+$/.test(host)) return false;
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host);
}

export function cleanHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text === "" || text.length > MAX_URL_LENGTH) return null;
  if (/[\s\\]/.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  if (url.port !== "" && url.port !== "443") return null;
  if (!isPublicHttpsHost(url.hostname)) return null;
  if (url.hash !== "") return null;
  return url.href;
}

export interface ParsedJwt {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signingInput: string;
  signature: Uint8Array;
}

function decodeBase64UrlPart(part: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(part)) return null;
  return decodeBase64(part);
}

function decodeJsonPart(part: string): Record<string, unknown> | null {
  const bytes = decodeBase64UrlPart(part);
  if (bytes === null) return null;
  try {
    const parsed: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)
    );
    if (typeof parsed !== "object" || parsed === null) return null;
    if (Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

// Parsing proves shape only. Trust comes from verifyExternalJwt below.
export function parseJwt(token: unknown): ParsedJwt | null {
  if (typeof token !== "string") return null;
  const text = token.trim();
  if (text === "" || text.length > MAX_TOKEN_LENGTH) return null;
  if (/\s/.test(text)) return null;
  const parts = text.split(".");
  if (parts.length !== 3) return null;
  const header = decodeJsonPart(parts[0]);
  const payload = decodeJsonPart(parts[1]);
  const signature = decodeBase64UrlPart(parts[2]);
  if (header === null || payload === null) return null;
  if (signature === null || signature.length === 0) return null;
  return {
    header,
    payload,
    signingInput: `${parts[0]}.${parts[1]}`,
    signature,
  };
}

export interface ExternalJwtConfig {
  issuer: string;
  audience: string;
  jwksUrl: string;
  nowSeconds?: number;
}

export type ExternalJwtResult =
  | { ok: true; subject: string; email: string | null }
  | { ok: false; reason: string };

export type JwksFetch = (
  url: string
) => Promise<{
  ok: boolean;
  status?: number;
  json: () => Promise<unknown>;
  text?: () => Promise<string>;
}>;

const MAX_JWKS_BYTES = 256 * 1024;

// RS256 only, with the signing key chosen by kid from the provider JWKS.
// Claims are read only after the signature proves the token is genuine.
export async function verifyExternalJwt(
  token: unknown,
  config: ExternalJwtConfig,
  fetchFn?: JwksFetch
): Promise<ExternalJwtResult> {
  const issuer = typeof config?.issuer === "string" ? config.issuer.trim() : "";
  const audience =
    typeof config?.audience === "string" ? config.audience.trim() : "";
  const jwksUrl = cleanHttpsUrl(config?.jwksUrl);
  if (issuer === "" || audience === "" || jwksUrl === null) {
    return { ok: false, reason: "invalid_config" };
  }
  const parsed = parseJwt(token);
  if (parsed === null) return { ok: false, reason: "malformed_token" };
  if (parsed.header.alg !== "RS256") {
    return { ok: false, reason: "unsupported_alg" };
  }
  const kid = parsed.header.kid;
  if (typeof kid !== "string" || kid.trim() === "") {
    return { ok: false, reason: "missing_kid" };
  }

  let jwks: unknown;
  try {
    const response = await (fetchFn ?? ((url: string) =>
      fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5000) })))(jwksUrl);
    if (!response.ok) return { ok: false, reason: "jwks_fetch_failed" };
    if (response.text) {
      const text = await response.text();
      if (text.length > MAX_JWKS_BYTES) {
        return { ok: false, reason: "jwks_fetch_failed" };
      }
      jwks = JSON.parse(text) as unknown;
    } else {
      jwks = await response.json();
    }
  } catch {
    return { ok: false, reason: "jwks_fetch_failed" };
  }
  const keys =
    typeof jwks === "object" && jwks !== null && !Array.isArray(jwks)
      ? (jwks as Record<string, unknown>).keys
      : null;
  if (!Array.isArray(keys)) return { ok: false, reason: "jwks_fetch_failed" };
  const jwk = keys.find((key): key is Record<string, unknown> => {
    if (typeof key !== "object" || key === null || Array.isArray(key)) {
      return false;
    }
    const record = key as Record<string, unknown>;
    if (record.kid !== kid) return false;
    if (record.kty !== undefined && record.kty !== "RSA") return false;
    if (record.use !== undefined && record.use !== "sig") return false;
    if (record.alg !== undefined && record.alg !== "RS256") return false;
    return typeof record.n === "string" && typeof record.e === "string";
  });
  if (!jwk) return { ok: false, reason: "unknown_kid" };

  let verified = false;
  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: "RSA", n: jwk.n as string, e: jwk.e as string, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
    verified = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      parsed.signature,
      new TextEncoder().encode(parsed.signingInput)
    );
  } catch {
    return { ok: false, reason: "invalid_key" };
  }
  if (!verified) return { ok: false, reason: "invalid_signature" };

  const now =
    typeof config.nowSeconds === "number" && Number.isFinite(config.nowSeconds)
      ? config.nowSeconds
      : Math.floor(Date.now() / 1000);
  const claims = parsed.payload;
  if (claims.iss !== issuer) return { ok: false, reason: "invalid_issuer" };
  const audiences =
    typeof claims.aud === "string"
      ? [claims.aud]
      : Array.isArray(claims.aud)
        ? claims.aud.filter((entry) => typeof entry === "string")
        : [];
  if (!audiences.includes(audience)) {
    return { ok: false, reason: "invalid_audience" };
  }
  if (claims.exp === undefined) return { ok: false, reason: "missing_expiry" };
  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) {
    return { ok: false, reason: "invalid_expiry" };
  }
  if (now > claims.exp + CLOCK_SKEW_SECONDS) {
    return { ok: false, reason: "expired" };
  }
  if (claims.nbf !== undefined) {
    if (typeof claims.nbf !== "number" || !Number.isFinite(claims.nbf)) {
      return { ok: false, reason: "invalid_not_before" };
    }
    if (now + CLOCK_SKEW_SECONDS < claims.nbf) {
      return { ok: false, reason: "not_yet_valid" };
    }
  }
  const subject = typeof claims.sub === "string" ? claims.sub.trim() : "";
  if (subject === "") return { ok: false, reason: "missing_subject" };
  const rawEmail = typeof claims.email === "string" ? claims.email.trim() : "";
  const email = /^[^@\s]+@[^@\s]+$/.test(rawEmail) ? rawEmail : null;
  return { ok: true, subject, email };
}

export function cleanFunctionName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name) ? name : null;
}

export type FunctionTrigger = "http" | "change";

export function cleanFunctionTrigger(value: unknown): FunctionTrigger | null {
  if (typeof value !== "string") return null;
  const trigger = value.trim().toLowerCase();
  return trigger === "http" || trigger === "change" ? trigger : null;
}

export const CHANGE_EVENT_NAMES = [
  "record.created",
  "record.updated",
  "record.deleted",
  "object.created",
  "object.updated",
  "object.deleted",
  "pack.created",
] as const;

export type ChangeEventName = (typeof CHANGE_EVENT_NAMES)[number];

export function cleanChangeEventName(value: unknown): ChangeEventName | null {
  if (typeof value !== "string") return null;
  const name = value.trim().toLowerCase();
  return (CHANGE_EVENT_NAMES as readonly string[]).includes(name)
    ? (name as ChangeEventName)
    : null;
}

export interface BillingProofInput {
  apiKeyConfigured?: boolean;
  webhookSecretConfigured?: boolean;
  apiKeyPrefix?: string | null;
  webhookEventCount?: number;
  lastWebhookAt?: string | number | null;
  entitlementPro?: boolean;
}

export interface BillingCheck {
  id: string;
  ok: boolean;
  detail: string;
}

export interface BillingProofState {
  mode: "sandbox" | "live" | "unconfigured";
  ready: boolean;
  checks: BillingCheck[];
  nextStep: string;
  webhookEventCount: number;
  lastWebhookAt: string | null;
}

function cleanLastWebhookAt(value: string | number | null | undefined): string | null {
  if (typeof value === "string") {
    const text = value.trim();
    return text === "" ? null : text;
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const millis = value < 100000000000 ? value * 1000 : value;
    const date = new Date(millis);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  return null;
}

// The proof that paid billing works end to end, built from facts only.
// The key prefix is read to name the mode and is never echoed back, so no
// secret value can leak through this state.
export function billingProofState(input: BillingProofInput): BillingProofState {
  const apiKeyConfigured = input?.apiKeyConfigured === true;
  const webhookSecretConfigured = input?.webhookSecretConfigured === true;
  const entitlementPro = input?.entitlementPro === true;
  const prefix =
    typeof input?.apiKeyPrefix === "string"
      ? input.apiKeyPrefix.trim().toLowerCase()
      : "";
  const prefixShowsLive = prefix.includes("live");
  const prefixShowsSandbox = prefix.includes("test") || prefix.includes("sandbox");
  const mode: BillingProofState["mode"] = !apiKeyConfigured
    ? "unconfigured"
    : prefixShowsLive && !prefixShowsSandbox
      ? "live"
      : "sandbox";
  const modeKnown = prefixShowsLive !== prefixShowsSandbox;
  const rawCount = input?.webhookEventCount;
  const webhookEventCount =
    typeof rawCount === "number" && Number.isFinite(rawCount)
      ? Math.max(0, Math.floor(rawCount))
      : 0;
  const lastWebhookAt = cleanLastWebhookAt(input?.lastWebhookAt);

  const checks: BillingCheck[] = [
    {
      id: "api_key",
      ok: apiKeyConfigured,
      detail: apiKeyConfigured
        ? "A payment API key is configured."
        : "No payment API key is configured.",
    },
    {
      id: "api_key_mode",
      ok: mode === "live",
      detail:
        mode === "live"
          ? "The configured key is a live key."
          : !apiKeyConfigured
            ? "No key mode can be shown until a key is configured."
            : modeKnown
              ? "The configured key is a sandbox key."
              : "The key prefix does not show whether the key is live.",
    },
    {
      id: "webhook_secret",
      ok: webhookSecretConfigured,
      detail: webhookSecretConfigured
        ? "A webhook secret is configured."
        : "No webhook secret is configured.",
    },
    {
      id: "webhook_events",
      ok: webhookEventCount > 0,
      detail:
        webhookEventCount > 0
          ? `${webhookEventCount} webhook ${webhookEventCount === 1 ? "event" : "events"} recorded.${lastWebhookAt ? ` Last event at ${lastWebhookAt}.` : ""}`
          : "No webhook event has been recorded yet.",
    },
    {
      id: "entitlement",
      ok: entitlementPro,
      detail: entitlementPro
        ? "A paid entitlement has turned Pro on."
        : "No paid entitlement has turned Pro on yet.",
    },
  ];

  const ready = checks.every((check) => check.ok);
  let nextStep: string;
  if (!apiKeyConfigured) {
    nextStep = "Configure the payment API key.";
  } else if (!webhookSecretConfigured) {
    nextStep = "Configure the webhook secret.";
  } else if (webhookEventCount === 0) {
    nextStep = "Complete one payment and wait for its webhook to arrive.";
  } else if (!entitlementPro) {
    nextStep = "Confirm the paid entitlement turns Pro on after the webhook.";
  } else if (mode !== "live") {
    nextStep = modeKnown
      ? "Switch to live payment keys and run one live payment to finish the proof."
      : "Confirm the configured payment key is a live key, then run one live payment.";
  } else {
    nextStep = "Billing proof is complete. Keep watching webhook failures.";
  }

  return { mode, ready, checks, nextStep, webhookEventCount, lastWebhookAt };
}
