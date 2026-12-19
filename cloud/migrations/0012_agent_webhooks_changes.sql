-- Scoped read only agent keys, signed metadata webhooks, sealed change
-- feed and sealed file version proof (migration 0012).
-- Plain agent keys and webhook secrets show once. D1 holds hashes only.
-- Change and webhook payloads carry routing metadata only, never record
-- content, plain file names, passphrases or plain keys.

CREATE TABLE agent_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  scopes TEXT NOT NULL,
  project_ids TEXT NOT NULL DEFAULT '[]',
  expires_at TEXT,
  last_used_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_agent_keys_user
  ON agent_keys (user_id, created_at);

CREATE TABLE project_change_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL REFERENCES projects (id),
  event_type TEXT NOT NULL CHECK (event_type IN (
    'record.created', 'record.updated', 'record.deleted',
    'object.created', 'object.updated', 'object.deleted',
    'pack.created', 'webhook.test'
  )),
  collection TEXT,
  record_id TEXT,
  object_id TEXT,
  version INTEGER,
  size_bytes INTEGER,
  actor_kind TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_project_change_events_project_seq
  ON project_change_events (project_id, seq);

CREATE TABLE project_webhooks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  secret_prefix TEXT NOT NULL,
  events TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  failure_count INTEGER NOT NULL DEFAULT 0,
  last_status INTEGER,
  last_attempt_at TEXT,
  last_success_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_project_webhooks_project
  ON project_webhooks (project_id, enabled, created_at);

CREATE TABLE webhook_deliveries (
  id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL REFERENCES project_webhooks (id),
  project_id TEXT NOT NULL REFERENCES projects (id),
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('delivered', 'failed')),
  response_status INTEGER,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_webhook_deliveries_webhook
  ON webhook_deliveries (webhook_id, created_at);
CREATE INDEX idx_webhook_deliveries_project
  ON webhook_deliveries (project_id, created_at);

ALTER TABLE storage_objects ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE storage_objects ADD COLUMN sha256 TEXT;
