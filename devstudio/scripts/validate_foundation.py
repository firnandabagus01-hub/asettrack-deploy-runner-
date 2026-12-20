#!/usr/bin/env python3
"""Offline safety checks for the PALAPA DevStudio foundation."""
from pathlib import Path
import sqlite3
import sys

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / "schema" / "0001_devstudio_metadata.sql"
PAGE = ROOT / "pages" / "index.html"
LOGIN = ROOT / "pages" / "login.html"
RULES = ROOT / "firestore.rules"
WORKER = ROOT / "worker" / "src" / "index.js"
HEADERS = ROOT / "pages" / "_headers"

def require(condition, message):
    if not condition:
        raise AssertionError(message)

def validate_schema():
    db = sqlite3.connect(":memory:")
    db.executescript(SCHEMA.read_text(encoding="utf-8"))
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    require({"projects", "environments", "revisions", "jobs", "audit_events"} <= tables,
            "Required metadata tables are missing")
    triggers = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='trigger'")}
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
    for statement in ("UPDATE audit_events SET action='tampered' WHERE event_id='evt-1'",
                      "DELETE FROM audit_events WHERE event_id='evt-1'"):
        try:
            db.execute(statement)
        except sqlite3.IntegrityError:
            pass
        else:
            raise AssertionError("Audit log mutation was not blocked")
    db.close()

def validate_page():
    html = PAGE.read_text(encoding="utf-8")
    required = ("name=\"robots\" content=\"noindex,nofollow\"", "DEVELOPMENT",
        "AsetTrack Android", "AsetTrack Website", "Build Center", "Backup &amp; Restore",
        "Security", "Activity Log", "Code Studio", "AI Assistant",
        "Editor patch terhubung", "Dropbox masih merupakan salinan lama", "B2 · VERIFIED", "Cloudflare Workers AI", 'id="ai-form"', 'id="ai-consent"',
        'href=\"/app.css\"', 'src=\"/app.js\"')
    for item in required:
        require(item in html, f"Dashboard content marker missing: {item}")
    require("http://" not in html and "https://" not in html,
            "Dashboard must not load external network resources")
    headers = HEADERS.read_text(encoding="utf-8")
    for item in ("X-Content-Type-Options: nosniff", "Referrer-Policy: no-referrer",
                 "X-Frame-Options: DENY", "frame-ancestors 'none'", "script-src 'self'",
                 "connect-src 'self'", "Cache-Control: no-store"):
        require(item in headers, f"Static hosting security header missing: {item}")
    require("unsafe-inline" not in headers.split("script-src", 1)[1].split(";", 1)[0],
            "Dashboard scripts must not allow inline execution")
    import re
    ids = set(re.findall(r'id="([^"]+)"', html))
    anchors = re.findall(r'href="#([^"]+)"', html)
    require(all(anchor in ids for anchor in anchors), "A dashboard navigation anchor has no matching section")
    app_js = (ROOT / "pages" / "app.js").read_text(encoding="utf-8")
    app_css = (ROOT / "pages" / "app.css").read_text(encoding="utf-8")
    for marker in ('fetch("/whoami"', 'fetch("/logout"', "x-csrf-token", "data-page"):
        require(marker in app_js, f"Dashboard session/navigation control missing: {marker}")
    require("prefers-reduced-motion" in app_css, "Dashboard must respect reduced-motion preferences")

def validate_login():
    html = LOGIN.read_text(encoding="utf-8")
    for marker in ('id="username"', 'id="password"', '"/auth/login"', '"/auth/password-reset"',
                   '"/auth/resend-verification"', '"/auth/change-email"'):
        require(marker in html, f"Server-side owner login marker missing: {marker}")
    require("firebase-auth.js" not in html and "signInWithEmailAndPassword" not in html,
            "Firebase credentials must be proxied server-side")
    require("OWNER_EMAIL" not in html and "SESSION_SECRET" not in html,
            "Login page must not expose owner identity or server secrets")

def validate_firestore_rules():
    rules = RULES.read_text(encoding="utf-8")
    for marker in ("match /devstudio_users/{userId}", "request.auth.uid == userId",
                   "allow list, create, update, delete: if false",
                   "allow read, write: if false"):
        require(marker in rules, f"Firestore deny-by-default rule missing: {marker}")

def validate_worker():
    source = WORKER.read_text(encoding="utf-8")
    for marker in ('url.pathname === "/health"', 'url.pathname === "/login"',
        'url.pathname === "/session"', 'url.pathname === "/whoami"',
        'url.pathname === "/logout"', "FIREBASE_PROJECT_ID", "FIREBASE_API_KEY", "handleOwnerAuthRequest",
        "SESSION_SECRET", "securetoken@system.gserviceaccount.com",
        "https://securetoken.google.com/", "email_verified !== true",
        "checkFirestoreAllowlist", "devstudio_users/", 'crypto.subtle.sign("HMAC"',
        'crypto.subtle.verify("HMAC"', "env.ASSETS.fetch(request)", "return unauthorized()",
        "return forbidden()", '/api/v1/ai/chat', "handleAiChat"):
        require(marker in source, f"Worker Firebase/session control missing: {marker}")
    owner_auth = (ROOT / "worker" / "src" / "owner-auth.js").read_text(encoding="utf-8")
    for marker in ("DEVSTUDIO_OWNER_EMAIL", "AUTH_RATE_LIMITER", "signInWithPassword", "PASSWORD_RESET", "VERIFY_EMAIL", "VERIFY_AND_CHANGE_EMAIL"):
        require(marker in owner_auth, f"Server-side owner authentication control missing: {marker}")
    require('status: "locked"' in source, "Health endpoint must reveal no infrastructure details")
    handler = (ROOT / "worker" / "src" / "vault-reconciliation-http-handler.js").read_text(encoding="utf-8")
    require('url.pathname === "/internal/vault/reconcile"' in source,
            "Internal reconciliation route must remain explicitly scoped")
    require('handleVaultReconciliationRequest' in source,
            "Internal route must use the tested gated handler")
    require('const OWNER_ACTIVATION_REQUIRED = true;' in handler,
            "Vault reconciliation must remain source-locked pending explicit owner approval")
    require('OWNER_ACTIVATION_REQUIRED ||' in handler and
            'env.VAULT_RECONCILIATION_ENABLED !== "true"' in handler and
            'env.DEVSTUDIO_API_ENABLED !== "true"' in handler,
            "Vault reconciliation must require source lock and both independent feature gates")
    for forbidden in ("GITHUB_CLIENT_SECRET", "GITHUB_ALLOWED_USER_IDS", "Cf-Access-Jwt-Assertion",
                      "ACCESS_TEAM_DOMAIN", "palapa-toserba"):
        require(forbidden not in source, f"Worker must not depend on production or old auth: {forbidden}")

def validate_worker_config():
    config = (ROOT / "worker" / "wrangler.toml.example").read_text(encoding="utf-8")
    for marker in ("workers_dev = true", 'run_worker_first = ["/*"]', 'binding = "ASSETS"',
                   'directory = "../pages"', "FIREBASE_PROJECT_ID", "FIREBASE_AUTH_DOMAIN",
                   "FIREBASE_API_KEY", "FIREBASE_APP_ID", "APP_ORIGIN"):
        require(marker in config, f"Worker config marker missing: {marker}")
    require("SESSION_SECRET" in config, "Worker session secret setup is missing")
    require('VAULT_RECONCILIATION_ENABLED = "false"' in config,
            "Worker example must keep vault reconciliation disabled")
    production_config = (ROOT / "worker" / "wrangler.toml").read_text(encoding="utf-8")
    require('VAULT_RECONCILIATION_ENABLED = "false"' in production_config,
            "Tracked production Worker config must keep vault reconciliation disabled")
    require("palapa-toserba" not in config, "AsetTrack production Firebase project must not be reused")

def validate_no_application_source():
    forbidden = {".kt", ".java", ".jsx", ".tsx", ".dart", ".swift", ".gradle"}
    offenders = [str(path.relative_to(ROOT)) for path in ROOT.rglob("*")
                 if path.is_file() and path.suffix.lower() in forbidden]
    require(not offenders, "Application source found under DevStudio: " + ", ".join(offenders))

def main():
    validate_schema()
    validate_page()
    validate_login()
    validate_firestore_rules()
    validate_worker()
    validate_worker_config()
    validate_no_application_source()
    print("PASS: D1 schema, cross-project integrity, and append-only audit")
    print("PASS: dashboard privacy headers, content, and navigation")
    print("PASS: server-side owner login proxy and no client-side owner identity")
    print("PASS: Firestore user self-read allow-list with client writes denied")
    print("PASS: Firebase ID token verification, Firestore authorization, signed sessions")
    print("PASS: all static assets pass through Worker authentication")
    print("PASS: no Android/website application source under DevStudio/")
    print("DEVSTUDIO_FOUNDATION_VALIDATION=PASS")

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"DEVSTUDIO_FOUNDATION_VALIDATION=FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
