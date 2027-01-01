-- App users dashboard (migration 0018).
-- Display name and app role are safe owner visible fields. Password
-- hashes, session tokens and reset tokens never leave the Worker.
-- Auth events hold routing facts only: event name, provider and time.
-- No password, token, secret or record content is ever written here.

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
