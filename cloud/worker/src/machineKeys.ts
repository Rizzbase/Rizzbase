// Machine to machine keys are server credentials for one named set of
// projects. They are separate from agent keys, which stay read only MCP
// metadata credentials, and from project keys, which bind one project.

export const MACHINE_KEY_SCOPES = [
  "projects:read",
  "records:read",
  "records:write",
  "records:delete",
  "usage:read",
] as const;

export type MachineKeyScope = (typeof MACHINE_KEY_SCOPES)[number];

export function cleanMachineKeyScopes(
  value: unknown
): MachineKeyScope[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MACHINE_KEY_SCOPES.length) {
    return null;
  }
  const scopes = [...new Set(value)];
  if (
    scopes.some(
      (scope) =>
        typeof scope !== "string" ||
        !MACHINE_KEY_SCOPES.includes(scope as MachineKeyScope)
    )
  ) {
    return null;
  }
  return scopes as MachineKeyScope[];
}

export function parseMachineKeyScopes(value: string): MachineKeyScope[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((scope): scope is MachineKeyScope =>
          MACHINE_KEY_SCOPES.includes(scope as MachineKeyScope)
        )
      : [];
  } catch {
    return [];
  }
}

// The complete machine route surface. Dashboard, admin, billing, member,
// organisation and key management routes are absent by design.
export function machineRouteScope(
  method: string,
  routeKey: string
): MachineKeyScope | null {
  if (method === "GET" && routeKey === "projects") return "projects:read";
  if (method === "GET" && routeKey === "usage") return "usage:read";
  if (
    method === "GET" &&
    routeKey === "projects/:id/collections"
  ) {
    return "records:read";
  }
  if (
    routeKey === "projects/:id/collections/:collection/records" ||
    routeKey === "projects/:id/collections/:collection/records/:recordId"
  ) {
    if (method === "GET") return "records:read";
    if (method === "POST" || method === "PUT") return "records:write";
    if (method === "DELETE") return "records:delete";
  }
  return null;
}
