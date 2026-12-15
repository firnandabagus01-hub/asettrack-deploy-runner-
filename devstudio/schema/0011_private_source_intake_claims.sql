-- Candidate migration: immutable intake identity, quota reservations, and replay protection.
-- Requires migrations 0004 (revision_verifications) and 0005 (vault quota ledger).
-- Do not apply to live D1 until migration history, backup, rollback, and free-tier
-- availability are independently verified and deployment is explicitly approved.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS source_intake_nonces (
  nonce_sha256 TEXT PRIMARY KEY CHECK (
    length(nonce_sha256) = 64 AND nonce_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  principal TEXT NOT NULL CHECK (principal = 'devstudio-source-intake'),
  claim_id TEXT NOT NULL UNIQUE,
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
  manifest_size INTEGER NOT NULL CHECK (manifest_size > 0 AND manifest_size <= 8192),
  source_object_key TEXT NOT NULL UNIQUE,
  manifest_object_key TEXT NOT NULL UNIQUE,
  reserved_inventory_generation INTEGER NOT NULL REFERENCES vault_inventory_snapshots(generation),
  source_object_ref_sha256 TEXT CHECK (
    source_object_ref_sha256 IS NULL OR
    (length(source_object_ref_sha256) = 64 AND source_object_ref_sha256 NOT GLOB '*[^0-9a-f]*')
  ),
  manifest_object_ref_sha256 TEXT CHECK (
    manifest_object_ref_sha256 IS NULL OR
    (length(manifest_object_ref_sha256) = 64 AND manifest_object_ref_sha256 NOT GLOB '*[^0-9a-f]*')
  ),
  storage_status TEXT NOT NULL DEFAULT 'reserved'
    CHECK (storage_status IN ('reserved','stored','accounted')),
  source_readback_verified_at TEXT,
  manifest_readback_verified_at TEXT,
  verification_id TEXT,
  verified_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(project_id, revision_id),
  UNIQUE(project_id, source_sha256)
);
CREATE INDEX IF NOT EXISTS idx_source_intake_claims_status
  ON source_intake_claims(storage_status, created_at);

-- A new intake claim consumes the same shared 8 GiB quota budget as other
-- vault reservations, and only against a fresh, complete provider inventory.
CREATE TRIGGER IF NOT EXISTS source_intake_claim_quota_guard
BEFORE INSERT ON source_intake_claims
WHEN NOT EXISTS (
  SELECT 1 FROM vault_quota_state q
  JOIN vault_inventory_snapshots s ON s.generation=q.inventory_generation
  WHERE q.singleton_id=1 AND q.inventory_status='complete' AND s.complete=1
    AND q.inventory_sha256=s.inventory_sha256
    AND q.observed_bytes=s.observed_bytes
    AND q.inventory_expires_at IS NOT NULL
    AND q.inventory_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
    AND q.observed_bytes + q.reserved_bytes + NEW.archive_size + NEW.manifest_size <= 8589934592
    AND NEW.reserved_inventory_generation=q.inventory_generation
)
BEGIN SELECT RAISE(ABORT, 'source intake requires fresh inventory and available free quota'); END;

CREATE TRIGGER IF NOT EXISTS source_intake_claim_reserve_quota
AFTER INSERT ON source_intake_claims
BEGIN
  UPDATE vault_quota_state SET reserved_bytes=reserved_bytes+NEW.archive_size+NEW.manifest_size,
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE singleton_id=1;
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES('source-intake-claim:' || NEW.claim_id,NEW.created_by,
    'source.intake.quota_reserved','source_intake_claim',NEW.claim_id,NEW.project_id,
    '{"archive_bytes":' || NEW.archive_size || ',"manifest_bytes":' || NEW.manifest_size || '}');
END;

CREATE TRIGGER IF NOT EXISTS source_intake_claim_identity_immutable
BEFORE UPDATE ON source_intake_claims
WHEN NEW.claim_id <> OLD.claim_id OR NEW.project_id <> OLD.project_id
  OR NEW.revision_id <> OLD.revision_id OR NEW.target <> OLD.target
  OR NEW.source_sha256 <> OLD.source_sha256 OR NEW.manifest_sha256 <> OLD.manifest_sha256
  OR NEW.archive_size <> OLD.archive_size OR NEW.manifest_size <> OLD.manifest_size
  OR NEW.source_object_key <> OLD.source_object_key OR NEW.manifest_object_key <> OLD.manifest_object_key
  OR NEW.reserved_inventory_generation <> OLD.reserved_inventory_generation
  OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at
BEGIN SELECT RAISE(ABORT, 'source intake claim identity is immutable'); END;

CREATE TRIGGER IF NOT EXISTS source_intake_claim_storage_transition_guard
BEFORE UPDATE OF storage_status ON source_intake_claims
WHEN NOT ((OLD.storage_status='reserved' AND NEW.storage_status='stored')
  OR (OLD.storage_status='stored' AND NEW.storage_status='accounted'))
BEGIN SELECT RAISE(ABORT, 'invalid source intake storage transition'); END;

CREATE TRIGGER IF NOT EXISTS source_intake_claim_stored_guard
BEFORE UPDATE OF storage_status ON source_intake_claims
WHEN NEW.storage_status IN ('stored','accounted')
  AND (NEW.source_readback_verified_at IS NULL OR NEW.manifest_readback_verified_at IS NULL
    OR NEW.source_object_ref_sha256 IS NULL OR NEW.manifest_object_ref_sha256 IS NULL)
BEGIN SELECT RAISE(ABORT, 'stored source requires both exact provider read-backs'); END;

CREATE TRIGGER IF NOT EXISTS source_intake_claim_accounted_guard
BEFORE UPDATE OF storage_status ON source_intake_claims
WHEN NEW.storage_status='accounted' AND NOT EXISTS (
  SELECT 1 FROM vault_quota_state q
  JOIN vault_inventory_snapshots s ON s.generation=q.inventory_generation
  JOIN vault_inventory_objects source_obj
    ON source_obj.generation=q.inventory_generation
    AND source_obj.object_ref_sha256=NEW.source_object_ref_sha256
    AND source_obj.stored_bytes=NEW.archive_size
  JOIN vault_inventory_objects manifest_obj
    ON manifest_obj.generation=q.inventory_generation
    AND manifest_obj.object_ref_sha256=NEW.manifest_object_ref_sha256
    AND manifest_obj.stored_bytes=NEW.manifest_size
  WHERE q.singleton_id=1 AND q.inventory_status='complete' AND s.complete=1
    AND q.inventory_generation > NEW.reserved_inventory_generation
)
BEGIN SELECT RAISE(ABORT, 'quota reservation release requires later complete inventory confirming both objects'); END;

CREATE TRIGGER IF NOT EXISTS source_intake_claim_release_quota
AFTER UPDATE OF storage_status ON source_intake_claims
WHEN NEW.storage_status='accounted'
BEGIN
  UPDATE vault_quota_state SET reserved_bytes=reserved_bytes-OLD.archive_size-OLD.manifest_size,
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE singleton_id=1;
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES('source-intake-accounted:' || NEW.claim_id,NEW.created_by,
    'source.intake.quota_accounted','source_intake_claim',NEW.claim_id,NEW.project_id,
    '{"reserved_bytes_released":' || (OLD.archive_size+OLD.manifest_size) || '}');
END;

CREATE TRIGGER IF NOT EXISTS source_intake_claim_verification_immutable
BEFORE UPDATE ON source_intake_claims
WHEN OLD.verification_id IS NOT NULL AND
  (NEW.verification_id IS NOT OLD.verification_id OR NEW.verified_at IS NOT OLD.verified_at)
BEGIN SELECT RAISE(ABORT, 'source intake verification identity is immutable'); END;

CREATE TRIGGER IF NOT EXISTS source_intake_claim_verification_guard
BEFORE UPDATE OF verification_id ON source_intake_claims
WHEN NEW.verification_id IS NOT NULL AND (OLD.verification_id IS NOT NULL OR
  NEW.verified_at IS NULL OR NOT EXISTS (
    SELECT 1 FROM revision_verifications v
    WHERE v.verification_id=NEW.verification_id AND v.project_id=NEW.project_id
      AND v.revision_id=NEW.revision_id AND v.source_sha256=NEW.source_sha256
      AND v.manifest_sha256=NEW.manifest_sha256
  ))
BEGIN SELECT RAISE(ABORT, 'verification requires matching immutable revision attestation'); END;

CREATE TRIGGER IF NOT EXISTS source_intake_claim_no_delete
BEFORE DELETE ON source_intake_claims
BEGIN SELECT RAISE(ABORT, 'source intake claims are retained for audit and idempotency'); END;
