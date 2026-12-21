// Rizzbase Cloud billing proof.
//
// Reads billing state only:
//   GET /billing/status
//   GET /billing/proof
// It prints the billing mode, the ready flag, every readiness check and
// the next step, then asserts that no charge was made. This script only
// ever sends GET requests. It never calls checkout, so running it can
// never start a charge, a subscription or a pass.
//
// Usage:
//   RIZZBASE_API_KEY=... RIZZBASE_PROJECT_ID=... node proof-billing.mjs
//   SMOKE_BASE_URL=https://api.rizzbase.tech RIZZBASE_API_KEY=... \
//     RIZZBASE_PROJECT_ID=... node proof-billing.mjs
//
// SMOKE_BASE_URL defaults to the wrangler dev address. The API key never
// prints, and server text is scrubbed of it before printing as a second
// line of defence. Exit codes: 0 billing ready and no charge made,
// 1 proof failed or billing not ready, 2 bad local setup.

const BASE_RAW = process.env.SMOKE_BASE_URL ?? "http://127.0.0.1:8787";
const API_KEY = process.env.RIZZBASE_API_KEY ?? "";
const PROJECT_ID = process.env.RIZZBASE_PROJECT_ID ?? "";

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

class ProofError extends Error {}

// Server text prints only after the API key is scrubbed out, newlines
// are flattened and the length is capped.
function safeText(value, fallback = "unknown") {
  if (typeof value !== "string" || !value.trim()) return fallback;
  return value
    .split(API_KEY)
    .join("[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

async function get(path) {
  let response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method: "GET",
      headers: { "X-Api-Key": API_KEY },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    const reason =
      error?.name === "TimeoutError" || error?.name === "AbortError"
        ? "timed out after 10 seconds"
        : "could not be reached";
    throw new ProofError(`GET ${path} ${reason}. Is the Worker running at SMOKE_BASE_URL?`);
  }
  const text = await response.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // A non JSON answer fails below with its status only.
  }
  if (response.status !== 200) {
    const code = parsed?.error?.code ?? "none";
    throw new ProofError(
      `GET ${path} answered status ${response.status}, error code ${code}. Expected 200.`
    );
  }
  if (!parsed || typeof parsed !== "object") {
    throw new ProofError(`GET ${path} answered 200 without a JSON object.`);
  }
  console.log(`PASS  GET ${path} answered 200`);
  return parsed;
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
}

function firstBoolean(...values) {
  for (const value of values) {
    if (typeof value === "boolean") return value;
  }
  return null;
}

// Checks may arrive as a list of objects or as a name to value map.
// Both shapes print one line per check. A check counts as failed only
// when it says so plainly, through a false ok style field or a failed
// style status word.
function normaliseChecks(raw) {
  if (Array.isArray(raw)) {
    return raw.map((check, index) => {
      if (check && typeof check === "object") {
        const name = firstString(check.name, check.id, check.label, check.key);
        const ok = firstBoolean(check.ok, check.passed, check.ready, check.pass);
        const status = firstString(check.status, check.state);
        const detail = firstString(check.detail, check.message, check.nextStep);
        return { name: name ?? `check ${index + 1}`, ok, status, detail };
      }
      return { name: `check ${index + 1}`, ok: null, status: null, detail: null };
    });
  }
  if (raw && typeof raw === "object") {
    return Object.entries(raw).map(([name, value]) => {
      if (value && typeof value === "object") {
        return {
          name,
          ok: firstBoolean(value.ok, value.passed, value.ready, value.pass),
          status: firstString(value.status, value.state),
          detail: firstString(value.detail, value.message, value.nextStep),
        };
      }
      return {
        name,
        ok: typeof value === "boolean" ? value : null,
        status: typeof value === "string" ? value : null,
        detail: null,
      };
    });
  }
  return null;
}

function checkFailed(check) {
  if (check.ok === false) return true;
  return /^(fail|failed|error|missing|not_ready|blocked)$/i.test(
    (check.status ?? "").trim()
  );
}

function checkPassed(check) {
  if (check.ok === true) return true;
  return /^(pass|passed|ok|ready|done|configured)$/i.test(
    (check.status ?? "").trim()
  );
}

async function main() {
  const status = await get("/billing/status");
  const proof = await get("/billing/proof");
  const proofBody =
    proof.proof && typeof proof.proof === "object" ? proof.proof : proof;

  const plan = firstString(status.plan, proofBody.plan);
  if (plan) console.log(`INFO  plan: ${safeText(plan)}`);

  const mode = firstString(
    proofBody.mode,
    proofBody.billingMode,
    proofBody.providerMode,
    status.mode
  );
  if (!mode) {
    throw new ProofError("GET /billing/proof answered without a billing mode.");
  }
  console.log(`INFO  mode: ${safeText(mode)}`);

  const ready = firstBoolean(
    proofBody.ready,
    proofBody.isReady,
    proofBody.checkoutReady,
    proofBody.billingReady
  );
  if (ready === null) {
    throw new ProofError("GET /billing/proof answered without a ready flag.");
  }
  console.log(`INFO  ready: ${ready}`);

  const checks = normaliseChecks(proofBody.checks);
  if (!checks || checks.length === 0) {
    throw new ProofError("GET /billing/proof answered without readiness checks.");
  }
  let failedChecks = 0;
  for (const check of checks) {
    const label = safeText(check.name, "unnamed check");
    const detail = check.detail ? ` — ${safeText(check.detail)}` : "";
    if (checkFailed(check)) {
      failedChecks += 1;
      console.log(`FAIL  check ${label}${detail}`);
    } else if (checkPassed(check)) {
      console.log(`PASS  check ${label}${detail}`);
    } else {
      const state = check.status ? `: ${safeText(check.status)}` : "";
      console.log(`INFO  check ${label}${state}${detail}`);
    }
  }

  const nextStep = firstString(
    proofBody.nextStep,
    proofBody.next_step,
    proofBody.nextAction
  );
  console.log(`INFO  nextStep: ${nextStep ? safeText(nextStep) : "none"}`);

  // No charge assertion, in two parts. First, this script sent GET
  // requests only and never called checkout, so it started nothing.
  // Second, any charge field the proof does state must say false, and
  // neither answer may carry a checkout link or id.
  const chargeFlags = [
    proof.chargeMade,
    proofBody.chargeMade,
    proofBody.charged,
    proofBody.checkoutCreated,
    proofBody.paymentCreated,
    status.chargeMade,
  ].filter((value) => typeof value === "boolean");
  const checkoutFields = [
    proof.checkoutUrl,
    proof.checkoutId,
    proofBody.checkoutUrl,
    proofBody.checkoutId,
    status.checkoutUrl,
    status.checkoutId,
  ].filter((value) => value !== undefined && value !== null);
  if (chargeFlags.some((value) => value === true) || checkoutFields.length > 0) {
    throw new ProofError(
      "billing proof reports a charge or a checkout. This script made no such call, so treat that state as preexisting and investigate before trusting the proof."
    );
  }
  console.log(
    "PASS  no charge made: only GET /billing/status and GET /billing/proof were called, checkout was never called"
  );

  if (!ready || failedChecks > 0) {
    throw new ProofError(
      `billing is not ready (ready: ${ready}, failed checks: ${failedChecks}). Next step: ${nextStep ? safeText(nextStep) : "none stated by the server"}.`
    );
  }
  console.log("PASS  billing ready with every stated check passing");
}

try {
  await main();
  console.log("\nBilling proof passed. No charge was made and no secrets were printed.");
  process.exitCode = 0;
} catch (error) {
  console.error(
    `FAIL  ${error instanceof ProofError ? error.message : "unexpected proof failure."}`
  );
  process.exitCode = 1;
}
