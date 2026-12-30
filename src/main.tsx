import React, { lazy, Suspense } from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
import './glass.css'
import './design-polish.css'
import './micro-interactions.css'

// Telemetry loads after first paint so it never competes with LCP.
const Analytics = lazy(() =>
  import('@vercel/analytics/react').then((m) => ({ default: m.Analytics })),
)
const SpeedInsights = lazy(() =>
  import('@vercel/speed-insights/react').then((m) => ({
    default: m.SpeedInsights,
  })),
)

function captureLater(error: unknown, source: string) {
  void import('./sentry')
    .then((m) => m.captureWebsiteError(error, source))
    .catch(() => {})
}

if (import.meta.env.MODE !== 'studio') {
  const startTelemetry = () => {
    void import('./instrument').catch(() => {})
  }
  if ('requestIdleCallback' in window) {
    window.requestIdleCallback(startTelemetry, { timeout: 4000 })
  } else {
    window.setTimeout(startTelemetry, 2000)
  }
}

ReactDOM.createRoot(document.getElementById('root')!, {
  onUncaughtError: (error) => captureLater(error, 'react-uncaught'),
  onRecoverableError: (error) => captureLater(error, 'react-recoverable'),
}).render(
  <React.StrictMode>
    <App />
    {import.meta.env.MODE !== 'studio' && (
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
