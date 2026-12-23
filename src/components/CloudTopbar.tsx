import { useEffect, useRef, useState } from "react"
import type { Go, Theme } from "../types"
import { Logo, ThemeToggle } from "./ui"

export interface CloudNavItem {
  label: string
  hint?: string
  active?: boolean
  onClick: () => void
}

// One menu for every cloud page, so the hamburger always shows the
// full map: what each page is for, in plain words.
export function cloudNavItems(active: string): CloudNavItem[] {
  const go = (path: string) => () => window.location.assign(path)
  return [
    { label: "Overview", hint: "Projects, usage, create and push", active: active === "main", onClick: go("/cloud") },
    { label: "Data", hint: "Encrypted project files and app setup", active: active === "data", onClick: go("/cloud/data") },
    { label: "Editor", hint: "Query sealed collections in your browser", active: active === "editor", onClick: go("/cloud/editor") },
    { label: "Migrate", hint: "Import records and app users, sealed here", active: active === "migrate", onClick: go("/cloud/migrate") },
    { label: "Storage", hint: "Sealed files beside your database", active: active === "storage", onClick: go("/cloud/storage") },
    { label: "Realtime", hint: "Encrypted change packs and live sync", active: active === "realtime", onClick: go("/cloud/realtime") },
    { label: "Rules", hint: "Roles, simulator, members and audit", active: active === "rules", onClick: go("/cloud/rules") },
    { label: "Auth", hint: "Account, verification, password and keys", active: active === "auth", onClick: go("/cloud/auth") },
    { label: "Members", hint: "Who can read or write each project", active: active === "members", onClick: go("/cloud/members") },
    { label: "API Keys", hint: "Keys for your app server", active: active === "keys", onClick: go("/cloud/keys") },
    { label: "Usage", hint: "Limits, sealed proof, export and delete", active: active === "usage", onClick: go("/cloud/usage") },
    { label: "Billing", hint: "Plan, pricing and payment", active: active === "billing", onClick: go("/cloud/billing") },
    { label: "Log out", hint: "Revoke this dashboard session", onClick: () => { void import("../cloud-api").then((m) => m.logout()) } },
  ]
}


// Small stroke icons, one per destination, so the rail scans by shape
// instead of reading every label.
const NAV_ICONS: Record<string, string> = {
  Overview: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  Data: "M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3ZM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  Editor: "m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14",
  Migrate: "M12 3v12m0 0 4-4m-4 4-4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2",
  Storage: "M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM4 12h16M8 9h.01M8 15.5h.01",
  Realtime: "M13 2 4.5 13.5H11L9.5 22 19 10h-6.5z",
  Rules: "M12 3l7 3v5c0 4.6-3 8.4-7 10-4-1.6-7-5.4-7-10V6zM9 12l2 2 4-4",
  Auth: "M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM5 21c.8-3.4 3.6-5 7-5s6.2 1.6 7 5",
  Members: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM3 20c.6-3 3-4.5 6-4.5s5.4 1.5 6 4.5M16 5.2a3.5 3.5 0 0 1 0 6.3M17.5 15.8c2 .6 3.2 2 3.6 4.2",
  "API Keys": "m14 10 7-7M11 13a5 5 0 1 1-7 7 5 5 0 0 1 7-7ZM15 6l3 3M18 3l3 3",
  Usage: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  Billing: "M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18M7 15h4",
  "Log out": "M9 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3M16 17l5-5-5-5M21 12H9",
}

function NavIcon({ label }: { label: string }) {
  const d = NAV_ICONS[label]
  if (!d) return null
  return (
    <svg className="cloud-nav-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} />
    </svg>
  )
}

// Grouped map of the dashboard. Every existing destination stays, in
// the same order inside its group, with the same route and action.
const NAV_GROUPS: { title: string; labels: string[] }[] = [
  { title: "Workspace", labels: ["Overview", "Data", "Editor", "Migrate"] },
  { title: "Platform", labels: ["Storage", "Realtime", "Rules"] },
  { title: "Access", labels: ["Auth", "Members", "API Keys"] },
  { title: "Account", labels: ["Usage", "Billing"] },
]

function groupedItems(items: CloudNavItem[]) {
  const byLabel = new Map(items.map((item) => [item.label, item]))
  const grouped = NAV_GROUPS.map((group) => ({
    title: group.title,
    items: group.labels
      .map((label) => byLabel.get(label))
      .filter((item): item is CloudNavItem => Boolean(item)),
  })).filter((group) => group.items.length > 0)
  const known = new Set(NAV_GROUPS.flatMap((group) => group.labels))
  const rest = items.filter((item) => !known.has(item.label) && item.label !== "Log out")
  if (rest.length > 0) grouped.push({ title: "More", items: rest })
  return grouped
}

// Shared cloud top bar. Desktop shows the actions inline. On mobile the
// actions move into a hamburger dropdown so the logo, theme toggle and
// menu button always fit on one line.
export function CloudTopbar({
  theme,
  toggle,
  go,
  email,
  items,
}: {
  theme: Theme
  toggle: () => void
  go: Go
  email: string
  items: CloudNavItem[]
}) {
  const [open, setOpen] = useState(false)
  const shellRef = useRef<HTMLDivElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointer = (event: PointerEvent) => {
      if (shellRef.current && !shellRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false)
        toggleRef.current?.focus()
      }
    }
    document.addEventListener("pointerdown", onPointer)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("pointerdown", onPointer)
      document.removeEventListener("keydown", onKey)
    }
  }, [open ])

  return (
    <>
      {items.length > 2 ? (
        <nav className="cloud-rail" aria-label="Cloud">
          <div className="cloud-rail-brand">
            <span className="cloud-rail-mark" aria-hidden="true">R</span>
            <span className="cloud-rail-brand-text">
              <b>Rizzbase</b>
              <small>Cloud console</small>
            </span>
          </div>
          <div className="cloud-rail-scroll">
            {groupedItems(items).map((group) => (
              <div className="cloud-rail-group" key={group.title}>
                <span className="cloud-rail-group-title">{group.title}</span>
                {group.items.map((item) => (
                  <button
                    key={item.label}
                    className={`cloud-rail-item${item.active ? " active" : ""}`}
                    type="button"
                    aria-current={item.active ? "page" : undefined}
                    title={item.hint}
                    onClick={item.onClick}
                  >
                    <NavIcon label={item.label} />
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
          <div className="cloud-rail-foot">
            {email ? <span className="cloud-rail-email" title={email}>{email}</span> : null}
            {items.filter((item) => item.label === "Log out").map((item) => (
              <button
                key={item.label}
                className="cloud-rail-item rail-logout"
                type="button"
                title={item.hint}
                onClick={item.onClick}
              >
                <NavIcon label={item.label} />
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </nav>
      ) : null}
      <header className={`cloud-topbar${open ? " menu-open" : ""}`}>
      <Logo onClick={() => go("home")} onDark={theme === "dark"} />
      <div className="cloud-topbar-actions">
        <span className="cloud-email">{email}</span>
        {items.map((item) => (
          <button
            key={item.label}
            className="cloud-nav-btn cloud-nav-inline"
            type="button"
            onClick={item.onClick}
          >
            {item.label}
          </button>
        ))}
        <ThemeToggle theme={theme} toggle={toggle} />
        <div className="cloud-menu-shell" ref={shellRef}>
          <button
            ref={toggleRef}
            className="cloud-menu-toggle"
            type="button"
            aria-label={open ? "Close cloud menu" : "Open cloud menu"}
            aria-expanded={open}
            aria-haspopup="menu"
            onClick={() => setOpen((value) => !value)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              {open ? (
                <path d="m6 6 12 12M18 6 6 18" />
              ) : (
                <path d="M4 7h16M4 12h16M4 17h16" />
              )}
            </svg>
          </button>
          {open ? (
            <div className="cloud-menu" role="menu">
              {email ? <span className="cloud-menu-email">{email}</span> : null}
              {groupedItems(items).map((group) => (
                <div className="cloud-menu-group" key={group.title}>
                  <span className="cloud-menu-group-title">{group.title}</span>
                  {group.items.map((item) => (
                    <button
                      key={item.label}
                      className={`cloud-menu-item${item.active ? " active" : ""}`}
                      type="button"
                      role="menuitem"
                      aria-current={item.active ? "page" : undefined}
                      onClick={() => {
                        setOpen(false)
                        item.onClick()
                      }}
                    >
                      <NavIcon label={item.label} />
                      <span className="cloud-menu-item-text">
                        <span>{item.label}</span>
                        {item.hint ? <small>{item.hint}</small> : null}
                      </span>
                    </button>
                  ))}
                </div>
              ))}
              {items.filter((item) => item.label === "Log out").map((item) => (
                <button
                  key={item.label}
                  className="cloud-menu-item cloud-menu-logout"
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false)
                    item.onClick()
                  }}
                >
                  <NavIcon label={item.label} />
                  <span className="cloud-menu-item-text">
                    <span>{item.label}</span>
                    {item.hint ? <small>{item.hint}</small> : null}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
      </header>
    </>
  )
}
