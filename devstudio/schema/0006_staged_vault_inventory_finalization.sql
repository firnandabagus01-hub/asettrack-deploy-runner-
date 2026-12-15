-- Allow large inventories to be assembled in bounded D1 batches without
-- exposing partial generations to quota admission. A generation becomes
-- authoritative only through one guarded 0 -> 1 finalization transition.
-- Candidate migration only; do not apply to live D1 without separate approval.

DROP TRIGGER IF EXISTS vault_inventory_snapshot_no_update;

CREATE TRIGGER IF NOT EXISTS vault_inventory_snapshot_insert_incomplete
BEFORE INSERT ON vault_inventory_snapshots
WHEN NEW.complete <> 0
BEGIN
  SELECT RAISE(ABORT, 'vault inventory must be staged as incomplete');
END;

CREATE TRIGGER IF NOT EXISTS vault_inventory_snapshot_finalize_guard
BEFORE UPDATE ON vault_inventory_snapshots
WHEN NOT (
  OLD.complete = 0
  AND NEW.complete = 1
  AND NEW.generation = OLD.generation
  AND NEW.observed_bytes = OLD.observed_bytes
  AND NEW.object_count = OLD.object_count
  AND NEW.inventory_sha256 = OLD.inventory_sha256
  AND NEW.recorded_by = OLD.recorded_by
  AND NEW.created_at = OLD.created_at
  AND NEW.object_count = (
    SELECT COUNT(*) FROM vault_inventory_objects o
    WHERE o.generation = OLD.generation
  )
  AND NEW.observed_bytes = (
    SELECT COALESCE(SUM(o.stored_bytes), 0) FROM vault_inventory_objects o
    WHERE o.generation = OLD.generation
  )
)
BEGIN
  SELECT RAISE(ABORT, 'inventory finalization requires exact staged object count and byte total');
END;

-- The snapshot may be finalized exactly once. Its object rows are already
-- immutable under migration 0005; after finalization the snapshot is immutable.
