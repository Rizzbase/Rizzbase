import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, open, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { RizzbaseError } from "./errors.js";

export interface InstallEngineOptions {
  /** Stable release version to install, such as "1.3.0" or "v1.3.0".
   * Omit it, or pass "latest", to resolve the latest stable release. */
  version?: string;
  /** Directory the engine executable is installed into.
   * Default: ~/.rizzbase/bin */
  installDir?: string;
  /** Base URL release assets are downloaded from. The version tag and asset
   * name are appended to it.
   * Default: https://github.com/Rizzbase/Rizzbase/releases/download */
  releaseBaseUrl?: string;
  /** URL used to resolve the latest release when no version is pinned.
   * Default: https://api.github.com/repos/Rizzbase/Rizzbase/releases/latest */
  releaseApiUrl?: string;
}

const DEFAULT_RELEASE_BASE_URL = "https://github.com/Rizzbase/Rizzbase/releases/download";
const DEFAULT_RELEASE_API_URL = "https://api.github.com/repos/Rizzbase/Rizzbase/releases/latest";
const USER_AGENT = "rizzbase-node/1.3.0";
const MAX_ASSET_SIZE = 128 << 20;
const MAX_CHECKSUM_SIZE = 1 << 20;
const MAX_RELEASE_API_SIZE = 1 << 20;
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 120_000;
const STABLE_VERSION = /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;
const CHECKSUM_LINE = /^([0-9a-fA-F]{64})[ \t]+\*?(\S+)$/;

function invalid(message: string): never {
  throw new RizzbaseError(message, "INVALID_ARGUMENT");
}

function installFailed(message: string, cause?: unknown): RizzbaseError {
  return new RizzbaseError(message, "BINARY_UNAVAILABLE", cause === undefined ? undefined : { cause });
}

/**
 * Download and install the Rizzbase engine executable.
 *
 * This helper is explicit opt in only: importing the SDK, constructing a
 * client, or resolving a binary never calls it. It downloads the platform
 * release asset and its SHA256SUMS manifest, requires exactly one checksum
 * entry for that asset, verifies the SHA 256 before touching any existing
 * installation, then installs through a temporary file in the install
 * directory renamed into place. It does not execute the downloaded binary
 * or edit PATH. Returns the installed executable path.
 */
export async function installEngine(options: InstallEngineOptions = {}): Promise<string> {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    invalid("installEngine options must be an object.");
  }
  const allowed = new Set(["version", "installDir", "releaseBaseUrl", "releaseApiUrl"]);
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) invalid(`Unknown installEngine option: ${key}.`);
  }

  const assetName = releaseAssetName();
  const installDir = resolveInstallDir(options.installDir);
  const releaseBaseUrl = parseUrl(options.releaseBaseUrl ?? DEFAULT_RELEASE_BASE_URL, "releaseBaseUrl", false);
  const releaseApiUrl = parseUrl(options.releaseApiUrl ?? DEFAULT_RELEASE_API_URL, "releaseApiUrl", true);

  const version = options.version === undefined || options.version === "latest"
    ? await resolveLatestVersion(releaseApiUrl)
    : parseStableVersion(options.version, "version");
  const releaseUrl = `${stripTrailingSlashes(releaseBaseUrl.href)}/v${version}`;

  const manifest = await download(`${releaseUrl}/SHA256SUMS`, "the SHA256SUMS manifest", MAX_CHECKSUM_SIZE, "text/plain");
  const expectedChecksum = checksumForAsset(manifest, assetName);
  const asset = await download(`${releaseUrl}/${assetName}`, `the ${assetName} release asset`, MAX_ASSET_SIZE, "application/octet-stream");
  if (asset.length === 0) {
    throw installFailed(`The downloaded ${assetName} release asset is empty; nothing was installed.`);
  }
  const actualChecksum = createHash("sha256").update(asset).digest("hex");
  if (!timingSafeEqual(Buffer.from(actualChecksum, "hex"), Buffer.from(expectedChecksum, "hex"))) {
    throw installFailed(
      `Checksum mismatch for ${assetName}: SHA256SUMS lists ${expectedChecksum} but the download hashes to ${actualChecksum}. Nothing was installed.`,
    );
  }

  const destination = join(installDir, process.platform === "win32" ? "rizzbase.exe" : "rizzbase");
  await installAtomically(installDir, destination, asset);
  return destination;
}

function releaseAssetName(): string {
  const osNames: Record<string, string> = { linux: "linux", darwin: "darwin", win32: "windows" };
  const archNames: Record<string, string> = { x64: "amd64", arm64: "arm64" };
  const os = osNames[process.platform];
  const arch = archNames[process.arch];
  if (!os || !arch) {
    throw installFailed(
      `No Rizzbase engine release asset is available for platform ${process.platform} ${process.arch}. Supported platforms are linux, darwin and win32 on x64 or arm64.`,
    );
  }
  return `rizzbase-${os}-${arch}${process.platform === "win32" ? ".exe" : ""}`;
}

function resolveInstallDir(installDir: string | undefined): string {
  if (installDir !== undefined && (typeof installDir !== "string" || !installDir.trim())) {
    invalid("installDir must be a non-empty string.");
  }
  if (installDir !== undefined) return resolve(installDir);
  const home = homedir();
  if (!home) {
    throw installFailed("Could not determine the home directory for the default install directory; pass installDir explicitly.");
  }
  return join(home, ".rizzbase", "bin");
}

function parseStableVersion(value: unknown, label: string): string {
  const match = typeof value === "string" ? STABLE_VERSION.exec(value) : null;
  if (!match || !match[1]!.split(".").every(part => Number.isSafeInteger(Number(part)))) {
    invalid(`${label} must be a stable semantic version such as "1.3.0".`);
  }
  return match[1]!;
}

async function resolveLatestVersion(releaseApiUrl: URL): Promise<string> {
  const body = await download(releaseApiUrl.href, "the latest release information", MAX_RELEASE_API_SIZE, "application/vnd.github+json");
  let payload: unknown;
  try {
    payload = JSON.parse(body.toString("utf8"));
  } catch (error) {
    throw installFailed("The release API did not return valid JSON for the latest release; pin a version instead.", error);
  }
  const tag = payload && typeof payload === "object" && "tag_name" in payload
    ? (payload as { tag_name?: unknown }).tag_name
    : undefined;
  const match = typeof tag === "string" ? STABLE_VERSION.exec(tag) : null;
  if (!match || !match[1]!.split(".").every(part => Number.isSafeInteger(Number(part)))) {
    throw installFailed("The latest release tag is not a stable semantic version; pin a version instead.");
  }
  return match[1]!;
}

function parseUrl(value: unknown, label: string, allowQuery: boolean): URL {
  if (typeof value !== "string" || !value.trim()) invalid(`${label} must be a non-empty URL string.`);
  let url: URL;
  try {
    url = new URL(value);
  } catch (error) {
    throw new RizzbaseError(`${label} must be a valid URL.`, "INVALID_ARGUMENT", { cause: error });
  }
  if (url.username || url.password) invalid(`${label} must not contain credentials.`);
  if (url.hash) invalid(`${label} must not contain a fragment.`);
  if (!allowQuery && url.search) invalid(`${label} must not contain a query string.`);
  assertAllowedUrl(url, label, "INVALID_ARGUMENT");
  return url;
}

function assertAllowedUrl(url: URL, label: string, code: "INVALID_ARGUMENT" | "BINARY_UNAVAILABLE"): void {
  if (url.protocol === "https:") return;
  if (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) return;
  throw new RizzbaseError(
    `${label} must use HTTPS. HTTP is allowed only for localhost or 127.0.0.1.`,
    code,
  );
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end -= 1;
  return value.slice(0, end);
}

async function download(url: string, label: string, maxBytes: number, accept: string): Promise<Buffer> {
  let current = new URL(url);
  for (let redirect = 0; ; redirect++) {
    assertAllowedUrl(current, `The download URL for ${label}`, "BINARY_UNAVAILABLE");
    let response: Response;
    try {
      response = await fetch(current, {
        headers: { Accept: accept, "User-Agent": USER_AGENT },
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "TimeoutError";
      throw installFailed(
        timedOut ? `Downloading ${label} timed out; nothing was installed.` : `Could not download ${label}; nothing was installed.`,
        error,
      );
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => {});
      if (!location || redirect >= MAX_REDIRECTS) {
        throw installFailed(`Downloading ${label} failed: too many redirects or a redirect without a location. Nothing was installed.`);
      }
      try {
        current = new URL(location, current);
      } catch (error) {
        throw installFailed(`Downloading ${label} failed: the server sent an invalid redirect location. Nothing was installed.`, error);
      }
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw installFailed(`Downloading ${label} failed with HTTP status ${response.status}; nothing was installed.`);
    }
    return readBody(response, label, maxBytes);
  }
}

async function readBody(response: Response, label: string, maxBytes: number): Promise<Buffer> {
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null) {
    const length = Number(declaredLength);
    if (Number.isSafeInteger(length) && length > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw installFailed(`Downloading ${label} exceeded the ${maxBytes} byte size limit; nothing was installed.`);
    }
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw installFailed(`Downloading ${label} exceeded the ${maxBytes} byte size limit; nothing was installed.`);
      }
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    if (error instanceof RizzbaseError) throw error;
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    throw installFailed(
      timedOut ? `Downloading ${label} timed out; nothing was installed.` : `Could not download ${label}; nothing was installed.`,
      error,
    );
  }
  return Buffer.concat(chunks, size);
}

function checksumForAsset(manifest: Buffer, assetName: string): string {
  const candidates: string[] = [];
  for (const line of manifest.toString("utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const fields = line.trim().split(/[ \t]+/);
    const named = fields[fields.length - 1];
    if (named !== assetName && named !== `*${assetName}`) continue;
    candidates.push(line);
  }
  if (candidates.length !== 1) {
    throw installFailed(
      `SHA256SUMS must contain exactly one entry for ${assetName}; found ${candidates.length}. Nothing was installed.`,
    );
  }
  const match = CHECKSUM_LINE.exec(candidates[0]!);
  if (!match) {
    throw installFailed(`The SHA256SUMS entry for ${assetName} is malformed; nothing was installed.`);
  }
  return match[1]!.toLowerCase();
}

async function installAtomically(installDir: string, destination: string, asset: Buffer): Promise<void> {
  try {
    await mkdir(installDir, { recursive: true });
  } catch (error) {
    throw fileError(error, installDir);
  }
  const temporary = join(installDir, `.rizzbase-${process.pid}-${randomBytes(8).toString("hex")}.tmp`);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(temporary, "wx", 0o755);
    await handle.writeFile(asset);
    await handle.sync();
    await handle.close();
    handle = undefined;
    if (process.platform !== "win32") await chmod(temporary, 0o755);
    await rename(temporary, destination);
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await rm(temporary, { force: true }).catch(() => {});
    throw fileError(error, installDir);
  }
}

function fileError(error: unknown, installDir: string): RizzbaseError {
  if (error instanceof RizzbaseError) return error;
  const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "";
  if (code === "EACCES" || code === "EPERM") {
    return new RizzbaseError(`Permission denied while installing the engine into ${installDir}.`, "PERMISSION_DENIED", { cause: error });
  }
  return installFailed(`Could not install the engine into ${installDir}; any existing installation was left unchanged.`, error);
}
