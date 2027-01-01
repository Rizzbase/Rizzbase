-- Pay as you go wallet (migration 0022): account balance, top up
-- channel, immutable ledger, invoices, alerts and settlement.
-- Integer minor units only: USD cents, NGN kobo. Balances stay
-- separate per currency with no silent conversion. The ledger is
-- truth; wallet_accounts balance is a cache kept in step by the
-- same batch that claims each ledger entry. Corrections are new
-- reversal entries. Nothing here updates or deletes a ledger row.
-- Charging stays gated: payg_settings.charging_enabled defaults 0
-- and only opens after rates, Bachs top up products and a signed
-- webhook proof are approved. No real charge happens from this
-- migration alone.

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

ALTER TABLE payg_settings ADD COLUMN wallet_currency TEXT NOT NULL DEFAULT 'USD'
  CHECK (wallet_currency IN ('USD', 'NGN'));
ALTER TABLE payg_settings ADD COLUMN auto_pause_overage INTEGER NOT NULL DEFAULT 1
  CHECK (auto_pause_overage IN (0, 1));
ALTER TABLE payg_settings ADD COLUMN low_balance_threshold_minor INTEGER NOT NULL DEFAULT 0
  CHECK (low_balance_threshold_minor >= 0);
ALTER TABLE payg_settings ADD COLUMN charging_enabled INTEGER NOT NULL DEFAULT 0
  CHECK (charging_enabled IN (0, 1));
