-- Immutable Android dependency capsule admission in the private B2 artifact vault.
-- The capsule is prepared by the trusted resolver workflow, then uploaded and
-- independently read back by the Worker before Android staging can be admitted.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS android_dependency_capsules (
  capsule_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  source_sha256 TEXT NOT NULL CHECK (length(source_sha256)=64 AND source_sha256 NOT GLOB '*[^0-9a-f]*'),
  manifest_sha256 TEXT NOT NULL CHECK (length(manifest_sha256)=64 AND manifest_sha256 NOT GLOB '*[^0-9a-f]*'),
  b2_file_id TEXT NOT NULL UNIQUE CHECK (length(b2_file_id) BETWEEN 1 AND 256),
  object_key TEXT NOT NULL UNIQUE CHECK (object_key LIKE 'devstudio/artifacts/%' AND object_key NOT LIKE '%..%'),
  capsule_sha256 TEXT NOT NULL CHECK (length(capsule_sha256)=64 AND capsule_sha256 NOT GLOB '*[^0-9a-f]*'),
  expected_bytes INTEGER NOT NULL CHECK (expected_bytes BETWEEN 1 AND 1342177280),
  part_count INTEGER NOT NULL CHECK (part_count BETWEEN 1 AND 10000),
  repository_id TEXT NOT NULL CHECK (repository_id NOT GLOB '*[^0-9]*' AND length(repository_id) BETWEEN 1 AND 20),
  owner_id TEXT NOT NULL CHECK (owner_id NOT GLOB '*[^0-9]*' AND length(owner_id) BETWEEN 1 AND 20),
  workflow_sha TEXT NOT NULL CHECK (length(workflow_sha)=40 AND workflow_sha NOT GLOB '*[^a-f0-9]*'),
  workflow_ref TEXT NOT NULL CHECK (workflow_ref='refs/heads/main'),
  environment TEXT NOT NULL CHECK (environment='staging'),
  run_id TEXT NOT NULL CHECK (run_id NOT GLOB '*[^0-9]*' AND length(run_id) BETWEEN 1 AND 32),
  run_attempt INTEGER NOT NULL CHECK (run_attempt BETWEEN 1 AND 100),
  status TEXT NOT NULL CHECK (status IN ('uploading','finishing','verified','failed')),
  readback_verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(project_id,revision_id) REFERENCES revisions(project_id,revision_id),
  CHECK ((status='verified' AND readback_verified_at IS NOT NULL) OR
         (status<>'verified' AND readback_verified_at IS NULL))
);

CREATE TABLE IF NOT EXISTS android_dependency_capsule_parts (
  capsule_id TEXT NOT NULL REFERENCES android_dependency_capsules(capsule_id),
  part_number INTEGER NOT NULL CHECK (part_number BETWEEN 1 AND 10000),
  content_length INTEGER NOT NULL CHECK (content_length BETWEEN 1 AND 104857600),
  sha1 TEXT NOT NULL CHECK (length(sha1)=40 AND sha1 NOT GLOB '*[^0-9a-f]*'),
  b2_file_id TEXT NOT NULL,
  uploaded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(capsule_id,part_number)
);

CREATE TABLE IF NOT EXISTS android_dependency_capsule_part_reservations (
  capsule_id TEXT NOT NULL REFERENCES android_dependency_capsules(capsule_id),
  part_number INTEGER NOT NULL CHECK (part_number BETWEEN 1 AND 10000),
  reservation_id TEXT NOT NULL UNIQUE CHECK (length(reservation_id) BETWEEN 16 AND 128),
  expected_bytes INTEGER NOT NULL CHECK (expected_bytes BETWEEN 1 AND 104857600),
  expected_sha1 TEXT NOT NULL CHECK (length(expected_sha1)=40 AND expected_sha1 NOT GLOB '*[^0-9a-f]*'),
  status TEXT NOT NULL CHECK (status IN ('uploading','verified','failed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  completed_at TEXT,
  PRIMARY KEY(capsule_id,part_number),
  CHECK ((status='uploading' AND completed_at IS NULL) OR
         (status IN ('verified','failed') AND completed_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_android_dependency_capsules_status
  ON android_dependency_capsules(status,created_at);
CREATE INDEX IF NOT EXISTS idx_android_dependency_capsule_parts_file
  ON android_dependency_capsule_parts(b2_file_id,capsule_id);

CREATE TRIGGER IF NOT EXISTS android_dependency_capsule_admission_guard
BEFORE INSERT ON android_dependency_capsules
WHEN NOT EXISTS (
  SELECT 1 FROM projects p
  JOIN revisions r ON r.project_id=p.project_id
  JOIN source_vault_registrations s ON s.project_id=r.project_id AND s.revision_id=r.revision_id
  JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id
    AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256
  WHERE p.project_id=NEW.project_id AND p.slug='asettrack-android' AND p.status='active'
    AND r.revision_id=NEW.revision_id AND r.source_sha256=NEW.source_sha256
    AND r.manifest_sha256=NEW.manifest_sha256
    AND s.validation_level='archive_safety_required_paths'
    AND s.archive_sha256=NEW.source_sha256 AND s.manifest_sha256=NEW.manifest_sha256
)
BEGIN
  SELECT RAISE(ABORT,'Android dependency capsule requires exact verified B2 source revision');
END;

CREATE TRIGGER IF NOT EXISTS android_dependency_capsule_identity_immutable
BEFORE UPDATE ON android_dependency_capsules
WHEN NEW.capsule_id IS NOT OLD.capsule_id OR NEW.project_id IS NOT OLD.project_id
  OR NEW.revision_id IS NOT OLD.revision_id OR NEW.source_sha256 IS NOT OLD.source_sha256
  OR NEW.manifest_sha256 IS NOT OLD.manifest_sha256 OR NEW.b2_file_id IS NOT OLD.b2_file_id
  OR NEW.object_key IS NOT OLD.object_key OR NEW.capsule_sha256 IS NOT OLD.capsule_sha256
  OR NEW.expected_bytes IS NOT OLD.expected_bytes OR NEW.part_count IS NOT OLD.part_count
  OR NEW.repository_id IS NOT OLD.repository_id OR NEW.owner_id IS NOT OLD.owner_id
  OR NEW.workflow_sha IS NOT OLD.workflow_sha OR NEW.workflow_ref IS NOT OLD.workflow_ref
  OR NEW.environment IS NOT OLD.environment OR NEW.run_id IS NOT OLD.run_id
  OR NEW.run_attempt IS NOT OLD.run_attempt OR NEW.created_at IS NOT OLD.created_at
  OR (OLD.status IN ('verified','failed') AND NEW.status IS NOT OLD.status)
  OR (NEW.status='verified' AND NEW.readback_verified_at IS NULL)
BEGIN
  SELECT RAISE(ABORT,'Android dependency capsule identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS android_dependency_capsule_state_guard
BEFORE UPDATE OF status ON android_dependency_capsules
WHEN NOT (
  (OLD.status='uploading' AND NEW.status='finishing'
    AND (SELECT COUNT(*) FROM android_dependency_capsule_parts WHERE capsule_id=OLD.capsule_id)=OLD.part_count
    AND (SELECT COALESCE(SUM(content_length),0) FROM android_dependency_capsule_parts WHERE capsule_id=OLD.capsule_id)=OLD.expected_bytes
    AND (SELECT COUNT(*) FROM android_dependency_capsule_part_reservations
         WHERE capsule_id=OLD.capsule_id AND status='verified')=OLD.part_count)
  OR (OLD.status='finishing' AND NEW.status='verified' AND NEW.readback_verified_at IS NOT NULL)
  OR (OLD.status IN ('uploading','finishing') AND NEW.status='failed')
)
BEGIN
  SELECT RAISE(ABORT,'Android dependency capsule state transition rejected');
END;

CREATE TRIGGER IF NOT EXISTS android_dependency_capsule_part_guard
BEFORE INSERT ON android_dependency_capsule_parts
WHEN NOT EXISTS (
  SELECT 1 FROM android_dependency_capsules c
  WHERE c.capsule_id=NEW.capsule_id AND c.status='uploading'
    AND NEW.part_number<=c.part_count AND NEW.b2_file_id=c.b2_file_id
    AND EXISTS (
      SELECT 1 FROM android_dependency_capsule_part_reservations r
      WHERE r.capsule_id=NEW.capsule_id AND r.part_number=NEW.part_number
        AND r.status='uploading' AND r.expected_bytes=NEW.content_length
        AND r.expected_sha1=NEW.sha1
    )
)
BEGIN
  SELECT RAISE(ABORT,'Android dependency capsule part does not match active upload');
END;

CREATE TRIGGER IF NOT EXISTS android_dependency_capsule_part_no_update
BEFORE UPDATE ON android_dependency_capsule_parts
BEGIN SELECT RAISE(ABORT,'Android dependency capsule part receipts are immutable'); END;

CREATE TRIGGER IF NOT EXISTS android_dependency_capsule_part_no_delete
BEFORE DELETE ON android_dependency_capsule_parts
BEGIN SELECT RAISE(ABORT,'Android dependency capsule part receipts are retained'); END;

CREATE TRIGGER IF NOT EXISTS android_dependency_capsule_reservation_guard
BEFORE INSERT ON android_dependency_capsule_part_reservations
WHEN NOT EXISTS (
  SELECT 1 FROM android_dependency_capsules c
  WHERE c.capsule_id=NEW.capsule_id AND c.status='uploading'
    AND NEW.part_number<=c.part_count
)
BEGIN SELECT RAISE(ABORT,'Android dependency capsule reservation requires active upload'); END;

CREATE TRIGGER IF NOT EXISTS android_dependency_capsule_reservation_identity_immutable
BEFORE UPDATE ON android_dependency_capsule_part_reservations
WHEN NEW.capsule_id IS NOT OLD.capsule_id OR NEW.part_number IS NOT OLD.part_number
  OR NEW.reservation_id IS NOT OLD.reservation_id OR NEW.expected_bytes IS NOT OLD.expected_bytes
  OR NEW.expected_sha1 IS NOT OLD.expected_sha1 OR NEW.created_at IS NOT OLD.created_at
  OR OLD.status<>'uploading' OR NEW.status NOT IN ('verified','failed')
BEGIN SELECT RAISE(ABORT,'Android dependency capsule reservation identity/state is immutable'); END;

CREATE TRIGGER IF NOT EXISTS android_dependency_capsule_reservation_no_delete
BEFORE DELETE ON android_dependency_capsule_part_reservations
BEGIN SELECT RAISE(ABORT,'Android dependency capsule reservations are retained'); END;

CREATE TRIGGER IF NOT EXISTS android_dependency_capsule_verified_audit
AFTER UPDATE OF status ON android_dependency_capsules
WHEN NEW.status='verified'
BEGIN
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES(
    'android-dependency-capsule-verified:'||NEW.capsule_id,
    'github-actions:'||NEW.repository_id||':'||NEW.run_id||':'||NEW.run_attempt,
    'build.android_dependency_capsule.readback_verified',
    'android_dependency_capsule',NEW.capsule_id,NEW.project_id,
    json_object('revision_id',NEW.revision_id,'source_sha256',NEW.source_sha256,
      'manifest_sha256',NEW.manifest_sha256,'capsule_sha256',NEW.capsule_sha256,
      'expected_bytes',NEW.expected_bytes,'readback_verified_at',NEW.readback_verified_at)
  );
END;
