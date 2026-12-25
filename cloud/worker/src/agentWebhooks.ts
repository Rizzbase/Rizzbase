// Scoped agent access and signed metadata webhooks.
import { cleanHttpsUrl } from "./edge.ts";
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
  // No scopes named means no scopes granted, never every scope.
  if (value === undefined) return null;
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

export function cleanWebhookUrl(value: unknown): string | null {
  // Same public https rule as JWKS addresses: standard port only, no
  // local names, no private or reserved address literals.
  return cleanHttpsUrl(value);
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
