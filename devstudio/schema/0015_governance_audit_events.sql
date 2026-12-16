-- Complete audit coverage for Code Studio reviews, restore requests and release approvals.
-- Event IDs are deterministic per resource transition so retries cannot duplicate history.
CREATE TRIGGER IF NOT EXISTS code_change_request_insert_audit
AFTER INSERT ON code_change_requests
BEGIN
  INSERT INTO audit_events(event_id,project_id,actor_id,action,resource_type,resource_id,details_json)
  VALUES(
    'code-change-created:' || NEW.change_id, NEW.project_id, NEW.requested_by,
    'code.change.draft.created', 'code_change', NEW.change_id,
    json_object('status',NEW.status,'base_revision_id',NEW.base_revision_id,
      'patch_sha256',NEW.patch_sha256,'diff_sha256',NEW.diff_sha256)
  );
END;

CREATE TRIGGER IF NOT EXISTS code_change_request_transition_audit
AFTER UPDATE OF status ON code_change_requests
WHEN NEW.status <> OLD.status
BEGIN
  INSERT INTO audit_events(event_id,project_id,actor_id,action,resource_type,resource_id,details_json)
  VALUES(
    'code-change-transition:' || NEW.change_id || ':' || NEW.status,
    NEW.project_id, COALESCE(NEW.reviewed_by,NEW.requested_by),
    'code.change.status.changed', 'code_change', NEW.change_id,
    json_object('from',OLD.status,'to',NEW.status,'base_revision_id',NEW.base_revision_id,
      'patch_sha256',NEW.patch_sha256,'diff_sha256',NEW.diff_sha256)
  );
END;

CREATE TRIGGER IF NOT EXISTS restore_request_insert_audit
AFTER INSERT ON restore_requests
BEGIN
  INSERT INTO audit_events(event_id,project_id,actor_id,action,resource_type,resource_id,details_json)
  VALUES(
    'restore-request-created:' || NEW.restore_request_id, NEW.project_id, NEW.requested_by,
    'backup.restore.requested', 'restore_request', NEW.restore_request_id,
    json_object('revision_id',NEW.revision_id,'manifest_sha256',NEW.manifest_sha256,
      'destination_id',NEW.destination_id,'status',NEW.status)
  );
END;

CREATE TRIGGER IF NOT EXISTS restore_request_transition_audit
AFTER UPDATE OF status ON restore_requests
WHEN NEW.status <> OLD.status
BEGIN
  INSERT INTO audit_events(event_id,project_id,actor_id,action,resource_type,resource_id,details_json)
  VALUES(
    'restore-request-transition:' || NEW.restore_request_id || ':' || NEW.status,
    NEW.project_id,
    CASE WHEN NEW.status IN ('completed','failed') THEN 'system:restore-workflow'
         WHEN NEW.reviewed_by IS NOT NULL THEN NEW.reviewed_by ELSE NEW.requested_by END,
    'backup.restore.status.changed', 'restore_request', NEW.restore_request_id,
    json_object('from',OLD.status,'to',NEW.status,'revision_id',NEW.revision_id,
      'manifest_sha256',NEW.manifest_sha256)
  );
END;

CREATE TRIGGER IF NOT EXISTS production_request_insert_audit
AFTER INSERT ON production_requests
BEGIN
  INSERT INTO audit_events(event_id,project_id,actor_id,action,resource_type,resource_id,details_json)
  VALUES(
    'production-request-created:' || NEW.production_request_id, NEW.project_id, NEW.requested_by,
    'production.release.requested', 'production_request', NEW.production_request_id,
    json_object('revision_id',NEW.revision_id,'staging_job_id',NEW.staging_job_id,
      'manifest_sha256',NEW.manifest_sha256,'status',NEW.status)
  );
END;

CREATE TRIGGER IF NOT EXISTS production_request_transition_audit
AFTER UPDATE OF status ON production_requests
WHEN NEW.status <> OLD.status
BEGIN
  INSERT INTO audit_events(event_id,project_id,actor_id,action,resource_type,resource_id,details_json)
  VALUES(
    'production-request-transition:' || NEW.production_request_id || ':' || NEW.status,
    NEW.project_id, COALESCE(NEW.approved_by,NEW.requested_by),
    'production.release.status.changed', 'production_request', NEW.production_request_id,
    json_object('from',OLD.status,'to',NEW.status,'revision_id',NEW.revision_id,
      'staging_job_id',NEW.staging_job_id,'manifest_sha256',NEW.manifest_sha256)
  );
END;