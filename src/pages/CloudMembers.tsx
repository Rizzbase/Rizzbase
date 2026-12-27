import { useCallback, useEffect, useState } from "react"
import type { FormEvent } from "react"
import type { PageProps } from "../types"
import { Icon } from "../components/ui"
import { CloudTopbar, cloudNavItems } from "../components/CloudTopbar"
import { LiquidLoader, SkeletonCards } from "../components/GlassLoaders"
import {
  CloudApiError,
  acceptOrganisationInvite,
  addMember,
  addOrganisationMember,
  createOrganisation,
  createOrganisationInvite,
  deleteOrganisation,
  getOrganisation,
  getStoredCloudEmail,
  getStoredCloudKey,
  listAudit,
  listMembers,
  listOrganisationMembers,
  listOrganisations,
  listProjects,
  removeMember,
  removeOrganisationMember,
  setProjectOrganisation,
  updateOrganisation,
  updateOrganisationMember,
} from "../cloud-api"
import type {
  CloudAuditEvent,
  CloudMember,
  CloudOrganisation,
  CloudOrganisationInvite,
  CloudOrganisationMember,
  CloudProject,
  OrganisationRole,
} from "../cloud-api"
import { formatApiDate } from "./Cloud"

function errorText(err: unknown, fallback: string): string {
  return err instanceof CloudApiError ? err.message : fallback
}

type AssignableOrganisationRole = Exclude<OrganisationRole, "owner">

const organisationRoleOptions: { value: AssignableOrganisationRole; label: string }[] = [
  { value: "admin", label: "Admin, manages members and invites" },
  { value: "member", label: "Member, works in organisation projects" },
  { value: "viewer", label: "Viewer, reads only" },
]

// Members (/cloud/members). Organisations group people and projects.
// Owners and admins manage organisation members and invites. Project
// owners manage editor and viewer roles by email and read the audit
// log. The server enforces roles on every route; this page only
// mirrors that, it never grants anything by itself.
export default function CloudMembers({ theme, toggle, go }: PageProps) {
  const [projects, setProjects] = useState<CloudProject[]>([])
  const [projectId, setProjectId] = useState("")
  const [members, setMembers] = useState<CloudMember[]>([])
  const [events, setEvents] = useState<CloudAuditEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [email, setEmail] = useState("")
  const [role, setRole] = useState<"editor" | "viewer">("viewer")
  const [busy, setBusy] = useState(false)
  const [confirmingId, setConfirmingId] = useState("")

  const [organisations, setOrganisations] = useState<CloudOrganisation[]>([])
  const [organisationId, setOrganisationId] = useState("")
  const [organisationMembers, setOrganisationMembers] = useState<
    CloudOrganisationMember[]
  >([])
  const [orgLoading, setOrgLoading] = useState(true)
  const [orgError, setOrgError] = useState("")
  const [orgBusy, setOrgBusy] = useState(false)
  const [newOrganisationName, setNewOrganisationName] = useState("")
  const [organisationName, setOrganisationName] = useState("")
  const [confirmingOrganisationDelete, setConfirmingOrganisationDelete] =
    useState(false)
  const [orgMemberEmail, setOrgMemberEmail] = useState("")
  const [orgMemberRole, setOrgMemberRole] =
    useState<AssignableOrganisationRole>("member")
  const [inviteEmail, setInviteEmail] = useState("")
  const [inviteRole, setInviteRole] =
    useState<AssignableOrganisationRole>("member")
  const [createdInvite, setCreatedInvite] =
    useState<CloudOrganisationInvite | null>(null)
  const [inviteCopied, setInviteCopied] = useState(false)
  const [acceptToken, setAcceptToken] = useState("")
  const [confirmingOrgMemberId, setConfirmingOrgMemberId] = useState("")
  const [attachProjectId, setAttachProjectId] = useState("")
  const [attachOrganisationId, setAttachOrganisationId] = useState("__unchanged")

  const project = projects.find((p) => p.id === projectId) ?? null
  const isOwner = project?.role === "owner" || project?.role === undefined
  const organisation =
    organisations.find((item) => item.id === organisationId) ?? null
  const canManageOrganisation =
    organisation?.role === "owner" || organisation?.role === "admin"
  const isOrganisationOwner = organisation?.role === "owner"
  const ownedProjects = projects.filter(
    (item) => item.role === "owner" || item.role === undefined,
  )
  const attachProject =
    ownedProjects.find((item) => item.id === attachProjectId) ?? null
  const currentEmail = getStoredCloudEmail() ?? ""

  const loadMembers = useCallback(async (id: string, owner: boolean) => {
    setMembers(await listMembers(id))
    setEvents(owner ? await listAudit(id).catch(() => []) : [])
  }, [])

  const applyOrganisations = useCallback(
    async (list: CloudOrganisation[], preferredId?: string) => {
      setOrganisations(list)
      const picked =
        list.find((item) => item.id === preferredId) ?? list[0] ?? null
      if (!picked) {
        setOrganisationId("")
        setOrganisationName("")
        setOrganisationMembers([])
        return null
      }
      setOrganisationId(picked.id)
      setOrganisationName(picked.name)
      setOrganisationMembers(await listOrganisationMembers(picked.id))
      return picked
    },
    [],
  )

  const loadOrganisations = useCallback(
    async (preferredId?: string) => {
      const list = await listOrganisations()
      return applyOrganisations(list, preferredId)
    },
    [applyOrganisations],
  )

  const load = useCallback(async () => {
    try {
      const list = await listProjects()
      setProjects(list)
      const wanted = new URLSearchParams(
        window.location.search.slice(1),
      ).get("project")
      const first = list.find((p) => p.id === wanted) ?? list[0]
      if (first) {
        setProjectId(first.id)
        await loadMembers(first.id, first.role === "owner" || !first.role)
      }
      const firstOwned = list.find(
        (item) => item.role === "owner" || item.role === undefined,
      )
      if (firstOwned) {
        setAttachProjectId(firstOwned.id)
        setAttachOrganisationId(
          firstOwned.organisationId === undefined
            ? "__unchanged"
            : firstOwned.organisationId ?? "",
        )
      }
      setError("")
    } catch (err) {
      setError(errorText(err, "The members page could not load. Try again."))
    } finally {
      setLoading(false)
    }
  }, [loadMembers])

  useEffect(() => {
    if (!getStoredCloudKey()) {
      window.location.assign("/login")
      return
    }
    void load()
    void (async () => {
      try {
        await loadOrganisations()
        setOrgError("")
      } catch (err) {
        setOrgError(
          errorText(err, "Organisations could not load. Try again."),
        )
      } finally {
        setOrgLoading(false)
      }
    })()
  }, [load, loadOrganisations])

  const pickProject = async (id: string) => {
    setProjectId(id)
    setError("")
    setNotice("")
    setConfirmingId("")
    const picked = projects.find((p) => p.id === id)
    try {
      await loadMembers(id, picked?.role === "owner" || !picked?.role)
    } catch (err) {
      setError(errorText(err, "Members could not load. Try again."))
    }
  }

  const handleAdd = async (event: FormEvent) => {
    event.preventDefault()
    const target = email.trim()
    if (!target || !projectId || busy) return
    setError("")
    setNotice("")
    setBusy(true)
    try {
      await addMember(projectId, target, role)
      setEmail("")
      setNotice(`${target} is now ${role} on this project.`)
      await loadMembers(projectId, isOwner)
    } catch (err) {
      setError(errorText(err, "That member could not be added."))
    } finally {
      setBusy(false)
    }
  }

  const handleRemove = async (member: CloudMember) => {
    setError("")
    setNotice("")
    setBusy(true)
    try {
      await removeMember(projectId, member.userId)
      setConfirmingId("")
      setNotice(`${member.email} was removed from this project.`)
      await loadMembers(projectId, isOwner)
    } catch (err) {
      setError(errorText(err, "That member could not be removed."))
    } finally {
      setBusy(false)
    }
  }

  const pickOrganisation = async (item: CloudOrganisation) => {
    setOrganisationId(item.id)
    setOrganisationName(item.name)
    setOrgError("")
    setNotice("")
    setConfirmingOrganisationDelete(false)
    setConfirmingOrgMemberId("")
    setCreatedInvite(null)
    setInviteCopied(false)
    try {
      const [detail, memberList] = await Promise.all([
        getOrganisation(item.id).catch(() => null),
        listOrganisationMembers(item.id),
      ])
      if (detail) {
        setOrganisations((current) =>
          current.map((entry) => (entry.id === detail.id ? detail : entry)),
        )
        setOrganisationName(detail.name)
      }
      setOrganisationMembers(memberList)
    } catch (err) {
      setOrgError(
        errorText(err, "Organisation members could not load. Try again."),
      )
    }
  }

  const handleCreateOrganisation = async (event: FormEvent) => {
    event.preventDefault()
    const name = newOrganisationName.trim()
    if (!name || orgBusy) return
    setOrgError("")
    setNotice("")
    setOrgBusy(true)
    try {
      const created = await createOrganisation(name)
      setNewOrganisationName("")
      setNotice(`Organisation ${created.name} created. You are its owner.`)
      await loadOrganisations(created.id)
    } catch (err) {
      setOrgError(errorText(err, "That organisation could not be created."))
    } finally {
      setOrgBusy(false)
    }
  }

  const handleRenameOrganisation = async (event: FormEvent) => {
    event.preventDefault()
    const name = organisationName.trim()
    if (!organisation || !name || name === organisation.name || orgBusy) return
    setOrgError("")
    setNotice("")
    setOrgBusy(true)
    try {
      const updated = await updateOrganisation(organisation.id, name)
      setOrganisations((current) =>
        current.map((entry) => (entry.id === updated.id ? updated : entry)),
      )
      setOrganisationName(updated.name)
      setNotice(`Organisation renamed to ${updated.name}.`)
    } catch (err) {
      setOrgError(errorText(err, "That organisation could not be renamed."))
    } finally {
      setOrgBusy(false)
    }
  }

  const handleDeleteOrganisation = async () => {
    if (!organisation || orgBusy) return
    setOrgError("")
    setNotice("")
    setOrgBusy(true)
    try {
      await deleteOrganisation(organisation.id)
      setConfirmingOrganisationDelete(false)
      setCreatedInvite(null)
      setNotice(`Organisation ${organisation.name} deleted.`)
      await loadOrganisations()
    } catch (err) {
      setOrgError(errorText(err, "That organisation could not be deleted."))
    } finally {
      setOrgBusy(false)
    }
  }

  const handleAddOrganisationMember = async (event: FormEvent) => {
    event.preventDefault()
    const target = orgMemberEmail.trim()
    if (!organisation || !target || orgBusy) return
    setOrgError("")
    setNotice("")
    setOrgBusy(true)
    try {
      await addOrganisationMember(organisation.id, target, orgMemberRole)
      setOrgMemberEmail("")
      setNotice(`${target} is now ${orgMemberRole} in ${organisation.name}.`)
      await loadOrganisations(organisation.id)
    } catch (err) {
      setOrgError(errorText(err, "That organisation member could not be added."))
    } finally {
      setOrgBusy(false)
    }
  }

  const handleOrganisationMemberRole = async (
    member: CloudOrganisationMember,
    nextRole: AssignableOrganisationRole,
  ) => {
    if (!organisation || orgBusy) return
    setOrgError("")
    setNotice("")
    setOrgBusy(true)
    try {
      await updateOrganisationMember(organisation.id, member.userId, nextRole)
      setNotice(`${member.email} is now ${nextRole} in ${organisation.name}.`)
      await loadOrganisations(organisation.id)
    } catch (err) {
      setOrgError(errorText(err, "That organisation role could not be changed."))
    } finally {
      setOrgBusy(false)
    }
  }

  const handleRemoveOrganisationMember = async (
    member: CloudOrganisationMember,
  ) => {
    if (!organisation || orgBusy) return
    setOrgError("")
    setNotice("")
    setOrgBusy(true)
    try {
      await removeOrganisationMember(organisation.id, member.userId)
      setConfirmingOrgMemberId("")
      setNotice(`${member.email} was removed from ${organisation.name}.`)
      await loadOrganisations(organisation.id)
    } catch (err) {
      setOrgError(
        errorText(err, "That organisation member could not be removed."),
      )
    } finally {
      setOrgBusy(false)
    }
  }

  const handleCreateInvite = async (event: FormEvent) => {
    event.preventDefault()
    const target = inviteEmail.trim()
    if (!organisation || !target || orgBusy) return
    setOrgError("")
    setNotice("")
    setOrgBusy(true)
    try {
      const invite = await createOrganisationInvite(
        organisation.id,
        target,
        inviteRole,
      )
      setCreatedInvite(invite)
      setInviteCopied(false)
      setInviteEmail("")
      setNotice(
        `Invite created for ${invite.email}. Share the token shown below with them.`,
      )
    } catch (err) {
      setOrgError(errorText(err, "That invite could not be created."))
    } finally {
      setOrgBusy(false)
    }
  }

  const handleCopyInvite = async () => {
    if (!createdInvite) return
    try {
      await navigator.clipboard.writeText(createdInvite.token)
      setInviteCopied(true)
    } catch {
      setInviteCopied(false)
    }
  }

  const handleAcceptInvite = async (event: FormEvent) => {
    event.preventDefault()
    const token = acceptToken.trim()
    if (!token || orgBusy) return
    setOrgError("")
    setNotice("")
    setOrgBusy(true)
    try {
      const knownIds = new Set(organisations.map((item) => item.id))
      const result = await acceptOrganisationInvite(token)
      setAcceptToken("")
      const list = await listOrganisations()
      const joined =
        result.organisation ??
        list.find((item) => !knownIds.has(item.id)) ??
        null
      await applyOrganisations(list, joined?.id ?? organisationId)
      setNotice(
        joined
          ? `You joined ${joined.name} as ${joined.role}.`
          : "Invite accepted. Your organisation access is ready.",
      )
    } catch (err) {
      setOrgError(errorText(err, "That invite could not be accepted."))
    } finally {
      setOrgBusy(false)
    }
  }

  const pickAttachProject = (id: string) => {
    setAttachProjectId(id)
    const picked = ownedProjects.find((item) => item.id === id)
    setAttachOrganisationId(
      !picked || picked.organisationId === undefined
        ? "__unchanged"
        : picked.organisationId ?? "",
    )
  }

  const handleAttachProject = async (event: FormEvent) => {
    event.preventDefault()
    if (!attachProject || attachOrganisationId === "__unchanged" || orgBusy) {
      return
    }
    const nextOrganisationId = attachOrganisationId || null
    setOrgError("")
    setNotice("")
    setOrgBusy(true)
    try {
      await setProjectOrganisation(attachProject.id, nextOrganisationId)
      setProjects((current) =>
        current.map((item) =>
          item.id === attachProject.id
            ? { ...item, organisationId: nextOrganisationId }
            : item,
        ),
      )
      const target = organisations.find(
        (item) => item.id === nextOrganisationId,
      )
      setNotice(
        target
          ? `Project ${attachProject.name} now belongs to ${target.name}.`
          : `Project ${attachProject.name} no longer belongs to an organisation.`,
      )
      await loadOrganisations(organisationId || undefined)
    } catch (err) {
      setOrgError(errorText(err, "That project link could not be saved."))
    } finally {
      setOrgBusy(false)
    }
  }

  if (!getStoredCloudKey()) return null

  return (
    <main className="cloud-page">
      <CloudTopbar
        theme={theme}
        toggle={toggle}
        go={go}
        email={getStoredCloudEmail() ?? ""}
        items={cloudNavItems("members")}
      />

      <div className="cloud-wrap">
        <div className="cloud-heading">
          <span className="cloud-kicker">RIZZBASE CLOUD</span>
          <h1>
            MEMBERS <span>AND TEAMS.</span>
          </h1>
          <p>
            Organisations group people and projects. Owners and admins manage
            organisation access. Project owners manage editor and viewer
            access. The server still only ever stores ciphertext.
          </p>
        </div>

        {error ? (
          <p className="cloud-error" role="alert">{error}</p>
        ) : null}
        {notice ? (
          <p className="cloud-notice" role="status">{notice}</p>
        ) : null}

        <section className="cloud-panel">
          <div className="card-title">
            <span>ORGANISATIONS</span>
            <b>{organisations.length}</b>
          </div>
          {orgError ? (
            <p className="cloud-error" role="alert">{orgError}</p>
          ) : null}
          <form className="cloud-create" onSubmit={handleCreateOrganisation}>
            <label>
              <span>NEW ORGANISATION</span>
              <input
                type="text"
                value={newOrganisationName}
                onChange={(event) => setNewOrganisationName(event.target.value)}
                placeholder="Organisation name"
                maxLength={80}
                aria-label="New organisation name"
                required
              />
            </label>
            <button className="btn" type="submit" disabled={orgBusy}>
              <Icon name="plus" /> {orgBusy ? "WORKING…" : "CREATE ORGANISATION"}
            </button>
          </form>
          <form className="cloud-create" onSubmit={handleAcceptInvite}>
            <label>
              <span>INVITE TOKEN</span>
              <input
                type="text"
                value={acceptToken}
                onChange={(event) => setAcceptToken(event.target.value)}
                placeholder="Paste an invite token"
                aria-label="Organisation invite token"
                required
              />
            </label>
            <button className="btn" type="submit" disabled={orgBusy}>
              ACCEPT INVITE
            </button>
          </form>
          {orgLoading ? (
            <LiquidLoader label="Loading organisations…" />
          ) : organisations.length === 0 ? (
            <p className="cloud-empty">
              No organisations yet. Create one above or accept an invite token.
            </p>
          ) : (
            <div className="cloud-projects">
              {organisations.map((item) => (
                <article className="cloud-project" key={item.id}>
                  <div className="cloud-project-main">
                    <b>{item.name}</b>
                    <div className="cloud-meta-chips">
                      <span className="cloud-chip">
                        <b>Members</b>{item.memberCount}
                      </span>
                      <span className="cloud-chip">
                        <b>Projects</b>{item.projectCount}
                      </span>
                      <span className="cloud-chip">
                        <b>Created</b>{formatApiDate(item.createdAt)}
                      </span>
                      <span className="cloud-chip">
                        <b>Updated</b>{formatApiDate(item.updatedAt)}
                      </span>
                    </div>
                  </div>
                  <span className="cloud-status">
                    {item.role.toUpperCase()}
                  </span>
                  <button
                    className="cloud-btn"
                    type="button"
                    disabled={orgBusy || item.id === organisationId}
                    onClick={() => void pickOrganisation(item)}
                  >
                    {item.id === organisationId ? "SELECTED" : "SELECT"}
                  </button>
                </article>
              ))}
            </div>
          )}
          {organisation && canManageOrganisation ? (
            <form className="cloud-create" onSubmit={handleRenameOrganisation}>
              <label>
                <span>ORGANISATION NAME</span>
                <input
                  type="text"
                  value={organisationName}
                  onChange={(event) => setOrganisationName(event.target.value)}
                  maxLength={80}
                  aria-label="Organisation name"
                  required
                />
              </label>
              <button
                className="btn"
                type="submit"
                disabled={
                  orgBusy ||
                  !organisationName.trim() ||
                  organisationName.trim() === organisation.name
                }
              >
                RENAME
              </button>
              {isOrganisationOwner ? (
                confirmingOrganisationDelete ? (
                  <span className="cloud-project-actions">
                    <span className="cloud-confirm-text">
                      Delete this organisation?
                    </span>
                    <button
                      className="cloud-btn danger"
                      type="button"
                      disabled={orgBusy}
                      onClick={() => void handleDeleteOrganisation()}
                    >
                      YES, DELETE
                    </button>
                    <button
                      className="cloud-btn"
                      type="button"
                      onClick={() => setConfirmingOrganisationDelete(false)}
                    >
                      KEEP
                    </button>
                  </span>
                ) : (
                  <button
                    className="cloud-btn danger"
                    type="button"
                    disabled={orgBusy}
                    onClick={() => setConfirmingOrganisationDelete(true)}
                  >
                    DELETE ORGANISATION
                  </button>
                )
              ) : null}
            </form>
          ) : organisation ? (
            <p className="cloud-empty">
              Your {organisation.role} role can read this organisation. Owners
              and admins manage its name, members and invites.
            </p>
          ) : null}
        </section>

        {organisation ? (
          <section className="cloud-panel">
            <div className="card-title">
              <span>ORGANISATION MEMBERS</span>
              <b>{organisation.name.toUpperCase()}</b>
            </div>
            {organisationMembers.length === 0 ? (
              <p className="cloud-empty">No organisation members loaded yet.</p>
            ) : (
              <div className="cloud-projects">
                {organisationMembers.map((member) => (
                  <article className="cloud-project" key={member.userId}>
                    <div className="cloud-project-main">
                      <b>{member.email}</b>
                      <span>joined {formatApiDate(member.createdAt)}</span>
                    </div>
                    {canManageOrganisation &&
                    member.role !== "owner" &&
                    member.email !== currentEmail ? (
                      <select
                        value={member.role}
                        onChange={(event) =>
                          void handleOrganisationMemberRole(
                            member,
                            event.target.value as AssignableOrganisationRole,
                          )
                        }
                        aria-label={`Role for ${member.email}`}
                        disabled={orgBusy}
                      >
                        {organisationRoleOptions.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="cloud-status">
                        {member.role.toUpperCase()}
                      </span>
                    )}
                    {canManageOrganisation && member.role !== "owner" ? (
                      confirmingOrgMemberId === member.userId ? (
                        <span className="cloud-project-actions">
                          <span className="cloud-confirm-text">Remove?</span>
                          <button
                            className="cloud-btn danger"
                            type="button"
                            disabled={orgBusy}
                            onClick={() =>
                              void handleRemoveOrganisationMember(member)
                            }
                          >
                            YES
                          </button>
                          <button
                            className="cloud-btn"
                            type="button"
                            onClick={() => setConfirmingOrgMemberId("")}
                          >
                            KEEP
                          </button>
                        </span>
                      ) : (
                        <button
                          className="cloud-btn"
                          type="button"
                          disabled={orgBusy}
                          onClick={() =>
                            setConfirmingOrgMemberId(member.userId)
                          }
                        >
                          REMOVE
                        </button>
                      )
                    ) : null}
                  </article>
                ))}
              </div>
            )}

            {canManageOrganisation ? (
              <>
                <form
                  className="cloud-create"
                  onSubmit={handleAddOrganisationMember}
                >
                  <label>
                    <span>ADD BY EMAIL</span>
                    <input
                      type="email"
                      value={orgMemberEmail}
                      onChange={(event) => setOrgMemberEmail(event.target.value)}
                      placeholder="teammate@example.com"
                      aria-label="Organisation member email"
                      required
                    />
                  </label>
                  <label>
                    <span>ROLE</span>
                    <select
                      value={orgMemberRole}
                      onChange={(event) =>
                        setOrgMemberRole(
                          event.target.value as AssignableOrganisationRole,
                        )
                      }
                      aria-label="Organisation member role"
                    >
                      {organisationRoleOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button className="btn" type="submit" disabled={orgBusy}>
                    <Icon name="plus" /> ADD MEMBER
                  </button>
                </form>
                <p className="cloud-empty">
                  They need a Rizzbase Cloud account with that email first.
                  Adding an existing member updates their role.
                </p>
                <form className="cloud-create" onSubmit={handleCreateInvite}>
                  <label>
                    <span>INVITE BY EMAIL</span>
                    <input
                      type="email"
                      value={inviteEmail}
                      onChange={(event) => setInviteEmail(event.target.value)}
                      placeholder="teammate@example.com"
                      aria-label="Organisation invite email"
                      required
                    />
                  </label>
                  <label>
                    <span>INVITE ROLE</span>
                    <select
                      value={inviteRole}
                      onChange={(event) =>
                        setInviteRole(
                          event.target.value as AssignableOrganisationRole,
                        )
                      }
                      aria-label="Organisation invite role"
                    >
                      {organisationRoleOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button className="btn" type="submit" disabled={orgBusy}>
                    CREATE INVITE
                  </button>
                </form>
                {createdInvite ? (
                  <div className="cloud-key-box">
                    <span>
                      INVITE TOKEN FOR {createdInvite.email.toUpperCase()} AS{" "}
                      {createdInvite.role.toUpperCase()}. IT EXPIRES{" "}
                      {formatApiDate(createdInvite.expiresAt).toUpperCase()}
                    </span>
                    <code>{createdInvite.token}</code>
                    <button
                      className="cloud-btn accent"
                      type="button"
                      onClick={() => void handleCopyInvite()}
                    >
                      {inviteCopied ? "COPIED" : "COPY TOKEN"}
                    </button>
                  </div>
                ) : null}
              </>
            ) : null}
          </section>
        ) : null}

        <section className="cloud-panel">
          <div className="card-title">
            <span>PROJECT ORGANISATION</span>
            <b>OWNER ONLY</b>
          </div>
          {ownedProjects.length === 0 ? (
            <p className="cloud-empty">
              No owned projects yet. Create a project before linking it to an
              organisation.
            </p>
          ) : (
            <form className="cloud-create" onSubmit={handleAttachProject}>
              <label>
                <span>PROJECT</span>
                <select
                  value={attachProjectId}
                  onChange={(event) => pickAttachProject(event.target.value)}
                  aria-label="Project to link"
                >
                  {ownedProjects.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>ORGANISATION</span>
                <select
                  value={attachOrganisationId}
                  onChange={(event) =>
                    setAttachOrganisationId(event.target.value)
                  }
                  aria-label="Organisation for project"
                >
                  {attachOrganisationId === "__unchanged" ? (
                    <option value="__unchanged">
                      Choose an organisation or no organisation
                    </option>
                  ) : null}
                  <option value="">No organisation</option>
                  {attachOrganisationId &&
                  attachOrganisationId !== "__unchanged" &&
                  !organisations.some(
                    (item) => item.id === attachOrganisationId,
                  ) ? (
                    <option value={attachOrganisationId}>
                      Current organisation
                    </option>
                  ) : null}
                  {organisations.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} ({item.role})
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="btn"
                type="submit"
                disabled={
                  orgBusy ||
                  !attachProject ||
                  attachOrganisationId === "__unchanged"
                }
              >
                SAVE PROJECT LINK
              </button>
            </form>
          )}
          <p className="cloud-empty">
            Linking a project shares its organisation context with the team.
            Choosing no organisation removes that link.
          </p>
        </section>

        <section className="cloud-panel">
          <div className="card-title">
            <span>PROJECT MEMBERS</span>
            <b>{project?.role?.toUpperCase() ?? ""}</b>
          </div>
          <div className="cloud-create">
            <select
              value={projectId}
              onChange={(event) => void pickProject(event.target.value)}
              aria-label="Project"
              disabled={loading || projects.length === 0}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.role ? ` (${p.role})` : ""}
                </option>
              ))}
            </select>
          </div>
          {loading ? (
            <SkeletonCards label="Loading members…" />
          ) : projects.length === 0 ? (
            <p className="cloud-empty">
              No Projects yet. Create one on the projects page first.
            </p>
          ) : (
            <div className="cloud-projects">
              {members.map((member) => (
                <article className="cloud-project" key={member.userId}>
                  <div className="cloud-project-main">
                    <b>{member.email}</b>
                    <span>joined {formatApiDate(member.createdAt)}</span>
                  </div>
                  <span className="cloud-status">{member.role.toUpperCase()}</span>
                  {isOwner && member.role !== "owner" ? (
                    confirmingId === member.userId ? (
                      <span className="cloud-project-actions">
                        <span className="cloud-confirm-text">Remove?</span>
                        <button
                          className="cloud-btn danger"
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRemove(member)}
                        >
                          YES
                        </button>
                        <button
                          className="cloud-btn"
                          type="button"
                          onClick={() => setConfirmingId("")}
                        >
                          KEEP
                        </button>
                      </span>
                    ) : (
                      <button
                        className="cloud-btn"
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmingId(member.userId)}
                      >
                        REMOVE
                      </button>
                    )
                  ) : null}
                </article>
              ))}
            </div>
          )}
        </section>

        {isOwner && projects.length > 0 ? (
          <section className="cloud-panel">
            <div className="card-title">
              <span>ADD PROJECT MEMBER</span>
              <b>OWNER ONLY</b>
            </div>
            <form className="cloud-create" onSubmit={handleAdd}>
              <input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="teammate@example.com"
                aria-label="Member email"
                required
              />
              <select
                value={role}
                onChange={(event) =>
                  setRole(event.target.value as "editor" | "viewer")
                }
                aria-label="Role"
              >
                <option value="viewer">Viewer, reads only</option>
                <option value="editor">Editor, writes too</option>
              </select>
              <button className="btn" type="submit" disabled={busy}>
                <Icon name="plus" /> {busy ? "ADDING…" : "ADD MEMBER"}
              </button>
            </form>
            <p className="cloud-empty">
              They need a Rizzbase Cloud account with that email first.
              Adding an existing member updates their role.
            </p>
          </section>
        ) : null}

        {isOwner && events.length > 0 ? (
          <section className="cloud-panel">
            <div className="card-title">
              <span>AUDIT LOG</span>
              <b>{events.length}</b>
            </div>
            <div className="cloud-projects">
              {events.map((event) => (
                <article className="cloud-project" key={event.id}>
                  <div className="cloud-project-main">
                    <b>{event.action}</b>
                    <span>
                      {formatApiDate(event.createdAt)}
                      {event.detail ? ` · ${event.detail}` : ""}
                    </span>
                  </div>
                </article>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </main>
  )
}
