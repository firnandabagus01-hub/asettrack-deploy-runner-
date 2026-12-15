#!/usr/bin/env python3
"""Execute the lease-guarded inventory writer SQL against SQLite + candidate D1 triggers."""
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / "schema"


def iso_now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def acquire(db, run_id, owner):
    acquired = iso_now()
    expires = (datetime.now(timezone.utc) + timedelta(minutes=30)).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    result = db.execute(
        """UPDATE vault_reconciliation_control
           SET generation_counter=generation_counter+1,
               active_run_id=?,active_generation=generation_counter+1,
               lease_owner=?,lease_acquired_at=?,lease_expires_at=?,updated_at=?
           WHERE singleton_id=1 AND (active_run_id IS NULL OR lease_expires_at <= ?)""",
        (run_id, owner, acquired, expires, acquired, acquired),
    )
    assert result.rowcount == 1, "lease acquisition failed"
    db.execute(
        """UPDATE vault_quota_state SET inventory_status='degraded',updated_at=?
           WHERE singleton_id=1 AND EXISTS (
             SELECT 1 FROM vault_reconciliation_control
             WHERE singleton_id=1 AND active_run_id=? AND lease_owner=?
           )""",
        (acquired, run_id, owner),
    )
    row = db.execute(
        "SELECT active_generation,lease_expires_at FROM vault_reconciliation_control WHERE singleton_id=1"
    ).fetchone()
    db.commit()
    return {"run_id": run_id, "generation": row[0], "owner": owner, "expires_at": row[1]}


def writer_lease_predicate():
    return """EXISTS (
      SELECT 1 FROM vault_reconciliation_control WHERE singleton_id=1
      AND active_run_id=? AND active_generation=? AND lease_owner=?
      AND lease_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
    )"""


def main():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    db.executescript((SCHEMA / "0001_devstudio_metadata.sql").read_text(encoding="utf-8"))
    db.executescript((SCHEMA / "0002_operational_guards.sql").read_text(encoding="utf-8"))
    db.execute("INSERT INTO projects(project_id,slug,display_name) VALUES('vault-sql-test','vault-sql-test','Vault SQL test')")
    for name in (
        "0005_atomic_vault_quota_ledger.sql",
        "0006_staged_vault_inventory_finalization.sql",
        "0007_finalized_inventory_object_insert_guard.sql",
        "0008_vault_reconciliation_lease.sql",
    ):
        db.executescript((SCHEMA / name).read_text(encoding="utf-8"))

    owner = "trusted-reconciler"
    lease = acquire(db, "sql-run-1", owner)
    assert db.execute("SELECT inventory_status FROM vault_quota_state").fetchone()[0] == "degraded"

    objects = [
        {"ref": "1" * 64, "bytes": 5},
        {"ref": "2" * 64, "bytes": 8},
    ]
    canonical = json.dumps(sorted(objects, key=lambda x: x["ref"]), separators=(",", ":"))
    inventory_hash = hashlib.sha256(canonical.encode()).hexdigest()
    total = sum(item["bytes"] for item in objects)
    predicate = writer_lease_predicate()
    lease_args = (lease["run_id"], lease["generation"], lease["owner"])

    snapshot = db.execute(
        """INSERT INTO vault_inventory_snapshots
           (generation,observed_bytes,object_count,inventory_sha256,complete,recorded_by)
           SELECT ?,?,?,?,0,? WHERE """ + predicate,
        (lease["generation"], total, len(objects), inventory_hash, owner, *lease_args),
    )
    assert snapshot.rowcount == 1, "snapshot insert was not lease-authorized"

    for item in objects:
        result = db.execute(
            """INSERT INTO vault_inventory_objects(generation,object_ref_sha256,stored_bytes)
               SELECT ?,?,? WHERE """ + predicate,
            (lease["generation"], item["ref"], item["bytes"], *lease_args),
        )
        assert result.rowcount == 1, "object insert was not lease-authorized"

    finalized = db.execute(
        "UPDATE vault_inventory_snapshots SET complete=1 WHERE generation=? AND complete=0 AND " + predicate,
        (lease["generation"], *lease_args),
    )
    assert finalized.rowcount == 1, "snapshot did not finalize"

    published = db.execute(
        """UPDATE vault_quota_state SET observed_bytes=?,inventory_generation=?,inventory_sha256=?,
           inventory_completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
           inventory_expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','+' || (? / 1000.0) || ' seconds'),
           inventory_status='complete'
           WHERE singleton_id=1 AND (inventory_generation IS NULL OR inventory_generation < ?) AND """ + predicate,
        (total, lease["generation"], inventory_hash, 30 * 60 * 1000, lease["generation"], *lease_args),
    )
    assert published.rowcount == 1, "quota publication was not lease-authorized"
    state = db.execute(
        "SELECT inventory_status,observed_bytes,inventory_generation,inventory_completed_at,inventory_expires_at FROM vault_quota_state"
    ).fetchone()
    assert state[:3] == ("complete", total, lease["generation"]), state
    assert state[4] > state[3], state

    # Release exact lease, then acquire a newer generation.
    released = db.execute(
        """UPDATE vault_reconciliation_control SET active_run_id=NULL,active_generation=NULL,
           lease_owner=NULL,lease_acquired_at=NULL,lease_expires_at=NULL,
           last_released_run_id=?,last_released_generation=?,updated_at=?
           WHERE singleton_id=1 AND active_run_id=? AND active_generation=? AND lease_owner=?""",
        (lease["run_id"], lease["generation"], iso_now(),
         lease["run_id"], lease["generation"], lease["owner"]),
    )
    assert released.rowcount == 1
    newer = acquire(db, "sql-run-2", owner)

    # A stale run cannot insert or publish using its former generation.
    stale_insert = db.execute(
        """INSERT INTO vault_inventory_snapshots
           (generation,observed_bytes,object_count,inventory_sha256,complete,recorded_by)
           SELECT ?,0,0,?,0,? WHERE """ + predicate,
        (lease["generation"], "0" * 64, owner, *lease_args),
    )
    assert stale_insert.rowcount == 0, "stale run inserted a snapshot"
    assert newer["generation"] > lease["generation"]
    assert db.execute("SELECT inventory_status FROM vault_quota_state").fetchone()[0] == "degraded"

    db.commit()
    db.close()
    print("PASS: writer snapshot and object INSERT...SELECT statements require current lease")
    print("PASS: exact staged inventory finalizes and quota state publishes under current lease")
    print("PASS: active lease sets quota admission to degraded")
    print("PASS: stale run cannot insert a snapshot after a newer generation acquires lease")
    print("DEVSTUDIO_VAULT_INVENTORY_WRITER_SQL_ACCEPTANCE=PASS")


if __name__ == "__main__":
    main()
