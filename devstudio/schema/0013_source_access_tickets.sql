-- One-time, workflow-identity-bound source and staging-output access tickets.
-- Candidate migration only; never apply to live D1 without separate approval.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS source_access_tickets (
  ticket_id TEXT PRIMARY KEY,
  ticket_sha256 TEXT NOT NULL UNIQUE CHECK (
    length(ticket_sha256)=64 AND ticket_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  ticket_kind TEXT NOT NULL CHECK (
    ticket_kind IN ('verify-download','build-download','artifact-upload','job-failure')
  ),
  claim_id TEXT NOT NULL REFERENCES source_intake_claims(claim_id),
  job_id TEXT REFERENCES jobs(job_id),
  project_id TEXT NOT NULL REFERENCES projects(project_id),
  revision_id TEXT NOT NULL,
  target TEXT NOT NULL CHECK (target IN ('website','android-group')),
  source_sha256 TEXT NOT NULL CHECK (
    length(source_sha256)=64 AND source_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  manifest_sha256 TEXT NOT NULL CHECK (
    length(manifest_sha256)=64 AND manifest_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  repository_id TEXT NOT NULL CHECK (repository_id NOT GLOB '*[^0-9]*' AND length(repository_id) BETWEEN 1 AND 20),
  workflow_sha TEXT NOT NULL CHECK (
    length(workflow_sha)=40 AND workflow_sha NOT GLOB '*[^a-f0-9]*'
  ),
  run_id TEXT NOT NULL CHECK (run_id NOT GLOB '*[^0-9]*' AND length(run_id) BETWEEN 1 AND 32),
  run_attempt INTEGER NOT NULL CHECK (run_attempt BETWEEN 1 AND 100),
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (expires_at > created_at),
  CHECK (
    (ticket_kind='verify-download' AND job_id IS NULL)
    OR (ticket_kind IN ('build-download','artifact-upload','job-failure') AND job_id IS NOT NULL)
  ),
  FOREIGN KEY(project_id, revision_id) REFERENCES revisions(project_id, revision_id)
);

CREATE INDEX IF NOT EXISTS idx_source_access_tickets_expiry
  ON source_access_tickets(expires_at, consumed_at);
CREATE INDEX IF NOT EXISTS idx_source_access_tickets_claim
  ON source_access_tickets(claim_id, ticket_kind, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_source_access_tickets_run_kind
  ON source_access_tickets(run_id, run_attempt, ticket_kind);

CREATE TRIGGER IF NOT EXISTS source_access_ticket_admission_guard
BEFORE INSERT ON source_access_tickets
WHEN NOT EXISTS (
  SELECT 1 FROM source_intake_claims c
  WHERE c.claim_id=NEW.claim_id AND c.project_id=NEW.project_id
    AND c.revision_id=NEW.revision_id AND c.target=NEW.target
    AND c.source_sha256=NEW.source_sha256 AND c.manifest_sha256=NEW.manifest_sha256
    AND c.storage_status IN ('stored','accounted')
    AND c.source_readback_verified_at IS NOT NULL
    AND c.manifest_readback_verified_at IS NOT NULL
) OR (
  NEW.ticket_kind='verify-download' AND EXISTS (
    SELECT 1 FROM source_intake_claims c
    WHERE c.claim_id=NEW.claim_id AND c.verification_id IS NOT NULL
  )
) OR (
  NEW.ticket_kind='build-download' AND NOT EXISTS (
    SELECT 1 FROM jobs j
    JOIN environments e ON e.environment_id=j.environment_id AND e.project_id=j.project_id
    JOIN revision_verifications v ON v.project_id=j.project_id AND v.revision_id=j.revision_id
      AND v.source_sha256=NEW.source_sha256 AND v.manifest_sha256=NEW.manifest_sha256
    WHERE j.job_id=NEW.job_id AND j.project_id=NEW.project_id
      AND j.revision_id=NEW.revision_id AND j.target=NEW.target
      AND j.status='running' AND j.runner_run_id=NEW.run_id AND e.name='staging'
  )
) OR (
  NEW.ticket_kind IN ('artifact-upload','job-failure') AND NOT EXISTS (
    SELECT 1 FROM jobs j
    JOIN environments e ON e.environment_id=j.environment_id AND e.project_id=j.project_id
    JOIN revision_verifications v ON v.project_id=j.project_id AND v.revision_id=j.revision_id
      AND v.source_sha256=NEW.source_sha256 AND v.manifest_sha256=NEW.manifest_sha256
    WHERE j.job_id=NEW.job_id AND j.project_id=NEW.project_id
      AND j.revision_id=NEW.revision_id AND j.target=NEW.target
      AND j.status='running' AND j.runner_run_id=NEW.run_id AND e.name='staging'
  )
) OR NEW.expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN
  SELECT RAISE(ABORT, 'source access ticket is not authorized for this immutable revision/job');
END;

CREATE TRIGGER IF NOT EXISTS source_access_ticket_identity_immutable
BEFORE UPDATE ON source_access_tickets
WHEN NEW.ticket_id IS NOT OLD.ticket_id
  OR NEW.ticket_sha256 IS NOT OLD.ticket_sha256
  OR NEW.ticket_kind IS NOT OLD.ticket_kind
  OR NEW.claim_id IS NOT OLD.claim_id
  OR NEW.job_id IS NOT OLD.job_id
  OR NEW.project_id IS NOT OLD.project_id
  OR NEW.revision_id IS NOT OLD.revision_id
  OR NEW.target IS NOT OLD.target
  OR NEW.source_sha256 IS NOT OLD.source_sha256
  OR NEW.manifest_sha256 IS NOT OLD.manifest_sha256
  OR NEW.repository_id IS NOT OLD.repository_id
  OR NEW.workflow_sha IS NOT OLD.workflow_sha
  OR NEW.run_id IS NOT OLD.run_id
  OR NEW.run_attempt IS NOT OLD.run_attempt
  OR NEW.expires_at IS NOT OLD.expires_at
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'source access ticket identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS source_access_ticket_consume_once
BEFORE UPDATE OF consumed_at ON source_access_tickets
WHEN OLD.consumed_at IS NOT NULL OR NEW.consumed_at IS NULL
  OR OLD.expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN
  SELECT RAISE(ABORT, 'source access ticket may be consumed exactly once');
END;

CREATE TRIGGER IF NOT EXISTS source_access_ticket_no_delete
BEFORE DELETE ON source_access_tickets
BEGIN
  SELECT RAISE(ABORT, 'source access tickets are retained for audit');
END;

CREATE TRIGGER IF NOT EXISTS source_access_ticket_insert_audit
AFTER INSERT ON source_access_tickets
BEGIN
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES('source-access-ticket:' || NEW.ticket_id,'github-actions',
    'source.access_ticket.issued','source_access_ticket',NEW.ticket_id,NEW.project_id,
    '{"ticket_kind":"' || NEW.ticket_kind || '","run_id":"' || NEW.run_id || '","run_attempt":' || NEW.run_attempt || '}');
END;

CREATE TRIGGER IF NOT EXISTS source_access_ticket_consume_audit
AFTER UPDATE OF consumed_at ON source_access_tickets
WHEN NEW.consumed_at IS NOT NULL
BEGIN
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES('source-access-ticket-consumed:' || NEW.ticket_id,'github-actions',
    'source.access_ticket.consumed','source_access_ticket',NEW.ticket_id,NEW.project_id,
    '{"ticket_kind":"' || NEW.ticket_kind || '","run_id":"' || NEW.run_id || '"}');
END;
