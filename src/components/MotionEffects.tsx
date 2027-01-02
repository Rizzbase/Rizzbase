import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"

const SCRAMBLE_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
const WAYPOINTS = [
  { x: 84, label: "One sealed file" },
  { x: 7, label: "Works offline" },
  { x: 85, label: "Your keys" },
  { x: 8, label: "Sync ciphertext" },
  { x: 84, label: "Cloud when you ask" },
  { x: 10, label: "Own your database" },
]

function motionAllowed() {
  return (
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches &&
    !document.documentElement.classList.contains("lite")
  )
}

function scramble(element: HTMLElement) {
  const original = element.dataset.motionText || element.textContent?.trim() || ""
  if (!original || element.dataset.motionDone) return
  element.dataset.motionDone = "1"
  element.setAttribute("aria-label", original)
  const started = performance.now()
  const tick = (now: number) => {
    const progress = Math.min(1, (now - started) / 520)
    const settled = Math.floor(original.length * progress)
    element.textContent = original
      .split("")
      .map((char, index) =>
        index < settled || char === " "
          ? char
          : SCRAMBLE_CHARS[Math.floor(Math.random() * SCRAMBLE_CHARS.length)],
      )
      .join("")
    if (progress < 1) requestAnimationFrame(tick)
    else element.textContent = original
  }
  requestAnimationFrame(tick)
}

export function MotionLayer({ page }: { page: string }) {
  const walkerRef = useRef<HTMLDivElement>(null)
  const [cloudHost, setCloudHost] = useState<HTMLElement | null>(null)
  const [walkerLabel, setWalkerLabel] = useState(WAYPOINTS[0].label)
  const [walkerPaused, setWalkerPaused] = useState(true)

  useEffect(() => {
    const allowed = motionAllowed()
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    let frame = 0
    let scanTimer = 0

    const labelObserver = allowed
      ? new IntersectionObserver(
          (entries) => {
            entries.forEach((entry) => {
              if (entry.isIntersecting) {
                scramble(entry.target as HTMLElement)
                labelObserver?.unobserve(entry.target)
              }
            })
          },
          { threshold: 0.65 },
        )
      : null

    const headingObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("motion-mask-in")
            headingObserver.unobserve(entry.target)
          }
        })
      },
      { threshold: 0.01, rootMargin: "0px 0px -8% 0px" },
    )

    const scan = () => {
      if (page !== "login" && page !== "signup" && page !== "verify" && page !== "reset-password") {
        document
          .querySelectorAll<HTMLElement>(".glass-site .kicker, .cloud-kicker, .motion-scramble")
          .forEach((element) => {
            if (!element.dataset.motionText) element.dataset.motionText = element.textContent?.trim() || ""
            labelObserver?.observe(element)
          })
      }
      document
        .querySelectorAll<HTMLElement>(
          ".glass-site .sec-head h2, .glass-site .hero h1, .cloud-heading h1, .auth-card h1, .motion-mask-target",
        )
        .forEach((element) => {
          element.classList.add("motion-mask")
          headingObserver.observe(element)
        })

      if (page === "cloud") {
        const heading = document.querySelector<HTMLElement>(".cloud-heading")
        let host = document.getElementById("cloud-motion-host")
        if (heading && !host) {
          host = document.createElement("div")
          host.id = "cloud-motion-host"
          heading.after(host)
        }
        if (host) setCloudHost((current) => (current === host ? current : host))
      } else {
        document.getElementById("cloud-motion-host")?.remove()
        setCloudHost(null)
      }
    }

    const scheduleScan = () => {
      window.clearTimeout(scanTimer)
      scanTimer = window.setTimeout(scan, 40)
    }
    scan()
    const observer = new MutationObserver(scheduleScan)
    observer.observe(document.body, { childList: true, subtree: true })

    const onScroll = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight)
        const progress = Math.min(1, Math.max(0, window.scrollY / max))
        document.documentElement.style.setProperty("--motion-wght", String(Math.round(680 + progress * 140)))
        document.documentElement.style.setProperty("--motion-opsz", String(Math.round(36 + progress * 36)))

        const walker = walkerRef.current
        if (!walker || page !== "home") return
        const visible = window.scrollY > window.innerHeight * 0.42 && progress < 0.965
        walker.classList.toggle("walker-visible", visible)
        if (reduced) return

        const scaled = progress * (WAYPOINTS.length - 1)
        const index = Math.min(WAYPOINTS.length - 2, Math.floor(scaled))
        const local = scaled - index
        const dwell = local < 0.2 ? 0 : local > 0.8 ? 1 : (local - 0.2) / 0.6
        const eased = dwell * dwell * (3 - 2 * dwell)
        const from = WAYPOINTS[index]
        const to = WAYPOINTS[index + 1]
        const x = from.x + (to.x - from.x) * eased
        const hop = Math.sin(eased * Math.PI) * 18
        const direction = to.x >= from.x ? 1 : -1
        const paused = dwell === 0 || dwell === 1
        walker.style.transform = `translate3d(${(x / 100) * Math.max(0, window.innerWidth - 96)}px, ${-hop}px, 0)`
        walker.style.setProperty("--walker-flip", String(direction))
        walker.classList.toggle("walker-paused", paused)
        walker.classList.toggle("walker-moving", !paused)
        setWalkerPaused((current) => (current === paused ? current : paused))
        const label = dwell < 0.5 ? from.label : to.label
        setWalkerLabel((current) => (current === label ? current : label))
      })
    }
    onScroll()
    window.addEventListener("scroll", onScroll, { passive: true })
    window.addEventListener("resize", onScroll)
    return () => {
      observer.disconnect()
      labelObserver?.disconnect()
      headingObserver.disconnect()
      window.clearTimeout(scanTimer)
      cancelAnimationFrame(frame)
      window.removeEventListener("scroll", onScroll)
      window.removeEventListener("resize", onScroll)
    }
  }, [page])

  return (
    <>
      {cloudHost && createPortal(<CloudMotionStrip />, cloudHost)}
      {page === "home" && (
        <div ref={walkerRef} className="walking-mascot" aria-hidden="true">
          <span className={`walking-mascot-chip ${walkerPaused ? "show" : ""}`}>{walkerLabel}</span>
          <span className="walking-mascot-shadow" />
          <img src="/mascot-hero-720.svg" alt="" width={1093} height={1300} loading="lazy" decoding="async" />
        </div>
      )}
    </>
  )
}

function SealedLayers({ exploded }: { exploded: boolean }) {
  return (
    <div className={`sealed-layers ${exploded ? "exploded" : ""}`} aria-hidden="true">
      <span className="sealed-layer layer-records"><b>Records</b><i>customers · receipts · stock</i></span>
      <span className="sealed-layer layer-pages"><b>Sealed pages</b><i>AES 256 GCM</i></span>
      <span className="sealed-layer layer-keys"><b>Your keys</b><i>never leave device</i></span>
      <span className="sealed-layer layer-file"><b>shop.rizz</b><i>one encrypted file</i></span>
    </div>
  )
}

function SyncPath({ replay = 0 }: { replay?: number }) {
  return (
    <div className="sync-path" aria-hidden="true">
      <svg viewBox="0 0 640 150" preserveAspectRatio="none">
        <path className="sync-path-line" d="M28 112 C150 18 250 138 360 62 S545 18 612 76" />
        <circle className="sync-path-node" cx="28" cy="112" r="7" />
        <circle className="sync-path-node" cx="612" cy="76" r="7" />
      </svg>
      <span key={replay} className="sync-packet" />
      <span className="sync-end sync-device">Device</span>
      <span className="sync-end sync-cloud">Cloud ciphertext</span>
    </div>
  )
}

export function MotionShowcase() {
  const [split, setSplit] = useState(54)
  const [exploded, setExploded] = useState(false)
  const ref = useRef<HTMLElement>(null)

  useEffect(() => {
    const node = ref.current
    if (!node || !motionAllowed()) {
      setExploded(true)
      return
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setExploded(true)
          observer.disconnect()
        }
      },
      { threshold: 0.35 },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  return (
    <section ref={ref} className="wrap motion-showcase" aria-labelledby="motion-showcase-title">
      <div className="sec-head reveal">
        <span className="kicker">OFFLINE FIRST, BY DESIGN</span>
        <h2 id="motion-showcase-title" className="motion-mask-target">
          Sell offline. <em>Sync sealed.</em>
        </h2>
        <p className="sec-sub">
          The shop keeps working with no network. When connection returns, only ciphertext travels.
        </p>
      </div>

      <div className="motion-split glass" style={{ "--split": `${split}%` } as React.CSSProperties}>
        <div className="motion-side motion-offline">
          <span className="motion-side-label">OFFLINE</span>
          <strong>Receipt saved</strong>
          <p>Stock updated on this device. No waiting for a server.</p>
          <div className="motion-receipt"><span>Receipt 1048</span><b>₦12,500</b></div>
        </div>
        <div className="motion-side motion-online">
          <span className="motion-side-label">ONLINE</span>
          <strong>Ciphertext synced</strong>
          <p>Cloud stores sealed bytes it cannot read.</p>
          <div className="motion-receipt"><span>shop.rizz</span><b>sealed</b></div>
        </div>
        <div className="motion-split-handle" aria-hidden="true"><span /></div>
        <SealedLayers exploded={exploded} />
      </div>

      <div className="motion-controls">
        <label>
          <span>Offline to online</span>
          <input
            type="range"
            min="18"
            max="82"
            value={split}
            onChange={(event) => setSplit(Number(event.target.value))}
            aria-label="Reveal offline and online states"
          />
        </label>
        <button type="button" className="btn btn-glass" aria-pressed={exploded} onClick={() => setExploded((value) => !value)}>
          {exploded ? "Close the file" : "Explode the file"}
        </button>
      </div>
      <SyncPath />
    </section>
  )
}

function CloudMotionStrip() {
  const [replay, setReplay] = useState(0)
  return (
    <section className="cloud-motion-strip" aria-label="How sealed sync moves">
      <div>
        <span className="motion-scramble">SEALED SYNC PATH</span>
        <strong>Device seals. Cloud carries ciphertext.</strong>
        <p>Your records stay readable only where your keys live.</p>
        <button type="button" className="cloud-btn" onClick={() => setReplay((value) => value + 1)}>
          Replay sync
        </button>
      </div>
      <SealedLayers exploded />
      <SyncPath replay={replay} />
    </section>
  )
}
