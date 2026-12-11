-- Migration 0002: encrypted change packs for real time sync.
-- Apply once to the live database before deploying the pack routes:
-- wrangler d1 execute rizzbase-cloud --remote --file=../migrations/0002_change_packs.sql
-- Rows hold routing facts only. Pack bytes live in R2 as ciphertext.

CREATE TABLE IF NOT EXISTS change_packs (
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

CREATE INDEX IF NOT EXISTS idx_change_packs_project_version
  ON change_packs (project_id, version);
