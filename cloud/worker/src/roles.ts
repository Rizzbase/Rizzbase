// Project roles. The server cannot inspect encrypted records, so roles
// govern who may act on a project, never what the records say. Deny by
// default: every action names the weakest role allowed to perform it.

export type ProjectRole = "owner" | "editor" | "viewer";
export type ProjectAction = "read" | "write" | "manage";

const RANK: Record<ProjectRole, number> = { viewer: 1, editor: 2, owner: 3 };
const NEEDED: Record<ProjectAction, number> = { read: 1, write: 2, manage: 3 };

export function cleanRole(value: unknown): ProjectRole | null {
  return value === "owner" || value === "editor" || value === "viewer"
    ? value
    : null;
}

// Invites grant editor or viewer only. Ownership moves by transfer, never
// by invite, so an invite can never mint a second owner by accident.
export function cleanInviteRole(value: unknown): "editor" | "viewer" | null {
  return value === "editor" || value === "viewer" ? value : null;
}

export function roleAllows(
  role: ProjectRole | null,
  action: ProjectAction
): boolean {
  return role !== null && RANK[role] >= NEEDED[action];
}
