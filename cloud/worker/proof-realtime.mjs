// Rizzbase Cloud realtime proof.
//
// Proves the live path end to end against a running Worker:
//   1. POST /projects/:id/live-ticket mints a one time live ticket.
//   2. A WebSocket opens on /projects/:id/live?ticket= with that ticket.
//   3. One sealed record lands in the proof_records collection.
//   4. A change notice carrying that record id arrives on the socket
//      within 10 seconds.
//   5. GET /projects/:id/changes?since=0 carries the same event.
//
// Usage:
//   RIZZBASE_API_KEY=... RIZZBASE_PROJECT_ID=... node proof-realtime.mjs
//   SMOKE_BASE_URL=https://api.rizzbase.tech RIZZBASE_API_KEY=... \
//     RIZZBASE_PROJECT_ID=... node proof-realtime.mjs
//
// SMOKE_BASE_URL defaults to the wrangler dev address. The API key and
// the live ticket never print. Failure details carry only HTTP status
// codes, server error codes and static labels, never response bodies.
// Exit codes: 0 proof passed, 1 proof failed, 2 bad local setup.

const BASE_RAW = process.env.SMOKE_BASE_URL ?? "http://127.0.0.1:8787";
const API_KEY = process.env.RIZZBASE_API_KEY ?? "";
const PROJECT_ID = process.env.RIZZBASE_PROJECT_ID ?? "";
const NOTICE_TIMEOUT_MS = 10_000;

function failSetup(message) {
  console.error(`FAIL  ${message}`);
  process.exit(2);
}

const missing = [];
if (!API_KEY.trim()) missing.push("RIZZBASE_API_KEY");
if (!PROJECT_ID.trim()) missing.push("RIZZBASE_PROJECT_ID");
if (missing.length > 0) {
  failSetup(
    `missing required environment variable${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. Set ${missing.join(" and ")} and run again.`
  );
}

let base;
try {
  base = new URL(BASE_RAW);
} catch {
  failSetup("SMOKE_BASE_URL is not a valid URL. Set it to the Worker base URL, for example http://127.0.0.1:8787.");
}
if (base.protocol !== "http:" && base.protocol !== "https:") {
  failSetup("SMOKE_BASE_URL must start with http:// or https://.");
}
if (base.username || base.password) {
  failSetup("SMOKE_BASE_URL must not carry credentials. Pass the key through RIZZBASE_API_KEY instead.");
}
const BASE = BASE_RAW.replace(/\/+$/, "");
const projectPath = `/projects/${encodeURIComponent(PROJECT_ID.trim())}`;

if (typeof WebSocket !== "function") {
  failSetup("this Node runtime has no global WebSocket. Use Node 22 or newer.");
}

class ProofError extends Error {}

function pass(label) {
  console.log(`PASS  ${label}`);
}

async function call(method, path, body) {
  let response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        "X-Api-Key": API_KEY,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(NOTICE_TIMEOUT_MS),
    });
  } catch (error) {
    const reason =
      error?.name === "TimeoutError" || error?.name === "AbortError"
        ? "timed out after 10 seconds"
        : "could not be reached";
    throw new ProofError(`${method} ${path} ${reason}. Is the Worker running at SMOKE_BASE_URL?`);
  }
  const text = await response.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // A non JSON answer fails the shape checks below with its status only.
  }
  return { status: response.status, body: parsed };
}

function expectOk(label, result, accepted = [200]) {
  if (!accepted.includes(result.status)) {
    const code = result.body?.error?.code ?? "none";
    throw new ProofError(
      `${label} answered status ${result.status}, error code ${code}. Expected ${accepted.join(" or ")}.`
    );
  }
  pass(`${label} answered ${result.status}`);
}

// The ticket field name is read tolerantly so a wrapper object still
// proves. The value itself is never printed or put in an error message.
function readTicket(body) {
  const candidates = [
    body?.ticket,
    body?.liveTicket?.ticket,
    body?.liveTicket,
    body?.token,
    body?.live_ticket,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate;
  }
  return null;
}

// Dummy sealed envelope in the exact shape keys.ts cleanSealedEnvelope
// accepts: version 1, AES 256 GCM, PBKDF2 SHA 256, base64 salt, iv and
// ciphertext. The bytes are fixed filler, not real ciphertext, and the
// record holds no user content. It exists only to trip the change feed.
function dummySealedEnvelope() {
  const b64 = (bytes) => Buffer.from(bytes).toString("base64");
  return JSON.stringify({
    v: 1,
    alg: "AES-256-GCM",
    kdf: "PBKDF2-SHA-256",
    iterations: 100_000,
    salt: b64(new Uint8Array(16).fill(7)),
    iv: b64(new Uint8Array(12).fill(11)),
    ciphertext: b64(new Uint8Array(48).fill(13)),
  });
}

// A notice matches when any nested object names our record id under a
// record id field. Presence frames and other records never match.
function noticeNamesRecord(value, recordId, depth = 0) {
  if (!value || typeof value !== "object" || depth > 4) return false;
  if (value.recordId === recordId || value.record_id === recordId) return true;
  return Object.values(value).some((child) =>
    noticeNamesRecord(child, recordId, depth + 1)
  );
}

function openSocket(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const timer = setTimeout(() => {
      try {
        socket.close();
      } catch {
        // Already closing. The timeout error below is the real result.
      }
      reject(new ProofError("WebSocket did not open within 10 seconds."));
    }, NOTICE_TIMEOUT_MS);
    socket.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolve(socket);
      },
      { once: true }
    );
    socket.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        reject(
          new ProofError(
            "WebSocket refused to open. The live ticket may be expired, already used, or live notices may not be bound on this deploy."
          )
        );
      },
      { once: true }
    );
  });
}

async function main() {
  const ticketResult = await call("POST", `${projectPath}/live-ticket`, {});
  expectOk("POST live ticket", ticketResult, [200, 201]);
  const ticket = readTicket(ticketResult.body);
  if (!ticket) {
    throw new ProofError("POST live ticket answered without a ticket string.");
  }
  pass("live ticket received (value not printed)");

  const wsBase = BASE.replace(/^http/, "ws");
  const socket = await openSocket(
    `${wsBase}${projectPath}/live?ticket=${encodeURIComponent(ticket)}`
  );
  pass("WebSocket open on the live route");

  try {
    const recordId = `proof-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;

    // Listen before writing, so a fast notice can never race past us.
    const noticePromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new ProofError(
            "no change notice for the proof record arrived within 10 seconds."
          )
        );
      }, NOTICE_TIMEOUT_MS);
      socket.addEventListener("message", (event) => {
        let parsed = null;
        try {
          parsed = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (noticeNamesRecord(parsed, recordId)) {
          clearTimeout(timer);
          resolve(parsed);
        }
      });
      socket.addEventListener(
        "close",
        () => {
          clearTimeout(timer);
          reject(new ProofError("WebSocket closed before the change notice arrived."));
        },
        { once: true }
      );
    });
    // The write below may fail first. Keep the notice rejection handled
    // until it is awaited so Node never reports it as unhandled.
    noticePromise.catch(() => {});

    const created = await call(
      "POST",
      `${projectPath}/collections/proof_records/records`,
      { id: recordId, sealed: dummySealedEnvelope() }
    );
    expectOk("POST sealed proof record", created, [200, 201]);
    const returnedId = created.body?.record?.id ?? created.body?.id ?? null;
    if (returnedId !== null && returnedId !== recordId) {
      throw new ProofError("POST sealed proof record returned a different record id.");
    }
    pass(`sealed proof record stored as ${recordId}`);

    await noticePromise;
    pass("change notice with the proof record id arrived on the socket");

    // The feed pages forward from since 0. Follow nextSince until the
    // event shows or the feed runs dry, so a busy project still proves.
    let since = 0;
    let found = null;
    for (let page = 0; page < 50 && !found; page += 1) {
      const changes = await call("GET", `${projectPath}/changes?since=${since}`);
      expectOk(`GET changes since ${since}`, changes, [200]);
      const events = Array.isArray(changes.body?.events) ? changes.body.events : null;
      if (!events) {
        throw new ProofError("GET changes answered without an events list.");
      }
      found =
        events.find(
          (event) =>
            event &&
            (event.recordId === recordId || event.record_id === recordId) &&
            (event.collection === undefined ||
              event.collection === null ||
              event.collection === "proof_records")
        ) ?? null;
      const nextSince = changes.body?.nextSince;
      if (
        found ||
        events.length === 0 ||
        typeof nextSince !== "number" ||
        nextSince <= since
      ) {
        break;
      }
      since = nextSince;
    }
    if (!found) {
      throw new ProofError("GET changes since 0 never carried the proof record event.");
    }
    pass("changes feed since 0 carries the proof record event");
  } finally {
    try {
      socket.close();
    } catch {
      // The proof result stands either way.
    }
  }
}

try {
  await main();
  console.log("\nRealtime proof passed. No secrets were printed.");
  process.exitCode = 0;
} catch (error) {
  console.error(
    `FAIL  ${error instanceof ProofError ? error.message : "unexpected proof failure."}`
  );
  process.exitCode = 1;
}
