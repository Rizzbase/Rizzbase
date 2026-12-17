# Rizzbase Cloud direct link quickstart

Internal early access slice. Public cloud announcement remains 1 January 2027.

## Five minute waitlist

1. Sign in to Rizzbase Cloud and create a project.
2. Open Cloud Keys, choose the project, and create a publishable key for the exact origin of your web app.
3. Copy the key once into app configuration.
4. Install or copy the browser SDK from `sdk/browser`.
5. Seal and submit entries from the browser.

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

Entries land as sealed records. Open Cloud Keys, choose the project, load the waitlist collection, and see record metadata. Content stays sealed.

## Read entries on a server

Create a secret key in the dashboard. Store it in server secrets only.

```js
const client = createClient({
  projectId: process.env.RIZZBASE_PROJECT_ID,
  secretKey: process.env.RIZZBASE_SECRET_KEY,
  passphrase: process.env.RIZZBASE_RECORD_PASSPHRASE,
});

const entries = await client.list("waitlist");
```

## Safety rules

1. Publishable keys create sealed records only. They cannot read, list, replace or delete.
2. Bind publishable keys to exact https origins. Localhost http works for development.
3. Secret keys never ship in browser or mobile code.
4. Rotate keys when people leave or a key leaks. Rotation revokes the old key at once.
5. Lost record passphrase means Rizzbase cannot open sealed records.
6. App user auth and rule presets come next. Until then, do not use a publishable key for private user reads.
