import { useEffect, useRef } from "react"


/*
 * Mascot hero stage.
 * Aurora field and border beam adapted from Lightswind UI free components
 * (Aurora Background, Border Beam), MIT License, Copyright (c) 2025
 * CodingStella, Lightswind UI. Border Beam itself derives from Magic UI,
 * MIT License. Recoloured to the Rizzbase liquid glass identity.
 */

function BorderBeam({
  duration = 7,
  delay = 0,
  reverse = false,
}: {
  duration?: number
  delay?: number
  reverse?: boolean
}) {
  return (
    <span className="mascot-beam" aria-hidden="true">
      <span
        className="mascot-beam-dot"
        style={{
          animationDuration: `${duration}s`,
          animationDelay: `${-delay}s`,
          animationDirection: reverse ? "reverse" : "normal",
        }}
      />
    </span>
  )
}

export default function HeroEnhancement() {
  const stageRef = useRef<HTMLDivElement>(null)
  const reduceMotion = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches

  useEffect(() => {
    const stage = stageRef.current
    if (!stage || reduceMotion) return
    let frame = 0
    const onMove = (event: PointerEvent) => {
      const rect = stage.getBoundingClientRect()
      const x = (event.clientX - rect.left) / rect.width - 0.5
      const y = (event.clientY - rect.top) / rect.height - 0.5
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        stage.style.setProperty("--mx", x.toFixed(3))
        stage.style.setProperty("--my", y.toFixed(3))
      })
    }
    const onLeave = () => {
      stage.style.setProperty("--mx", "0")
      stage.style.setProperty("--my", "0")
    }
    stage.addEventListener("pointermove", onMove)
    stage.addEventListener("pointerleave", onLeave)
    return () => {
      cancelAnimationFrame(frame)
      stage.removeEventListener("pointermove", onMove)
      stage.removeEventListener("pointerleave", onLeave)
    }
  }, [reduceMotion])

  useEffect(() => {
    if (reduceMotion) return
    let cancelled = false
    import("motion").then(({ animate, inView }) => {
      if (cancelled) return
      const cards = document.querySelectorAll<HTMLElement>(
        ".glass-site .bento-card, .glass-site .security-card, .glass-site .limit-card, .glass-site .plan-card",
      )
      cards.forEach((card) => {
        card.style.opacity = "0"
        inView(
          card,
          () => {
            animate(
              card,
              { opacity: [0, 1], transform: ["translateY(26px)", "translateY(0px)"] },
              { duration: 0.7, ease: [0.22, 1, 0.36, 1] },
            )
          },
          { amount: 0.25 },
        )
      })
    })
    return () => {
      cancelled = true
    }
  }, [reduceMotion])

  return (
    <div
      ref={stageRef}
      className="mascot-stage"
      role="img"
      aria-label="The Rizzbase mascot holding one sealed encrypted file"
    >
      <div className="mascot-aurora" aria-hidden="true" />
      <div className="mascot-halo" aria-hidden="true" />
      <div className="mascot-ring" aria-hidden="true" />
      <span className="mascot-spark spark-a" aria-hidden="true" />
      <span className="mascot-spark spark-b" aria-hidden="true" />
      <span className="mascot-spark spark-c" aria-hidden="true" />
      <span className="mascot-spark spark-d" aria-hidden="true" />
      <img
        className="mascot-img"
        src="/mascot-hero.svg"
        srcSet="/mascot-hero-720.svg 720w, /mascot-hero.svg 1093w"
        sizes="(max-width: 640px) 78vw, 520px"
        alt=""
        width={1093}
        height={1300}
        fetchPriority="high"
      />
      <div className="mascot-floor" aria-hidden="true" />
      <div
        className="mascot-chip mascot-chip-file"
      >
        <BorderBeam duration={8} />
        <b>shop.rizz</b>
        <span>One sealed file</span>
      </div>
      <div
        className="mascot-chip mascot-chip-seal"
      >
        <BorderBeam duration={9} delay={3} reverse />
        <b>AES 256 GCM</b>
        <span>Your keys</span>
      </div>
    </div>
  )
}
