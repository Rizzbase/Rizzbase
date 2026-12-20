import { useState } from "react"
// @ts-ignore converter.js ships beside this component in src/tools
import { parseSQLInput, parseJSONInput } from "./tools/converter.js"

export type StudioMode = "records" | "sql" | "json"
export interface ImportLobby { name: string; rows: number; yaps: Record<string, unknown> }

export function StudioModeSwitcher({ mode, setMode }: { mode: StudioMode; setMode: (m: StudioMode) => void }) {
  const tabs: [StudioMode, string][] = [["records", "Records editor"], ["sql", "SQL import"], ["json", "JSON import"]]
  return (
    <div className="studio-mode-switcher" role="tablist" aria-label="Editor">
      {tabs.map(([value, label]) => (
        <button key={value} role="tab" aria-selected={mode === value}
          className={mode === value ? "active" : ""} onClick={() => setMode(value)}>{label}</button>
      ))}
    </div>
  )
}

export function StudioImport({ mode, onApply }: { mode: "sql" | "json"; onApply: (lobbies: ImportLobby[]) => Promise<void> }) {
  const [text, setText] = useState("")
  const [preview, setPreview] = useState("")
  const [busy, setBusy] = useState(false)
  function parse() { return mode === "sql" ? parseSQLInput(text) : parseJSONInput(text) }
  return (
    <section className="studio-import">
      <h2>{mode === "sql" ? "Import SQL" : "Import JSON"}</h2>
      <p>Read on this device only. Preview first, then apply into the open project. Nothing is uploaded.</p>
      <input type="file" accept={mode === "sql" ? ".sql,.txt" : ".json,.txt"}
        onChange={async (e) => { const f = e.target.files?.[0]; if (f) setText(await f.text()) }} />
      <textarea value={text} onChange={(e) => setText(e.target.value)} spellCheck={false}
        placeholder={mode === "sql" ? "CREATE TABLE products (id INTEGER, name TEXT); INSERT INTO products VALUES (1, 'Rice');" : '[{"id":1,"name":"Rice"}]'} />
      {preview && <pre aria-live="polite">{preview}</pre>}
      <div>
        <button onClick={() => { try { const r = parse(); setPreview(r.lobbies.map((l: ImportLobby) => `${l.name}: ${l.rows} records`).join("\n") + (r.skipped?.length ? `\nSkipped statements: ${r.skipped.length}` : "")) } catch (err) { setPreview(String(err)) } }}>Preview</button>
        <button disabled={busy} onClick={async () => { setBusy(true); try { await onApply(parse().lobbies); setPreview("Import applied to the open project.") } catch (err) { setPreview(String(err)) } finally { setBusy(false) } }}>Apply import</button>
      </div>
    </section>
  )
}
