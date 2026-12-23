// Organisation roles. Organisation membership governs organisation
// management only in this slice. It never widens a project role, so a
// person still needs project membership before project data routes open.

export type OrganisationRole = "owner" | "admin" | "member" | "viewer";
export type OrganisationAction = "read" | "manage" | "own";

const RANK: Record<OrganisationRole, number> = {
  viewer: 1,
  member: 2,
  admin: 3,
  owner: 4,
};
const NEEDED: Record<OrganisationAction, number> = {
  read: 1,
  manage: 3,
  own: 4,
};

export function cleanOrganisationRole(
  value: unknown
): OrganisationRole | null {
  return value === "owner" ||
    value === "admin" ||
    value === "member" ||
    value === "viewer"
    ? value
    : null;
}

// Invites can never mint an owner. Ownership is granted only by an
// existing owner through the member role route.
export function cleanOrganisationInviteRole(
  value: unknown
): "admin" | "member" | "viewer" | null {
  return value === "admin" || value === "member" || value === "viewer"
    ? value
    : null;
}

export function organisationRoleAllows(
  role: OrganisationRole | null,
  action: OrganisationAction
): boolean {
  return role !== null && RANK[role] >= NEEDED[action];
}
