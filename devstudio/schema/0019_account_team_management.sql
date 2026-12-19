-- PALAPA DevStudio team identity, technician operations, and per-account permission overrides.
-- Authentication credentials remain in Firebase Auth. D1 stores authorization metadata only.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS devstudio_accounts (
  user_id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  display_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','active','suspended')),
  role TEXT NOT NULL DEFAULT 'technician'
    CHECK (role IN ('owner','admin','technician')),
  permission_overrides_json TEXT NOT NULL DEFAULT '{}'
    CHECK (json_valid(permission_overrides_json) AND json_type(permission_overrides_json) = 'object'),
  invited_by TEXT,
  approved_by TEXT,
  approved_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_login_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_devstudio_single_owner
  ON devstudio_accounts(role) WHERE role = 'owner';
CREATE INDEX IF NOT EXISTS idx_devstudio_accounts_status
  ON devstudio_accounts(status, created_at DESC);

CREATE TABLE IF NOT EXISTS devstudio_team_invites (
  invite_id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  token_sha256 TEXT NOT NULL UNIQUE CHECK (
    length(token_sha256) = 64 AND token_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  role TEXT NOT NULL DEFAULT 'technician' CHECK (role IN ('admin','technician')),
  permission_overrides_json TEXT NOT NULL DEFAULT '{}'
    CHECK (json_valid(permission_overrides_json) AND json_type(permission_overrides_json) = 'object'),
  created_by TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_by TEXT,
  used_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_devstudio_invites_email
  ON devstudio_team_invites(email, expires_at DESC);

CREATE TABLE IF NOT EXISTS devstudio_account_audit (
  event_id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  target_user_id TEXT,
  action TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_devstudio_account_audit_created
  ON devstudio_account_audit(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_devstudio_account_audit_target
  ON devstudio_account_audit(target_user_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS devstudio_account_identity_immutable
BEFORE UPDATE ON devstudio_accounts
WHEN NEW.user_id <> OLD.user_id OR NEW.created_at <> OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'DevStudio account identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS devstudio_account_audit_no_update
BEFORE UPDATE ON devstudio_account_audit
BEGIN
  SELECT RAISE(ABORT, 'DevStudio account audit is append-only');
END;

CREATE TRIGGER IF NOT EXISTS devstudio_account_audit_no_delete
BEFORE DELETE ON devstudio_account_audit
BEGIN
  SELECT RAISE(ABORT, 'DevStudio account audit is append-only');
END;
