-- Rizzbase Mini Cloud: D1 schema, migration 0001
-- Apply with: wrangler d1 execute rizzbase-cloud --remote --file=../schema.sql

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  email_verified_at TEXT,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  temp_password_expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  key_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  revoked_at TEXT,
  expires_at TEXT
);

-- Short lived quota reservations. A write first claims its byte delta
-- with one conditional insert that counts every retained byte plus
-- live reservations, so parallel writes cannot race past the limit.
-- The row is deleted once the real bytes are counted; expiry cleans
-- up after a crashed request.
CREATE TABLE storage_reservations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  size_bytes INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_storage_reservations_user
  ON storage_reservations (user_id, expires_at);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  name TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Encrypted change packs for real time sync. Rows hold routing facts only:
-- order, size and sender device label. Pack bytes live in R2 as ciphertext
-- sealed on the device, so this table can never reveal record content.
CREATE TABLE change_packs (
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

-- Auth looks keys up by hash; the UNIQUE constraint on key_hash covers that read.
CREATE INDEX idx_api_keys_user_id ON api_keys (user_id);
CREATE INDEX idx_projects_user_id ON projects (user_id);
CREATE INDEX idx_projects_user_updated ON projects (user_id, updated_at);

-- Encrypted storage objects beside a project. Rows hold routing facts
-- only: an opaque client chosen id, size and timestamps. Object bytes
-- live in R2 as ciphertext sealed on the device. Plain file names never
-- reach this table.
CREATE TABLE storage_objects (
  object_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  r2_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  sha256 TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (project_id, object_id)
);

CREATE INDEX idx_storage_objects_user_id ON storage_objects (user_id);

-- ciphertext only, so no rule here can read record content.
CREATE TABLE project_members (
  project_id TEXT NOT NULL REFERENCES projects (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  invited_by TEXT REFERENCES users (id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (project_id, user_id)
);

CREATE INDEX idx_project_members_user_id ON project_members (user_id);

-- Every existing project owner becomes its owner member, so access
-- checks read one table from this migration on.
INSERT OR IGNORE INTO project_members (project_id, user_id, role)
SELECT id, user_id, 'owner' FROM projects;

-- Membership, key, rule, delete and billing changes land here. Rows hold
-- routing facts only: who acted, on what, and the action name.
CREATE TABLE audit_events (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects (id),
  actor_user_id TEXT NOT NULL REFERENCES users (id),
  action TEXT NOT NULL,
  target_user_id TEXT REFERENCES users (id),
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_audit_events_project_id ON audit_events (project_id, created_at);

-- Dashboard sessions. Login rotates one session token instead of minting
-- a new API key every time. Only the token hash is stored.
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX idx_sessions_user_id ON sessions (user_id);


-- One time verification and reset links, hash only.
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

-- Early access applications, reviewed by hand.
CREATE TABLE early_access_applications (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  company TEXT,
  github TEXT,
  use_case TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_at TEXT,
  reviewed_by TEXT
);

-- Admin roles and invites (migration 0008). Super admin is Paul via
-- ADMIN_EMAILS; invited admin and moderator rows rest here. Invite
-- tokens and temporary passwords rest as hashes only.
-- users also gains must_change_password and temp_password_expires_at.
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
-- Bachs billing state (migration 0009).
--
-- One entitlement row per account holds the current plan state read at
-- request time. Dollar Pro arrives as a Bachs subscription; Nigeria Pro
-- arrives as a one time pass with a stored expiry and manual renewal.
-- A lapsed row drops the account to Free limits. Nothing here deletes
-- customer data.
CREATE TABLE billing_entitlements (
  user_id TEXT PRIMARY KEY REFERENCES users (id),
  plan_code TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('subscription', 'pass')),
  status TEXT NOT NULL,
  currency TEXT NOT NULL,
  current_period_end TEXT,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  bachs_customer_id TEXT,
  bachs_subscription_id TEXT,
  last_event_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_billing_entitlements_subscription
  ON billing_entitlements (bachs_subscription_id);

-- Every verified webhook event id, stored once. Bachs delivers at
-- least once; the primary key is the replay guard.
CREATE TABLE billing_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  user_id TEXT REFERENCES users (id),
  processed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per fulfilled Nigeria pass checkout. The reference is unique
-- per checkout at Bachs, so a replayed collection event can never
-- extend a pass twice, even under a fresh event id.
CREATE TABLE billing_pass_payments (
  reference TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  plan_code TEXT NOT NULL,
  checkout_id TEXT,
  charge_id TEXT,
  amount TEXT NOT NULL,
  currency TEXT NOT NULL,
  granted_until TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_billing_pass_payments_user
  ON billing_pass_payments (user_id, created_at);

-- Per account limit overrides (migration 0014). Null means the plan
-- limit stands. This table was missing from schema.sql while
-- loadEntitlement joined it, so a database built from this file read
-- every account as Free.
CREATE TABLE account_limit_overrides (
  user_id TEXT PRIMARY KEY REFERENCES users (id),
  project_limit INTEGER,
  storage_limit_bytes INTEGER,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Project scoped direct link keys and sealed records (migration 0010).
-- Plain publishable and secret keys show once. D1 holds hashes only.
-- Record rows hold sealed envelopes and routing facts only.
CREATE TABLE project_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  project_id TEXT NOT NULL REFERENCES projects (id),
  name TEXT NOT NULL,
  key_type TEXT NOT NULL CHECK (key_type IN ('publishable', 'secret')),
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  scopes TEXT NOT NULL,
  allowed_origins TEXT NOT NULL DEFAULT '[]',
  expires_at TEXT,
  last_used_at TEXT,
  revoked_at TEXT,
  rotated_from TEXT REFERENCES project_keys (id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_project_keys_project
  ON project_keys (project_id, created_at);
CREATE INDEX idx_project_keys_user
  ON project_keys (user_id, created_at);

CREATE TABLE project_records (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  collection TEXT NOT NULL,
  record_id TEXT NOT NULL,
  sealed TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_by_key_id TEXT REFERENCES project_keys (id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (project_id, collection, record_id)
);

CREATE INDEX idx_project_records_collection
  ON project_records (project_id, collection, updated_at);
CREATE INDEX idx_project_records_project_size
  ON project_records (project_id, size_bytes);

-- Fixed minute counters for direct link abuse control. Bucket values are
-- hashes of key id plus network address, never the address itself.
CREATE TABLE direct_rate_limits (
  bucket_hash TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket_hash, window_start)
);

CREATE INDEX idx_direct_rate_limits_window
  ON direct_rate_limits (window_start);

-- App user auth, rule presets, editor saved queries (migration 0011).
-- Passwords, session tokens and reset tokens rest as hashes only.
-- Imported Supabase and Firebase users keep external ids and must set a
-- fresh Rizzbase password. Source password hashes are never imported.

CREATE TABLE app_users (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  email TEXT,
  password_hash TEXT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disabled', 'invited')),
  is_anonymous INTEGER NOT NULL DEFAULT 0,
  external_id TEXT,
  source TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT,
  UNIQUE (project_id, email),
  UNIQUE (project_id, source, external_id)
);

CREATE INDEX idx_app_users_project
  ON app_users (project_id, created_at);
CREATE INDEX idx_app_users_email
  ON app_users (project_id, email);

CREATE TABLE app_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  app_user_id TEXT NOT NULL REFERENCES app_users (id),
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_seen_at TEXT
);

CREATE INDEX idx_app_sessions_user
  ON app_sessions (app_user_id, expires_at);

CREATE TABLE app_auth_tokens (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  app_user_id TEXT NOT NULL REFERENCES app_users (id),
  purpose TEXT NOT NULL CHECK (purpose IN ('reset')),
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE INDEX idx_app_auth_tokens_user
  ON app_auth_tokens (app_user_id, purpose, expires_at);

CREATE TABLE project_rule_presets (
  project_id TEXT PRIMARY KEY REFERENCES projects (id),
  preset TEXT NOT NULL DEFAULT 'public_write_private_read'
    CHECK (preset IN (
      'private',
      'public_write_private_read',
      'shared_workspace',
      'admin_only'
    )),
  updated_by TEXT REFERENCES users (id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE editor_saved_queries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  project_id TEXT NOT NULL REFERENCES projects (id),
  name TEXT NOT NULL,
  query TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_editor_saved_queries_project
  ON editor_saved_queries (project_id, user_id, updated_at);

ALTER TABLE project_records
  ADD COLUMN owner_app_user_id TEXT REFERENCES app_users (id);

CREATE INDEX idx_project_records_owner
  ON project_records (project_id, owner_app_user_id, collection);


CREATE TABLE agent_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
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

CREATE INDEX idx_agent_keys_user
  ON agent_keys (user_id, created_at);

CREATE TABLE project_change_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL REFERENCES projects (id),
  event_type TEXT NOT NULL CHECK (event_type IN (
    'record.created', 'record.updated', 'record.deleted',
    'object.created', 'object.updated', 'object.deleted',
    'pack.created', 'webhook.test'
  )),
  collection TEXT,
  record_id TEXT,
  object_id TEXT,
  version INTEGER,
  size_bytes INTEGER,
  actor_kind TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_project_change_events_project_seq
  ON project_change_events (project_id, seq);

CREATE TABLE project_webhooks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  secret_prefix TEXT NOT NULL,
  events TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  failure_count INTEGER NOT NULL DEFAULT 0,
  last_status INTEGER,
  last_attempt_at TEXT,
  last_success_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_project_webhooks_project
  ON project_webhooks (project_id, enabled, created_at);

CREATE TABLE webhook_deliveries (
  id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL REFERENCES project_webhooks (id),
  project_id TEXT NOT NULL REFERENCES projects (id),
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('delivered', 'failed')),
  response_status INTEGER,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_webhook_deliveries_webhook
  ON webhook_deliveries (webhook_id, created_at);
CREATE INDEX idx_webhook_deliveries_project
  ON webhook_deliveries (project_id, created_at);
-- Hosting deploys, live tickets, external app auth providers and edge
-- functions (migration 0013).
-- Site files rest in R2. D1 holds deploy manifests and routing facts only.
-- Live ticket and edge function secrets rest as hashes only. Plain values
-- show once at creation and never rest in D1.

CREATE TABLE site_deploys (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  manifest_hash TEXT NOT NULL,
  file_count INTEGER NOT NULL DEFAULT 0 CHECK (file_count >= 0),
  total_bytes INTEGER NOT NULL DEFAULT 0 CHECK (total_bytes >= 0),
  status TEXT NOT NULL DEFAULT 'preview'
    CHECK (status IN ('preview', 'live', 'superseded')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  published_at TEXT
);

CREATE INDEX idx_site_deploys_project_status
  ON site_deploys (project_id, status, created_at);
CREATE INDEX idx_site_deploys_user
  ON site_deploys (user_id, created_at);

CREATE TABLE site_files (
  deploy_id TEXT NOT NULL REFERENCES site_deploys (id),
  project_id TEXT NOT NULL REFERENCES projects (id),
  path TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size_bytes INTEGER NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  sha256 TEXT NOT NULL,
  PRIMARY KEY (deploy_id, path)
);

CREATE INDEX idx_site_files_project_path
  ON site_files (project_id, path);
CREATE INDEX idx_site_files_r2_key
  ON site_files (r2_key);

CREATE TABLE live_tickets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_live_tickets_project_expiry
  ON live_tickets (project_id, expires_at);
CREATE INDEX idx_live_tickets_expiry
  ON live_tickets (expires_at);

CREATE TABLE app_auth_providers (
  project_id TEXT NOT NULL REFERENCES projects (id),
  provider TEXT NOT NULL,
  issuer TEXT,
  audience TEXT,
  jwks_url TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (project_id, provider)
);

CREATE TABLE edge_functions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  name TEXT NOT NULL,
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('http', 'change')),
  event_type TEXT,
  action_url TEXT NOT NULL,
  secret_hash TEXT,
  secret_prefix TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (project_id, name)
);

CREATE INDEX idx_edge_functions_project_trigger
  ON edge_functions (project_id, enabled, trigger_kind, event_type);
CREATE INDEX idx_edge_functions_user
  ON edge_functions (user_id, created_at);

CREATE TABLE function_invocations (
  id TEXT PRIMARY KEY,
  function_id TEXT NOT NULL REFERENCES edge_functions (id),
  project_id TEXT NOT NULL REFERENCES projects (id),
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('http', 'change')),
  status TEXT NOT NULL,
  response_status INTEGER
    CHECK (response_status IS NULL OR (response_status >= 100 AND response_status <= 599)),
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_function_invocations_function
  ON function_invocations (function_id, created_at);
CREATE INDEX idx_function_invocations_project
  ON function_invocations (project_id, created_at);

-- External provider identity for app users. Both columns stay null for
-- password and anonymous users, and SQLite unique indexes admit many null
-- rows, so only real provider subjects are held unique per project.
ALTER TABLE app_users ADD COLUMN auth_provider TEXT;
ALTER TABLE app_users ADD COLUMN auth_subject TEXT;

CREATE UNIQUE INDEX idx_app_users_project_provider_subject
  ON app_users (project_id, auth_provider, auth_subject);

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
-- Domain purchase through Porkbun, paid through Bachs.
-- Orders exist before payment. Registration runs only after a verified
-- Bachs webhook. The customer is registrant; contact JSON is the exact
-- ownership record supplied at checkout.

CREATE TABLE domain_quotes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  domain TEXT NOT NULL,
  cost_cents INTEGER NOT NULL,
  sell_cents INTEGER NOT NULL,
  renewal_cost_cents INTEGER NOT NULL,
  renewal_sell_cents INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_domain_quotes_user ON domain_quotes (user_id, created_at);

CREATE TABLE domain_orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  domain TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'awaiting_payment','paid','registering','registered',
    'registration_failed','refund_due','cancelled','expired'
  )),
  cost_cents INTEGER NOT NULL,
  sell_cents INTEGER NOT NULL,
  renewal_cost_cents INTEGER NOT NULL,
  renewal_sell_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  registrant_json TEXT NOT NULL,
  auto_renew INTEGER NOT NULL DEFAULT 0,
  bachs_reference TEXT NOT NULL UNIQUE,
  bachs_checkout_id TEXT,
  bachs_charge_id TEXT,
  porkbun_order_id TEXT,
  failure_reason TEXT,
  paid_at TEXT,
  registered_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_domain_orders_user ON domain_orders (user_id, created_at);
CREATE INDEX idx_domain_orders_status ON domain_orders (status, updated_at);
-- One live order per name. Failed and cancelled orders free the name.
CREATE UNIQUE INDEX idx_domain_orders_live_name
  ON domain_orders (domain)
  WHERE status IN ('awaiting_payment','paid','registering','registered');

CREATE TABLE domains (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  order_id TEXT REFERENCES domain_orders (id),
  domain TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active',
  registrant_email TEXT NOT NULL,
  auto_renew INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  renewal_sell_cents INTEGER,
  nameservers_json TEXT NOT NULL DEFAULT '[]',
  contacts_set_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_domains_user ON domains (user_id, expires_at);

CREATE TABLE domain_reminders (
  id TEXT PRIMARY KEY,
  domain_id TEXT NOT NULL REFERENCES domains (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  days_before INTEGER NOT NULL,
  expires_at_marker TEXT NOT NULL,
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (domain_id, days_before, expires_at_marker)
);

CREATE TABLE domain_admin_alerts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL,
  balance_cents INTEGER,
  acknowledged_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_domain_admin_alerts_open
  ON domain_admin_alerts (acknowledged_at, created_at);

-- App users dashboard (migration 0018). Safe owner visible fields and
-- auth event routing facts only. Secrets never rest in these rows.
ALTER TABLE app_users ADD COLUMN display_name TEXT;
ALTER TABLE app_users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'
  CHECK (role IN ('user', 'admin', 'moderator', 'support'));
CREATE INDEX idx_app_users_project_status
  ON app_users (project_id, status, created_at);
CREATE INDEX idx_app_users_project_role
  ON app_users (project_id, role, created_at);
CREATE INDEX idx_app_users_project_login
  ON app_users (project_id, last_login_at);
CREATE TABLE app_auth_events (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  app_user_id TEXT REFERENCES app_users (id),
  event TEXT NOT NULL,
  provider TEXT,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_app_auth_events_project
  ON app_auth_events (project_id, created_at);
CREATE INDEX idx_app_auth_events_user
  ON app_auth_events (app_user_id, created_at);

-- Agent Passport (migration 0019).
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
-- Sealed branches, previews, snapshots, point in time restore,
-- usage metering and pay as you go caps (migration 0021).
-- Every byte copied here is ciphertext sealed on a device. D1 holds
-- routing facts, sizes, hashes and timestamps only. User keys never
-- reach the server, so a branch or snapshot can never be read here.

ALTER TABLE projects ADD COLUMN kind TEXT NOT NULL DEFAULT 'main'
  CHECK (kind IN ('main', 'branch', 'preview'));
ALTER TABLE projects ADD COLUMN parent_project_id TEXT REFERENCES projects (id);
ALTER TABLE projects ADD COLUMN branch_name TEXT;
ALTER TABLE projects ADD COLUMN expires_at TEXT;
ALTER TABLE projects ADD COLUMN promoted_at TEXT;
ALTER TABLE projects ADD COLUMN source_version INTEGER;

CREATE INDEX idx_projects_parent ON projects (parent_project_id, kind, updated_at);
CREATE INDEX idx_projects_preview_expiry ON projects (kind, expires_at);
CREATE UNIQUE INDEX idx_projects_branch_name
  ON projects (parent_project_id, branch_name)
  WHERE kind IN ('branch', 'preview') AND branch_name IS NOT NULL;

-- Instant sealed snapshots and automatic history points share one table.
-- kind manual is a named snapshot, auto is a history point written on
-- sync mutations, pre_restore and pre_promote are safety copies taken
-- before a destructive apply. manifest_r2_key holds a JSON manifest of
-- sealed records plus object and pack routing facts. file_r2_key holds
-- a copy of the encrypted project file. sha256 proves the copy.
CREATE TABLE project_snapshots (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'manual'
    CHECK (kind IN ('manual', 'auto', 'pre_restore', 'pre_promote')),
  project_version INTEGER NOT NULL,
  file_r2_key TEXT,
  manifest_r2_key TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  manifest_bytes INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT,
  manifest_sha256 TEXT,
  record_count INTEGER NOT NULL DEFAULT 0,
  object_count INTEGER NOT NULL DEFAULT 0,
  pack_count INTEGER NOT NULL DEFAULT 0,
  verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_project_snapshots_project
  ON project_snapshots (project_id, kind, created_at);
CREATE INDEX idx_project_snapshots_user
  ON project_snapshots (user_id, created_at);

-- Usage metering. One row per metered operation, routing facts only:
-- kind, byte count, operation count. Never record content, never a
-- plain file name, never an address.
CREATE TABLE usage_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  project_id TEXT REFERENCES projects (id),
  kind TEXT NOT NULL CHECK (kind IN (
    'sync_push', 'sync_pull', 'file_upload', 'file_download',
    'object_upload', 'object_download', 'record_write', 'record_read',
    'snapshot_create', 'branch_create', 'preview_create', 'restore'
  )),
  bytes INTEGER NOT NULL DEFAULT 0,
  ops INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_usage_events_user_time ON usage_events (user_id, created_at);
CREATE INDEX idx_usage_events_project_time ON usage_events (project_id, created_at);

-- Smart sync idempotency. A retried pack with the same key returns the
-- first result instead of landing twice.
CREATE TABLE sync_idempotency (
  project_id TEXT NOT NULL REFERENCES projects (id),
  idempotency_key TEXT NOT NULL,
  pack_id TEXT,
  version INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (project_id, idempotency_key)
);

-- Pay as you go settings. Enabling pay as you go also enables
-- charging for that account; settlement still needs cap headroom
-- and available USD or NGN balance at 1,500 naira per dollar.
CREATE TABLE payg_settings (
  user_id TEXT PRIMARY KEY REFERENCES users (id),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  monthly_cap_cents INTEGER CHECK (monthly_cap_cents IS NULL OR monthly_cap_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  wallet_currency TEXT NOT NULL DEFAULT 'USD'
    CHECK (wallet_currency IN ('USD', 'NGN')),
  auto_pause_overage INTEGER NOT NULL DEFAULT 1
    CHECK (auto_pause_overage IN (0, 1)),
  low_balance_threshold_minor INTEGER NOT NULL DEFAULT 0
    CHECK (low_balance_threshold_minor >= 0),
  charging_enabled INTEGER NOT NULL DEFAULT 0
    CHECK (charging_enabled IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Pay as you go wallet. Integer minor units only. USD and NGN
-- balances stay separate; the immutable ledger is truth.
CREATE TABLE wallet_accounts (
  user_id TEXT NOT NULL REFERENCES users (id),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'NGN')),
  balance_minor INTEGER NOT NULL DEFAULT 0,
  reserved_minor INTEGER NOT NULL DEFAULT 0 CHECK (reserved_minor >= 0),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'paused', 'closed')),
  low_balance_threshold_minor INTEGER NOT NULL DEFAULT 0
    CHECK (low_balance_threshold_minor >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, currency)
);

CREATE TABLE wallet_ledger_entries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'NGN')),
  kind TEXT NOT NULL CHECK (kind IN (
    'topup_credit', 'usage_debit', 'reserve', 'release',
    'refund_credit', 'reversal', 'admin_adjustment'
  )),
  amount_minor INTEGER NOT NULL,
  reserve_delta_minor INTEGER NOT NULL DEFAULT 0,
  balance_after_minor INTEGER,
  reserved_after_minor INTEGER,
  reference TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL,
  source_type TEXT,
  source_id TEXT,
  period_start TEXT,
  period_end TEXT,
  metadata_json TEXT,
  applied INTEGER NOT NULL DEFAULT 0 CHECK (applied IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX idx_wallet_ledger_user_time
  ON wallet_ledger_entries (user_id, currency, created_at);
CREATE INDEX idx_wallet_ledger_source
  ON wallet_ledger_entries (source_type, source_id);

CREATE TABLE wallet_topups (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'NGN')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  provider TEXT NOT NULL DEFAULT 'bachs',
  plan_code TEXT NOT NULL,
  product_id TEXT,
  checkout_reference TEXT NOT NULL UNIQUE,
  checkout_id TEXT,
  charge_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'failed', 'refunded', 'reversed')),
  webhook_event_id TEXT,
  paid_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_wallet_topups_user_time
  ON wallet_topups (user_id, created_at);

CREATE TABLE wallet_invoices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'NGN')),
  period_key TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  subtotal_minor INTEGER NOT NULL DEFAULT 0,
  total_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'issued', 'paid', 'void', 'refunded')),
  receipt_reference TEXT UNIQUE,
  issued_at TEXT,
  due_at TEXT,
  paid_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, currency, period_key)
);
CREATE INDEX idx_wallet_invoices_user_time
  ON wallet_invoices (user_id, created_at);

CREATE TABLE wallet_invoice_lines (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES wallet_invoices (id),
  meter_kind TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 0,
  unit TEXT NOT NULL,
  rate_minor INTEGER NOT NULL DEFAULT 0,
  amount_minor INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL
);
CREATE INDEX idx_wallet_invoice_lines_invoice
  ON wallet_invoice_lines (invoice_id);

CREATE TABLE wallet_alerts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'NGN')),
  kind TEXT NOT NULL CHECK (kind IN ('low_balance', 'cap_80', 'cap_100', 'paused')),
  threshold_minor INTEGER,
  detail TEXT,
  last_sent_at TEXT,
  acknowledged_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, currency, kind)
);

CREATE TABLE wallet_admin_audit (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT NOT NULL,
  target_user_id TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'NGN')),
  action TEXT NOT NULL,
  amount_minor INTEGER NOT NULL DEFAULT 0,
  balance_before_minor INTEGER,
  balance_after_minor INTEGER,
  reason TEXT NOT NULL,
  ledger_entry_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_wallet_admin_audit_target
  ON wallet_admin_audit (target_user_id, created_at);
