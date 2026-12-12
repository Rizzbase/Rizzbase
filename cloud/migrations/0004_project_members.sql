-- Project roles and audit log. Apply before deploying member routes.
-- Roles govern who may act on a project. The server still holds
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
