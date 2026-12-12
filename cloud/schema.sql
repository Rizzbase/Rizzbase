-- Rizzbase Mini Cloud: D1 schema, migration 0001
-- Apply with: wrangler d1 execute rizzbase-cloud --remote --file=../schema.sql

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  key_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  name TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Encrypted change packs for real time sync. Rows hold routing facts only:
-- order, size and sender device label. Pack bytes live in R2 as ciphertext
-- sealed on the device, so this table can never reveal record content.
CREATE TABLE change_packs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  base_version INTEGER NOT NULL,
  version INTEGER NOT NULL,
  device_id TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (project_id, version)
);

-- Auth looks keys up by hash; the UNIQUE constraint on key_hash covers that read.
CREATE INDEX idx_api_keys_user_id ON api_keys (user_id);
CREATE INDEX idx_projects_user_id ON projects (user_id);
CREATE INDEX idx_projects_user_updated ON projects (user_id, updated_at);

-- Encrypted storage objects beside a project. Rows hold routing facts
-- only: an opaque client chosen id, size and timestamps. Object bytes
-- live in R2 as ciphertext sealed on the device. Plain file names never
-- reach this table.
CREATE TABLE storage_objects (
  object_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  r2_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (project_id, object_id)
);

CREATE INDEX idx_storage_objects_user_id ON storage_objects (user_id);
