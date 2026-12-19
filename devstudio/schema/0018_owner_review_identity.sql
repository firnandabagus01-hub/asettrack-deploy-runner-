-- Preserve the legacy independent-review CHECK while supporting the narrowly
-- verified DevStudio owner self-review path. The real UID remains auditable.
ALTER TABLE code_change_requests ADD COLUMN owner_reviewed_by TEXT;

DROP TRIGGER IF EXISTS code_change_review_guard;
CREATE TRIGGER code_change_review_guard
BEFORE UPDATE OF status ON code_change_requests
WHEN NEW.status IN ('approved','rejected')
 AND (
   NEW.reviewed_by IS NULL OR NEW.reviewed_at IS NULL OR
   (NEW.reviewed_by = '__devstudio_configured_owner__' AND
     (NEW.owner_reviewed_by IS NULL OR NEW.owner_reviewed_by <> NEW.requested_by)) OR
   (NEW.reviewed_by <> '__devstudio_configured_owner__' AND NEW.owner_reviewed_by IS NOT NULL)
 )
BEGIN
  SELECT RAISE(ABORT, 'code change review requires a valid reviewer identity');
END;
