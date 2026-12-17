# Rizzbase Browser SDK

Direct link client for sealed Rizzbase Cloud records.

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

The record is sealed with AES 256 GCM in the browser before upload. The publishable key can create records in its one project from allowed origins. It cannot read, list, replace or delete records.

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

## Key safety

1. Publishable keys show once. Store the copy in your app configuration.
2. Bind every publishable key to exact https origins. Localhost http origins work for development.
3. Rotate a key from the dashboard when a team member leaves or a key leaks. Rotation revokes the old key at once.
4. Revoke a key at once when it is no longer needed.
5. Lost record passphrase means sealed records cannot be opened by Rizzbase.

## Limits in this slice

1. Publishable keys create sealed records only.
2. App user auth and rule presets are the next slice.
3. Records are sealed envelopes, not server queryable documents.
4. One sealed record is at most 64 KB.
