import type { PageProps } from "../types"
import { Icon, Logo, ThemeToggle } from "../components/ui"

// Old early access links land here. Rizzbase Cloud signup is open now,
// so this page sends people straight to account creation instead of
// collecting an application nobody needs to review.
export default function Apply({ theme, toggle, go }: PageProps) {
  return (
    <main className="auth-page">
      <div className="auth-top">
        <Logo onClick={() => go("home")} onDark={theme === "dark"} />
        <ThemeToggle theme={theme} toggle={toggle} />
      </div>
      <section className="auth-card">
        <div className="auth-badge">RIZZBASE CLOUD</div>
        <h1>CREATE YOUR<br /><span>FREE ACCOUNT.</span></h1>
        <p>Rizzbase Cloud is open. No application and no approval wait. Start free with 3 Projects and 100 MB of encrypted storage. The server only moves ciphertext.</p>
        <button className="btn" type="button" onClick={() => window.location.assign("/signup")}>
          CREATE FREE ACCOUNT <Icon name="arrow" />
        </button>
        <p className="auth-switch">Already have an account?{" "}
          <button type="button" className="auth-inline-link" onClick={() => window.location.assign("/login")}>Sign in</button>
        </p>
      </section>
    </main>
  )
}
