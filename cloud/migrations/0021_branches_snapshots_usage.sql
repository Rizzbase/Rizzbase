-- Sealed branches, previews, snapshots, point in time restore,
-- usage metering and pay as you go caps (migration 0021).
-- Every byte copied here is ciphertext sealed on a device. D1 holds
-- routing facts, sizes, hashes and timestamps only. User keys never
-- reach the server, so a branch or snapshot can never be read here.

ALTER TABLE projects ADD COLUMN kind TEXT NOT NULL DEFAULT 'main'
  CHECK (kind IN ('main', 'branch', 'preview'));
ALTER TABLE projects ADD COLUMN parent_project_id TEXT REFERENCES projects (id);
ALTER TABLE projects ADD COLUMN branch_name TEXT;
ALTER TABLE projects ADD COLUMN expires_at TEXT;
ALTER TABLE projects ADD COLUMN promoted_at TEXT;
ALTER TABLE projects ADD COLUMN source_version INTEGER;

CREATE INDEX idx_projects_parent ON projects (parent_project_id, kind, updated_at);
CREATE INDEX idx_projects_preview_expiry ON projects (kind, expires_at);
CREATE UNIQUE INDEX idx_projects_branch_name
  ON projects (parent_project_id, branch_name)
  WHERE kind IN ('branch', 'preview') AND branch_name IS NOT NULL;

-- Instant sealed snapshots and automatic history points share one table.
-- kind manual is a named snapshot, auto is a history point written on
-- sync mutations, pre_restore and pre_promote are safety copies taken
-- before a destructive apply. manifest_r2_key holds a JSON manifest of
-- sealed records plus object and pack routing facts. file_r2_key holds
-- a copy of the encrypted project file. sha256 proves the copy.
CREATE TABLE project_snapshots (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'manual'
    CHECK (kind IN ('manual', 'auto', 'pre_restore', 'pre_promote')),
  project_version INTEGER NOT NULL,
  file_r2_key TEXT,
  manifest_r2_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  manifest_bytes INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT,
  manifest_sha256 TEXT,
  record_count INTEGER NOT NULL DEFAULT 0,
  object_count INTEGER NOT NULL DEFAULT 0,
  pack_count INTEGER NOT NULL DEFAULT 0,
  verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_project_snapshots_project
  ON project_snapshots (project_id, kind, created_at);
CREATE INDEX idx_project_snapshots_user
  ON project_snapshots (user_id, created_at);

-- Usage metering. One row per metered operation, routing facts only:
-- kind, byte count, operation count. Never record content, never a
-- plain file name, never an address.
CREATE TABLE usage_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  project_id TEXT REFERENCES projects (id),
  kind TEXT NOT NULL CHECK (kind IN (
    'sync_push', 'sync_pull', 'file_upload', 'file_download',
    'object_upload', 'object_download', 'record_write', 'record_read',
    'snapshot_create', 'branch_create', 'preview_create', 'restore'
  )),
  bytes INTEGER NOT NULL DEFAULT 0,
  ops INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_usage_events_user_time ON usage_events (user_id, created_at);
CREATE INDEX idx_usage_events_project_time ON usage_events (project_id, created_at);

-- Smart sync idempotency. A retried pack with the same key returns the
-- first result instead of landing twice.
CREATE TABLE sync_idempotency (
  project_id TEXT NOT NULL REFERENCES projects (id),
  idempotency_key TEXT NOT NULL,
  pack_id TEXT,
  version INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (project_id, idempotency_key)
);

-- Pay as you go settings. Metering and caps only in this slice.
-- enabled means the owner opted into overage metering; charging stays
-- gated until Paul approves rates and a checkout product exists.
CREATE TABLE payg_settings (
  user_id TEXT PRIMARY KEY REFERENCES users (id),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  monthly_cap_cents INTEGER CHECK (monthly_cap_cents IS NULL OR monthly_cap_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
