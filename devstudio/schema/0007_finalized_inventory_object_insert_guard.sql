-- Once a generation is finalized, no additional objects may be appended.
-- This preserves the object count and byte total used to validate its manifest.
-- Candidate migration only; do not apply to live D1 without separate owner approval.

CREATE TRIGGER IF NOT EXISTS vault_inventory_object_insert_guard
BEFORE INSERT ON vault_inventory_objects
WHEN EXISTS (
  SELECT 1 FROM vault_inventory_snapshots s
  WHERE s.generation = NEW.generation AND s.complete = 1
)
BEGIN
  SELECT RAISE(ABORT, 'cannot append objects to a finalized vault inventory');
END;
