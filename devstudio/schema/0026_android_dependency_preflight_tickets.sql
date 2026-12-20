-- Separate, one-time read-only tickets for static inspection of an already-attested Android B2 revision.
-- Does not relax source_revision_access_tickets: those remain verify-download-only.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS android_dependency_preflight_tickets (
  ticket_id TEXT PRIMARY KEY,
  ticket_sha256 TEXT NOT NULL UNIQUE CHECK (
    length(ticket_sha256)=64 AND ticket_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  registration_id TEXT NOT NULL REFERENCES source_vault_registrations(registration_id),
  project_id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  target TEXT NOT NULL CHECK (target='android-group'),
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
  workflow_sha TEXT NOT NULL CHECK (length(workflow_sha)=40 AND workflow_sha NOT GLOB '*[^a-f0-9]*'),
  workflow_ref TEXT NOT NULL CHECK (workflow_ref='refs/heads/main'),
  environment TEXT NOT NULL CHECK (environment='staging'),
  run_id TEXT NOT NULL CHECK (run_id NOT GLOB '*[^0-9]*' AND length(run_id) BETWEEN 1 AND 32),
  run_attempt INTEGER NOT NULL CHECK (run_attempt BETWEEN 1 AND 100),
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (expires_at > created_at),
  FOREIGN KEY(project_id,revision_id) REFERENCES revisions(project_id,revision_id),
  UNIQUE(run_id,run_attempt)
);

CREATE INDEX IF NOT EXISTS idx_android_dependency_preflight_expiry
  ON android_dependency_preflight_tickets(expires_at,consumed_at);
CREATE INDEX IF NOT EXISTS idx_android_dependency_preflight_revision
  ON android_dependency_preflight_tickets(project_id,revision_id,created_at);

CREATE TRIGGER IF NOT EXISTS android_dependency_preflight_admission_guard
BEFORE INSERT ON android_dependency_preflight_tickets
WHEN NOT EXISTS (
  SELECT 1
  FROM source_vault_registrations s
  JOIN revisions r ON r.project_id=s.project_id AND r.revision_id=s.revision_id
  JOIN projects p ON p.project_id=s.project_id
  JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id
    AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256
  WHERE s.registration_id=NEW.registration_id
    AND s.project_id=NEW.project_id AND s.revision_id=NEW.revision_id
    AND p.slug='asettrack-android' AND p.status='active'
    AND s.validation_level='archive_safety_required_paths'
    AND s.container_object_key=NEW.container_object_key
    AND s.container_sha256=NEW.container_sha256
    AND s.container_bytes=NEW.container_bytes
    AND s.archive_sha256=NEW.source_sha256
    AND s.archive_bytes=NEW.archive_bytes
    AND s.manifest_object_key=NEW.manifest_object_key
    AND s.manifest_sha256=NEW.manifest_sha256
    AND r.source_object_key=s.container_object_key
    AND r.source_sha256=s.archive_sha256
    AND r.manifest_object_key=s.manifest_object_key
    AND r.manifest_sha256=s.manifest_sha256
) OR NEW.expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN
  SELECT RAISE(ABORT,'Android preflight ticket requires the exact registered and attested B2 revision');
END;

CREATE TRIGGER IF NOT EXISTS android_dependency_preflight_identity_immutable
BEFORE UPDATE ON android_dependency_preflight_tickets
WHEN NEW.ticket_id IS NOT OLD.ticket_id OR NEW.ticket_sha256 IS NOT OLD.ticket_sha256
  OR NEW.registration_id IS NOT OLD.registration_id OR NEW.project_id IS NOT OLD.project_id
  OR NEW.revision_id IS NOT OLD.revision_id OR NEW.target IS NOT OLD.target
  OR NEW.container_object_key IS NOT OLD.container_object_key
  OR NEW.container_sha256 IS NOT OLD.container_sha256 OR NEW.container_bytes IS NOT OLD.container_bytes
  OR NEW.source_sha256 IS NOT OLD.source_sha256 OR NEW.archive_bytes IS NOT OLD.archive_bytes
  OR NEW.manifest_object_key IS NOT OLD.manifest_object_key OR NEW.manifest_sha256 IS NOT OLD.manifest_sha256
  OR NEW.repository_id IS NOT OLD.repository_id OR NEW.owner_id IS NOT OLD.owner_id
  OR NEW.workflow_sha IS NOT OLD.workflow_sha OR NEW.workflow_ref IS NOT OLD.workflow_ref
  OR NEW.environment IS NOT OLD.environment OR NEW.run_id IS NOT OLD.run_id
  OR NEW.run_attempt IS NOT OLD.run_attempt OR NEW.expires_at IS NOT OLD.expires_at
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT,'Android preflight ticket identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS android_dependency_preflight_consume_once
BEFORE UPDATE OF consumed_at ON android_dependency_preflight_tickets
WHEN OLD.consumed_at IS NOT NULL OR NEW.consumed_at IS NULL
  OR OLD.expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN
  SELECT RAISE(ABORT,'Android preflight ticket may be consumed exactly once');
END;

CREATE TRIGGER IF NOT EXISTS android_dependency_preflight_no_delete
BEFORE DELETE ON android_dependency_preflight_tickets
BEGIN
  SELECT RAISE(ABORT,'Android preflight tickets are retained for audit');
END;

CREATE TRIGGER IF NOT EXISTS android_dependency_preflight_insert_audit
AFTER INSERT ON android_dependency_preflight_tickets
BEGIN
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES(
    'android-dependency-preflight-ticket:'||NEW.ticket_id,
    'github-actions:'||NEW.repository_id||':'||NEW.run_id||':'||NEW.run_attempt,
    'source.android_dependency_preflight_ticket.issued',
    'android_dependency_preflight_ticket',NEW.ticket_id,NEW.project_id,
    json_object('revision_id',NEW.revision_id,'run_id',NEW.run_id,
      'run_attempt',NEW.run_attempt,'target',NEW.target,'workflow_ref',NEW.workflow_ref,
      'environment',NEW.environment)
  );
END;

CREATE TRIGGER IF NOT EXISTS android_dependency_preflight_consume_audit
AFTER UPDATE OF consumed_at ON android_dependency_preflight_tickets
WHEN NEW.consumed_at IS NOT NULL
BEGIN
  INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json)
  VALUES(
    'android-dependency-preflight-consumed:'||NEW.ticket_id,
    'github-actions:'||NEW.repository_id||':'||NEW.run_id||':'||NEW.run_attempt,
    'source.android_dependency_preflight_ticket.consumed',
    'android_dependency_preflight_ticket',NEW.ticket_id,NEW.project_id,
    json_object('revision_id',NEW.revision_id,'run_id',NEW.run_id,'run_attempt',NEW.run_attempt)
  );
END;
