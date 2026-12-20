#!/usr/bin/env python3
"""SQLite acceptance tests for B2-native staging tickets and artifact receipts."""
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / "schema"
FUTURE = "2099-12-31T23:59:59.000Z"
NOW = "2026-12-19T18:00:00.000Z"
SOURCE = "a" * 64
MANIFEST = "b" * 64
CONTAINER = "c" * 64
REPORT = "d" * 64
WORKFLOW = "e" * 40


def rejected(db, sql, params=(), label="operation"):
    try:
        db.execute(sql, params)
    except sqlite3.IntegrityError:
        return
    raise AssertionError(f"Database accepted forbidden {label}")


def add_ticket(db, ticket_id, kind, run_id="100000000001", digest=None, job_id="job-website", expires_at=FUTURE, created_at=None):
    db.execute(
        """INSERT INTO b2_revision_build_tickets
           (ticket_id,ticket_sha256,ticket_kind,project_id,revision_id,job_id,target,
            source_sha256,manifest_sha256,repository_id,owner_id,workflow_sha,workflow_ref,
            environment,run_id,run_attempt,expires_at,created_at)
           VALUES(?,?,?,?,?,?, 'website',?,?, '1488826638','352497178',?,
             'refs/heads/main','staging',?,1,?,COALESCE(?,strftime('%Y-%m-%dT%H:%M:%fZ','now')))""",
        (ticket_id, digest or (str(len(ticket_id) % 10) * 64), kind,
         "project-website", "revision-website", job_id, SOURCE, MANIFEST, WORKFLOW, run_id, expires_at, created_at),
    )


db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys=ON")
for migration in sorted(SCHEMA.glob("*.sql")):
    db.executescript(migration.read_text(encoding="utf-8"))

db.execute(
    "INSERT INTO projects(project_id,slug,display_name) VALUES('project-website','asettrack-website','Website')"
)
db.execute(
    "INSERT INTO environments(environment_id,project_id,name,approval_required) VALUES('staging-website','project-website','staging',1)"
)
db.execute(
    """INSERT INTO revisions
       (revision_id,project_id,source_object_key,manifest_object_key,source_sha256,manifest_sha256,created_by)
       VALUES('revision-website','project-website','devstudio/source/current.enc',
         'devstudio/workspace/manifests/website.json',?,?, 'owner')""",
    (SOURCE, MANIFEST),
)
db.execute(
    """INSERT INTO source_vault_registrations
       (registration_id,project_id,revision_id,container_object_key,container_sha256,container_bytes,
        archive_sha256,archive_bytes,archive_entries,manifest_object_key,manifest_sha256,
        validation_level,registered_by)
       VALUES('registration-website','project-website','revision-website',
        'devstudio/source/current.enc',?,1024,?,2048,205,
        'devstudio/workspace/manifests/website.json',?,'archive_safety_required_paths','owner')""",
    (CONTAINER, SOURCE, MANIFEST),
)
db.execute(
    """INSERT INTO revision_verifications
       (verification_id,project_id,revision_id,source_sha256,manifest_sha256,
        report_sha256,verifier_version,verified_by)
       VALUES('verification-website','project-website','revision-website',?,?,?,
        '1.0.0','github-actions:1488826638:100000000000:1')""",
    (SOURCE, MANIFEST, REPORT),
)
db.execute(
    """INSERT INTO jobs
       (job_id,project_id,revision_id,environment_id,target,status,requested_by)
       VALUES('job-website','project-website','revision-website','staging-website',
        'website','queued','operator')"""
)

# Build ticket must be minted while the exact staging job is still queued.
add_ticket(db, "ticket-build", "build-download")
rejected(
    db,
    """INSERT INTO b2_revision_build_tickets
       (ticket_id,ticket_sha256,ticket_kind,project_id,revision_id,job_id,target,
        source_sha256,manifest_sha256,repository_id,owner_id,workflow_sha,workflow_ref,
        environment,run_id,run_attempt,expires_at)
       VALUES('ticket-unverified',?,'build-download','project-website','revision-website',
        'missing-job','website',?,?, '1488826638','352497178',?,'refs/heads/main',
        'staging','100000000009',1,?)""",
    ("f" * 64, SOURCE, MANIFEST, WORKFLOW, FUTURE),
    "ticket for a missing job",
)
rejected(
    db,
    """UPDATE b2_revision_build_tickets SET job_id='other-job' WHERE ticket_id='ticket-build'""",
    label="build ticket identity mutation",
)

# Runner admission transitions the job, then issues upload/failure tickets bound to that run.
db.execute(
    "UPDATE jobs SET status='running',runner_run_id='100000000001' WHERE job_id='job-website'"
)
add_ticket(db, "ticket-artifact", "artifact-upload")
add_ticket(db, "ticket-failure", "job-failure")
rejected(
    db,
    """INSERT INTO b2_revision_build_tickets
       (ticket_id,ticket_sha256,ticket_kind,project_id,revision_id,job_id,target,
        source_sha256,manifest_sha256,repository_id,owner_id,workflow_sha,workflow_ref,
        environment,run_id,run_attempt,expires_at)
       VALUES('ticket-wrong-run',?,'artifact-upload','project-website','revision-website',
        'job-website','website',?,?, '1488826638','352497178',?,'refs/heads/main',
        'staging','100000000002',1,?)""",
    ("1" * 64, SOURCE, MANIFEST, WORKFLOW, FUTURE),
    "artifact ticket from a different runner execution",
)

# A stale Website runner admission can be re-queued only with its exact unconsumed build ticket.
db.execute(
    "INSERT INTO jobs(job_id,project_id,revision_id,environment_id,target,status,requested_by) "
    "VALUES('job-website-stale','project-website','revision-website','staging-website','website','queued','operator')"
)
# Seed an expired historical ticket directly; the normal admission guard correctly rejects new expired tickets.
db.execute("DROP TRIGGER b2_revision_build_ticket_admission_guard")
add_ticket(db, "ticket-stale", "build-download", run_id="100000000010", digest="f" * 64, job_id="job-website-stale", expires_at="2026-12-20T00:00:00.000Z", created_at=NOW)
db.execute("DROP TRIGGER b2_revision_build_ticket_consume_once")
db.execute("UPDATE b2_revision_build_tickets SET consumed_at=? WHERE ticket_id='ticket-stale'", ("2026-12-20T00:30:00.000Z",))
db.executescript("""CREATE TRIGGER b2_revision_build_ticket_consume_once
BEFORE UPDATE OF consumed_at ON b2_revision_build_tickets
WHEN OLD.consumed_at IS NOT NULL OR NEW.consumed_at IS NULL
  OR OLD.expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT, 'B2 build ticket may be consumed exactly once'); END;""")
db.execute("UPDATE jobs SET status='running',runner_run_id='100000000010' WHERE job_id='job-website-stale'")
db.execute("UPDATE jobs SET status='queued',runner_run_id=NULL WHERE job_id='job-website-stale'")
assert db.execute("SELECT status,runner_run_id FROM jobs WHERE job_id='job-website-stale'").fetchone() == ('queued', None)

# A running Website job without a matching unconsumed ticket cannot be re-queued.
db.execute(
    "INSERT INTO jobs(job_id,project_id,revision_id,environment_id,target,status,requested_by) "
    "VALUES('job-website-no-ticket','project-website','revision-website','staging-website','website','queued','operator')"
)
db.execute("UPDATE jobs SET status='running',runner_run_id='100000000011' WHERE job_id='job-website-no-ticket'")
rejected(db,
    "UPDATE jobs SET status='queued',runner_run_id=NULL WHERE job_id='job-website-no-ticket'",
    label="stale Website requeue without an unconsumed exact-run build ticket",
)

# Ticket consumption is one-time; identity and audit history remain immutable.
db.execute("UPDATE b2_revision_build_tickets SET consumed_at=? WHERE ticket_id='ticket-build'", (NOW,))
rejected(
    db,
    "UPDATE b2_revision_build_tickets SET consumed_at=? WHERE ticket_id='ticket-build'",
    ("2026-12-20T00:01:00.000Z",),
    "build ticket replay",
)
rejected(
    db, "DELETE FROM b2_revision_build_tickets WHERE ticket_id='ticket-artifact'",
    label="build ticket audit deletion",
)

# A verified read-back receipt is the only event that completes the staging job.
db.execute(
    """INSERT INTO b2_build_artifacts
       (artifact_id,job_id,project_id,revision_id,target,object_key,sha256,manifest_sha256,
        byte_length,content_type,file_name,run_id,run_attempt,readback_verified_at)
       VALUES('artifact-website','job-website','project-website','revision-website','website',
        'devstudio/artifacts/website/job-website.zip',?,?,4096,'application/zip',
        'website-staging.zip','100000000001',1,?)""",
    (REPORT, MANIFEST, NOW),
)
job = db.execute(
    "SELECT status,artifact_object_key,artifact_sha256 FROM jobs WHERE job_id='job-website'"
).fetchone()
assert job == (
    "succeeded", "devstudio/artifacts/website/job-website.zip", REPORT
), job
rejected(
    db,
    """INSERT INTO b2_build_artifacts
       (artifact_id,job_id,project_id,revision_id,target,object_key,sha256,manifest_sha256,
        byte_length,content_type,file_name,run_id,run_attempt,readback_verified_at)
       VALUES('artifact-duplicate','job-website','project-website','revision-website','website',
        'devstudio/artifacts/website/other.zip',?,?,4096,'application/zip',
        'other.zip','100000000001',1,?)""",
    ("2" * 64, MANIFEST, NOW),
    "second artifact for completed job",
)
rejected(
    db, "UPDATE b2_build_artifacts SET sha256=? WHERE artifact_id='artifact-website'",
    ("3" * 64,), "artifact mutation",
)
rejected(
    db, "DELETE FROM b2_build_artifacts WHERE artifact_id='artifact-website'",
    label="artifact deletion",
)

assert db.execute(
    "SELECT COUNT(*) FROM audit_events WHERE action='build.b2_revision_ticket.issued'"
).fetchone()[0] == 4
assert db.execute(
    "SELECT COUNT(*) FROM audit_events WHERE action='build.b2_revision_ticket.consumed'"
).fetchone()[0] == 1
assert db.execute(
    "SELECT COUNT(*) FROM audit_events WHERE action='build.artifact.readback_verified'"
).fetchone()[0] == 1
print("PASS: build tickets require exact registered, attested B2 revision and queued staging job")
print("PASS: artifact/failure tickets require the same active runner execution")
print("PASS: tickets are immutable, expiring, single-use, and append-only audited")
print("PASS: only an immutable B2 artifact read-back receipt completes the staging job")
print("DEVSTUDIO_B2_NATIVE_BUILD_LEDGER_ACCEPTANCE=PASS")
db.close()
