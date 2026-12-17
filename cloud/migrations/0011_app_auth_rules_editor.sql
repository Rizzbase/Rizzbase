-- App user auth, rule presets, editor saved queries (migration 0011).
-- Passwords, session tokens and reset tokens rest as hashes only.
-- Imported Supabase and Firebase users keep external ids and must set a
-- fresh Rizzbase password. Source password hashes are never imported.

CREATE TABLE app_users (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  email TEXT,
  password_hash TEXT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disabled', 'invited')),
  is_anonymous INTEGER NOT NULL DEFAULT 0,
  external_id TEXT,
  source TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT,
  UNIQUE (project_id, email),
  UNIQUE (project_id, source, external_id)
);

CREATE INDEX idx_app_users_project
  ON app_users (project_id, created_at);
CREATE INDEX idx_app_users_email
  ON app_users (project_id, email);

CREATE TABLE app_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  app_user_id TEXT NOT NULL REFERENCES app_users (id),
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_seen_at TEXT
);

CREATE INDEX idx_app_sessions_user
  ON app_sessions (app_user_id, expires_at);

CREATE TABLE app_auth_tokens (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  app_user_id TEXT NOT NULL REFERENCES app_users (id),
  purpose TEXT NOT NULL CHECK (purpose IN ('reset')),
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE INDEX idx_app_auth_tokens_user
  ON app_auth_tokens (app_user_id, purpose, expires_at);

CREATE TABLE project_rule_presets (
  project_id TEXT PRIMARY KEY REFERENCES projects (id),
  preset TEXT NOT NULL DEFAULT 'public_write_private_read'
    CHECK (preset IN (
      'private',
      'public_write_private_read',
      'shared_workspace',
      'admin_only'
    )),
  updated_by TEXT REFERENCES users (id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE editor_saved_queries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  project_id TEXT NOT NULL REFERENCES projects (id),
  name TEXT NOT NULL,
  query TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_editor_saved_queries_project
  ON editor_saved_queries (project_id, user_id, updated_at);

ALTER TABLE project_records
  ADD COLUMN owner_app_user_id TEXT REFERENCES app_users (id);

CREATE INDEX idx_project_records_owner
  ON project_records (project_id, owner_app_user_id, collection);
