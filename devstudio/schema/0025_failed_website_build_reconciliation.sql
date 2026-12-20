-- Allow a failed Website staging job to be re-queued only when its exact
-- runner failure audit exists, the project/environment remain eligible, and
-- no immutable artifact receipt exists. This mirrors the Worker's read-only
-- admission predicate and preserves the original failure audit.
DROP TRIGGER IF EXISTS job_status_transition_guard;

CREATE TRIGGER job_status_transition_guard
BEFORE UPDATE OF status ON jobs
WHEN NOT (
  (OLD.status = 'queued' AND NEW.status IN ('running','cancelled')) OR
  (OLD.status = 'running' AND NEW.status IN ('succeeded','failed','cancelled')) OR
  (OLD.status = 'running' AND NEW.status = 'queued'
    AND OLD.target = 'website'
    AND OLD.runner_run_id IS NOT NULL
    AND NEW.runner_run_id IS NULL
    AND NEW.finished_at IS NULL
    AND EXISTS (
      SELECT 1 FROM b2_revision_build_tickets t
      JOIN environments e ON e.project_id=OLD.project_id AND e.environment_id=OLD.environment_id
      JOIN projects p ON p.project_id=t.project_id
      WHERE t.job_id=OLD.job_id AND t.project_id=OLD.project_id
        AND t.revision_id=OLD.revision_id AND t.target='website'
        AND t.ticket_kind='build-download' AND t.run_id=OLD.runner_run_id
        AND t.expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
        AND e.name='staging' AND e.approval_required=1
        AND p.slug='asettrack-website' AND p.status='active'
    )
    AND NOT EXISTS (SELECT 1 FROM b2_build_artifacts a WHERE a.job_id=OLD.job_id)
  ) OR
  (OLD.status = 'failed' AND NEW.status = 'queued'
    AND OLD.target = 'website'
    AND OLD.runner_run_id IS NOT NULL
    AND NEW.runner_run_id IS NULL
    AND NEW.finished_at IS NULL
    AND EXISTS (
      SELECT 1
      FROM audit_events a
      JOIN projects p ON p.project_id=OLD.project_id
      JOIN environments e ON e.project_id=OLD.project_id AND e.environment_id=OLD.environment_id
      WHERE a.resource_type='job'
        AND a.resource_id=OLD.job_id
        AND a.action='build.b2_revision_job.failed'
        AND json_extract(a.details_json,'$.run_id')=OLD.runner_run_id
        AND e.name='staging' AND e.approval_required=1
        AND p.slug='asettrack-website' AND p.status='active'
    )
    AND NOT EXISTS (SELECT 1 FROM b2_build_artifacts a WHERE a.job_id=OLD.job_id)
  )
)
BEGIN
  SELECT RAISE(ABORT, 'invalid job status transition');
END;
