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
print("PASS: submission and independent review transitions are recorded exactly once")
print("PASS: audit event update/delete are rejected by database triggers")
print("DEVSTUDIO_GOVERNANCE_AUDIT_ACCEPTANCE=PASS")
db.close()
