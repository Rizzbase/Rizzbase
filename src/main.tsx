import React, { Component, lazy, Suspense } from 'react'
import type { ReactNode } from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
import './glass.css'
import './design-polish.css'
import './micro-interactions.css'
import './motion-effects.css'

// Telemetry loads after first paint so it never competes with LCP.
const Analytics = lazy(() =>
  import('@vercel/analytics/react').then((m) => ({ default: m.Analytics })),
)
const SpeedInsights = lazy(() =>
  import('@vercel/speed-insights/react').then((m) => ({
    default: m.SpeedInsights,
  })),
)

// Phones with little memory feel every blur and infinite animation,
// and Android may kill the tab while the user is in another app.
// Lite mode trims glass blur, ambient motion and telemetry on weak
// devices or data saver, and every animation pauses while hidden.
type NavigatorHints = Navigator & {
  deviceMemory?: number
  connection?: { saveData?: boolean; effectiveType?: string }
}
const hints = navigator as NavigatorHints
const liteMode =
  hints.connection?.saveData === true ||
  (typeof hints.deviceMemory === "number" && hints.deviceMemory <= 4) ||
  (typeof navigator.hardwareConcurrency === "number" &&
    navigator.hardwareConcurrency <= 4)
if (liteMode) document.documentElement.classList.add("lite")
document.documentElement.classList.add("motion-js")

document.addEventListener("visibilitychange", () => {
  document.documentElement.classList.toggle("tab-hidden", document.hidden)
})

function captureLater(error: unknown, source: string) {
  void import('./sentry')
    .then((m) => m.captureWebsiteError(error, source))
    .catch(() => {})
}

const publicRoute = !/^\/(login|signup|cloud|admin|apply|verify|reset)/.test(window.location.pathname)
if (import.meta.env.MODE !== 'studio' && !liteMode && publicRoute) {
  const startTelemetry = () => {
    void import('./instrument').catch(() => {})
  }
  if ('requestIdleCallback' in window) {
    window.requestIdleCallback(startTelemetry, { timeout: 4000 })
  } else {
    window.setTimeout(startTelemetry, 2000)
  }
}


class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: unknown) { captureLater(error, 'react-boundary') }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <main className="auth-page">
        <section className="auth-card" role="alert">
          <div className="auth-badge">RIZZBASE CLOUD</div>
          <h1>THIS PAGE<br /><span>COULD NOT LOAD.</span></h1>
          <p>Something broke while opening this page. Reloading usually fixes it, especially right after an update. Your encrypted files are safe.</p>
          <button className="btn" type="button" onClick={() => window.location.reload()}>RELOAD PAGE</button>
          <p className="auth-switch">
            <button type="button" className="auth-inline-link" onClick={() => window.location.assign('/cloud')}>Open dashboard</button>
            {' · '}
            <button type="button" className="auth-inline-link" onClick={() => window.location.assign('/login')}>Log in</button>
          </p>
        </section>
      </main>
    )
  }
}

ReactDOM.createRoot(document.getElementById('root')!, {
  onUncaughtError: (error) => captureLater(error, 'react-uncaught'),
  onRecoverableError: (error) => captureLater(error, 'react-recoverable'),
}).render(
  <React.StrictMode>
    <AppErrorBoundary><App /></AppErrorBoundary>
    {import.meta.env.MODE !== 'studio' && !liteMode && publicRoute && (
      <Suspense fallback={null}>
        <Analytics />
        <SpeedInsights />
      </Suspense>
    )}
  </React.StrictMode>,
)

// Fade out the boot skeleton once the app has painted.
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    const boot = document.getElementById("boot-skeleton")
    if (!boot) return
    const root = document.getElementById("root")
    if (!root || root.childElementCount === 0) return
    boot.classList.add("done")
    window.setTimeout(() => boot.remove(), 400)
  })
})

// Offline fallback only. The worker caches just /offline.html and never
// app assets, so deploys are never held back by a stale cache.
if (
  import.meta.env.PROD &&
  import.meta.env.MODE !== "studio" &&
  "serviceWorker" in navigator
) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {})
  })
}
