#!/usr/bin/env python3
"""SQLite acceptance tests for candidate reconciliation request nonce claims."""
import hashlib
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / "schema"


def main():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    db.executescript((SCHEMA / "0001_devstudio_metadata.sql").read_text(encoding="utf-8"))
    db.executescript((SCHEMA / "0002_operational_guards.sql").read_text(encoding="utf-8"))
    db.executescript((SCHEMA / "0009_vault_reconciliation_request_nonces.sql").read_text(encoding="utf-8"))

    nonce = "a" * 64
    nonce_hash = hashlib.sha256(nonce.encode()).hexdigest()
    cleanup = db.execute(
        "DELETE FROM vault_reconciliation_nonce_claims WHERE expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')"
    )
    assert cleanup.rowcount == 0

    claim = db.execute(
        """INSERT INTO vault_reconciliation_nonce_claims
           (nonce_sha256,principal,created_at,expires_at)
           SELECT ?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),
             strftime('%Y-%m-%dT%H:%M:%fZ','now','+' || ? || ' seconds')
           WHERE 1 ON CONFLICT(nonce_sha256) DO NOTHING""",
        (nonce_hash, "devstudio-vault-reconciler", 600),
    )
    assert claim.rowcount == 1
    stored = db.execute(
        "SELECT nonce_sha256,principal,created_at,expires_at FROM vault_reconciliation_nonce_claims"
    ).fetchone()
    assert stored[0] == nonce_hash and stored[0] != nonce
    assert stored[1] == "devstudio-vault-reconciler"
    assert stored[3] > stored[2]

    replay = db.execute(
        """INSERT INTO vault_reconciliation_nonce_claims
           (nonce_sha256,principal,created_at,expires_at)
           SELECT ?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),
             strftime('%Y-%m-%dT%H:%M:%fZ','now','+' || ? || ' seconds')
           WHERE 1 ON CONFLICT(nonce_sha256) DO NOTHING""",
        (nonce_hash, "devstudio-vault-reconciler", 600),
    )
    assert replay.rowcount == 0, "replayed nonce was accepted"

    try:
        db.execute(
            "UPDATE vault_reconciliation_nonce_claims SET principal='browser-user' WHERE nonce_sha256=?",
            (nonce_hash,),
        )
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("nonce claim mutation was accepted")

    try:
        db.execute("DELETE FROM vault_reconciliation_nonce_claims WHERE nonce_sha256=?", (nonce_hash,))
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("active nonce claim deletion was accepted")

    expired_hash = hashlib.sha256(b"expired-nonce").hexdigest()
    db.execute(
        """INSERT INTO vault_reconciliation_nonce_claims
           (nonce_sha256,principal,created_at,expires_at)
           VALUES(?,?, '2000-01-01T00:00:00.000Z','2000-01-01T00:10:00.000Z')""",
        (expired_hash, "devstudio-vault-reconciler"),
    )
    deleted = db.execute(
        "DELETE FROM vault_reconciliation_nonce_claims WHERE nonce_sha256=? AND expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')",
        (expired_hash,),
    )
    assert deleted.rowcount == 1, "expired nonce could not be cleaned up"

    try:
        db.execute("INSERT INTO vault_reconciliation_nonce_claims VALUES(?,?,?,?)",
                   ("f" * 64, "browser-user", "2026-12-15T12:00:00.000Z", "2026-12-15T12:10:00.000Z"))
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("untrusted principal was accepted")

    audit = db.execute(
        "SELECT COUNT(*) FROM audit_events WHERE action='storage.reconciliation.request_authenticated'"
    ).fetchone()[0]
    assert audit == 2, audit
    try:
        db.execute("UPDATE audit_events SET action='tampered' WHERE action='storage.reconciliation.request_authenticated'")
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("request authentication audit was mutable")

    # The Worker cleanup query is intentionally capped to 100 expired rows per request.
    expired_rows = [
        (hashlib.sha256(("expired-" + str(index)).encode()).hexdigest(),
         "devstudio-vault-reconciler",
         "2000-01-01T00:00:00.000Z",
         "2000-01-01T00:10:00.000Z")
        for index in range(105)
    ]
    db.executemany(
        "INSERT INTO vault_reconciliation_nonce_claims(nonce_sha256,principal,created_at,expires_at) VALUES(?,?,?,?)",
        expired_rows,
    )
    bounded_cleanup = db.execute(
        """DELETE FROM vault_reconciliation_nonce_claims WHERE nonce_sha256 IN (
             SELECT nonce_sha256 FROM vault_reconciliation_nonce_claims
             WHERE expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
             ORDER BY expires_at,nonce_sha256 LIMIT 100
           )"""
    )
    assert bounded_cleanup.rowcount == 100, bounded_cleanup.rowcount
    remaining = db.execute(
        "SELECT COUNT(*) FROM vault_reconciliation_nonce_claims WHERE expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')"
    ).fetchone()[0]
    assert remaining == 5, remaining

    db.close()
    print("PASS: nonce claim stores only SHA-256 hash and fixed service principal")
    print("PASS: duplicate nonce is rejected and active claims are immutable")
    print("PASS: expired claims can be cleaned up safely")
    print("PASS: every accepted nonce claim appends immutable audit history")
    print("PASS: expired nonce cleanup is capped at 100 rows per request")
    print("DEVSTUDIO_VAULT_RECONCILIATION_NONCE_ACCEPTANCE=PASS")


if __name__ == "__main__":
    main()
