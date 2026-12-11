const { createHash } = require("node:crypto");
const { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { afterEach, test } = require("node:test");
const assert = require("node:assert/strict");
const { installEngine, RizzbaseError } = require("../dist/index.js");

const osNames = { linux: "linux", darwin: "darwin", win32: "windows" };
const archNames = { x64: "amd64", arm64: "arm64" };
const supported = Boolean(osNames[process.platform] && archNames[process.arch]);
const assetName = supported
  ? `rizzbase-${osNames[process.platform]}-${archNames[process.arch]}${process.platform === "win32" ? ".exe" : ""}`
  : "rizzbase-linux-amd64";
const installedName = process.platform === "win32" ? "rizzbase.exe" : "rizzbase";

const cleanups = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()));
});

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function startReleaseServer({ asset, manifest, tag = "v1.2.3" }) {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    if (request.url === "/repos/Rizzbase/Rizzbase/releases/latest") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ tag_name: tag }));
    } else if (request.url === `/releases/download/${tag}/${assetName}`) {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(asset);
    } else if (request.url === `/releases/download/${tag}/SHA256SUMS`) {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end(manifest);
    } else {
      response.writeHead(404);
      response.end("not found");
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    requests,
    releaseBaseUrl: `${origin}/releases/download`,
    releaseApiUrl: `${origin}/repos/Rizzbase/Rizzbase/releases/latest`,
  };
}

async function makeInstallDir(existing) {
  const directory = await mkdtemp(join(tmpdir(), "rizzbase-install-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const installDir = join(directory, "bin");
  if (existing !== undefined) {
    await mkdir(installDir, { recursive: true });
    await writeFile(join(installDir, installedName), existing);
  }
  return installDir;
}

test("installEngine installs a pinned release after verifying its checksum", { skip: !supported }, async () => {
  const asset = Buffer.from("fake engine binary bytes");
  const manifest = `${sha256(Buffer.from("other"))}  rizzbase-other\n${sha256(asset)}  ${assetName}\n`;
  const server = await startReleaseServer({ asset, manifest });
  const installDir = await makeInstallDir("old engine");

  const installed = await installEngine({
    version: "1.2.3",
    installDir,
    releaseBaseUrl: server.releaseBaseUrl,
    releaseApiUrl: server.releaseApiUrl,
  });

  assert.equal(installed, join(installDir, installedName));
  assert.deepEqual(await readFile(installed), asset);
  if (process.platform !== "win32") assert.equal((await stat(installed)).mode & 0o777, 0o755);
  assert.deepEqual(await readdir(installDir), [installedName]);
  assert.deepEqual(server.requests, [
    "/releases/download/v1.2.3/SHA256SUMS",
    `/releases/download/v1.2.3/${assetName}`,
  ]);
});

test("installEngine resolves the latest release when no version is pinned", { skip: !supported }, async () => {
  const asset = Buffer.from("latest engine binary bytes");
  const manifest = `${sha256(asset)} *${assetName}\n`;
  const server = await startReleaseServer({ asset, manifest, tag: "v2.0.1" });
  const installDir = await makeInstallDir();

  const installed = await installEngine({
    installDir,
    releaseBaseUrl: server.releaseBaseUrl,
    releaseApiUrl: server.releaseApiUrl,
  });

  assert.deepEqual(await readFile(installed), asset);
  assert.ok(server.requests.includes("/repos/Rizzbase/Rizzbase/releases/latest"));
  assert.ok(server.requests.includes(`/releases/download/v2.0.1/${assetName}`));
});

test("installEngine checksum mismatch leaves the existing installation untouched", { skip: !supported }, async () => {
  const asset = Buffer.from("tampered engine binary bytes");
  const manifest = `${sha256(Buffer.from("expected bytes"))}  ${assetName}\n`;
  const server = await startReleaseServer({ asset, manifest });
  const installDir = await makeInstallDir("old engine");

  await assert.rejects(
    installEngine({
      version: "v1.2.3",
      installDir,
      releaseBaseUrl: server.releaseBaseUrl,
      releaseApiUrl: server.releaseApiUrl,
    }),
    error => error instanceof RizzbaseError
      && error.code === "BINARY_UNAVAILABLE"
      && error.message.includes("Checksum mismatch"),
  );
  assert.equal(await readFile(join(installDir, installedName), "utf8"), "old engine");
  assert.deepEqual(await readdir(installDir), [installedName]);
});

test("installEngine requires exactly one checksum entry for the asset", { skip: !supported }, async () => {
  const asset = Buffer.from("engine binary bytes");
  const entry = `${sha256(asset)}  ${assetName}\n`;
  const server = await startReleaseServer({ asset, manifest: entry + entry });
  const installDir = await makeInstallDir("old engine");

  await assert.rejects(
    installEngine({ version: "1.2.3", installDir, releaseBaseUrl: server.releaseBaseUrl }),
    error => error.code === "BINARY_UNAVAILABLE" && error.message.includes("exactly one entry"),
  );
  assert.equal(await readFile(join(installDir, installedName), "utf8"), "old engine");
  assert.deepEqual(await readdir(installDir), [installedName]);
});

test("installEngine validates the version and requires HTTPS outside localhost", async () => {
  await assert.rejects(
    installEngine({ version: "1.2.3-beta.1" }),
    error => error instanceof RizzbaseError && error.code === "INVALID_ARGUMENT",
  );
  await assert.rejects(
    installEngine({ version: "1.2" }),
    error => error.code === "INVALID_ARGUMENT",
  );
  await assert.rejects(
    installEngine({ version: "1.2.3", releaseBaseUrl: "http://example.com/releases/download" }),
    error => error.code === "INVALID_ARGUMENT" && error.message.includes("HTTPS"),
  );
  await assert.rejects(
    installEngine({ releaseApiUrl: "http://example.com/releases/latest" }),
    error => error.code === "INVALID_ARGUMENT" && error.message.includes("HTTPS"),
  );
});
