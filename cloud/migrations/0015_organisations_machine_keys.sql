-- Organisations, organisation RBAC and machine to machine keys.
-- Existing projects stay unattached until a project owner attaches one.
-- Organisation role never widens project role in this slice.
-- Invite tokens and machine keys show once. D1 holds hashes only.

CREATE TABLE organisations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE organisation_members (
  organisation_id TEXT NOT NULL REFERENCES organisations (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
  invited_by TEXT REFERENCES users (id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (organisation_id, user_id)
);

CREATE INDEX idx_organisation_members_user
  ON organisation_members (user_id, organisation_id);

CREATE TABLE organisation_invites (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations (id),
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member', 'viewer')),
  token_hash TEXT NOT NULL UNIQUE,
  invited_by TEXT NOT NULL REFERENCES users (id),
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  accepted_by TEXT REFERENCES users (id),
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_organisation_invites_org
  ON organisation_invites (organisation_id, created_at);
CREATE INDEX idx_organisation_invites_email
  ON organisation_invites (email, expires_at);

ALTER TABLE projects ADD COLUMN organisation_id TEXT REFERENCES organisations (id);
CREATE INDEX idx_projects_organisation
  ON projects (organisation_id, updated_at);

CREATE TABLE machine_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  organisation_id TEXT REFERENCES organisations (id),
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

CREATE INDEX idx_machine_keys_user
  ON machine_keys (user_id, created_at);
CREATE INDEX idx_machine_keys_organisation
  ON machine_keys (organisation_id, created_at);
