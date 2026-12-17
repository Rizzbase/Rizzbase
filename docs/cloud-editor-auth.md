# Cloud editor and app auth

Internal early access slice. Public cloud announcement remains 1 January 2027.

This guide covers three things that ship together: the record editor in the dashboard, app user auth for your own product, and the rule presets that decide what an app user may touch. Records stay sealed the whole way. The server stores ciphertext and routing facts only, so every content view in the editor opens records in your browser with a passphrase you supply there.

## The editor is desktop first

The editor is built for a wide screen first, because record work is table work. On a desktop you get three panes side by side:

1. Collections on the left, with the rule preset shown beside each name.
2. Records in the middle, as rows you can scan, sort and select.
3. An inspector on the right, showing the open record as formatted JSON with its id, version and timestamps.

On a phone the same panes stack in that order, and the inspector opens over the list. Nothing is hidden on a small screen, but bulk selection, side by side comparison and keyboard shortcuts belong to the desktop layout. Plan data cleanup sessions at a desk.

Keyboard habits worth learning:

1. Press the slash key to jump into the query box.
2. Use the arrow keys to move through record rows.
3. Press Enter to open the focused record in the inspector.
4. Press Escape to close the inspector and return to the list.

## Query syntax

The query box filters the records already loaded and opened in your browser. It never sends your search words to the server, and it cannot search records you have not loaded. Load the collection, supply the record passphrase, then query locally.

Each condition names a field, an operator and a value:

```text
email contains ada
age >= 18
status = paid
status != refunded
joinedAt after 2026-01-01
profile.city = Jos
tags contains beta
```

Join conditions with words:

```text
status = paid and age >= 18
plan = free or plan = trial
status = paid and (city = Jos or city = Abuja)
```

Sort and trim the result at the end:

```text
status = paid sort by joinedAt desc limit 50
sort by name asc
```

Rules of the syntax:

1. Field names follow dots into nested objects, as in `profile.city`.
2. Text comparison ignores letter case unless you quote the value, as in `status = "Paid"`.
3. The operators are `=`, `!=`, `>`, `>=`, `<`, `<=`, `contains`, `starts` and `exists`.
4. Dates compare as calendar dates when the field holds an ISO date string.
5. A field that is missing fails every condition except `exists` with the value `false`, written as `nickname exists false`.
6. A query that cannot be read is refused with the position of the problem. Nothing runs halfway.

Because querying happens after unsealing in the browser, a large collection loads in pages and the query covers the loaded pages. The editor says plainly how many records are loaded, so a quiet result never pretends to cover the whole collection.

## App user auth

Your app users are separate from your Rizzbase account. They belong to one project, they sign in through your app, and they hold a session token that starts with `rzb_app_`. The publishable key starts auth from the browser. The session token then carries record access under the rule preset of each collection.

```js
import { createClient } from "@rizzbase/browser";

const client = createClient({
  projectId: "your project id",
  publishableKey: "rzb_pk_...",
  passphrase: "a long record passphrase held by your app",
});

const { user, session } = await client.auth.signUp("ada@example.com", "a long password");
await client.put("notes", "first", { text: "hello" });
const notes = await client.list("notes");
```

The full surface:

1. `client.auth.signUp(email, password)` creates an app user and signs that user in.
2. `client.auth.signIn(email, password)` signs an existing app user in.
3. `client.auth.signInAnonymously()` creates a guest user with no email, so a person can start before committing.
4. `client.auth.upgrade(email, password)` turns the current guest into a full account. The user id stays the same, so records written as a guest stay attached.
5. `client.auth.me()` returns the signed in app user.
6. `client.auth.signOut()` revokes the session on the server and clears it from the client.
7. `client.auth.resetPassword(token, password)` completes a password reset with a reset token your app delivered to the user.
8. `client.setSession(token)` restores a session you stored, and `client.setSession(null)` clears it.

Every sign in answer carries the user and a session with a token and an expiry time. The SDK keeps the token in memory and sends it in the `X-Api-Key` header for record calls. Storing the token between page loads is your choice and your risk: treat it like a password, keep it out of logs, and clear it on sign out. When a call answers that the session has expired, send the person through sign in again.

A publishable key still creates records only. Signing in is what unlocks reads, and only where the preset allows them. A secret key on a server keeps full record access for admin work, imports and support tooling.

## Rule presets

Each collection carries one preset. Presets are the whole rule language in this slice: there is no custom expression editor yet, and that limit is deliberate while the presets prove themselves.

1. `private` means a signed in user creates, reads, replaces and deletes only records that user owns. Other users see nothing. Guests and publishable keys create nothing here beyond what sign in allows, so a private collection is the right home for notes, drafts and personal data.
2. `public_write_private_read` means anyone may create a record, including a guest or a publishable key with no sign in at all, while reads stay private to the owning signed in user and to your secret key. Waitlists, feedback boxes and order requests fit here. A record created with no signed in user can be read by your secret key only.
3. `shared_workspace` means every signed in user of the project can create, read, replace and delete every record in the collection. Team boards and shared lists fit here. Guests get no access, so ask for sign in before showing the workspace.
4. `admin_only` means app users get nothing at all. Only your secret key and the dashboard reach the collection. Pricing tables you publish from a server, internal flags and import staging fit here.

Ownership is stamped by the server from the session, never trusted from the record body. A user cannot claim another user record by writing a matching field inside the sealed content, because the server reads ownership from its own routing facts and the content stays sealed.

## The preset simulator

Before you save a preset change, run it through the simulator in the editor. Pick a preset, pick an actor, pick an action, and the simulator answers allowed or refused with the reason in plain words.

Actors you can test:

1. A visitor with only the publishable key.
2. A guest signed in anonymously.
3. The user who owns the record.
4. A different signed in user.
5. Your secret key on a server.

Actions you can test are create, read one, list, replace and delete. Try the pairs that matter before real users arrive: a different user reading a private record, a visitor listing a feedback collection, a guest opening a shared workspace. The simulator runs the same preset table the server enforces, so what it refuses in the editor is what the API refuses in production.

Changing a preset takes effect for the next request. Records keep their owners, so moving a collection from `shared_workspace` to `private` immediately hides every record from everyone except its owner. Run the simulator first and tell your users before you tighten a live collection.

## Honest limits

1. Email and password plus guest sign in are the whole auth surface in this slice. Social sign in, magic links and passkeys are not here yet.
2. Email verification mail is not part of this slice. If your product needs a verified address before granting access, gate that in your own flow until verification ships.
3. Presets are fixed. Per field rules, group membership rules and time based rules wait for a later slice.
4. Record content is sealed, so the server cannot filter, sort or search by field. Queries run in the browser over loaded records, and list calls return sealed envelopes in storage order.
5. One sealed record is at most 64 KB, and a list call returns at most 100 records at a time.
6. A lost record passphrase means sealed records cannot be opened by Rizzbase, by the editor or by anyone else. Keep the passphrase in your app configuration and back it up like a key.
7. The passphrase model suits app held secrets. It is not per user encryption: every signed in user of your app shares the record passphrase your app ships, so the preset and the session are the access boundary, not the seal alone.

## Where to go next

1. The [direct link quickstart](cloud-direct-link.md) shows the publishable key flow end to end.
2. The [migration guide](cloud-migration.md) covers moving records and app users from Supabase or Firebase.
3. The browser SDK README in `sdk/browser` lists every method with its exact shape.
