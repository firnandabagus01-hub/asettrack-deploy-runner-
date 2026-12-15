-- Additive D1 metadata guards. Candidate migration only; do not apply until D1 Free-tier
-- availability, backup/rollback, and explicit deployment approval are verified.
PRAGMA foreign_keys = ON;

-- Resource-scoped authorization is checked by the Worker and backed by this membership map.
CREATE TABLE IF NOT EXISTS project_memberships (
  project_id TEXT NOT NULL REFERENCES projects(project_id),
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('viewer','operator','reviewer','production_approver','admin')),
  granted_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(project_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_memberships_user ON project_memberships(user_id, project_id);

-- Scope audit events to a project when the resource belongs to one.
ALTER TABLE audit_events ADD COLUMN project_id TEXT REFERENCES projects(project_id);
CREATE INDEX IF NOT EXISTS idx_audit_project_created ON audit_events(project_id, created_at DESC);

-- A restore request is reviewable and targets a server-generated new destination identifier.
CREATE TABLE IF NOT EXISTS restore_requests (
  restore_request_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL CHECK (
    length(manifest_sha256) = 64 AND manifest_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  destination_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','completed','failed','cancelled')),
  requested_by TEXT NOT NULL,
  reviewed_by TEXT,
  review_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  reviewed_at TEXT,
  finished_at TEXT,
  FOREIGN KEY(project_id, revision_id) REFERENCES revisions(project_id, revision_id),
  CHECK (reviewed_by IS NULL OR reviewed_by <> requested_by)
);

CREATE INDEX IF NOT EXISTS idx_restore_project_created
  ON restore_requests(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_restore_status_created
  ON restore_requests(status, created_at);

CREATE TRIGGER IF NOT EXISTS restore_manifest_matches_revision
BEFORE INSERT ON restore_requests
WHEN NOT EXISTS (
  SELECT 1 FROM revisions r
  WHERE r.project_id = NEW.project_id
    AND r.revision_id = NEW.revision_id
    AND r.manifest_sha256 = NEW.manifest_sha256
)
BEGIN
  SELECT RAISE(ABORT, 'restore manifest must match immutable revision');
END;

CREATE TRIGGER IF NOT EXISTS restore_request_identity_immutable
BEFORE UPDATE ON restore_requests
WHEN NEW.restore_request_id <> OLD.restore_request_id
  OR NEW.project_id <> OLD.project_id
  OR NEW.revision_id <> OLD.revision_id
  OR NEW.manifest_sha256 <> OLD.manifest_sha256
  OR NEW.destination_id <> OLD.destination_id
  OR NEW.requested_by <> OLD.requested_by
  OR NEW.created_at <> OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'restore request identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS restore_request_transition_guard
BEFORE UPDATE OF status ON restore_requests
WHEN NOT (
  (OLD.status = 'pending' AND NEW.status IN ('approved','rejected','cancelled')) OR
  (OLD.status = 'approved' AND NEW.status IN ('completed','failed'))
)
BEGIN
  SELECT RAISE(ABORT, 'invalid restore request transition');
END;

CREATE TRIGGER IF NOT EXISTS restore_request_review_guard
BEFORE UPDATE OF status ON restore_requests
WHEN NEW.status IN ('approved','rejected')
 AND (NEW.reviewed_by IS NULL OR NEW.reviewed_by = NEW.requested_by OR NEW.reviewed_at IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'restore review requires a different reviewer');
END;

-- A production request must point at a successful staging job for the exact same revision.
CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_project_job ON jobs(project_id, job_id);

CREATE TABLE IF NOT EXISTS production_requests (
  production_request_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  environment_id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  staging_job_id TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL CHECK (
    length(manifest_sha256) = 64 AND manifest_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','cancelled')),
  requested_by TEXT NOT NULL,
  approved_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  approved_at TEXT,
  FOREIGN KEY(project_id, environment_id) REFERENCES environments(project_id, environment_id),
  FOREIGN KEY(project_id, revision_id) REFERENCES revisions(project_id, revision_id),
  FOREIGN KEY(project_id, staging_job_id) REFERENCES jobs(project_id, job_id),
  CHECK (approved_by IS NULL OR approved_by <> requested_by)
);

CREATE INDEX IF NOT EXISTS idx_production_project_created
  ON production_requests(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_production_status_created
  ON production_requests(status, created_at);

CREATE TRIGGER IF NOT EXISTS production_request_staging_guard
BEFORE INSERT ON production_requests
WHEN NOT EXISTS (
  SELECT 1
  FROM jobs j
  JOIN environments e ON e.project_id = j.project_id AND e.environment_id = j.environment_id
  JOIN revisions r ON r.project_id = j.project_id AND r.revision_id = j.revision_id
  WHERE j.project_id = NEW.project_id
    AND j.job_id = NEW.staging_job_id
    AND j.revision_id = NEW.revision_id
    AND e.name = 'staging'
    AND j.status = 'succeeded'
    AND r.manifest_sha256 = NEW.manifest_sha256
)
OR NOT EXISTS (
  SELECT 1 FROM environments e
  WHERE e.project_id = NEW.project_id
    AND e.environment_id = NEW.environment_id
    AND e.name = 'production'
)
BEGIN
  SELECT RAISE(ABORT, 'production request requires matching successful staging and production environment');
END;

CREATE TRIGGER IF NOT EXISTS production_request_identity_immutable
BEFORE UPDATE ON production_requests
WHEN NEW.production_request_id <> OLD.production_request_id
  OR NEW.project_id <> OLD.project_id
  OR NEW.environment_id <> OLD.environment_id
  OR NEW.revision_id <> OLD.revision_id
  OR NEW.staging_job_id <> OLD.staging_job_id
  OR NEW.manifest_sha256 <> OLD.manifest_sha256
  OR NEW.requested_by <> OLD.requested_by
  OR NEW.created_at <> OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'production request identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS production_request_transition_guard
BEFORE UPDATE OF status ON production_requests
WHEN NOT (
  (OLD.status = 'pending' AND NEW.status IN ('approved','rejected','cancelled'))
)
BEGIN
  SELECT RAISE(ABORT, 'invalid production request transition');
END;

CREATE TRIGGER IF NOT EXISTS production_request_approval_guard
BEFORE UPDATE OF status ON production_requests
WHEN NEW.status = 'approved'
 AND (
   NEW.approved_by IS NULL OR NEW.approved_by = NEW.requested_by OR NEW.approved_at IS NULL
   OR NOT EXISTS (
     SELECT 1
     FROM jobs j
     JOIN environments e ON e.project_id = j.project_id AND e.environment_id = j.environment_id
     JOIN revisions r ON r.project_id = j.project_id AND r.revision_id = j.revision_id
     WHERE j.project_id = NEW.project_id
       AND j.job_id = NEW.staging_job_id
       AND j.revision_id = NEW.revision_id
       AND e.name = 'staging'
       AND j.status = 'succeeded'
       AND r.manifest_sha256 = NEW.manifest_sha256
   )
 )
BEGIN
  SELECT RAISE(ABORT, 'production approval requires independent approver and current passing staging');
END;

-- Link a production job to its approved request; non-production jobs cannot carry one.
ALTER TABLE jobs ADD COLUMN production_request_id TEXT
  REFERENCES production_requests(production_request_id);

CREATE TRIGGER IF NOT EXISTS production_job_requires_approved_request
BEFORE INSERT ON jobs
WHEN (
  (SELECT name FROM environments
   WHERE project_id = NEW.project_id AND environment_id = NEW.environment_id) = 'production'
  AND NOT EXISTS (
    SELECT 1 FROM production_requests p
    WHERE p.production_request_id = NEW.production_request_id
      AND p.project_id = NEW.project_id
      AND p.environment_id = NEW.environment_id
      AND p.revision_id = NEW.revision_id
      AND p.status = 'approved'
  )
) OR (
  (SELECT name FROM environments
   WHERE project_id = NEW.project_id AND environment_id = NEW.environment_id) <> 'production'
  AND NEW.production_request_id IS NOT NULL
)
BEGIN
  SELECT RAISE(ABORT, 'production job requires matching approved request');
END;

CREATE TRIGGER IF NOT EXISTS job_identity_immutable
BEFORE UPDATE ON jobs
WHEN NEW.job_id <> OLD.job_id
  OR NEW.project_id <> OLD.project_id
  OR NEW.revision_id <> OLD.revision_id
  OR NEW.environment_id <> OLD.environment_id
  OR NEW.target <> OLD.target
  OR NEW.requested_by <> OLD.requested_by
  OR NEW.production_request_id IS NOT OLD.production_request_id
BEGIN
  SELECT RAISE(ABORT, 'job identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS job_status_transition_guard
BEFORE UPDATE OF status ON jobs
WHEN NOT (
  (OLD.status = 'queued' AND NEW.status IN ('running','cancelled')) OR
  (OLD.status = 'running' AND NEW.status IN ('succeeded','failed','cancelled'))
)
BEGIN
  SELECT RAISE(ABORT, 'invalid job status transition');
END;

-- Revisions are immutable snapshots; corrections must register a new revision.
CREATE TRIGGER IF NOT EXISTS revisions_no_update
BEFORE UPDATE ON revisions
BEGIN
  SELECT RAISE(ABORT, 'revisions are immutable');
END;

CREATE TRIGGER IF NOT EXISTS revisions_no_delete
BEFORE DELETE ON revisions
BEGIN
  SELECT RAISE(ABORT, 'revisions are immutable');
END;

-- Review decisions are immutable once recorded. Restore completion is a separate terminal transition.
CREATE TRIGGER IF NOT EXISTS restore_review_decision_immutable
BEFORE UPDATE ON restore_requests
WHEN OLD.status <> 'pending'
 AND (
   NEW.reviewed_by IS NOT OLD.reviewed_by
   OR NEW.review_reason IS NOT OLD.review_reason
   OR NEW.reviewed_at IS NOT OLD.reviewed_at
 )
BEGIN
  SELECT RAISE(ABORT, 'restore review decision is immutable');
END;

CREATE TRIGGER IF NOT EXISTS restore_completion_requires_timestamp
BEFORE UPDATE OF status ON restore_requests
WHEN NEW.status IN ('completed','failed') AND NEW.finished_at IS NULL
BEGIN
  SELECT RAISE(ABORT, 'restore completion requires finished_at');
END;

CREATE TRIGGER IF NOT EXISTS production_decision_immutable
BEFORE UPDATE ON production_requests
WHEN OLD.status <> 'pending'
 AND (
   NEW.approved_by IS NOT OLD.approved_by
   OR NEW.approved_at IS NOT OLD.approved_at
 )
BEGIN
  SELECT RAISE(ABORT, 'production approval decision is immutable');
END;
