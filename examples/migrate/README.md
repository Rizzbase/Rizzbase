# Migration example

Move records and app users from Supabase or Firebase into a Rizzbase Cloud project from your own machine. The script plans first and writes nothing until you pass the apply flag. Records seal on your machine before upload, and password material is dropped during parsing, so it never leaves your machine.

## Plan a move

Export your data first, following the [migration guide](../../docs/cloud-migration.md). Then print the plan:

```sh
node examples/migrate/migrate.mjs --source supabase --file export.json
node examples/migrate/migrate.mjs --source firebase --file export.json --users auth.json
node examples/migrate/migrate.mjs --source supabase --file notes.csv
```

The plan names every collection, the target it will land in, the record count and every warning. Safe external ids stay as record ids. Ids a plain label cannot hold become stable sanitized ids, so planning the same export twice gives the same plan and rerunning an import lands on the same records.

Rename collections during the move with a mapping:

```sh
node examples/migrate/migrate.mjs --source supabase --file export.json --map '{"profiles":"users"}'
```

## Apply the move

Set the project, the secret key and the record passphrase in your shell environment. The secret key belongs on your machine or a server only, never in browser code.

```sh
export RIZZBASE_PROJECT_ID="your project id"
export RIZZBASE_SECRET_KEY="rzb_sk_..."
export RIZZBASE_RECORD_PASSPHRASE="a long record passphrase held by your app"
node examples/migrate/migrate.mjs --source supabase --file export.json --users auth.json --apply
```

The script seals each record locally, writes it with the secret key, and prints progress as it goes. One bad record does not stop the run: failures print at the end with the collection, the id and the reason, and the script exits with a failure code so automation notices. Fix the source row and rerun the same command; records that already landed are replaced under the same ids.

App users import after records, from the users file when you pass one, or from the main export when it carries an auth user list. Only email and external id travel. Every imported user sets a fresh password before signing in, because password hashes are never imported. Plan that reset message before you announce the move.

## After the move

1. Open the dashboard editor, load each collection with the record passphrase, and spot check records against the source.
2. Set the rule preset for each collection and run the preset simulator before real users sign in.
3. Keep the source export until your users have signed in and reset passwords.
