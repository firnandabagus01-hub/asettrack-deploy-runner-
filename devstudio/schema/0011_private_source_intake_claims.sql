-- Candidate migration: immutable intake identity and replay protection.
-- Do not apply to live D1 until migration history, backup, rollback, and free-tier
-- availability are independently verified and deployment is explicitly approved.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS source_intake_nonces (
  nonce_sha256 TEXT PRIMARY KEY CHECK (
    length(nonce_sha256) = 64 AND nonce_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  principal TEXT NOT NULL CHECK (principal = 'devstudio-source-intake'),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS idx_source_intake_nonce_expiry ON source_intake_nonces(expires_at);

CREATE TRIGGER IF NOT EXISTS source_intake_nonce_no_update
BEFORE UPDATE ON source_intake_nonces
BEGIN SELECT RAISE(ABORT, 'source intake nonce claims are immutable'); END;

CREATE TRIGGER IF NOT EXISTS source_intake_nonce_delete_only_expired
BEFORE DELETE ON source_intake_nonces
WHEN OLD.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT, 'active source intake nonce cannot be deleted'); END;

CREATE TRIGGER IF NOT EXISTS source_intake_nonce_audit
AFTER INSERT ON source_intake_nonces
BEGIN
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES('source-intake-nonce:' || NEW.nonce_sha256,NEW.principal,
    'source.intake.request_authenticated','source_intake_nonce',NEW.nonce_sha256,NULL,
    '{"nonce_claimed":true}');
END;

CREATE TABLE IF NOT EXISTS source_intake_claims (
  claim_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id),
  revision_id TEXT NOT NULL CHECK (length(revision_id) BETWEEN 1 AND 128),
  target TEXT NOT NULL CHECK (target IN ('website','android-group')),
  source_sha256 TEXT NOT NULL CHECK (
    length(source_sha256) = 64 AND source_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  manifest_sha256 TEXT NOT NULL CHECK (
    length(manifest_sha256) = 64 AND manifest_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  archive_size INTEGER NOT NULL CHECK (archive_size > 0 AND archive_size <= 52428800),
  source_object_key TEXT NOT NULL UNIQUE,
  manifest_object_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved','stored','verified','rejected')),
  source_readback_verified_at TEXT,
  manifest_readback_verified_at TEXT,
  verification_id TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(project_id, revision_id),
  UNIQUE(project_id, source_sha256)
);
CREATE INDEX IF NOT EXISTS idx_source_intake_claims_status
  ON source_intake_claims(status, created_at);

CREATE TRIGGER IF NOT EXISTS source_intake_claim_identity_immutable
BEFORE UPDATE ON source_intake_claims
WHEN NEW.claim_id <> OLD.claim_id OR NEW.project_id <> OLD.project_id
  OR NEW.revision_id <> OLD.revision_id OR NEW.target <> OLD.target
  OR NEW.source_sha256 <> OLD.source_sha256 OR NEW.manifest_sha256 <> OLD.manifest_sha256
  OR NEW.archive_size <> OLD.archive_size OR NEW.source_object_key <> OLD.source_object_key
  OR NEW.manifest_object_key <> OLD.manifest_object_key
  OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at
BEGIN SELECT RAISE(ABORT, 'source intake claim identity is immutable'); END;

CREATE TRIGGER IF NOT EXISTS source_intake_claim_transition_guard
BEFORE UPDATE OF status ON source_intake_claims
WHEN NOT ((OLD.status='reserved' AND NEW.status IN ('stored','rejected'))
  OR (OLD.status='stored' AND NEW.status IN ('verified','rejected')))
BEGIN SELECT RAISE(ABORT, 'invalid source intake claim transition'); END;

CREATE TRIGGER IF NOT EXISTS source_intake_claim_stored_guard
BEFORE UPDATE OF status ON source_intake_claims
WHEN NEW.status IN ('stored','verified')
  AND (NEW.source_readback_verified_at IS NULL OR NEW.manifest_readback_verified_at IS NULL)
BEGIN SELECT RAISE(ABORT, 'stored source requires verified read-back of archive and manifest'); END;

CREATE TRIGGER IF NOT EXISTS source_intake_claim_verified_guard
BEFORE UPDATE OF status ON source_intake_claims
WHEN NEW.status='verified' AND (NEW.verification_id IS NULL OR NOT EXISTS (
  SELECT 1 FROM revision_verifications v
  WHERE v.verification_id=NEW.verification_id AND v.project_id=NEW.project_id
    AND v.revision_id=NEW.revision_id AND v.source_sha256=NEW.source_sha256
    AND v.manifest_sha256=NEW.manifest_sha256
))
BEGIN SELECT RAISE(ABORT, 'verified claim requires matching immutable revision attestation'); END;

CREATE TRIGGER IF NOT EXISTS source_intake_claim_no_delete
BEFORE DELETE ON source_intake_claims
BEGIN SELECT RAISE(ABORT, 'source intake claims are retained for audit and idempotency'); END;
