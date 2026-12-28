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
