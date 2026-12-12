-- Dashboard sessions. Login rotates one session token instead of minting
-- a new API key every time, so the keys list holds only keys the user
-- created on purpose. Only the token hash is stored.
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX idx_sessions_user_id ON sessions (user_id);

-- Clean the old pile: Dashboard keys minted by past logins stop working.
-- Real keys with other names are untouched.
UPDATE api_keys SET revoked_at = datetime('now')
WHERE name = 'Dashboard' AND revoked_at IS NULL;
