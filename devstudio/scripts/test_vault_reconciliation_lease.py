#!/usr/bin/env python3
"""SQLite acceptance tests for the candidate vault reconciliation lease ledger."""
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / "schema"
NOW = "2026-12-15T12:00:00.000Z"
LATER = "2026-12-15T12:11:00.000Z"
EXPIRY = "2026-12-15T12:10:00.000Z"
NEXT_EXPIRY = "2026-12-15T12:21:00.000Z"


def acquire(db, run_id, owner, acquired, expires):
    db.execute("BEGIN")
    row = db.execute(
        """UPDATE vault_reconciliation_control
           SET generation_counter=generation_counter+1,
               active_run_id=?, active_generation=generation_counter+1,
               lease_owner=?, lease_acquired_at=?, lease_expires_at=?, updated_at=?
           WHERE singleton_id=1
             AND (active_run_id IS NULL OR lease_expires_at <= ?)""",
        (run_id, owner, acquired, expires, acquired, acquired),
    )
    changed = row.rowcount
    db.execute(
        """UPDATE vault_quota_state SET inventory_status='degraded', updated_at=?
           WHERE singleton_id=1 AND EXISTS (
             SELECT 1 FROM vault_reconciliation_control
             WHERE singleton_id=1 AND active_run_id=? AND lease_owner=?
           )""",
        (acquired, run_id, owner),
    )
    db.commit()
    if changed != 1:
        return None
    lease = db.execute(
        """SELECT active_generation, lease_expires_at FROM vault_reconciliation_control
           WHERE singleton_id=1 AND active_run_id=? AND lease_owner=?""",
        (run_id, owner),
    ).fetchone()
    return lease


def release(db, run_id, generation, at):
    return db.execute(
        """UPDATE vault_reconciliation_control
           SET active_run_id=NULL, active_generation=NULL, lease_owner=NULL,
               lease_acquired_at=NULL, lease_expires_at=NULL,
               last_released_run_id=?, last_released_generation=?, updated_at=?
           WHERE singleton_id=1 AND active_run_id=? AND active_generation=?""",
        (run_id, generation, at, run_id, generation),
    ).rowcount


def main():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    db.executescript((SCHEMA / "0001_devstudio_metadata.sql").read_text(encoding="utf-8"))
    db.executescript((SCHEMA / "0002_operational_guards.sql").read_text(encoding="utf-8"))
    db.execute("INSERT INTO projects(project_id,slug,display_name) VALUES('p1','p1','Test')")
    db.executescript((SCHEMA / "0005_atomic_vault_quota_ledger.sql").read_text(encoding="utf-8"))
    db.executescript((SCHEMA / "0006_staged_vault_inventory_finalization.sql").read_text(encoding="utf-8"))
    db.executescript((SCHEMA / "0007_finalized_inventory_object_insert_guard.sql").read_text(encoding="utf-8"))
    db.executescript((SCHEMA / "0008_vault_reconciliation_lease.sql").read_text(encoding="utf-8"))

    # First owner acquires generation 1 and immediately makes quota admission unavailable.
    first = acquire(db, "run-1", "trusted-reconciler", NOW, EXPIRY)
    assert first == (1, EXPIRY), first
    assert db.execute("SELECT inventory_status FROM vault_quota_state").fetchone()[0] == "degraded"
    assert db.execute("SELECT COUNT(*) FROM audit_events WHERE action='storage.reconciliation.lease_acquired'").fetchone()[0] == 1

    # Concurrent owner cannot take an unexpired lease or advance its generation.
    assert acquire(db, "run-2", "trusted-reconciler", NOW, NEXT_EXPIRY) is None
    assert db.execute("SELECT generation_counter,active_run_id FROM vault_reconciliation_control").fetchone() == (1, "run-1")

    # Expired lease can be recovered, allocating the next generation before provider scan.
    second = acquire(db, "run-2", "trusted-reconciler", LATER, NEXT_EXPIRY)
    assert second == (2, NEXT_EXPIRY), second
    assert db.execute("SELECT generation_counter,active_run_id FROM vault_reconciliation_control").fetchone() == (2, "run-2")
    assert db.execute("SELECT COUNT(*) FROM audit_events WHERE action='storage.reconciliation.lease_recovered'").fetchone()[0] == 1

    # The old run cannot release or overwrite the new owner's lease.
    assert release(db, "run-1", 1, LATER) == 0
    assert db.execute("SELECT active_run_id,active_generation FROM vault_reconciliation_control").fetchone() == ("run-2", 2)

    # The current owner can release exactly its own lease.
    assert release(db, "run-2", 2, LATER) == 1
    assert db.execute("SELECT active_run_id,active_generation FROM vault_reconciliation_control").fetchone() == (None, None)
    assert db.execute("SELECT COUNT(*) FROM audit_events WHERE action='storage.reconciliation.lease_released'").fetchone()[0] == 1

    # Generation cannot be incremented without an active lease or moved backwards.
    try:
        db.execute("UPDATE vault_reconciliation_control SET generation_counter=3 WHERE singleton_id=1")
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("unleased generation increment was accepted")

    # Control state and append-only audit events cannot be deleted or rewritten.
    try:
        db.execute("DELETE FROM vault_reconciliation_control WHERE singleton_id=1")
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("control row deletion was accepted")
    try:
        db.execute("UPDATE audit_events SET action='tampered' WHERE action LIKE 'storage.reconciliation.%'")
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("audit mutation was accepted")

    # Verify the exact SQLite time expression used by the Worker helper.
    # SQLite accepts fractional seconds, not a "milliseconds" date modifier.
    clock_row = db.execute(
        """SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                  strftime('%Y-%m-%dT%H:%M:%fZ','now','+' || (? / 1000.0) || ' seconds')""",
        (30 * 60 * 1000,),
    ).fetchone()
    assert clock_row[0] and clock_row[1] and clock_row[1] > clock_row[0], clock_row

    # Execute the exact acquisition SQL used by the Worker helper with SQLite's clock.
    worker_run = "worker-sql-run"
    owner = "trusted-reconciler"
    ttl_ms = 30 * 60 * 1000
    worker_acquire = db.execute(
        """UPDATE vault_reconciliation_control
           SET generation_counter=generation_counter+1,
               active_run_id=?,active_generation=generation_counter+1,lease_owner=?,
               lease_acquired_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
               lease_expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','+' || (? / 1000.0) || ' seconds'),
               updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE singleton_id=1
             AND (active_run_id IS NULL OR lease_expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now'))
             AND EXISTS (SELECT 1 FROM vault_quota_state WHERE singleton_id=1)""",
        (worker_run, owner, ttl_ms),
    )
    assert worker_acquire.rowcount == 1
    worker_quota = db.execute(
        """UPDATE vault_quota_state SET inventory_status='degraded',
           updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE singleton_id=1 AND EXISTS (
             SELECT 1 FROM vault_reconciliation_control
             WHERE singleton_id=1 AND active_run_id=? AND lease_owner=?)""",
        (worker_run, owner),
    )
    assert worker_quota.rowcount == 1
    worker_lease = db.execute(
        """SELECT active_generation,lease_acquired_at,lease_expires_at
           FROM vault_reconciliation_control WHERE singleton_id=1
             AND active_run_id=? AND lease_owner=?""",
        (worker_run, owner),
    ).fetchone()
    assert worker_lease and worker_lease[2] > worker_lease[1], worker_lease

    db.close()
    print("PASS: lease acquisition allocates generation before scanning")
    print("PASS: Worker lease TTL uses a valid SQLite database-clock expression")
    print("PASS: exact Worker lease acquisition and quota invalidation SQL executes against SQLite")
    print("PASS: acquisition atomically marks quota inventory degraded")
    print("PASS: active lease excludes concurrent reconciler")
    print("PASS: expired lease recovery advances generation and is audited")
    print("PASS: stale run cannot release a newer lease")
    print("PASS: only current run can release its lease")
    print("PASS: lease control and audit history are protected")
    print("DEVSTUDIO_VAULT_RECONCILIATION_LEASE_ACCEPTANCE=PASS")


if __name__ == "__main__":
    main()
