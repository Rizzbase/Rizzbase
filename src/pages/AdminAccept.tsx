import { useState } from "react"
import type { FormEvent } from "react"
import type { PageProps } from "../types"
import { Logo, ThemeToggle } from "../components/ui"
import {
  CloudApiError,
  acceptAdminInvite,
  storeCloudSession,
} from "../cloud-api"

// Invite acceptance (/admin-accept?token=...). Unlisted. The invitee
// proves the link and the temporary password together. A new account
// starts on that temporary password and the portal forces a change
// before any admin data leaves.
export default function AdminAccept({ theme, toggle, go }: PageProps) {
  const token = new URLSearchParams(window.location.search).get("token") ?? ""
  const [email, setEmail] = useState("")
  const [temporaryPassword, setTemporaryPassword] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError("")
    try {
      const result = await acceptAdminInvite({ token, email, temporaryPassword })
      storeCloudSession(result.user.email, result.key.apiKey)
      window.location.assign("/admin")
    } catch (err) {
      setError(
        err instanceof CloudApiError
          ? err.message
          : "That invite could not be accepted.",
      )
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
        <div className="auth-badge">ADMIN INVITE</div>
        <h1>Accept invite</h1>
        <p>
          Enter the email Paul invited and the temporary password from the
          invite. You will set your own password right after.
        </p>
        {error ? (
          <p className="cloud-error" role="alert">{error}</p>
        ) : null}
        <form onSubmit={(e) => void submit(e)}>
          <label>
            <span>EMAIL</span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
            />
          </label>
          <label>
            <span>TEMPORARY PASSWORD</span>
            <input
              type="password"
              required
              value={temporaryPassword}
              onChange={(e) => setTemporaryPassword(e.target.value)}
              autoComplete="one-time-code"
            />
          </label>
          <button className="btn" type="submit" disabled={busy || !token}>
            {busy ? "Accepting…" : "Accept invite"}
          </button>
        </form>
        {!token ? <small>This link carries no invite token. Ask Paul for a fresh invite.</small> : null}
      </section>
    </main>
  )
}
