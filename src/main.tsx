import './instrument'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { Analytics } from '@vercel/analytics/react'
import { SpeedInsights } from '@vercel/speed-insights/react'
import App from './App'
import { captureWebsiteError } from './sentry'
import './index.css'
import './glass.css'
import './design-polish.css'
import './micro-interactions.css'

ReactDOM.createRoot(document.getElementById('root')!, {
  onUncaughtError: (error) => {
    void captureWebsiteError(error, 'react-uncaught').catch(() => {})
  },
  onRecoverableError: (error) => {
    void captureWebsiteError(error, 'react-recoverable').catch(() => {})
  },
}).render(
  <React.StrictMode>
    <App />
    {import.meta.env.MODE !== 'studio' && <Analytics />}
    {import.meta.env.MODE !== 'studio' && <SpeedInsights />}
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
