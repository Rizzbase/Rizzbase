import { useEffect, useRef } from "react"
import { glassMarkup, glassScript } from "../glass-content"

/**
 * Public pages (home, studio preview, docs, pricing, privacy) rendered
 * from the approved glass design. Hidden auth and cloud routes stay in
 * their own React pages and are never linked from here.
 */
export default function GlassSite() {
  const ref = useRef<HTMLDivElement>(null)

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
    const run = new Function("__glassOn", glassScript) as (on: On) => void
    run(on)
    return () => cleanups.forEach((fn) => fn())
  }, [])

  return (
    <div
      ref={ref}
      className="glass-site"
      dangerouslySetInnerHTML={{ __html: glassMarkup }}
    />
  )
}
