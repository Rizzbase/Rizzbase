# Agent keys, webhooks and sealed change feed

Rizzbase Cloud stays early access testing. The server stores ciphertext and routing metadata only.

## Scoped agent keys

Dashboard sessions create agent keys at `POST /agent-keys`. Plain keys show once and start with `rzb_agent_`. D1 stores hashes only.

Scopes are read only: `usage:read`, `projects:read`, `collections:read`, `keys:read`, `billing:read`, `limits:read` and `docs:read`. Optional `projectIds` limits project shaped MCP tools to named projects.

Agent keys can call `GET /mcp` and `POST /mcp` only. Project routes, export, delete, checkout and key management answer `READ_ONLY`.

## Streamed sealed export

Owners can call `GET /projects/:id/export/stream` for NDJSON lines. The stream pages records, sealed objects, change packs and app users, and sends R2 ciphertext in base64 chunks. It has no one bundle record, object, pack or 25 MB cap. The older JSON bundle remains for smaller projects.

## Sealed files

Storage objects carry `version` and `sha256`. `PUT` accepts `If-Match` with the current version and answers `VERSION_CONFLICT` on stale writes. `GET` accepts one byte `Range`, `HEAD` returns metadata headers, and list calls accept `limit` plus opaque `cursor`.

## Change feed

`GET /projects/:id/changes?since=0&limit=100` returns ordered metadata events and `nextSince`. Record, object and pack movement also sends the same metadata shape to the project live room.

## Webhooks

Project managers create up to 20 webhooks with public https URLs. Local, private and internal hosts are refused. Events are `record.created`, `record.updated`, `record.deleted`, `object.created`, `object.updated`, `object.deleted` and `pack.created`.

Payloads carry event id, type, project id, collection label, record or object id, version, size, actor kind and time. Record content never travels.

The webhook secret shows once. Verify `x-rizzbase-signature` as HMAC SHA256 over `timestamp.body`, keyed by the SHA256 hex of the secret. Delivery logs keep status, response status and a short error only.

## Hosting

Public hosting is not part of this slice. Serving plain sites needs domain ownership, abuse controls, cache rules and a clear line between public files and sealed project data. Rizzbase will not call a preview manifest hosting.
