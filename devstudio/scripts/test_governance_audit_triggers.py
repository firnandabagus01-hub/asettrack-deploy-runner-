#!/usr/bin/env python3
"""Acceptance tests for immutable governance audit triggers."""
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys = ON")
for migration in sorted((ROOT / "schema").glob("*.sql")):
    db.executescript(migration.read_text(encoding="utf-8"))

db.execute("INSERT INTO projects(project_id,slug,display_name) VALUES('p','p','Project')")
db.execute("""INSERT INTO revisions
 (revision_id,project_id,source_object_key,manifest_object_key,source_sha256,manifest_sha256,created_by)
 VALUES('r','p','private/source','private/manifest',?,?, 'validator')""", ("a"*64, "b"*64))
db.execute("""INSERT INTO code_change_requests
 (change_id,project_id,base_revision_id,patch_object_key,patch_sha256,diff_sha256,requested_by)
 VALUES('change-1','p','r','private/patch',?,?, 'author')""", ("c"*64, "d"*64))

def event(event_id):
    row = db.execute(
        "SELECT actor_id,action,resource_type,resource_id,details_json FROM audit_events WHERE event_id=?",
        (event_id,),
    ).fetchone()
    assert row is not None, f"missing audit event: {event_id}"
    return row

created = event("code-change-created:change-1")
assert created[0:4] == ("author", "code.change.draft.created", "code_change", "change-1")
assert '"base_revision_id":"r"' in created[4]

db.execute("""UPDATE code_change_requests
 SET status='submitted',submitted_at='2026-12-18T00:00:00Z'
 WHERE change_id='change-1'""")
submitted = event("code-change-transition:change-1:submitted")
assert submitted[0:4] == ("author", "code.change.status.changed", "code_change", "change-1")
assert '"from":"draft"' in submitted[4] and '"to":"submitted"' in submitted[4]

db.execute("""UPDATE code_change_requests
 SET status='approved',reviewed_by='reviewer',review_reason='independent review',
     reviewed_at='2026-12-18T00:01:00Z'
 WHERE change_id='change-1'""")
approved = event("code-change-transition:change-1:approved")
assert approved[0:4] == ("reviewer", "code.change.status.changed", "code_change", "change-1")
assert '"from":"submitted"' in approved[4] and '"to":"approved"' in approved[4]


# Restore requests and release approvals are also covered by the same append-only
# audit ledger. Exercise both user/reviewer transitions and the system completion.
db.execute("""INSERT INTO restore_requests
 (restore_request_id,project_id,revision_id,manifest_sha256,destination_id,requested_by)
 VALUES('restore-1','p','r',?,'restore-destination-1','restore-author')""", ("b"*64,))
restore_created = event("restore-request-created:restore-1")
assert restore_created[0:4] == (
    "restore-author", "backup.restore.requested", "restore_request", "restore-1"
)
assert '"revision_id":"r"' in restore_created[4]

db.execute("""UPDATE restore_requests
 SET status='approved',reviewed_by='restore-reviewer',
     reviewed_at='2026-12-18T00:02:00Z'
 WHERE restore_request_id='restore-1'""")
restore_approved = event("restore-request-transition:restore-1:approved")
assert restore_approved[0:4] == (
    "restore-reviewer", "backup.restore.status.changed", "restore_request", "restore-1"
)
assert '"from":"pending"' in restore_approved[4] and '"to":"approved"' in restore_approved[4]

db.execute("""UPDATE restore_requests
 SET status='completed',finished_at='2026-12-18T00:03:00Z'
 WHERE restore_request_id='restore-1'""")
restore_completed = event("restore-request-transition:restore-1:completed")
assert restore_completed[0:4] == (
    "system:restore-workflow", "backup.restore.status.changed", "restore_request", "restore-1"
)
assert '"from":"approved"' in restore_completed[4] and '"to":"completed"' in restore_completed[4]

db.execute("INSERT INTO environments(environment_id,project_id,name) VALUES('stage','p','staging')")
db.execute("INSERT INTO environments(environment_id,project_id,name) VALUES('prod','p','production')")
db.execute("""INSERT INTO jobs
 (job_id,project_id,revision_id,environment_id,target,status,requested_by,finished_at)
 VALUES('stage-job','p','r','stage','website','succeeded','build-operator','2026-12-18T00:04:00Z')""")
db.execute("""INSERT INTO production_requests
 (production_request_id,project_id,environment_id,revision_id,staging_job_id,manifest_sha256,requested_by)
 VALUES('release-1','p','prod','r','stage-job',?,'release-author')""", ("b"*64,))
release_created = event("production-request-created:release-1")
assert release_created[0:4] == (
    "release-author", "production.release.requested", "production_request", "release-1"
)
assert '"staging_job_id":"stage-job"' in release_created[4]

db.execute("""UPDATE production_requests
 SET status='approved',approved_by='release-reviewer',
     approved_at='2026-12-18T00:05:00Z'
 WHERE production_request_id='release-1'""")
release_approved = event("production-request-transition:release-1:approved")
assert release_approved[0:4] == (
    "release-reviewer", "production.release.status.changed", "production_request", "release-1"
)
assert '"from":"pending"' in release_approved[4] and '"to":"approved"' in release_approved[4]

count = db.execute("SELECT COUNT(*) FROM audit_events").fetchone()[0]
for statement, params in (
    ("UPDATE audit_events SET action='tampered' WHERE event_id=?", ("code-change-created:change-1",)),
    ("DELETE FROM audit_events WHERE event_id=?", ("code-change-transition:change-1:approved",)),
):
    try:
        db.execute(statement, params)
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("append-only audit event mutation was accepted")
assert db.execute("SELECT COUNT(*) FROM audit_events").fetchone()[0] == count

print("PASS: Code Studio draft creation is recorded with the authenticated actor")
print("PASS: submission and independent review transitions are recorded exactly once")\nprint("PASS: restore request, independent approval, and system completion are audited")\nprint("PASS: production release request and independent approval are audited")
print("PASS: audit event update/delete are rejected by database triggers")
print("DEVSTUDIO_GOVERNANCE_AUDIT_ACCEPTANCE=PASS")
db.close()
