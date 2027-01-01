<p align="center">
  <a href="https://rizzbase.tech"><img src="public/brand/rizzbase-wordmark-on-dark.svg" alt="Rizzbase" width="270" /></a>
</p>

<h1 align="center">Build your backend. Own your database.</h1>

<p align="center"><strong>The database that never phones home.</strong><br/>
Your database. Your device. Your keys.<br/>
Local encrypted document database. V1 is one encrypted file, local use needs no account and no server, and Rizzbase Cloud is open now and optional.</p>

<p align="center">
  <a href="https://rizzbase.tech"><strong>Try the live playground</strong></a> ·
  <a href="#60-second-quick-start"><strong>Quick start</strong></a> ·
  <a href="https://apps.microsoft.com/detail/9NQ8QR91VZ52"><strong>Studio on Microsoft Store</strong></a> ·
  <a href="docs/sdks.md"><strong>Docs</strong></a> ·   <a href="https://www.rizzbase.tech/sdks/"><strong>All SDKs</strong></a> ·   <a href="https://www.rizzbase.tech/tools/"><strong>Tools</strong></a> ·   <a href="https://www.rizzbase.tech/electron-store/"><strong>Electron store guide</strong></a>
</p>

<p align="center"><img src="docs/assets/demo.svg" alt="Terminal showing npm install rizzbase, running the quick start, and the local journal.rizz file." width="760" /></p>

```sh
npm install rizzbase
# or: python -m pip install rizzbase
```

AES 256 GCM with PBKDF2 HMAC SHA256 at 600,000 rounds. Wrong passphrase fails closed. There is no recovery back door.

> Version honesty: engine v1.4.0 is the latest release and Node rizzbase 1.4.0 is live on npm, carrying relational schemas, constraints, joins, grouped aggregates and encrypted time series. Python on PyPI remains 1.3.0 until its next registry release.

> Cloud sync, storage, roles and auth are open with free signup at [rizzbase.tech/signup](https://rizzbase.tech/signup). Local use needs none of it.

If this shape fits your app, a star helps other developers find it.

## Why Rizzbase?

Vocabulary in plain words: a Project is your encrypted database, a Collection is a group of records, and a Document is one JSON record. Lobby means Collection and Yap means Document in older API names. New code should prefer Collection and Document.

- **Your data stays local in local use.** No hosted database, account, or network service is needed. Optional cloud, engine download helpers, playground and website are separate network features.
- **Encrypted Projects.** V1 stores one encrypted `.rizz` file; V2 preview
  stores authenticated encrypted pages in a `.rizz` directory.
- **Ordinary TypeScript.** Store JSON documents and query them with a small,
  typed API backed by a Go engine.
- **Encrypted time series.** Store timestamped measurements in the same
  project file, with range, latest, aggregate, downsample and retention
  operations. See [time series collections](docs/time-series.md).
- **Back up on your terms.** Keep encrypted `.rizz` copies, or export a
  decrypted JSON snapshot when you need an interoperable backup.
- **Small, transparent scope.** Rizzbase is a local file library, not a
  realtime cloud platform. Optional persistent indexes live in an encrypted
  sidecar next to the Project (see [Indexes](docs/cli.md#indexes)); general
  multi-request transactions are not available. A bounded atomic Collection and Document batch API is available, with Lobby and Yap kept as aliases.

**Positioning:** choose SQLite for mature SQL, ad hoc queries, plain local
speed and decades of tooling. Choose SQLCipher for that same SQL world with
transparent encryption. Choose Rizzbase when an offline business app needs
schemas, required and unique fields, foreign keys, named relations, inner
and left joins and grouped aggregates inside one encrypted file, with no
account and no server. Queries still decrypt and scan in memory and writes
still rewrite the file, so plain SQLite wins many plain local query shapes.
See the honest [comparison with SQLite and SQLCipher](docs/comparison.md).

The Go engine and CLI, official TypeScript/Node.js, Python, and Go SDKs support
V1 Projects and V2 paged-storage preview, including migration and streaming
query paths. V2 open and mutations still materialize the complete Project;
JSON backups remain plaintext with a 64 MiB limit. See [V2 storage](docs/format-v2.md),
[scaling measurements](docs/project-size-scaling.md), and [Events](docs/events.md).
The React web preview uses sample data. The separate Wails Studio app works
with real local Projects.

Rizzbase Cloud is open now and optional. It adds encrypted sync, storage, roles, auth, project branching, sealed snapshots, point in time restore, preview projects and plain usage metering with free public signup, no application wait. The server stores ciphertext
only. See the [cloud overview](cloud/README.md) and create a free account at
[rizzbase.tech/signup](https://rizzbase.tech/signup).

## Technology stack

<p>
  <img src="https://img.shields.io/badge/Go-engine-0B0F0E?style=for-the-badge&logo=go&logoColor=00ADD8" alt="Go engine" />
  <img src="https://img.shields.io/badge/Go-Official%20SDK-0B0F0E?style=for-the-badge&logo=go&logoColor=00ADD8" alt="Official Go SDK" />
  <img src="https://img.shields.io/badge/Node.js-SDK-0B0F0E?style=for-the-badge&logo=nodedotjs&logoColor=5FA04E" alt="Node.js SDK" />
  <img src="https://img.shields.io/badge/TypeScript-typed%20API-0B0F0E?style=for-the-badge&logo=typescript&logoColor=3178C6" alt="TypeScript SDK" />
  <img src="https://img.shields.io/badge/Python-SDK-0B0F0E?style=for-the-badge&logo=python&logoColor=FFD43B" alt="Python SDK" />
  <img src="https://img.shields.io/badge/Wails-desktop-0B0F0E?style=for-the-badge&logo=wails&logoColor=38BFA2" alt="Wails desktop app" />
  <img src="https://img.shields.io/badge/React-UI-0B0F0E?style=for-the-badge&logo=react&logoColor=61DAFB" alt="React UI" />
  <img src="https://img.shields.io/badge/Vite-build-0B0F0E?style=for-the-badge&logo=vite&logoColor=646CFF" alt="Vite build tooling" />
  <img src="https://img.shields.io/badge/Tailwind%20CSS-styles-0B0F0E?style=for-the-badge&logo=tailwindcss&logoColor=06B6D4" alt="Tailwind CSS" />
</p>

- **Core:** Go engine and CLI; encrypted Projects use AES-256-GCM.
- **SDKs:** Node.js with TypeScript, Python, and the official Go process client.
- **Desktop:** Wails Studio app with a React interface, using the local Go core.
- **Web preview:** React, Vite, and Tailwind CSS; it uses sample data and
  cannot access local `.rizz` files.

## Install

> **Important: the SDKs never download the engine automatically.** Install
> the engine separately, or explicitly call the SDK install helper described
> in [Engine installation](docs/installation.md). It downloads only when you
> call it and verifies the release checksum before installing.

### 1. Install the engine

On Linux or macOS, download and inspect the
[installer script](https://github.com/Rizzbase/Rizzbase/blob/main/install.sh),
then run it:

```sh
curl -fLO https://raw.githubusercontent.com/Rizzbase/Rizzbase/main/install.sh
less install.sh
chmod +x install.sh
./install.sh
```

On Windows, inspect the [PowerShell installer](https://github.com/Rizzbase/Rizzbase/blob/main/install.ps1)
before running it:

```powershell
Invoke-WebRequest -Uri "https://raw.githubusercontent.com/Rizzbase/Rizzbase/main/install.ps1" -OutFile ".\install.ps1"
Get-Content .\install.ps1
.\install.ps1
```

The installers verify release-binary checksums and install the engine under
`~/.rizzbase/bin` (Windows: `%USERPROFILE%\.rizzbase\bin`). Add that directory
to `PATH` as prompted. Alternatively, download a release binary and verify it
using the instructions in [Engine installation](docs/installation.md), or
[build the engine from source](docs/installation.md#manual-installation).

### 2. Install an SDK

For Go, use the official engine-native API:

See the [Go SDK guide](docs/go-sdk.md) for the current module path and setup. Do not use old personal repository paths.

For Node.js:

```sh
npm install rizzbase
```

The Node SDK requires Node.js 20 or newer and the separately installed engine.
Python is optional; its SDK requires Python 3.10 or newer. Each SDK checks
engine and project-format compatibility before its first request.

For Python, install Python 3.10 or newer, then install the SDK from PyPI:

```sh
python -m pip install rizzbase
```

See [engine installation](docs/installation.md) for version pinning, manual
binary downloads, and platform details. Binary selection is configurable in
each SDK: Node.js uses `binaryPath`, Python uses `binary_path`, and Go uses
`WithBinaryPath`; all fall back to `RIZZBASE_BINARY` and `PATH`.

### Supported languages

- **Go** — official engine native API in this repository; see the [Go SDK guide](docs/go-sdk.md). The separate Go module path is being modernised, so do not use old personal repository paths.
- **Node.js / TypeScript** — Node.js 20+, install with `npm install rizzbase`.
- **Python** — Python 3.10+, install with `python -m pip install rizzbase`.

[SDKs](docs/sdks.md) never download the engine automatically. An explicit
`installEngine` / `install_engine` / `InstallEngine` helper is available when
you choose it; otherwise provide the engine using the constructor option,
`RIZZBASE_BINARY`, or `PATH`. Neutral Collection and Document aliases sit
beside Lobby and Yap in every SDK. See the [Node.js guide](docs/node-sdk.md),
[Python SDK guide](python/README.md), [Go SDK guide](docs/go-sdk.md), [installers and conformance details](docs/installation.md),
[conformance fixtures](conformance/README.md), [V1 file-format specification](docs/format-v1.md),
and [runnable examples](examples/README.md).

> **What's new since 1.1.0:** checksum-verifying engine installers, Python and
> Go SDKs, and safer engine discovery and compatibility checks.

## 60-second quick start

Requires Node.js 20+, the separately installed engine, and a supported macOS,
Linux, or Windows x64/arm64 machine. Install the SDK:

```sh
npm install rizzbase
read -rsp "Project passphrase: " RIZZBASE_PASSPHRASE
printf '\n'
export RIZZBASE_PASSPHRASE
```

These passphrase commands are for Bash/Zsh. In other environments, use a
private prompt or secret manager. Do not commit the passphrase or put it in
application arguments. Save this as `quick-start.mjs`:

```js
import { Rizzbase, RizzbaseError } from "rizzbase";

const passphrase = process.env.RIZZBASE_PASSPHRASE;
if (!passphrase) throw new Error("Set RIZZBASE_PASSPHRASE privately.");

const db = new Rizzbase("./journal.rizz", passphrase);
try {
  await db.open();
} catch (error) {
  if (!(error instanceof RizzbaseError) || error.code !== "FILE_NOT_FOUND") throw error;
  await db.create("Personal journal");
}
const notes = (await db.listCollections()).find(collection => collection.name === "notes")
  ?? await db.createCollection("notes");

await db.createDocument(notes.id, `note-${Date.now()}`, {
  title: "Hello, local storage",
  text: "This is encrypted in my local Project file.",
  createdAt: new Date().toISOString(),
});

const latest = await db.query(notes.id)
  .limit(10)
  .exec();
console.log(latest);
```

Run `node quick-start.mjs`. The example opens an existing Project if present;
`create()` itself intentionally refuses to overwrite one.

## Examples

The repository includes interactive [Notes](examples/notes.mjs),
[Todo list](examples/todos.mjs), [Journal](examples/journal.mjs), and
[Expenses](examples/expenses.mjs) apps. They demonstrate persistent encrypted
personal data, filtered/ordered queries, and updates. See
[how to run the examples](examples/README.md).
The example scripts import the SDK from this repository, so build the local
SDK and engine before running them.

## Build and test from source

```sh
cd sdk
npm install
npm run build
npm test
```

## Deploy the UI to Vercel

The React preview is a Vite static site. Import this repository into Vercel
with the repository root as the project root; Vercel detects Vite
automatically. Use `npm run build` as the build command and `dist` as the output
directory if setting these manually. The app uses hash-based navigation, so it
does not require server rewrites. The deployed UI remains a preview using sample data. It is not connected to
local `.rizz` files and does not provide hosted database features.

## Rizzbase Studio

Rizzbase Studio is the Wails desktop app for creating and opening V1 Projects
and V2 paged Projects, restoring JSON backups, and copying V1 Projects into a
new V2 destination. It also browses and edits Lobbies and Yaps and exports JSON
backups. V2 remains a preview: full-project open and edits still use
whole-project memory, and JSON backups are plaintext and capped at 64 MiB. See
the [Studio user guide](docs/studio.md) and [development guide](studio/README.md).
The Go engine is compiled into the Studio executable. The browser preview
remains separate and cannot access local `.rizz` files.

The [Microsoft Store packaging guide](studio/store/README.md) covers MSIX
generation and Partner Center setup. The public
[privacy policy](https://rizzbase.tech/privacy/) describes data handling
for Studio, the SDKs, command-line tools, and website. For general or privacy
questions, email [hello@rizzbase.tech](mailto:hello@rizzbase.tech); for direct
contact, reach [Paul](mailto:paul@rizzbase.tech).

## Reopen an existing Project

```ts
import { Rizzbase } from "rizzbase";

const passphrase = process.env.RIZZBASE_PASSPHRASE;
if (!passphrase) throw new Error("Set RIZZBASE_PASSPHRASE privately.");
const db = new Rizzbase("./journal.rizz", passphrase);
const project = await db.open();
const [notes] = await db.listLobbies();
const recent = await db.query(notes.id).limit(10).exec();
console.log(project.name, recent.length);
```

`create()` is for first-time V1 project setup and refuses to overwrite an
existing destination. Use `createPaged()` for V2. Keep the project path and
passphrase private. Read the
[beginner-friendly guide and API reference](docs/node-sdk.md).

## Project vocabulary

- **Project**: an encrypted V1 `.rizz` file or V2 `.rizz` directory. It holds
  its name, metadata and Lobbies.
- **Lobby**: a named group in a Project, with a generated ID and a set of Yaps.
- **Yap**: a JSON document with an ID you choose, stored inside a Lobby.

## Query example

Filters are AND-combined, dot-separated paths access nested object fields, and
the optional limit is applied after filtering and ordering. Without `orderBy`,
results are sorted by Yap ID. V1 reads the Lobby into memory. V2 streams a scan
of the Project and retains a bounded result page. Either format can carry
optional indexes in an encrypted sidecar; an index supplies indexed scalar
field values during that scan, it does not turn the query into a seek and it
does not avoid decrypting the Project. Queries without a usable index fall
back to reading the field from each scanned Yap, with identical results. See
[Indexes](docs/cli.md#indexes) for limits and sidecar handling.

```ts
const active = await db.query("YOUR-LOBBY-ID")
  .where("user.active", "==", true)
  .where("score", ">=", 10)
  .orderBy("score", "desc")
  .limit(20)
  .exec();
```

Supported operators: `==`, `!=`, `>`, `>=`, `<`, `<=`. Equality compares JSON
values (including objects and arrays); filter comparisons support numbers and
strings. `orderBy` sorts by a numeric or string field before `limit`; see
[query details](docs/node-sdk.md#queries).

## JSON backup and restore

```ts
await db.export("./backup.json");

const restored = new Rizzbase("./restored.rizz", getPassphrasePrivately());
await restored.importBackup("./backup.json");
```

JSON backups contain decrypted project data. Store them securely, do not commit
them, and remove them when no longer needed. Export and import refuse to
overwrite files; restore creates an encrypted Project using the supplied
passphrase. Export/import into a new `.rizz` path is also the supported way to
rotate a passphrase; it is not an in-place key change. Stop writes and verify
the imported project before switching applications. See the
[SDK backup API](docs/node-sdk.md#project) and
[rotation procedure](docs/security.md#passphrase-rotation).

## Security and limits

- Choose a strong, unique passphrase and obtain it through private user input or
  a secrets manager. Do not commit, log, print, or place it in command-line
  arguments. The SDK sends it only to its local engine over stdin.
- Projects use AES-256-GCM with PBKDF2-HMAC-SHA256 at 600,000 iterations.
  Wrong passphrases and damaged ciphertext fail authentication. There is no
  passphrase recovery; rotation requires the current passphrase and a protected
  plaintext JSON export/import migration.
- The SDK only runs an engine you provide through `binaryPath`,
  `RIZZBASE_BINARY`, or `PATH`, in that order. It checks the engine's reported
  version and project format before using it.
- Keep secure backups of `.rizz` files. JSON export is also available, but it
  contains decrypted data and must be protected accordingly. A local file lock
  blocks a second writer; verified stale locks and interrupted lock
  initialization are recovered automatically. Malformed or unknown locks fail
  closed.
- Each operation's JSON request is limited to 64 KiB.
- Indexes are optional and stored outside the Project document in an encrypted
  sidecar (`<project>.rizz.indexes` for V1, `indexes.rizz` inside a V2
  directory), so total on-disk size grows with every indexed entry. Copy the
  sidecar with a V1 Project to keep its indexes; without it the Project still
  opens and queries scan as before. JSON backups and V1-to-V2 migration do not
  carry indexes, so recreate them after a restore or migration.
- V1 remains limited to a 64 MiB encoded file. V2's theoretical format limit is
  4 GiB, but full-project open and mutations materialize the Project; it is not
  a 4 GiB practical-capacity guarantee. See
  [Project size scaling](docs/project-size-scaling.md).
- Session mode is explicit opt in. The engine `session` command speaks
  newline delimited JSON over stdin and stdout: `session.hello`, one
  `session.unlock` carrying path and passphrase through the pipe only,
  then ordinary operations without path or passphrase, serially, for one
  project. Reads serve from the resident project after a snapshot stamp
  check. V1 writes publish durably before acknowledgement, sealed with
  the unlock key and a fresh random nonce; format, crypto envelope and
  the 600,000 round PBKDF2 unlock are unchanged. Idle expiry clears key
  material and exits. A resident unlocked session raises the value of a
  compromised application process, so close it when work ends. Doctor,
  index, sync, import and migrate operations keep the ordinary path
  based route inside the session process.
- Performance depends on encrypted Project size; see the
  [measured engine benchmarks](docs/benchmarks.md) before choosing a Lobby
  capacity.
- Local Projects need no realtime, cloud storage, multi-user access, or
  remote backup. Cloud is open now and optional. The browser UI remains a sample-data preview; Studio is the
  local desktop interface.

## Develop this repository

```sh
cd engine
go test -race ./...
go vet ./...
cd ../sdk
npm install
npm test
npx tsc --noEmit --strict --target ES2022 --module Node16 \
  --moduleResolution Node16 --types node test/typecheck.ts
```

Go 1.24+ and Node.js 20+ are required. The SDK's tests build the local Go CLI
and exercise it using temporary encrypted projects. Binary releases build six
OS/architecture variants when a matching version tag is pushed. This source
tree builds engine `v1.4.0`. The published Node.js package is at `1.4.0` on
npm. The published Python package remains at `1.3.0` on PyPI until its next
registry release.
The Go SDK has no `go.mod` version field; its Go module version is assigned
through version tags.
See the [conformance snapshot](conformance/README.md#recorded-v2-conformance-snapshot)
for tested per-SDK results.

See [SDK guide](docs/node-sdk.md), [file format and Go API](doc/FORMAT-legacy.md),
[contributing](CONTRIBUTING.md) and [security](SECURITY.md). Rizzbase is
licensed under the [MIT License](LICENSE).

Relational schemas add required, unique and foreign key constraints, named relations, joins and grouped aggregates inside the encrypted project. See [relational strengths](docs/relations.md).
