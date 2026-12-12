-- Admin roles and invite links. Super admin stays Paul through
-- ADMIN_EMAILS on the Worker; invited admins and moderators rest here.
-- Invite tokens and temporary passwords rest as hashes only.
ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN temp_password_expires_at TEXT;

CREATE TABLE admin_members (
  user_id TEXT PRIMARY KEY REFERENCES users (id),
  role TEXT NOT NULL CHECK (role IN ('admin', 'moderator')),
  invited_by TEXT REFERENCES users (id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE admin_invites (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'moderator')),
  token_hash TEXT NOT NULL UNIQUE,
  temp_password_hash TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  used_at TEXT,
  revoked_at TEXT
);

CREATE INDEX idx_admin_invites_email ON admin_invites (email, expires_at);
