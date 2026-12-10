# Supabase Auth with Rizzbase Mini Cloud

Use Supabase for user login and Rizzbase for the encrypted project file.
The bridge belongs on your server. The browser sends its Supabase access
token to your server, your server verifies that token with Supabase, maps
the Supabase user id to one Rizzbase cloud project, then pulls, works, and
pushes with the SDK sync helper.

## Key rule

Rizzbase cloud keys are account keys, not project scoped keys. One key can
reach every project on that Rizzbase account. Keep the key in server
secrets only. Never ship it in browser code, mobile code, or a public
environment variable. The Supabase anon key is separate and does not grant
Rizzbase access.

## Flow

1. The user signs in with Supabase Auth in the app.
2. The app sends the Supabase access token to your server.
3. Your server calls Supabase `GET /auth/v1/user` with the anon key and the
   bearer token. Trust the returned user id, not a user id sent by the app.
4. Your server looks up that user id in your own mapping table. Store one
   Rizzbase project id per user, with a unique constraint on the user id.
   Create the Rizzbase project on first use and save the mapping before
   doing file work.
5. Your server calls `cloud.sync(projectId, localPath, work)`. The helper
   pulls the encrypted file, runs local work, and pushes with the version
   it pulled.
6. On `VERSION_CONFLICT`, the helper copies the changed local file aside,
   pulls the fresh cloud copy back to `localPath`, and throws with
   `conflictPath` and `freshVersion` in `error.context`. Reapply the saved
   changes to the fresh copy, then sync again. Do not force push over a
   conflict.

The free cloud allowance is account wide, so one shared app account suits a
small private beta, not open public sign up. For many users, use separate
Rizzbase accounts or wait for project scoped keys and larger plans. State
that limit plainly in your product.

## Example

[`examples/supabase-auth-bridge.mjs`](../examples/supabase-auth-bridge.mjs)
shows the server side pattern with no extra dependency. It verifies a
Supabase token, maps the user to a project through a small JSON file for
demo use, and syncs one encrypted notes project. Replace the JSON mapping
file with your database table in production, and get the project passphrase
from your secure server flow. A server that holds both the cloud key and
the passphrase can open the file, so treat that server as trusted.

Native Worker auth with Supabase tokens is a different feature. It would
need token verification against Supabase keys, user provisioning, project
ownership rules, key scoping, CORS decisions, and abuse controls. The
bridge above avoids rushing that before launch.

Sync helpers never force push over a conflict.
