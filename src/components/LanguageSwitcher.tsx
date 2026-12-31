import { useEffect, useRef, useState } from "react"

// Multi language support through translate.js (xnx3/translate, MIT).
// Safety and performance rules for this integration:
// - Public pages only. This component is never mounted on login, cloud,
//   admin or apply, so account text never reaches a translation service.
// - Nothing loads until a visitor picks a language. English visitors pay
//   zero bytes and zero requests for this feature.
// - The library is pinned to an exact version with an integrity hash, so
//   the bytes that run are the bytes that were reviewed.
// - Code, preformatted text and form fields are excluded, and the switcher
//   itself is excluded so its labels stay stable.

const LANGUAGES = [
  { id: "english", label: "English", locale: "en" },
  { id: "french", label: "Français", locale: "fr" },
  { id: "spanish", label: "Español", locale: "es" },
  { id: "portuguese", label: "Português", locale: "pt" },
  { id: "deutsch", label: "Deutsch", locale: "de" },
  { id: "italian", label: "Italiano", locale: "it" },
  { id: "dutch", label: "Nederlands", locale: "nl" },
  { id: "arabic", label: "العربية", locale: "ar" },
  { id: "hindi", label: "हिन्दी", locale: "hi" },
  { id: "chinese_simplified", label: "简体中文", locale: "zh-CN" },
  { id: "japanese", label: "日本語", locale: "ja" },
  { id: "korean", label: "한국어", locale: "ko" },
  { id: "russian", label: "Русский", locale: "ru" },
] as const

type LanguageId = (typeof LANGUAGES)[number]["id"]

const STORAGE_KEY = "rizzbase-language"
const SCRIPT_SRC =
  "https://cdn.staticfile.net/translate.js/3.18.66/translate.js"
const SCRIPT_INTEGRITY =
  "sha384-J3fM1QvC/Px5E8QNZj9KjrYuADHneSN4vCpv//WZPKUVzJocwGpZO/byDiEjaPCL"

type TranslateApi = {
  selectLanguageTag: { show: boolean }
  language: {
    setLocal: (id: string) => void
    setDefaultTo?: (id: string) => void
  }
  service: { use: (name: string) => void }
  ignore: {
    class: string[]
    id: string[]
    tag: string[]
  }
  changeLanguage: (id: string) => void
  execute: () => void
}

declare global {
  interface Window {
    translate?: TranslateApi
  }
}

let loadPromise: Promise<TranslateApi> | null = null

function loadTranslate(): Promise<TranslateApi> {
  if (window.translate) return Promise.resolve(window.translate)
  if (loadPromise) return loadPromise
  loadPromise = new Promise<TranslateApi>((resolve, reject) => {
    const script = document.createElement("script")
    script.src = SCRIPT_SRC
    script.integrity = SCRIPT_INTEGRITY
    script.crossOrigin = "anonymous"
    script.async = true
    script.onload = () => {
      if (window.translate) resolve(window.translate)
      else reject(new Error("translate.js loaded without its API"))
    }
    script.onerror = () => {
      loadPromise = null
      script.remove()
      reject(new Error("translate.js failed to load"))
    }
    document.head.appendChild(script)
  })
  return loadPromise
}

function configure(api: TranslateApi) {
  api.selectLanguageTag.show = false
  api.language.setLocal("english")
  // giteeAI is the free keyless channel. The client.edge channel relies on
  // an undocumented Edge endpoint that no longer answers.
  api.service.use("giteeAI")
  for (const cls of ["ignore", "rizz-language-switcher"]) {
    if (!api.ignore.class.includes(cls)) api.ignore.class.push(cls)
  }
  for (const tag of ["code", "pre", "input", "textarea", "select"]) {
    if (!api.ignore.tag.includes(tag)) api.ignore.tag.push(tag)
  }
}

export default function LanguageSwitcher() {
  const [language, setLanguage] = useState<LanguageId>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      return LANGUAGES.some((l) => l.id === saved)
        ? (saved as LanguageId)
        : "english"
    } catch {
      return "english"
    }
  })
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle")
  const started = useRef(false)

  const apply = async (id: LanguageId) => {
    setLanguage(id)
    try {
      localStorage.setItem(STORAGE_KEY, id)
    } catch {
      // Private mode storage failure must not block translation.
    }
    const locale = LANGUAGES.find((l) => l.id === id)?.locale ?? "en"
    document.documentElement.lang = locale
    document.documentElement.dir = id === "arabic" ? "rtl" : "ltr"
    if (id === "english" && !started.current) {
      setStatus("idle")
      return
    }
    setStatus("loading")
    try {
      const api = await loadTranslate()
      if (!started.current) {
        configure(api)
        api.language.setDefaultTo?.(id)
        api.execute()
        started.current = true
      }
      api.changeLanguage(id)
      setStatus("idle")
    } catch {
      setStatus("error")
    }
  }

  // A returning visitor who already chose a language gets it back.
  // First time visitors load nothing.
  useEffect(() => {
    if (language !== "english") void apply(language)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="rizz-language-switcher ignore" translate="no">
      <style>{`
        .rizz-language-switcher {
          position: fixed;
          right: max(14px, env(safe-area-inset-right));
          bottom: max(14px, env(safe-area-inset-bottom));
          z-index: 60;
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 8px 10px;
          border-radius: 999px;
          border: 1px solid rgba(127, 160, 140, 0.45);
          background: rgba(12, 24, 18, 0.82);
          color: #f4fff8;
          box-shadow: 0 10px 30px rgba(0, 0, 0, 0.28);
          backdrop-filter: blur(10px);
          -webkit-backdrop-filter: blur(10px);
          font: 600 13px/1.2 system-ui, sans-serif;
        }
        .rizz-language-switcher select {
          min-height: 36px;
          max-width: 132px;
          border: 0;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.12);
          color: inherit;
          padding: 6px 8px;
          font: inherit;
        }
        .rizz-language-switcher select:focus-visible {
          outline: 2px solid #7ee2b8;
          outline-offset: 2px;
        }
        .rizz-language-switcher option { color: #102018; }
        @media (max-width: 640px) {
          .rizz-language-switcher { padding: 6px 8px; }
          .rizz-language-switcher .rizz-language-label { display: none; }
          .rizz-language-switcher select { max-width: 116px; }
        }
        @media (prefers-reduced-motion: reduce) {
          .rizz-language-switcher { backdrop-filter: none; }
        }
      `}</style>
      <label className="rizz-language-label" htmlFor="rizz-language">
        Language
      </label>
      <select
        id="rizz-language"
        aria-label="Choose language"
        value={language}
        disabled={status === "loading"}
        onChange={(event) => void apply(event.target.value as LanguageId)}
      >
        {LANGUAGES.map((l) => (
          <option key={l.id} value={l.id}>
            {l.label}
          </option>
        ))}
      </select>
      {status === "loading" && <span role="status">Translating</span>}
      {status === "error" && (
        <span role="alert">Translation unavailable</span>
      )}
    </div>
  )
}
