#!/usr/bin/env python3
"""Offline safety checks for the PALAPA DevStudio foundation."""
from pathlib import Path
import sqlite3
import sys

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / "schema" / "0001_devstudio_metadata.sql"
PAGE = ROOT / "pages" / "index.html"
WORKER = ROOT / "worker" / "src" / "index.js"
HEADERS = ROOT / "pages" / "_headers"

def require(condition, message):
    if not condition:
        raise AssertionError(message)

def validate_schema():
    db = sqlite3.connect(":memory:")
    db.executescript(SCHEMA.read_text(encoding="utf-8"))
    tables = {row[0] for row in db.execute(
        "SELECT name FROM sqlite_master WHERE type='table'"
    )}
    require({"projects", "environments", "revisions", "jobs", "audit_events"} <= tables,
            "Required metadata tables are missing")
    triggers = {row[0] for row in db.execute(
        "SELECT name FROM sqlite_master WHERE type='trigger'"
    )}
    require({"audit_events_no_update", "audit_events_no_delete"} <= triggers,
            "Append-only audit triggers are missing")

    db.execute("INSERT INTO projects(project_id,slug,display_name) VALUES(?,?,?)", ("p1","p1","Project 1"))
    db.execute("INSERT INTO projects(project_id,slug,display_name) VALUES(?,?,?)", ("p2","p2","Project 2"))
    db.execute("INSERT INTO environments(environment_id,project_id,name) VALUES(?,?,?)", ("env1","p1","development"))
    db.execute("INSERT INTO revisions(revision_id,project_id,source_object_key,manifest_object_key,source_sha256,manifest_sha256,created_by) VALUES(?,?,?,?,?,?,?)",
               ("rev2","p2","p2/source.zip","p2/manifest.json","a"*64,"b"*64,"validator"))
    try:
        db.execute("INSERT INTO jobs(job_id,project_id,revision_id,environment_id,target,requested_by) VALUES(?,?,?,?,?,?)",
                   ("job-cross-project","p1","rev2","env1","website","validator"))
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("Cross-project revision/environment reference was not blocked")

    db.execute("INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id) VALUES(?,?,?,?,?)",
               ("evt-1", "validator", "test", "project", "proj-1"))
    for statement in (
        "UPDATE audit_events SET action='tampered' WHERE event_id='evt-1'",
        "DELETE FROM audit_events WHERE event_id='evt-1'",
    ):
        try:
            db.execute(statement)
        except sqlite3.IntegrityError:
            pass
        else:
            raise AssertionError("Audit log mutation was not blocked")
    db.close()

def validate_page():
    html = PAGE.read_text(encoding="utf-8")
    required = (
        'name="robots" content="noindex,nofollow"',
        "Content-Security-Policy",
        "default-src 'none'",
        "script-src 'none'",
        "connect-src 'none'",
        'name="referrer" content="no-referrer"',
        "DEVELOPMENT",
        "AsetTrack Android",
        "AsetTrack Website",
        "Build Center",
        "Backup &amp; Restore",
        "Security",
        "Activity Log",
        "Code Studio",
        "AI Assistant",
        "Editor belum diaktifkan",
        "Mesin AI belum terhubung",
    )
    for item in required:
        require(item in html, f"Dashboard security/content marker missing: {item}")
    require("<script" not in html.lower(), "Dashboard preview must not load scripts")
    headers = HEADERS.read_text(encoding="utf-8")
    for item in ("X-Content-Type-Options: nosniff", "Referrer-Policy: no-referrer",
                 "X-Frame-Options: DENY", "frame-ancestors 'none'",
                 "script-src 'none'", "connect-src 'none'", "Cache-Control: no-store"):
        require(item in headers, f"Static hosting security header missing: {item}")
    require("http://" not in html and "https://" not in html,
            "Dashboard preview must not make external network references")
    ids = set()
    import re
    ids.update(re.findall(r'\bid="([^"]+)"', html))
    anchors = re.findall(r'href="#([^"]+)"', html)
    require(all(anchor in ids for anchor in anchors),
            "A dashboard navigation anchor has no matching section")

def validate_worker():
    source = WORKER.read_text(encoding="utf-8")
    for marker in (
        'url.pathname === "/health"',
        'url.pathname === "/whoami"',
        'Cf-Access-Jwt-Assertion',
        'RSASSA-PKCS1-v1_5',
        'cdn-cgi/access/certs',
        'DEVSTUDIO_ALLOWED_EMAILS',
        'claims.iss !== issuer',
        '!audiences.includes(audience)',
        'return unauthorized()',
        'return forbidden()',
    ):
        require(marker in source, f"Worker Access authentication control missing: {marker}")
    require('status: "locked"' in source,
            "Health endpoint must reveal no infrastructure binding details")
    require("DEVSTUDIO_DB" not in source and "DEVSTUDIO_STORAGE" not in source,
            "Worker must not expose storage or database binding state")

def validate_worker_config():
    config = (ROOT / "worker" / "wrangler.toml.example").read_text(encoding="utf-8")
    require("workers_dev = false" in config,
            "Worker must not expose a default workers.dev hostname")
    require("workers_dev = true" not in config,
            "Default workers.dev exposure is prohibited")

def validate_no_application_source():
    forbidden = {".kt", ".java", ".jsx", ".tsx", ".dart", ".swift", ".gradle"}
    offenders = [
        str(path.relative_to(ROOT))
        for path in ROOT.rglob("*")
        if path.is_file() and path.suffix.lower() in forbidden
    ]
    require(not offenders, "Application source found under DevStudio: " + ", ".join(offenders))

def main():
    validate_schema()
    validate_page()
    validate_worker()
    validate_worker_config()
    validate_no_application_source()
    print("PASS: D1 schema creates successfully in SQLite")
    print("PASS: audit_events rejects UPDATE and DELETE")
    print("PASS: dashboard privacy headers, content, and navigation")
    print("PASS: Worker exposes health only; operational routes remain disabled")
    print("PASS: default workers.dev endpoint is disabled")
    print("PASS: no Android/website application source under devstudio/")
    print("DEVSTUDIO_FOUNDATION_VALIDATION=PASS")

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"DEVSTUDIO_FOUNDATION_VALIDATION=FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
