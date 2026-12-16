-- Record every immutable source revision registration in the append-only project audit log.
-- The source objects remain in the private vault; only hashes and revision identity are recorded here.
CREATE TRIGGER IF NOT EXISTS revisions_insert_audit
AFTER INSERT ON revisions
BEGIN
  INSERT INTO audit_events (
    event_id, project_id, actor_id, action, resource_type, resource_id, details_json
  ) VALUES (
    'revision-registered:' || NEW.project_id || ':' || NEW.revision_id,
    NEW.project_id,
    NEW.created_by,
    'source.revision.registered',
    'revision',
    NEW.revision_id,
    json_object(
      'source_sha256', NEW.source_sha256,
      'manifest_sha256', NEW.manifest_sha256
    )
  );
END;