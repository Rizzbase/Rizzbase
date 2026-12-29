# Rizzbase Agent Passport

Agent Passport is an AI only credential for Rizzbase Cloud. The owner
creates it in Cloud under API Keys. The plain passport shows once.

## Why it is different

A normal API key says nothing. An Agent Passport carries a public
manifest an AI client can decode at once: protocol, issuer, audience,
passport id, name, scopes, allowed projects, expiry, handshake routes,
MCP endpoint and operating rules. The secret part after the final dot
never rests in the database. Only its SHA 256 hash is stored.

A person cannot spend the passport directly. Every API route refuses the
plain passport. Browser origins are refused. Access starts only when an
MCP capable agent client declares `mcp` and `tools` capabilities and
answers an HMAC SHA 256 challenge with the secret part.

## Handshake

1. Decode the manifest between the dots. It is base64url JSON.
2. `POST /agent-passport/handshake/start` with the passport and client
   name, version and capabilities. No browser `Origin` header.
3. Sign the challenge. The proof is HMAC SHA 256 hex, keyed with the
   secret part, over these lines in order: protocol, challenge id,
   nonce, client name, client version, sorted capabilities joined by
   commas.
4. `POST /agent-passport/handshake/complete` with the passport, client,
   challenge id, nonce and proof.
5. Use the returned `rzb_agent_session_` token in `X-Api-Key` for MCP.
   It lives 15 minutes. Handshake again for a fresh session.

The complete answer already carries account context, so the agent starts
oriented: account, plan usage, allowed projects, recent history, rules
and next actions.

## MCP tools

Passport sessions can use only tools inside their scopes:
`rizzbase_context`, `rizzbase_history`, `rizzbase_receipts`,
`rizzbase_action_propose`, plus the metadata tools for usage, projects,
collections, keys, billing, limits and docs when those scopes are granted.

Writes do not execute from MCP in this version. `rizzbase_action_propose`
records one exact proposal for owner approval and returns
`pending_owner_approval` with `executed: false`.

## Receipts

Every passport MCP call writes a hash chained receipt: action, project,
detail hash, previous receipt hash and receipt hash. The owner reads
receipts in the dashboard. The agent reads its own receipts with
`rizzbase_receipts` when that scope is granted. Cite receipt ids when
reporting work.

## Safety boundary

Record content stays sealed. The passport sees metadata, counts, sizes,
versions, roles and times only. It never receives passwords,
passphrases, plain keys or record content. Scopes and project allowlists
come from the stored passport row, never from the public manifest, so an
edited manifest gains nothing. Revoking a passport revokes its sessions
at once. Expiry is at most 90 days.

## Gate

Creation and handshake stay closed until `AGENT_PASSPORT_ENABLED=true`
is set on the Worker. Apply migration `0019_agent_passport.sql` before
deploying the Worker that serves these routes.
