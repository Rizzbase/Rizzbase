CREATE TABLE IF NOT EXISTS account_limit_overrides (
  user_id TEXT PRIMARY KEY REFERENCES users (id),
  project_limit INTEGER,
  storage_limit_bytes INTEGER,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
