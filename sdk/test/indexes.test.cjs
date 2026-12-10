const { chmod, mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { after, before, test } = require("node:test");
const assert = require("node:assert/strict");
const { Rizzbase } = require("../dist/index.js");

let directory;
let binary;
let requestLog;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "rizzbase-sdk-indexes-"));
  requestLog = join(directory, "requests.jsonl");
  binary = join(directory, "fake-engine");
  const source = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write(JSON.stringify({ version: "1.3.0", projectFormatVersion: 2 }));
} else {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", chunk => input += chunk);
  process.stdin.on("end", () => {
    const request = JSON.parse(input);
    fs.appendFileSync(${JSON.stringify(requestLog)}, JSON.stringify(request) + "\\n");
    const fail = (error, errorCode) => {
      process.stdout.write(JSON.stringify({ ok: false, error, errorCode }));
      process.exitCode = 1;
    };
    if (request.operation === "index.create" && request.indexName === "existing") {
      return fail("Project index already exists.", "INDEX_EXISTS");
    }
    if (request.operation === "index.create" && request.indexName === "tooMany") {
      return fail("Project index exceeds the supported size limits.", "INDEX_LIMIT");
    }
    if (request.operation === "index.drop" && request.indexName === "missing") {
      return fail("Project index not found.", "INDEX_NOT_FOUND");
    }
    if (request.operation === "index.list") {
      if (request.path.includes("empty")) return process.stdout.write(JSON.stringify({ ok: true }));
      return process.stdout.write(JSON.stringify({
        ok: true,
        indexes: [{ name: "byScore", fieldPath: "user.score" }],
      }));
    }
    process.stdout.write(JSON.stringify({ ok: true }));
  });
}
`;
  await writeFile(binary, source);
  await chmod(binary, 0o755);
});

after(async () => rm(directory, { recursive: true, force: true }));

test("index operations dispatch to the engine protocol with typed errors", { skip: process.platform === "win32" }, async () => {
  const db = new Rizzbase(join(directory, "indexes.rizz"), "passphrase", { binaryPath: binary });
  await db.createIndex("byScore", "user.score");
  assert.deepEqual(await db.listIndexes(), [{ name: "byScore", fieldPath: "user.score" }]);
  await db.dropIndex("byScore");
  await assert.rejects(db.createIndex("existing", "user.score"), error => error.code === "INDEX_EXISTS");
  await assert.rejects(db.createIndex("tooMany", "user.score"), error => error.code === "INDEX_LIMIT");
  await assert.rejects(db.dropIndex("missing"), error => error.code === "INDEX_NOT_FOUND");

  const empty = new Rizzbase(join(directory, "empty.rizz"), "passphrase", { binaryPath: binary });
  assert.deepEqual(await empty.listIndexes(), []);

  const requests = (await readFile(requestLog, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(
    requests.map(({ operation, indexName, fieldPath }) => ({ operation, indexName, fieldPath })),
    [
      { operation: "index.create", indexName: "byScore", fieldPath: "user.score" },
      { operation: "index.list", indexName: undefined, fieldPath: undefined },
      { operation: "index.drop", indexName: "byScore", fieldPath: undefined },
      { operation: "index.create", indexName: "existing", fieldPath: "user.score" },
      { operation: "index.create", indexName: "tooMany", fieldPath: "user.score" },
      { operation: "index.drop", indexName: "missing", fieldPath: undefined },
      { operation: "index.list", indexName: undefined, fieldPath: undefined },
    ],
  );
  assert.equal(requests.some(request => "lockWaitMs" in request), false);
});

test("index input validation precedes engine spawn", async () => {
  const db = new Rizzbase(join(directory, "invalid.rizz"), "passphrase", { binaryPath: join(directory, "missing") });
  await assert.rejects(db.createIndex("1bad", "score"), error => error.code === "INVALID_ARGUMENT");
  await assert.rejects(db.createIndex("byScore", "user..score"), error => error.code === "INVALID_ARGUMENT");
  await assert.rejects(db.createIndex("byScore", "a.b.c.d.e.f.g.h.i"), error => error.code === "INVALID_ARGUMENT");
  await assert.rejects(db.dropIndex("bad name"), error => error.code === "INVALID_ARGUMENT");
});
