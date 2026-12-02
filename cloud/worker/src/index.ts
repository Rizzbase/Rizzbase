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

// Version one applies the Free allowance from the SPEC to every account,
// because the schema carries no plan field yet. When plans land, these two
// numbers become a lookup instead of a constant.
const FREE_PROJECT_LIMIT = 3;
const FREE_STORAGE_LIMIT_BYTES = 100 * 1024 * 1024;

interface ProjectRow {
  id: string;
  user_id: string;
  name: string;
  r2_key: string;
  size_bytes: number;
  version: number;
  created_at: string;
  updated_at: string;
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

function projectJson(row: ProjectRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    sizeBytes: row.size_bytes,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function readJsonBody(
  request: Request
): Promise<Record<string, unknown> | null> {
  try {
    const body = (await request.json()) as unknown;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return null;
    }
    return body as Record<string, unknown>;
  } catch {
    return null;
  }
}

function cleanName(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (name.length === 0 || name.length > maxLength) return null;
  return name;
}

async function loadProject(
  env: Env,
  userId: string,
  projectId: string
): Promise<ProjectRow | null> {
  const row = await env.DB.prepare(
    "SELECT id, user_id, name, r2_key, size_bytes, version, created_at, updated_at FROM projects WHERE id = ? AND user_id = ?"
  )
    .bind(projectId, userId)
    .first<ProjectRow>();
  return row ?? null;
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

async function createProject(
  request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const body = await readJsonBody(request);
  const name = body ? cleanName(body.name, 120) : null;
  if (!name) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send a project name of 1 to 120 characters."
    );
  }

  const countRow = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM projects WHERE user_id = ?"
  )
    .bind(userId)
    .first<{ n: number }>();
  if ((countRow?.n ?? 0) >= FREE_PROJECT_LIMIT) {
    return jsonError(
      403,
      "PROJECT_LIMIT_REACHED",
      "This account already holds the most projects its plan allows."
    );
  }

  const id = crypto.randomUUID();
  const fileName = `${id}.rizz`;
  const r2Key = `${userId}/${id}/${fileName}`;

  await env.DB.prepare(
    "INSERT INTO projects (id, user_id, name, r2_key) VALUES (?, ?, ?, ?)"
  )
    .bind(id, userId, name, r2Key)
    .run();

  const row = await loadProject(env, userId, id);
  return json({ project: projectJson(row!) }, 201);
}

async function listProjects(
  _request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const result = await env.DB.prepare(
    "SELECT id, user_id, name, r2_key, size_bytes, version, created_at, updated_at FROM projects WHERE user_id = ? ORDER BY updated_at DESC"
  )
    .bind(userId)
    .all<ProjectRow>();
  return json({ projects: result.results.map(projectJson) });
}

async function downloadProjectFile(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const row = await loadProject(env, userId, params.id);
  if (!row) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }
  if (row.size_bytes === 0) {
    return jsonError(
      404,
      "NOT_FOUND",
      "No file has been pushed for this project yet."
    );
  }

  const object = await env.PROJECTS.get(row.r2_key);
  if (!object) {
    return jsonError(
      404,
      "NOT_FOUND",
      "The project file is missing from storage."
    );
  }

  return new Response(object.body, {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(object.size),
      "X-Project-Version": String(row.version),
    },
  });
}

async function uploadProjectFile(
  request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const row = await loadProject(env, userId, params.id);
  if (!row) {
    return jsonError(404, "NOT_FOUND", "That project does not exist.");
  }

  const expectedHeader = request.headers.get("X-Expected-Version");
  const expected =
    expectedHeader === null ? NaN : Number.parseInt(expectedHeader, 10);
  if (!Number.isInteger(expected) || String(expected) !== expectedHeader?.trim()) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "Send the version you started from in the X-Expected-Version header."
    );
  }
  if (expected !== row.version) {
    return jsonError(
      409,
      "VERSION_CONFLICT",
      "The project changed since you pulled it. Pull the fresh copy and push again."
    );
  }

  // Version one moves whole files, and the Free cap keeps them small, so the
  // bytes are read in one pass. Streaming lands when larger projects do.
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength === 0) {
    return jsonError(
      400,
      "VALIDATION_FAILED",
      "The uploaded file is empty."
    );
  }

  const totalRow = await env.DB.prepare(
    "SELECT COALESCE(SUM(size_bytes), 0) AS total FROM projects WHERE user_id = ?"
  )
    .bind(userId)
    .first<{ total: number }>();
  const projectedTotal =
    (totalRow?.total ?? 0) - row.size_bytes + bytes.byteLength;
  if (projectedTotal > FREE_STORAGE_LIMIT_BYTES) {
    return jsonError(
      403,
      "STORAGE_LIMIT_REACHED",
      "This push would take the account past its storage allowance."
    );
  }

  // Claim the version bump first, guarded by the version just read. If a
  // second writer won the race, this update touches no row and nothing is
  // written to storage, so a stale copy can never overwrite fresh work.
  const claim = await env.DB.prepare(
    "UPDATE projects SET version = version + 1, updated_at = datetime('now') WHERE id = ? AND user_id = ? AND version = ?"
  )
    .bind(row.id, userId, row.version)
    .run();
  if ((claim.meta.changes ?? 0) === 0) {
    return jsonError(
      409,
      "VERSION_CONFLICT",
      "The project changed since you pulled it. Pull the fresh copy and push again."
    );
  }

  await env.PROJECTS.put(row.r2_key, bytes);
  await env.DB.prepare(
    "UPDATE projects SET size_bytes = ? WHERE id = ? AND user_id = ?"
  )
    .bind(bytes.byteLength, row.id, userId)
    .run();

  return json({
    project: {
      id: row.id,
      version: row.version + 1,
      sizeBytes: bytes.byteLength,
    },
  });
}

async function createApiKey(
  request: Request,
  env: Env,
  _params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const body = await readJsonBody(request);
  let name = "Untitled key";
  if (body && body.name !== undefined) {
    const cleaned = cleanName(body.name, 80);
    if (!cleaned) {
      return jsonError(
        400,
        "VALIDATION_FAILED",
        "A key name must be 1 to 80 characters."
      );
    }
    name = cleaned;
  }

  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const plainKey =
    "rzb_" +
    [...rawBytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const keyHash = await hashApiKey(plainKey);
  const id = crypto.randomUUID();

  await env.DB.prepare(
    "INSERT INTO api_keys (id, user_id, key_hash, name) VALUES (?, ?, ?, ?)"
  )
    .bind(id, userId, keyHash, name)
    .run();

  const row = await env.DB.prepare(
    "SELECT created_at FROM api_keys WHERE id = ?"
  )
    .bind(id)
    .first<{ created_at: string }>();

  // The plain key is shown in this response only. It is never stored and can
  // never be shown again.
  return json(
    { key: { id, name, apiKey: plainKey, createdAt: row?.created_at } },
    201
  );
}

async function revokeApiKey(
  _request: Request,
  env: Env,
  params: Record<string, string>,
  auth: AuthContext | null
): Promise<Response> {
  const { userId } = auth!;
  const existing = await env.DB.prepare(
    "SELECT id FROM api_keys WHERE id = ? AND user_id = ?"
  )
    .bind(params.id, userId)
    .first<{ id: string }>();
  if (!existing) {
    return jsonError(404, "NOT_FOUND", "That API key does not exist.");
  }

  await env.DB.prepare(
    "UPDATE api_keys SET revoked_at = datetime('now') WHERE id = ? AND user_id = ? AND revoked_at IS NULL"
  )
    .bind(params.id, userId)
    .run();

  return json({ key: { id: params.id, revoked: true } });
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
