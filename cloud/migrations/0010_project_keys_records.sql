-- Project scoped direct link keys and sealed records (migration 0010).
-- Plain publishable and secret keys show once. D1 holds hashes only.
-- Record rows hold sealed envelopes and routing facts only.
CREATE TABLE project_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  project_id TEXT NOT NULL REFERENCES projects (id),
  name TEXT NOT NULL,
  key_type TEXT NOT NULL CHECK (key_type IN ('publishable', 'secret')),
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  scopes TEXT NOT NULL,
  allowed_origins TEXT NOT NULL DEFAULT '[]',
  expires_at TEXT,
  last_used_at TEXT,
  revoked_at TEXT,
  rotated_from TEXT REFERENCES project_keys (id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_project_keys_project
  ON project_keys (project_id, created_at);
CREATE INDEX idx_project_keys_user
  ON project_keys (user_id, created_at);

CREATE TABLE project_records (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  collection TEXT NOT NULL,
  record_id TEXT NOT NULL,
  sealed TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_by_key_id TEXT REFERENCES project_keys (id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (project_id, collection, record_id)
);

CREATE INDEX idx_project_records_collection
  ON project_records (project_id, collection, updated_at);
CREATE INDEX idx_project_records_project_size
  ON project_records (project_id, size_bytes);

-- Fixed minute counters for direct link abuse control. Bucket values are
-- hashes of key id plus network address, never the address itself.
CREATE TABLE direct_rate_limits (
  bucket_hash TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket_hash, window_start)
);

CREATE INDEX idx_direct_rate_limits_window
  ON direct_rate_limits (window_start);
