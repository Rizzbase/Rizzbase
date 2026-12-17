import assert from "node:assert/strict";
import test from "node:test";
import { createClient, sealRecord, unsealRecord } from "../index.js";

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
