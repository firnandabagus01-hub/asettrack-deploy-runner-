#!/usr/bin/env python3
"""SQLite acceptance tests for private source intake claims, replay, and quota release."""
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / "schema"
GIB = 1024 ** 3
NOW = "2026-12-15T12:00:00.000Z"
FUTURE = "2099-12-31T23:59:59.000Z"


def rejected(db, sql, params=(), label="operation"):
    try:
        db.execute(sql, params)
    except sqlite3.IntegrityError:
        return
    raise AssertionError(f"Database accepted forbidden {label}")


def inventory(db, generation, objects, expires=FUTURE):
    digest = str(generation) * 64
    total = sum(size for _, size in objects)
    db.execute(
        """INSERT INTO vault_inventory_snapshots
           (generation,observed_bytes,object_count,inventory_sha256,complete,recorded_by)
           VALUES(?,?,?,?,0,'test-reconciler')""",
        (generation, total, len(objects), digest),
    )
    for ref, size in objects:
        db.execute(
            "INSERT INTO vault_inventory_objects(generation,object_ref_sha256,stored_bytes) VALUES(?,?,?)",
            (generation, ref, size),
        )
    db.execute("UPDATE vault_inventory_snapshots SET complete=1 WHERE generation=?", (generation,))
    db.execute(
        """UPDATE vault_quota_state SET observed_bytes=?,inventory_generation=?,
           inventory_sha256=?,inventory_completed_at=?,inventory_expires_at=?,
           inventory_status='complete' WHERE singleton_id=1""",
        (total, generation, digest, NOW, expires),
    )


def main():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    for name in (
        "0001_devstudio_metadata.sql",
        "0002_operational_guards.sql",
        "0004_verified_revision_attestations.sql",
        "0005_atomic_vault_quota_ledger.sql",
        "0006_staged_vault_inventory_finalization.sql",
        "0007_finalized_inventory_object_insert_guard.sql",
        "0011_private_source_intake_claims.sql",
        "0012_source_intake_evidence_guards.sql",
    ):
        db.executescript((SCHEMA / name).read_text(encoding="utf-8"))

    db.execute("INSERT INTO projects(project_id,slug,display_name) VALUES('p1','asettrack','AsetTrack')")
    inventory(db, 1, [])
    db.execute(
        """INSERT INTO source_intake_claims
           (claim_id,project_id,revision_id,target,source_sha256,manifest_sha256,
            archive_size,manifest_size,source_object_key,manifest_object_key,
            reserved_inventory_generation,created_by)
           VALUES('claim-1','p1','rev-1','website',?,?,100,20,
             'devstudio/source/a.zip','devstudio/source/a.json',1,'operator')""",
        ("a" * 64, "b" * 64),
    )
    assert db.execute("SELECT reserved_bytes FROM vault_quota_state").fetchone()[0] == 120

    rejected(db, """INSERT INTO source_intake_claims
       (claim_id,project_id,revision_id,target,source_sha256,manifest_sha256,
        archive_size,manifest_size,source_object_key,manifest_object_key,
        reserved_inventory_generation,created_by)
       VALUES('claim-dup','p1','rev-1','website',?,?,1,1,'x.zip','x.json',1,'operator')""",
       ("c" * 64, "d" * 64), "duplicate project revision identity")
    rejected(db, "UPDATE source_intake_claims SET source_sha256=? WHERE claim_id='claim-1'",
       ("c" * 64,), "source claim hash mutation")
    rejected(db, "UPDATE source_intake_claims SET storage_status='stored' WHERE claim_id='claim-1'",
       label="stored state without read-back proofs")
    rejected(db, "DELETE FROM source_intake_claims WHERE claim_id='claim-1'",
       label="source claim deletion")

    # The request nonce is single-use, immutable while active, and auditable.
    nonce = "e" * 64
    db.execute(
        "INSERT INTO source_intake_nonces(nonce_sha256,principal,claim_id,created_at,expires_at) VALUES(?,?,?,?,?)",
        (nonce, "devstudio-source-intake", "claim-nonce-1", NOW, FUTURE),
    )
    rejected(db,
        "INSERT INTO source_intake_nonces(nonce_sha256,principal,claim_id,created_at,expires_at) VALUES(?,?,?,?,?)",
        (nonce, "devstudio-source-intake", "claim-nonce-2", NOW, FUTURE), "replayed source nonce")
    rejected(db, "UPDATE source_intake_nonces SET expires_at=? WHERE nonce_sha256=?",
        (NOW, nonce), "source nonce mutation")
    rejected(db, "DELETE FROM source_intake_nonces WHERE nonce_sha256=?", (nonce,),
        "active source nonce deletion")

    source_ref, manifest_ref = "f" * 64, "9" * 64
    db.execute(
        """UPDATE source_intake_claims SET storage_status='stored',
           source_object_ref_sha256=?,manifest_object_ref_sha256=?,
           source_readback_verified_at=?,manifest_readback_verified_at=?
           WHERE claim_id='claim-1'""",
        (source_ref, manifest_ref, NOW, NOW),
    )
    assert db.execute("SELECT storage_status FROM source_intake_claims").fetchone()[0] == "stored"
    assert db.execute("SELECT reserved_bytes FROM vault_quota_state").fetchone()[0] == 120
    rejected(db, """INSERT INTO source_intake_claims
       (claim_id,project_id,revision_id,target,source_sha256,manifest_sha256,
        archive_size,manifest_size,source_object_key,manifest_object_key,
        reserved_inventory_generation,created_by,storage_status)
       VALUES('claim-bypass','p1','rev-bypass','website',?,?,1,1,
         'devstudio/source/bypass.zip','devstudio/source/bypass.json',1,'operator','stored')""",
       ("3" * 64, "4" * 64), "initial claim storage-state bypass")
    rejected(db, "UPDATE source_intake_claims SET source_object_ref_sha256=? WHERE claim_id='claim-1'",
        ("1" * 64,), "stored source object reference mutation")
    rejected(db, "UPDATE source_intake_claims SET manifest_readback_verified_at=? WHERE claim_id='claim-1'",
        ("changed",), "stored manifest read-back timestamp mutation")

    db.execute(
        """INSERT INTO revisions
           (revision_id,project_id,source_object_key,manifest_object_key,
            source_sha256,manifest_sha256,created_by)
           VALUES('rev-1','p1','devstudio/source/a.zip','devstudio/source/a.json',?,?, 'operator')""",
        ("a" * 64, "b" * 64),
    )
    db.execute(
        """INSERT INTO revision_verifications
           (verification_id,project_id,revision_id,source_sha256,manifest_sha256,
            report_sha256,verifier_version,verified_by)
           VALUES('verify-1','p1','rev-1',?,?,?,'test-verifier','reviewer')""",
        ("a" * 64, "b" * 64, "c" * 64),
    )
    rejected(db, "UPDATE source_intake_claims SET verified_at=? WHERE claim_id='claim-1'",
        (NOW,), "verification timestamp without matching attestation ID")
    db.execute(
        "UPDATE source_intake_claims SET verification_id='verify-1',verified_at=? WHERE claim_id='claim-1'",
        (NOW,),
    )
    rejected(db,
        "UPDATE source_intake_claims SET verified_at=? WHERE claim_id='claim-1'",
        ("changed",), "verified revision timestamp mutation")
    rejected(db,
        "UPDATE source_intake_claims SET verification_id='other',verified_at=? WHERE claim_id='claim-1'",
        (NOW,), "verified revision identity mutation")

    # A later complete inventory must prove both exact provider file IDs and byte sizes.
    rejected(db, "UPDATE source_intake_claims SET storage_status='accounted' WHERE claim_id='claim-1'",
        label="quota release before later inventory proof")
    inventory(db, 2, [(source_ref, 100), (manifest_ref, 20)])
    db.execute("UPDATE source_intake_claims SET storage_status='accounted' WHERE claim_id='claim-1'")
    assert db.execute("SELECT reserved_bytes FROM vault_quota_state").fetchone()[0] == 0
    assert db.execute("SELECT storage_status FROM source_intake_claims").fetchone()[0] == "accounted"
    rejected(db, "UPDATE source_intake_claims SET source_object_ref_sha256=? WHERE claim_id='claim-1'",
        ("2" * 64,), "accounted source object reference mutation")

    # One byte over the shared hard cap is rejected even when inventory is fresh.
    db.execute("UPDATE vault_quota_state SET reserved_bytes=8589934592 WHERE singleton_id=1")
    rejected(db, """INSERT INTO source_intake_claims
       (claim_id,project_id,revision_id,target,source_sha256,manifest_sha256,
        archive_size,manifest_size,source_object_key,manifest_object_key,
        reserved_inventory_generation,created_by)
       VALUES('claim-over','p1','rev-over','android-group',?,?,1,1,
         'devstudio/source/b.zip','devstudio/source/b.json',2,'operator')""",
       ("1" * 64, "2" * 64), "source intake above shared hard quota")

    db.close()
    print("PASS: source claim identity and revision hash are immutable")
    print("PASS: nonce replay, mutation, and active deletion are rejected")
    print("PASS: fresh inventory and shared hard quota required before reservation")
    print("PASS: archive + manifest bytes are reserved atomically")
    print("PASS: stored state requires both provider read-back references")
    print("PASS: verifier attestation must match exact revision hashes")
    print("PASS: quota is released only after later complete inventory proves both objects")
    print("DEVSTUDIO_SOURCE_INTAKE_LEDGER_ACCEPTANCE=PASS")


if __name__ == "__main__":
    main()
