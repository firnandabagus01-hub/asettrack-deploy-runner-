-- Approved Code Studio patches become immutable B2 delta revisions.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS source_revision_deltas (
  delta_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  base_revision_id TEXT NOT NULL,
  change_id TEXT NOT NULL UNIQUE REFERENCES code_change_requests(change_id),
  patch_object_key TEXT NOT NULL,
  patch_sha256 TEXT NOT NULL CHECK (
    length(patch_sha256) = 64 AND patch_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  manifest_object_key TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL CHECK (
    length(manifest_sha256) = 64 AND manifest_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  file_count INTEGER NOT NULL CHECK (file_count BETWEEN 1 AND 50),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(project_id, revision_id) REFERENCES revisions(project_id, revision_id),
  FOREIGN KEY(project_id, base_revision_id) REFERENCES revisions(project_id, revision_id),
  UNIQUE(project_id, revision_id),
  UNIQUE(project_id, base_revision_id)
);

CREATE INDEX IF NOT EXISTS idx_source_revision_deltas_base
  ON source_revision_deltas(project_id, base_revision_id, created_at);

CREATE TRIGGER IF NOT EXISTS source_revision_delta_matches_approved_patch
BEFORE INSERT ON source_revision_deltas
WHEN NOT EXISTS (
  SELECT 1 FROM revisions r
  INNER JOIN code_change_requests c ON c.change_id = NEW.change_id
  WHERE r.project_id = NEW.project_id
    AND r.revision_id = NEW.revision_id
    AND r.source_object_key = NEW.patch_object_key
    AND r.source_sha256 = NEW.patch_sha256
    AND r.manifest_object_key = NEW.manifest_object_key
    AND r.manifest_sha256 = NEW.manifest_sha256
    AND c.project_id = NEW.project_id
    AND c.base_revision_id = NEW.base_revision_id
    AND c.patch_object_key = NEW.patch_object_key
    AND c.patch_sha256 = NEW.patch_sha256
    AND c.status = 'approved'
)
BEGIN SELECT RAISE(ABORT, 'source delta must match an approved immutable patch'); END;

CREATE TRIGGER IF NOT EXISTS source_revision_delta_no_update
BEFORE UPDATE ON source_revision_deltas
BEGIN SELECT RAISE(ABORT, 'source revision deltas are immutable'); END;

CREATE TRIGGER IF NOT EXISTS source_revision_delta_no_delete
BEFORE DELETE ON source_revision_deltas
BEGIN SELECT RAISE(ABORT, 'source revision deltas are immutable'); END;

CREATE TRIGGER IF NOT EXISTS source_revision_delta_insert_audit
AFTER INSERT ON source_revision_deltas
BEGIN
  INSERT INTO audit_events
    (event_id, project_id, actor_id, action, resource_type, resource_id, details_json)
  VALUES
    (lower(hex(randomblob(16))), NEW.project_id, NEW.created_by, 'code.change.applied',
     'code_change', NEW.change_id,
     json_object('revision_id', NEW.revision_id, 'base_revision_id', NEW.base_revision_id,
                 'patch_sha256', NEW.patch_sha256, 'file_count', NEW.file_count));
END;
