import { useEffect, useRef, useState, type ReactNode } from "react"

// Restrained micro interactions for real Rizzbase flows.
// Success check draw, toast entrance and exit, error shake,
// number pop in, and skeleton to content reveal. Presentation only.

export function SuccessCheck() {
  return (
    <span className="micro-check" aria-hidden="true">
      <svg viewBox="0 0 24 24" focusable="false">
        <circle cx="12" cy="12" r="10" />
        <path d="m8 12.5 2.6 2.6L16.2 9" />
      </svg>
    </span>
  )
}

const SUCCESS_WORDS =
  /\b(saved|created|updated|deleted|downloaded|copied|sent|received|verified|approved|confirmed|changed|refreshed|rotated|revoked|removed|renamed|finished|delivered|active|enabled|disabled|sealed|imported|read)\b/i

export function Feedback({
  message,
  kind = "notice",
  success,
}: {
  message: string
  kind?: "notice" | "error" | "warning"
  success?: boolean
}) {
  const [shown, setShown] = useState(message)
  const [leaving, setLeaving] = useState(false)
  const timer = useRef<number | null>(null)

  useEffect(() => {
    if (timer.current) window.clearTimeout(timer.current)
    if (message) {
      setShown(message)
      setLeaving(false)
      return
    }
    if (!shown) return
    setLeaving(true)
    timer.current = window.setTimeout(() => {
      setShown("")
      setLeaving(false)
    }, 220)
    return () => {
      if (timer.current) window.clearTimeout(timer.current)
    }
    // shown is read for the exit path only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message])

  if (!shown) return null
  const showCheck =
    kind === "notice" && (success ?? SUCCESS_WORDS.test(shown))
  return (
    <p
      key={shown}
      className={`cloud-${kind} micro-toast${kind === "error" ? " micro-shake" : ""}${leaving ? " micro-toast-out" : ""}`}
      role={kind === "error" ? "alert" : "status"}
      aria-hidden={leaving || undefined}
    >
      {showCheck ? <SuccessCheck /> : null}
      <span>{shown}</span>
    </p>
  )
}

export function PopNumber({ value }: { value: ReactNode }) {
  const key = typeof value === "string" || typeof value === "number" ? String(value) : undefined
  return (
    <span className="micro-pop" key={key}>
      {value}
    </span>
  )
}

export function Reveal({
  children,
  className = "",
}: {
  children: ReactNode
  className?: string
}) {
  return <div className={`micro-reveal ${className}`.trim()}>{children}</div>
}
