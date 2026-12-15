-- Code Studio change proposals: metadata only; patch contents remain in private immutable storage.
-- Candidate migration only. Do not apply to a live D1 database without separate approval.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS code_change_requests (
  change_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  base_revision_id TEXT NOT NULL,
  patch_object_key TEXT NOT NULL,
  patch_sha256 TEXT NOT NULL CHECK (length(patch_sha256) = 64 AND patch_sha256 NOT GLOB '*[^0-9a-f]*'),
  diff_sha256 TEXT NOT NULL CHECK (length(diff_sha256) = 64 AND diff_sha256 NOT GLOB '*[^0-9a-f]*'),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved','rejected','superseded')),
  requested_by TEXT NOT NULL,
  reviewed_by TEXT,
  review_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  submitted_at TEXT,
  reviewed_at TEXT,
  FOREIGN KEY(project_id, base_revision_id) REFERENCES revisions(project_id, revision_id),
  UNIQUE(project_id, change_id),
  CHECK (reviewed_by IS NULL OR reviewed_by <> requested_by),
  CHECK (status NOT IN ('submitted','approved','rejected') OR submitted_at IS NOT NULL),
  CHECK (status NOT IN ('approved','rejected') OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_code_changes_project_created ON code_change_requests(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_code_changes_status_created ON code_change_requests(status, created_at);

CREATE TABLE IF NOT EXISTS code_change_files (
  change_id TEXT NOT NULL REFERENCES code_change_requests(change_id),
  file_path TEXT NOT NULL CHECK (length(file_path) BETWEEN 1 AND 512),
  operation TEXT NOT NULL CHECK (operation IN ('create','modify','delete','rename')),
  before_sha256 TEXT,
  after_sha256 TEXT,
  PRIMARY KEY(change_id, file_path),
  CHECK (before_sha256 IS NULL OR (length(before_sha256) = 64 AND before_sha256 NOT GLOB '*[^0-9a-f]*')),
  CHECK (after_sha256 IS NULL OR (length(after_sha256) = 64 AND after_sha256 NOT GLOB '*[^0-9a-f]*')),
  CHECK ((operation = 'create' AND before_sha256 IS NULL AND after_sha256 IS NOT NULL) OR
         (operation = 'modify' AND before_sha256 IS NOT NULL AND after_sha256 IS NOT NULL) OR
         (operation = 'delete' AND before_sha256 IS NOT NULL AND after_sha256 IS NULL) OR
         (operation = 'rename' AND before_sha256 IS NOT NULL AND after_sha256 IS NOT NULL))
);

CREATE TRIGGER IF NOT EXISTS code_change_identity_immutable
BEFORE UPDATE ON code_change_requests
WHEN NEW.change_id <> OLD.change_id OR NEW.project_id <> OLD.project_id
 OR NEW.base_revision_id <> OLD.base_revision_id OR NEW.patch_object_key <> OLD.patch_object_key
 OR NEW.patch_sha256 <> OLD.patch_sha256 OR NEW.diff_sha256 <> OLD.diff_sha256
 OR NEW.requested_by <> OLD.requested_by OR NEW.created_at <> OLD.created_at
BEGIN SELECT RAISE(ABORT, 'code change identity is immutable'); END;

CREATE TRIGGER IF NOT EXISTS code_change_transition_guard
BEFORE UPDATE OF status ON code_change_requests
WHEN NOT ((OLD.status = 'draft' AND NEW.status IN ('submitted','superseded')) OR
          (OLD.status = 'submitted' AND NEW.status IN ('approved','rejected','superseded')))
BEGIN SELECT RAISE(ABORT, 'invalid code change transition'); END;

CREATE TRIGGER IF NOT EXISTS code_change_review_guard
BEFORE UPDATE OF status ON code_change_requests
WHEN NEW.status IN ('approved','rejected')
 AND (NEW.reviewed_by IS NULL OR NEW.reviewed_by = NEW.requested_by OR NEW.reviewed_at IS NULL)
BEGIN SELECT RAISE(ABORT, 'code change review requires an independent reviewer'); END;

CREATE TRIGGER IF NOT EXISTS code_change_decision_immutable
BEFORE UPDATE ON code_change_requests
WHEN OLD.status IN ('approved','rejected')
 AND (NEW.reviewed_by IS NOT OLD.reviewed_by OR NEW.review_reason IS NOT OLD.review_reason
      OR NEW.reviewed_at IS NOT OLD.reviewed_at OR NEW.status <> OLD.status)
BEGIN SELECT RAISE(ABORT, 'code change review decision is immutable'); END;

CREATE TRIGGER IF NOT EXISTS code_change_files_no_update
BEFORE UPDATE ON code_change_files
BEGIN SELECT RAISE(ABORT, 'code change file manifest is immutable'); END;
CREATE TRIGGER IF NOT EXISTS code_change_files_no_delete
BEFORE DELETE ON code_change_files
BEGIN SELECT RAISE(ABORT, 'code change file manifest is immutable'); END;
