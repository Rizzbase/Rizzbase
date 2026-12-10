const { chmod, mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { after, before, test } = require("node:test");
const assert = require("node:assert/strict");
const { DocumentQuery, Rizzbase, YapQuery } = require("../dist/index.js");

let directory;
let binary;
let requestsPath;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "rizzbase-aliases-"));
  requestsPath = join(directory, "requests.jsonl");
  binary = join(directory, "fake-engine");
  const source = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write(JSON.stringify({ version: "1.1.0", projectFormatVersion: 1 }));
} else {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", chunk => input += chunk);
  process.stdin.on("end", () => {
    const request = JSON.parse(input);
    fs.appendFileSync(${JSON.stringify(requestsPath)}, JSON.stringify(request) + "\\n");
    const lobby = { id: "collection-1", name: "general", createdAt: "2026-01-01T00:00:00Z", yaps: {} };
    const yap = { id: request.yapId || "document-1", data: request.data ?? { score: 1 } };
    const responses = {
      "lobby.create": { ok: true, lobby },
      "lobby.list": { ok: true, lobbies: [lobby] },
      "lobby.delete": { ok: true },
      "yap.create": { ok: true, yap },
      "yap.bulkCreate": { ok: true, yaps: request.yaps },
      "yap.get": { ok: true, data: { score: 1 } },
      "yap.list": { ok: true, yaps: [yap] },
      "yap.update": { ok: true, yap },
      "yap.delete": { ok: true },
      "yap.query": { ok: true, yaps: [yap], page: { yaps: [yap], nextCursor: "next" } },
      "project.batch": { ok: true },
    };
    process.stdout.write(JSON.stringify(responses[request.operation] || { ok: false, error: "unknown", errorCode: "ENGINE_ERROR" }));
  });
}
`;
  await writeFile(binary, source);
  await chmod(binary, 0o755);
});
after(async () => rm(directory, { recursive: true, force: true }));

async function recordedRequests() {
  const text = await readFile(requestsPath, "utf8").catch(() => "");
  return text.trim() ? text.trim().split("\n").map(line => JSON.parse(line)) : [];
}

test("neutral collection and document aliases delegate to Lobby and Yap operations", { skip: process.platform === "win32" }, async () => {
  const db = new Rizzbase(join(directory, "aliases.rizz"), "passphrase", { binaryPath: binary });

  const collection = await db.createCollection("general");
  assert.equal(collection.id, "collection-1");
  assert.deepEqual((await db.listCollections()).map(item => item.id), ["collection-1"]);
  assert.deepEqual(await db.createDocument(collection.id, "document-1", { score: 1 }), { id: "document-1", data: { score: 1 } });
  assert.deepEqual((await db.createDocuments(collection.id, [
    { id: "document-2", data: { score: 2 } },
    { id: "document-3", data: { score: 3 } },
  ])).map(document => document.id), ["document-2", "document-3"]);
  assert.deepEqual(await db.getDocument(collection.id, "document-1"), { score: 1 });
  assert.deepEqual((await db.listDocuments(collection.id)).map(document => document.id), ["document-1"]);
  assert.deepEqual(await db.updateDocument(collection.id, "document-1", { score: 4 }), { id: "document-1", data: { score: 4 } });
  assert.deepEqual((await db.queryDocuments(collection.id, { limit: 1 })).map(document => document.id), ["document-1"]);
  const page = await db.queryDocumentPage(collection.id, { limit: 1 });
  assert.deepEqual(page.yaps.map(document => document.id), ["document-1"]);
  assert.equal(page.nextCursor, "next");
  await db.deleteDocument(collection.id, "document-1");
  await db.deleteCollection(collection.id);

  const operations = (await recordedRequests()).map(request => request.operation);
  assert.deepEqual(operations, [
    "lobby.create",
    "lobby.list",
    "yap.create",
    "yap.bulkCreate",
    "yap.get",
    "yap.list",
    "yap.update",
    "yap.query",
    "yap.query",
    "yap.delete",
    "lobby.delete",
  ]);
});

test("DocumentQuery keeps the YapQuery builder behaviour", { skip: process.platform === "win32" }, async () => {
  const db = new Rizzbase(join(directory, "query.rizz"), "passphrase", { binaryPath: binary });
  const query = db.queryCollection("collection-1");
  assert.ok(query instanceof DocumentQuery);
  assert.ok(query instanceof YapQuery);

  const chained = query.where("score", ">=", 1).orderBy("score", "desc").limit(5).after("cursor");
  assert.ok(chained instanceof DocumentQuery);
  assert.deepEqual((await chained.exec()).map(document => document.id), ["document-1"]);
  assert.equal((await chained.execPage()).nextCursor, "next");
  assert.throws(() => query.limit(-1), error => error.code === "INVALID_ARGUMENT");

  const queryRequests = (await recordedRequests()).filter(request => request.operation === "yap.query");
  const last = queryRequests[queryRequests.length - 1];
  assert.equal(last.lobbyId, "collection-1");
  assert.deepEqual(last.query, {
    where: [{ field: "score", operator: ">=", value: 1 }],
    orderBy: { field: "score", direction: "desc" },
    limit: 5,
    cursor: "cursor",
  });
});

test("neutral batch operations are mapped to lobby and yap operations", { skip: process.platform === "win32" }, async () => {
  const db = new Rizzbase(join(directory, "batch.rizz"), "passphrase", { binaryPath: binary });
  await db.applyBatch([
    { operation: "collection.create", collectionId: "batch-collection", name: "before" },
    { operation: "document.create", collectionId: "batch-collection", documentId: "entry", data: { value: 1 } },
    { operation: "document.update", collectionId: "batch-collection", documentId: "entry", data: { value: 2 } },
    { operation: "collection.update", collectionId: "batch-collection", name: "after" },
    { operation: "document.delete", collectionId: "batch-collection", documentId: "entry" },
    { operation: "collection.delete", collectionId: "batch-collection" },
    { operation: "lobby.create", lobbyId: "legacy", name: "legacy" },
  ]);

  const batch = (await recordedRequests()).find(request => request.operation === "project.batch");
  assert.deepEqual(batch.mutations, [
    { operation: "lobby.create", lobbyId: "batch-collection", name: "before" },
    { operation: "yap.create", lobbyId: "batch-collection", yapId: "entry", data: { value: 1 } },
    { operation: "yap.update", lobbyId: "batch-collection", yapId: "entry", data: { value: 2 } },
    { operation: "lobby.update", lobbyId: "batch-collection", name: "after" },
    { operation: "yap.delete", lobbyId: "batch-collection", yapId: "entry" },
    { operation: "lobby.delete", lobbyId: "batch-collection" },
    { operation: "lobby.create", lobbyId: "legacy", name: "legacy" },
  ]);

  await assert.rejects(
    db.applyBatch([{ operation: "document.create", collectionId: "c", documentId: "d" }]),
    error => error.code === "INVALID_ARGUMENT",
  );
  await assert.rejects(
    db.applyBatch([{ operation: "collection.create", collectionId: "c", name: "x", lobbyId: "c" }]),
    error => error.code === "INVALID_ARGUMENT",
  );
});
