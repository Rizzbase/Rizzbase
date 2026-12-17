// Rizzbase Browser SDK, direct link slice.
//
// A publishable key belongs in browser code and can create sealed records
// from allowed origins. It cannot read records. A secret key belongs on a
// server only; this client refuses to use one when a browser window exists.

const DEFAULT_BASE_URL = "https://api.rizzbase.tech";
const ITERATIONS = 600000;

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

function cleanLabel(value, name) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value)) {
    throw new RizzbaseBrowserError(
      `${name} must be a plain label of letters, digits, dots, underscores or dashes.`,
      "INVALID_ARGUMENT"
    );
  }
  return value;
}

export function createClient(options = {}) {
  const {
    projectId,
    publishableKey,
    secretKey,
    passphrase,
    baseUrl = DEFAULT_BASE_URL,
    fetch: fetchImpl = globalThis.fetch,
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

  async function request(method, path, body) {
    let response;
    try {
      response = await fetchImpl(`${root}${path}`, {
        method,
        headers: {
          "X-Api-Key": key,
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

  function collectionPath(collection) {
    return `/projects/${encodeURIComponent(projectId)}/collections/${encodeURIComponent(cleanLabel(collection, "collection"))}/records`;
  }

  async function sealedFor(value, explicitPassphrase) {
    return sealRecord(value, explicitPassphrase ?? passphrase);
  }

  return {
    async put(collection, id, value, putOptions = {}) {
      const recordId = id === null || id === undefined ? undefined : cleanLabel(id, "record id");
      const sealed = await sealedFor(value, putOptions.passphrase);
      if (secretKey && recordId) {
        const payload = await request(
          "PUT",
          `${collectionPath(collection)}/${encodeURIComponent(recordId)}`,
          {
            sealed,
            ...(putOptions.expectedVersion === undefined
              ? {}
              : { expectedVersion: putOptions.expectedVersion }),
          }
        );
        return payload.record;
      }
      const payload = await request("POST", collectionPath(collection), {
        ...(recordId ? { id: recordId } : {}),
        sealed,
      });
      return payload.record;
    },

    async get(collection, id, getOptions = {}) {
      const recordId = cleanLabel(id, "record id");
      const payload = await request(
        "GET",
        `${collectionPath(collection)}/${encodeURIComponent(recordId)}`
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
        `${collectionPath(collection)}?limit=${encodeURIComponent(limit)}`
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
        `${collectionPath(collection)}/${encodeURIComponent(recordId)}`
      );
      return payload.record;
    },
  };
}
