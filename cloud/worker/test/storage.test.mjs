import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";
import { cleanObjectId, decideObjectPut } from "../src/storage.ts";

const API_KEY = "rzb_" + "ab".repeat(32);
const digest = await crypto.subtle.digest(
  "SHA-256",
  new TextEncoder().encode(API_KEY)
);
const KEY_HASH = [...new Uint8Array(digest)]
  .map((byte) => byte.toString(16).padStart(2, "0"))
  .join("");

function fakeEnv() {
  const project = {
    id: "p1",
    user_id: "u1",
    name: "Journal",
    r2_key: "u1/p1/journal.rizz",
    size_bytes: 10,
    version: 1,
    created_at: "2026-12-12",
    updated_at: "2026-12-12",
  };
  const rows = [];
  const objects = new Map();
  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("FROM api_keys")) {
                return args[0] === KEY_HASH ? { id: "k1", user_id: "u1" } : null;
              }
              if (sql.includes("SUM(size_bytes)") && sql.includes("FROM projects")) {
                return { total: project.size_bytes };
              }
              if (sql.includes("SUM(size_bytes)") && sql.includes("storage_objects")) {
                return { total: rows.reduce((sum, row) => sum + row.size_bytes, 0) };
              }
              if (sql.includes("FROM storage_objects")) {
                return (
                  rows.find(
                    (row) => row.project_id === args[0] && row.object_id === args[1]
                  ) ?? null
                );
              }
              if (sql.includes("FROM projects")) {
                return args[0] === project.id && args[1] === "u1"
                  ? { ...project }
                  : null;
              }
              if (sql.includes("COUNT(*)")) return { n: 1 };
              return null;
            },
            async all() {
              return { results: [...rows] };
            },
            async run() {
              if (sql.startsWith("INSERT INTO storage_objects")) {
                const [object_id, project_id, user_id, r2_key, size_bytes] = args;
                const existing = rows.find(
                  (row) => row.project_id === project_id && row.object_id === object_id
                );
                if (existing) {
                  existing.size_bytes = size_bytes;
                } else {
                  rows.push({
                    object_id,
                    project_id,
                    user_id,
                    r2_key,
                    size_bytes,
                    created_at: "2026-12-12",
                    updated_at: "2026-12-12",
                  });
                }
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("DELETE FROM storage_objects")) {
                const index = rows.findIndex(
                  (row) => row.project_id === args[0] && row.object_id === args[1]
                );
                if (index >= 0) rows.splice(index, 1);
                return { meta: { changes: 1 } };
              }
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
  const PROJECTS = {
    async put(key, bytes) {
      objects.set(key, new Uint8Array(bytes));
    },
    async get(key) {
      const bytes = objects.get(key);
      return bytes ? { body: bytes, size: bytes.byteLength } : null;
    },
    async delete(key) {
      objects.delete(key);
    },
  };
  return { env: { DB, PROJECTS, ENVIRONMENT: "test" }, rows, objects };
}

function call(env, method, path, body) {
  return worker.fetch(
    new Request(`https://api.rizzbase.tech${path}`, {
      method,
      body,
      headers: { "X-Api-Key": API_KEY },
    }),
    env
  );
}

test("object ids stay opaque and quota charges growth only", () => {
  assert.equal(cleanObjectId("photo-01.enc"), "photo-01.enc");
  assert.equal(cleanObjectId("../secret"), null);
  assert.equal(cleanObjectId("a..b"), null);
  assert.equal(cleanObjectId("-lead"), null);
  assert.equal(decideObjectPut(0, 0, 0, 100).ok, false);
  assert.equal(decideObjectPut(50, 50, 100, 100).ok, true);
  assert.equal(decideObjectPut(51, 50, 100, 100).ok, false);
});

test("put list get replace delete one encrypted object", async () => {
  const { env, rows, objects } = fakeEnv();
  const put = await call(
    env,
    "PUT",
    "/projects/p1/objects/photo-01.enc",
    new Uint8Array([1, 2, 3])
  );
  assert.equal(put.status, 201);
  assert.equal((await put.json()).object.sizeBytes, 3);

  const listed = await call(env, "GET", "/projects/p1/objects");
  assert.deepEqual(
    (await listed.json()).objects.map((object) => object.id),
    ["photo-01.enc"]
  );

  const got = await call(env, "GET", "/projects/p1/objects/photo-01.enc");
  assert.equal(got.status, 200);
  assert.equal(got.headers.get("X-Object-Size"), "3");
  assert.deepEqual([...new Uint8Array(await got.arrayBuffer())], [1, 2, 3]);

  const replaced = await call(
    env,
    "PUT",
    "/projects/p1/objects/photo-01.enc",
    new Uint8Array([9, 9])
  );
  assert.equal(replaced.status, 200);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].size_bytes, 2);

  const usage = await call(env, "GET", "/usage");
  assert.equal((await usage.json()).storageBytes, 12);

  const deleted = await call(env, "DELETE", "/projects/p1/objects/photo-01.enc");
  assert.equal(deleted.status, 200);
  assert.equal(rows.length, 0);
  assert.equal(objects.size, 0);

  const gone = await call(env, "GET", "/projects/p1/objects/photo-01.enc");
  assert.equal(gone.status, 404);
});

test("object routes refuse bad ids, empty bytes and unknown projects", async () => {
  const { env } = fakeEnv();
  const bad = await call(
    env,
    "PUT",
    "/projects/p1/objects/-bad",
    new Uint8Array([1])
  );
  assert.equal(bad.status, 400);
  const empty = await call(
    env,
    "PUT",
    "/projects/p1/objects/ok.enc",
    new Uint8Array([])
  );
  assert.equal(empty.status, 400);
  const missing = await call(env, "GET", "/projects/nope/objects");
  assert.equal(missing.status, 404);
});
