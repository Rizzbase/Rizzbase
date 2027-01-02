import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { glassMarkup } from "../glass-content"
import { runGlassScript } from "../glass-script"
import Peak from "../peak"
import HeroEnhancement from "../components/HeroEnhancement"
import { MotionShowcase } from "../components/MotionEffects"
import "../peak.css"
import "../hero-3d.css"
import { docs, renderDocMarkdown } from "../docs"

export default function GlassSite() {
  const ref = useRef<HTMLDivElement>(null)
  const [mount, setMount] = useState<HTMLElement | null>(null)
  const [motionMount, setMotionMount] = useState<HTMLElement | null>(null)
  const [heroMount, setHeroMount] = useState<HTMLElement | null>(null)

  useEffect(() => {
    const cleanups: Array<() => void> = []
    const on = (
      target: Window | Document,
      type: string,
      handler: EventListener,
      options?: boolean | AddEventListenerOptions,
    ) => {
      target.addEventListener(type, handler, options)
      cleanups.push(() => target.removeEventListener(type, handler, options))
    }
    type On = (
      target: Window | Document,
      type: string,
      handler: EventListener,
      options?: boolean | AddEventListenerOptions,
    ) => void
    try {
      runGlassScript(on as On)
    } catch {
      // Behaviour is progressive enhancement. Markup must stay visible
      // even if an interaction script fails.
    }
    setupReadGraph(ref.current, cleanups)
    // Canonical markdown wins over embedded doc copy. This keeps CLI,
    // Python, Go, installation, Events, format, and limits truthful.
    docs.forEach((doc) => {
      const article = ref.current?.querySelector<HTMLElement>(`[data-doc="${doc.slug}"] .doc-body, [data-doc="${doc.slug}"] article, [data-doc="${doc.slug}"]`)
      if (article) article.innerHTML = renderDocMarkdown(doc.markdown)
    })
    const hero = ref.current?.querySelector<HTMLElement>(".hero")
    const heroNote = hero?.querySelector(".hero-note")
    if (hero && heroNote?.parentElement === hero) {
      hero.classList.add("hero-3d")
      const host = document.createElement("div")
      host.id = "hero-3d-host"
      heroNote.after(host)
      setHeroMount(host)
      cleanups.push(() => {
        hero.classList.remove("hero-3d")
        host.remove()
      })
    }
    const why = ref.current?.querySelector("#why")
    if (why && why.parentElement) {
      const host = document.createElement("div")
      host.id = "peak-host"
      const heroEl = ref.current?.querySelector(".hero")
      if (heroEl) heroEl.appendChild(host)
      else why.parentElement.insertBefore(host, why)
      setMount(host)
      const motionHost = document.createElement("div")
      motionHost.id = "motion-showcase-host"
      why.parentElement.insertBefore(motionHost, why)
      setMotionMount(motionHost)
      cleanups.push(() => motionHost.remove())
    }
    return () => cleanups.forEach((fn) => fn())
  }, [])

  return (
    <>
      <div
        ref={ref}
        className="glass-site"
        dangerouslySetInnerHTML={{ __html: glassMarkup }}
      />
      {heroMount && createPortal(<HeroEnhancement />, heroMount)}
      {mount && createPortal(<Peak />, mount)}
      {motionMount && createPortal(<MotionShowcase />, motionMount)}
    </>
  )
}

type GraphMode = "local" | "online"

const graphPoints: Record<GraphMode, Array<{ x: number; y: number }>> = {
  local: [
    { x: 4, y: 42 },
    { x: 36, y: 32 },
    { x: 68, y: 38 },
    { x: 100, y: 22 },
    { x: 132, y: 28 },
    { x: 164, y: 14 },
    { x: 196, y: 20 },
    { x: 228, y: 10 },
    { x: 256, y: 8 },
  ],
  online: [
    { x: 4, y: 34 },
    { x: 36, y: 46 },
    { x: 68, y: 28 },
    { x: 100, y: 50 },
    { x: 132, y: 36 },
    { x: 164, y: 44 },
    { x: 196, y: 26 },
    { x: 228, y: 48 },
    { x: 256, y: 38 },
  ],
}

const graphStates = [
  "Flight mode",
  "Village network",
  "Bad signal day",
  "Shop counter",
  "Road trip",
  "Power cut",
  "Market rush",
  "Night shift",
  "Back home",
]

const onlineWaits = [640, 820, 460, 980, 540, 760, 390, 880, 610]

function setupReadGraph(root: HTMLElement | null, cleanups: Array<() => void>) {
  const card = root?.querySelector<HTMLElement>("[data-graph]")
  if (!card) return
  const line = card.querySelector<SVGPolylineElement>(".graph-line")
  const area = card.querySelector<SVGPathElement>(".graph-area")
  const title = card.querySelector<HTMLElement>("[data-graph-title]")
  const detail = card.querySelector<HTMLElement>("[data-graph-detail]")
  const cap = card.querySelector<HTMLElement>("[data-graph-cap]")
  const points = Array.from(card.querySelectorAll<SVGCircleElement>(".graph-point"))
  const toggles = Array.from(card.querySelectorAll<HTMLButtonElement>("[data-graph-mode]"))
  if (!line || !area || !title || !detail || !cap || points.length === 0) return

  let mode: GraphMode = "local"
  let active = points.length - 1
  let frame = 0
  let current = graphPoints.local.map((point) => ({ ...point }))

  const draw = (values: Array<{ x: number; y: number }>) => {
    line.setAttribute("points", values.map((point) => `${point.x},${point.y}`).join(" "))
    const path = values
      .map((point, index) => `${index === 0 ? "M" : "L"}${point.x},${point.y}`)
      .join(" ")
    area.setAttribute("d", `${path} L256,64 L4,64 Z`)
    points.forEach((point, index) => {
      point.setAttribute("cx", String(values[index].x))
      point.setAttribute("cy", String(values[index].y))
      point.classList.toggle("active", index === active)
      point.setAttribute(
        "aria-label",
        mode === "local"
          ? `${graphStates[index]}. Local read. 0 ms network wait. Works offline.`
          : `${graphStates[index]}. Online database. Sample network wait ${onlineWaits[index]} ms. Needs connection.`,
      )
    })
  }

  const renderText = () => {
    title.textContent = graphStates[active]
    detail.textContent =
      mode === "local"
        ? "0 ms network wait. Works offline."
        : `Sample wait ${onlineWaits[active]} ms. Needs connection.`
    cap.textContent = mode === "local" ? "LOCAL READS" : "ONLINE READS"
    card.dataset.mode = mode
    toggles.forEach((toggle) => {
      toggle.setAttribute("aria-pressed", String(toggle.dataset.graphMode === mode))
    })
  }

  const animateTo = (nextMode: GraphMode) => {
    const from = current.map((point) => ({ ...point }))
    const to = graphPoints[nextMode]
    const started = performance.now()
    cancelAnimationFrame(frame)
    const step = (now: number) => {
      const progress = Math.min(1, (now - started) / 460)
      const eased = 1 - Math.pow(1 - progress, 3)
      current = from.map((point, index) => ({
        x: point.x + (to[index].x - point.x) * eased,
        y: point.y + (to[index].y - point.y) * eased,
      }))
      draw(current)
      if (progress < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
  }

  const select = (index: number) => {
    active = index
    renderText()
    draw(current)
  }

  points.forEach((point, index) => {
    const choose = () => select(index)
    const key = (event: KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault()
        select(index)
      }
    }
    point.addEventListener("pointerenter", choose)
    point.addEventListener("click", choose)
    point.addEventListener("focus", choose)
    point.addEventListener("keydown", key)
    cleanups.push(() => {
      point.removeEventListener("pointerenter", choose)
      point.removeEventListener("click", choose)
      point.removeEventListener("focus", choose)
      point.removeEventListener("keydown", key)
    })
  })

  toggles.forEach((toggle) => {
    const choose = () => {
      const nextMode = toggle.dataset.graphMode as GraphMode
      if (nextMode === mode) return
      mode = nextMode
      renderText()
      animateTo(mode)
    }
    toggle.addEventListener("click", choose)
    cleanups.push(() => toggle.removeEventListener("click", choose))
  })

  cleanups.push(() => cancelAnimationFrame(frame))
  renderText()
  draw(current)
}
