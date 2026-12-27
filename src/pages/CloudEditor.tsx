import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { ChangeEvent, FormEvent } from "react"
import type { PageProps } from "../types"
import { CloudTopbar, cloudNavItems } from "../components/CloudTopbar"
import { DotMatrixLoader, LiquidLoader } from "../components/GlassLoaders"
import {
  CloudApiError,
  createSavedQuery,
  deleteSavedQuery,
  deleteSealedRecord,
  getStoredCloudEmail,
  getStoredCloudKey,
  importAppUsers,
  listCollections,
  listProjects,
  listSavedQueries,
  listSealedRecordsWithLimit,
  putSealedRecord,
  recordEditorAudit,
} from "../cloud-api"
import type {
  CloudCollectionSummary,
  CloudProject,
  CloudSavedQuery,
  CloudSealedRecord,
} from "../cloud-api"
import { formatApiDate, formatBytes } from "./Cloud"

type Mode = "editor" | "migrate"
type SourceKind = "supabase" | "firebase" | "generic"
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

interface ResultRow {
  record: CloudSealedRecord
  value?: unknown
  openError?: string
}

interface WhereClause {
  field: string
  operator: string
  value: string | number | boolean | null
}

interface ParsedQuery {
  kind: "from" | "get"
  collection: string
  recordId?: string
  limit: number
  where: WhereClause[]
}

interface ImportCollection {
  sourceName: string
  targetName: string
  rows: Record<string, unknown>[]
}

interface ImportUser {
  externalId: string
  email: string
}

interface ImportReport {
  created: number
  skipped: number
  usersCreated: number
  usersExisting: number
  errors: string[]
}

const HISTORY_KEY = "rizzbase-editor-history"
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/
const ITERATIONS = 600000

function errText(err: unknown, fallback: string): string {
  return err instanceof CloudApiError ? err.message : fallback
}

function cleanLabel(value: string, fallback: string): string {
  const cleaned = value
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^[._-]+/, "")
    .slice(0, 80)
  return LABEL.test(cleaned) ? cleaned : fallback
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value)
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

async function deriveKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  )
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  )
}

// One sealer derives one key for a batch and gives every record a fresh
// IV. The envelope is the browser SDK envelope, so SDK reads keep working.
class Sealer {
  private salt: Uint8Array
  private key: Promise<CryptoKey>

  constructor(passphrase: string) {
    if (passphrase.length < 12) {
      throw new Error("Use a record passphrase of at least 12 characters.")
    }
    this.salt = crypto.getRandomValues(new Uint8Array(16))
    this.key = deriveKey(passphrase, this.salt, ITERATIONS)
  }

  async seal(value: unknown): Promise<string> {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: iv as BufferSource },
      await this.key,
      new TextEncoder().encode(JSON.stringify(value)),
    )
    return JSON.stringify({
      v: 1,
      alg: "AES-256-GCM",
      kdf: "PBKDF2-SHA-256",
      iterations: ITERATIONS,
      salt: bytesToBase64(this.salt),
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
    })
  }
}

async function unseal(
  sealed: string,
  passphrase: string,
  cache: Map<string, Promise<CryptoKey>>,
): Promise<unknown> {
  const envelope = JSON.parse(sealed) as {
    v?: number
    alg?: string
    kdf?: string
    iterations?: number
    salt?: string
    iv?: string
    ciphertext?: string
  }
  if (
    envelope.v !== 1 ||
    envelope.alg !== "AES-256-GCM" ||
    envelope.kdf !== "PBKDF2-SHA-256" ||
    !envelope.salt ||
    !envelope.iv ||
    !envelope.ciphertext ||
    !envelope.iterations
  ) {
    throw new Error("That sealed record is not valid.")
  }
  const cacheKey = `${envelope.salt}:${envelope.iterations}`
  let key = cache.get(cacheKey)
  if (!key) {
    key = deriveKey(passphrase, base64ToBytes(envelope.salt), envelope.iterations)
    cache.set(cacheKey, key)
  }
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(envelope.iv) as BufferSource },
    await key,
    base64ToBytes(envelope.ciphertext) as BufferSource,
  )
  return JSON.parse(new TextDecoder().decode(plain)) as unknown
}

function parseScalar(raw: string): string | number | boolean | null {
  const value = raw.trim()
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1)
  }
  if (value === "true") return true
  if (value === "false") return false
  if (value === "null") return null
  const number = Number(value)
  return value !== "" && !Number.isNaN(number) ? number : value
}

function parseQuery(text: string): ParsedQuery {
  const query = text.trim().replace(/;+\s*$/, "")
  const get = /^get\s+([A-Za-z0-9][A-Za-z0-9._-]*)\/([A-Za-z0-9][A-Za-z0-9._-]*)$/i.exec(query)
  if (get) return { kind: "get", collection: get[1], recordId: get[2], limit: 100, where: [] }

  const from = /^from\s+([A-Za-z0-9][A-Za-z0-9._-]*)\b([\s\S]*)$/i.exec(query)
  if (!from) {
    throw new Error('Use a query like from waitlist limit 25 or get waitlist/ada.')
  }
  let rest = from[2].trim()
  let limit = 100
  const where: WhereClause[] = []
  while (rest) {
    rest = rest.replace(/^and\s+/i, "")
    const limitMatch = /^limit\s+(\d+)\b/i.exec(rest)
    if (limitMatch) {
      limit = Math.max(1, Math.min(1000, Number(limitMatch[1])))
      rest = rest.slice(limitMatch[0].length).trim()
      continue
    }
    const whereMatch =
      /^where\s+([A-Za-z0-9_.-]+)\s*(>=|<=|!=|=|>|<)\s*("[^"]*"|'[^']*'|[^\s]+)/i.exec(rest)
    if (whereMatch) {
      where.push({
        field: whereMatch[1],
        operator: whereMatch[2],
        value: parseScalar(whereMatch[3]),
      })
      rest = rest.slice(whereMatch[0].length).trim()
      continue
    }
    throw new Error(`Could not read this part of the query: ${rest}`)
  }
  return { kind: "from", collection: from[1], limit, where }
}

function fieldValue(row: ResultRow, field: string): unknown {
  if (field === "id") return row.record.id
  if (field === "version") return row.record.version
  if (field === "sizeBytes") return row.record.sizeBytes
  if (field === "createdAt") return row.record.createdAt
  if (field === "updatedAt") return row.record.updatedAt
  if (row.value && typeof row.value === "object" && !Array.isArray(row.value)) {
    return (row.value as Record<string, unknown>)[field]
  }
  return undefined
}

function matches(row: ResultRow, clause: WhereClause): boolean {
  const actual = fieldValue(row, clause.field)
  if (actual === undefined) return false
  if (clause.operator === "=") return String(actual) === String(clause.value)
  if (clause.operator === "!=") return String(actual) !== String(clause.value)
  const left = typeof actual === "number" ? actual : Number(actual)
  const right = typeof clause.value === "number" ? clause.value : Number(clause.value)
  if (Number.isNaN(left) || Number.isNaN(right)) {
    const a = String(actual)
    const b = String(clause.value)
    if (clause.operator === ">") return a > b
    if (clause.operator === "<") return a < b
    if (clause.operator === ">=") return a >= b
    return a <= b
  }
  if (clause.operator === ">") return left > right
  if (clause.operator === "<") return left < right
  if (clause.operator === ">=") return left >= right
  return left <= right
}

function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"'
        i += 1
      } else if (char === '"') {
        quoted = false
      } else {
        cell += char
      }
    } else if (char === '"') {
      quoted = true
    } else if (char === ",") {
      row.push(cell)
      cell = ""
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i += 1
      row.push(cell)
      cell = ""
      if (row.some((value) => value.trim() !== "")) rows.push(row)
      row = []
    } else {
      cell += char
    }
  }
  row.push(cell)
  if (row.some((value) => value.trim() !== "")) rows.push(row)
  if (rows.length < 2) return []
  const headers = rows[0].map((header, index) => header.trim() || `field${index + 1}`)
  return rows.slice(1).map((values) => {
    const record: Record<string, string> = {}
    headers.forEach((header, index) => {
      record[header] = values[index] ?? ""
    })
    return record
  })
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function rowsFromArray(value: unknown[]): Record<string, unknown>[] {
  return value.map((item, index) => asRecord(item) ?? { id: `row${index + 1}`, value: item })
}

function rowsFromObjectMap(value: Record<string, unknown>): Record<string, unknown>[] {
  return Object.entries(value).map(([id, item]) => {
    const record = asRecord(item)
    return record ? { id, ...record } : { id, value: item }
  })
}

function userFromRow(row: Record<string, unknown>): ImportUser | null {
  const email = typeof row.email === "string" ? row.email.trim() : ""
  const external = row.externalId ?? row.uid ?? row.id ?? row.user_id
  if (!email || external === undefined || external === null || String(external) === "") return null
  return { externalId: String(external), email }
}

function collectUsers(rows: Record<string, unknown>[], into: Map<string, ImportUser>) {
  for (const row of rows) {
    const user = userFromRow(row)
    if (user) into.set(user.externalId, user)
  }
}

function collectLikelyAuthUsers(
  rows: Record<string, unknown>[],
  into: Map<string, ImportUser>,
) {
  const authFields = [
    "uid",
    "externalId",
    "aud",
    "app_metadata",
    "user_metadata",
    "encrypted_password",
    "passwordHash",
    "email_confirmed_at",
    "last_sign_in_at",
  ]
  collectUsers(
    rows.filter((row) => authFields.some((field) => field in row)),
    into,
  )
}

function parseJsonImport(
  parsed: unknown,
  fileBase: string,
): { collections: ImportCollection[]; users: ImportUser[] } {
  const collections: ImportCollection[] = []
  const users = new Map<string, ImportUser>()
  const add = (name: string, rows: Record<string, unknown>[]) => {
    if (rows.length === 0) return
    collections.push({
      sourceName: name,
      targetName: cleanLabel(name, "imported"),
      rows,
    })
    if (["users", "auth", "authusers", "auth_users"].includes(name.toLowerCase())) {
      collectUsers(rows, users)
    } else {
      collectLikelyAuthUsers(rows, users)
    }
  }

  if (Array.isArray(parsed)) {
    add(fileBase || "imported", rowsFromArray(parsed))
    return { collections, users: [...users.values()] }
  }
  const root = asRecord(parsed)
  if (!root) throw new Error("That JSON file does not hold records this page can read.")

  const auth = asRecord(root.auth)
  const authUsers = root.authUsers ?? root.auth_users ?? auth?.users
  if (Array.isArray(authUsers)) collectUsers(rowsFromArray(authUsers), users)
  else if (asRecord(authUsers)) collectUsers(rowsFromObjectMap(asRecord(authUsers)!), users)

  if (Array.isArray(root.data)) {
    const table = typeof root.table === "string" ? root.table : fileBase || "imported"
    add(table, rowsFromArray(root.data))
    return { collections, users: [...users.values()] }
  }

  for (const [name, value] of Object.entries(root)) {
    if (["auth", "authUsers", "auth_users"].includes(name)) continue
    if (Array.isArray(value)) {
      add(name, rowsFromArray(value))
      continue
    }
    const nested = asRecord(value)
    if (!nested) continue
    if (Array.isArray(nested.data)) {
      add(name, rowsFromArray(nested.data))
    } else if (Object.values(nested).some((item) => asRecord(item))) {
      add(name, rowsFromObjectMap(nested))
    } else {
      add(name, [{ id: name, ...nested }])
    }
  }
  return { collections, users: [...users.values()] }
}

function readHistory(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]") as unknown
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string").slice(0, 20)
      : []
  } catch {
    return []
  }
}

export default function CloudEditor({
  theme,
  toggle,
  go,
  mode,
}: PageProps & { mode: Mode }) {
  const [projects, setProjects] = useState<CloudProject[]>([])
  const [projectId, setProjectId] = useState(
    () => new URLSearchParams(window.location.search).get("project") ?? "",
  )
  const [collections, setCollections] = useState<CloudCollectionSummary[]>([])
  const [selectedCollection, setSelectedCollection] = useState("")
  const [query, setQuery] = useState("from waitlist limit 25")
  const [passphrase, setPassphrase] = useState("")
  const [results, setResults] = useState<ResultRow[]>([])
  const [resultCollection, setResultCollection] = useState("")
  const [view, setView] = useState<"table" | "json">("table")
  const [checked, setChecked] = useState<string[]>([])
  const [saved, setSaved] = useState<CloudSavedQuery[]>([])
  const [saveName, setSaveName] = useState("")
  const [history, setHistory] = useState<string[]>(readHistory)
  const [insertCollection, setInsertCollection] = useState("waitlist")
  const [insertId, setInsertId] = useState("")
  const [insertJson, setInsertJson] = useState('{\n  "email": "ada@example.com"\n}')
  const [expectedVersion, setExpectedVersion] = useState("")
  const [source, setSource] = useState<SourceKind>("supabase")
  const [fileName, setFileName] = useState("")
  const [importCollections, setImportCollections] = useState<ImportCollection[]>([])
  const [importUsers, setImportUsers] = useState<ImportUser[]>([])
  const [includeAuth, setIncludeAuth] = useState(true)
  const [report, setReport] = useState<ImportReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const fileRef = useRef<HTMLInputElement>(null)

  const project = projects.find((item) => item.id === projectId) ?? projects[0] ?? null
  const canWrite = project?.role !== "viewer"
  const totalImportRows = importCollections.reduce((sum, item) => sum + item.rows.length, 0)

  const refreshProjectData = useCallback(async (pid: string) => {
    const [collectionResult, savedResult] = await Promise.all([
      listCollections(pid).catch(() => [] as CloudCollectionSummary[]),
      listSavedQueries(pid).catch(() => [] as CloudSavedQuery[]),
    ])
    setCollections(collectionResult)
    setSaved(savedResult)
    if (collectionResult[0]) {
      setSelectedCollection((current) => current || collectionResult[0].name)
      setInsertCollection((current) =>
        current === "waitlist" ? collectionResult[0].name : current,
      )
    }
  }, [])

  useEffect(() => {
    if (!getStoredCloudKey()) {
      window.location.assign("/login")
      return
    }
    void listProjects()
      .then(async (items) => {
        setProjects(items)
        const pid = items.some((item) => item.id === projectId)
          ? projectId
          : items[0]?.id ?? ""
        if (pid) {
          setProjectId(pid)
          await refreshProjectData(pid)
        }
      })
      .catch((err) => setError(errText(err, "Projects could not load. Try again.")))
      .finally(() => setLoading(false))
    // The first project load runs once. Later picks refresh their own data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const pickProject = (pid: string) => {
    setProjectId(pid)
    setResults([])
    setChecked([])
    setReport(null)
    window.history.replaceState(
      null,
      "",
      `/cloud/${mode === "editor" ? "editor" : "migrate"}?project=${encodeURIComponent(pid)}`,
    )
    setBusy("project")
    void refreshProjectData(pid)
      .catch((err) => setError(errText(err, "That project could not load.")))
      .finally(() => setBusy(""))
  }

  const rememberQuery = (text: string) => {
    setHistory((current) => {
      const next = [text, ...current.filter((item) => item !== text)].slice(0, 20)
      localStorage.setItem(HISTORY_KEY, JSON.stringify(next))
      return next
    })
  }

  const runQuery = async (event?: FormEvent) => {
    event?.preventDefault()
    if (!project || busy) return
    setError("")
    setNotice("")
    setBusy("query")
    try {
      const parsed = parseQuery(query)
      const metadataFields = ["id", "version", "sizeBytes", "createdAt", "updatedAt"]
      if (
        parsed.where.some((clause) => !metadataFields.includes(clause.field)) &&
        !passphrase
      ) {
        throw new Error(
          "That filter reads inside records. Add the passphrase so this browser can open them, or filter on id or version.",
        )
      }
      const fetchLimit =
        parsed.kind === "get" || parsed.where.length > 0
          ? Math.max(100, parsed.limit)
          : parsed.limit
      const records = await listSealedRecordsWithLimit(
        project.id,
        parsed.collection,
        fetchLimit,
      )
      let rows: ResultRow[] = records.map((record) => ({ record }))
      if (parsed.kind === "get") {
        rows = rows.filter((row) => row.record.id === parsed.recordId)
        if (rows.length === 0) {
          throw new Error(`No record called ${parsed.recordId} sits in ${parsed.collection}.`)
        }
      }
      if (passphrase) {
        const cache = new Map<string, Promise<CryptoKey>>()
        rows = await Promise.all(
          rows.map(async (row) => {
            if (!row.record.sealed) return { ...row, openError: "Sealed body missing." }
            try {
              return { ...row, value: await unseal(row.record.sealed, passphrase, cache) }
            } catch {
              return { ...row, openError: "Could not open with this passphrase." }
            }
          }),
        )
      }
      if (parsed.where.length > 0) {
        rows = rows.filter((row) => parsed.where.every((clause) => matches(row, clause)))
      }
      rows = rows.slice(0, parsed.limit)
      setResults(rows)
      setResultCollection(parsed.collection)
      setSelectedCollection(parsed.collection)
      setChecked([])
      rememberQuery(query.trim())
      await recordEditorAudit(project.id, {
        collection: parsed.collection,
        action: "query",
        resultCount: rows.length,
      }).catch(() => undefined)
      setNotice(
        passphrase
          ? `${rows.length} record${rows.length === 1 ? "" : "s"} opened in this browser.`
          : `${rows.length} sealed record${rows.length === 1 ? "" : "s"} found. Add the passphrase to read inside them.`,
      )
    } catch (err) {
      setError(errText(err, err instanceof Error ? err.message : "That query could not run."))
    } finally {
      setBusy("")
    }
  }

  const saveQuery = async () => {
    if (!project || !saveName.trim() || busy) return
    setBusy("save")
    setError("")
    try {
      await createSavedQuery(project.id, {
        name: saveName.trim(),
        query: query.trim(),
      })
      setSaved(await listSavedQueries(project.id).catch(() => saved))
      setSaveName("")
      setNotice("Query saved on the server. Query text only. No passphrase and no record body.")
    } catch (err) {
      setError(errText(err, "That query could not be saved."))
    } finally {
      setBusy("")
    }
  }

  const removeSaved = async (item: CloudSavedQuery) => {
    if (!project || busy) return
    setBusy(item.id)
    try {
      await deleteSavedQuery(project.id, item.id)
      setSaved((current) => current.filter((entry) => entry.id !== item.id))
    } catch (err) {
      setError(errText(err, "That saved query could not be removed."))
    } finally {
      setBusy("")
    }
  }

  const insertRecord = async (event: FormEvent) => {
    event.preventDefault()
    if (!project || busy) return
    setError("")
    setNotice("")
    setBusy("insert")
    try {
      if (!LABEL.test(insertCollection.trim())) {
        throw new Error("Collection names use letters, digits, dots, underscores or dashes.")
      }
      if (!LABEL.test(insertId.trim())) {
        throw new Error("Record ids use letters, digits, dots, underscores or dashes.")
      }
      const value = JSON.parse(insertJson) as JsonValue
      const sealed = await new Sealer(passphrase).seal(value)
      const version = expectedVersion.trim() === "" ? undefined : Number(expectedVersion)
      if (version !== undefined && (!Number.isInteger(version) || version < 0)) {
        throw new Error("Expected version must be a whole number.")
      }
      await putSealedRecord(
        project.id,
        insertCollection.trim(),
        insertId.trim(),
        sealed,
        version,
      )
      setNotice("Record sealed in this browser and saved. The server received ciphertext only.")
      setQuery(`get ${insertCollection.trim()}/${insertId.trim()}`)
      await refreshProjectData(project.id)
    } catch (err) {
      setError(
        err instanceof SyntaxError
          ? "That record body is not valid JSON."
          : errText(err, err instanceof Error ? err.message : "That record could not be saved."),
      )
    } finally {
      setBusy("")
    }
  }

  const deleteChecked = async () => {
    if (!project || checked.length === 0 || busy) return
    if (
      !window.confirm(
        `Delete ${checked.length} selected record${checked.length === 1 ? "" : "s"} from ${resultCollection}? This removes the sealed records from the cloud.`,
      )
    ) {
      return
    }
    setBusy("delete")
    setError("")
    try {
      for (const id of checked) {
        await deleteSealedRecord(project.id, resultCollection, id)
      }
      setResults((current) => current.filter((row) => !checked.includes(row.record.id)))
      setChecked([])
      setNotice("Selected records deleted.")
      await refreshProjectData(project.id)
    } catch (err) {
      setError(errText(err, "Those records could not be deleted."))
    } finally {
      setBusy("")
    }
  }

  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    setError("")
    setNotice("")
    setReport(null)
    try {
      const text = await file.text()
      const base = cleanLabel(file.name.replace(/\.[^.]+$/, ""), "imported")
      if (/\.csv$/i.test(file.name)) {
        const rows = parseCsv(text)
        if (rows.length === 0) throw new Error("That CSV file holds no data rows.")
        setImportCollections([{ sourceName: base, targetName: base, rows }])
        const users = new Map<string, ImportUser>()
        collectUsers(rows, users)
        setImportUsers([...users.values()])
      } else {
        const parsed = parseJsonImport(JSON.parse(text) as unknown, base)
        if (parsed.collections.length === 0 && parsed.users.length === 0) {
          throw new Error("That file holds no collections or app users this page can read.")
        }
        setImportCollections(parsed.collections)
        setImportUsers(parsed.users)
      }
      setFileName(file.name)
      setNotice("File read in this browser. Nothing has been sent yet.")
    } catch (err) {
      setImportCollections([])
      setImportUsers([])
      setFileName("")
      setError(
        err instanceof SyntaxError
          ? "That file is not valid JSON. Choose a JSON or CSV export."
          : err instanceof Error
            ? err.message
            : "That file could not be read.",
      )
    }
  }

  const runImport = async () => {
    if (!project || busy) return
    setError("")
    setNotice("")
    setBusy("import")
    const next: ImportReport = {
      created: 0,
      skipped: 0,
      usersCreated: 0,
      usersExisting: 0,
      errors: [],
    }
    try {
      const sealer = totalImportRows > 0 ? new Sealer(passphrase) : null
      for (const collection of importCollections) {
        if (!LABEL.test(collection.targetName.trim())) {
          next.skipped += collection.rows.length
          next.errors.push(`${collection.sourceName} has an invalid target collection name.`)
          continue
        }
        const used = new Set<string>()
        for (const [index, row] of collection.rows.entries()) {
          try {
            const rawId = row.id ?? row._id ?? row.uid ?? row.externalId ?? `row${index + 1}`
            let recordId = cleanLabel(String(rawId), `row${index + 1}`)
            if (used.has(recordId)) recordId = cleanLabel(`${recordId}_${index + 1}`, `row${index + 1}`)
            used.add(recordId)
            const sealed = await sealer!.seal(row)
            await putSealedRecord(project.id, collection.targetName.trim(), recordId, sealed)
            next.created += 1
          } catch (err) {
            next.skipped += 1
            if (next.errors.length < 12) {
              next.errors.push(
                `${collection.targetName} row ${index + 1}: ${errText(err, "Import failed.")}`,
              )
            }
          }
        }
      }
      const usersToImport = includeAuth ? importUsers : []
      if (usersToImport.length > 0) {
        try {
          const result = await importAppUsers(project.id, {
            source,
            users: usersToImport,
          })
          next.usersCreated = result.created
          next.usersExisting = result.existing
        } catch (err) {
          next.errors.push(errText(err, "App users could not be imported."))
        }
      }
      setReport(next)
      setNotice("Import finished. Plain record bodies never left this browser.")
      await refreshProjectData(project.id)
    } catch (err) {
      setReport(next)
      setError(err instanceof Error ? err.message : "That import could not run.")
    } finally {
      setBusy("")
    }
  }

  const valueColumns = useMemo(() => {
    const keys: string[] = []
    for (const row of results) {
      if (row.value && typeof row.value === "object" && !Array.isArray(row.value)) {
        for (const key of Object.keys(row.value as Record<string, unknown>)) {
          if (!keys.includes(key) && keys.length < 5) keys.push(key)
        }
      }
    }
    return keys
  }, [results])

  const cellText = (value: unknown): string => {
    if (value === undefined) return ""
    if (value === null) return "null"
    if (typeof value === "object") return JSON.stringify(value)
    return String(value)
  }

  return (
    <main className="cloud-page">
      <CloudTopbar
        theme={theme}
        toggle={toggle}
        go={go}
        email={getStoredCloudEmail() ?? ""}
        items={cloudNavItems(mode)}
      />
      <div className="cloud-wrap cloud-editor-wrap">
        <div className="cloud-heading cloud-editor-heading">
          <span className="cloud-kicker">RIZZBASE CLOUD</span>
          {mode === "editor" ? (
            <>
              <h1>QUERY <span>.RIZZ.</span></h1>
              <p>
                Read sealed collections from the dashboard. The server stores ciphertext and
                metadata only. Your passphrase stays in browser memory, opens records here, and
                never reaches storage or the network.
              </p>
            </>
          ) : (
            <>
              <h1>MOVE <span>IN.</span></h1>
              <p>
                Bring records and app users from Supabase, Firebase or a plain export. Files are
                read here, records are sealed here, and plain record bodies never leave this
                browser.
              </p>
            </>
          )}
        </div>

        <p className="cloud-laptop-note" role="note">
          Open this page on a laptop for the full workspace. Basic controls still work here.
        </p>

        <section className="cloud-panel cloud-picker cloud-editor-picker">
          <label>
            <span>PROJECT</span>
            <select
              value={project?.id ?? ""}
              onChange={(event) => pickProject(event.target.value)}
              aria-label="Project"
            >
              {projects.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                  {item.role ? ` (${item.role})` : ""}
                </option>
              ))}
            </select>
          </label>
          <div className="cloud-actions">
            <button
              className="cloud-btn"
              type="button"
              onClick={() => window.location.assign("/cloud/editor")}
            >
              EDITOR
            </button>
            <button
              className="cloud-btn"
              type="button"
              onClick={() => window.location.assign("/cloud/migrate")}
            >
              MIGRATE
            </button>
          </div>
        </section>

        {project ? (
          <p className="cloud-empty cloud-role-note">
            Your role on {project.name} is {project.role ?? "member"}.{" "}
            {canWrite
              ? "You may insert, import and delete sealed records."
              : "Viewers may query sealed records. Insert, import and delete stay off."}{" "}
            Rules still govern app keys and app users on the server.
          </p>
        ) : null}
        {error ? (
          <p className="cloud-error" role="alert">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p className="cloud-notice" role="status">
            {notice}
          </p>
        ) : null}
        {loading ? <LiquidLoader label="Loading editor…" /> : null}
        {busy ? <DotMatrixLoader label="Sealing and syncing…" /> : null}
        {!loading && projects.length === 0 ? (
          <p className="cloud-empty">
            No projects yet. Create one on the Overview page first.
          </p>
        ) : null}

        {project && mode === "editor" && history.length === 0 && saved.length === 0 ? (
          <section className="cloud-panel cloud-first-run" aria-label="Your first query">
            <div className="card-title">
              <span>YOUR FIRST QUERY</span>
              <b>THREE STEPS</b>
            </div>
            <ol className="cloud-steps">
              <li>
                <b>1. Pick a collection</b>
                <span>Choose one on the left, or keep the example query below.</span>
              </li>
              <li>
                <b>2. Add the passphrase to read bodies</b>
                <span>Without it you still see sealed metadata. The passphrase stays in this browser memory and is never sent.</span>
              </li>
              <li>
                <b>3. Run the query</b>
                <span>Records open here in your browser. The server only ever holds ciphertext.</span>
              </li>
            </ol>
            <div className="cloud-actions">
              <button
                className="cloud-btn accent"
                type="button"
                onClick={() => setQuery(`from ${selectedCollection || collections[0]?.name || "waitlist"} limit 25`)}
              >
                USE THE EXAMPLE QUERY
              </button>
            </div>
          </section>
        ) : null}

        {project && mode === "editor" ? (
          <div className="cloud-editor-grid">
            <aside className="cloud-panel cloud-editor-side">
              <div className="card-title">
                <span>COLLECTIONS</span>
                <b>{collections.length}</b>
              </div>
              <div className="cloud-editor-body">
                {collections.length === 0 ? (
                  <p className="cloud-empty">
                    No sealed collections yet. Insert a record or run an import.
                  </p>
                ) : (
                  collections.map((collection) => (
                    <button
                      key={collection.name}
                      type="button"
                      className={`cloud-collection-btn${
                        selectedCollection === collection.name ? " active" : ""
                      }`}
                      onClick={() => {
                        setSelectedCollection(collection.name)
                        setInsertCollection(collection.name)
                        setQuery(`from ${collection.name} limit 25`)
                      }}
                    >
                      <span>{collection.name}</span>
                      <small>
                        {collection.recordCount} records · {formatBytes(collection.sizeBytes)} ·{" "}
                        {formatApiDate(collection.updatedAt)}
                      </small>
                    </button>
                  ))
                )}
                <div className="cloud-editor-block">
                  <h2>SAVED QUERIES</h2>
                  {saved.length === 0 ? (
                    <p className="cloud-empty">No saved queries for this project.</p>
                  ) : (
                    saved.map((item) => (
                      <div className="cloud-saved-row" key={item.id}>
                        <button type="button" onClick={() => setQuery(item.query)}>
                          <span>{item.name}</span>
                          <small>{item.query}</small>
                        </button>
                        <button
                          className="cloud-btn danger"
                          type="button"
                          disabled={busy === item.id}
                          onClick={() => void removeSaved(item)}
                        >
                          DELETE
                        </button>
                      </div>
                    ))
                  )}
                </div>
                <div className="cloud-editor-block">
                  <h2>HISTORY</h2>
                  {history.length === 0 ? (
                    <p className="cloud-empty">Queries you run appear here on this device.</p>
                  ) : (
                    history.map((item) => (
                      <button
                        key={item}
                        type="button"
                        className="cloud-history-btn"
                        onClick={() => setQuery(item)}
                      >
                        {item}
                      </button>
                    ))
                  )}
                </div>
              </div>
            </aside>

            <div className="cloud-editor-main">
              <section className="cloud-panel">
                <div className="card-title">
                  <span>.RIZZ QUERY</span>
                  <b>SEALED BOUNDARY</b>
                </div>
                <form className="cloud-editor-body cloud-editor-form" onSubmit={runQuery}>
                  <label className="cloud-field" htmlFor="cloud-query">
                    <span>QUERY</span>
                    <textarea
                      id="cloud-query"
                      className="cloud-query-input"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      rows={5}
                      spellCheck={false}
                    />
                  </label>
                  <p className="cloud-empty">
                    Examples: <code>from waitlist limit 25</code> · <code>get waitlist/ada</code>{" "}
                    · <code>from waitlist where email = "ada@example.com"</code> ·{" "}
                    <code>from waitlist where version &gt;= 2 limit 25</code>. Filters run in this
                    browser after records open.
                  </p>
                  <div className="cloud-editor-two">
                    <label className="cloud-field" htmlFor="cloud-passphrase">
                      <span>PASSPHRASE, OPTIONAL FOR METADATA</span>
                      <input
                        id="cloud-passphrase"
                        type="password"
                        autoComplete="off"
                        value={passphrase}
                        onChange={(event) => setPassphrase(event.target.value)}
                        placeholder="Memory only. Never sent."
                      />
                    </label>
                    <label className="cloud-field" htmlFor="cloud-save-name">
                      <span>SAVE THIS QUERY AS</span>
                      <input
                        id="cloud-save-name"
                        value={saveName}
                        onChange={(event) => setSaveName(event.target.value)}
                        placeholder="Waitlist latest"
                      />
                    </label>
                  </div>
                  <div className="cloud-actions">
                    <button className="cloud-btn accent" type="submit" disabled={busy !== ""}>
                      {busy === "query" ? "RUNNING…" : "RUN QUERY"}
                    </button>
                    <button
                      className="cloud-btn"
                      type="button"
                      disabled={busy !== "" || !saveName.trim()}
                      onClick={() => void saveQuery()}
                    >
                      SAVE QUERY
                    </button>
                    <button
                      className="cloud-btn"
                      type="button"
                      onClick={() => setPassphrase("")}
                    >
                      CLEAR PASSPHRASE
                    </button>
                  </div>
                </form>
              </section>

              <section className="cloud-panel">
                <div className="card-title">
                  <span>RESULTS{resultCollection ? ` · ${resultCollection}` : ""}</span>
                  <b>{results.length}</b>
                </div>
                <div className="cloud-editor-body">
                  <div className="cloud-actions">
                    <button
                      className="cloud-btn"
                      type="button"
                      onClick={() => setView("table")}
                      aria-pressed={view === "table"}
                    >
                      TABLE
                    </button>
                    <button
                      className="cloud-btn"
                      type="button"
                      onClick={() => setView("json")}
                      aria-pressed={view === "json"}
                    >
                      JSON
                    </button>
                    <button
                      className="cloud-btn danger"
                      type="button"
                      disabled={!canWrite || checked.length === 0 || busy !== ""}
                      onClick={() => void deleteChecked()}
                    >
                      DELETE SELECTED{checked.length ? ` (${checked.length})` : ""}
                    </button>
                  </div>
                  {results.length === 0 ? (
                    <p className="cloud-empty">Run a query to see sealed records here.</p>
                  ) : view === "json" ? (
                    <pre className="cloud-code cloud-results-json">
                      {JSON.stringify(
                        results.map((row) => ({
                          id: row.record.id,
                          version: row.record.version,
                          sizeBytes: row.record.sizeBytes,
                          updatedAt: row.record.updatedAt,
                          value: row.value ?? null,
                          error: row.openError ?? null,
                        })),
                        null,
                        2,
                      )}
                    </pre>
                  ) : (
                    <div className="cloud-table-scroll">
                      <table className="cloud-results-table">
                        <thead>
                          <tr>
                            <th scope="col">Select</th>
                            <th scope="col">Record id</th>
                            <th scope="col">Version</th>
                            <th scope="col">Size</th>
                            <th scope="col">Updated</th>
                            {valueColumns.map((key) => (
                              <th scope="col" key={key}>
                                {key}
                              </th>
                            ))}
                            <th scope="col">Body</th>
                          </tr>
                        </thead>
                        <tbody>
                          {results.map((row) => (
                            <tr key={row.record.id}>
                              <td>
                                <input
                                  type="checkbox"
                                  aria-label={`Select ${row.record.id}`}
                                  checked={checked.includes(row.record.id)}
                                  onChange={(event) =>
                                    setChecked((current) =>
                                      event.target.checked
                                        ? [...current, row.record.id]
                                        : current.filter((id) => id !== row.record.id),
                                    )
                                  }
                                />
                              </td>
                              <td>
                                <code>{row.record.id}</code>
                              </td>
                              <td>{row.record.version}</td>
                              <td>{formatBytes(row.record.sizeBytes)}</td>
                              <td>{formatApiDate(row.record.updatedAt)}</td>
                              {valueColumns.map((key) => (
                                <td key={key}>{cellText(fieldValue(row, key))}</td>
                              ))}
                              <td>
                                {row.openError ? (
                                  row.openError
                                ) : row.value === undefined ? (
                                  "Sealed"
                                ) : (
                                  <code>{cellText(row.value)}</code>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </section>

              <section className="cloud-panel">
                <div className="card-title">
                  <span>INSERT RECORD</span>
                  <b>SEALED HERE</b>
                </div>
                <form className="cloud-editor-body cloud-editor-form" onSubmit={insertRecord}>
                  <div className="cloud-editor-three">
                    <label className="cloud-field" htmlFor="insert-collection">
                      <span>COLLECTION</span>
                      <input
                        id="insert-collection"
                        value={insertCollection}
                        onChange={(event) => setInsertCollection(event.target.value)}
                        required
                      />
                    </label>
                    <label className="cloud-field" htmlFor="insert-id">
                      <span>RECORD ID</span>
                      <input
                        id="insert-id"
                        value={insertId}
                        onChange={(event) => setInsertId(event.target.value)}
                        placeholder="ada"
                        required
                      />
                    </label>
                    <label className="cloud-field" htmlFor="insert-version">
                      <span>EXPECTED VERSION, OPTIONAL</span>
                      <input
                        id="insert-version"
                        inputMode="numeric"
                        value={expectedVersion}
                        onChange={(event) => setExpectedVersion(event.target.value)}
                        placeholder="Leave blank for a new record"
                      />
                    </label>
                  </div>
                  <label className="cloud-field" htmlFor="insert-json">
                    <span>RECORD JSON</span>
                    <textarea
                      id="insert-json"
                      className="cloud-query-input"
                      value={insertJson}
                      onChange={(event) => setInsertJson(event.target.value)}
                      rows={7}
                      spellCheck={false}
                    />
                  </label>
                  <p className="cloud-empty">
                    The passphrase above seals this record with AES GCM in this browser. Use at
                    least 12 characters and keep the same passphrase your app uses.
                  </p>
                  <div className="cloud-actions">
                    <button
                      className="cloud-btn accent"
                      type="submit"
                      disabled={!canWrite || busy !== ""}
                    >
                      {busy === "insert" ? "SEALING…" : "SEAL AND INSERT"}
                    </button>
                  </div>
                </form>
              </section>
            </div>
          </div>
        ) : null}

        {project && mode === "migrate" ? (
          <div className="cloud-migrate-grid">
            <section className="cloud-panel">
              <div className="card-title">
                <span>IMPORT FILE</span>
                <b>READ HERE</b>
              </div>
              <div className="cloud-editor-body cloud-editor-form">
                <label className="cloud-field" htmlFor="import-source">
                  <span>SOURCE</span>
                  <select
                    id="import-source"
                    value={source}
                    onChange={(event) => setSource(event.target.value as SourceKind)}
                  >
                    <option value="supabase">Supabase</option>
                    <option value="firebase">Firebase</option>
                    <option value="generic">Generic JSON or CSV</option>
                  </select>
                </label>
                <label className="cloud-field" htmlFor="import-file">
                  <span>JSON OR CSV EXPORT</span>
                  <input
                    id="import-file"
                    ref={fileRef}
                    type="file"
                    accept=".json,.csv,application/json,text/csv"
                    onChange={(event) => void onFile(event)}
                  />
                </label>
                <p className="cloud-empty">
                  Supported shapes include a row array, collections of row arrays, a Supabase data
                  array, Firebase collection maps, and auth user arrays or maps. CSV files may use
                  quoted fields.
                </p>
                <label className="cloud-field" htmlFor="import-passphrase">
                  <span>RECORD PASSPHRASE</span>
                  <input
                    id="import-passphrase"
                    type="password"
                    autoComplete="off"
                    value={passphrase}
                    onChange={(event) => setPassphrase(event.target.value)}
                    placeholder="Memory only. Never sent."
                  />
                </label>
                <label className="cloud-check">
                  <input
                    type="checkbox"
                    checked={includeAuth}
                    onChange={(event) => setIncludeAuth(event.target.checked)}
                  />
                  <span>Import app users found in this file</span>
                </label>
                <div className="cloud-actions">
                  <button
                    className="cloud-btn accent"
                    type="button"
                    disabled={
                      !canWrite ||
                      busy !== "" ||
                      (totalImportRows === 0 && importUsers.length === 0)
                    }
                    onClick={() => void runImport()}
                  >
                    {busy === "import" ? "IMPORTING…" : "SEAL AND IMPORT"}
                  </button>
                  <button
                    className="cloud-btn"
                    type="button"
                    onClick={() => setPassphrase("")}
                  >
                    CLEAR PASSPHRASE
                  </button>
                </div>
              </div>
            </section>

            <section className="cloud-panel">
              <div className="card-title">
                <span>PREVIEW AND MAPPING</span>
                <b>{fileName || "NO FILE"}</b>
              </div>
              <div className="cloud-editor-body cloud-editor-form">
                {importCollections.length === 0 && importUsers.length === 0 ? (
                  <p className="cloud-empty">
                    Choose an export to preview collection counts and target names before anything
                    is sent.
                  </p>
                ) : (
                  <>
                    {importCollections.map((collection, index) => (
                      <div className="cloud-map-row" key={`${collection.sourceName}-${index}`}>
                        <div>
                          <b>{collection.sourceName}</b>
                          <small>{collection.rows.length} records</small>
                        </div>
                        <label className="cloud-field" htmlFor={`map-${index}`}>
                          <span>TARGET COLLECTION</span>
                          <input
                            id={`map-${index}`}
                            value={collection.targetName}
                            onChange={(event) =>
                              setImportCollections((current) =>
                                current.map((item, itemIndex) =>
                                  itemIndex === index
                                    ? { ...item, targetName: event.target.value }
                                    : item,
                                ),
                              )
                            }
                          />
                        </label>
                      </div>
                    ))}
                    <div className="cloud-rows">
                      <div className="cloud-row">
                        <span>Records ready</span>
                        <b>{totalImportRows}</b>
                      </div>
                      <div className="cloud-row">
                        <span>App users found</span>
                        <b>{includeAuth ? importUsers.length : 0}</b>
                      </div>
                      <div className="cloud-row">
                        <span>Plain record bodies sent</span>
                        <b>None</b>
                      </div>
                    </div>
                    {importUsers.length > 0 ? (
                      <p className="cloud-empty">
                        App user import sends external id and email to the auth endpoint so people
                        can be matched. Record bodies stay sealed.
                      </p>
                    ) : null}
                  </>
                )}
                {report ? (
                  <div className="cloud-editor-block" role="status">
                    <h2>IMPORT REPORT</h2>
                    <div className="cloud-rows">
                      <div className="cloud-row">
                        <span>Records created or updated</span>
                        <b>{report.created}</b>
                      </div>
                      <div className="cloud-row">
                        <span>Records skipped</span>
                        <b>{report.skipped}</b>
                      </div>
                      <div className="cloud-row">
                        <span>App users created</span>
                        <b>{report.usersCreated}</b>
                      </div>
                      <div className="cloud-row">
                        <span>App users already present</span>
                        <b>{report.usersExisting}</b>
                      </div>
                    </div>
                    {report.errors.length > 0 ? (
                      <ul className="cloud-import-errors">
                        {report.errors.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </section>
          </div>
        ) : null}
      </div>
    </main>
  )
}
