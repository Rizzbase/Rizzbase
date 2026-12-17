# Waitlist demo

This demo proves the direct link slice. A browser form seals each entry before upload, a publishable key creates the record, and the dashboard lists sealed record metadata under the waitlist collection.

## Run it

1. Create a project in Rizzbase Cloud.
2. Open Cloud Keys and create a publishable key for the exact origin that will serve this page.
3. Replace the project id, publishable key and demo record passphrase in app.js.
4. Serve this folder over https, or localhost during development.
5. Submit the form, then load the waitlist collection in Cloud Keys.

The publishable key cannot read entries. Use a secret key on a server, or the dashboard session, to list sealed records. Keep the record passphrase out of server logs and never send it to Rizzbase Cloud.
