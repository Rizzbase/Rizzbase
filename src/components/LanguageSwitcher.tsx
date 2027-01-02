import { useEffect, useRef, useState } from "react"

// Multi language support for public pages.
// The old translate.js giteeAI channel returns a daily quota of zero for
// this domain, so French could be selected while the page stayed English.
// This switcher now translates visible text nodes directly in batches,
// caches results in the browser, restores the original English on demand,
// and shows a failure state instead of pretending success.
// Safety rules:
// - Public pages only. Never mounted on login, cloud, admin or apply, so
//   account text never reaches a translation service.
// - Nothing is sent until a visitor picks a language.
// - Code, preformatted text, form fields and the switcher are excluded.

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
const CACHE_KEY = "rizzbase-translation-cache-v1"
const SEPARATOR = "\n@@@\n"
const SKIP_TAGS = new Set(["CODE", "PRE", "INPUT", "TEXTAREA", "SELECT", "SCRIPT", "STYLE", "NOSCRIPT"])

type Original = { node: Text; text: string }
let originals: Original[] = []
let cache: Record<string, string> | null = null

function loadCache(): Record<string, string> {
  if (cache) return cache
  try {
    cache = JSON.parse(localStorage.getItem(CACHE_KEY) || "{}") as Record<string, string>
  } catch {
    cache = {}
  }
  return cache
}

function saveCache() {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache || {}))
  } catch {
    // Cache is an optimisation only.
  }
}

function collectTextNodes(): Original[] {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement
      if (!parent || SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT
      if (parent.closest(".rizz-language-switcher, .ignore, [translate='no']")) return NodeFilter.FILTER_REJECT
      const text = node.textContent || ""
      if (!/[A-Za-z]{2,}/.test(text)) return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    },
  })
  const found: Original[] = []
  let current = walker.nextNode()
  while (current) {
    found.push({ node: current as Text, text: current.textContent || "" })
    current = walker.nextNode()
  }
  return found
}

function restoreEnglish() {
  for (const item of originals) {
    if (item.node.isConnected) item.node.textContent = item.text
  }
}

async function translateBatch(texts: string[], locale: string): Promise<string[]> {
  const query = texts.map((text) => text.trim()).join(SEPARATOR)
  const url =
    "https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=" +
    encodeURIComponent(locale) +
    "&dt=t&q=" +
    encodeURIComponent(query)
  const response = await fetch(url)
  if (!response.ok) throw new Error("Translation request failed")
  const data = (await response.json()) as unknown
  const segments = Array.isArray(data) && Array.isArray(data[0]) ? data[0] : []
  const joined = segments
    .map((segment) => (Array.isArray(segment) && typeof segment[0] === "string" ? segment[0] : ""))
    .join("")
  const parts = joined.split(/\n?@@@\n?/)
  if (parts.length !== texts.length) throw new Error("Translation batch mismatch")
  return parts.map((part) => part.trim())
}

async function translatePage(locale: string): Promise<number> {
  if (!originals.length || originals.some((item) => !item.node.isConnected)) {
    originals = collectTextNodes()
  }
  restoreEnglish()
  const store = loadCache()
  const unique = [...new Set(originals.map((item) => item.text.trim()).filter(Boolean))]
  const missing = unique.filter((text) => !store[locale + "\n" + text])
  // Keep each request modest and run a few at a time.
  const batches: string[][] = []
  let batch: string[] = []
  let size = 0
  for (const text of missing) {
    if (batch.length >= 24 || size + text.length > 1400) {
      if (batch.length) batches.push(batch)
      batch = []
      size = 0
    }
    batch.push(text)
    size += text.length
  }
  if (batch.length) batches.push(batch)
  let cursor = 0
  const workers = Array.from({ length: Math.min(4, batches.length) }, async () => {
    while (cursor < batches.length) {
      const current = batches[cursor++]
      const translated = await translateBatch(current, locale)
      current.forEach((text, index) => {
        store[locale + "\n" + text] = translated[index]
      })
    }
  })
  await Promise.all(workers)
  saveCache()
  let changed = 0
  for (const item of originals) {
    const trimmed = item.text.trim()
    const translated = store[locale + "\n" + trimmed]
    if (translated && translated !== trimmed) {
      const leading = item.text.match(/^\s*/)?.[0] || ""
      const trailing = item.text.match(/\s*$/)?.[0] || ""
      item.node.textContent = leading + translated + trailing
      changed += 1
    }
  }
  if (!changed) throw new Error("No text was translated")
  return changed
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
    if (id === "english") {
      restoreEnglish()
      setStatus("idle")
      return
    }
    setStatus("loading")
    try {
      await translatePage(locale)
      started.current = true
      setStatus("idle")
    } catch {
      restoreEnglish()
      setStatus("error")
    }
  }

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
          .rizz-language-switcher { padding: 4px 6px; right: 10px; bottom: 10px; opacity: .94; }
          .rizz-language-switcher .rizz-language-label { display: none; }
          .rizz-language-switcher select { max-width: 92px; min-height: 32px; font-size: 12px; padding: 4px 6px; }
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
