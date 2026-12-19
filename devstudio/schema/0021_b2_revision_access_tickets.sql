-- Separate one-time runner tickets for already-registered encrypted B2 revisions.
-- Does not relax or alter the legacy source_access_tickets / Source Intake contract.
-- Candidate migration only; do not apply to live D1 until the full runner path is tested.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS source_revision_access_tickets (
  ticket_id TEXT PRIMARY KEY,
  ticket_sha256 TEXT NOT NULL UNIQUE CHECK (
    length(ticket_sha256)=64 AND ticket_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  ticket_kind TEXT NOT NULL CHECK (ticket_kind = 'verify-download'),
  registration_id TEXT NOT NULL REFERENCES source_vault_registrations(registration_id),
  project_id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  target TEXT NOT NULL CHECK (target IN ('website','android-group')),
  container_object_key TEXT NOT NULL,
  container_sha256 TEXT NOT NULL CHECK (
    length(container_sha256)=64 AND container_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  container_bytes INTEGER NOT NULL CHECK (container_bytes BETWEEN 88 AND 52428800),
  source_sha256 TEXT NOT NULL CHECK (
    length(source_sha256)=64 AND source_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  archive_bytes INTEGER NOT NULL CHECK (archive_bytes BETWEEN 22 AND 262144000),
  manifest_object_key TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL CHECK (
    length(manifest_sha256)=64 AND manifest_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  repository_id TEXT NOT NULL CHECK (repository_id NOT GLOB '*[^0-9]*' AND length(repository_id) BETWEEN 1 AND 20),
  owner_id TEXT NOT NULL CHECK (owner_id NOT GLOB '*[^0-9]*' AND length(owner_id) BETWEEN 1 AND 20),
  workflow_sha TEXT NOT NULL CHECK (
    length(workflow_sha)=40 AND workflow_sha NOT GLOB '*[^a-f0-9]*'
  ),
  workflow_ref TEXT NOT NULL CHECK (workflow_ref = 'refs/heads/main'),
  environment TEXT NOT NULL CHECK (environment = 'staging'),
  run_id TEXT NOT NULL CHECK (run_id NOT GLOB '*[^0-9]*' AND length(run_id) BETWEEN 1 AND 32),
  run_attempt INTEGER NOT NULL CHECK (run_attempt BETWEEN 1 AND 100),
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (expires_at > created_at),
  FOREIGN KEY(project_id, revision_id) REFERENCES revisions(project_id, revision_id),
  UNIQUE(run_id, run_attempt, ticket_kind)
);

CREATE INDEX IF NOT EXISTS idx_source_revision_access_tickets_expiry
  ON source_revision_access_tickets(expires_at, consumed_at);
CREATE INDEX IF NOT EXISTS idx_source_revision_access_tickets_revision
  ON source_revision_access_tickets(project_id, revision_id, created_at);

CREATE TRIGGER IF NOT EXISTS source_revision_access_ticket_admission_guard
BEFORE INSERT ON source_revision_access_tickets
WHEN NOT EXISTS (
  SELECT 1
  FROM source_vault_registrations s
  JOIN revisions r
    ON r.project_id=s.project_id AND r.revision_id=s.revision_id
  WHERE s.registration_id=NEW.registration_id
    AND s.project_id=NEW.project_id
    AND s.revision_id=NEW.revision_id
    AND s.validation_level='archive_safety_required_paths'
    AND s.container_object_key=NEW.container_object_key
    AND s.container_sha256=NEW.container_sha256
    AND s.container_bytes=NEW.container_bytes
    AND s.archive_sha256=NEW.source_sha256
    AND s.archive_bytes=NEW.archive_bytes
    AND s.manifest_object_key=NEW.manifest_object_key
    AND s.manifest_sha256=NEW.manifest_sha256
    AND ((NEW.target='android-group' AND (SELECT slug FROM projects WHERE project_id=NEW.project_id)='asettrack-android')
      OR (NEW.target='website' AND (SELECT slug FROM projects WHERE project_id=NEW.project_id)='asettrack-website'))
    AND r.source_object_key=NEW.container_object_key
    AND r.source_sha256=NEW.source_sha256
    AND r.manifest_object_key=NEW.manifest_object_key
    AND r.manifest_sha256=NEW.manifest_sha256
) OR EXISTS (
  SELECT 1 FROM revision_verifications v
  WHERE v.project_id=NEW.project_id AND v.revision_id=NEW.revision_id
) OR NEW.expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN
  SELECT RAISE(ABORT, 'B2 revision ticket does not match a registered, unverified immutable revision');
END;

CREATE TRIGGER IF NOT EXISTS source_revision_access_ticket_identity_immutable
BEFORE UPDATE ON source_revision_access_tickets
WHEN NEW.ticket_id IS NOT OLD.ticket_id
  OR NEW.ticket_sha256 IS NOT OLD.ticket_sha256
  OR NEW.ticket_kind IS NOT OLD.ticket_kind
  OR NEW.registration_id IS NOT OLD.registration_id
  OR NEW.project_id IS NOT OLD.project_id
  OR NEW.revision_id IS NOT OLD.revision_id
  OR NEW.target IS NOT OLD.target
  OR NEW.container_object_key IS NOT OLD.container_object_key
  OR NEW.container_sha256 IS NOT OLD.container_sha256
  OR NEW.container_bytes IS NOT OLD.container_bytes
  OR NEW.source_sha256 IS NOT OLD.source_sha256
  OR NEW.archive_bytes IS NOT OLD.archive_bytes
  OR NEW.manifest_object_key IS NOT OLD.manifest_object_key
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
  SELECT RAISE(ABORT, 'B2 revision ticket identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS source_revision_access_ticket_consume_once
BEFORE UPDATE OF consumed_at ON source_revision_access_tickets
WHEN OLD.consumed_at IS NOT NULL OR NEW.consumed_at IS NULL
  OR OLD.expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN
  SELECT RAISE(ABORT, 'B2 revision ticket may be consumed exactly once');
END;

CREATE TRIGGER IF NOT EXISTS source_revision_access_ticket_no_delete
BEFORE DELETE ON source_revision_access_tickets
BEGIN
  SELECT RAISE(ABORT, 'B2 revision tickets are retained for audit');
END;

CREATE TRIGGER IF NOT EXISTS source_revision_access_ticket_insert_audit
AFTER INSERT ON source_revision_access_tickets
BEGIN
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES(
    'b2-source-revision-ticket:' || NEW.ticket_id,
    'github-actions:' || NEW.repository_id || ':' || NEW.run_id || ':' || NEW.run_attempt,
    'source.b2_revision_ticket.issued',
    'source_revision_access_ticket', NEW.ticket_id, NEW.project_id,
    json_object('ticket_kind',NEW.ticket_kind,'revision_id',NEW.revision_id,
      'run_id',NEW.run_id,'run_attempt',NEW.run_attempt,'target',NEW.target,
      'workflow_ref',NEW.workflow_ref,'environment',NEW.environment)
  );
END;

CREATE TRIGGER IF NOT EXISTS source_revision_access_ticket_consume_audit
AFTER UPDATE OF consumed_at ON source_revision_access_tickets
WHEN NEW.consumed_at IS NOT NULL
BEGIN
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES(
    'b2-source-revision-ticket-consumed:' || NEW.ticket_id,
    'github-actions:' || NEW.repository_id || ':' || NEW.run_id || ':' || NEW.run_attempt,
    'source.b2_revision_ticket.consumed',
    'source_revision_access_ticket', NEW.ticket_id, NEW.project_id,
    json_object('ticket_kind',NEW.ticket_kind,'revision_id',NEW.revision_id,
      'run_id',NEW.run_id,'run_attempt',NEW.run_attempt)
  );
END;
