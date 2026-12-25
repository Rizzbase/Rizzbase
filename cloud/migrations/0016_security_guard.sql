-- Security guard pass, 25 December 2026.
-- Account keys gain expiry; new keys are issued with one. Existing
-- keys keep a null expiry so live integrations do not break, and a
-- password reset now revokes them.
ALTER TABLE api_keys ADD COLUMN expires_at TEXT;

-- Atomic storage quota reservations, counted beside retained bytes.
CREATE TABLE storage_reservations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  size_bytes INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_storage_reservations_user
  ON storage_reservations (user_id, expires_at);
