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
          <span className="cloud-rail-title">RIZZBASE CLOUD</span>
          {items.map((item) => (
            <button
              key={item.label}
              className={`cloud-rail-item${item.active ? " active" : ""}${item.label === "Log out" ? " rail-logout" : ""}`}
              type="button"
              aria-current={item.active ? "page" : undefined}
              onClick={item.onClick}
            >
              <span>{item.label}</span>
              {item.hint ? <small>{item.hint}</small> : null}
            </button>
          ))}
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
              {items.map((item) => (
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
                  <span>{item.label}</span>
                  {item.hint ? <small>{item.hint}</small> : null}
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
