-- Harden source-intake evidence after the reserved -> stored transition.
-- Candidate migration only; do not apply to live D1 without the documented approval.
PRAGMA foreign_keys = ON;

CREATE TRIGGER IF NOT EXISTS source_intake_claim_initial_state_guard
BEFORE INSERT ON source_intake_claims
WHEN NEW.storage_status <> 'reserved'
  OR NEW.source_object_ref_sha256 IS NOT NULL
  OR NEW.manifest_object_ref_sha256 IS NOT NULL
  OR NEW.source_readback_verified_at IS NOT NULL
  OR NEW.manifest_readback_verified_at IS NOT NULL
  OR NEW.verification_id IS NOT NULL
  OR NEW.verified_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'source intake claims must start reserved and unverified without storage evidence');
END;

CREATE TRIGGER IF NOT EXISTS source_intake_claim_storage_evidence_immutable
BEFORE UPDATE ON source_intake_claims
WHEN (
  OLD.storage_status <> 'reserved'
  AND (
    NEW.source_object_ref_sha256 IS NOT OLD.source_object_ref_sha256
    OR NEW.manifest_object_ref_sha256 IS NOT OLD.manifest_object_ref_sha256
    OR NEW.source_readback_verified_at IS NOT OLD.source_readback_verified_at
    OR NEW.manifest_readback_verified_at IS NOT OLD.manifest_readback_verified_at
  )
) OR (
  OLD.storage_status = 'reserved' AND NEW.storage_status = 'reserved'
  AND (
    NEW.source_object_ref_sha256 IS NOT OLD.source_object_ref_sha256
    OR NEW.manifest_object_ref_sha256 IS NOT OLD.manifest_object_ref_sha256
    OR NEW.source_readback_verified_at IS NOT OLD.source_readback_verified_at
    OR NEW.manifest_readback_verified_at IS NOT OLD.manifest_readback_verified_at
  )
)
BEGIN
  SELECT RAISE(ABORT, 'source intake storage evidence may only be recorded during reserved-to-stored');
END;

CREATE TRIGGER IF NOT EXISTS source_intake_claim_verification_pair_guard
BEFORE UPDATE OF verification_id, verified_at ON source_intake_claims
WHEN NOT (
  (OLD.verification_id IS NULL AND OLD.verified_at IS NULL
    AND NEW.verification_id IS NOT NULL AND NEW.verified_at IS NOT NULL)
  OR (NEW.verification_id IS OLD.verification_id AND NEW.verified_at IS OLD.verified_at)
)
BEGIN
  SELECT RAISE(ABORT, 'source intake verification ID and timestamp must be set together once');
END;

DROP TRIGGER IF EXISTS source_intake_claim_accounted_guard;
CREATE TRIGGER source_intake_claim_accounted_guard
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
    AND q.inventory_sha256=s.inventory_sha256
    AND q.observed_bytes=s.observed_bytes
    AND q.inventory_expires_at IS NOT NULL
    AND q.inventory_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
)
BEGIN
  SELECT RAISE(ABORT, 'quota release requires a later fresh complete inventory confirming both exact objects');
END;
