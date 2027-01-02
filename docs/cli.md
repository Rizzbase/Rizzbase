# CLI + engine reference

The `rizzbase` executable is the whole database. SDKs are thin wrappers around it. Learn this protocol and you can drive Rizzbase from any language.

## Calling convention

- Engine requests use no subcommands or flags. Usage is:
```text
rizzbase < request.json
```
- `rizzbase --version` writes one JSON object and exits 0 without reading stdin:
  `{"version":"1.4.0","projectFormatVersion":2}`. `version` is injected at
  build time and defaults to `1.4.0`; `projectFormatVersion` is the highest
  project format supported by that engine.
- `rizzbase --help` prints usage. Other extra argv is an error (exit 2).
- Reads **one** JSON object from stdin (max 64 KiB), writes **one** JSON object to stdout.
- One operation per process. Exit 0 on success, 1 on failure.
- Passphrase goes in the JSON body on stdin for project operations. It is optional for structural-only `doctor`; never pass it as an argument.

## Request shape

```json
{
  "operation": "yap.create",
  "path": "./my-project.rizz",
  "passphrase": "obtain-privately",
  "lobbyId": "LOBBY-ID",
  "yapId": "welcome",
  "data": { "message": "hello" }
}
```

| Field | Required for | Notes |
| --- | --- | --- |
| `operation` | all | See table below |
| `path` | all | Must end in `.rizz` |
| `passphrase` | all except `doctor` | Private stdin only; omit on `doctor` for structural checks only |
| `name` | `create`, `create.paged`, `lobby.create` | Project or Lobby display name |
| `backupPath` | `project.import` | Validated `.json` backup; must differ from `path` |
| `destinationPath` | `project.migrate` | New `.rizz` directory destination; must differ from `path` |
| `mutations` | `project.batch` | Ordered array of 1–100 Lobby/Yap create, update, and delete operations |
| `lobbyId` | `lobby.delete`, all `yap.*` | Generated Lobby ID |
| `yapId` | `yap.create/get/update/delete` | 1–128 bytes, caller-chosen |
| `data` | `yap.create`, `yap.update` | Valid JSON value |
| `query` | `yap.query` | `{ "where": [...], "orderBy": {...}, "limit": n }` |
| `indexName` | `index.create`, `index.drop` | 1–64 bytes, starts with a letter, then letters, digits, `_`, or `-` |
| `fieldPath` | `index.create` | Dot-separated object field path, at most 8 segments |
| `lockWaitMs` | write operations | Optional bounded wait for the adjacent project lock; 0–60000 ms |

Unknown fields are rejected.

## Operations

| Operation | Needs | Returns |
| --- | --- | --- |
| `doctor` | `path` | `{ ok:true, doctor }` — non-destructive file, format, lock, permission, temp-file, and engine diagnostics; include `passphrase` for full decrypt + project validation |
| `create` | `name` | `{ ok:true, project }` — never overwrites an existing file |
| `create.paged` | `name` | `{ ok:true, project }` — creates a V2 paged-project directory |
| `open` | — | `{ ok:true, project }` — decrypt + metadata |
| `project.import` | `backupPath` | `{ ok:true, project }` — validate a `.json` backup and encrypt it into a new project; backups of 1 MiB or more restore into V2 paged storage, smaller backups into a single V1 file; never overwrites |
| `project.migrate` | `destinationPath` | `{ ok:true, project }` — verify a V2 copy at a new destination; leaves the V1 source unchanged |
| `lobby.create` | `name` | `{ ok:true, lobby }` with generated `id` |
| `lobby.list` | — | `{ ok:true, lobbies }` sorted by ID |
| `lobby.delete` | `lobbyId` | `{ ok:true }` — deletes contained Yaps too |
| `project.batch` | `mutations` | `{ ok:true }` — atomically commits an ordered batch; supports only `lobby.create/update/delete` and `yap.create/update/delete` |
| `yap.create` | `lobbyId`, `yapId`, `data` | `{ ok:true, yap:{id,data} }` — duplicate is an error |
| `yap.bulkCreate` | `lobbyId`, `yaps` | `{ ok:true, yaps }` — atomically creates 1–1000 items; any duplicate rejects the entire batch |
| `yap.get` | `lobbyId`, `yapId` | `{ ok:true, data }` |
| `yap.list` | `lobbyId` | `{ ok:true, yaps }` sorted by Yap ID |
| `yap.update` | `lobbyId`, `yapId`, `data` | `{ ok:true, yap }` — full replace |
| `yap.delete` | `lobbyId`, `yapId` | `{ ok:true }` |
| `yap.query` | `lobbyId`, `query` | `{ ok:true, yaps, page:{ yaps, nextCursor } }` filtered, ordered, cursor-resumed, then limited |
| `index.create` | `indexName`, `fieldPath` | `{ ok:true }` — creates or rebuilds the named index in the encrypted sidecar |
| `index.list` | — | `{ ok:true, indexes }` — `[{ name, fieldPath }]` in creation order; empty when no sidecar exists |
| `index.drop` | `indexName` | `{ ok:true }` — removes the definition and rebuilds the sidecar without it |

Each `project.batch` accepts 1–100 mutations within the 64 KiB request limit. Each
mutation is an object with an `operation` and the fields that operation needs:
`lobby.create` (`lobbyId`, `name`),
`lobby.update` (`lobbyId`, `name`), `lobby.delete` (`lobbyId`), `yap.create`
or `yap.update` (`lobbyId`, `yapId`, `data`), and `yap.delete`
(`lobbyId`, `yapId`). Lobby IDs are supplied by the caller for batch creation;
Lobby updates replace only the name. Mutations execute in order and see prior
mutations in the same batch. Any validation or operation error leaves both
project contents and the sync journal unchanged. The batch does not include
Events, project metadata, membership, or sync exchange.

Failure shape:

```json
{ "ok": false, "error": "human message", "errorCode": "YAP_NOT_FOUND" }
```

`PROJECT_BUSY` may also include an `errorContext` object with lock state,
owner metadata, and age. Error codes: `AUTHENTICATION_FAILED`, `INVALID_FORMAT`,
`PROJECT_BUSY`, `LOBBY_NOT_FOUND`, `LOBBY_EXISTS`, `YAP_NOT_FOUND`, `YAP_EXISTS`,
`INDEX_NOT_FOUND`, `INDEX_EXISTS`, `INDEX_LIMIT`,
`FILE_NOT_FOUND`, `FILE_EXISTS`, `PERMISSION_DENIED`, `INVALID_BACKUP`,
`ENGINE_ERROR`.

## Examples

Read the passphrase without echoing it, then construct each request from stdin.
The passphrase is not stored in shell history or passed as a process argument:

```sh
read -r -s -p "Project passphrase: " RIZZBASE_PASSPHRASE
printf '\n'
printf '%s' "$RIZZBASE_PASSPHRASE" | jq -Rs '{operation:"create",path:"./demo.rizz",passphrase:.,name:"My project"}' | rizzbase
printf '%s' "$RIZZBASE_PASSPHRASE" | jq -Rs '{operation:"lobby.create",path:"./demo.rizz",passphrase:.,name:"general"}' | rizzbase
unset RIZZBASE_PASSPHRASE
```

These Bash/Zsh commands require `jq`. In other environments, use a private
prompt or secret manager and pass the request to `rizzbase` through stdin.

Query with two filters, an ordering, and a limit:

```json
{
  "operation": "yap.query",
  "path": "./demo.rizz",
  "passphrase": "<provide privately>",
  "lobbyId": "LOBBY-ID",
  "query": {
    "where": [
      { "field": "user.active", "operator": "==", "value": true },
      { "field": "score", "operator": ">=", "value": 10 }
    ],
    "orderBy": { "field": "score", "direction": "desc" },
    "limit": 20
  }
}
```

Operators: `==`, `!=`, `>`, `>=`, `<`, `<=`. Filters are AND-combined. `field` uses dot-separated paths (`user.active`). Equality compares full JSON values (objects and arrays included). Ordering only compares number-vs-number or string-vs-string. Missing fields never match, including `!=`. `orderBy` direction is `"asc"` (default) or `"desc"`; numbers sort before strings, missing or non-number/string values sort last in either direction, and ties fall back to Yap ID. Filtering, ordering, then limiting happen in that order. The Lobby is scanned
in memory (V2 streams the scan); a usable index on an equality or range
filter narrows the query to candidate Yaps, each verified against its
document, and anything unprovable falls back to scanning. See
[Indexes](#indexes).

Use `query.cursor` from the previous page's `page.nextCursor` to continue.
Cursors are opaque, bound to the project, Lobby, and filter/order query, and
reusable with a different page limit. A cursor is invalid if it is malformed, belongs to
another query, or its last Yap no longer matches. Pagination is not a
snapshot; writes between page requests may change later pages. Restart after
mutations.

## Indexes

An index is a named, persistent lookup for one dot-separated field path across
every Lobby in the Project. Create, list, and drop them with `index.create`,
`index.list`, and `index.drop`:

```json
{ "operation": "index.create", "path": "./demo.rizz", "passphrase": "<provide privately>", "indexName": "status", "fieldPath": "meta.status" }
{ "operation": "index.list", "path": "./demo.rizz", "passphrase": "<provide privately>" }
{ "operation": "index.drop", "path": "./demo.rizz", "passphrase": "<provide privately>", "indexName": "status" }
```

`index.list` returns `{ ok:true, indexes:[{ "name":"status", "fieldPath":"meta.status" }] }`.
Creating an index whose name and field path already exist rebuilds it and
succeeds; reusing the name for a different field path fails with
`INDEX_EXISTS`. Dropping a missing index fails with `INDEX_NOT_FOUND`.
Index names are 1–64 bytes, start with a letter, and then contain letters,
digits, `_`, or `-`. Field paths are at most 256 bytes and 8 segments, each
segment 1–64 bytes without surrounding whitespace.

Definitions and entries live outside the Project document in an encrypted
sidecar: `<project>.rizz.indexes` beside a V1 file, or `indexes.rizz` inside a
V2 directory. The sidecar is sealed with the same passphrase and envelope as a
V1 Project, so indexed values are not stored in plaintext. Each entry
duplicates one scalar value plus its Lobby and Yap IDs, so the sidecar grows
roughly in proportion to indexed entries multiplied by indexes; budget that
extra disk space on top of the Project itself, and copy the sidecar with a V1
Project when moving it. A missing sidecar simply means no indexes: the
Project opens normally and queries scan. JSON export/import and V1-to-V2
migration do not carry indexes; recreate them on the destination. A corrupt
or unauthentic sidecar is an error, never silently ignored.

Limits: at most 16 indexes per Project and 50,000 entries in total across all
indexes; creating beyond either fails with `INDEX_LIMIT`. Only scalar values
are indexed: strings up to 512 bytes, numbers, booleans, and `null`. Yaps
missing the field have no entry and still never match a filter on it. If any
Yap holds an object, an array, or an over-long scalar at the indexed path,
that index is kept but marked unusable and queries on the field fall back to
scanning, with identical results.

An index does not change query semantics and does not avoid decrypting the
Project container. A usable index narrows a provable equality or range
filter to candidate Yaps; every candidate is verified against its real
document, and any contradiction or unprovable filter falls back to a full
scan with identical results. The sidecar shares the Project salt so one
key derivation opens both envelopes in a query, with a fresh nonce per
envelope. Earlier sidecars sealed with their own salt still open. Project writes through the
engine rebuild the sidecar after the Project commit; if a write pushes the
catalog past a limit, the definitions are retained but disabled and queries
scan until a later rebuild fits again. If the sidecar no longer matches the
Project snapshot (for example after a writer that did not maintain it), the
next `index.list` or query rebuilds it automatically before use, persisting
the rebuild when the Project lock is free. Dropping the last index leaves an
empty encrypted sidecar in place.

The SDKs wrap these operations as `createIndex` / `listIndexes` / `dropIndex`
(Node.js), `create_index` / `list_indexes` / `drop_index` (Python), and
`CreateIndex` / `ListIndexes` / `DropIndex` (Go); the Go core API equivalents
are `CreateProjectIndex`, `ListProjectIndexes`, and `DropProjectIndex`.
Queries benefit automatically, because the engine consults the sidecar on
every query.

## Backup and restore

There is no `export` operation: exporting is decrypt + write JSON, which SDKs
do client-side (`db.export()` writes pretty-printed JSON with owner-only
permissions, capped at 64 MiB, and refuses to overwrite). Restoring is
`project.import`, which validates the complete decrypted Project structure
(wrong shape is `INVALID_BACKUP`) before creating the encrypted destination.
Both sides refuse to overwrite existing files, and the backup path must end
in `.json` while the destination ends in `.rizz`. Treat backups as sensitive
plaintext. For passphrase rotation, export with the current passphrase and
import into a different `.rizz` destination using the new passphrase. This
decrypts and re-encrypts the whole Project; it does not modify the original
file in place. Stop writes during the migration and verify the new file before
switching applications. See the [security guide](./security.md#passphrase-rotation)
for the recommended procedure.

## Limits to design around

- Request body: 64 KiB. Large single `create`/`update` payloads are rejected.
- Encoded project file: 64 MiB. The encrypted index sidecar is additional
  on-disk size on top of the Project (see [Indexes](#indexes)).
- IDs: 1–128 bytes.
- Writes serialize on an adjacent `.lock` directory containing `lock.json` owner metadata. A persistent `.lock.guard` file coordinates creation and recovery. Without `lockWaitMs`, a held active lock immediately returns `PROJECT_BUSY`; with it, the engine waits only up to that bound. Verified stale local locks and interrupted initialization containing only temporary metadata are recovered automatically; malformed locks and unexpected entries fail closed.
- `doctor` reports whether a lock owner is active, stale, or unknown and never removes a lock. Malformed metadata and locks on another host are unknown, not stale; unknown locks are never recovered automatically.
- Writes are atomic rename after full sync; the old file stays intact until publish.
- The supported engine/project-format matrix and local-only locking scope are documented in the [SDK overview](./sdks.md) and [concurrency contract](./concurrency.md).


## Session mode

`rizzbase session` reads newline delimited JSON requests on stdin and writes one JSON response per line. Use it for repeated operations in one unlocked process. One shot mode remains `rizzbase` with one JSON request on stdin. There are no `create`, `info`, `doctor`, `export`, or `events tail` subcommands; those names are JSON operations where supported, and export is handled by SDKs.

Additional operation groups in engine 1.4.0 include sync, Events (`event.append`, `event.list`, `event.query`), relation schema, aggregate, join, and time series operations. See the SDK docs for typed wrappers.
