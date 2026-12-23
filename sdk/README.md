# Rizzbase SDK

Local-first encrypted Projects, Collections and Documents for Node.js 20+.
Lobby and Yap remain supported aliases.

```sh
npm install rizzbase
```

```ts
import { Rizzbase } from "rizzbase";

const db = new Rizzbase("./my-project.rizz", getPassphrasePrivately());
await db.open();

const collection = await db.createCollection("general");
await db.createDocument(collection.id, "welcome", { message: "hello" });
const found = await db.queryCollection(collection.id)
  .where("message", "==", "hello")
  .orderBy("message", "asc")
  .limit(10)
  .exec();

await db.export("./backup.json");
const restored = new Rizzbase("./restored.rizz", getPassphrasePrivately());
await restored.importBackup("./backup.json");
```

Install the Go engine separately, or explicitly call `installEngine()` which
downloads only on that call, verifies the exact release checksum, installs
atomically, and returns the path without executing it. Then provide the engine
using the `binaryPath` option, `RIZZBASE_BINARY`, or `PATH` (in that order).
The SDK never downloads an engine automatically. It checks the engine version and project format before use. A new Project is created with
`await db.create("Project name")`; `open()` opens an existing Project.

## Mini Cloud

Cloud mode moves the encrypted Project file between this machine and the
Rizzbase Mini Cloud. The work itself never changes: pull the file, open it
with the local engine as usual, push it back. The server only ever holds
ciphertext, and every push carries the version the work started from, so a
stale copy can never overwrite fresh work.

```js
const { RizzbaseCloud } = require("rizzbase");

process.env.RIZZBASE_CLOUD_API_KEY = "rzb_..."; // or pass { apiKey }
const cloud = new RizzbaseCloud();

const project = await cloud.createProject("Field Notes");
let version = await cloud.push(project.id, "field-notes.rizz", 1);

version = await cloud.pull(project.id, "field-notes.rizz"); // later, or elsewhere
// ... work locally with new Rizzbase("field-notes.rizz", passphrase) ...
version = await cloud.push(project.id, "field-notes.rizz", version);
```

A push that starts from an old version throws `RizzbaseError` with code
`VERSION_CONFLICT` and writes nothing; pull again and push from the fresh
version. Server errors surface with the API code itself, such as
`PROJECT_LIMIT_REACHED` or `INVALID_API_KEY`. Use `cloud.sync(projectId, path, work)` for pull, local work, and push in
one helper. On conflict it saves your changed copy aside, pulls the fresh
copy, and throws `VERSION_CONFLICT` with `conflictPath` in `error.context`.
Keys are managed with `cloud.listKeys()`, `cloud.createKey(name)`, and
`cloud.revokeKey(keyId)`; a created key shows its plain value once, on the
returned object, and never again. `cloud.usage()` reads account usage.
Cloud keys are account keys, not project scoped keys, so keep them server
side. Real time sync moves encrypted change packs with
`cloud.pushPack(projectId, pack, expectedVersion, deviceId)`,
`cloud.listPacks(projectId, sinceVersion)`, and
`cloud.pullPack(projectId, packId)`. The caller seals each pack first, and a
stale pack throws `VERSION_CONFLICT` without being stored. See the Supabase
auth bridge guide in `docs/supabase-auth-bridge.md`.

Indexes are managed with `createIndex(name, fieldPath)`, `listIndexes()`,
and `dropIndex(name)`. They are stored in an encrypted sidecar, and queries
use a usable index automatically with scan fallback.

## Time series

Time series collections hold numeric points inside the same encrypted Project
file. Create one with `createTimeSeries(name, options)`, where `options` may
carry a positive `retentionMs`. Append batches of 1 to 1000 points with
`appendTimeSeriesPoints(id, points)`. Each point names a `series`, may name a
`metric` and string `tags`, and carries a finite numeric `value`. A point
`timestamp` may be a string, an epoch millisecond number or a `Date`, and the
SDK sends it to the engine as an ISO string.

```ts
const readings = await db.createTimeSeries("readings", { retentionMs: 86400000 });
await db.appendTimeSeriesPoints(readings.id, [
  { series: "room", metric: "temperature", tags: { site: "jos" }, timestamp: new Date(), value: 27.5 },
]);
const points = await db.queryTimeSeries(readings.id, { series: "room", order: "desc", limit: 100 });
const latest = await db.latestTimeSeries(readings.id, { series: "room" });
const average = await db.aggregateTimeSeries(readings.id, { series: "room", aggregate: "avg" });
const hourly = await db.downsampleTimeSeries(readings.id, { series: "room", bucketMs: 3600000, aggregate: "avg" });
const pruned = await db.pruneTimeSeries(readings.id, Date.now() - 86400000);
```

`listTimeSeries()` lists collections and `deleteTimeSeries(id)` removes one.
Query, latest, aggregate and downsample calls accept `series`, `metric`,
`tags`, `from`, `to`, `limit` and `order` filters, with `from` and `to`
accepting the same timestamp forms as points. Aggregate kinds are `count`,
`sum`, `avg`, `min`, `max`, `first` and `last`. Downsample also requires a
positive `bucketMs` and returns buckets with `start`, `end`, `value` and
`count`. `pruneTimeSeries(id, before)` deletes points before the given
timestamp and returns how many were pruned.

For the full API reference, query semantics, decrypted-backup safety, security
guidance and V1 limits, see the
[SDK guide](https://github.com/Rizzbase/node). JSON
backups contain plaintext Project data: store them securely and never commit
them. Get private passphrases from your own secure input flow; never commit or
log them. This is a local file library, not a cloud or realtime database.

## Relations

Use `setRelationalSchema`, `joinYaps` and `aggregateYaps` for required, unique and foreign key constraints, inner or left joins, and grouped aggregates inside the encrypted project.
