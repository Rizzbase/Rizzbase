// Minimal Sentry error reporting for Rizzbase Cloud API.
//
// This is deliberately an allowlist client. It sends the error type, a
// scrubbed message, scrubbed stack frames, the route pattern, method and
// status. It never sends headers, cookies, query strings, request or
// response bodies, user identity, breadcrumbs, database payloads or keys.
// The local engine and Studio do not use this file.

export interface SentryConfig {
  dsn?: string;
  environment?: string;
  release?: string;
}

export interface SentryContext {
  route?: string;
  method?: string;
  status?: number;
  source?: string;
}

export interface SentryCaptureResult {
  configured: boolean;
  ok: boolean;
  status: number | null;
  eventId: string | null;
}

interface ParsedDsn {
  publicKey: string;
  host: string;
  projectId: string;
  envelopeUrl: string;
}

const CLIENT_NAME = "rizzbase-cloud-sentry";
const CLIENT_VERSION = "1.0.0";

export function parseSentryDsn(dsn: string | undefined): ParsedDsn | null {
  if (!dsn) return null;
  try {
    const url = new URL(dsn);
    const projectId = url.pathname.split("/").filter(Boolean).at(-1) ?? "";
    if (
      url.protocol !== "https:" ||
      !url.username ||
      !/^[a-f0-9]{16,}$/i.test(url.username) ||
      !/^\d+$/.test(projectId) ||
      !(url.hostname === "sentry.io" || url.hostname.endsWith(".sentry.io"))
    ) {
      return null;
    }
    return {
      publicKey: url.username,
      host: url.hostname,
      projectId,
      envelopeUrl: `https://${url.hostname}/api/${projectId}/envelope/`,
    };
  } catch {
    return null;
  }
}

export function scrubSentryText(value: unknown): string {
  let text = (value instanceof Error ? value.message : String(value ?? "")).slice(0, 2000);
  text = text
    .replace(/[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,24}/gi, "[email]")
    .replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
      try {
        const url = new URL(match);
        return `${url.origin}${sanitizeSentryPath(url.pathname)}`;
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

export function sanitizeSentryPath(path: string): string {
  const clean = path.split(/[?#]/, 1)[0] || "/";
  const segments = clean.split("/").filter(Boolean).map((segment) => {
    const decoded = safeDecode(segment);
    if (
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(decoded) ||
      /^[A-Za-z0-9_-]{24,}$/.test(decoded) ||
      /^\d+$/.test(decoded)
    ) {
      return ":id";
    }
    return scrubSentryText(decoded).replace(/[^A-Za-z0-9._~:@-]/g, "-");
  });
  return `/${segments.join("/")}`.slice(0, 300);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function stackFrames(error: unknown): Array<Record<string, unknown>> {
  const stack = error instanceof Error ? error.stack ?? "" : "";
  const frames: Array<Record<string, unknown>> = [];
  for (const line of stack.split("\n").slice(1, 31)) {
    const match = line.match(/^\s*at\s+(?:(.+?)\s+\()?(.+?):(\d+):(\d+)\)?\s*$/);
    if (!match) continue;
    const filename = scrubSentryText(match[2]).split(/[?#]/, 1)[0];
    frames.push({
      function: scrubSentryText(match[1] || "anonymous").slice(0, 160),
      filename: filename.slice(0, 300),
      lineno: Number(match[3]),
      colno: Number(match[4]),
      in_app: !filename.includes("node_modules"),
    });
  }
  // Sentry expects frames from oldest call to newest call.
  return frames.reverse();
}

function newEventId(): string {
  return crypto.randomUUID().replaceAll("-", "");
}

export function buildSentryEvent(
  error: unknown,
  context: SentryContext = {},
  config: SentryConfig = {},
  eventId = newEventId()
): Record<string, unknown> {
  const route = context.route
    ? sanitizeSentryPath(context.route.startsWith("/") ? context.route : `/${context.route}`)
    : "/unknown";
  const type = error instanceof Error && error.name ? error.name : "Error";
  const tags: Record<string, string> = {
    service: "rizzbase-cloud-api",
    route,
  };
  if (context.method) tags.method = context.method.toUpperCase().slice(0, 12);
  if (context.status) tags.status = String(context.status);
  if (context.source) tags.source = scrubSentryText(context.source).slice(0, 80);

  return {
    event_id: eventId,
    timestamp: new Date().toISOString(),
    platform: "javascript",
    level: "error",
    environment: config.environment || "production",
    ...(config.release ? { release: scrubSentryText(config.release).slice(0, 160) } : {}),
    logger: "rizzbase-cloud-api",
    transaction: `${tags.method ?? "UNKNOWN"} ${route}`,
    fingerprint: ["rizzbase-cloud-api", route, String(context.status ?? type)],
    tags,
    // Sentry infers IP for JavaScript events when user is omitted.
    // Explicit null stops that inference. No identity is sent.
    user: { ip_address: null },
    contexts: {
      runtime: { name: "Cloudflare Workers" },
    },
    request: {
      method: tags.method ?? "UNKNOWN",
      url: `https://api.rizzbase.tech${route}`,
    },
    exception: {
      values: [
        {
          type: scrubSentryText(type).slice(0, 120),
          value: scrubSentryText(error),
          stacktrace: { frames: stackFrames(error) },
        },
      ],
    },
    sdk: { name: CLIENT_NAME, version: CLIENT_VERSION },
  };
}

export async function isExpectedGatedResponse(
  response: Response
): Promise<boolean> {
  if (response.status !== 503) return false;
  try {
    const body = (await response.clone().json()) as {
      error?: { code?: unknown };
    };
    return body?.error?.code === "PASSPORT_GATED";
  } catch {
    return false;
  }
}

export async function captureSentryError(
  config: SentryConfig,
  error: unknown,
  context: SentryContext = {},
  fetchImpl: typeof fetch = fetch
): Promise<SentryCaptureResult> {
  const parsed = parseSentryDsn(config.dsn);
  if (!parsed) {
    return { configured: false, ok: false, status: null, eventId: null };
  }

  const eventId = newEventId();
  const event = buildSentryEvent(error, context, config, eventId);
  const payload = JSON.stringify(event);
  const envelope = [
    JSON.stringify({
      event_id: eventId,
      sent_at: new Date().toISOString(),
      dsn: config.dsn,
    }),
    JSON.stringify({
      type: "event",
      length: new TextEncoder().encode(payload).byteLength,
    }),
    payload,
  ].join("\n");

  try {
    const response = await fetchImpl(parsed.envelopeUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth":
          `Sentry sentry_version=7, sentry_client=${CLIENT_NAME}/${CLIENT_VERSION}, ` +
          `sentry_key=${parsed.publicKey}`,
      },
      body: envelope,
      signal: AbortSignal.timeout(3000),
    });
    return {
      configured: true,
      ok: response.ok,
      status: response.status,
      eventId,
    };
  } catch {
    return { configured: true, ok: false, status: null, eventId };
  }
}
