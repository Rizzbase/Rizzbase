import { Feedback } from "../components/Micro"
import { useEffect, useRef, useState } from "react"
import type { FormEvent } from "react"
import type { PageProps } from "../types"
import { Icon, Logo, ThemeToggle } from "../components/ui"
import {
  CloudApiError, getMfaChallengeStatus, login, loginMfa, storeCloudSession,
} from "../cloud-api"

// Rizzbase Cloud log in. Reached by direct link only (/login): nothing on
// the public site links here. On success the returned Dashboard key is
// stored and the browser lands on the cloud dashboard.
// The pending MFA challenge token lives only in an httpOnly cookie set
// by the server, scoped to the MFA routes for ten minutes. Page script
// never sees it and nothing credential shaped rests in web storage, so
// a phone killing the tab during the authenticator round trip resumes
// at the code step through the challenge status check below. The
// password and the code itself are never stored either.
const LEGACY_CHALLENGE_KEY = "rizzbase-mfa-challenge"

function purgeLegacyChallenge() {
  try {
    // Older builds kept the challenge token in sessionStorage. Remove
    // any copy still resting there; the cookie flow replaces it.
    sessionStorage.removeItem(LEGACY_CHALLENGE_KEY)
  } catch {
    // Storage can be unavailable in private modes.
  }
}

export default function Login({ theme, toggle, go }: PageProps) {
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [mfaPending, setMfaPending] = useState(false)
  const [mfaCode, setMfaCode] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)
  const autoSubmitted = useRef("")

  // A full 6 digit code submits itself, so the round trip to the
  // authenticator app ends with typing, not hunting for the button.
  useEffect(() => {
    const code = mfaCode.trim()
    if (
      mfaPending &&
      /^\d{6}$/.test(code) &&
      !busy &&
      autoSubmitted.current !== code
    ) {
      autoSubmitted.current = code
      formRef.current?.requestSubmit()
    }
  }, [mfaCode, mfaPending, busy])

  // Resume the code step after a reload or tab kill. The server reads
  // its httpOnly challenge cookie and answers only whether a live
  // challenge exists and which account it belongs to.
  useEffect(() => {
    purgeLegacyChallenge()
    let live = true
    getMfaChallengeStatus()
      .then((status) => {
        if (!live || !status.pending) return
        setMfaPending(true)
        if (status.email) setEmail(status.email)
      })
      .catch(() => {
        // No live challenge or no connection: password step stands.
      })
    return () => { live = false }
  }, [])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setError("")
    setBusy(true)
    try {
      const result = mfaPending
        ? await loginMfa(mfaCode.trim())
        : await login(email, password)
      if ("mfaRequired" in result) {
        setMfaPending(true)
        setPassword("")
        return
      }
      storeCloudSession(result.user.email, result.key.apiKey)
      window.location.assign("/cloud")
    } catch (err) {
      const message =
        err instanceof CloudApiError
          ? err.message
          : "Log in failed. Check your connection and try again."
      // An expired or exhausted challenge cannot succeed on retry.
      // Drop it and return to the password step with the reason.
      if (
        mfaPending &&
        /expir|challenge|too many|attempt/i.test(message)
      ) {
        setMfaPending(false)
        setMfaCode("")
        autoSubmitted.current = ""
      }
      setError(message)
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
        <p>Your encrypted Projects, synced through Rizzbase Cloud. The server only ever sees ciphertext.</p>
        <p>
          New to Rizzbase Cloud? Create a free account. No application
          or approval wait.{" "}
          <button
            type="button"
            className="auth-inline-link"
            onClick={() => window.location.assign("/signup")}
          >
            Create free account
          </button>
        </p>
        <form ref={formRef} onSubmit={submit}>
          {mfaPending ? (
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
          {mfaPending ? (
            <label>
              <span>TWO FACTOR CODE</span>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                required
                value={mfaCode}
                onChange={(event) =>
                  setMfaCode(event.target.value.replace(/\s/g, ""))
                }
                placeholder="6 digit code or recovery code"
              />
            </label>
          ) : null}
          <Feedback message={error} kind="error" />
          <button className={`btn${busy ? " micro-progress" : ""}`} type="submit" disabled={busy}>
            {busy ? (mfaPending ? "VERIFYING…" : "LOGGING IN…") : mfaPending ? "VERIFY CODE" : "LOG IN"} <Icon name="arrow" />
          </button>
          {mfaPending ? (
            <button
              type="button"
              className="auth-inline-link auth-start-again"
              onClick={() => {
                setMfaPending(false)
                setMfaCode("")
                setPassword("")
                setError("")
                autoSubmitted.current = ""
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
        <small>{mfaPending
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
