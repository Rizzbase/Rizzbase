# Rizzbase Python SDK

Python 3.10+ SDK for the local Rizzbase engine. **Install the engine
separately, or explicitly call `install_engine()`; the SDK never downloads
or installs it automatically.** The helper verifies the exact release
checksum before installing and returns the path without executing it.

## Install

Install the engine using the Linux/macOS or Windows PowerShell installer, or a
verified release binary, following the
[engine installation guide](https://github.com/Rizzbase/Rizzbase/blob/main/docs/installation.md).
Then install the Python package from PyPI:

```sh
python -m pip install rizzbase
```

The engine must be on `PATH` or configured through `RIZZBASE_BINARY`. The
constructor's `binary_path` option takes precedence over both.

## Quick start

```python
from getpass import getpass

from rizzbase import Rizzbase

db = Rizzbase("./my-project.rizz", getpass("Project passphrase: "))

# First run only; create() refuses to overwrite an existing Project.
db.create("My project")
# On later runs, use db.open() instead.

collection = db.create_collection("general")
db.create_document(collection["id"], "welcome", {"message": "hello"})
welcome = db.get_document(collection["id"], "welcome")
documents = (
    db.query_collection(collection["id"])
    .where("message", "==", "hello")
    .limit(10)
    .execute()
)
page = db.query_collection(collection["id"]).limit(10).execute_page()
# Pass page["nextCursor"] to .cursor(next_cursor) for the next page.
```

For SDK binary selection and compatibility requirements, see the
[engine installation guide](https://github.com/Rizzbase/Rizzbase/blob/main/docs/installation.md)
and [Node.js SDK guide](https://github.com/Rizzbase/node).
The [official Go SDK](https://github.com/Rizzbase/go)
is also available.

The synchronous API includes project creation/open, paged-project creation
(`create_paged`) and explicit V1-to-V2 migration (`migrate_to_paged`), backup export/import,
Collection/Document CRUD with Lobby/Yap aliases, query filtering/ordering, and indexes
(`create_index`, `list_indexes`, `drop_index`) stored in an encrypted
sidecar; queries use a usable index automatically with scan fallback.
Failures raise
`RizzbaseError` with a stable `code` and safe message. The SDK supports engine
versions `>=1.1.0 <2.0.0` and project formats 1–2; it checks compatibility
once per resolved binary path.

`Rizzbase(..., retry={...})` optionally configures `max_attempts` (default 3),
`base_delay_ms` (75), `max_delay_ms` (1000), `total_budget_ms` (2000), and
`lock_wait_ms` (1000); time budgets must be less than `timeout_s`. Only
read-only calls retry `ENGINE_TIMEOUT` with full-jitter exponential backoff.
The retry budget begins after the first timeout and includes subsequent calls
and delays.
Writes are never replayed after a timeout; they wait for an existing writer
only up to `lock_wait_ms`. `db.doctor()` returns non-destructive diagnostics
and performs full decrypt/validation using the instance passphrase.
`RizzbaseError.context` carries structured lock owner details for
`PROJECT_BUSY` when available.
Cross-instance and cross-process behavior is described in the
[concurrency contract](../docs/concurrency.md).

### Passphrase rotation

There is no passphrase recovery or in-place key change. If you know the
current passphrase, rotate by exporting a plaintext JSON backup and importing
it into a new encrypted Project with a new passphrase:

```python
from getpass import getpass
from rizzbase import Rizzbase

source = Rizzbase("./project.rizz", getpass("Current passphrase: "))
source.export("./project-rotation.json")

destination = Rizzbase("./project-rotated.rizz", getpass("New passphrase: "))
destination.import_backup("./project-rotation.json")
destination.open()  # Verify the new Project before switching applications.
```

Stop writes during migration, protect the backup because it contains
decrypted Project data, and keep the source until the imported Project has
been verified. Export and import do not overwrite existing files. See the
[security guide](../docs/security.md#passphrase-rotation) for the complete
rotation and cleanup guidance.

`db.create_yaps(lobby_id, [{"id": "...", "data": ...}, ...])` atomically
creates 1–1000 Yaps in one engine process; duplicate IDs or an existing ID
reject the full batch. For pagination, `db.query_yap_page(lobby_id, options)`
returns `{"yaps": [...], "nextCursor": "..."}`. Pass `cursor` in the next
options or use `.after(cursor).execute_page()` on the query builder. Cursors
are bound to the project, Lobby, and filter/order options, not page size. Pagination is not a snapshot:
restart after project writes.

`db.apply_batch(mutations)` applies 1–100 ordered mutations (subject to the
engine's 64 KiB request limit) using `lobby.create`,
`lobby.update`, `lobby.delete`, `yap.create`, `yap.update`, and `yap.delete`
mutations in one engine request and one project commit. Lobby creation
requires a caller-chosen ID; updates change only the name. Yap updates replace
the whole JSON value. Mutations are evaluated in order, and any validation,
not-found, duplicate, or sync-journal error rolls back the entire batch.
Synced projects journal each mutation in order. Events, project metadata,
membership, and sync exchange are not supported in this batch API.

## Time series

Time series storage keeps numeric points inside the same encrypted Project.
Create a time series with `create_time_series(name, retention_ms=None)`, read
the available entries with `list_time_series()`, and remove one with
`delete_time_series(time_series_id)`. Retention is optional and is measured
in milliseconds when supplied.

```python
from datetime import datetime, timezone

series = db.create_time_series("sensors", retention_ms=30 * 24 * 60 * 60 * 1000)
points = db.append_time_series_points(series["id"], [
    {
        "series": "kitchen",
        "metric": "temperature",
        "tags": {"room": "kitchen"},
        "timestamp": datetime.now(timezone.utc),
        "value": 21.5,
    },
])
recent = db.query_time_series(series["id"], {
    "series": "kitchen",
    "metric": "temperature",
    "limit": 100,
    "order": "desc",
})
latest = db.latest_time_series(series["id"], {"metric": "temperature"})
average = db.aggregate_time_series(series["id"], "avg", {"metric": "temperature"})
buckets = db.downsample_time_series(
    series["id"], 60 * 60 * 1000, "avg", {"metric": "temperature"}
)
pruned = db.prune_time_series(series["id"], datetime.now(timezone.utc))
```

Each append call accepts 1 to 1000 points. Every point carries `series`,
`timestamp`, and a finite numeric `value`, and may carry `metric` and string
`tags`. A timestamp may be a `datetime`, an integer or float count of epoch
milliseconds, or an ISO 8601 string. Values without an offset are read as
UTC, and every timestamp is sent in UTC ISO form ending in `Z`.

Query options may carry `series`, `metric`, `tags`, `from`, `to`, `limit`,
and `order`, where order is `asc` or `desc`. The same options may be passed
as keyword arguments, with `from_time` and `to_time` naming the bounds.
`latest_time_series` accepts the same options and returns the latest matching
points. `aggregate_time_series` adds an aggregate name and returns the engine
aggregate result. `downsample_time_series` adds a bucket width in
milliseconds plus an aggregate name and returns the engine buckets. Aggregate
names are `count`, `sum`, `avg`, `min`, `max`, `first`, and `last`. The
aggregate name and bucket width may also ride inside the options mapping as
`aggregate` and `bucketMs`.
`prune_time_series` takes a cutoff timestamp and returns the pruned count
reported by the engine.

List, query, latest, aggregate, and downsample calls count as reads for
timeout retry. Create, delete, append, and prune calls count as writes, wait
for the writer lock within `lock_wait_ms`, and are never replayed after a
timeout.

## Mini Cloud

Cloud mode moves the encrypted Project file between this machine and the
Rizzbase Mini Cloud. The work itself never changes: pull the file, open it
with the local engine as usual, push it back. The server only ever holds
ciphertext, and every push carries the version the work started from, so a
stale copy can never overwrite fresh work.

```python
import os
from rizzbase import RizzbaseCloud

os.environ["RIZZBASE_CLOUD_API_KEY"] = "rzb_..."  # or pass api_key=
cloud = RizzbaseCloud()

project = cloud.create_project("Field Notes")
version = cloud.push(project.id, "field-notes.rizz", expected_version=1)

version = cloud.pull(project.id, "field-notes.rizz")  # later, or elsewhere
# ... work locally with Rizzbase("field-notes.rizz", passphrase) ...
version = cloud.push(project.id, "field-notes.rizz", expected_version=version)
```

A push that starts from an old version raises `RizzbaseError` with code
`VERSION_CONFLICT` and writes nothing; pull again and push from the fresh
version. Server errors surface with the API code itself, such as
`PROJECT_LIMIT_REACHED` or `INVALID_API_KEY`. Use `cloud.sync(project_id, path, work)` for pull, local work, and push in
one helper. On conflict it saves your changed copy aside, pulls the fresh
copy, and raises `VERSION_CONFLICT` with `conflict_path` in `error.context`.
Keys are managed with `cloud.list_keys()`, `cloud.create_key(name)`, and
`cloud.revoke_key(key_id)`; a created key shows its plain value once, on the
returned object, and never again. `cloud.usage()` reads account usage.
Cloud keys are account keys, not project scoped keys, so keep them server
side. Real time sync moves encrypted change packs with
`cloud.push_pack(project_id, pack, expected_version, device_id)`,
`cloud.list_packs(project_id, since_version)`, and
`cloud.pull_pack(project_id, pack_id)`. The caller seals each pack first, and
a stale pack raises `VERSION_CONFLICT` without being stored. See the
Supabase auth bridge guide in `docs/supabase-auth-bridge.md`.

See the [SDK overview](https://github.com/Rizzbase/Rizzbase/blob/main/docs/sdks.md),
[conformance fixtures](https://github.com/Rizzbase/Rizzbase/blob/main/conformance/README.md),
and [runnable Node examples](https://github.com/Rizzbase/Rizzbase/blob/main/examples/README.md).
Protocol, query, security, and limit details are also covered in the
[Node.js SDK guide](https://github.com/Rizzbase/node).

## Relations

Use `set_relational_schema`, `join_yaps` and `aggregate_yaps` for required, unique and foreign key constraints, inner or left joins, and grouped aggregates inside the encrypted project.
