import { useState } from "react"
import type { FormEvent } from "react"
import type { PageProps } from "../types"
import { Icon, Logo, ThemeToggle } from "../components/ui"
import { CloudApiError, forgotPassword, resetPassword } from "../cloud-api"

// Password reset (/#/reset-password and /#/reset-password?token=...).
// Without a token this asks for the email and mails a one hour link.
// The answer is the same whether or not the account exists.
export default function ResetPassword({ theme, toggle, go }: PageProps) {
  const token = new URLSearchParams(
    window.location.hash.split("?")[1] ?? "",
  ).get("token")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setError("")
    setNotice("")
    setBusy(true)
    try {
      if (token) {
        await resetPassword(token, password)
        setDone(true)
        setNotice("Password changed. Every dashboard session was signed out. Log in with the new password.")
      } else {
        setNotice(await forgotPassword(email))
      }
    } catch (err) {
      setError(
        err instanceof CloudApiError
          ? err.message
          : "That did not go through. Check your connection and try again.",
      )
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
        <div className="auth-badge">RIZZBASE CLOUD</div>
        <h1>
          {token ? (
            <>NEW <span>PASSWORD.</span></>
          ) : (
            <>FORGOT <span>PASSWORD?</span></>
          )}
        </h1>
        <p>
          {token
            ? "Choose a new password. This link works once and expires in 1 hour."
            : "Send yourself a reset link. It works once and expires in 1 hour."}
        </p>
        {done ? (
          <button
            className="btn"
            type="button"
            onClick={() => {
              window.location.hash = "/login"
            }}
          >
            LOG IN <Icon name="arrow" />
          </button>
        ) : (
          <form onSubmit={submit}>
            {token ? (
              <label>
                <span>NEW PASSWORD</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={10}
                  maxLength={128}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="10 to 128 characters"
                />
              </label>
            ) : (
              <label>
                <span>EMAIL</span>
                <input
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                />
              </label>
            )}
            {error ? (
              <p className="cloud-error" role="alert">{error}</p>
            ) : null}
            {notice ? (
              <p className="cloud-notice" role="status">{notice}</p>
            ) : null}
            <button className="btn" type="submit" disabled={busy}>
              {busy
                ? "WORKING…"
                : token
                  ? "SET NEW PASSWORD"
                  : "SEND RESET LINK"}{" "}
              <Icon name="arrow" />
            </button>
          </form>
        )}
        {done && notice ? (
          <p className="cloud-notice" role="status">{notice}</p>
        ) : null}
        <small>Your encrypted files stay encrypted. A password reset never touches your project passphrase.</small>
      </section>
    </main>
  )
}
