-- Android-only B2 large-file upload ledger.
-- Keeps the existing Website artifact contract unchanged. The Worker must only
-- mark a session complete after B2 finish + independent read-back SHA-256.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS android_b2_artifact_uploads (
  upload_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL UNIQUE REFERENCES jobs(job_id),
  project_id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT 'android-group' CHECK (target='android-group'),
  ticket_id TEXT NOT NULL UNIQUE REFERENCES b2_revision_build_tickets(ticket_id),
  b2_file_id TEXT NOT NULL UNIQUE CHECK (length(b2_file_id) BETWEEN 1 AND 256),
  object_key TEXT NOT NULL UNIQUE CHECK (
    object_key LIKE 'devstudio/artifacts/%' AND object_key NOT LIKE '%..%'
  ),
  file_name TEXT NOT NULL CHECK (length(file_name) BETWEEN 1 AND 160),
  content_type TEXT NOT NULL CHECK (
    content_type IN ('application/zip','application/vnd.android.package-archive')
  ),
  expected_sha256 TEXT NOT NULL CHECK (
    length(expected_sha256)=64 AND expected_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  expected_bytes INTEGER NOT NULL CHECK (expected_bytes BETWEEN 1 AND 1342177280),
  part_count INTEGER NOT NULL CHECK (part_count BETWEEN 1 AND 10000),
  run_id TEXT NOT NULL CHECK (run_id NOT GLOB '*[^0-9]*' AND length(run_id) BETWEEN 1 AND 32),
  run_attempt INTEGER NOT NULL CHECK (run_attempt BETWEEN 1 AND 100),
  status TEXT NOT NULL CHECK (status IN ('uploading','finishing','verified','failed')),
  readback_verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(project_id, revision_id) REFERENCES revisions(project_id, revision_id),
  CHECK ((status='verified' AND readback_verified_at IS NOT NULL) OR
         (status<>'verified' AND readback_verified_at IS NULL))
);

CREATE TABLE IF NOT EXISTS android_b2_artifact_upload_parts (
  upload_id TEXT NOT NULL REFERENCES android_b2_artifact_uploads(upload_id),
  part_number INTEGER NOT NULL CHECK (part_number BETWEEN 1 AND 10000),
  content_length INTEGER NOT NULL CHECK (content_length BETWEEN 1 AND 104857600),
  sha1 TEXT NOT NULL CHECK (length(sha1)=40 AND sha1 NOT GLOB '*[^0-9a-f]*'),
  b2_file_id TEXT NOT NULL,
  uploaded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(upload_id, part_number)
);

CREATE INDEX IF NOT EXISTS idx_android_b2_artifact_uploads_status
  ON android_b2_artifact_uploads(status, created_at);
CREATE INDEX IF NOT EXISTS idx_android_b2_artifact_upload_parts_file
  ON android_b2_artifact_upload_parts(b2_file_id, upload_id);

CREATE TRIGGER IF NOT EXISTS android_b2_artifact_upload_admission_guard
BEFORE INSERT ON android_b2_artifact_uploads
WHEN NOT EXISTS (
  SELECT 1
  FROM jobs j
  JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id
  JOIN revisions r ON r.project_id=j.project_id AND r.revision_id=j.revision_id
  JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id
    AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256
  JOIN projects p ON p.project_id=j.project_id
  JOIN b2_revision_build_tickets t ON t.ticket_id=NEW.ticket_id
  WHERE j.job_id=NEW.job_id AND j.project_id=NEW.project_id
    AND j.revision_id=NEW.revision_id AND j.target='android-group'
    AND j.status='running' AND j.runner_run_id=NEW.run_id
    AND e.name='staging' AND e.approval_required=1
    AND p.slug='asettrack-android' AND p.status='active'
    AND t.job_id=j.job_id AND t.project_id=j.project_id
    AND t.revision_id=j.revision_id AND t.target='android-group'
    AND t.ticket_kind='artifact-upload' AND t.run_id=NEW.run_id
    AND t.run_attempt=NEW.run_attempt AND t.consumed_at IS NOT NULL
) 
BEGIN
  SELECT RAISE(ABORT, 'Android B2 multipart upload requires exact active staging ticket');
END;

CREATE TRIGGER IF NOT EXISTS android_b2_artifact_upload_identity_immutable
BEFORE UPDATE ON android_b2_artifact_uploads
WHEN NEW.upload_id IS NOT OLD.upload_id OR NEW.job_id IS NOT OLD.job_id
  OR NEW.project_id IS NOT OLD.project_id OR NEW.revision_id IS NOT OLD.revision_id
  OR NEW.target IS NOT OLD.target OR NEW.ticket_id IS NOT OLD.ticket_id
  OR NEW.b2_file_id IS NOT OLD.b2_file_id OR NEW.object_key IS NOT OLD.object_key
  OR NEW.file_name IS NOT OLD.file_name OR NEW.content_type IS NOT OLD.content_type
  OR NEW.expected_sha256 IS NOT OLD.expected_sha256 OR NEW.expected_bytes IS NOT OLD.expected_bytes
  OR NEW.part_count IS NOT OLD.part_count OR NEW.run_id IS NOT OLD.run_id
  OR NEW.run_attempt IS NOT OLD.run_attempt OR NEW.created_at IS NOT OLD.created_at
  OR (OLD.status='verified' AND NEW.status IS NOT OLD.status)
  OR (OLD.status='failed' AND NEW.status IS NOT OLD.status)
  OR (NEW.status='verified' AND NEW.readback_verified_at IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'Android B2 multipart upload identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS android_b2_artifact_upload_state_guard
BEFORE UPDATE OF status ON android_b2_artifact_uploads
WHEN NOT (
  (OLD.status='uploading' AND NEW.status='finishing'
    AND (SELECT COUNT(*) FROM android_b2_artifact_upload_parts WHERE upload_id=OLD.upload_id)=OLD.part_count
    AND (SELECT COALESCE(SUM(content_length),0) FROM android_b2_artifact_upload_parts WHERE upload_id=OLD.upload_id)=OLD.expected_bytes)
  OR (OLD.status='finishing' AND NEW.status='verified' AND NEW.readback_verified_at IS NOT NULL)
  OR (OLD.status IN ('uploading','finishing') AND NEW.status='failed')
)
BEGIN
  SELECT RAISE(ABORT, 'Android B2 multipart upload state transition rejected');
END;

CREATE TRIGGER IF NOT EXISTS android_b2_artifact_upload_part_guard
BEFORE INSERT ON android_b2_artifact_upload_parts
WHEN NOT EXISTS (
  SELECT 1 FROM android_b2_artifact_uploads u
  WHERE u.upload_id=NEW.upload_id AND u.status='uploading'
    AND NEW.part_number <= u.part_count
    AND NEW.b2_file_id=u.b2_file_id
)
BEGIN
  SELECT RAISE(ABORT, 'Android B2 multipart part does not match active upload');
END;

CREATE TRIGGER IF NOT EXISTS android_b2_artifact_upload_part_no_update
BEFORE UPDATE ON android_b2_artifact_upload_parts
BEGIN
  SELECT RAISE(ABORT, 'Android B2 multipart part receipts are immutable');
END;

CREATE TRIGGER IF NOT EXISTS android_b2_artifact_upload_part_no_delete
BEFORE DELETE ON android_b2_artifact_upload_parts
BEGIN
  SELECT RAISE(ABORT, 'Android B2 multipart part receipts are retained');
END;

CREATE TRIGGER IF NOT EXISTS android_b2_artifact_upload_audit
AFTER INSERT ON android_b2_artifact_uploads
BEGIN
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES(
    'android-b2-upload:' || NEW.upload_id,
    'github-actions:' || NEW.run_id || ':' || NEW.run_attempt,
    'build.android_b2_multipart_upload.created',
    'android_b2_artifact_upload', NEW.upload_id, NEW.project_id,
    json_object('job_id',NEW.job_id,'revision_id',NEW.revision_id,
      'ticket_id',NEW.ticket_id,'expected_bytes',NEW.expected_bytes,
      'part_count',NEW.part_count,'expected_sha256',NEW.expected_sha256)
  );
END;

CREATE TRIGGER IF NOT EXISTS android_b2_artifact_upload_verified_audit
AFTER UPDATE OF status ON android_b2_artifact_uploads
WHEN NEW.status='verified'
BEGIN
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES(
    'android-b2-upload-verified:' || NEW.upload_id,
    'github-actions:' || NEW.run_id || ':' || NEW.run_attempt,
    'build.android_b2_artifact.readback_verified',
    'android_b2_artifact_upload', NEW.upload_id, NEW.project_id,
    json_object('job_id',NEW.job_id,'revision_id',NEW.revision_id,
      'expected_bytes',NEW.expected_bytes,'sha256',NEW.expected_sha256,
      'readback_verified_at',NEW.readback_verified_at)
  );
END;


-- A part number is reserved before contacting B2. The primary key makes
-- concurrent requests for the same part mutually exclusive; only the
-- request holding the reservation_id may complete its receipt.
CREATE TABLE IF NOT EXISTS android_b2_artifact_part_reservations (
  upload_id TEXT NOT NULL REFERENCES android_b2_artifact_uploads(upload_id),
  part_number INTEGER NOT NULL CHECK (part_number BETWEEN 1 AND 10000),
  reservation_id TEXT NOT NULL UNIQUE CHECK (length(reservation_id) BETWEEN 16 AND 128),
  expected_bytes INTEGER NOT NULL CHECK (expected_bytes BETWEEN 1 AND 104857600),
  expected_sha1 TEXT NOT NULL CHECK (
    length(expected_sha1)=40 AND expected_sha1 NOT GLOB '*[^0-9a-f]*'
  ),
  status TEXT NOT NULL CHECK (status IN ('uploading','verified','failed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  completed_at TEXT,
  PRIMARY KEY(upload_id,part_number),
  CHECK ((status='uploading' AND completed_at IS NULL) OR
         (status IN ('verified','failed') AND completed_at IS NOT NULL))
);

CREATE TRIGGER IF NOT EXISTS android_b2_artifact_part_reservation_guard
BEFORE INSERT ON android_b2_artifact_part_reservations
WHEN NOT EXISTS (
  SELECT 1 FROM android_b2_artifact_uploads u
  WHERE u.upload_id=NEW.upload_id AND u.status='uploading'
    AND NEW.part_number <= u.part_count
)
BEGIN
  SELECT RAISE(ABORT, 'Android B2 part reservation requires active upload');
END;

CREATE TRIGGER IF NOT EXISTS android_b2_artifact_part_reservation_identity_immutable
BEFORE UPDATE ON android_b2_artifact_part_reservations
WHEN NEW.upload_id IS NOT OLD.upload_id
  OR NEW.part_number IS NOT OLD.part_number
  OR NEW.reservation_id IS NOT OLD.reservation_id
  OR NEW.expected_bytes IS NOT OLD.expected_bytes
  OR NEW.expected_sha1 IS NOT OLD.expected_sha1
  OR NEW.created_at IS NOT OLD.created_at
  OR OLD.status <> 'uploading'
  OR NEW.status NOT IN ('verified','failed')
BEGIN
  SELECT RAISE(ABORT, 'Android B2 part reservation identity/state is immutable');
END;

CREATE TRIGGER IF NOT EXISTS android_b2_artifact_part_reservation_no_delete
BEFORE DELETE ON android_b2_artifact_part_reservations
BEGIN
  SELECT RAISE(ABORT, 'Android B2 part reservations are retained');
END;
