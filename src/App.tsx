import { lazy, Suspense, useEffect, useRef, useState } from "react"
import type { Page, Theme } from "./types"

// Slugs only. Importing ./docs here pulled every markdown file and
// the marked parser into the main bundle for every route, including
// login on a phone. Keep this list in sync with src/docs.ts.
const DOC_SLUGS = [
  "overview", "installation", "studio", "cli", "go-sdk", "node-sdk",
  "python-sdk", "events", "format-v1", "format-v2", "project-scaling",
  "benchmarks", "sdks", "security",
]

const ROUTE_META: Record<string, { title: string; description: string; path: string }> = {
  home: { title: "Rizzbase | Build your backend. Own your database.", description: "Local encrypted document database. One V1 file capped at 64 MiB after encoding, V2 preview for larger projects, many SDKs plus Studio.", path: "/" },
  studio: { title: "Rizzbase Studio Preview", description: "Preview Rizzbase Studio, the desktop companion for encrypted local projects.", path: "/studio" },
  compare: { title: "Rizzbase Compared With SQLite and SQLCipher", description: "Honest comparison of Rizzbase, SQLite, and SQLCipher.", path: "/compare" },
  pricing: { title: "Rizzbase Pricing", description: "Free local engine, SDKs and Studio. Cloud free account open now, Pro $5 monthly, Nigeria Pro ₦7,500 for 30 days.", path: "/pricing" },
  signup: { title: "Create Rizzbase Cloud Account", description: "Free Rizzbase Cloud account with 3 projects and 100 MB encrypted storage.", path: "/signup" },
  login: { title: "Sign in to Rizzbase Cloud", description: "Sign in to Rizzbase Cloud.", path: "/login" },
}
function applyRouteMeta(page: string, docSlug?: string) {
  const meta = docSlug ? { title: `Rizzbase Docs: ${docSlug}`, description: `Rizzbase ${docSlug} guide.`, path: `/docs/${docSlug}` } : ROUTE_META[page]
  if (!meta) return
  document.title = meta.title
  const set = (selector: string, attr: string, value: string) => { const el = document.head.querySelector(selector); if (el) el.setAttribute(attr, value) }
  set('meta[name="description"]', 'content', meta.description)
  set('link[rel="canonical"]', 'href', `https://www.rizzbase.tech${meta.path}`)
  set('meta[property="og:title"]', 'content', meta.title)
  set('meta[property="og:description"]', 'content', meta.description)
  set('meta[property="og:url"]', 'content', `https://www.rizzbase.tech${meta.path}`)
}
import type { CloudSection } from "./pages/CloudDashboard"
import { MotionLayer } from "./components/MotionEffects"

// Route level code splitting. GlassSite carries the full homepage
// markup and script, so it loads on demand too. Login and cloud on
// a phone no longer download or parse the homepage first.
const GlassSite = lazy(() => import("./pages/GlassSite"))
const Landing = lazy(() => import("./pages/Landing"))
const Dashboard = lazy(() =>
  import("./pages/Preview").then((m) => ({ default: m.Dashboard })),
)
const Editor = lazy(() =>
  import("./pages/Preview").then((m) => ({ default: m.Editor })),
)
const Events = lazy(() =>
  import("./pages/Preview").then((m) => ({ default: m.Events })),
)
const Lobby = lazy(() =>
  import("./pages/Preview").then((m) => ({ default: m.Lobby })),
)
const Login = lazy(() => import("./pages/Login"))
const Signup = lazy(() => import("./pages/Signup"))
const Cloud = lazy(() => import("./pages/Cloud"))
const CloudKeys = lazy(() => import("./pages/CloudKeys"))
const CloudMembers = lazy(() => import("./pages/CloudMembers"))
const CloudDashboard = lazy(() => import("./pages/CloudDashboard"))
const CloudBilling = lazy(() => import("./pages/CloudBilling"))
const CloudEditor = lazy(() => import("./pages/CloudEditor"))
const CloudUsage = lazy(() => import("./pages/CloudUsage"))
const CloudDomains = lazy(() => import("./pages/CloudDomains"))
const CloudUsers = lazy(() => import("./pages/CloudUsers"))
const Verify = lazy(() => import("./pages/Verify"))
const ResetPassword = lazy(() => import("./pages/ResetPassword"))
const Apply = lazy(() => import("./pages/Apply"))
const Admin = lazy(() => import("./pages/Admin"))
const AdminAccept = lazy(() => import("./pages/AdminAccept"))
const Studio = lazy(() => import("./Studio"))
// Public pages only. Never mount this on login, cloud, admin or apply:
// translate.js sends page text to a translation service.
const LanguageSwitcher = lazy(() => import("./components/LanguageSwitcher"))

export default function App() {
  if (import.meta.env.MODE === "studio")
    return (
      <Suspense fallback={null}>
        <Studio />
      </Suspense>
    )

  const routePath = (): string => {
    // Clean paths are canonical (/home, /login, /apply). Old hash links
    // still work once: they are rewritten to the clean path on load.
    if (window.location.hash.startsWith("#/")) {
      const clean = window.location.hash.slice(1)
      window.history.replaceState(null, "", clean)
      return clean
    }
    return window.location.pathname
  }
  const getPage = (): Page => {
    const parts = routePath().replace(/^\//, "").split("/")
    if (parts[0] === "admin" && parts[1] === "accept") return "admin-accept"
    if (!parts[0] || parts[0] === "index.html") return "home"
    const root = parts[0] as Page
    return [
      "home",
      "dashboard",
      "lobby",
      "editor",
      "events",
      "login",
      "signup",
      "verify",
      "reset-password",
      "cloud",
      "compare",
      "pricing",
      "docs",
      "studio",
      "privacy",
      "apply",
      "admin",
      "admin-accept",
    ].includes(root)
      ? root
      : "notfound"
  }
  const getDocSlug = (): string => {
    const parts = routePath().replace(/^\//, "").split("/")
    if (parts[0] !== "docs") return "overview"
    const slug = parts[1] ?? ""
    if (!slug) return "overview"
    return DOC_SLUGS.includes(slug) ? slug : "notfound"
  }
  const getCloudView = (): string => {
    const parts = routePath().replace(/^\//, "").split("/")
    return parts[0] === "cloud" &&
      ["keys", "members", "users", "billing", "data", "storage", "realtime", "rules", "auth", "editor", "migrate", "usage", "domains"].includes(parts[1])
      ? parts[1]
      : "main"
  }
  const [page, setPage] = useState<Page>(getPage)
  const [online, setOnline] = useState<boolean>(() => navigator.onLine)
  const [routeLoading, setRouteLoading] = useState(false)
  const routeTimer = useRef<number | undefined>(undefined)
  const lastHash = useRef(window.location.pathname)
  const [docSlug, setDocSlug] = useState<string>(getDocSlug)
  const [cloudView, setCloudView] = useState<string>(getCloudView)
  const [theme, setTheme] = useState<Theme>(() => {
    const pref = localStorage.getItem("rizzbase-theme")
    if (pref === "light" || pref === "dark") return pref
    if (pref === "system")
      return window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
    return (localStorage.getItem("rizz-theme") as Theme) || "light"
  })

  useEffect(() => {
    const sync = () => {
      if (window.location.pathname !== lastHash.current) {
        lastHash.current = window.location.pathname
        setRouteLoading(true)
        window.clearTimeout(routeTimer.current)
        routeTimer.current = window.setTimeout(
          () => setRouteLoading(false),
          320,
        )
      }
      setPage(getPage())
      setDocSlug(getDocSlug())
      setCloudView(getCloudView())
    }
    window.addEventListener("popstate", sync)
    const goOnline = () => setOnline(true)
    const goOffline = () => setOnline(false)
    window.addEventListener("online", goOnline)
    window.addEventListener("offline", goOffline)
    return () => {
      window.removeEventListener("popstate", sync)
      window.removeEventListener("online", goOnline)
      window.removeEventListener("offline", goOffline)
      window.clearTimeout(routeTimer.current)
    }
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.style.colorScheme = theme
    document.documentElement.style.backgroundColor =
      theme === "dark" ? "#090D0B" : "#FFF7E9"
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", theme === "dark" ? "#090D0B" : "#FFF7E9")
    localStorage.setItem("rizz-theme", theme)
  }, [theme])

  // Public pages run the glass theme system, which owns data-theme and
  // the rizzbase-theme preference while it is mounted.
  const isPublic = ["home", "studio", "docs", "compare", "pricing", "privacy"].includes(
    page,
  )
  useEffect(() => {
    if (!isPublic) {
      const pref = localStorage.getItem("rizzbase-theme")
      if (pref === "light" || pref === "dark") setTheme(pref)
      else if (pref === "system")
        setTheme(
          window.matchMedia("(prefers-color-scheme: dark)").matches
            ? "dark"
            : "light",
        )
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPublic])

  useEffect(() => {
    const cloudTitles: Record<string, string> = {
      main: "Cloud overview", data: "Data", editor: "Editor", migrate: "Migrate",
      storage: "Storage", realtime: "Realtime", rules: "Rules", domains: "Domains",
      auth: "Account auth", members: "Members", users: "Users", keys: "API keys",
      usage: "Usage", billing: "Billing",
    }
    const titles: Record<string, string> = {
      apply: "Create free Cloud account", login: "Log in", signup: "Sign up",
      verify: "Verify email", "reset-password": "Reset password",
      admin: "Admin portal", "admin-accept": "Accept admin invite",
    }
    if (page === "privacy") { window.location.replace("/privacy/"); return }
    applyRouteMeta(page, page === "docs" ? docSlug : undefined)
    document.title = page === "notfound" || docSlug === "notfound" ? "Page not found | Rizzbase" : page === "cloud"
      ? `${cloudTitles[cloudView] ?? "Cloud"} | Rizzbase Cloud`
      : titles[page]
        ? `${titles[page]} | Rizzbase Cloud`
        : "Rizzbase | Local Encrypted Document Database SDKs"
  }, [page, cloudView, docSlug])

  const go = (next: Page) => {
    window.history.pushState(null, "", next === "home" ? "/" : next === "docs" ? "/docs/overview" : `/${next}`)
    setPage(next)
    if (next === "docs") setDocSlug("overview")
    if (next === "cloud") setCloudView("main")
    window.scrollTo({ top: 0, behavior: "smooth" })
  }
  const toggle = () => {
    const next = theme === "light" ? "dark" : "light"
    localStorage.setItem("rizzbase-theme", next)
    setTheme(next)
  }

  let content
  if (page === "dashboard")
    content = <Dashboard theme={theme} toggle={toggle} go={go} />
  else if (page === "lobby")
    content = <Lobby theme={theme} toggle={toggle} go={go} />
  else if (page === "editor")
    content = <Editor theme={theme} toggle={toggle} go={go} />
  else if (page === "events")
    content = <Events theme={theme} toggle={toggle} go={go} />
  else if (page === "apply")
    content = <Apply theme={theme} toggle={toggle} go={go} />
  else if (page === "admin")
    content = <Admin theme={theme} toggle={toggle} go={go} />
  else if (page === "admin-accept")
    content = <AdminAccept theme={theme} toggle={toggle} go={go} />
  else if (page === "login")
    content = <Login theme={theme} toggle={toggle} go={go} />
  else if (page === "signup")
    content = <Signup theme={theme} toggle={toggle} go={go} />
  else if (page === "verify")
    content = <Verify theme={theme} toggle={toggle} go={go} />
  else if (page === "reset-password")
    content = <ResetPassword theme={theme} toggle={toggle} go={go} />
  else if (page === "cloud")
    content =
      cloudView === "billing" ? (
        <CloudBilling theme={theme} toggle={toggle} go={go} />
      ) : cloudView === "keys" ? (
        <CloudKeys theme={theme} toggle={toggle} go={go} />
      ) : cloudView === "members" ? (
        <CloudMembers theme={theme} toggle={toggle} go={go} />
      ) : cloudView === "users" ? (
        <CloudUsers theme={theme} toggle={toggle} go={go} />
      ) : cloudView === "editor" ? (
        <CloudEditor theme={theme} toggle={toggle} go={go} mode="editor" />
      ) : cloudView === "domains" ? (
        <CloudDomains theme={theme} toggle={toggle} go={go} />
      ) : cloudView === "usage" ? (
        <CloudUsage theme={theme} toggle={toggle} go={go} />
      ) : cloudView === "migrate" ? (
        <CloudEditor theme={theme} toggle={toggle} go={go} mode="migrate" />
      ) : ["data", "storage", "realtime", "rules", "auth"].includes(cloudView) ? (
        <CloudDashboard theme={theme} toggle={toggle} go={go} section={cloudView as CloudSection} />
      ) : (
        <Cloud theme={theme} toggle={toggle} go={go} />
      )
  else if (page === "notfound" || docSlug === "notfound") content = (<main className="auth-page"><section className="auth-card"><div className="auth-badge">404</div><h1>Page not found.</h1><p>That route does not exist. Check the address or start from the homepage.</p><a className="btn" href="/">Go home</a></section></main>)
  else if (isPublic) content = <GlassSite />
  else content = <Landing theme={theme} toggle={toggle} go={go} />

  return (
    <>
      {routeLoading && (
        <div className="route-skeleton" aria-hidden="true">
          <div className="route-skeleton-card">
            <div className="sk sk-title" />
            <div className="sk w95" />
            <div className="sk w85" />
            <div className="sk w60" />
          </div>
        </div>
      )}
      {!online && (
        <div className="offline-banner" role="status">
          <span>You are offline. Local .rizz files are unaffected.</span>
          <a href="/offline.html">Offline page</a>
        </div>
      )}
      <Suspense
        fallback={
          <div className="route-skeleton" aria-hidden="true">
            <div className="route-skeleton-card">
              <div className="sk sk-title" />
              <div className="sk w95" />
              <div className="sk w85" />
              <div className="sk w60" />
            </div>
          </div>
        }
      >
        {content}
      </Suspense>
      <MotionLayer page={page} />
      {isPublic && (
        <Suspense fallback={null}>
          <LanguageSwitcher />
        </Suspense>
      )}
    </>
  )
}
