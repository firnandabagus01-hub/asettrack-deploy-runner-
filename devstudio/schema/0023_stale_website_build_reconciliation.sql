-- Permit only a fully evidenced orphaned Website staging admission to be re-queued.
-- The runner handler separately requires a fresh, valid GitHub Actions OIDC identity.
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
      SELECT 1
      FROM b2_revision_build_tickets t
      JOIN environments e ON e.project_id=t.project_id AND e.environment_id=(
        SELECT environment_id FROM jobs WHERE job_id=OLD.job_id
      )
      JOIN projects p ON p.project_id=t.project_id
      WHERE t.job_id=OLD.job_id
        AND t.project_id=OLD.project_id
        AND t.revision_id=OLD.revision_id
        AND t.target='website'
        AND t.ticket_kind='build-download'
        AND t.run_id=OLD.runner_run_id
        AND t.consumed_at IS NULL
        AND e.name='staging'
        AND e.approval_required=1
        AND p.slug='asettrack-website'
        AND p.status='active'
    )
    AND NOT EXISTS (
      SELECT 1 FROM b2_build_artifacts a WHERE a.job_id=OLD.job_id
    )
  )
)
BEGIN
  SELECT RAISE(ABORT, 'invalid job status transition');
END;
