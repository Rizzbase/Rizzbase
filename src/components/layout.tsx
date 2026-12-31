import type { ReactNode } from "react"
import type { Go, PageProps, Theme } from "../types"
import { microsoftStoreUrl, repositoryUrl } from "../types"
import { ComingSoonNotice, Icon, Logo, StarButton, ThemeToggle } from "./ui"

export function Header({ theme, toggle, go }: PageProps) {
  const goFeatures = () => {
    go("home")
    let attempts = 0
    const tryScroll = () => {
      const target = document.querySelector("#features")
      if (target) {
        target.scrollIntoView({ behavior: "smooth" })
        return
      }
      attempts += 1
      if (attempts <= 6) window.setTimeout(tryScroll, 100)
    }
    tryScroll()
  }
  return (
    <header className="site-header">
      <Logo onClick={() => go("home")} onDark={theme === "dark"} />
      <nav>
        <button onClick={goFeatures}>FEATURES</button>
        <button onClick={() => go("studio")}>STUDIO PREVIEW</button>
        <button onClick={() => go("docs")}>DOCS</button>
        <button onClick={() => go("pricing")}>PRICING</button>
      </nav>
      <div className="header-actions">
        <StarButton />
        <ThemeToggle theme={theme} toggle={toggle} />
      </div>
    </header>
  )
}

function BadgeSet({ duplicate = false }: { duplicate?: boolean }) {
  return (
    <div className="footer-badges-group" aria-hidden={duplicate || undefined}>
        <a
          className="footer-badge"
          href="https://findly.tools/rizzbase?utm_source=rizzbase&utm_medium=badge"
          target="_blank"
          tabIndex={duplicate ? -1 : undefined}
          rel="noopener noreferrer"
        >
          <img
            className="badge-light"
            src="https://findly.tools/badges/findly-tools-badge-light.svg"
            alt="Featured on Findly.tools"
            width="175"
            height="55"
            loading="lazy"
          />
          <img
            className="badge-dark"
            src="https://findly.tools/badges/findly-tools-badge-dark.svg"
            alt=""
            aria-hidden="true"
            width="175"
            height="55"
            loading="lazy"
          />
        </a>
        <a
          className="footer-badge footer-badge-startup"
          href="https://startupfa.me/s/rizzbase?utm_source=rizzbase.tech"
          target="_blank"
          tabIndex={duplicate ? -1 : undefined}
          rel="noopener noreferrer"
        >
          <img
            className="badge-light"
            src="https://startupfa.me/badges/featured-badge-light.webp"
            alt="Rizzbase - Featured on Startup Fame"
            width="171"
            height="54"
            loading="lazy"
          />
          <img
            className="badge-dark"
            src="https://startupfa.me/badges/featured-badge-dark.webp"
            alt=""
            aria-hidden="true"
            width="171"
            height="54"
            loading="lazy"
          />
        </a>
        <a
          className="footer-badge footer-badge-greatest"
          href="https://greateststartups.com/?ref=rizzbase.tech"
          target="_blank"
          tabIndex={duplicate ? -1 : undefined}
          rel="noopener noreferrer"
        >
          <img
            src="https://greateststartups.com/api/badge/rizzbase.tech"
            alt="Featured on GreatestStartups"
            width="220"
            height="48"
            loading="lazy"
          />
        </a>
        <a
          className="footer-badge footer-badge-shiporsleep"
          href="https://shiporsleep.com/"
          target="_blank"
          tabIndex={duplicate ? -1 : undefined}
          rel="noopener noreferrer"
        >
          <img
            src="https://shiporsleep.com/badges/listed-on-shiporsleep.svg"
            alt="Listed on ShipOrSleep"
            width="190"
            height="56"
            loading="lazy"
          />
        </a>
        <a
          className="footer-badge footer-badge-findtoolfor"
          href="https://findtoolfor.com/projects/rizzbase?utm_source=badge"
          target="_blank"
          tabIndex={duplicate ? -1 : undefined}
          rel="noopener noreferrer"
        >
          <img
            className="badge-light"
            src="https://findtoolfor.com/findtoolfor/images/badges/featured-on-light.svg"
            alt="Featured on Find Tool For"
            width="150"
            height="44"
            loading="lazy"
          />
          <img
            className="badge-dark"
            src="https://findtoolfor.com/findtoolfor/images/badges/featured-on-dark.svg"
            alt=""
            aria-hidden="true"
            width="150"
            height="44"
            loading="lazy"
          />
        </a>
        <a
          className="footer-badge footer-badge-domainrank"
          href="https://domainrank.app"
          target="_blank"
          tabIndex={duplicate ? -1 : undefined}
          rel="noopener noreferrer"
        >
          <img
            className="badge-light"
            src="https://domainrank.app/api/badge/rizzbase.tech?style=normal&theme=light"
            alt="rizzbase.tech Domain Rating"
            width="234"
            height="52"
            loading="lazy"
          />
          <img
            className="badge-dark"
            src="https://domainrank.app/api/badge/rizzbase.tech?style=normal&theme=dark"
            alt=""
            aria-hidden="true"
            width="234"
            height="52"
            loading="lazy"
          />
        </a>
      
    </div>
  )
}

export function Footer({ go }: { go: Go }) {
  return (
    <footer>
      <Logo onClick={() => go("home")} onDark />
      <p>© 2026 Rizzbase. Made with zero chill.</p>
      <div>
        <button onClick={() => go("docs")}>Docs</button>
        <a href="/privacy/">Privacy</a>
        <a href="mailto:hello@rizzbase.tech">Contact</a>
        <a href={repositoryUrl} target="_blank" rel="noreferrer">
          GitHub
        </a>
        <a href="https://github.com/Rizzbase" target="_blank" rel="noreferrer">
          GitHub company
        </a>
        <a
          href="https://www.linkedin.com/company/145545719/"
          target="_blank"
          rel="noreferrer"
        >
          LinkedIn
        </a>
        <a href={microsoftStoreUrl} target="_blank" rel="noreferrer">
          Microsoft Store
        </a>
        <a href="/electron-store/">Electron guide</a>
        <a href="/indexeddb/">IndexedDB guide</a>
        <a href="/sdks/">All SDKs</a>
        <a href="/node-sdk/">Node SDK</a>
        <a href="/rust-sdk/">Rust SDK</a>
        <a href="/ruby-sdk/">Ruby SDK</a>
        <a href="/rxdb-alternative/">RxDB alternative</a>
        <a href="/turso-alternative/">Turso alternative</a>
        <span>LOCAL V1</span>
      </div>
      <div className="footer-badges" aria-label="Featured on">
        <div className="footer-badges-track">
          <BadgeSet />
          <BadgeSet duplicate />
        </div>
      </div>
    </footer>
  )
}

export function Sidebar({
  active,
  go,
  theme,
}: {
  active: string
  go: Go
  theme: Theme
}) {
  return (
    <aside className="app-sidebar">
      <Logo onClick={() => go("home")} onDark={theme === "dark"} />
      <div className="workspace">
        <i>RB</i>
        <span>
          <b>Local Project</b>
          <small>PRIVATE FILE</small>
        </span>
        <b>⌄</b>
      </div>
      <nav>
        <small>WORKSPACE</small>
        <button
          className={active === "data" ? "active" : ""}
          onClick={() => go("dashboard")}
        >
          <Icon name="data" /> Data
        </button>
        <button onClick={() => go("events")}>
          <Icon name="realtime" /> Events
        </button>
        <button
          onClick={() => {
            window.location.assign("/docs/cli")
          }}
        >
          <Icon name="data" /> Queries
        </button>
        <button
          onClick={() => {
            window.location.assign("/docs/security")
          }}
        >
          <Icon name="rules" /> Encryption
        </button>
        <button onClick={() => go("docs")}>
          <Icon name="rules" /> Docs
        </button>
      </nav>
      <div className="side-bottom">
        <button onClick={() => go("docs")}>
          ? <span>Need help, bestie?</span>
        </button>
        <div>
          <i>RB</i>
          <span>
            <b>Rizzbase</b>
            <small>Local preview</small>
          </span>
        </div>
      </div>
    </aside>
  )
}

export function AppShell({
  children,
  page,
  theme,
  toggle,
  go,
}: {
  children: ReactNode
  page: string
  theme: Theme
  toggle: () => void
  go: Go
}) {
  return (
    <div className="app-shell">
      <Sidebar active="data" go={go} theme={theme} />
      <div className="app-area">
        <header className="app-topbar">
          <div>
            <button onClick={() => go("dashboard")}>PREVIEW</button>
            <span>/</span>
            <b>{page}</b>
          </div>
          <div>
            <span className="sync">SAMPLE DATA</span>
            <ThemeToggle theme={theme} toggle={toggle} />
          </div>
        </header>
        <ComingSoonNotice message="Preview only: sample data, not connected to local .rizz files. Use the official Go SDK, Node.js SDK, or Python SDK for real local data. See Docs → Installation." />
        {children}
      </div>
    </div>
  )
}
