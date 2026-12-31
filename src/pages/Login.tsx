import { Feedback } from "../components/Micro"
import { useState } from "react"
import type { FormEvent } from "react"
import type { PageProps } from "../types"
import { Icon, Logo, ThemeToggle } from "../components/ui"
import { CloudApiError, login, loginMfa, storeCloudSession } from "../cloud-api"

// Rizzbase Cloud log in. Reached by direct link only (/login): nothing on
// the public site links here. On success the returned Dashboard key is
// stored and the browser lands on the cloud dashboard.
export default function Login({ theme, toggle, go }: PageProps) {
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [challengeToken, setChallengeToken] = useState("")
  const [mfaCode, setMfaCode] = useState("")
  const [showPassword, setShowPassword] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setError("")
    setBusy(true)
    try {
      const result = challengeToken
        ? await loginMfa(challengeToken, mfaCode.trim())
        : await login(email, password)
      if ("mfaRequired" in result) {
        setChallengeToken(result.challengeToken)
        setPassword("")
        return
      }
      storeCloudSession(result.user.email, result.key.apiKey)
      window.location.assign("/cloud")
    } catch (err) {
      setError(
        err instanceof CloudApiError
          ? err.message
          : "Log in failed. Check your connection and try again.",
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
      <div className="auth-scribble one">✦</div>
      <div className="auth-scribble two">↗</div>
      <section className="auth-card">
        <div className="auth-badge">RIZZBASE CLOUD</div>
        <h1>
          LOG IN TO
          <br />
          <span>YOUR CLOUD.</span>
        </h1>
        <p>Your encrypted Projects, synced through the mini cloud. The server only ever sees ciphertext.</p>
        <p>
          Early access only until 1 January 2027. Approved users sign in
          with the temporary password sent by email.{" "}
          <button
            type="button"
            className="auth-inline-link"
            onClick={() => window.location.assign("/apply")}
          >
            Apply for early access
          </button>
        </p>
        <form onSubmit={submit}>
          {challengeToken ? (
            <p className="auth-mfa-account" role="status">
              Password accepted for <b>{email}</b>. Enter your two factor
              code to finish signing in.
            </p>
          ) : (
            <>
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
              <label>
                <span>PASSWORD</span>
                <input
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Your account password"
                />
              </label>
              <button
                type="button"
                className="auth-inline-link auth-show-password"
                aria-pressed={showPassword}
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? "Hide password" : "Show password"}
              </button>
            </>
          )}
          {challengeToken ? (
            <label>
              <span>TWO FACTOR CODE</span>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                required
                value={mfaCode}
                onChange={(event) => setMfaCode(event.target.value)}
                placeholder="6 digit code or recovery code"
              />
            </label>
          ) : null}
          <Feedback message={error} kind="error" />
          <button className={`btn${busy ? " micro-progress" : ""}`} type="submit" disabled={busy}>
            {busy ? (challengeToken ? "VERIFYING…" : "LOGGING IN…") : challengeToken ? "VERIFY CODE" : "LOG IN"} <Icon name="arrow" />
          </button>
          {challengeToken ? (
            <button
              type="button"
              className="auth-inline-link auth-start-again"
              onClick={() => {
                setChallengeToken("")
                setMfaCode("")
                setPassword("")
                setError("")
              }}
            >
              Use a different account
            </button>
          ) : null}
        </form>
        <p className="auth-switch">
          Forgot your password?{" "}
          <button
            type="button"
            onClick={() => {
              window.location.assign("/reset-password")
            }}
          >
            Reset it by email
          </button>
        </p>
        <small>{challengeToken
          ? "Password accepted. Enter the code from your authenticator app, or one recovery code. This attempt expires in 10 minutes."
          : "Log in rotates one dashboard session for this browser. It never creates an API key."}</small>
      </section>
      <div className="auth-quote">
        “local files. encrypted. cloud in sync.”
        <b>— Rizzbase Cloud</b>
      </div>
    </main>
  )
}
