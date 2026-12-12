import { useEffect, useState } from "react"
import type { PageProps } from "../types"
import { Icon, Logo, ThemeToggle } from "../components/ui"
import { CloudApiError, verifyEmail } from "../cloud-api"

// Email verification landing (/#/verify?token=...). The link works
// once. Success sends the user to log in or back to the dashboard.
export default function Verify({ theme, toggle, go }: PageProps) {
  const [state, setState] = useState<"working" | "done" | "failed">("working")
  const [message, setMessage] = useState("Checking your verification link…")

  useEffect(() => {
    const token = new URLSearchParams(
      window.location.hash.split("?")[1] ?? "",
    ).get("token")
    if (!token) {
      setState("failed")
      setMessage("This link carries no token. Ask for a fresh one from the dashboard.")
      return
    }
    let live = true
    verifyEmail(token)
      .then((user) => {
        if (!live) return
        setState("done")
        setMessage(
          user
            ? `${user.email} is verified. Your cloud account is ready.`
            : "Your email is verified. Your cloud account is ready.",
        )
      })
      .catch((err) => {
        if (!live) return
        setState("failed")
        setMessage(
          err instanceof CloudApiError
            ? err.message
            : "Verification failed. Check your connection and try again.",
        )
      })
    return () => {
      live = false
    }
  }, [])

  return (
    <main className="auth-page">
      <div className="auth-top">
        <Logo onClick={() => go("home")} onDark={theme === "dark"} />
        <ThemeToggle theme={theme} toggle={toggle} />
      </div>
      <section className="auth-card">
        <div className="auth-badge">RIZZBASE CLOUD</div>
        <h1>
          {state === "done" ? (
            <>EMAIL <span>VERIFIED.</span></>
          ) : state === "failed" ? (
            <>LINK <span>NOT VALID.</span></>
          ) : (
            <>VERIFYING <span>EMAIL.</span></>
          )}
        </h1>
        <p role={state === "failed" ? "alert" : "status"}>{message}</p>
        {state !== "working" ? (
          <button
            className="btn"
            type="button"
            onClick={() => {
              window.location.hash = "/cloud"
            }}
          >
            OPEN DASHBOARD <Icon name="arrow" />
          </button>
        ) : null}
        <small>
          Verification links work once and expire in 24 hours. Log in and
          resend from the dashboard if yours has expired.
        </small>
      </section>
    </main>
  )
}
