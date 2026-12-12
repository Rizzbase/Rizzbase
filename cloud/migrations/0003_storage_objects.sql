-- Encrypted storage objects. Apply before deploying the object routes.
-- Rows hold an opaque client chosen id, size and timestamps only. Bytes
-- live in R2 as ciphertext sealed on the device.

CREATE TABLE IF NOT EXISTS storage_objects (
  object_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  r2_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (project_id, object_id)
);

CREATE INDEX IF NOT EXISTS idx_storage_objects_user_id ON storage_objects (user_id);
