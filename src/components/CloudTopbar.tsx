import { useEffect, useRef, useState } from "react"
import type { Go, Theme } from "../types"
import { Logo, ThemeToggle } from "./ui"

export interface CloudNavItem {
  label: string
  onClick: () => void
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
                  className="cloud-menu-item"
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false)
                    item.onClick()
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </header>
  )
}
