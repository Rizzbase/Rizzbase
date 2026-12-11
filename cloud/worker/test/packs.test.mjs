import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import worker from "../src/index.ts";

// A small in memory stand in for D1, R2 and the room binding. It answers
// only the statements the pack routes issue, so the test proves route
// behaviour: order, conflict refusal and content free notices.

// Random 32 byte key, same shape as production keys, so the SHA 256
// lookup hash in this test carries full entropy like the real one.
const API_KEY = `rzb_${randomBytes(32).toString("hex")}`;
const KEY_HASH = [...new Uint8Array(
  await crypto.subtle.digest("SHA-256", new TextEncoder().encode(API_KEY))
)].map((b) => b.toString(16).padStart(2, "0")).join("");

function fakeEnv() {
  const project = {
    id: "p1",
    user_id: "u1",
    name: "Journal",
    r2_key: "u1/p1/journal.rizz",
    size_bytes: 10,
    version: 1,
    created_at: "2026-12-11",
    updated_at: "2026-12-11",
  };
  const packs = [];
  const objects = new Map();
  const notices = [];

  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("FROM api_keys")) {
                return args[0] === KEY_HASH ? { id: "k1", user_id: "u1" } : null;
              }
              if (sql.includes("FROM projects")) {
                return args[0] === project.id && args[1] === "u1" ? { ...project } : null;
              }
              if (sql.includes("FROM change_packs")) {
                return packs.find((p) => p.id === args[0] && p.project_id === args[1]) ?? null;
              }
              return null;
            },
            async all() {
              const since = args[2];
              return { results: packs.filter((p) => p.version > since) };
            },
            async run() {
              if (sql.startsWith("UPDATE projects SET version")) {
                if (project.version !== args[2]) return { meta: { changes: 0 } };
                project.version += 1;
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("INSERT INTO change_packs")) {
                const [id, project_id, user_id, base_version, version, device_id, r2_key, size_bytes] = args;
                packs.push({
                  id, project_id, user_id, base_version, version, device_id,
                  r2_key, size_bytes, created_at: "2026-12-11",
                });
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
    async put(key, bytes) { objects.set(key, new Uint8Array(bytes)); },
    async get(key) {
      const bytes = objects.get(key);
      return bytes ? { body: bytes, size: bytes.byteLength } : null;
    },
    async delete(key) { objects.delete(key); },
  };

  const ROOMS = {
    idFromName: (name) => name,
    get: () => ({
      async fetch(_url, init) {
        notices.push(JSON.parse(init.body));
        return new Response("{}");
      },
    }),
  };

  return { env: { DB, PROJECTS, ROOMS, ENVIRONMENT: "test" }, project, packs, objects, notices };
}

function call(env, method, path, { body, headers = {} } = {}) {
  return worker.fetch(
    new Request(`https://api.rizzbase.tech${path}`, {
      method,
      body,
      headers: { "X-Api-Key": API_KEY, ...headers },
    }),
    env
  );
}

test("two devices sync in order and a stale pack conflicts visibly", async () => {
  const { env, project, packs, notices } = fakeEnv();

  const first = await call(env, "POST", "/projects/p1/packs", {
    body: new Uint8Array([1, 2, 3]),
    headers: { "X-Expected-Version": "1", "X-Device-Id": "phone-1" },
  });
  assert.equal(first.status, 201);
  const firstPack = (await first.json()).pack;
  assert.equal(firstPack.version, 2);
  assert.equal(project.version, 2);

  // The second device still holds version 1. Its pack must be refused,
  // stored nowhere, and the fresh version must stand.
  const stale = await call(env, "POST", "/projects/p1/packs", {
    body: new Uint8Array([9, 9]),
    headers: { "X-Expected-Version": "1", "X-Device-Id": "laptop-1" },
  });
  assert.equal(stale.status, 409);
  const staleBody = await stale.json();
  assert.equal(staleBody.error.code, "VERSION_CONFLICT");
  assert.equal(staleBody.error.currentVersion, 2);
  assert.equal(packs.length, 1);
  assert.equal(project.version, 2);

  // After catching up, the second device lands cleanly as version 3.
  const second = await call(env, "POST", "/projects/p1/packs", {
    body: new Uint8Array([4, 5]),
    headers: { "X-Expected-Version": "2", "X-Device-Id": "laptop-1" },
  });
  assert.equal(second.status, 201);
  assert.equal((await second.json()).pack.version, 3);

  const listed = await call(env, "GET", "/projects/p1/packs?since=1");
  const listedBody = await listed.json();
  assert.equal(listedBody.currentVersion, 3);
  assert.deepEqual(listedBody.packs.map((p) => p.version), [2, 3]);

  const pulled = await call(env, "GET", `/projects/p1/packs/${firstPack.id}`);
  assert.equal(pulled.status, 200);
  assert.equal(pulled.headers.get("X-Pack-Version"), "2");
  assert.deepEqual([...new Uint8Array(await pulled.arrayBuffer())], [1, 2, 3]);

  // Notices carry routing facts only.
  assert.equal(notices.length, 2);
  for (const notice of notices) {
    assert.deepEqual(Object.keys(notice).sort(), [
      "baseVersion", "deviceId", "packId", "projectId", "type", "version",
    ]);
  }
});

test("pack routes refuse bad input and unknown projects", async () => {
  const { env } = fakeEnv();
  const noDevice = await call(env, "POST", "/projects/p1/packs", {
    body: new Uint8Array([1]),
    headers: { "X-Expected-Version": "1" },
  });
  assert.equal(noDevice.status, 400);

  const empty = await call(env, "POST", "/projects/p1/packs", {
    body: new Uint8Array([]),
    headers: { "X-Expected-Version": "1", "X-Device-Id": "phone-1" },
  });
  assert.equal(empty.status, 400);

  const missing = await call(env, "GET", "/projects/nope/packs?since=0");
  assert.equal(missing.status, 404);

  const badSince = await call(env, "GET", "/projects/p1/packs?since=abc");
  assert.equal(badSince.status, 400);
});
