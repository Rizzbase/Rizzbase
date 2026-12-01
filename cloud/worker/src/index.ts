// Rizzbase Mini Cloud API
//
// A thin gate in front of R2 and D1. Project files pass through as the same
// encrypted bytes the SDK wrote, so this Worker never sees plain data.

export interface Env {
  PROJECTS: R2Bucket;
  DB: D1Database;
  ENVIRONMENT: string;
}

interface AuthContext {
  userId: string;
  keyId: string;
}

type Handler = (
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
) => Promise<Response>;

interface Route {
  method: string;
  segments: string[];
  requiresAuth: boolean;
  handler: Handler;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function jsonError(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

function notImplemented(step: string): Response {
  return jsonError(501, "NOT_IMPLEMENTED", `Lands in week two: ${step}`);
}

// --- Auth -----------------------------------------------------------------
// The caller sends a plain API key. Only its SHA 256 hash is stored in D1,
// so a database leak never hands out a working key.

async function hashApiKey(rawKey: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(rawKey)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function authenticate(
  request: Request,
  env: Env
): Promise<AuthContext | Response> {
  const rawKey = request.headers.get("X-Api-Key");
  if (!rawKey) {
    return jsonError(
      401,
      "MISSING_API_KEY",
      "Send your API key in the X-Api-Key header."
    );
  }

  const keyHash = await hashApiKey(rawKey);
  const row = await env.DB.prepare(
    "SELECT id, user_id FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL"
  )
    .bind(keyHash)
    .first<{ id: string; user_id: string }>();

  if (!row) {
    return jsonError(401, "INVALID_API_KEY", "That API key is not active.");
  }

  await env.DB.prepare(
    "UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?"
  )
    .bind(row.id)
    .run();

  return { userId: row.user_id, keyId: row.id };
}

// --- Routes ---------------------------------------------------------------

async function health(): Promise<Response> {
  return json({
    ok: true,
    service: "rizzbase-cloud-api",
    time: new Date().toISOString(),
  });
}

async function createProject(): Promise<Response> {
  return notImplemented(
    "create the project row in D1 and answer with the new project id and version 1"
  );
}

async function listProjects(): Promise<Response> {
  return notImplemented(
    "read the caller projects from D1 and return them as JSON"
  );
}

async function downloadProjectFile(): Promise<Response> {
  return notImplemented(
    "check ownership in D1, then stream the project object out of R2 with its version header"
  );
}

async function uploadProjectFile(): Promise<Response> {
  return notImplemented(
    "enforce the X-Expected-Version precondition, write the object to R2, and bump the version in D1"
  );
}

async function createApiKey(): Promise<Response> {
  return notImplemented(
    "mint a key, store only its SHA 256 hash in D1, and return the plain key once"
  );
}

async function revokeApiKey(): Promise<Response> {
  return notImplemented("stamp revoked_at on the key row in D1");
}

const routes: Route[] = [
  { method: "GET", segments: ["health"], requiresAuth: false, handler: health },
  { method: "POST", segments: ["projects"], requiresAuth: true, handler: createProject },
  { method: "GET", segments: ["projects"], requiresAuth: true, handler: listProjects },
  { method: "GET", segments: ["projects", ":id", "file"], requiresAuth: true, handler: downloadProjectFile },
  { method: "PUT", segments: ["projects", ":id", "file"], requiresAuth: true, handler: uploadProjectFile },
  { method: "POST", segments: ["keys"], requiresAuth: true, handler: createApiKey },
  { method: "DELETE", segments: ["keys", ":id"], requiresAuth: true, handler: revokeApiKey },
];

function matchSegments(
  pattern: string[],
  actual: string[]
): Record<string, string> | null {
  if (pattern.length !== actual.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < pattern.length; i++) {
    const part = pattern[i];
    if (part.startsWith(":")) {
      params[part.slice(1)] = decodeURIComponent(actual[i]);
    } else if (part !== actual[i]) {
      return null;
    }
  }
  return params;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const segments = url.pathname.split("/").filter(Boolean);

    for (const route of routes) {
      if (route.method !== request.method) continue;
      const params = matchSegments(route.segments, segments);
      if (!params) continue;

      let auth: AuthContext | null = null;
      if (route.requiresAuth) {
        const result = await authenticate(request, env);
        if (result instanceof Response) return result;
        auth = result;
      }
      return route.handler(request, env, params, auth);
    }

    return jsonError(404, "NOT_FOUND", "No route matches that path.");
  },
};
