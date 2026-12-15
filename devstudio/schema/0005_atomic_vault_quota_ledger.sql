-- Candidate D1 migration only. Do not apply to live D1 without separate owner approval.
-- The trusted reconciler must write a complete inventory and update vault_quota_state
-- in one D1 batch before any reservation can be admitted.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS vault_inventory_snapshots (
  generation INTEGER PRIMARY KEY CHECK (generation > 0),
  observed_bytes INTEGER NOT NULL CHECK (observed_bytes >= 0),
  object_count INTEGER NOT NULL CHECK (object_count >= 0),
  inventory_sha256 TEXT NOT NULL CHECK (
    length(inventory_sha256) = 64 AND inventory_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  complete INTEGER NOT NULL CHECK (complete IN (0,1)),
  recorded_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS vault_inventory_objects (
  generation INTEGER NOT NULL REFERENCES vault_inventory_snapshots(generation),
  object_ref_sha256 TEXT NOT NULL CHECK (
    length(object_ref_sha256) = 64 AND object_ref_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  stored_bytes INTEGER NOT NULL CHECK (stored_bytes >= 0),
  PRIMARY KEY(generation, object_ref_sha256)
);

CREATE TABLE IF NOT EXISTS vault_quota_state (
  singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
  observed_bytes INTEGER NOT NULL DEFAULT 0 CHECK (observed_bytes >= 0),
  reserved_bytes INTEGER NOT NULL DEFAULT 0 CHECK (reserved_bytes >= 0),
  inventory_generation INTEGER,
  inventory_sha256 TEXT,
  inventory_completed_at TEXT,
  inventory_expires_at TEXT,
  inventory_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (inventory_status IN ('unknown','complete','degraded')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(inventory_generation) REFERENCES vault_inventory_snapshots(generation),
);
INSERT OR IGNORE INTO vault_quota_state(singleton_id) VALUES (1);

CREATE TABLE IF NOT EXISTS vault_upload_reservations (
  reservation_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id),
  idempotency_key TEXT NOT NULL UNIQUE,
  object_ref_sha256 TEXT NOT NULL UNIQUE CHECK (
    length(object_ref_sha256) = 64 AND object_ref_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  reserved_bytes INTEGER NOT NULL CHECK (reserved_bytes > 0 AND reserved_bytes <= 8589934592),
  status TEXT NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved','provider_verified','committed','released')),
  reserved_inventory_generation INTEGER NOT NULL
    REFERENCES vault_inventory_snapshots(generation),
  provider_verified_at TEXT,
  provider_absence_confirmed INTEGER NOT NULL DEFAULT 0
    CHECK (provider_absence_confirmed IN (0,1)),
  terminal_inventory_generation INTEGER
    REFERENCES vault_inventory_snapshots(generation),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_vault_reservations_status
  ON vault_upload_reservations(status, created_at);

-- Only a fresh, complete inventory can admit a reservation. The trigger and its
-- counter update execute inside the same SQLite/D1 write transaction.
CREATE TRIGGER IF NOT EXISTS vault_reservation_admission_guard
BEFORE INSERT ON vault_upload_reservations
WHEN NOT EXISTS (
  SELECT 1 FROM vault_quota_state q
  JOIN vault_inventory_snapshots s ON s.generation = q.inventory_generation
  WHERE q.singleton_id = 1
    AND q.inventory_status = 'complete'
    AND s.complete = 1
    AND q.inventory_sha256 = s.inventory_sha256
    AND q.observed_bytes = s.observed_bytes
    AND q.inventory_expires_at IS NOT NULL
    AND q.inventory_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
    AND q.observed_bytes + q.reserved_bytes + NEW.reserved_bytes <= 8589934592
    AND NEW.reserved_inventory_generation = q.inventory_generation
)
BEGIN
  SELECT RAISE(ABORT, 'vault quota unavailable or capacity exceeded');
END;

CREATE TRIGGER IF NOT EXISTS vault_reservation_add_counter
AFTER INSERT ON vault_upload_reservations
BEGIN
  UPDATE vault_quota_state
  SET reserved_bytes = reserved_bytes + NEW.reserved_bytes,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE singleton_id = 1;
  INSERT INTO audit_events
    (event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES
    ('vault-reservation-created:' || NEW.reservation_id,NEW.created_by,
     'storage.reservation.created','vault_reservation',NEW.reservation_id,NEW.project_id,
     '{"bytes":' || NEW.reserved_bytes || ',"inventory_generation":' ||
       NEW.reserved_inventory_generation || '}');
END;

CREATE TRIGGER IF NOT EXISTS vault_reservation_identity_immutable
BEFORE UPDATE ON vault_upload_reservations
WHEN NEW.reservation_id <> OLD.reservation_id
  OR NEW.idempotency_key <> OLD.idempotency_key
  OR NEW.object_ref_sha256 <> OLD.object_ref_sha256
  OR NEW.reserved_bytes <> OLD.reserved_bytes
  OR NEW.reserved_inventory_generation <> OLD.reserved_inventory_generation
  OR NEW.created_by <> OLD.created_by
  OR NEW.created_at <> OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'vault reservation identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS vault_reservation_transition_guard
BEFORE UPDATE OF status ON vault_upload_reservations
WHEN NOT (
  (OLD.status = 'reserved' AND NEW.status IN ('provider_verified','released')) OR
  (OLD.status = 'provider_verified' AND NEW.status IN ('committed','released'))
)
BEGIN
  SELECT RAISE(ABORT, 'invalid vault reservation transition');
END;

CREATE TRIGGER IF NOT EXISTS vault_reservation_verified_guard
BEFORE UPDATE OF status ON vault_upload_reservations
WHEN NEW.status = 'provider_verified'
 AND (NEW.provider_verified_at IS NULL OR OLD.status <> 'reserved')
BEGIN
  SELECT RAISE(ABORT, 'provider verification requires a timestamp and reserved state');
END;

CREATE TRIGGER IF NOT EXISTS vault_reservation_commit_guard
BEFORE UPDATE OF status ON vault_upload_reservations
WHEN NEW.status = 'committed'
 AND NOT EXISTS (
   SELECT 1 FROM vault_quota_state q
   JOIN vault_inventory_objects o
     ON o.generation = q.inventory_generation
    AND o.object_ref_sha256 = OLD.object_ref_sha256
   WHERE q.singleton_id = 1
     AND q.inventory_status = 'complete'
     AND q.inventory_generation > OLD.reserved_inventory_generation
     AND o.stored_bytes = OLD.reserved_bytes
 )
BEGIN
  SELECT RAISE(ABORT, 'commit requires a later complete inventory confirming exact object size');
END;

CREATE TRIGGER IF NOT EXISTS vault_reservation_release_guard
BEFORE UPDATE OF status ON vault_upload_reservations
WHEN NEW.status = 'released'
 AND NOT (
   NEW.provider_absence_confirmed = 1
   AND NEW.terminal_inventory_generation IS NOT NULL
   AND EXISTS (
     SELECT 1 FROM vault_quota_state q
     JOIN vault_inventory_snapshots s ON s.generation = q.inventory_generation
     WHERE q.singleton_id = 1
       AND q.inventory_status = 'complete'
       AND q.inventory_generation = NEW.terminal_inventory_generation
       AND q.inventory_generation > OLD.reserved_inventory_generation
       AND s.complete = 1
       AND NOT EXISTS (
         SELECT 1 FROM vault_inventory_objects o
         WHERE o.generation = q.inventory_generation
           AND o.object_ref_sha256 = OLD.object_ref_sha256
       )
   )
 )
BEGIN
  SELECT RAISE(ABORT, 'release requires later complete inventory proving object absence');
END;

CREATE TRIGGER IF NOT EXISTS vault_reservation_release_counter
AFTER UPDATE OF status ON vault_upload_reservations
WHEN NEW.status IN ('committed','released')
BEGIN
  UPDATE vault_quota_state
  SET reserved_bytes = reserved_bytes - OLD.reserved_bytes,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE singleton_id = 1;
  INSERT INTO audit_events
    (event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES
    ('vault-reservation-terminal:' || OLD.reservation_id,NEW.created_by,
     CASE NEW.status WHEN 'committed' THEN 'storage.reservation.committed'
                     ELSE 'storage.reservation.released' END,
     'vault_reservation',OLD.reservation_id,OLD.project_id,
     '{"bytes":' || OLD.reserved_bytes || ',"status":"' || NEW.status || '"}');
END;

CREATE TRIGGER IF NOT EXISTS vault_reservation_no_delete
BEFORE DELETE ON vault_upload_reservations
BEGIN
  SELECT RAISE(ABORT, 'vault reservations are retained for audit and idempotency');
END;

CREATE TRIGGER IF NOT EXISTS vault_inventory_snapshot_no_update
BEFORE UPDATE ON vault_inventory_snapshots
BEGIN
  SELECT RAISE(ABORT, 'vault inventory snapshots are immutable');
END;

CREATE TRIGGER IF NOT EXISTS vault_inventory_snapshot_no_delete
BEFORE DELETE ON vault_inventory_snapshots
BEGIN
  SELECT RAISE(ABORT, 'vault inventory snapshots are immutable');
END;

CREATE TRIGGER IF NOT EXISTS vault_inventory_object_no_update
BEFORE UPDATE ON vault_inventory_objects
BEGIN
  SELECT RAISE(ABORT, 'vault inventory objects are immutable');
END;

CREATE TRIGGER IF NOT EXISTS vault_inventory_object_no_delete
BEFORE DELETE ON vault_inventory_objects
BEGIN
  SELECT RAISE(ABORT, 'vault inventory objects are immutable');
END;

CREATE TRIGGER IF NOT EXISTS vault_quota_inventory_guard
BEFORE UPDATE OF observed_bytes, inventory_generation, inventory_sha256,
                 inventory_completed_at, inventory_expires_at, inventory_status
ON vault_quota_state
WHEN NEW.inventory_status = 'complete'
 AND NOT EXISTS (
   SELECT 1 FROM vault_inventory_snapshots s
   WHERE s.generation = NEW.inventory_generation
     AND s.complete = 1
     AND s.inventory_sha256 = NEW.inventory_sha256
     AND s.observed_bytes = NEW.observed_bytes
     AND s.object_count = (
       SELECT COUNT(*) FROM vault_inventory_objects o
       WHERE o.generation = s.generation
     )
     AND s.observed_bytes = (
       SELECT COALESCE(SUM(o.stored_bytes),0) FROM vault_inventory_objects o
       WHERE o.generation = s.generation
     )
     AND NEW.inventory_completed_at IS NOT NULL
     AND NEW.inventory_expires_at > NEW.inventory_completed_at
 )
BEGIN
  SELECT RAISE(ABORT, 'quota state requires a complete, internally consistent inventory');
END;

CREATE TRIGGER IF NOT EXISTS vault_quota_state_singleton_guard
BEFORE UPDATE ON vault_quota_state
WHEN NEW.singleton_id <> OLD.singleton_id
  OR NEW.reserved_bytes < 0
BEGIN
  SELECT RAISE(ABORT, 'invalid vault quota state');
END;

CREATE TRIGGER IF NOT EXISTS vault_quota_state_no_delete
BEFORE DELETE ON vault_quota_state
BEGIN
  SELECT RAISE(ABORT, 'vault quota state cannot be deleted');
END;
