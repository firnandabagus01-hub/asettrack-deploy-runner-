-- Candidate B2-native build ledger for immutable, already-verified B2 revisions.
-- This is additive: it does not alter legacy source_intake_claims/source_access_tickets.
-- Do NOT apply to live D1 until the matching Worker handlers, workflows, and tests ship.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS b2_revision_build_tickets (
  ticket_id TEXT PRIMARY KEY,
  ticket_sha256 TEXT NOT NULL UNIQUE CHECK (
    length(ticket_sha256)=64 AND ticket_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  ticket_kind TEXT NOT NULL CHECK (ticket_kind IN ('build-download','artifact-upload','job-failure')),
  project_id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs(job_id),
  target TEXT NOT NULL CHECK (target IN ('website','android-group')),
  source_sha256 TEXT NOT NULL CHECK (
    length(source_sha256)=64 AND source_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  manifest_sha256 TEXT NOT NULL CHECK (
    length(manifest_sha256)=64 AND manifest_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  repository_id TEXT NOT NULL CHECK (repository_id NOT GLOB '*[^0-9]*' AND length(repository_id) BETWEEN 1 AND 20),
  owner_id TEXT NOT NULL CHECK (owner_id NOT GLOB '*[^0-9]*' AND length(owner_id) BETWEEN 1 AND 20),
  workflow_sha TEXT NOT NULL CHECK (
    length(workflow_sha)=40 AND workflow_sha NOT GLOB '*[^a-f0-9]*'
  ),
  workflow_ref TEXT NOT NULL CHECK (workflow_ref='refs/heads/main'),
  environment TEXT NOT NULL CHECK (environment='staging'),
  run_id TEXT NOT NULL CHECK (run_id NOT GLOB '*[^0-9]*' AND length(run_id) BETWEEN 1 AND 32),
  run_attempt INTEGER NOT NULL CHECK (run_attempt BETWEEN 1 AND 100),
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (expires_at > created_at),
  FOREIGN KEY(project_id, revision_id) REFERENCES revisions(project_id, revision_id),
  UNIQUE(job_id, ticket_kind, run_id, run_attempt)
);

CREATE INDEX IF NOT EXISTS idx_b2_revision_build_tickets_expiry
  ON b2_revision_build_tickets(expires_at, consumed_at);
CREATE INDEX IF NOT EXISTS idx_b2_revision_build_tickets_job
  ON b2_revision_build_tickets(job_id, created_at DESC);

-- A ticket can only be minted for the exact B2 registration + verification attestation
-- attached to the same queued staging job and target.
CREATE TRIGGER IF NOT EXISTS b2_revision_build_ticket_admission_guard
BEFORE INSERT ON b2_revision_build_tickets
WHEN NOT EXISTS (
  SELECT 1
  FROM jobs j
  JOIN environments e
    ON e.project_id=j.project_id AND e.environment_id=j.environment_id
  JOIN revisions r
    ON r.project_id=j.project_id AND r.revision_id=j.revision_id
  JOIN source_vault_registrations s
    ON s.project_id=r.project_id AND s.revision_id=r.revision_id
  JOIN revision_verifications v
    ON v.project_id=r.project_id AND v.revision_id=r.revision_id
   AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256
  JOIN projects p ON p.project_id=j.project_id
  WHERE j.job_id=NEW.job_id
    AND j.project_id=NEW.project_id AND j.revision_id=NEW.revision_id
    AND j.target=NEW.target
    AND ((NEW.ticket_kind='build-download' AND j.status='queued' AND j.runner_run_id IS NULL)
      OR (NEW.ticket_kind IN ('artifact-upload','job-failure') AND j.status='running' AND j.runner_run_id=NEW.run_id))
    AND e.name='staging' AND e.approval_required=1
    AND s.validation_level='archive_safety_required_paths'
    AND r.source_sha256=NEW.source_sha256
    AND r.manifest_sha256=NEW.manifest_sha256
    AND p.slug=CASE NEW.target
      WHEN 'website' THEN 'asettrack-website'
      WHEN 'android-group' THEN 'asettrack-android'
    END
) OR NEW.expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN
  SELECT RAISE(ABORT, 'B2 build ticket requires exact verified revision and queued staging job');
END;

CREATE TRIGGER IF NOT EXISTS b2_revision_build_ticket_identity_immutable
BEFORE UPDATE ON b2_revision_build_tickets
WHEN NEW.ticket_id IS NOT OLD.ticket_id
  OR NEW.ticket_sha256 IS NOT OLD.ticket_sha256
  OR NEW.ticket_kind IS NOT OLD.ticket_kind
  OR NEW.project_id IS NOT OLD.project_id
  OR NEW.revision_id IS NOT OLD.revision_id
  OR NEW.job_id IS NOT OLD.job_id
  OR NEW.target IS NOT OLD.target
  OR NEW.source_sha256 IS NOT OLD.source_sha256
  OR NEW.manifest_sha256 IS NOT OLD.manifest_sha256
  OR NEW.repository_id IS NOT OLD.repository_id
  OR NEW.owner_id IS NOT OLD.owner_id
  OR NEW.workflow_sha IS NOT OLD.workflow_sha
  OR NEW.workflow_ref IS NOT OLD.workflow_ref
  OR NEW.environment IS NOT OLD.environment
  OR NEW.run_id IS NOT OLD.run_id
  OR NEW.run_attempt IS NOT OLD.run_attempt
  OR NEW.expires_at IS NOT OLD.expires_at
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'B2 build ticket identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS b2_revision_build_ticket_consume_once
BEFORE UPDATE OF consumed_at ON b2_revision_build_tickets
WHEN OLD.consumed_at IS NOT NULL OR NEW.consumed_at IS NULL
  OR OLD.expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN
  SELECT RAISE(ABORT, 'B2 build ticket may be consumed exactly once');
END;

CREATE TRIGGER IF NOT EXISTS b2_revision_build_ticket_no_delete
BEFORE DELETE ON b2_revision_build_tickets
BEGIN
  SELECT RAISE(ABORT, 'B2 build tickets are retained for audit');
END;

CREATE TRIGGER IF NOT EXISTS b2_revision_build_ticket_insert_audit
AFTER INSERT ON b2_revision_build_tickets
BEGIN
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES(
    'b2-build-ticket:' || NEW.ticket_id,
    'github-actions:' || NEW.repository_id || ':' || NEW.run_id || ':' || NEW.run_attempt,
    'build.b2_revision_ticket.issued',
    'b2_revision_build_ticket', NEW.ticket_id, NEW.project_id,
    json_object('ticket_kind',NEW.ticket_kind,'job_id',NEW.job_id,
      'revision_id',NEW.revision_id,'target',NEW.target,
      'run_id',NEW.run_id,'run_attempt',NEW.run_attempt)
  );
END;

CREATE TRIGGER IF NOT EXISTS b2_revision_build_ticket_consume_audit
AFTER UPDATE OF consumed_at ON b2_revision_build_tickets
WHEN NEW.consumed_at IS NOT NULL
BEGIN
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES(
    'b2-build-ticket-consumed:' || NEW.ticket_id,
    'github-actions:' || NEW.repository_id || ':' || NEW.run_id || ':' || NEW.run_attempt,
    'build.b2_revision_ticket.consumed',
    'b2_revision_build_ticket', NEW.ticket_id, NEW.project_id,
    json_object('ticket_kind',NEW.ticket_kind,'job_id',NEW.job_id,
      'revision_id',NEW.revision_id,'run_id',NEW.run_id,'run_attempt',NEW.run_attempt)
  );
END;

-- The artifact row is the durable completion receipt. The Worker must write to the
-- private devstudio/artifacts/ prefix and independently read back the exact SHA-256
-- before inserting this row. No update/delete path is permitted.
CREATE TABLE IF NOT EXISTS b2_build_artifacts (
  artifact_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL UNIQUE REFERENCES jobs(job_id),
  project_id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  target TEXT NOT NULL CHECK (target IN ('website','android-group')),
  object_key TEXT NOT NULL CHECK (
    object_key LIKE 'devstudio/workspace/artifacts/%' AND object_key NOT LIKE '%..%'
  ),
  sha256 TEXT NOT NULL CHECK (length(sha256)=64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  manifest_sha256 TEXT NOT NULL CHECK (length(manifest_sha256)=64 AND manifest_sha256 NOT GLOB '*[^0-9a-f]*'),
  byte_length INTEGER NOT NULL CHECK (byte_length BETWEEN 1 AND 52428800),
  content_type TEXT NOT NULL CHECK (
    content_type IN ('application/zip','application/vnd.android.package-archive')
  ),
  file_name TEXT NOT NULL CHECK (length(file_name) BETWEEN 1 AND 160),
  run_id TEXT NOT NULL CHECK (run_id NOT GLOB '*[^0-9]*' AND length(run_id) BETWEEN 1 AND 32),
  run_attempt INTEGER NOT NULL CHECK (run_attempt BETWEEN 1 AND 100),
  readback_verified_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(project_id, revision_id) REFERENCES revisions(project_id, revision_id)
);

CREATE TRIGGER IF NOT EXISTS b2_build_artifact_admission_guard
BEFORE INSERT ON b2_build_artifacts
WHEN NOT EXISTS (
  SELECT 1 FROM jobs j
  JOIN environments e
    ON e.project_id=j.project_id AND e.environment_id=j.environment_id
  JOIN revision_verifications v
    ON v.project_id=j.project_id AND v.revision_id=j.revision_id
  WHERE j.job_id=NEW.job_id AND j.project_id=NEW.project_id
    AND j.revision_id=NEW.revision_id AND j.target=NEW.target
    AND j.status='running' AND j.runner_run_id=NEW.run_id
    AND e.name='staging'
    AND v.source_sha256=(SELECT source_sha256 FROM revisions WHERE project_id=NEW.project_id AND revision_id=NEW.revision_id)
    AND v.manifest_sha256=NEW.manifest_sha256
) OR NEW.readback_verified_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN
  SELECT RAISE(ABORT, 'B2 artifact requires the active staging runner and verified revision');
END;

CREATE TRIGGER IF NOT EXISTS b2_build_artifact_complete_job
AFTER INSERT ON b2_build_artifacts
BEGIN
  UPDATE jobs SET status='succeeded', artifact_object_key=NEW.object_key,
    artifact_sha256=NEW.sha256, finished_at=NEW.readback_verified_at
  WHERE job_id=NEW.job_id AND status='running' AND runner_run_id=NEW.run_id;
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES(
    'b2-build-artifact:' || NEW.artifact_id,
    'github-actions:' || NEW.run_id || ':' || NEW.run_attempt,
    'build.artifact.readback_verified',
    'artifact', NEW.artifact_id, NEW.project_id,
    json_object('job_id',NEW.job_id,'revision_id',NEW.revision_id,'target',NEW.target,
      'object_key',NEW.object_key,'sha256',NEW.sha256,'manifest_sha256',NEW.manifest_sha256,'byte_length',NEW.byte_length,
      'content_type',NEW.content_type,'run_id',NEW.run_id,'run_attempt',NEW.run_attempt)
  );
END;

CREATE TRIGGER IF NOT EXISTS b2_build_artifact_no_update
BEFORE UPDATE ON b2_build_artifacts
BEGIN SELECT RAISE(ABORT, 'B2 build artifacts are immutable'); END;

CREATE TRIGGER IF NOT EXISTS b2_build_artifact_no_delete
BEFORE DELETE ON b2_build_artifacts
BEGIN SELECT RAISE(ABORT, 'B2 build artifacts are immutable'); END;
