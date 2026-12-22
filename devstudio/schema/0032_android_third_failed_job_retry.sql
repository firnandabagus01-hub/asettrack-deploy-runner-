-- Permit three bounded, fully evidenced Android Group staging retries after a
-- runner failure. Website recovery rules from migration 0025 remain unchanged.
PRAGMA foreign_keys = ON;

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
  ) OR
  (OLD.status = 'failed' AND NEW.status = 'queued'
    AND OLD.target = 'android-group'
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
        AND a.action='build.android_b2_revision_job.failed'
        AND json_extract(a.details_json,'$.run_id')=OLD.runner_run_id
        AND e.name='staging' AND e.approval_required=1
        AND p.slug='asettrack-android' AND p.status='active'
    )
    AND EXISTS (
      SELECT 1 FROM b2_revision_build_tickets t
      WHERE t.job_id=OLD.job_id AND t.revision_id=OLD.revision_id
        AND t.target='android-group' AND t.ticket_kind='job-failure'
        AND t.run_id=OLD.runner_run_id AND t.consumed_at IS NOT NULL
    )
    AND EXISTS (
      SELECT 1
      FROM revisions r
      JOIN source_vault_registrations s
        ON s.project_id=r.project_id AND s.revision_id=r.revision_id
      JOIN revision_verifications v
        ON v.project_id=r.project_id AND v.revision_id=r.revision_id
       AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256
      WHERE r.project_id=OLD.project_id AND r.revision_id=OLD.revision_id
        AND s.validation_level='archive_safety_required_paths'
        AND s.archive_sha256=r.source_sha256 AND s.manifest_sha256=r.manifest_sha256
        AND r.source_object_key=s.container_object_key
        AND r.manifest_object_key=s.manifest_object_key
    )
    AND EXISTS (
      SELECT 1 FROM android_sandbox_image_attestations i
      WHERE i.project_id=OLD.project_id
        AND i.image_digest='sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea'
        AND i.status='verified' AND i.repository_id='1488826638'
        AND i.owner_id='352497178' AND i.workflow_ref='refs/heads/main'
        AND i.environment='staging' AND i.platform='linux/amd64'
        AND i.jdk_major=21 AND i.android_platform=36
        AND i.build_tools_version='36.0.0'
    )
    AND (SELECT COUNT(*) FROM audit_events a2
         WHERE a2.resource_type='job' AND a2.resource_id=OLD.job_id
           AND a2.action='build.android_b2_revision_job.failed') < 4
    AND NOT EXISTS (
      SELECT 1 FROM android_b2_artifact_uploads u WHERE u.job_id=OLD.job_id
    )
  )
)
BEGIN
  SELECT RAISE(ABORT, 'invalid job status transition');
END;
