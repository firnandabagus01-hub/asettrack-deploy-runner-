-- Track source bundle registrations separately from build-verifier attestations.
-- A B2-validated baseline can be edited in Code Studio without becoming build-eligible.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS source_vault_registrations (
  registration_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  container_object_key TEXT NOT NULL,
  container_sha256 TEXT NOT NULL CHECK (
    length(container_sha256) = 64 AND container_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  container_bytes INTEGER NOT NULL CHECK (container_bytes > 0 AND container_bytes <= 52428800),
  archive_sha256 TEXT NOT NULL CHECK (
    length(archive_sha256) = 64 AND archive_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  archive_bytes INTEGER NOT NULL CHECK (archive_bytes >= 22 AND archive_bytes <= 262144000),
  archive_entries INTEGER NOT NULL CHECK (archive_entries BETWEEN 1 AND 5000),
  manifest_object_key TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL CHECK (
    length(manifest_sha256) = 64 AND manifest_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  validation_level TEXT NOT NULL CHECK (validation_level = 'archive_safety_required_paths'),
  registered_by TEXT NOT NULL,
  registered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(project_id, revision_id) REFERENCES revisions(project_id, revision_id),
  UNIQUE(project_id, revision_id)
);

CREATE INDEX IF NOT EXISTS idx_source_vault_registrations_project
  ON source_vault_registrations(project_id, registered_at DESC);

CREATE TRIGGER IF NOT EXISTS source_vault_registration_matches_revision
BEFORE INSERT ON source_vault_registrations
WHEN NOT EXISTS (
  SELECT 1 FROM revisions r
  WHERE r.project_id = NEW.project_id
    AND r.revision_id = NEW.revision_id
    AND r.source_object_key = NEW.container_object_key
    AND r.source_sha256 = NEW.archive_sha256
    AND r.manifest_object_key = NEW.manifest_object_key
    AND r.manifest_sha256 = NEW.manifest_sha256
)
BEGIN SELECT RAISE(ABORT, 'source vault registration must match immutable revision'); END;

CREATE TRIGGER IF NOT EXISTS source_vault_registration_no_update
BEFORE UPDATE ON source_vault_registrations
BEGIN SELECT RAISE(ABORT, 'source vault registrations are immutable'); END;

CREATE TRIGGER IF NOT EXISTS source_vault_registration_no_delete
BEFORE DELETE ON source_vault_registrations
BEGIN SELECT RAISE(ABORT, 'source vault registrations are immutable'); END;
