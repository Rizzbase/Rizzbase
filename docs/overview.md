# What is Rizzbase?

Rizzbase is a local-first database. A Project is encrypted on your device and
can be stored as either a V1 `.rizz` file or a V2 `.rizz` directory. There is no
hosted database, account service, or realtime connection.

## What ships

- **Go engine and CLI** — the source of truth for encryption, storage, queries,
  and Project mutations.
- **Official Go, Node.js, and Python SDKs** — thin clients for the engine
  protocol. The Go engine also exposes an in-process core API.
- **Rizzbase Studio** — a Wails desktop application that opens local V1 files
  and V2 directories, creates either format, restores JSON backups, and copies
  V1 Projects to a new V2 destination.
- **Web preview** — sample-data screens only. The browser UI does not access
  local `.rizz` Projects.

V2 is a preview format. Its 64 KiB authenticated pages and copy-on-write
manifest raise the format limit, and its query path streams documents with
bounded result memory. Full-project open, edits, and JSON backup export still
materialize the Project. See [V2 storage](#/docs/format-v2) and
[project scaling and release gates](#/docs/project-scaling).

## Vocabulary

| Word | Means |
| --- | --- |
| Project | An encrypted database stored in a V1 file or V2 directory |
| Lobby | A named collection with a generated ID |
| Yap | A JSON document with an ID chosen by the caller |
| Event | An append-only activity record with an engine timestamp |
| Time series collection | Timestamped numeric points with range, latest, aggregate, downsample and retention operations |
| Field | A value inside a JSON document |

```text
Project
├── general (Lobby)
│   ├── welcome (Yap)
│   └── rules (Yap)
└── users (Lobby)
    └── mika (Yap)
```

Lobbies group related records such as users or messages. Yaps accept JSON
objects, arrays, strings, numbers, booleans, and `null`; their IDs are unique
within a Lobby. Deleting a Lobby also deletes its Yaps in the same mutation.

## Data flow and limits

```text
Your app (SDK or Studio)
        │ private request
        ▼
Go engine / core API
        │ encrypt, validate, and publish
        ▼
V1 encrypted file or V2 encrypted page directory
```

The SDKs do not host a server. CLI and SDK passphrases travel in the request
body on stdin, not in command-line arguments or environment variables. Studio
keeps its passphrase in process memory until the Project is closed or Studio
exits.

V1 remains limited to a 64 MiB encoded file. V2 has a theoretical manifest
boundary of 65,536 pages (4 GiB plaintext), but that is not an end-to-end
capacity promise: open and mutations still materialize the complete Project.
Plaintext JSON backups are limited to 64 MiB. Relations provide constraints, named relations, inner and left joins, and grouped aggregates inside the encrypted project, without a SQL parser. Rizzbase has no multi-user service or hosted backups in the local SDKs.

Optional persistent indexes are stored in an encrypted sidecar, not in the
Project document: `<project>.rizz.indexes` beside a V1 file, or `indexes.rizz`
inside a V2 directory. The sidecar is encrypted with the Project passphrase
and duplicates each indexed scalar value with its Lobby and Yap IDs, so total
on-disk size grows roughly in proportion to the number of indexed entries and
indexes. At most 16 indexes and 50,000 entries in total are supported, and
only scalar values (string, number, boolean, or `null`) are indexed. Queries still decrypt the Project container (V2 streams it and does not seek
directly to Lobby pages); a usable index narrows a provable equality or
range filter to candidate Yaps verified against their documents, and any
field without a usable index falls back to scanning, with identical results. A stale sidecar is
rebuilt automatically before it is used. See
[Indexes](#/docs/cli) in the CLI reference for the operations and limits.

For positioning against relational tools, read the
[comparison with SQLite and SQLCipher](comparison.md). In short: SQL belongs
to SQLite, encrypted SQL belongs to SQLCipher, and Rizzbase is for encrypted
personal and offline JSON data.

Encrypted time series collections store measurements in the same project file. See [time series collections](time-series.md).

Relational schemas add required, unique and foreign key constraints, joins and aggregates. See [relational strengths](relations.md).

For installation, start with the [engine installation guide](#/docs/installation)
and then choose a [Go](#/docs/go-sdk), [Node.js](#/docs/node-sdk), or
[Python](#/docs/python-sdk) SDK. For the desktop application, see
[Rizzbase Studio](#/docs/studio). For security assumptions and limits, read
[Security and limits](#/docs/security).
