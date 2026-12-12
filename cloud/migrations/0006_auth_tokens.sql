-- Email verification and password reset. Existing accounts are
-- grandfathered as verified at their creation time, so nobody who
-- signed up before this migration is locked out or nagged.
ALTER TABLE users ADD COLUMN email_verified_at TEXT;
UPDATE users SET email_verified_at = created_at WHERE email_verified_at IS NULL;

-- One time auth links. Only the SHA 256 hash of each token rests here.
CREATE TABLE auth_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  purpose TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE INDEX idx_auth_tokens_user_id ON auth_tokens (user_id, purpose);
