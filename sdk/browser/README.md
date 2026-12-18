# Rizzbase Browser SDK

Direct link client for sealed Rizzbase Cloud records, with app user auth and migration helpers.

## Browser waitlist

Create a project in the Rizzbase Cloud dashboard. Create a publishable key for the exact browser origin. Then:

```js
import { createClient } from "@rizzbase/browser";

const client = createClient({
  projectId: "your project id",
  publishableKey: "rzb_pk_...",
  passphrase: "a long record passphrase held by your app",
});

await client.put("waitlist", null, {
  email: "ada@example.com",
  joinedAt: new Date().toISOString(),
});
```

The record is sealed with AES 256 GCM in the browser before upload. The publishable key can create records in its one project from allowed origins. It cannot read, list, replace or delete records by itself.

## App user auth

Sign your own app users in through the same client. The publishable key starts auth, and the app session that comes back carries record access under the rule preset of each collection.

```js
const { user, session } = await client.auth.signUp("ada@example.com", "a long password");
await client.put("notes", "first", { text: "hello" });
const notes = await client.list("notes");
const me = await client.auth.me();
await client.auth.signOut();
```

The auth surface:

1. `client.auth.signUp(email, password)` creates an app user and signs that user in.
2. `client.auth.signIn(email, password)` signs an existing app user in.
3. `client.auth.signInAnonymously()` creates a guest user with no email.
4. `client.auth.upgrade(email, password)` turns the current guest into a full account with the same user id, so guest records stay attached.
5. `client.auth.me()` returns the signed in app user.
6. `client.auth.signOut()` revokes the session on the server and clears it from the client.
7. `client.auth.resetPassword(token, password)` completes a password reset with a reset token your app delivered.
8. `client.setSession(token)` restores a stored session, `client.setSession(null)` clears it, and `client.getSession()` reads the current one.

With a session held, `put` writes through the replace route, and `get`, `list` and `delete` ride the session under the collection preset. The four presets are `private`, `public_write_private_read`, `shared_workspace` and `admin_only`. The editor guide in `docs/cloud-editor-auth.md` explains each preset and the simulator that tests them.

Store a session token like a password. The SDK keeps it in memory only, so persistence between page loads is your choice and your risk.

## Offline queue

Local records can wait for network without storing plain content. The queue seals each record before storage, keeps order, and stops at the first failed send during flush.

```js
await client.put("notes", "one", { text: "private" }, { queueWhenOffline: true });
await client.enqueuePut("notes", "two", { text: "also private" });
console.log(client.queueStatus());
window.addEventListener("online", () => client.flushQueue());
```

Queue storage defaults to browser local storage when available. Pass `queueStorage` with `getItem` and `setItem` to use your own store. A queued publishable write still creates only, so a repeated id can fail on flush and stays queued for your app to resolve.

## Server records

Use a secret key on a server only:

```js
import { createClient } from "@rizzbase/browser";

const client = createClient({
  projectId: process.env.RIZZBASE_PROJECT_ID,
  secretKey: process.env.RIZZBASE_SECRET_KEY,
  passphrase: process.env.RIZZBASE_RECORD_PASSPHRASE,
});

const records = await client.list("waitlist");
await client.put("notes", "one", { text: "private" });
const note = await client.get("notes", "one");
await client.delete("notes", "one");
```

Never ship a secret key in browser or mobile code. The SDK refuses secret keys when a browser window exists, and the API refuses secret keys sent with a browser Origin header.

## Migration helpers

Parse and plan an export from Supabase, Firebase or a plain JSON or CSV source before writing anything:

```js
import { parseMigrationExport, planMigration } from "@rizzbase/browser";

const parsed = parseMigrationExport(exportText, "supabase");
const plan = planMigration(exportText, "firebase");
console.log(plan.totals, plan.warnings);
```

Safe external ids are preserved as record ids. Ids a plain label cannot hold become stable sanitized ids, so the same export always plans the same move. Password material is dropped during parsing and never leaves your machine.

Import from a server or your own machine with a secret key. Records seal on your machine before upload:

```js
const result = await client.importRecords({
  source: "supabase",
  data: exportText,
  collectionMap: { profiles: "users" },
  onProgress: ({ completed, total }) => console.log(completed, total),
});

const users = await client.importAppUsers("firebase", authExport);
```

`importRecords` reports imported and failed counts with a failure list, and a rerun is safe because planned ids land on the same records. `importAppUsers` is secret key only, sends email and external id only, and every imported user sets a fresh password because password hashes are never imported. The full walkthrough lives in `docs/cloud-migration.md`, with a runnable script in `examples/migrate`.

## Key safety

1. Publishable keys show once. Store the copy in your app configuration.
2. Bind every publishable key to exact https origins. Localhost http origins work for development.
3. Rotate a key from the dashboard when a team member leaves or a key leaks. Rotation revokes the old key at once.
4. Revoke a key at once when it is no longer needed.
5. Lost record passphrase means sealed records cannot be opened by Rizzbase.

## Limits in this slice

1. A publishable key alone creates sealed records only. Reads need an app session the preset allows, or a secret key.
2. Rule presets are fixed. There is no custom rule language yet.
3. Records are sealed envelopes, not server queryable documents. Queries run in the browser over loaded records.
4. One sealed record is at most 64 KB, and one list call returns at most 100 records.
5. Social sign in, magic links and email verification mail are not part of this slice.
