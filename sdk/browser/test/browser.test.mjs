import assert from "node:assert/strict";
import test from "node:test";
import {
  createClient,
  parseMigrationExport,
  planMigration,
  sealRecord,
  unsealRecord,
} from "../index.js";

test("seal and unseal round trip with AES GCM", async () => {
  const sealed = await sealRecord(
    { email: "ada@example.com" },
    "correct horse battery staple"
  );
  assert.equal(sealed.includes("ada@example.com"), false);
  assert.deepEqual(
    await unsealRecord(sealed, "correct horse battery staple"),
    { email: "ada@example.com" }
  );
  await assert.rejects(
    unsealRecord(sealed, "wrong horse battery staple"),
    /could not be opened/
  );
});

test("publishable client creates a sealed record", async () => {
  const calls = [];
  const client = createClient({
    projectId: "p1",
    publishableKey: "rzb_pk_test",
    passphrase: "correct horse battery staple",
    baseUrl: "https://api.example.test////",
    fetch: async (url, init) => {
      calls.push({ url, init });
      return Response.json(
        {
          record: {
            id: "ada",
            projectId: "p1",
            collection: "waitlist",
            sizeBytes: 200,
            version: 1,
            createdAt: "2026-12-17",
            updatedAt: "2026-12-17",
          },
        },
        { status: 201 }
      );
    },
  });
  const record = await client.put("waitlist", "ada", { email: "ada@example.com" });
  assert.equal(record.id, "ada");
  assert.equal(
    calls[0].url,
    "https://api.example.test/projects/p1/collections/waitlist/records"
  );
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["X-Api-Key"], "rzb_pk_test");
  assert.equal(calls[0].init.body.includes("ada@example.com"), false);
});

test("secret client put get list delete uses server routes", async () => {
  const sealed = await sealRecord({ note: "private" }, "correct horse battery staple");
  const methods = [];
  const client = createClient({
    projectId: "p1",
    secretKey: "rzb_sk_test",
    passphrase: "correct horse battery staple",
    fetch: async (url, init) => {
      methods.push(init.method);
      if (init.method === "PUT") {
        return Response.json({ record: { id: "one", version: 1 } }, { status: 201 });
      }
      if (init.method === "DELETE") {
        return Response.json({ record: { id: "one", collection: "notes", deleted: true } });
      }
      if (url.includes("?limit=")) {
        return Response.json({ records: [{ id: "one", sealed, version: 1 }] });
      }
      return Response.json({ record: { id: "one", sealed, version: 1 } });
    },
  });
  await client.put("notes", "one", { note: "private" });
  assert.deepEqual((await client.get("notes", "one")).value, { note: "private" });
  assert.deepEqual((await client.list("notes"))[0].value, { note: "private" });
  assert.equal((await client.delete("notes", "one")).deleted, true);
  assert.deepEqual(methods, ["PUT", "GET", "GET", "DELETE"]);
});

test("app auth sets the session and records ride it", async () => {
  const sealed = await sealRecord({ note: "mine" }, "correct horse battery staple");
  const calls = [];
  const client = createClient({
    projectId: "p1",
    publishableKey: "rzb_pk_test",
    passphrase: "correct horse battery staple",
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith("/app-auth/signup")) {
        return Response.json(
          {
            user: { id: "u1", email: "ada@example.com" },
            session: { token: "rzb_app_one", expiresAt: "2027-01-01" },
          },
          { status: 201 }
        );
      }
      if (url.endsWith("/app-auth/me")) {
        return Response.json({ user: { id: "u1", email: "ada@example.com" } });
      }
      if (init.method === "PUT") {
        return Response.json({ record: { id: "one", version: 1 } }, { status: 201 });
      }
      if (init.method === "DELETE") {
        return Response.json({ record: { id: "one", collection: "notes", deleted: true } });
      }
      if (url.includes("?limit=")) {
        return Response.json({ records: [{ id: "one", sealed, version: 1 }] });
      }
      return Response.json({ record: { id: "one", sealed, version: 1 } });
    },
  });

  const signed = await client.auth.signUp("Ada@Example.com", "a long password");
  assert.equal(signed.user.id, "u1");
  assert.equal(client.getSession().token, "rzb_app_one");
  assert.equal(calls[0].init.headers["X-Api-Key"], "rzb_pk_test");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    email: "ada@example.com",
    password: "a long password",
  });

  await client.put("notes", "one", { note: "mine" });
  assert.equal(calls[1].init.method, "PUT");
  assert.equal(calls[1].init.headers["X-Api-Key"], "rzb_app_one");
  assert.equal(calls[1].init.body.includes("mine"), false);

  assert.deepEqual((await client.get("notes", "one")).value, { note: "mine" });
  assert.deepEqual((await client.list("notes"))[0].value, { note: "mine" });
  assert.equal((await client.delete("notes", "one")).deleted, true);
  assert.equal((await client.auth.me()).email, "ada@example.com");
  for (const call of calls.slice(2)) {
    assert.equal(call.init.headers["X-Api-Key"], "rzb_app_one");
  }
});

test("anonymous upgrade logout and reset use the right keys", async () => {
  const calls = [];
  const client = createClient({
    projectId: "p1",
    publishableKey: "rzb_pk_test",
    passphrase: "correct horse battery staple",
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith("/app-auth/anonymous")) {
        return Response.json({
          user: { id: "anon1", anonymous: true },
          session: { token: "rzb_app_anon", expiresAt: "2027-01-01" },
        });
      }
      if (url.endsWith("/app-auth/upgrade")) {
        return Response.json({
          user: { id: "anon1", email: "ada@example.com" },
          session: { token: "rzb_app_upgraded", expiresAt: "2027-01-01" },
        });
      }
      if (url.endsWith("/app-auth/login")) {
        return Response.json({
          user: { id: "anon1", email: "ada@example.com" },
          session: { token: "rzb_app_login", expiresAt: "2027-01-01" },
        });
      }
      return Response.json({ ok: true });
    },
  });

  await client.auth.signInAnonymously();
  assert.equal(calls[0].init.body, "{}");
  const upgraded = await client.auth.upgrade({ email: "ada@example.com", password: "a long password" });
  assert.equal(upgraded.user.id, "anon1");
  assert.equal(calls[1].init.headers["X-Api-Key"], "rzb_app_anon");
  assert.equal(client.getSession().token, "rzb_app_upgraded");

  await client.auth.signOut();
  assert.equal(calls[2].url.endsWith("/app-auth/logout"), true);
  assert.equal(calls[2].init.headers["X-Api-Key"], "rzb_app_upgraded");
  assert.equal(client.getSession(), null);
  await assert.rejects(client.auth.me(), /Sign in first/);

  await client.auth.signIn("ada@example.com", "a long password");
  assert.equal(calls[3].init.headers["X-Api-Key"], "rzb_pk_test");
  client.setSession(null);
  assert.equal(client.getSession(), null);
  client.setSession("rzb_app_manual");
  assert.equal(client.getSession().token, "rzb_app_manual");
  assert.throws(() => client.setSession("rzb_pk_nope"), /not an app session/);

  await client.auth.resetPassword({ token: "reset-token", password: "a fresh password" });
  const reset = calls[calls.length - 1];
  assert.equal(reset.url.endsWith("/app-auth/password-reset"), true);
  assert.equal(reset.init.headers["X-Api-Key"], "rzb_pk_test");
  assert.deepEqual(JSON.parse(reset.init.body), {
    token: "reset-token",
    password: "a fresh password",
  });
});

test("migration parsing covers supabase shapes and csv", () => {
  const tableObject = parseMigrationExport(
    {
      notes: [{ id: "n1", text: "hello" }],
      tasks: [{ id: 7, done: true }],
    },
    "supabase"
  );
  assert.deepEqual(
    tableObject.collections.map((entry) => entry.name),
    ["notes", "tasks"]
  );
  assert.equal(tableObject.collections[1].records[0].externalId, "7");

  const wrapped = parseMigrationExport(
    JSON.stringify({ data: [{ id: "a", text: "one" }] }),
    "supabase"
  );
  assert.equal(wrapped.collections[0].name, "records");
  assert.equal(wrapped.collections[0].records[0].data.text, "one");

  const csv = parseMigrationExport(
    'id,title,count,done\nrow-1,"hello, world",3,true\nrow-2,plain,4,false\n',
    "supabase"
  );
  assert.equal(csv.collections[0].records[0].externalId, "row-1");
  assert.equal(csv.collections[0].records[0].data.title, "hello, world");
  assert.equal(csv.collections[0].records[0].data.count, 3);
  assert.equal(csv.collections[0].records[1].data.done, false);
});

test("migration parsing covers firebase maps documents and auth users", () => {
  const parsed = parseMigrationExport(
    {
      notes: {
        docA: { text: "one" },
        "weird/id": { text: "two" },
      },
      users: [
        {
          localId: "fb1",
          email: "Ada@Example.com",
          passwordHash: "never travel",
          salt: "never travel",
        },
      ],
    },
    "firebase"
  );
  assert.equal(parsed.collections[0].name, "notes");
  assert.equal(parsed.collections[0].records.length, 2);
  assert.deepEqual(parsed.users, [
    { email: "ada@example.com", externalId: "fb1", passwordResetRequired: true },
  ]);
  assert.equal(JSON.stringify(parsed).includes("never travel"), false);
  assert.equal(parsed.warnings.some((warning) => warning.includes("reset")), true);

  const documents = parseMigrationExport(
    {
      documents: [
        {
          name: "projects/demo/databases/(default)/documents/notes/docA",
          fields: {
            text: { stringValue: "hello" },
            count: { integerValue: "3" },
            tags: { arrayValue: { values: [{ stringValue: "a" }] } },
          },
        },
      ],
    },
    "firebase"
  );
  assert.equal(documents.collections[0].name, "notes");
  assert.deepEqual(documents.collections[0].records[0].data, {
    text: "hello",
    count: 3,
    tags: ["a"],
  });
});

test("migration plan keeps safe ids and sanitizes the rest stably", () => {
  const input = {
    "my notes!": [
      { id: "safe-id.1", text: "keep" },
      { id: "user@example.com", text: "sanitize" },
      { text: "no id at all" },
    ],
  };
  const first = planMigration(input, "generic");
  const second = planMigration(input, "generic");
  assert.deepEqual(first, second);
  assert.match(first.collections[0].collection, /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/);
  assert.equal(first.collections[0].records[0].id, "safe-id.1");
  assert.match(first.collections[0].records[1].id, /^user_example\.com_[0-9a-f]{16}$/);
  assert.match(first.collections[0].records[2].id, /^mig_[0-9a-f]{24}$/);
  assert.equal(first.totals.records, 3);
});

test("import records seals on the client and reports progress", async () => {
  const calls = [];
  const progress = [];
  const client = createClient({
    projectId: "p1",
    secretKey: "rzb_sk_test",
    passphrase: "correct horse battery staple",
    fetch: async (url, init) => {
      calls.push({ url, init });
      return Response.json({ record: { id: "x", version: 1 } }, { status: 201 });
    },
  });
  const result = await client.importRecords({
    source: "supabase",
    data: { notes: [{ id: "n1", text: "secret words" }, { id: "n2", text: "more" }] },
    collectionMap: { notes: "imported_notes" },
    onProgress: (event) => progress.push(event),
  });
  assert.equal(result.imported, 2);
  assert.equal(result.failed, 0);
  assert.equal(calls[0].init.method, "PUT");
  assert.equal(
    calls[0].url.endsWith("/collections/imported_notes/records/n1"),
    true
  );
  assert.equal(calls[0].init.headers["X-Api-Key"], "rzb_sk_test");
  assert.equal(JSON.stringify(calls).includes("secret words"), false);
  assert.deepEqual(
    progress.map((event) => [event.completed, event.total]),
    [
      [1, 2],
      [2, 2],
    ]
  );
});

test("import app users is secret only and strips password material", async () => {
  const publishable = createClient({
    projectId: "p1",
    publishableKey: "rzb_pk_test",
    passphrase: "correct horse battery staple",
    fetch: async () => Response.json({ ok: true }),
  });
  await assert.rejects(
    publishable.importAppUsers("firebase", [{ email: "ada@example.com" }]),
    /secret key/
  );

  const calls = [];
  const client = createClient({
    projectId: "p1",
    secretKey: "rzb_sk_test",
    passphrase: "correct horse battery staple",
    fetch: async (url, init) => {
      calls.push({ url, init });
      return Response.json({ imported: 1, resetRequired: 1 }, { status: 201 });
    },
  });
  const result = await client.importAppUsers("firebase", {
    users: [
      {
        localId: "fb1",
        email: "ada@example.com",
        passwordHash: "never travel",
        salt: "never travel",
      },
    ],
  });
  assert.equal(result.sent, 1);
  assert.equal(calls[0].url.endsWith("/projects/p1/app-users/import"), true);
  assert.equal(calls[0].init.headers["X-Api-Key"], "rzb_sk_test");
  assert.equal(calls[0].init.body.includes("never travel"), false);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    source: "firebase",
    users: [
      { email: "ada@example.com", externalId: "fb1", passwordResetRequired: true },
    ],
  });
});

test("offline queue seals before storage and flushes in order", async () => {
  const store = new Map();
  const queueStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
  };
  let online = false;
  const sent = [];
  const client = createClient({
    projectId: "p1",
    publishableKey: "rzb_pk_test",
    passphrase: "correct horse battery staple",
    queueStorage,
    fetch: async (url, init) => {
      if (!online) throw new Error("network down");
      sent.push(JSON.parse(init.body).id);
      return Response.json({ record: { id: JSON.parse(init.body).id, version: 1 } }, { status: 201 });
    },
  });
  const queued = await client.put("notes", "one", { text: "private one" }, { queueWhenOffline: true });
  assert.equal(queued.queued, true);
  await client.enqueuePut("notes", "two", { text: "private two" });
  assert.equal(client.queueStatus().length, 2);
  assert.equal([...store.values()].join("").includes("private one"), false);
  const failed = await client.flushQueue();
  assert.equal(failed.sent, 0);
  assert.equal(failed.remaining, 2);
  online = true;
  const flushed = await client.flushQueue();
  assert.deepEqual(flushed, { sent: 2, remaining: 0, failed: null });
  assert.deepEqual(sent, ["one", "two"]);
});
