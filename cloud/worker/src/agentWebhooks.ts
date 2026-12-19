// Scoped agent access and signed metadata webhooks.
//
// Agent keys can read MCP metadata only. They cannot use project routes,
// billing checkout, export, delete or key management. Optional project
// allowlists narrow project shaped tools further. Webhook payloads carry
// routing facts only: event type, project id, collection label, record or
// object id, version, size and time. Record content has no field here.

export const AGENT_SCOPES = [
  "usage:read",
  "projects:read",
  "collections:read",
  "keys:read",
  "billing:read",
  "limits:read",
  "docs:read",
] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];

export const MCP_TOOL_SCOPES: Record<string, AgentScope> = {
  rizzbase_usage: "usage:read",
  rizzbase_projects: "projects:read",
  rizzbase_project_metadata: "projects:read",
  rizzbase_collections_metadata: "collections:read",
  rizzbase_keys_metadata: "keys:read",
  rizzbase_billing_status: "billing:read",
  rizzbase_plan_limits: "limits:read",
  rizzbase_docs: "docs:read",
};

export function cleanAgentScopes(value: unknown): AgentScope[] | null {
  if (value === undefined) return [...AGENT_SCOPES];
  if (!Array.isArray(value) || value.length === 0 || value.length > AGENT_SCOPES.length) {
    return null;
  }
  const scopes = [...new Set(value)];
  if (
    scopes.some(
      (scope) =>
        typeof scope !== "string" ||
        !AGENT_SCOPES.includes(scope as AgentScope)
    )
  ) {
    return null;
  }
  return scopes as AgentScope[];
}

export function parseAgentScopes(value: string): AgentScope[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((scope): scope is AgentScope =>
          AGENT_SCOPES.includes(scope as AgentScope)
        )
      : [];
  } catch {
    return [];
  }
}

export function cleanProjectAllowlist(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 25) return null;
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    const id = item.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) return null;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

export function parseProjectAllowlist(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

export const WEBHOOK_EVENTS = [
  "record.created",
  "record.updated",
  "record.deleted",
  "object.created",
  "object.updated",
  "object.deleted",
  "pack.created",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
export type ChangeEventType = WebhookEvent | "webhook.test";

export function cleanWebhookEvents(value: unknown): WebhookEvent[] | null {
  if (value === undefined) return [...WEBHOOK_EVENTS];
  if (!Array.isArray(value) || value.length === 0 || value.length > WEBHOOK_EVENTS.length) {
    return null;
  }
  const events = [...new Set(value)];
  if (
    events.some(
      (event) =>
        typeof event !== "string" ||
        !WEBHOOK_EVENTS.includes(event as WebhookEvent)
    )
  ) {
    return null;
  }
  return events as WebhookEvent[];
}

export function parseWebhookEvents(value: string): WebhookEvent[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((event): event is WebhookEvent =>
          WEBHOOK_EVENTS.includes(event as WebhookEvent)
        )
      : [];
  } catch {
    return [];
  }
}

function privateIpv4(hostname: string): boolean {
  const parts = hostname.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d+$/.test(part))) return false;
  const nums = parts.map(Number);
  if (nums.some((num) => num < 0 || num > 255)) return true;
  const [a, b] = nums;
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

export function cleanWebhookUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    !host.includes(".") ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.includes(":") ||
    privateIpv4(host)
  ) {
    return null;
  }
  return url.toString();
}

export interface ChangeEventPayload {
  id: string;
  type: ChangeEventType;
  projectId: string;
  collection: string | null;
  recordId: string | null;
  objectId: string | null;
  version: number | null;
  sizeBytes: number | null;
  actorKind: string;
  createdAt: string;
  sealedBoundary: string;
}

export function changeEventPayload(input: Omit<ChangeEventPayload, "sealedBoundary">): ChangeEventPayload {
  return {
    ...input,
    sealedBoundary: "Metadata only. Record content stays sealed on user devices.",
  };
}
