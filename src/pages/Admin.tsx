import { useEffect, useState } from "react"
import type { PageProps } from "../types"
import { Logo, ThemeToggle } from "../components/ui"
import {
  CloudApiError,
  getStoredCloudKey,
  listApplications,
  reviewApplication,
  type EarlyAccessApplication,
} from "../cloud-api"

// Early access review (/admin). Unlisted. The API only answers for
// admin accounts, so a normal cloud login sees a refusal here.
export default function Admin({ theme, toggle, go }: PageProps) {
  const [apps, setApps] = useState<EarlyAccessApplication[]>([])
  const [error, setError] = useState("")
  const [busy, setBusy] = useState("")

  const load = async () => {
    try {
      setApps(await listApplications())
    } catch (err) {
      setError(err instanceof CloudApiError ? err.message : "Could not load applications.")
    }
  }
  useEffect(() => {
    if (!getStoredCloudKey()) {
      window.location.assign("/login")
      return
    }
    void load()
  }, [])

  const review = async (id: string, status: "approved" | "rejected") => {
    setBusy(id)
    try {
      const updated = await reviewApplication(id, status)
      setApps((rows) => rows.map((r) => (r.id === id ? updated : r)))
    } catch (err) {
      setError(err instanceof CloudApiError ? err.message : "Review failed.")
    } finally {
      setBusy("")
    }
  }

  return (
    <main className="auth-page">
      <div className="auth-top">
        <Logo onClick={() => go("home")} onDark={theme === "dark"} />
        <ThemeToggle theme={theme} toggle={toggle} />
      </div>
      <section className="auth-card">
        <div className="auth-badge">EARLY ACCESS REVIEW</div>
        <h1>APPLICATIONS</h1>
        {error ? <p className="cloud-error" role="alert">{error}</p> : null}
        {apps.length === 0 && !error ? <p>No applications yet.</p> : null}
        {apps.map((a) => (
          <article key={a.id}>
            <h2>{a.name} · {a.status}</h2>
            <p>{a.email}{a.company ? ` · ${a.company}` : ""}{a.github ? ` · ${a.github}` : ""}</p>
            <p><b>Building:</b> {a.useCase}</p>
            <p><b>Why:</b> {a.reason}</p>
            <p>{a.createdAt}</p>
            {a.status === "pending" ? (
              <p>
                <button type="button" disabled={busy === a.id} onClick={() => void review(a.id, "approved")}>Approve</button>{" "}
                <button type="button" disabled={busy === a.id} onClick={() => void review(a.id, "rejected")}>Reject</button>
              </p>
            ) : null}
          </article>
        ))}
      </section>
    </main>
  )
}
