# Cloud five point proof

Internal early access work. Public cloud announcement remains 1 January 2027.

## 1. Server cannot read record content

Rizzbase Cloud stores encrypted project files, sealed records, sealed objects and sealed change packs. The server can see project names, collection labels, record ids, sizes, versions, roles, key prefixes and times. It cannot read record content.

The Usage page and `GET /usage` show metadata only. Export holds ciphertext and metadata only. Project key lists show prefix, scopes, origins, expiry, last use and revoked state. Plain keys show once at creation or rotation and never return from list, export or agent tools.

Key revoke proof already lives in the direct link tests. A revoked project key fails at once, and rotation revokes the old key while issuing its replacement.

## 2. Offline first proof

Local `.rizz` files open with no network. Browser writes can seal first, wait in an offline queue, then flush in order when network returns.

```js
await client.put("notes", "one", value, { queueWhenOffline: true });
window.addEventListener("online", () => client.flushQueue());
```

Queue storage holds sealed records and routing labels only. Flush stops at the first failure and keeps the remaining order.

### Sealed snapshot benchmark

Measured 18 December 2026 on Linux x64 with Node v24.22.1, 4 visible CPUs, AMD EPYC 9D25, about 8 GB total memory, 3 repetitions, median shown. No network call exists in the script. Full samples live in `docs/offline-benchmark-2026-12-18.json`. Run it with `node benchmarks/offline-sealed-snapshot.mjs`.

| Case | Records | Sealed bytes | Save | Open and unlock | Insert one and save | List page 100 | Reopen |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Small | 100 | 25,872 | 154 ms | 152 ms | 151 ms | under 1 ms | 173 ms |
| Medium | 5,000 | 1,295,408 | 298 ms | 289 ms | 196 ms | under 1 ms | 257 ms |
| Near limit snapshot | 20,000 | 29,092,072 | 3,371 ms | 4,289 ms | 2,425 ms | 1 ms | 3,136 ms |

Honest limits:

1. This measures the JavaScript sealed snapshot path, not Go engine `.rizz` file performance.
2. The whole snapshot seals and opens at once.
3. List page timing runs in memory after unlock.
4. The near limit case is about 20 MB plain JSON before sealing and stays below the 64 MiB engine file cap.
5. The host had memory pressure during the run, so large case samples varied. Treat the table as local proof, not a service promise.

## 3. Usage, pricing and team limits

Current limits stay unchanged in this slice.

| Plan | Projects | Storage | Team seats | Project keys | Price | Renewal |
| --- | ---: | ---: | --- | --- | --- | --- |
| Free | 3 | 100 MB | No numeric cap in current code | No numeric cap in current code | Free | None |
| Pro | 25 | 5 GB | No numeric cap in current code | No numeric cap in current code | $5 monthly, $50 yearly, ₦7,500 for 30 days, ₦75,000 yearly | Dollar subscription renews automatically. Nigeria pass renews by hand. |

Current code has no inactivity pause. A lapsed plan returns to Free limits and never deletes data. Writes past the Free allowance stop.

Decision item only, not implemented: a stronger Free shape could be 5 projects, 500 MB sealed storage, 3 team seats per project, no inactivity pause, and an exact project key cap chosen after abuse and cost checks. Paul approval is required before any limit, price or seat cap changes.

## 4. Read only agent access

Endpoint: `POST https://api.rizzbase.tech/mcp`

Send an account API key in the `X-Api-Key` header through your agent secret setting. Project keys and app sessions cannot use this route. Use a dedicated account key for agent access and revoke it when the work ends. A scoped agent key type remains future work because an account key has wider power outside MCP.

Tools:

1. `rizzbase_usage`
2. `rizzbase_projects`
3. `rizzbase_project_metadata`
4. `rizzbase_collections_metadata`
5. `rizzbase_keys_metadata`
6. `rizzbase_billing_status`
7. `rizzbase_plan_limits`
8. `rizzbase_docs`

Copy ready prompt:

```text
Connect to Rizzbase Cloud MCP at https://api.rizzbase.tech/mcp with my account API key in the X-Api-Key header. Use read only tools only. Show usage, projects, collections, keys metadata, billing status and plan limits. Never ask for a passphrase, a plain key, or record content.
```

Example JSON RPC call:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "rizzbase_usage",
    "arguments": {}
  }
}
```

Unknown write tools return `READ_ONLY`. There is no create, update, delete, revoke, checkout or charge tool on this surface.

Error codes agents should handle:

1. `MISSING_API_KEY` or `INVALID_API_KEY`: key absent, wrong or revoked.
2. `FORBIDDEN`: role or route access failed.
3. `PROJECT_LIMIT_REACHED` or `STORAGE_LIMIT_REACHED`: plan allowance is full.
4. `EXPORT_TOO_LARGE`: export the `.rizz` file and sealed objects in parts.
5. `READ_ONLY`: agent surface refused a write.
6. `CLOUD_NOT_AVAILABLE`: early access gate is still holding the account.

## 5. Export and delete proof

Owner export route: `GET /projects/{id}/export`

The sealed bundle holds:

1. Encrypted project file as base64 when one exists.
2. Sealed records with collection, id, size, version, owner app user id and times.
3. Sealed objects and sealed change packs as base64.
4. Members, project key metadata, app user metadata and rule preset.

It never holds plain keys, password hashes, session tokens or record content. Bundles over 25 MB, over 10,000 records, over 500 objects or over 1,000 packs must export in parts through Data and Storage.

Local file guidance:

1. Download the `.rizz` file from Data or take it from the sealed export bundle.
2. Open it locally in Studio or an SDK with the project passphrase.
3. Keep the passphrase separate from the file. Rizzbase cannot recover it.

Project delete needs a dashboard session, owner role and the exact project name. Account delete needs a dashboard session, exact account email and password. Both return receipts with counts and sealed storage removal results. Local files and exports remain with the owner.

## Billing proof checklist

No real charge was made for this slice. Existing billing tests cover signed webhook handling, replay guard, Nigeria pass fulfilment once per checkout reference, subscription state, lapse behaviour and checkout body rules.

Paul steps for clean proof later:

1. Nigeria pass proof: sign in to the dashboard, open Billing, choose naira, buy the ₦7,500 30 day pass with a payment method you control, wait for Pro to show active, record receipt details with private payment facts hidden, then confirm Usage shows 25 projects and 5 GB.
2. Dollar subscription proof: after Bachs USD card payments are switched on, sign in, open Billing, choose dollars, start the $5 monthly plan with a USD card you control, wait for Pro to show active, record receipt details with private payment facts hidden, then cancel and confirm Pro stays until the paid period ends.
3. Replay proof: resend the same signed webhook from Bachs if the portal allows it, then confirm plan expiry does not move twice.
4. Lapse proof: use a test account or wait for a pass to end, then confirm limits return to Free and data remains readable through export.
