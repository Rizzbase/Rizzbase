// Agent Passport: an AI only, self describing credential for Rizzbase Cloud.
//
// The plain passport is shown once. It carries a public manifest an AI
// client can decode without asking a human what the token is for, plus a
// secret part that never rests in D1. A browser cannot spend it: direct
// API use is refused, browser origins are refused, and access starts only
// after an MCP capable client answers an HMAC challenge with the secret.
// That answer mints a short lived agent session. Every MCP call made with
// that session writes a hash chained receipt the owner can inspect.

export const PASSPORT_PROTOCOL = "rizzbase-agent-passport/1";
export const PASSPORT_SESSION_MINUTES = 15;
export const PASSPORT_CHALLENGE_SECONDS = 120;

export const PASSPORT_SCOPES = [
  "context:read",
  "history:read",
  "usage:read",
  "projects:read",
  "collections:read",
  "keys:read",
  "billing:read",
  "limits:read",
  "docs:read",
  "receipts:read",
  "actions:propose",
] as const;
export type PassportScope = (typeof PASSPORT_SCOPES)[number];

export const PASSPORT_MCP_TOOL_SCOPES: Record<string, PassportScope> = {
  rizzbase_context: "context:read",
  rizzbase_history: "history:read",
  rizzbase_receipts: "receipts:read",
  rizzbase_action_propose: "actions:propose",
  rizzbase_usage: "usage:read",
  rizzbase_projects: "projects:read",
  rizzbase_project_metadata: "projects:read",
  rizzbase_collections_metadata: "collections:read",
  rizzbase_keys_metadata: "keys:read",
  rizzbase_billing_status: "billing:read",
  rizzbase_plan_limits: "limits:read",
  rizzbase_docs: "docs:read",
};

export function passportEnabled(value: string | undefined): boolean {
  return (value ?? "").trim().toLowerCase() === "true";
}

export function cleanPassportScopes(value: unknown): PassportScope[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > PASSPORT_SCOPES.length) {
    return null;
  }
  const scopes = [...new Set(value)];
  if (scopes.some((scope) =>
    typeof scope !== "string" || !PASSPORT_SCOPES.includes(scope as PassportScope))) {
    return null;
  }
  // Context is the point of a passport. A passport that cannot orient the
  // agent is just another key, so creation always carries it.
  if (!scopes.includes("context:read")) scopes.unshift("context:read");
  return scopes as PassportScope[];
}

export function parsePassportScopes(value: string): PassportScope[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((scope): scope is PassportScope =>
          PASSPORT_SCOPES.includes(scope as PassportScope))
      : [];
  } catch {
    return [];
  }
}

export function cleanPassportExpiryDays(value: unknown): number | null {
  if (value === undefined) return 30;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 90) {
    return null;
  }
  return value;
}

export interface PassportManifest {
  protocol: string;
  issuer: string;
  audience: string;
  passportId: string;
  name: string;
  scopes: PassportScope[];
  projectIds: string[];
  approval: "owner_approval_for_writes";
  expiresAt: string;
  handshake: { start: string; complete: string; proof: string };
  mcp: { endpoint: string; transport: string };
  rules: string[];
}

function base64UrlEncode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(value: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/")
      .padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

export function buildPassportToken(manifest: PassportManifest, secretHex: string): string {
  return `rzb_passport_v1.${base64UrlEncode(JSON.stringify(manifest))}.${secretHex}`;
}

export function parsePassportToken(
  token: unknown
): { manifest: PassportManifest; secretHex: string } | null {
  if (typeof token !== "string" || token.length > 8192) return null;
  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "rzb_passport_v1") return null;
  if (!/^[0-9a-f]{64}$/.test(parts[2])) return null;
  const decoded = base64UrlDecode(parts[1]);
  if (!decoded) return null;
  try {
    const manifest = JSON.parse(decoded) as PassportManifest;
    if (
      manifest.protocol !== PASSPORT_PROTOCOL ||
      manifest.audience !== "rizzbase-agent-passport" ||
      typeof manifest.passportId !== "string" ||
      !Array.isArray(manifest.scopes) ||
      !Array.isArray(manifest.projectIds)
    ) return null;
    return { manifest, secretHex: parts[2] };
  } catch {
    return null;
  }
}

export interface PassportClient {
  name: string;
  version: string;
  capabilities: string[];
}

export function cleanPassportClient(value: unknown): PassportClient | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const version = typeof record.version === "string" ? record.version.trim() : "";
  const capabilities = Array.isArray(record.capabilities)
    ? [...new Set(record.capabilities.filter((item): item is string =>
        typeof item === "string" && item.length <= 40))]
    : [];
  // The handshake is for MCP capable agent clients, not a person with a
  // browser form. Declaring the capability is part of the proof surface;
  // the HMAC answer is the cryptographic part.
  if (!name || name.length > 80 || version.length > 40) return null;
  if (!capabilities.includes("mcp") || !capabilities.includes("tools")) return null;
  return { name, version: version || "unknown", capabilities };
}

export function passportProofMessage(
  challengeId: string,
  nonce: string,
  client: PassportClient
): string {
  return [
    PASSPORT_PROTOCOL,
    challengeId,
    nonce,
    client.name,
    client.version,
    [...client.capabilities].sort().join(","),
  ].join("\n");
}

export function passportContextRules(): string[] {
  return [
    "You are an agent operating a Rizzbase Cloud account inside the scopes on this passport.",
    "Read context first, then history, before proposing any change.",
    "Record content is sealed. You can see metadata, counts, sizes, versions, roles and times only.",
    "Never ask the owner for a password, passphrase, plain key or record content.",
    "Writes are proposals until the owner approves them in the dashboard. State the exact action, project and reason.",
    "Every tool call writes a receipt. Cite the receipt id when you report what you did.",
    "If a scope or project is outside this passport, stop and tell the owner what access is missing.",
  ];
}
