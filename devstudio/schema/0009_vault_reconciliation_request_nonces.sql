-- Candidate D1 migration only. Provides replay protection for a future
-- authenticated service-to-service reconciliation request. Do not apply live.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS vault_reconciliation_nonce_claims (
  nonce_sha256 TEXT PRIMARY KEY
    CHECK (length(nonce_sha256) = 64 AND nonce_sha256 NOT GLOB '*[^0-9a-f]*'),
  principal TEXT NOT NULL CHECK (principal = 'devstudio-vault-reconciler'),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS idx_vault_reconciliation_nonce_expiry
  ON vault_reconciliation_nonce_claims(expires_at);

CREATE TRIGGER IF NOT EXISTS vault_reconciliation_nonce_no_update
BEFORE UPDATE ON vault_reconciliation_nonce_claims
BEGIN
  SELECT RAISE(ABORT, 'reconciliation nonce claims are immutable');
END;

CREATE TRIGGER IF NOT EXISTS vault_reconciliation_nonce_delete_only_expired
BEFORE DELETE ON vault_reconciliation_nonce_claims
WHEN OLD.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN
  SELECT RAISE(ABORT, 'active reconciliation nonce cannot be deleted');
END;

CREATE TRIGGER IF NOT EXISTS vault_reconciliation_nonce_insert_audit
AFTER INSERT ON vault_reconciliation_nonce_claims
BEGIN
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,details_json)
  VALUES(
    'vault-reconciliation-request:' || NEW.nonce_sha256,
    NEW.principal,
    'storage.reconciliation.request_authenticated',
    'vault_reconciliation_request',
    NEW.nonce_sha256,
    '{"nonce_claimed":true}'
  );
END;
