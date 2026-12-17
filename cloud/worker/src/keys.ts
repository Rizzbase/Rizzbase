// Project scoped direct link keys and sealed record envelopes.
//
// Publishable keys are browser identifiers with narrow write only power.
// Secret keys are server credentials. Both rest in D1 as hashes only and
// both show plain text once at creation or rotation.

export type ProjectKeyType = "publishable" | "secret";
export type ProjectKeyScope =
  | "records:write"
  | "records:read"
  | "records:delete";

export const PROJECT_KEY_SCOPES: ProjectKeyScope[] = [
  "records:write",
  "records:read",
  "records:delete",
];

export function cleanProjectKeyType(value: unknown): ProjectKeyType | null {
  return value === "publishable" || value === "secret" ? value : null;
}

export function cleanProjectKeyScopes(
  value: unknown,
  keyType: ProjectKeyType
): ProjectKeyScope[] | null {
  if (value === undefined) {
    return keyType === "publishable"
      ? ["records:write"]
      : [...PROJECT_KEY_SCOPES];
  }
  if (!Array.isArray(value) || value.length === 0 || value.length > 3) {
    return null;
  }
  const scopes = [...new Set(value)];
  if (
    scopes.some(
      (scope) =>
        typeof scope !== "string" ||
        !PROJECT_KEY_SCOPES.includes(scope as ProjectKeyScope)
    )
  ) {
    return null;
  }
  // A browser key must never become a read or delete credential, even if
  // a dashboard caller asks for wider scopes by hand.
  if (
    keyType === "publishable" &&
    scopes.some((scope) => scope !== "records:write")
  ) {
    return null;
  }
  return scopes as ProjectKeyScope[];
}

export function parseStoredScopes(value: string): ProjectKeyScope[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((scope): scope is ProjectKeyScope =>
      PROJECT_KEY_SCOPES.includes(scope as ProjectKeyScope)
    );
  } catch {
    return [];
  }
}

export function cleanAllowedOrigins(
  value: unknown,
  keyType: ProjectKeyType
): string[] | null {
  if (value === undefined) return keyType === "publishable" ? null : [];
  if (!Array.isArray(value) || value.length > 10) return null;
  if (keyType === "publishable" && value.length === 0) return null;
  const origins: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    let url: URL;
    try {
      url = new URL(item.trim());
    } catch {
      return null;
    }
    const local =
      url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
      return null;
    }
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      return null;
    }
    if (!origins.includes(url.origin)) origins.push(url.origin);
  }
  return origins;
}

export function parseStoredOrigins(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((origin): origin is string => typeof origin === "string")
      : [];
  } catch {
    return [];
  }
}

export function cleanKeyExpiry(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const expiry = new Date(value);
  const now = Date.now();
  const oneYear = 366 * 24 * 60 * 60 * 1000;
  if (
    Number.isNaN(expiry.getTime()) ||
    expiry.getTime() <= now ||
    expiry.getTime() > now + oneYear
  ) {
    return undefined;
  }
  return expiry.toISOString();
}

export function cleanRecordLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const label = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(label) ? label : null;
}

export interface SealedEnvelope {
  v: 1;
  alg: "AES-256-GCM";
  kdf: "PBKDF2-SHA-256";
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export function cleanSealedEnvelope(value: unknown): string | null {
  if (typeof value !== "string" || value.length < 80 || value.length > 65536) {
    return null;
  }
  let parsed: Partial<SealedEnvelope>;
  try {
    parsed = JSON.parse(value) as Partial<SealedEnvelope>;
  } catch {
    return null;
  }
  if (
    parsed.v !== 1 ||
    parsed.alg !== "AES-256-GCM" ||
    parsed.kdf !== "PBKDF2-SHA-256" ||
    !Number.isInteger(parsed.iterations) ||
    (parsed.iterations ?? 0) < 100000 ||
    (parsed.iterations ?? 0) > 2000000 ||
    typeof parsed.salt !== "string" ||
    typeof parsed.iv !== "string" ||
    typeof parsed.ciphertext !== "string" ||
    !BASE64.test(parsed.salt) ||
    !BASE64.test(parsed.iv) ||
    !BASE64.test(parsed.ciphertext) ||
    parsed.salt.length < 16 ||
    parsed.salt.length > 64 ||
    parsed.iv.length < 12 ||
    parsed.iv.length > 32 ||
    parsed.ciphertext.length < 16
  ) {
    return null;
  }
  // Store one canonical envelope shape. Extra caller fields never rest in
  // D1 beside ciphertext.
  return JSON.stringify({
    v: 1,
    alg: parsed.alg,
    kdf: parsed.kdf,
    iterations: parsed.iterations,
    salt: parsed.salt,
    iv: parsed.iv,
    ciphertext: parsed.ciphertext,
  });
}

export function projectKeyPrefix(keyType: ProjectKeyType): string {
  return keyType === "publishable" ? "rzb_pk_" : "rzb_sk_";
}
