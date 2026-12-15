#!/usr/bin/env python3
"""SQLite acceptance tests for candidate DevStudio vault quota ledger migrations."""
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
BASE_SCHEMA = ROOT / "schema" / "0001_devstudio_metadata.sql"
GUARDS = ROOT / "schema" / "0002_operational_guards.sql"
MIGRATION = ROOT / "schema" / "0005_atomic_vault_quota_ledger.sql"
FINALIZATION = ROOT / "schema" / "0006_staged_vault_inventory_finalization.sql"
OBJECT_GUARD = ROOT / "schema" / "0007_finalized_inventory_object_insert_guard.sql"
GIB = 1024 ** 3
CAP = 8 * GIB
NOW = "2026-12-15T12:00:00.000Z"
FUTURE = "2099-12-31T23:59:59.000Z"


def rejected(db, sql, params=(), label="operation"):
    try:
        db.execute(sql, params)
    except sqlite3.IntegrityError:
        return
    raise AssertionError(f"Database accepted forbidden {label}")


def add_inventory(db, generation, objects, digest=None, expires=FUTURE):
    digest = digest or (str(generation) * 64)[:64]
    observed = sum(size for _, size in objects)
    db.execute(
        """INSERT INTO vault_inventory_snapshots
           (generation,observed_bytes,object_count,inventory_sha256,complete,recorded_by)
           VALUES(?,?,?,?,0,'test-reconciler')""",
        (generation, observed, len(objects), digest),
    )
    for object_hash, size in objects:
        db.execute(
            "INSERT INTO vault_inventory_objects(generation,object_ref_sha256,stored_bytes) VALUES(?,?,?)",
            (generation, object_hash, size),
        )
    db.execute("UPDATE vault_inventory_snapshots SET complete=1 WHERE generation=?", (generation,))
    db.execute(
        """UPDATE vault_quota_state
           SET observed_bytes=?,inventory_generation=?,inventory_sha256=?,
               inventory_completed_at=?,inventory_expires_at=?,inventory_status='complete'
           WHERE singleton_id=1""",
        (observed, generation, digest, NOW, expires),
    )


def reserve(db, rid, object_hash, size, generation=1):
    db.execute(
        """INSERT INTO vault_upload_reservations
           (reservation_id,project_id,idempotency_key,object_ref_sha256,reserved_bytes,
            reserved_inventory_generation,created_by)
           VALUES(?,'p1',?,?,?,?, 'operator-test')""",
        (rid, "idem-" + rid, object_hash, size, generation),
    )


def main():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    db.executescript(BASE_SCHEMA.read_text(encoding="utf-8"))
    db.executescript(GUARDS.read_text(encoding="utf-8"))
    db.execute("INSERT INTO projects(project_id,slug,display_name) VALUES('p1','p1','Test Project')")
    db.executescript(MIGRATION.read_text(encoding="utf-8"))
    db.executescript(FINALIZATION.read_text(encoding="utf-8"))
    db.executescript(OBJECT_GUARD.read_text(encoding="utf-8"))

    # Incomplete generations can be assembled, but cannot become authoritative early.
    rejected(db, """INSERT INTO vault_inventory_snapshots
        (generation,observed_bytes,object_count,inventory_sha256,complete,recorded_by)
        VALUES(99,0,0,?,1,'test')""", ("9" * 64,), "direct complete inventory insertion")
    db.execute(
        """INSERT INTO vault_inventory_snapshots
           (generation,observed_bytes,object_count,inventory_sha256,complete,recorded_by)
           VALUES(99,10,2,?,0,'test')""", ("9" * 64,)
    )
    rejected(db, "UPDATE vault_inventory_snapshots SET complete=1 WHERE generation=99",
             label="finalize inventory with missing objects")
    db.execute(
        "INSERT INTO vault_inventory_objects(generation,object_ref_sha256,stored_bytes) VALUES(99,?,10)",
        ("8" * 64,)
    )
    rejected(db, "UPDATE vault_inventory_snapshots SET complete=1 WHERE generation=99",
             label="finalize inventory with incorrect object count")
    db.execute(
        "INSERT INTO vault_inventory_objects(generation,object_ref_sha256,stored_bytes) VALUES(99,?,0)",
        ("7" * 64,)
    )
    db.execute("UPDATE vault_inventory_snapshots SET complete=1 WHERE generation=99")
    rejected(db, "UPDATE vault_inventory_snapshots SET observed_bytes=0 WHERE generation=99",
             label="mutate finalized inventory")
    rejected(db, "UPDATE vault_inventory_snapshots SET complete=0 WHERE generation=99",
             label="unfinalize inventory")
    rejected(db, "INSERT INTO vault_inventory_objects(generation,object_ref_sha256,stored_bytes) VALUES(99,?,1)",
             ("6" * 64,), "append object to finalized inventory")

    # Unknown, missing, stale, or degraded inventory must fail closed.
    rejected(db, "INSERT INTO vault_upload_reservations(reservation_id,project_id,idempotency_key,object_ref_sha256,reserved_bytes,reserved_inventory_generation,created_by) VALUES('x','p1','x',?,1,1,'test')", ("a" * 64,), "reservation without inventory")

    add_inventory(db, 1, [])
    reserve(db, "r1", "a" * 64, 3 * GIB)
    assert db.execute("SELECT reserved_bytes FROM vault_quota_state").fetchone()[0] == 3 * GIB
    assert db.execute("SELECT COUNT(*) FROM audit_events WHERE action='storage.reservation.created'").fetchone()[0] == 1
    rejected(db, "INSERT INTO vault_upload_reservations(reservation_id,project_id,idempotency_key,object_ref_sha256,reserved_bytes,reserved_inventory_generation,created_by) VALUES('r2','p1','idem-r2',?,6*?,1,'test')", ("b" * 64, GIB), "concurrent reservations exceeding cap")
    assert db.execute("SELECT reserved_bytes FROM vault_quota_state").fetchone()[0] == 3 * GIB

    # Idempotency and identity cannot be bypassed by duplicate submissions or edits.
    rejected(db, "INSERT INTO vault_upload_reservations(reservation_id,project_id,idempotency_key,object_ref_sha256,reserved_bytes,reserved_inventory_generation,created_by) VALUES('r1-dup','p1','idem-r1',?,1,1,'test')", ("b" * 64,), "duplicate idempotency key")
    rejected(db, "UPDATE vault_upload_reservations SET reserved_bytes=1 WHERE reservation_id='r1'", label="reservation size mutation")
    rejected(db, "UPDATE vault_upload_reservations SET status='committed' WHERE reservation_id='r1'", label="commit without inventory proof")
    rejected(db, "UPDATE vault_upload_reservations SET status='released' WHERE reservation_id='r1'", label="release without absence proof")

    # A later complete inventory confirming exact object identity and size commits reservation.
    add_inventory(db, 2, [("a" * 64, 3 * GIB)])
    db.execute("UPDATE vault_upload_reservations SET status='provider_verified',provider_verified_at=? WHERE reservation_id='r1'", (NOW,))
    db.execute("UPDATE vault_upload_reservations SET status='committed' WHERE reservation_id='r1'")
    state = db.execute("SELECT observed_bytes,reserved_bytes FROM vault_quota_state").fetchone()
    assert state == (3 * GIB, 0), state

    # Confirmed absence in a later complete inventory is required before releasing.
    reserve(db, "r2", "b" * 64, 2 * GIB, generation=2)
    db.execute("UPDATE vault_upload_reservations SET status='provider_verified',provider_verified_at=? WHERE reservation_id='r2'", (NOW,))
    add_inventory(db, 3, [("a" * 64, 3 * GIB)])
    db.execute(
        """UPDATE vault_upload_reservations
           SET status='released',provider_absence_confirmed=1,terminal_inventory_generation=3
           WHERE reservation_id='r2'"""
    )
    assert db.execute("SELECT reserved_bytes FROM vault_quota_state").fetchone()[0] == 0
    assert db.execute("SELECT COUNT(*) FROM audit_events WHERE action='storage.reservation.committed'").fetchone()[0] == 1
    assert db.execute("SELECT COUNT(*) FROM audit_events WHERE action='storage.reservation.released'").fetchone()[0] == 1

    # Inventory snapshots and reservation history are immutable/retained.
    rejected(db, "UPDATE vault_inventory_snapshots SET observed_bytes=0 WHERE generation=3", label="inventory mutation")
    rejected(db, "DELETE FROM vault_upload_reservations WHERE reservation_id='r1'", label="reservation deletion")

    # Exact 8 GiB admission succeeds; one byte above the cap is rejected.
    add_inventory(db, 4, [("c" * 64, 7 * GIB)])
    reserve(db, "r3", "d" * 64, 1 * GIB, generation=4)
    assert db.execute("SELECT observed_bytes+reserved_bytes FROM vault_quota_state").fetchone()[0] == CAP
    rejected(db, "INSERT INTO vault_upload_reservations(reservation_id,project_id,idempotency_key,object_ref_sha256,reserved_bytes,reserved_inventory_generation,created_by) VALUES('r4','p1','idem-r4',?,1,4,'test')", ("e" * 64,), "one byte over hard cap")

    # Partial inventory is never admissible.
    db.execute("UPDATE vault_quota_state SET inventory_status='degraded' WHERE singleton_id=1")
    rejected(db, "INSERT INTO vault_upload_reservations(reservation_id,project_id,idempotency_key,object_ref_sha256,reserved_bytes,reserved_inventory_generation,created_by) VALUES('r5','p1','idem-r5',?,1,4,'test')", ("f" * 64,), "reservation with degraded inventory")

    # Even a complete inventory is unusable after its expiry time.
    db.execute(
        """UPDATE vault_quota_state
           SET inventory_status='complete',inventory_completed_at='2000-01-01T00:00:00.000Z',
               inventory_expires_at='2000-01-02T00:00:00.000Z'
           WHERE singleton_id=1"""
    )
    rejected(db, "INSERT INTO vault_upload_reservations(reservation_id,project_id,idempotency_key,object_ref_sha256,reserved_bytes,reserved_inventory_generation,created_by) VALUES('r6','p1','idem-r6',?,1,4,'test')", ("1" * 64,), "reservation with stale inventory")

    db.close()
    print("PASS: incomplete inventory remains invisible until exact one-time finalization")
    print("PASS: unknown/degraded/stale inventory fails closed")
    print("PASS: atomic reservation counter blocks aggregate over-cap admission")
    print("PASS: idempotency and immutable reservation identity")
    print("PASS: commit requires later inventory proof and exact stored size")
    print("PASS: release requires later complete inventory proving absence")
    print("PASS: inventory and reservation audit history is immutable")
    print("PASS: exact 8 GiB admitted; one byte over rejected")
    print("DEVSTUDIO_VAULT_QUOTA_LEDGER_ACCEPTANCE=PASS")


if __name__ == "__main__":
    main()
