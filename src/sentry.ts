// Minimal Sentry error reporting for the Rizzbase website and cloud
// dashboard. Allowlist only: scrubbed error, scrubbed stack, sanitized
// route and release. No user identity, headers, cookies, query strings,
// form values, request bodies, breadcrumbs, tracing or session replay.
// Studio mode never initializes this client.

interface ParsedDsn {
  publicKey: string;
  projectId: string;
  envelopeUrl: string;
}

export interface WebsiteSentryResult {
  configured: boolean;
  ok: boolean;
  status: number | null;
  eventId: string | null;
}

const CLIENT_NAME = "rizzbase-website-sentry";
const CLIENT_VERSION = "1.0.0";
const seen = new Map<string, number>();
let sentThisMinute = 0;
let minuteStartedAt = 0;
let initialized = false;

function parseDsn(dsn: string | undefined): ParsedDsn | null {
  if (!dsn) return null;
  try {
    const url = new URL(dsn);
    const projectId = url.pathname.split("/").filter(Boolean).at(-1) ?? "";
    if (
      url.protocol !== "https:" ||
      !/^[a-f0-9]{16,}$/i.test(url.username) ||
      !/^\d+$/.test(projectId) ||
      !(url.hostname === "sentry.io" || url.hostname.endsWith(".sentry.io"))
    ) {
      return null;
    }
    return {
      publicKey: url.username,
      projectId,
      envelopeUrl: `https://${url.hostname}/api/${projectId}/envelope/`,
    };
  } catch {
    return null;
  }
}

export function scrubWebsiteSentryText(value: unknown): string {
  let text = (value instanceof Error ? value.message : String(value ?? "")).slice(0, 2000);
  text = text
    .replace(/[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,24}/gi, "[email]")
    .replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
      try {
        const url = new URL(match);
        return `${url.origin}${sanitizeWebsitePath(url.pathname)}`;
      } catch {
        return "[url]";
      }
    })
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [filtered]")
    .replace(/\bBasic\s+[A-Za-z0-9+/=]+/gi, "Basic [filtered]")
    .replace(
      /\b(password|passwd|pwd|token|secret|api[_-]?key|authorization|cookie|session|jwt|credential)s?\b\s*[:=]\s*[^\s,;]+/gi,
      "$1=[filtered]"
    )
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[jwt]")
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi,
      "[id]"
    )
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[filtered]");
  return text.slice(0, 500) || "Unknown error";
}

export function sanitizeWebsitePath(path: string): string {
  const clean = path.split(/[?#]/, 1)[0] || "/";
  const segments = clean.split("/").filter(Boolean).map((segment) => {
    let decoded = segment;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      // Keep the raw segment; scrubbing below still applies.
    }
    if (
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(decoded) ||
      /^[A-Za-z0-9_-]{24,}$/.test(decoded) ||
      /^\d+$/.test(decoded)
    ) {
      return ":id";
    }
    return scrubWebsiteSentryText(decoded).replace(/[^A-Za-z0-9._~:@-]/g, "-");
  });
  return `/${segments.join("/")}`.slice(0, 300);
}

function stackFrames(error: unknown): Array<Record<string, unknown>> {
  const stack = error instanceof Error ? error.stack ?? "" : "";
  const frames: Array<Record<string, unknown>> = [];
  for (const line of stack.split("\n").slice(1, 31)) {
    const match =
      line.match(/^\s*at\s+(?:(.+?)\s+\()?(.+?):(\d+):(\d+)\)?\s*$/) ||
      line.match(/^\s*(.*?)@(.+?):(\d+):(\d+)\s*$/);
    if (!match) continue;
    const filename = scrubWebsiteSentryText(match[2]).split(/[?#]/, 1)[0];
    frames.push({
      function: scrubWebsiteSentryText(match[1] || "anonymous").slice(0, 160),
      filename: filename.slice(0, 300),
      lineno: Number(match[3]),
      colno: Number(match[4]),
      in_app: filename.includes("rizzbase.tech") || filename.startsWith("/assets/"),
    });
  }
  return frames.reverse();
}

function rateLimited(fingerprint: string): boolean {
  const now = Date.now();
  if (now - minuteStartedAt >= 60_000) {
    minuteStartedAt = now;
    sentThisMinute = 0;
  }
  const last = seen.get(fingerprint) ?? 0;
  if (now - last < 60_000 || sentThisMinute >= 10) return true;
  seen.set(fingerprint, now);
  sentThisMinute += 1;
  if (seen.size > 100) {
    for (const [key, at] of seen) {
      if (now - at >= 60_000) seen.delete(key);
    }
  }
  return false;
}

export function isOpaqueScriptErrorMessage(value: unknown): boolean {
  const message = (value instanceof Error ? value.message : String(value ?? ""))
    .trim()
    .toLowerCase()
    .replace(/^uncaught\s+/, "");
  return message === "script error" || message === "script error.";
}

export async function captureWebsiteError(
  error: unknown,
  source = "window"
): Promise<WebsiteSentryResult> {
  // Browsers replace cross origin failures with an opaque Script error
  // carrying no usable stack. Some attach an error object, some surface
  // it through React or a rejected promise, so drop it at capture time
  // for every source instead of only in the window error listener.
  if (isOpaqueScriptErrorMessage(error)) {
    return { configured: true, ok: false, status: null, eventId: null };
  }
  const dsn = import.meta.env.VITE_SENTRY_DSN;
  const parsed = parseDsn(dsn);
  if (!parsed || import.meta.env.MODE === "studio") {
    return { configured: false, ok: false, status: null, eventId: null };
  }

  const route = sanitizeWebsitePath(window.location.pathname);
  const type = error instanceof Error && error.name ? error.name : "Error";
  const fingerprint = `${route}|${type}|${scrubWebsiteSentryText(error)}`;
  if (rateLimited(fingerprint)) {
    return { configured: true, ok: false, status: null, eventId: null };
  }

  const eventId = crypto.randomUUID().replaceAll("-", "");
  const release =
    import.meta.env.VITE_SENTRY_RELEASE ||
    import.meta.env.VITE_VERCEL_GIT_COMMIT_SHA;
  const event = {
    event_id: eventId,
    timestamp: new Date().toISOString(),
    platform: "javascript",
    level: "error",
    environment: import.meta.env.MODE,
    ...(release ? { release: scrubWebsiteSentryText(release).slice(0, 160) } : {}),
    logger: "rizzbase-website",
    transaction: route,
    fingerprint: ["rizzbase-website", route, type],
    tags: {
      service: "rizzbase-website",
      route,
      source: scrubWebsiteSentryText(source).slice(0, 80),
    },
    // Sentry infers IP for JavaScript events when user is omitted.
    // Explicit null stops that inference. No identity is sent.
    user: { ip_address: null },
    contexts: {
      runtime: { name: "browser" },
    },
    request: {
      method: "GET",
      url: `https://www.rizzbase.tech${route}`,
    },
    exception: {
      values: [
        {
          type: scrubWebsiteSentryText(type).slice(0, 120),
          value: scrubWebsiteSentryText(error),
          stacktrace: { frames: stackFrames(error) },
        },
      ],
    },
    sdk: { name: CLIENT_NAME, version: CLIENT_VERSION },
  };
  const payload = JSON.stringify(event);
  const envelope = [
    JSON.stringify({
      event_id: eventId,
      sent_at: new Date().toISOString(),
      dsn,
    }),
    JSON.stringify({
      type: "event",
      length: new TextEncoder().encode(payload).byteLength,
    }),
    payload,
  ].join("\n");

  try {
    const response = await fetch(parsed.envelopeUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth":
          `Sentry sentry_version=7, sentry_client=${CLIENT_NAME}/${CLIENT_VERSION}, ` +
          `sentry_key=${parsed.publicKey}`,
      },
      body: envelope,
      keepalive: true,
      signal: AbortSignal.timeout(3000),
    });
    return { configured: true, ok: response.ok, status: response.status, eventId };
  } catch {
    return { configured: true, ok: false, status: null, eventId };
  }
}

declare global {
  interface Window {
    __rizzbaseSentryTest?: () => Promise<WebsiteSentryResult>;
  }
}

export function isOpaqueCrossOriginScriptError(event: ErrorEvent): boolean {
  if (!isOpaqueScriptErrorMessage(event.message)) return false;
  // An attached error object does not make the event usable when its
  // message is the same opaque text and it carries no stack frames.
  if (event.error && stackFrames(event.error).length > 0) return false;
  if (!event.filename) return true;
  try {
    return new URL(event.filename).origin !== window.location.origin;
  } catch {
    return true;
  }
}

export function initWebsiteSentry(): boolean {
  if (initialized) return true;
  if (
    !import.meta.env.PROD ||
    import.meta.env.MODE === "studio" ||
    !parseDsn(import.meta.env.VITE_SENTRY_DSN)
  ) {
    return false;
  }
  initialized = true;
  window.addEventListener("error", (event) => {
    if (isOpaqueCrossOriginScriptError(event)) return;
    void captureWebsiteError(event.error ?? event.message, "window-error").catch(() => {});
  });
  window.addEventListener("unhandledrejection", (event) => {
    void captureWebsiteError(event.reason, "unhandled-rejection").catch(() => {});
  });
  window.__rizzbaseSentryTest = () =>
    captureWebsiteError(
      new Error("Rizzbase Sentry test error from website"),
      "manual-test"
    );
  return true;
}
