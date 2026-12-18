// Rizzbase Browser SDK.
//
// A publishable key belongs in browser code. It can create sealed records
// from allowed origins and it can start app user auth for its one project.
// It cannot read records by itself. Once an app user signs in, the app
// session token carries record access under the collection rule preset.
// A secret key belongs on a server only; this client refuses to use one
// when a browser window exists.

const DEFAULT_BASE_URL = "https://api.rizzbase.tech";
const ITERATIONS = 600000;
const LABEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export const APP_RULE_PRESETS = [
  "private",
  "public_write_private_read",
  "shared_workspace",
  "admin_only",
];

export class RizzbaseBrowserError extends Error {
  constructor(message, code = "RIZZBASE_ERROR", status = 0) {
    super(message);
    this.name = "RizzbaseBrowserError";
    this.code = code;
    this.status = status;
  }
}

function bytesToBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function deriveKey(passphrase, salt, iterations) {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function sealRecord(value, passphrase) {
  if (typeof passphrase !== "string" || passphrase.length < 12) {
    throw new RizzbaseBrowserError(
      "Use a record passphrase of at least 12 characters.",
      "INVALID_ARGUMENT"
    );
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, ITERATIONS);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(JSON.stringify(value))
  );
  return JSON.stringify({
    v: 1,
    alg: "AES-256-GCM",
    kdf: "PBKDF2-SHA-256",
    iterations: ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  });
}

export async function unsealRecord(sealed, passphrase) {
  let envelope;
  try {
    envelope = JSON.parse(sealed);
  } catch {
    throw new RizzbaseBrowserError("That sealed record is not valid.", "INVALID_RECORD");
  }
  if (
    envelope?.v !== 1 ||
    envelope?.alg !== "AES-256-GCM" ||
    envelope?.kdf !== "PBKDF2-SHA-256"
  ) {
    throw new RizzbaseBrowserError("That sealed record is not valid.", "INVALID_RECORD");
  }
  const key = await deriveKey(
    passphrase,
    base64ToBytes(envelope.salt),
    envelope.iterations
  );
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(envelope.iv) },
      key,
      base64ToBytes(envelope.ciphertext)
    );
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new RizzbaseBrowserError(
      "That record could not be opened with this passphrase.",
      "UNSEAL_FAILED"
    );
  }
}

function isLabelSafe(value) {
  return typeof value === "string" && LABEL_PATTERN.test(value);
}

function cleanLabel(value, name) {
  if (!isLabelSafe(value)) {
    throw new RizzbaseBrowserError(
      `${name} must be a plain label of letters, digits, dots, underscores or dashes.`,
      "INVALID_ARGUMENT"
    );
  }
  return value;
}

// Deterministic hash for migration ids. This is an identifier helper only,
// never a security primitive. Two cyrb53 passes keep collisions unlikely
// across one import while staying synchronous in browser and Node alike.
function hashHex(text) {
  let out = "";
  for (const seed of [0x9e3779b1, 0x85ebca6b]) {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 =
      Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
      Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 =
      Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
      Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    out += (h2 >>> 0).toString(16).padStart(8, "0");
    out += (h1 >>> 0).toString(16).padStart(8, "0");
  }
  return out;
}

function stableStringify(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
    .join(",")}}`;
}

function sanitizedId(externalId) {
  const raw = String(externalId);
  if (isLabelSafe(raw)) return raw;
  let slug = raw.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._-]+/, "");
  slug = slug.slice(0, 44).replace(/[._-]+$/, "");
  if (!slug || !/^[A-Za-z0-9]/.test(slug)) slug = `mig_${slug}`.slice(0, 44);
  return `${slug}_${hashHex(raw).slice(0, 16)}`;
}

function sanitizedCollection(name) {
  const raw = String(name);
  if (isLabelSafe(raw)) return raw;
  return sanitizedId(raw);
}

// ---------------------------------------------------------------------------
// Migration parsing
//
// parseMigrationExport turns an export from Supabase, Firebase or a plain
// JSON or CSV source into collections of records plus app users.
// planMigration adds the record ids that will be used on import.
// Password material is dropped at parse time and never leaves this module.
// ---------------------------------------------------------------------------

const PASSWORD_FIELDS = new Set([
  "password",
  "password_hash",
  "passwordhash",
  "encrypted_password",
  "encryptedpassword",
  "password_salt",
  "salt",
]);

function isPasswordField(key) {
  const lower = String(key).toLowerCase();
  return (
    PASSWORD_FIELDS.has(lower) ||
    (lower.includes("password") && lower.includes("hash")) ||
    (lower.includes("hash") && lower.includes("password"))
  );
}

function normalizeSource(source) {
  const value = String(source ?? "generic").toLowerCase();
  if (value === "supabase" || value === "firebase" || value === "firestore") {
    return value === "firestore" ? "firebase" : value;
  }
  return "generic";
}

function stripPasswordFields(data, warnings) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const clean = {};
  for (const [key, value] of Object.entries(data)) {
    if (isPasswordField(key)) {
      warnings.add(
        "Password material was dropped during parsing. It is never imported and every imported app user must reset a password."
      );
      continue;
    }
    clean[key] = value;
  }
  return clean;
}

function externalIdOf(row) {
  if (!row || typeof row !== "object") return null;
  for (const key of ["id", "uid", "localId", "_id", "externalId", "external_id"]) {
    const value = row[key];
    if (typeof value === "string" && value) return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return null;
}

function looksLikeAuthUser(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  if (typeof row.email !== "string" || !row.email.includes("@")) return false;
  return Object.keys(row).some(
    (key) =>
      isPasswordField(key) ||
      key === "localId" ||
      key === "raw_user_meta_data" ||
      key === "email_confirmed_at" ||
      key === "providerData"
  );
}

function toAppUser(row) {
  return {
    email: String(row.email).trim().toLowerCase(),
    externalId: externalIdOf(row),
    passwordResetRequired: true,
  };
}

function addUsers(rows, users, warnings) {
  for (const row of rows) {
    if (!row || typeof row.email !== "string" || !row.email.includes("@")) {
      warnings.add("An app user without a usable email was skipped.");
      continue;
    }
    if (Object.keys(row).some(isPasswordField)) {
      warnings.add(
        "Password material was dropped during parsing. It is never imported and every imported app user must reset a password."
      );
    }
    users.push(toAppUser(row));
  }
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const lines = rows.filter((cells) => cells.some((cell) => cell.trim() !== ""));
  if (lines.length === 0) return [];
  const headers = lines[0].map((header) => header.trim());
  return lines.slice(1).map((cells) => {
    const record = {};
    headers.forEach((header, index) => {
      record[header] = coerceCsvValue(header, cells[index] ?? "");
    });
    return record;
  });
}

function coerceCsvValue(header, raw) {
  const value = raw.trim();
  if (header === "id" || header.endsWith("_id") || header.endsWith("Id")) return value;
  if (value === "") return null;
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null") return null;
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(value)) return Number(value);
  if ((value.startsWith("{") && value.endsWith("}")) ||
      (value.startsWith("[") && value.endsWith("]"))) {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

function decodeFirestoreValue(value) {
  if (!value || typeof value !== "object") return value;
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return Number(value.doubleValue);
  if ("booleanValue" in value) return Boolean(value.booleanValue);
  if ("nullValue" in value) return null;
  if ("timestampValue" in value) return value.timestampValue;
  if ("referenceValue" in value) return value.referenceValue;
  if ("bytesValue" in value) return value.bytesValue;
  if ("geoPointValue" in value) return value.geoPointValue;
  if ("arrayValue" in value) {
    return (value.arrayValue.values ?? []).map(decodeFirestoreValue);
  }
  if ("mapValue" in value) {
    const out = {};
    for (const [key, inner] of Object.entries(value.mapValue.fields ?? {})) {
      out[key] = decodeFirestoreValue(inner);
    }
    return out;
  }
  return value;
}

function isFirestoreDocument(row) {
  return (
    row &&
    typeof row === "object" &&
    typeof row.name === "string" &&
    row.fields &&
    typeof row.fields === "object"
  );
}

function addRecordRows(collections, name, rows, warnings) {
  const records = [];
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      warnings.add(`A row in ${name} was not an object and was skipped.`);
      continue;
    }
    records.push({
      externalId: externalIdOf(row),
      data: stripPasswordFields(row, warnings),
    });
  }
  if (records.length > 0) collections.push({ name: String(name), records });
}

function addDocumentMap(collections, name, map, warnings) {
  const records = [];
  for (const [docId, fields] of Object.entries(map)) {
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
      warnings.add(`A document in ${name} was not an object and was skipped.`);
      continue;
    }
    const data = isFirestoreDocument(fields)
      ? Object.fromEntries(
          Object.entries(fields.fields).map(([key, value]) => [
            key,
            decodeFirestoreValue(value),
          ])
        )
      : fields;
    records.push({
      externalId: docId,
      data: stripPasswordFields(data, warnings),
    });
  }
  if (records.length > 0) collections.push({ name: String(name), records });
}

function collectFromObject(input, source, collections, users, warnings) {
  // Nested auth exports, for example Supabase auth users beside tables.
  if (input.auth && typeof input.auth === "object") {
    const authUsers = Array.isArray(input.auth.users) ? input.auth.users : null;
    if (authUsers) addUsers(authUsers, users, warnings);
  }

  // Firestore REST style document list.
  if (Array.isArray(input.documents) && input.documents.every(isFirestoreDocument)) {
    const byCollection = new Map();
    for (const doc of input.documents) {
      const parts = doc.name.split("/").filter(Boolean);
      const docId = parts[parts.length - 1] ?? null;
      const collection = parts[parts.length - 2] ?? "records";
      if (!byCollection.has(collection)) byCollection.set(collection, {});
      byCollection.get(collection)[docId] = doc;
    }
    for (const [name, map] of byCollection) {
      addDocumentMap(collections, name, map, warnings);
    }
    return;
  }

  // Wrapped table maps.
  for (const wrapper of ["tables", "collections", "data"]) {
    const inner = input[wrapper];
    if (inner && typeof inner === "object" && !Array.isArray(inner)) {
      collectFromObject(inner, source, collections, users, warnings);
      return;
    }
    if (Array.isArray(inner) && wrapper !== "collections") {
      addRecordRows(collections, "records", inner, warnings);
      return;
    }
    if (Array.isArray(inner) && wrapper === "collections") {
      for (const entry of inner) {
        if (entry && typeof entry === "object" && Array.isArray(entry.records)) {
          addRecordRows(
            collections,
            entry.name ?? entry.collection ?? "records",
            entry.records.map((record) =>
              record && typeof record === "object" && "data" in record
                ? { ...(record.data ?? {}), id: record.externalId ?? record.id }
                : record
            ),
            warnings
          );
        }
      }
      return;
    }
  }

  if (Array.isArray(input.rows)) {
    addRecordRows(collections, input.table ?? input.name ?? "records", input.rows, warnings);
    return;
  }
  if (Array.isArray(input.records)) {
    addRecordRows(collections, input.table ?? input.name ?? "records", input.records, warnings);
    return;
  }

  // Table object or collection id map. Each key names a collection and
  // each value is a row array or a document id map.
  let sawCollection = false;
  for (const [name, value] of Object.entries(input)) {
    if (name === "auth") continue;
    if (Array.isArray(value)) {
      sawCollection = true;
      const authLike =
        name === "users" &&
        value.length > 0 &&
        value.every(
          (row) =>
            row &&
            typeof row.email === "string" &&
            (source !== "generic" || looksLikeAuthUser(row))
        );
      if (authLike) {
        addUsers(value, users, warnings);
      } else {
        addRecordRows(collections, name, value, warnings);
      }
    } else if (value && typeof value === "object") {
      const entries = Object.entries(value);
      const documentMap =
        entries.length > 0 &&
        entries.every(
          ([, doc]) => doc && typeof doc === "object" && !Array.isArray(doc)
        );
      if (documentMap) {
        sawCollection = true;
        addDocumentMap(collections, name, value, warnings);
      }
    }
  }
  if (!sawCollection && collections.length === 0 && users.length === 0) {
    warnings.add("No collections or app users were found in that export.");
  }
}

export function parseMigrationExport(input, source = "generic") {
  const kind = normalizeSource(source);
  const collections = [];
  const users = [];
  const warnings = new Set();

  let value = input;
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) {
      throw new RizzbaseBrowserError("That migration export is empty.", "INVALID_ARGUMENT");
    }
    if (text.startsWith("{") || text.startsWith("[")) {
      try {
        value = JSON.parse(text);
      } catch {
        throw new RizzbaseBrowserError(
          "That migration export is not valid JSON or CSV.",
          "INVALID_ARGUMENT"
        );
      }
    } else {
      addRecordRows(collections, "records", parseCsv(text), warnings);
      value = null;
    }
  }

  if (Array.isArray(value)) {
    const authLike =
      value.length > 0 &&
      value.every((row) => looksLikeAuthUser(row));
    if (authLike) {
      addUsers(value, users, warnings);
    } else {
      addRecordRows(collections, "records", value, warnings);
    }
  } else if (value && typeof value === "object") {
    collectFromObject(value, kind, collections, users, warnings);
  } else if (value !== null && value !== undefined) {
    throw new RizzbaseBrowserError(
      "Send a migration export as JSON text, CSV text, an array or an object.",
      "INVALID_ARGUMENT"
    );
  }

  // Dedupe app users by email, first sighting wins.
  const seenEmails = new Set();
  const uniqueUsers = [];
  for (const user of users) {
    if (seenEmails.has(user.email)) {
      warnings.add("A repeated app user email was kept once only.");
      continue;
    }
    seenEmails.add(user.email);
    uniqueUsers.push(user);
  }

  return {
    source: kind,
    collections,
    users: uniqueUsers,
    warnings: [...warnings],
  };
}

export function planMigration(input, source = "generic") {
  const parsed =
    input &&
    typeof input === "object" &&
    Array.isArray(input.collections) &&
    input.totals &&
    input.collections.every(
      (entry) =>
        entry &&
        Array.isArray(entry.records) &&
        entry.records.every((record) => record && "data" in record && "id" in record)
    )
      ? null
      : parseMigrationExport(input, source);
  if (parsed === null) return input;

  const warnings = new Set(parsed.warnings);
  const collections = parsed.collections.map((entry) => {
    const collection = sanitizedCollection(entry.name);
    if (collection !== entry.name) {
      warnings.add(
        `Collection ${entry.name} will land as ${collection} because collection names must be plain labels.`
      );
    }
    const seenIds = new Set();
    const records = entry.records.map((record) => {
      let id;
      if (record.externalId) {
        id = sanitizedId(record.externalId);
        if (id !== record.externalId) {
          warnings.add(
            "Some external ids were not plain labels, so a stable sanitized id was planned for each one. The same export always plans the same ids."
          );
        }
      } else {
        id = `mig_${hashHex(`${entry.name}:${stableStringify(record.data)}`).slice(0, 24)}`;
        warnings.add(
          "Some records had no external id, so a stable id was planned from the record content. The same export always plans the same ids."
        );
      }
      if (seenIds.has(id)) {
        warnings.add(
          `Collection ${entry.name} holds a repeated record id. With a secret key or an app session the later record replaces the earlier one.`
        );
      }
      seenIds.add(id);
      return { id, externalId: record.externalId ?? null, data: record.data };
    });
    return {
      sourceCollection: entry.name,
      collection,
      count: records.length,
      records,
    };
  });

  return {
    source: parsed.source,
    collections,
    users: parsed.users,
    totals: {
      collections: collections.length,
      records: collections.reduce((sum, entry) => sum + entry.count, 0),
      users: parsed.users.length,
    },
    warnings: [...warnings],
  };
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

function credentialsFrom(args, method) {
  const [first, second] = args;
  const email = typeof first === "object" && first !== null ? first.email : first;
  const password =
    typeof first === "object" && first !== null ? first.password : second;
  if (typeof email !== "string" || !email.includes("@")) {
    throw new RizzbaseBrowserError(
      `${method} needs an email address.`,
      "INVALID_ARGUMENT"
    );
  }
  if (typeof password !== "string" || !password) {
    throw new RizzbaseBrowserError(`${method} needs a password.`, "INVALID_ARGUMENT");
  }
  return { email: email.trim().toLowerCase(), password };
}

export function createClient(options = {}) {
  const {
    projectId,
    publishableKey,
    secretKey,
    passphrase,
    baseUrl = DEFAULT_BASE_URL,
    fetch: fetchImpl = globalThis.fetch,
    queueStorage,
  } = options;
  if (typeof projectId !== "string" || !projectId.trim()) {
    throw new RizzbaseBrowserError("projectId is required.", "INVALID_ARGUMENT");
  }
  const key = secretKey ?? publishableKey;
  if (typeof key !== "string" || !key) {
    throw new RizzbaseBrowserError(
      "Send a publishableKey in a browser or a secretKey on a server.",
      "INVALID_ARGUMENT"
    );
  }
  if (secretKey && typeof window !== "undefined") {
    throw new RizzbaseBrowserError(
      "Secret keys belong on a server. Use a publishable key in a browser.",
      "SECRET_KEY_BROWSER_FORBIDDEN"
    );
  }
  if (publishableKey && !publishableKey.startsWith("rzb_pk_")) {
    throw new RizzbaseBrowserError("That is not a publishable key.", "INVALID_ARGUMENT");
  }
  if (secretKey && !secretKey.startsWith("rzb_sk_")) {
    throw new RizzbaseBrowserError("That is not a secret key.", "INVALID_ARGUMENT");
  }
  let root = String(baseUrl);
  while (root.endsWith("/")) root = root.slice(0, -1);

  let session = null;

  function setSession(token) {
    if (token === null || token === undefined || token === "") {
      session = null;
      return null;
    }
    const value =
      typeof token === "object" ? token.token : token;
    if (typeof value !== "string" || !value.startsWith("rzb_app_")) {
      throw new RizzbaseBrowserError(
        "That is not an app session token.",
        "INVALID_ARGUMENT"
      );
    }
    session = {
      token: value,
      expiresAt: typeof token === "object" ? token.expiresAt ?? null : null,
    };
    return { ...session };
  }

  if (options.sessionToken ?? options.session) {
    setSession(options.sessionToken ?? options.session);
  }

  // authKind picks the X-Api-Key value: the project key, the app session
  // token, or the session when one is held and the project key otherwise.
  async function request(method, path, body, authKind = "record") {
    let headerKey = key;
    if (authKind === "session") {
      if (!session) {
        throw new RizzbaseBrowserError(
          "Sign in first. That call needs an app session.",
          "SESSION_REQUIRED"
        );
      }
      headerKey = session.token;
    } else if (authKind === "record" && session) {
      headerKey = session.token;
    }
    let response;
    try {
      response = await fetchImpl(`${root}${path}`, {
        method,
        headers: {
          "X-Api-Key": headerKey,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      throw new RizzbaseBrowserError("Rizzbase Cloud could not be reached.", "CLOUD_UNREACHABLE");
    }
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok) {
      throw new RizzbaseBrowserError(
        payload?.error?.message ?? `Rizzbase Cloud answered with status ${response.status}.`,
        payload?.error?.code ?? "CLOUD_HTTP_ERROR",
        response.status
      );
    }
    return payload;
  }

  const projectPath = `/projects/${encodeURIComponent(projectId)}`;
  const appAuthPath = `${projectPath}/app-auth`;

  function collectionPath(collection) {
    return `${projectPath}/collections/${encodeURIComponent(cleanLabel(collection, "collection"))}/records`;
  }

  async function sealedFor(value, explicitPassphrase) {
    return sealRecord(value, explicitPassphrase ?? passphrase);
  }

  // Offline queue. Records are sealed before storage, so local storage
  // holds ciphertext and routing labels only. Flush keeps order and stops
  // at the first failure, so a later record never jumps an earlier one.
  const queueKey = `rizzbase-offline-queue:${projectId}`;
  let memoryQueue = [];
  const storage = queueStorage ?? (
    typeof localStorage !== "undefined" ? localStorage : null
  );
  function loadQueue() {
    if (!storage) return [...memoryQueue];
    try {
      const parsed = JSON.parse(storage.getItem(queueKey) ?? "[]");
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item) =>
        item && typeof item.collection === "string" &&
        typeof item.id === "string" && typeof item.sealed === "string"
      );
    } catch {
      return [];
    }
  }
  function saveQueue(items) {
    memoryQueue = [...items];
    if (storage) storage.setItem(queueKey, JSON.stringify(items));
  }
  async function enqueueSealed(collection, id, sealed, expectedVersion, replace = false) {
    const item = {
      collection: cleanLabel(collection, "collection"),
      id: cleanLabel(id, "record id"),
      sealed,
      replace: replace === true,
      ...(expectedVersion === undefined ? {} : { expectedVersion }),
      queuedAt: new Date().toISOString(),
      attempts: 0,
    };
    const items = loadQueue();
    const existing = items.findIndex((entry) =>
      entry.collection === item.collection && entry.id === item.id
    );
    if (existing >= 0) items[existing] = item;
    else items.push(item);
    saveQueue(items);
    return { queued: true, collection: item.collection, id: item.id, queueLength: items.length };
  }
  async function enqueuePut(collection, id, value, queueOptions = {}) {
    const recordId = id === null || id === undefined
      ? `rec_${hashHex(`${collection}:${Date.now()}:${Math.random()}`).slice(0, 24)}`
      : cleanLabel(id, "record id");
    const sealed = await sealedFor(value, queueOptions.passphrase);
    return enqueueSealed(collection, recordId, sealed, queueOptions.expectedVersion, Boolean(session || (secretKey && id !== null && id !== undefined)));
  }
  function queueStatus() {
    const items = loadQueue();
    return {
      length: items.length,
      items: items.map((item) => ({
        collection: item.collection,
        id: item.id,
        queuedAt: item.queuedAt ?? null,
        attempts: item.attempts ?? 0,
      })),
    };
  }
  async function flushQueue() {
    let sent = 0;
    let items = loadQueue();
    while (items.length > 0) {
      const item = items[0];
      try {
        await putSealed(item.collection, item.id, item.sealed, item.expectedVersion, item.replace === true);
      } catch (error) {
        items[0] = { ...item, attempts: (item.attempts ?? 0) + 1 };
        saveQueue(items);
        return {
          sent,
          remaining: items.length,
          failed: { collection: item.collection, id: item.id, code: error?.code ?? "FLUSH_FAILED", message: error?.message ?? "That queued record could not be sent." },
        };
      }
      sent += 1;
      items = items.slice(1);
      saveQueue(items);
    }
    return { sent, remaining: 0, failed: null };
  }

  function adoptSession(payload) {
    if (payload?.session?.token) setSession(payload.session);
    return payload;
  }

  async function putSealed(collection, id, sealed, expectedVersion, replace = false) {
    const recordId = cleanLabel(id, "record id");
    // An app session or a secret key can replace a record, so those writes
    // go through PUT. A publishable key alone can create only, so its
    // writes stay on POST and the server refuses a repeated id.
    if (replace) {
      const payload = await request(
        "PUT",
        `${collectionPath(collection)}/${encodeURIComponent(recordId)}`,
        {
          sealed,
          ...(expectedVersion === undefined ? {} : { expectedVersion }),
        },
        "record"
      );
      return payload.record;
    }
    const payload = await request(
      "POST",
      collectionPath(collection),
      { id: recordId, sealed },
      "project"
    );
    return payload.record;
  }

  async function put(collection, id, value, putOptions = {}) {
    const recordId =
      id === null || id === undefined
        ? `rec_${hashHex(
            `${collection}:${Date.now()}:${Math.random()}`
          ).slice(0, 24)}`
        : cleanLabel(id, "record id");
    const sealed = await sealedFor(value, putOptions.passphrase);
    const replace = Boolean(session || (secretKey && id !== null && id !== undefined));
    try {
      return await putSealed(collection, recordId, sealed, putOptions.expectedVersion, replace);
    } catch (error) {
      if (putOptions.queueWhenOffline && error?.code === "CLOUD_UNREACHABLE") {
        return enqueueSealed(collection, recordId, sealed, putOptions.expectedVersion, replace);
      }
      throw error;
    }
  }

  const auth = {
    async signUp(...args) {
      const body = credentialsFrom(args, "signUp");
      return adoptSession(
        await request("POST", `${appAuthPath}/signup`, body, "project")
      );
    },
    async signIn(...args) {
      const body = credentialsFrom(args, "signIn");
      return adoptSession(
        await request("POST", `${appAuthPath}/login`, body, "project")
      );
    },
    async signInAnonymously() {
      return adoptSession(
        await request("POST", `${appAuthPath}/anonymous`, {}, "project")
      );
    },
    async upgrade(...args) {
      const body = credentialsFrom(args, "upgrade");
      return adoptSession(
        await request("POST", `${appAuthPath}/upgrade`, body, "session")
      );
    },
    async me() {
      const payload = await request("GET", `${appAuthPath}/me`, undefined, "session");
      return payload?.user ?? payload;
    },
    async signOut() {
      if (!session) return { signedOut: true };
      try {
        await request("POST", `${appAuthPath}/logout`, {}, "session");
      } finally {
        session = null;
      }
      return { signedOut: true };
    },
    async resetPassword(...args) {
      const [first, second] = args;
      const token =
        typeof first === "object" && first !== null ? first.token : first;
      const password =
        typeof first === "object" && first !== null ? first.password : second;
      if (typeof token !== "string" || !token) {
        throw new RizzbaseBrowserError(
          "resetPassword needs the reset token.",
          "INVALID_ARGUMENT"
        );
      }
      if (typeof password !== "string" || !password) {
        throw new RizzbaseBrowserError(
          "resetPassword needs a new password.",
          "INVALID_ARGUMENT"
        );
      }
      return request(
        "POST",
        `${appAuthPath}/password-reset`,
        { token, password },
        "project"
      );
    },
  };

  async function importRecords(importOptions = {}) {
    const {
      source = "generic",
      data,
      collectionMap = {},
      passphrase: importPassphrase,
      onProgress,
    } = importOptions;
    if (data === undefined || data === null) {
      throw new RizzbaseBrowserError(
        "importRecords needs the export in data.",
        "INVALID_ARGUMENT"
      );
    }
    const plan = planMigration(data, source);
    const total = plan.totals.records;
    let completed = 0;
    let imported = 0;
    const failures = [];
    for (const entry of plan.collections) {
      const target = cleanLabel(
        collectionMap[entry.sourceCollection] ??
          collectionMap[entry.collection] ??
          entry.collection,
        "collection"
      );
      for (const record of entry.records) {
        try {
          await put(target, record.id, record.data, {
            passphrase: importPassphrase,
          });
          imported += 1;
        } catch (error) {
          failures.push({
            collection: target,
            sourceCollection: entry.sourceCollection,
            id: record.id,
            externalId: record.externalId,
            code: error?.code ?? "IMPORT_FAILED",
            message: error?.message ?? "That record could not be imported.",
          });
        }
        completed += 1;
        if (typeof onProgress === "function") {
          try {
            onProgress({
              completed,
              total,
              imported,
              failed: failures.length,
              collection: target,
              id: record.id,
            });
          } catch {
            // A progress listener must never stop an import.
          }
        }
      }
    }
    return {
      source: plan.source,
      total,
      imported,
      failed: failures.length,
      failures,
      users: plan.users,
      warnings: plan.warnings,
    };
  }

  async function importAppUsers(sourceOrOptions, maybeUsers) {
    if (!secretKey) {
      throw new RizzbaseBrowserError(
        "Importing app users needs a secret key on a server. A publishable key and an app session cannot do it.",
        "SECRET_KEY_REQUIRED"
      );
    }
    let source = "generic";
    let rawUsers = maybeUsers;
    if (
      sourceOrOptions &&
      typeof sourceOrOptions === "object" &&
      !Array.isArray(sourceOrOptions)
    ) {
      source = sourceOrOptions.source ?? "generic";
      rawUsers = sourceOrOptions.users ?? sourceOrOptions.data;
    } else if (typeof sourceOrOptions === "string") {
      source = sourceOrOptions;
    }
    if (rawUsers === undefined || rawUsers === null) {
      throw new RizzbaseBrowserError(
        "importAppUsers needs the exported users.",
        "INVALID_ARGUMENT"
      );
    }
    let users;
    if (
      Array.isArray(rawUsers) &&
      rawUsers.every(
        (user) => user && typeof user.email === "string" && !looksLikeAuthUser(user)
      )
    ) {
      const warnings = new Set();
      users = [];
      addUsers(rawUsers, users, warnings);
    } else {
      users = parseMigrationExport(rawUsers, source).users;
      if (users.length === 0 && Array.isArray(rawUsers)) {
        const warnings = new Set();
        users = [];
        addUsers(rawUsers, users, warnings);
      }
    }
    // Only the email and the external id travel. Password material was
    // dropped during parsing and every imported user resets a password.
    const body = {
      source: normalizeSource(source),
      users: users.map((user) => ({
        email: user.email,
        externalId: user.externalId ?? null,
        passwordResetRequired: true,
      })),
    };
    const payload = await request(
      "POST",
      `${projectPath}/app-users/import`,
      body,
      "project"
    );
    return { ...(payload ?? {}), sent: body.users.length };
  }

  return {
    auth,
    setSession,
    getSession() {
      return session ? { ...session } : null;
    },
    put,
    enqueuePut,
    queueStatus,
    flushQueue,
    async get(collection, id, getOptions = {}) {
      const recordId = cleanLabel(id, "record id");
      const payload = await request(
        "GET",
        `${collectionPath(collection)}/${encodeURIComponent(recordId)}`,
        undefined,
        "record"
      );
      return {
        ...payload.record,
        value: await unsealRecord(
          payload.record.sealed,
          getOptions.passphrase ?? passphrase
        ),
      };
    },
    async list(collection, listOptions = {}) {
      const limit = listOptions.limit ?? 100;
      const payload = await request(
        "GET",
        `${collectionPath(collection)}?limit=${encodeURIComponent(limit)}`,
        undefined,
        "record"
      );
      const records = [];
      for (const record of payload.records) {
        records.push({
          ...record,
          value: await unsealRecord(
            record.sealed,
            listOptions.passphrase ?? passphrase
          ),
        });
      }
      return records;
    },
    async delete(collection, id) {
      const recordId = cleanLabel(id, "record id");
      const payload = await request(
        "DELETE",
        `${collectionPath(collection)}/${encodeURIComponent(recordId)}`,
        undefined,
        "record"
      );
      return payload.record;
    },
    importRecords,
    importAppUsers,
  };
}
