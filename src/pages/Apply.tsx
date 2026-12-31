import { Feedback, SuccessCheck } from "../components/Micro"
import { useEffect, useState } from "react"
import type { FormEvent } from "react"
import type { PageProps } from "../types"
import { Logo, ThemeToggle } from "../components/ui"
import { CloudApiError, applyEarlyAccess } from "../cloud-api"

// Public early access application for Rizzbase Cloud (/apply).
// Applications are stored server side and reviewed by hand. Approval
// arrives by email. Login and cloud stay unlisted until launch.
const DRAFT_KEY = "rizzbase-apply-draft"
const EMPTY_FORM = { name: "", email: "", company: "", github: "", useCase: "", reason: "" }

function readDraft() {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY)
    return raw ? { ...EMPTY_FORM, ...(JSON.parse(raw) as typeof EMPTY_FORM) } : EMPTY_FORM
  } catch {
    return EMPTY_FORM
  }
}

export default function Apply({ theme, toggle, go }: PageProps) {
  // Draft survives the tab being killed or reloaded on a phone while
  // switching apps. Cleared once the application is received.
  const [form, setForm] = useState(readDraft)
  useEffect(() => {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(form))
    } catch {
      // Storage can be unavailable in private modes.
    }
  }, [form])
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const set = (k: string) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }))

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setError("")
    setBusy(true)
    try {
      await applyEarlyAccess(form)
      try {
        sessionStorage.removeItem(DRAFT_KEY)
      } catch {
        // Nothing to clear.
      }
      setDone(true)
    } catch (err) {
      setError(err instanceof CloudApiError ? err.message : "Application failed. Check your connection and try again.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="auth-page">
      <div className="auth-top">
        <Logo onClick={() => go("home")} onDark={theme === "dark"} />
        <ThemeToggle theme={theme} toggle={toggle} />
      </div>
      <section className="auth-card">
        <div className="auth-badge">RIZZBASE CLOUD EARLY ACCESS</div>
        <h1>APPLY FOR<br /><span>EARLY ACCESS.</span></h1>
        <p>Free early access for developers building with encrypted, local first data. Tell us what you are building and why. We review every application by hand.</p>
        {done ? (
          <>
            <p className="micro-toast" role="status"><SuccessCheck /><span>Application received for {form.email}. We review every application by hand and will email you when your access is approved. Check your spam folder if you do not hear from us.</span></p>
            <p className="auth-switch">Already approved?{" "}
              <button type="button" className="auth-inline-link" onClick={() => window.location.assign("/login")}>Sign in</button>
            </p>
          </>
        ) : (
          <form onSubmit={submit}>
            <label><span>NAME</span><input required autoComplete="name" maxLength={120} value={form.name} onChange={set("name")} placeholder="Your name" /></label>
            <label><span>EMAIL</span><input type="email" autoComplete="email" required value={form.email} onChange={set("email")} placeholder="you@example.com" /></label>
            <label><span>COMPANY OR PROJECT (OPTIONAL)</span><input maxLength={160} value={form.company} onChange={set("company")} placeholder="Optional" /></label>
            <label><span>GITHUB (OPTIONAL)</span><input maxLength={160} value={form.github} onChange={set("github")} placeholder="github.com/you (optional)" /></label>
            <label><span>WHAT ARE YOU BUILDING?</span><textarea required maxLength={2000} rows={4} value={form.useCase} onChange={set("useCase")} /><small className="auth-char-count">{form.useCase.length} of 2000</small></label>
            <label><span>WHY EARLY ACCESS?</span><textarea required maxLength={2000} rows={4} value={form.reason} onChange={set("reason")} /><small className="auth-char-count">{form.reason.length} of 2000</small></label>
            <Feedback message={error} kind="error" />
            <button className={`btn${busy ? " micro-progress" : ""}`} type="submit" disabled={busy}>{busy ? "SENDING…" : "APPLY"}</button>
            <p className="auth-switch">Already approved?{" "}
              <button type="button" className="auth-inline-link" onClick={() => window.location.assign("/login")}>Sign in</button>
            </p>
          </form>
        )}
      </section>
    </main>
  )
}
