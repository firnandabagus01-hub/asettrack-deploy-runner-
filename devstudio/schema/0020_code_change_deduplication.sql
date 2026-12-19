-- Preserve the earliest active copy of each identical patch and retain
-- later duplicates as superseded audit history. Never delete patch records.
WITH ranked AS (
  SELECT change_id,
         ROW_NUMBER() OVER (
           PARTITION BY project_id, base_revision_id, requested_by, diff_sha256
           ORDER BY created_at ASC, change_id ASC
         ) AS duplicate_rank
  FROM code_change_requests
  WHERE status IN ('draft','submitted')
)
UPDATE code_change_requests
SET status='superseded'
WHERE change_id IN (
  SELECT change_id FROM ranked WHERE duplicate_rank > 1
);

-- A project/revision/author may have only one active draft or submitted
-- request for a given diff. Reviewed/rejected/superseded history is retained.
CREATE UNIQUE INDEX IF NOT EXISTS idx_code_changes_active_diff_unique
ON code_change_requests(project_id, base_revision_id, requested_by, diff_sha256)
WHERE status IN ('draft','submitted');
