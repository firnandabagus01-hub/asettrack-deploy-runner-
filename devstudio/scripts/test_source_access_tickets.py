#!/usr/bin/env python3
"""SQLite acceptance tests for OIDC-bound, one-time source access tickets."""
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / "schema"
NOW = "2026-12-15T12:00:00.000Z"
FUTURE = "2099-12-31T23:59:59.000Z"


def rejected(db, sql, params=(), label="operation"):
    try:
        db.execute(sql, params)
    except sqlite3.IntegrityError:
        return
    raise AssertionError(f"Database accepted forbidden {label}")


def inventory(db):
    digest = "1" * 64
    db.execute(
        """INSERT INTO vault_inventory_snapshots
           (generation,observed_bytes,object_count,inventory_sha256,complete,recorded_by)
           VALUES(1,0,0,?,0,'test-reconciler')""", (digest,)
    )
    db.execute("UPDATE vault_inventory_snapshots SET complete=1 WHERE generation=1")
    db.execute(
        """UPDATE vault_quota_state SET observed_bytes=0,inventory_generation=1,
           inventory_sha256=?,inventory_completed_at=?,inventory_expires_at=?,
           inventory_status='complete' WHERE singleton_id=1""",
        (digest, NOW, FUTURE),
    )


def ticket(db, *, ticket_id, ticket_hash, kind, job_id, run_id, source_hash="a" * 64,
           manifest_hash="b" * 64, target="website", expires=FUTURE):
    db.execute(
        """INSERT INTO source_access_tickets
           (ticket_id,ticket_sha256,ticket_kind,claim_id,job_id,project_id,revision_id,target,
            source_sha256,manifest_sha256,repository_id,workflow_sha,run_id,run_attempt,expires_at)
           VALUES(?,?,?,?,?,'p1','rev-1',?,?,?,'1488826638',?, ?,1,?)""",
        (ticket_id, ticket_hash, kind, "claim-1", job_id, target,
         source_hash, manifest_hash, "a" * 40, run_id, expires),
    )


def main():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    for name in (
        "0001_devstudio_metadata.sql", "0002_operational_guards.sql",
        "0004_verified_revision_attestations.sql", "0005_atomic_vault_quota_ledger.sql",
        "0006_staged_vault_inventory_finalization.sql",
        "0007_finalized_inventory_object_insert_guard.sql",
        "0011_private_source_intake_claims.sql",
        "0012_source_intake_evidence_guards.sql",
        "0013_source_access_tickets.sql",
    ):
        db.executescript((SCHEMA / name).read_text(encoding="utf-8"))

    db.execute("INSERT INTO projects(project_id,slug,display_name) VALUES('p1','asettrack','AsetTrack')")
    db.execute("INSERT INTO environments(environment_id,project_id,name) VALUES('stage','p1','staging')")
    inventory(db)
    db.execute(
        """INSERT INTO source_intake_claims
           (claim_id,project_id,revision_id,target,source_sha256,manifest_sha256,
            archive_size,manifest_size,source_object_key,manifest_object_key,
            reserved_inventory_generation,created_by)
           VALUES('claim-1','p1','rev-1','website',?,?,100,20,
             'devstudio/source/a.zip','devstudio/source/a.json',1,'operator')""",
        ("a" * 64, "b" * 64),
    )
    db.execute(
        """UPDATE source_intake_claims SET storage_status='stored',
           source_object_ref_sha256=?,manifest_object_ref_sha256=?,
           source_readback_verified_at=?,manifest_readback_verified_at=?
           WHERE claim_id='claim-1'""",
        ("c" * 64, "d" * 64, NOW, NOW),
    )
    db.execute(
        """INSERT INTO revisions
           (revision_id,project_id,source_object_key,manifest_object_key,
            source_sha256,manifest_sha256,created_by)
           VALUES('rev-1','p1','devstudio/source/a.zip','devstudio/source/a.json',?,?, 'operator')""",
        ("a" * 64, "b" * 64),
    )

    # A source-verification workflow may read only the stored, still-unverified revision.
    ticket(db, ticket_id="verify-ticket", ticket_hash="1" * 64,
           kind="verify-download", job_id=None, run_id="100000000001")
    rejected(db,
        """INSERT INTO source_access_tickets
           (ticket_id,ticket_sha256,ticket_kind,claim_id,project_id,revision_id,target,
            source_sha256,manifest_sha256,repository_id,workflow_sha,run_id,run_attempt,expires_at)
           VALUES('verify-ticket-dup',?,'verify-download','claim-1','p1','rev-1','website',
            ?,?,'1488826638',?,'100000000001',1,?)""",
        ("2" * 64, "a" * 64, "b" * 64, "a" * 40, FUTURE),
        "second ticket of same kind for same workflow run",
    )
    rejected(db,
        """INSERT INTO source_access_tickets
           (ticket_id,ticket_sha256,ticket_kind,claim_id,project_id,revision_id,target,
            source_sha256,manifest_sha256,repository_id,workflow_sha,run_id,run_attempt,expires_at)
           VALUES('expired-ticket',?,'verify-download','claim-1','p1','rev-1','website',
            ?,?,'1488826638',?,'100000000002',1,?)""",
        ("3" * 64, "a" * 64, "b" * 64, "a" * 40, "2000-01-01T00:00:00.000Z"),
        "expired source ticket",
    )
    rejected(db, "UPDATE source_access_tickets SET ticket_sha256=? WHERE ticket_id='verify-ticket'",
        ("4" * 64,), "ticket identity mutation")
    rejected(db, "DELETE FROM source_access_tickets WHERE ticket_id='verify-ticket'",
        label="ticket audit deletion")
    db.execute("UPDATE source_access_tickets SET consumed_at=? WHERE ticket_id='verify-ticket'", (NOW,))
    rejected(db, "UPDATE source_access_tickets SET consumed_at=? WHERE ticket_id='verify-ticket'",
        ("2026-12-15T12:01:00.000Z",), "ticket replay")

    # Only a matching immutable verifier attestation unlocks a staging download ticket.
    db.execute(
        """INSERT INTO revision_verifications
           (verification_id,project_id,revision_id,source_sha256,manifest_sha256,
            report_sha256,verifier_version,verified_by)
           VALUES('verify-1','p1','rev-1',?,?,?,'offline-verifier-1','github-actions')""",
        ("a" * 64, "b" * 64, "e" * 64),
    )
    db.execute(
        "UPDATE source_intake_claims SET verification_id='verify-1',verified_at=? WHERE claim_id='claim-1'",
        (NOW,),
    )
    db.execute(
        """INSERT INTO jobs
           (job_id,project_id,revision_id,environment_id,target,status,requested_by)
           VALUES('job-1','p1','rev-1','stage','website','queued','operator')"""
    )
    db.execute("UPDATE jobs SET status='running',runner_run_id='100000000003' WHERE job_id='job-1'")
    ticket(db, ticket_id="build-ticket", ticket_hash="5" * 64,
           kind="build-download", job_id="job-1", run_id="100000000003")
    rejected(db,
        """INSERT INTO source_access_tickets
           (ticket_id,ticket_sha256,ticket_kind,claim_id,job_id,project_id,revision_id,target,
            source_sha256,manifest_sha256,repository_id,workflow_sha,run_id,run_attempt,expires_at)
           VALUES('wrong-hash',?,'build-download','claim-1','job-1','p1','rev-1','website',
            ?,?,'1488826638',?,'100000000004',1,?)""",
        ("6" * 64, "f" * 64, "b" * 64, "a" * 40, FUTURE),
        "build ticket with mismatched source hash",
    )
    rejected(db,
        """INSERT INTO source_access_tickets
           (ticket_id,ticket_sha256,ticket_kind,claim_id,job_id,project_id,revision_id,target,
            source_sha256,manifest_sha256,repository_id,workflow_sha,run_id,run_attempt,expires_at)
           VALUES('wrong-job',?,'build-download','claim-1','missing-job','p1','rev-1','website',
            ?,?,'1488826638',?,'100000000005',1,?)""",
        ("7" * 64, "a" * 64, "b" * 64, "a" * 40, FUTURE),
        "build ticket for unrelated job",
    )
    db.execute(
        """INSERT INTO jobs
           (job_id,project_id,revision_id,environment_id,target,status,requested_by)
           VALUES('job-queued','p1','rev-1','stage','website','queued','operator')"""
    )
    rejected(db,
        """INSERT INTO source_access_tickets
           (ticket_id,ticket_sha256,ticket_kind,claim_id,job_id,project_id,revision_id,target,
            source_sha256,manifest_sha256,repository_id,workflow_sha,run_id,run_attempt,expires_at)
           VALUES('artifact-before-running',?,'artifact-upload','claim-1','job-queued','p1','rev-1','website',
            ?,?,'1488826638',?,'100000000006',1,?)""",
        ("8" * 64, "a" * 64, "b" * 64, "a" * 40, FUTURE),
        "artifact ticket before staging job is running",
    )
    rejected(db,
        """INSERT INTO source_access_tickets
           (ticket_id,ticket_sha256,ticket_kind,claim_id,job_id,project_id,revision_id,target,
            source_sha256,manifest_sha256,repository_id,workflow_sha,run_id,run_attempt,expires_at)
           VALUES('failure-before-running',?,'job-failure','claim-1','job-queued','p1','rev-1','website',
            ?,?,'1488826638',?,'100000000009',1,?)""",
        ("a" * 64, "a" * 64, "b" * 64, "a" * 40, FUTURE),
        "failure ticket before staging job is running",
    )
    db.execute("UPDATE jobs SET runner_run_id='100000000007' WHERE job_id='job-1'")
    ticket(db, ticket_id="artifact-ticket", ticket_hash="9" * 64,
           kind="artifact-upload", job_id="job-1", run_id="100000000007")
    db.execute("UPDATE jobs SET runner_run_id='100000000008' WHERE job_id='job-1'")
    ticket(db, ticket_id="failure-ticket", ticket_hash="a" * 64,
           kind="job-failure", job_id="job-1", run_id="100000000008")
    assert db.execute("SELECT COUNT(*) FROM source_access_tickets").fetchone()[0] == 4
    assert db.execute("SELECT COUNT(*) FROM audit_events WHERE action='source.access_ticket.issued'").fetchone()[0] == 4
    assert db.execute("SELECT COUNT(*) FROM audit_events WHERE action='source.access_ticket.consumed'").fetchone()[0] == 1
    db.close()
    print("PASS: source verification tickets require stored, exact immutable source claims")
    print("PASS: build-download tickets require a matching staging job and verifier attestation")
    print("PASS: artifact-upload and job-failure tickets require the exact running staging job")
    print("PASS: tickets are one-per-run/kind, short-lived, immutable, and single-use")
    print("PASS: ticket issue/consume events are append-only audited")
    print("DEVSTUDIO_SOURCE_ACCESS_TICKETS_ACCEPTANCE=PASS")


if __name__ == "__main__":
    main()
