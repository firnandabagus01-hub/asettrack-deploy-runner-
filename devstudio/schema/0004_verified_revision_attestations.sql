-- A buildable revision must have a separate, immutable verifier attestation.
-- Candidate migration only; do not apply to live D1 without separate approval.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS revision_verifications (
  verification_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  source_sha256 TEXT NOT NULL CHECK (
    length(source_sha256) = 64 AND source_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  manifest_sha256 TEXT NOT NULL CHECK (
    length(manifest_sha256) = 64 AND manifest_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  report_sha256 TEXT NOT NULL CHECK (
    length(report_sha256) = 64 AND report_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  verifier_version TEXT NOT NULL CHECK (length(verifier_version) BETWEEN 1 AND 64),
  verified_by TEXT NOT NULL,
  verified_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(project_id, revision_id) REFERENCES revisions(project_id, revision_id),
  UNIQUE(project_id, revision_id)
);

CREATE TRIGGER IF NOT EXISTS revision_verification_matches_revision
BEFORE INSERT ON revision_verifications
WHEN NOT EXISTS (
  SELECT 1 FROM revisions r
  WHERE r.project_id = NEW.project_id
    AND r.revision_id = NEW.revision_id
    AND r.source_sha256 = NEW.source_sha256
    AND r.manifest_sha256 = NEW.manifest_sha256
)
BEGIN
  SELECT RAISE(ABORT, 'verification hashes must match immutable revision');
END;

CREATE TRIGGER IF NOT EXISTS revision_verification_no_update
BEFORE UPDATE ON revision_verifications
BEGIN
  SELECT RAISE(ABORT, 'revision verification attestation is immutable');
END;

CREATE TRIGGER IF NOT EXISTS revision_verification_no_delete
BEFORE DELETE ON revision_verifications
BEGIN
  SELECT RAISE(ABORT, 'revision verification attestation is immutable');
END;

CREATE INDEX IF NOT EXISTS idx_revision_verifications_project
  ON revision_verifications(project_id, revision_id, verified_at DESC);
