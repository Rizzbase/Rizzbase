import { useEffect, useRef, useState } from "react"
import type { Page, Theme } from "./types"
import { docs as docEntries } from "./docs"
import Landing from "./pages/Landing"
import { Dashboard, Editor, Events, Lobby } from "./pages/Preview"
import Login from "./pages/Login"
import Signup from "./pages/Signup"
import Cloud from "./pages/Cloud"
import CloudKeys from "./pages/CloudKeys"
import CloudMembers from "./pages/CloudMembers"
import CloudDashboard from "./pages/CloudDashboard"
import CloudBilling from "./pages/CloudBilling"
import CloudEditor from "./pages/CloudEditor"
import CloudUsage from "./pages/CloudUsage"
import CloudDomains from "./pages/CloudDomains"
import CloudUsers from "./pages/CloudUsers"
import type { CloudSection } from "./pages/CloudDashboard"
import Verify from "./pages/Verify"
import ResetPassword from "./pages/ResetPassword"
import GlassSite from "./pages/GlassSite"
import Apply from "./pages/Apply"
import Admin from "./pages/Admin"
import AdminAccept from "./pages/AdminAccept"
import Studio from "./Studio"

export default function App() {
  if (import.meta.env.MODE === "studio") return <Studio />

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
    const root = routePath().replace(/^\//, "").split("/")[0] as Page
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
      : "home"
  }
  const getDocSlug = (): string => {
    const parts = routePath().replace(/^\//, "").split("/")
    const slug = parts[1] ?? ""
    return docEntries.some((d) => d.slug === slug) ? slug : "overview"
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
  const [, setDocSlug] = useState<string>(getDocSlug)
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

  const go = (next: Page) => {
    window.history.pushState(null, "", next === "docs" ? "/docs/overview" : `/${next}`)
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
      {content}
    </>
  )
}
