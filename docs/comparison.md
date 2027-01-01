# Rizzbase, SQLite, and SQLCipher

Rizzbase is a local encrypted document database. It is not a replacement for SQLite in general. It is a narrower tool
for a specific job: private, offline, personal data stored as JSON documents
in an encrypted local Project, with no account and no hosted database.

Choose based on the shape of your data and the guarantees you need.

## Choose SQLite when

- You need mature SQL, ad hoc queries, triggers, views, or mature query
  planning.
- Your data is large, highly relational, or accessed by many tools.
- You need decades of production history, broad language support, and a huge
  ecosystem.
- Encryption at rest is not required, or your platform already provides the
  protection you need.

SQLite is the default embedded database for good reason. If SQL fits your
problem, start there.

## Choose SQLCipher when

- You need SQLite and SQL, and you also need transparent database encryption.
- You want a mature encrypted SQLite build with established platform support.
- Your application already depends on SQLite tooling, migrations, or drivers.

SQLCipher keeps the SQLite model and adds encryption. For relational data that
must be encrypted, it is usually the safer and more capable choice today.

## Choose Rizzbase when

- The data belongs to one person or one device first: a journal, notes, a
  personal tracker, field records, or an offline tool.
- An offline business app needs schemas, constraints, joins and grouped
  aggregates inside the encrypted file, without backend rent.
- You want encryption by default in the file format, not as an optional layer.
- You want one portable encrypted Project you can copy, back up, and reopen
  with a passphrase, without creating an account or running a server.
- A small API matters more than SQL: Collections, Documents, filtered
  queries, ordering, limits, and optional encrypted indexes.

That is the niche Rizzbase is built for: encrypted personal and offline data.

## Honest limits

- Rizzbase has no SQL parser and no general multi-request transactions. Relations add required, unique and foreign key constraints, named relations, inner and left joins, and grouped aggregates inside the encrypted project. That is narrower than relational SQL.
  A bounded atomic batch API exists for Collection and Document mutations.
- Queries decrypt and scan in memory, and writes rewrite the file. Queries scan the Project. Optional indexes can narrow candidate Documents,
  but they do not turn Rizzbase into a seek based relational engine.
- V1 Projects are limited to a 64 MiB encoded file. V2 is a preview format;
  full Project open and mutations still materialize the Project in memory.
- There is no hosted sync, realtime service, multi-user access, or passphrase
  recovery in the local SDKs.
- SQLite and SQLCipher have far longer production histories and wider tool
  support. Rizzbase should earn trust in its narrow niche, not by claiming to
  replace them.

## Side by side

| Need | SQLite | SQLCipher | Rizzbase |
| --- | --- | --- | --- |
| Data model | Relational tables | Relational tables | JSON Documents in Collections |
| Query language | SQL | SQL | Filter, order, and limit API |
| Encryption at rest | Not built in | Built in | Built in, AES-256-GCM |
| Account or server | None | None | None |
| Joins and constraints | Yes, full SQL | Yes, full SQL | Schemas, foreign keys, named relations, inner and left joins, grouped aggregates |
| Best fit | General embedded data | Encrypted relational data | Encrypted personal and offline data |
| Maturity | Very mature | Mature | Young, narrow scope |

If you need mature SQL, use SQLite or SQLCipher. If you need a private
local encrypted file with schemas, constraints, joins and aggregates for an
offline business app, try Rizzbase.
