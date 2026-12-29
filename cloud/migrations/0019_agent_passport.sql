-- Agent Passport: AI only self describing MCP credential.
-- Plain passports, challenge nonces and session tokens show once.
-- D1 holds SHA 256 hashes only. Receipts are hash chained per passport.
-- Creation and handshake stay gated by AGENT_PASSPORT_ENABLED.

CREATE TABLE agent_passports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  scopes TEXT NOT NULL,
  project_ids TEXT NOT NULL DEFAULT '[]',
  approval_mode TEXT NOT NULL DEFAULT 'owner_approval_for_writes'
    CHECK (approval_mode = 'owner_approval_for_writes'),
  expires_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_agent_passports_user
  ON agent_passports (user_id, created_at);

CREATE TABLE agent_passport_challenges (
  id TEXT PRIMARY KEY,
  passport_id TEXT NOT NULL REFERENCES agent_passports (id),
  nonce_hash TEXT NOT NULL,
  client_name TEXT NOT NULL,
  client_version TEXT NOT NULL,
  capabilities TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_agent_passport_challenges_passport
  ON agent_passport_challenges (passport_id, created_at);

CREATE TABLE agent_passport_sessions (
  id TEXT PRIMARY KEY,
  passport_id TEXT NOT NULL REFERENCES agent_passports (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL,
  project_ids TEXT NOT NULL DEFAULT '[]',
  client_name TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_agent_passport_sessions_passport
  ON agent_passport_sessions (passport_id, created_at);
CREATE INDEX idx_agent_passport_sessions_user
  ON agent_passport_sessions (user_id, created_at);

CREATE TABLE agent_passport_receipts (
  id TEXT PRIMARY KEY,
  passport_id TEXT NOT NULL REFERENCES agent_passports (id),
  session_id TEXT REFERENCES agent_passport_sessions (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  action TEXT NOT NULL,
  project_id TEXT,
  detail_hash TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  receipt_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_agent_passport_receipts_passport
  ON agent_passport_receipts (passport_id, created_at);
CREATE INDEX idx_agent_passport_receipts_user
  ON agent_passport_receipts (user_id, created_at);
