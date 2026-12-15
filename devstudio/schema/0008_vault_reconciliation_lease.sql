-- Candidate D1 migration only. Adds a single-owner reconciliation lease and
-- pre-scan generation allocator. Do not apply to live D1 without separate approval.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS vault_reconciliation_control (
  singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
  generation_counter INTEGER NOT NULL DEFAULT 0 CHECK (generation_counter >= 0),
  active_run_id TEXT,
  active_generation INTEGER,
  lease_owner TEXT,
  lease_acquired_at TEXT,
  lease_expires_at TEXT,
  last_released_run_id TEXT,
  last_released_generation INTEGER,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (
    (active_run_id IS NULL AND active_generation IS NULL AND lease_owner IS NULL
      AND lease_acquired_at IS NULL AND lease_expires_at IS NULL)
    OR
    (active_run_id IS NOT NULL AND length(active_run_id) BETWEEN 1 AND 128
      AND active_generation IS NOT NULL AND active_generation = generation_counter
      AND lease_owner IS NOT NULL AND length(lease_owner) BETWEEN 1 AND 128
      AND lease_acquired_at IS NOT NULL AND lease_expires_at IS NOT NULL
      AND lease_expires_at > lease_acquired_at)
  )
);

INSERT OR IGNORE INTO vault_reconciliation_control(singleton_id,generation_counter)
SELECT 1, COALESCE(MAX(generation),0) FROM vault_inventory_snapshots;

CREATE TRIGGER IF NOT EXISTS vault_reconciliation_control_update_guard
BEFORE UPDATE ON vault_reconciliation_control
WHEN NEW.singleton_id <> OLD.singleton_id
  OR NEW.generation_counter < OLD.generation_counter
  OR NEW.generation_counter > OLD.generation_counter + 1
  OR (NEW.active_run_id IS NOT NULL AND NEW.generation_counter <> OLD.generation_counter + 1
      AND NEW.active_run_id IS NOT OLD.active_run_id)
  OR (OLD.active_run_id IS NOT NULL AND NEW.active_run_id IS NOT NULL
      AND OLD.lease_expires_at > NEW.lease_acquired_at
      AND (NEW.active_run_id IS NOT OLD.active_run_id
        OR NEW.active_generation IS NOT OLD.active_generation
        OR NEW.lease_owner IS NOT OLD.lease_owner
        OR NEW.lease_acquired_at IS NOT OLD.lease_acquired_at
        OR NEW.lease_expires_at IS NOT OLD.lease_expires_at))
  OR (OLD.active_run_id IS NOT NULL AND NEW.active_run_id IS NULL
      AND (NEW.generation_counter <> OLD.generation_counter
        OR NEW.last_released_run_id IS NOT OLD.active_run_id
        OR NEW.last_released_generation IS NOT OLD.active_generation))
  OR (OLD.active_run_id IS NULL AND NEW.active_run_id IS NULL
      AND NEW.generation_counter <> OLD.generation_counter)
BEGIN
  SELECT RAISE(ABORT, 'invalid vault reconciliation lease transition');
END;

CREATE TRIGGER IF NOT EXISTS vault_reconciliation_lease_acquired_audit
AFTER UPDATE ON vault_reconciliation_control
WHEN NEW.active_run_id IS NOT NULL
 AND (OLD.active_run_id IS NULL OR NEW.active_run_id <> OLD.active_run_id)
BEGIN
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,details_json)
  VALUES(
    'vault-reconciliation-acquired:' || NEW.active_run_id,
    NEW.lease_owner,
    CASE WHEN OLD.active_run_id IS NULL THEN 'storage.reconciliation.lease_acquired'
         ELSE 'storage.reconciliation.lease_recovered' END,
    'vault_reconciliation', NEW.active_run_id,
    '{"generation":' || NEW.active_generation || '}'
  );
END;

CREATE TRIGGER IF NOT EXISTS vault_reconciliation_lease_released_audit
AFTER UPDATE ON vault_reconciliation_control
WHEN OLD.active_run_id IS NOT NULL AND NEW.active_run_id IS NULL
BEGIN
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,details_json)
  VALUES(
    'vault-reconciliation-released:' || OLD.active_run_id,
    OLD.lease_owner,
    'storage.reconciliation.lease_released',
    'vault_reconciliation', OLD.active_run_id,
    '{"generation":' || OLD.active_generation || '}'
  );
END;

CREATE TRIGGER IF NOT EXISTS vault_reconciliation_control_no_delete
BEFORE DELETE ON vault_reconciliation_control
BEGIN
  SELECT RAISE(ABORT, 'vault reconciliation control cannot be deleted');
END;
