-- TOTP MFA for dashboard accounts.
-- The TOTP secret rests sealed with AES 256 GCM under a key derived
-- from the MFA_ENCRYPTION_KEY Worker secret. Recovery codes and login
-- challenge tokens rest as SHA 256 hashes only. last_used_step is the
-- replay guard: a code at or below it never works twice.

CREATE TABLE user_mfa (
  user_id TEXT PRIMARY KEY REFERENCES users (id),
  secret_ciphertext TEXT NOT NULL,
  secret_iv TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'enabled')),
  last_used_step INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  enabled_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE mfa_recovery_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  code_hash TEXT NOT NULL UNIQUE,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_mfa_recovery_user
  ON mfa_recovery_codes (user_id, used_at);

CREATE TABLE mfa_challenges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  token_hash TEXT NOT NULL UNIQUE,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_mfa_challenges_user
  ON mfa_challenges (user_id, created_at);
