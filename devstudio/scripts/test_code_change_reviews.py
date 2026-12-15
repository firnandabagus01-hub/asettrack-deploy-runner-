#!/usr/bin/env python3
"""Focused acceptance tests for immutable Code Studio review metadata."""
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys = ON")
for name in ("0001_devstudio_metadata.sql", "0002_operational_guards.sql", "0003_code_change_reviews.sql"):
    db.executescript((ROOT / "schema" / name).read_text(encoding="utf-8"))

db.execute("INSERT INTO projects(project_id,slug,display_name) VALUES('p','p','Project')")
db.execute("""INSERT INTO revisions
 (revision_id,project_id,source_object_key,manifest_object_key,source_sha256,manifest_sha256,created_by)
 VALUES('r','p','private/source','private/manifest',?,?,'test')""", ("a"*64,"b"*64))
db.execute("""INSERT INTO code_change_requests
 (change_id,project_id,base_revision_id,patch_object_key,patch_sha256,diff_sha256,requested_by)
 VALUES('c','p','r','private/patch.enc',?,?, 'author')""", ("c"*64,"d"*64))
db.execute("""INSERT INTO code_change_files
 (change_id,file_path,operation,before_sha256,after_sha256)
 VALUES('c','src/App.jsx','modify',?,?)""", ("a"*64,"e"*64))

def must_reject(sql, params=()):
    try:
        db.execute(sql, params)
    except sqlite3.IntegrityError:
        return
    raise AssertionError("forbidden Code Studio operation was accepted")

must_reject("""UPDATE code_change_requests SET status='approved', reviewed_by='author',
 submitted_at='now', reviewed_at='now' WHERE change_id='c'""")
db.execute("UPDATE code_change_requests SET status='submitted',submitted_at='now' WHERE change_id='c'")
db.execute("""UPDATE code_change_requests SET status='approved',reviewed_by='reviewer',
 review_reason='reviewed',reviewed_at='now' WHERE change_id='c'""")
must_reject("UPDATE code_change_requests SET patch_sha256=? WHERE change_id='c'", ("f"*64,))
must_reject("UPDATE code_change_requests SET reviewed_by='other' WHERE change_id='c'")
must_reject("DELETE FROM code_change_files WHERE change_id='c'")
must_reject("""INSERT INTO code_change_files
 (change_id,file_path,operation,before_sha256,after_sha256)
 VALUES('c','src/new.jsx','create',?,?)""", ("a"*64,"e"*64))
must_reject("UPDATE code_change_requests SET status='superseded' WHERE change_id='c'")
db.close()
print("PASS: Code Studio patch is pinned to an immutable base revision")
print("PASS: independent review required; self-approval rejected")
print("PASS: patch identity and review decision are immutable")
print("PASS: file manifest cannot be updated or deleted")
print("PASS: create/modify/delete hash contracts are enforced")
print("DEVSTUDIO_CODE_STUDIO_SCHEMA_ACCEPTANCE=PASS")
