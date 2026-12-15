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
