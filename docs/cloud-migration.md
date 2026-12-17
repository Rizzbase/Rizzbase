# Moving to Rizzbase Cloud

Internal early access slice. Public cloud announcement remains 1 January 2027.

This guide moves records and app users from Supabase or Firebase into a Rizzbase Cloud project. The move runs from your own machine with a secret key. Records are sealed on your machine before upload, so plain content never travels to the server and never rests there. App users arrive with their email and their old id, and every one of them sets a fresh password, because password hashes are never imported.

## Before you start

1. Create the Rizzbase Cloud project and a secret key in the dashboard. The secret key lives in your shell environment for the import and nowhere else.
2. Choose the record passphrase your app will hold. Every imported record is sealed with it, and losing it means the records cannot be opened again.
3. Pick the rule preset for each target collection before real users sign in. The [editor and auth guide](cloud-editor-auth.md) explains the four presets and the simulator.
4. Run a dry plan first and read the warnings. The example script in `examples/migrate` does exactly this and writes nothing until you tell it to apply.

## Export from Supabase

For table data, export each table you want to move:

1. Open the table in the Supabase dashboard and export it as CSV, or run a query in the SQL editor and download the result as JSON.
2. For a whole project, a JSON object whose keys are table names and whose values are row arrays is the cleanest shape. The importer also accepts a plain row array, a `data` wrapper from the Supabase client, and CSV text from a table export.
3. Materialize views and joins into plain rows before export. Rizzbase records are documents, so the shape you export is the shape you will read back.
4. Keep the `id` column in every export. Rows with an id keep it when it is a plain label, which keeps links and references in your app working.

For auth users, export the user list with email and id columns. Leave password columns out of the export when you can. If a password hash column rides along anyway, the importer drops it during parsing and it never leaves your machine.

## Export from Firebase

For Firestore data, export each collection as a JSON object whose keys are document ids and whose values are the document fields. The importer also accepts the Firestore REST document list shape and decodes typed values such as `stringValue` and `integerValue` into plain values for you.

Subcollections need one decision from you: flatten each subcollection into its own target collection with a name you choose, and keep the parent id as a field inside each record so the relationship survives the move.

For Firebase Auth users, export the user list as JSON with the `users` array the Firebase tools produce. Each entry carries `localId` and `email`, which is all the importer needs. Password hash and salt fields in that export are dropped during parsing and never travel.

## Plan the mapping

Parsing and planning are pure functions, so you can inspect the whole move before a single record is written:

```js
import { parseMigrationExport, planMigration } from "@rizzbase/browser";

const parsed = parseMigrationExport(exportText, "supabase");
const plan = planMigration(exportText, "supabase");

console.log(plan.totals);
console.log(plan.warnings);
```

The plan tells you, per collection, the source name, the target name and the record count, plus the exact record id each row will land with:

1. An external id that is already a plain label is preserved as the record id.
2. An external id with characters a label cannot hold, such as an email address or a path, becomes a stable sanitized id built from the cleaned text and a hash of the original. The same export always plans the same ids, so a rerun lands on the same records instead of doubling them.
3. A row with no id gets a stable id planned from its content, with a warning saying so.
4. A collection name that is not a plain label is sanitized the same way, and the plan names the target it chose.

Rename collections at import time with a mapping when the source names do not suit your app:

```js
const result = await client.importRecords({
  source: "supabase",
  data: exportText,
  collectionMap: { profiles: "users", order_items: "orders" },
  onProgress: ({ completed, total }) => {
    console.log(`${completed} of ${total}`);
  },
});
```

## Import records

Run the import from a server or your own machine with a secret key, never from browser code:

```js
import { createClient } from "@rizzbase/browser";

const client = createClient({
  projectId: process.env.RIZZBASE_PROJECT_ID,
  secretKey: process.env.RIZZBASE_SECRET_KEY,
  passphrase: process.env.RIZZBASE_RECORD_PASSPHRASE,
});

const result = await client.importRecords({
  source: "firebase",
  data: exportText,
  onProgress: ({ completed, total, failed }) => {
    console.log(`${completed} of ${total}, ${failed} failed`);
  },
});

console.log(result.imported, result.failed, result.failures);
```

Each record is sealed on your machine and then written with the secret key, which replaces a record with the same id. That makes the import safe to rerun after a network failure: records already landed are replaced with identical sealed content under the same ids, and the rest continue where they stopped. One bad record does not stop the run. Failures come back in the result with the collection, the id and the reason, so you can fix the source row and rerun.

## Import app users

App user import is secret key only and runs as its own step:

```js
const users = await client.importAppUsers("supabase", authExport);
console.log(users.sent);
```

Only the email and the external id travel. Password hashes, salts and provider secrets are dropped during parsing on your machine, because Rizzbase will not hold another provider password material and a hash from another system cannot become a Rizzbase password anyway.

That choice has one user facing consequence you must plan for: every imported app user sets a fresh password before signing in. Send each person a password reset through your app flow, or ask them to use the reset path on first visit, and say plainly in the message why a new password is needed. A short note that the app moved to a new home and passwords did not move with it earns more trust than a silent failure at the sign in form. Records that referenced the old user id keep working as data, and your app can match a signed in user to imported records by email or by the external id you stored.

## After the import

1. Open the editor, load each collection with the record passphrase, and spot check records against the source.
2. Run the preset simulator for each collection with a visitor, a guest, an owner and a different user before you announce the move.
3. Sign up a fresh app user in your app, write a record, sign out, sign in again and read it back.
4. Keep the source export until your users have signed in and reset passwords. Deleting the old project is the last step, not the first.

## Honest limits

1. Records move; behaviour does not. SQL constraints, triggers, row level security policies, Firestore rules, functions and realtime listeners have no automatic translation. Presets cover the common access shapes, and the rest is app work.
2. Relations are fields, not enforcement. A record can point at an id that does not exist, exactly as a document store allows, so validate references in your app.
3. Timestamps inside records travel as fields. Server creation and update times start at import time, so keep your own created fields when the original moment matters.
4. One sealed record is at most 64 KB. A wide row or a document with embedded history may need splitting before import, and the failure list will name each record that refused.
5. Files do not ride along. Storage buckets from Supabase or Firebase move through your own copy step, with the new locations written into the records.
6. The server cannot query sealed content, so reports that leaned on SQL aggregation or Firestore queries move into your app or into a server job that reads and opens records with the secret key.
7. Passwords never move. Budget the reset message and the support questions that follow it, because that is the one part of the move your users will feel.
