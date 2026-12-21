-- Hosting deploys, live tickets, external app auth providers and edge
-- functions (migration 0013).
-- Site files rest in R2. D1 holds deploy manifests and routing facts only.
-- Live ticket and edge function secrets rest as hashes only. Plain values
-- show once at creation and never rest in D1.

CREATE TABLE site_deploys (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  manifest_hash TEXT NOT NULL,
  file_count INTEGER NOT NULL DEFAULT 0 CHECK (file_count >= 0),
  total_bytes INTEGER NOT NULL DEFAULT 0 CHECK (total_bytes >= 0),
  status TEXT NOT NULL DEFAULT 'preview'
    CHECK (status IN ('preview', 'live', 'superseded')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  published_at TEXT
);

CREATE INDEX idx_site_deploys_project_status
  ON site_deploys (project_id, status, created_at);
CREATE INDEX idx_site_deploys_user
  ON site_deploys (user_id, created_at);

CREATE TABLE site_files (
  deploy_id TEXT NOT NULL REFERENCES site_deploys (id),
  project_id TEXT NOT NULL REFERENCES projects (id),
  path TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size_bytes INTEGER NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  sha256 TEXT NOT NULL,
  PRIMARY KEY (deploy_id, path)
);

CREATE INDEX idx_site_files_project_path
  ON site_files (project_id, path);
CREATE INDEX idx_site_files_r2_key
  ON site_files (r2_key);

CREATE TABLE live_tickets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_live_tickets_project_expiry
  ON live_tickets (project_id, expires_at);
CREATE INDEX idx_live_tickets_expiry
  ON live_tickets (expires_at);

CREATE TABLE app_auth_providers (
  project_id TEXT NOT NULL REFERENCES projects (id),
  provider TEXT NOT NULL,
  issuer TEXT,
  audience TEXT,
  jwks_url TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (project_id, provider)
);

CREATE TABLE edge_functions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  name TEXT NOT NULL,
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('http', 'change')),
  event_type TEXT,
  action_url TEXT NOT NULL,
  secret_hash TEXT,
  secret_prefix TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (project_id, name)
);

CREATE INDEX idx_edge_functions_project_trigger
  ON edge_functions (project_id, enabled, trigger_kind, event_type);
CREATE INDEX idx_edge_functions_user
  ON edge_functions (user_id, created_at);

CREATE TABLE function_invocations (
  id TEXT PRIMARY KEY,
  function_id TEXT NOT NULL REFERENCES edge_functions (id),
  project_id TEXT NOT NULL REFERENCES projects (id),
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('http', 'change')),
  status TEXT NOT NULL,
  response_status INTEGER
    CHECK (response_status IS NULL OR (response_status >= 100 AND response_status <= 599)),
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_function_invocations_function
  ON function_invocations (function_id, created_at);
CREATE INDEX idx_function_invocations_project
  ON function_invocations (project_id, created_at);

-- External provider identity for app users. Both columns stay null for
-- password and anonymous users, and SQLite unique indexes admit many null
-- rows, so only real provider subjects are held unique per project.
ALTER TABLE app_users ADD COLUMN auth_provider TEXT;
ALTER TABLE app_users ADD COLUMN auth_subject TEXT;

CREATE UNIQUE INDEX idx_app_users_project_provider_subject
  ON app_users (project_id, auth_provider, auth_subject);
