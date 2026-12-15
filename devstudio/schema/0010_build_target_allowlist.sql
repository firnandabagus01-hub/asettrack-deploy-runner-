-- Enforce the approved Build Center targets at the database boundary too.
-- The original table CHECK is intentionally preserved for migration immutability;
-- this additive trigger rejects infrastructure jobs on every new D1 database.
CREATE TRIGGER IF NOT EXISTS jobs_target_allowlist_insert
BEFORE INSERT ON jobs
WHEN NEW.target NOT IN ('website', 'android-group')
BEGIN
  SELECT RAISE(ABORT, 'unsupported Build Center target');
END;

CREATE TRIGGER IF NOT EXISTS jobs_target_allowlist_update
BEFORE UPDATE OF target ON jobs
WHEN NEW.target NOT IN ('website', 'android-group')
BEGIN
  SELECT RAISE(ABORT, 'unsupported Build Center target');
END;
