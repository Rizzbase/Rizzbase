import { randomBytes } from "node:crypto";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { RizzbaseError } from "./errors.js";
import type { ErrorCode } from "./errors.js";
import type { CloudKey, CloudMember, CloudObject, CloudPack, CloudProject, CloudRole, CloudSyncResult, CloudSyncWork, CloudUsage, RizzbaseCloudOptions } from "./types.js";

const DEFAULT_CLOUD_URL = "https://api.rizzbase.tech";
// Cloudflare refuses unsigned script signatures at the edge, so the SDK
// always introduces itself properly.
const USER_AGENT = "rizzbase-node/1.3.0";
const SERVER_CODES = new Set<string>([
  "MISSING_API_KEY",
  "INVALID_API_KEY",
  "NOT_FOUND",
  "VERSION_CONFLICT",
  "PROJECT_LIMIT_REACHED",
  "STORAGE_LIMIT_REACHED",
  "VALIDATION_FAILED",
]);

function invalid(message: string): never {
  throw new RizzbaseError(message, "INVALID_ARGUMENT");
}

// Every id that enters a request path is one encoded segment. An id
// such as ../../keys or ../other-project/file, if it ever arrives from
// untrusted input, must stay a single segment and never retarget the
// call to another API route under the caller's key.
function segment(id: string, name: string): string {
  if (typeof id !== "string" || !id.trim()) invalid(`${name} must be a non empty string.`);
  return encodeURIComponent(id);
}

interface RawCloudProject {
  id: string;
  name: string;
  sizeBytes: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

function toCloudProject(raw: RawCloudProject): CloudProject {
  return {
    id: raw.id,
    name: raw.name,
    sizeBytes: raw.sizeBytes,
    version: raw.version,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
}

/**
 * Client for the Mini Cloud API. One client acts for one account, using one
 * API key. Cloud mode moves the encrypted Project file between the local
 * machine and the cloud, nothing more: pull the file down, work on it with
 * the local engine exactly as before, then push it back. The server only
 * ever holds ciphertext, and every push carries the version the writer
 * started from, so a stale copy can never overwrite fresh work.
 */
export class RizzbaseCloud {
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #timeoutMs: number;

  constructor(options: RizzbaseCloudOptions = {}) {
    const apiKey = options.apiKey ?? process.env.RIZZBASE_CLOUD_API_KEY;
    if (!apiKey) {
      throw new RizzbaseError(
        "No cloud API key. Pass apiKey or set the RIZZBASE_CLOUD_API_KEY environment variable.",
        "MISSING_API_KEY",
      );
    }
    const baseUrl = options.baseUrl ?? process.env.RIZZBASE_CLOUD_URL ?? DEFAULT_CLOUD_URL;
    const timeoutMs = options.timeoutMs ?? 60_000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) invalid("timeoutMs must be a positive integer.");
    this.#apiKey = apiKey;
    // Strip trailing slashes with a scan rather than a regular expression:
    // the base URL is caller supplied, and a slash run pattern against a
    // long crafted string backtracks. The scan is linear and matches the
    // old behaviour exactly, including a value of only slashes.
    let baseUrlEnd = baseUrl.length;
    while (baseUrlEnd > 0 && baseUrl[baseUrlEnd - 1] === "/") baseUrlEnd -= 1;
    this.#baseUrl = baseUrl.slice(0, baseUrlEnd);
    this.#timeoutMs = timeoutMs;
  }

  async #request(method: string, path: string, init: { body?: BodyInit; headers?: Record<string, string> } = {}): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(this.#baseUrl + path, {
        method,
        body: init.body,
        headers: { "X-Api-Key": this.#apiKey, "User-Agent": USER_AGENT, ...init.headers },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "TimeoutError";
      throw new RizzbaseError(
        timedOut ? "The cloud did not answer in time." : "The cloud could not be reached.",
        "CLOUD_UNREACHABLE",
        { cause: error },
      );
    }
    if (!response.ok) throw await this.#toError(response);
    return response;
  }

  async #toError(response: Response): Promise<RizzbaseError> {
    let code: ErrorCode = "CLOUD_HTTP_ERROR";
    let message = `The cloud answered with status ${response.status}.`;
    try {
      const payload = (await response.json()) as { error?: { code?: string; message?: string } };
      if (payload.error?.code && SERVER_CODES.has(payload.error.code)) code = payload.error.code as ErrorCode;
      if (payload.error?.message) message = payload.error.message;
    } catch {
      // A non JSON error body keeps the generic code and message.
    }
    return new RizzbaseError(message, code, undefined, { status: response.status });
  }

  async #json<T>(method: string, path: string, init: { body?: BodyInit; headers?: Record<string, string> } = {}): Promise<T> {
    const response = await this.#request(method, path, init);
    return (await response.json()) as T;
  }

  async listProjects(): Promise<CloudProject[]> {
    const payload = await this.#json<{ projects: RawCloudProject[] }>("GET", "/projects");
    return payload.projects.map(toCloudProject);
  }

  async createProject(name: string): Promise<CloudProject> {
    if (typeof name !== "string" || !name.trim()) invalid("A project name must be a non empty string.");
    const payload = await this.#json<{ project: RawCloudProject }>("POST", "/projects", {
      body: JSON.stringify({ name }),
      headers: { "content-type": "application/json" },
    });
    return toCloudProject(payload.project);
  }

  /**
   * Download the encrypted project file to destination and return the
   * version pulled. The write lands through a temp file in the same folder,
   * so a failed pull never truncates a good local copy.
   */
  async pull(projectId: string, destination: string): Promise<number> {
    const response = await this.#request("GET", `/projects/${segment(projectId, "projectId")}/file`);
    const versionHeader = response.headers.get("X-Project-Version");
    if (versionHeader === null) {
      throw new RizzbaseError("The cloud answered without a project version.", "CLOUD_HTTP_ERROR");
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    const target = resolve(destination);
    await mkdir(dirname(target), { recursive: true });
    const temporary = `${target}.${randomBytes(6).toString("hex")}.part`;
    try {
      await writeFile(temporary, bytes);
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
    return Number.parseInt(versionHeader, 10);
  }

  /**
   * Upload the encrypted project file from source. expectedVersion is the
   * version the work started from, normally the one pull returned. Returns
   * the new version. A stale start throws VERSION_CONFLICT and nothing is
   * written on the server.
   */
  async push(projectId: string, source: string, expectedVersion: number): Promise<number> {
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      invalid("expectedVersion must be the integer version the work started from.");
    }
    let bytes: Buffer;
    try {
      bytes = await readFile(resolve(source));
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        throw new RizzbaseError(`There is no file to push at ${source}.`, "FILE_NOT_FOUND", { cause: error });
      }
      throw error;
    }
    const payload = await this.#json<{ project: { version: number } }>("PUT", `/projects/${segment(projectId, "projectId")}/file`, {
      body: new Uint8Array(bytes),
      headers: { "X-Expected-Version": String(expectedVersion) },
    });
    return payload.project.version;
  }

  /**
   * Pull, run local work, then push with the pulled version. If another
   * writer wins during the work, the changed local file is copied aside,
   * the fresh cloud copy is pulled back to localPath, and VERSION_CONFLICT
   * is thrown with conflictPath and freshVersion in error.context. Nothing
   * is overwritten on the server. Reapply the saved changes to the fresh
   * copy, then sync again.
   */
  async sync(
    projectId: string,
    localPath: string,
    work: (state: CloudSyncWork) => Promise<void> | void,
  ): Promise<CloudSyncResult> {
    if (typeof projectId !== "string" || !projectId.trim()) invalid("projectId must be a non empty string.");
    if (typeof localPath !== "string" || !localPath.trim()) invalid("localPath must be a non empty string.");
    if (typeof work !== "function") invalid("work must be a function.");
    const project = (await this.listProjects()).find((item) => item.id === projectId);
    if (!project) throw new RizzbaseError("That project does not exist.", "NOT_FOUND");
    const target = resolve(localPath);
    let startingVersion = project.version;
    let pulled = false;
    try {
      startingVersion = await this.pull(projectId, target);
      pulled = true;
    } catch (error) {
      if (!(error instanceof RizzbaseError) || error.code !== "NOT_FOUND" || project.sizeBytes !== 0) throw error;
    }
    await work({ path: target, version: startingVersion, pulled });
    try {
      const version = await this.push(projectId, target, startingVersion);
      return { startingVersion, pulled, version };
    } catch (error) {
      if (!(error instanceof RizzbaseError) || error.code !== "VERSION_CONFLICT") throw error;
      const conflictPath = `${target}.conflict-${Date.now()}-${randomBytes(4).toString("hex")}`;
      await copyFile(target, conflictPath);
      let freshVersion: number | undefined;
      try {
        freshVersion = await this.pull(projectId, target);
      } catch {
        // Keep the conflict as the reported failure. The saved copy is safe.
      }
      throw new RizzbaseError(
        "The project changed while you worked. Your copy was saved aside and the fresh copy was pulled. Reapply your changes, then sync again.",
        "VERSION_CONFLICT",
        { cause: error },
        { conflictPath, freshVersion, localPath: target, startingVersion },
      );
    }
  }

  /**
   * Upload one encrypted change pack for real time sync. The caller seals
   * the pack with the project key first; this client moves ciphertext
   * only. expectedVersion is the version the changes started from. A
   * stale start throws VERSION_CONFLICT, the pack is not stored, and the
   * local copy stays untouched for reapply. Returns the stored pack,
   * whose version is the new project version.
   */
  async pushPack(
    projectId: string,
    pack: Uint8Array,
    expectedVersion: number,
    deviceId: string,
  ): Promise<CloudPack> {
    if (typeof projectId !== "string" || !projectId.trim()) invalid("projectId must be a non empty string.");
    if (!(pack instanceof Uint8Array) || pack.byteLength === 0) invalid("pack must be non empty ciphertext bytes.");
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      invalid("expectedVersion must be the integer version the work started from.");
    }
    if (typeof deviceId !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(deviceId)) {
      invalid("deviceId must be a plain label of letters, digits, dots, underscores or dashes.");
    }
    const payload = await this.#json<{ pack: CloudPack }>("POST", `/projects/${segment(projectId, "projectId")}/packs`, {
      body: new Uint8Array(pack),
      headers: { "X-Expected-Version": String(expectedVersion), "X-Device-Id": deviceId },
    });
    return payload.pack;
  }

  /** List packs newer than sinceVersion, oldest first, so a device can
   * catch up in order. Metadata only; fetch bytes with pullPack. */
  async listPacks(
    projectId: string,
    sinceVersion = 0,
  ): Promise<{ currentVersion: number; packs: CloudPack[] }> {
    if (typeof projectId !== "string" || !projectId.trim()) invalid("projectId must be a non empty string.");
    if (!Number.isSafeInteger(sinceVersion) || sinceVersion < 0) invalid("sinceVersion must be a non negative integer.");
    return this.#json<{ currentVersion: number; packs: CloudPack[] }>(
      "GET",
      `/projects/${segment(projectId, "projectId")}/packs?since=${sinceVersion}`,
    );
  }

  /** Download one pack as ciphertext bytes. Decrypt and apply locally;
   * the cloud never sees plain records. */
  async pullPack(projectId: string, packId: string): Promise<Uint8Array> {
    if (typeof projectId !== "string" || !projectId.trim()) invalid("projectId must be a non empty string.");
    if (typeof packId !== "string" || !packId.trim()) invalid("packId must be a non empty string.");
    const response = await this.#request("GET", `/projects/${segment(projectId, "projectId")}/packs/${segment(packId, "packId")}`);
    return new Uint8Array(await response.arrayBuffer());
  }

  /** Store one encrypted object beside a project. Seal the bytes on
   * the device first and choose an opaque object id, never a plain
   * file name. A new object and a replacement both return the record. */
  async putObject(
    projectId: string,
    objectId: string,
    bytes: Uint8Array,
  ): Promise<CloudObject> {
    if (typeof projectId !== "string" || !projectId.trim()) invalid("projectId must be a non empty string.");
    if (typeof objectId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(objectId) || objectId.includes("..")) {
      invalid("objectId must be an opaque label of letters, digits, dots, underscores or dashes.");
    }
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) invalid("bytes must be non empty ciphertext bytes.");
    const payload = await this.#json<{ object: CloudObject }>(
      "PUT",
      `/projects/${segment(projectId, "projectId")}/objects/${segment(objectId, "objectId")}`,
      { body: new Uint8Array(bytes) },
    );
    return payload.object;
  }

  /** List storage object records for a project. Metadata only. */
  async listObjects(projectId: string): Promise<CloudObject[]> {
    if (typeof projectId !== "string" || !projectId.trim()) invalid("projectId must be a non empty string.");
    const payload = await this.#json<{ objects: CloudObject[] }>(
      "GET",
      `/projects/${segment(projectId, "projectId")}/objects`,
    );
    return payload.objects;
  }

  /** Download one object as ciphertext bytes. Decrypt locally. */
  async getObject(projectId: string, objectId: string): Promise<Uint8Array> {
    if (typeof projectId !== "string" || !projectId.trim()) invalid("projectId must be a non empty string.");
    if (typeof objectId !== "string" || !objectId.trim()) invalid("objectId must be a non empty string.");
    const response = await this.#request(
      "GET",
      `/projects/${segment(projectId, "projectId")}/objects/${segment(objectId, "objectId")}`,
    );
    return new Uint8Array(await response.arrayBuffer());
  }

  /** Delete one storage object and free its allowance. */
  async deleteObject(projectId: string, objectId: string): Promise<true> {
    if (typeof projectId !== "string" || !projectId.trim()) invalid("projectId must be a non empty string.");
    if (typeof objectId !== "string" || !objectId.trim()) invalid("objectId must be a non empty string.");
    await this.#json("DELETE", `/projects/${segment(projectId, "projectId")}/objects/${segment(objectId, "objectId")}`);
    return true;
  }

  /** List project members. Any member may read the list. */
  async listMembers(projectId: string): Promise<CloudMember[]> {
    if (typeof projectId !== "string" || !projectId.trim()) invalid("projectId must be a non empty string.");
    const payload = await this.#json<{ members: CloudMember[] }>("GET", `/projects/${segment(projectId, "projectId")}/members`);
    return payload.members;
  }

  /** Add or update a member by email. Owner only. Role is editor or viewer. */
  async addMember(projectId: string, email: string, role: Exclude<CloudRole, "owner">): Promise<CloudMember> {
    if (typeof projectId !== "string" || !projectId.trim()) invalid("projectId must be a non empty string.");
    if (role !== "editor" && role !== "viewer") invalid("role must be editor or viewer.");
    const payload = await this.#json<{ member: CloudMember }>("POST", `/projects/${segment(projectId, "projectId")}/members`, {
      body: JSON.stringify({ email, role }),
      headers: { "content-type": "application/json" },
    });
    return payload.member;
  }

  /** Remove a member at once. Owner only. */
  async removeMember(projectId: string, userId: string): Promise<true> {
    if (typeof projectId !== "string" || !projectId.trim()) invalid("projectId must be a non empty string.");
    if (typeof userId !== "string" || !userId.trim()) invalid("userId must be a non empty string.");
    await this.#json("DELETE", `/projects/${segment(projectId, "projectId")}/members/${segment(userId, "userId")}`);
    return true;
  }

  async listKeys(): Promise<CloudKey[]> {
    const payload = await this.#json<{ keys: Array<{ id: string; name: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }> }>("GET", "/keys");
    return payload.keys.map((key) => ({
      id: key.id,
      name: key.name,
      createdAt: key.createdAt,
      lastUsedAt: key.lastUsedAt,
      revokedAt: key.revokedAt,
    }));
  }

  async usage(): Promise<CloudUsage> {
    return this.#json<CloudUsage>("GET", "/usage");
  }

  async createKey(name?: string): Promise<CloudKey> {
    const payload = await this.#json<{ key: { id: string; name: string; apiKey: string; createdAt: string } }>(
      "POST",
      "/keys",
      {
        body: JSON.stringify(name === undefined ? {} : { name }),
        headers: { "content-type": "application/json" },
      },
    );
    return {
      id: payload.key.id,
      name: payload.key.name,
      createdAt: payload.key.createdAt,
      apiKey: payload.key.apiKey,
    };
  }

  async revokeKey(keyId: string): Promise<true> {
    await this.#json("DELETE", `/keys/${segment(keyId, "keyId")}`);
    return true;
  }
}
