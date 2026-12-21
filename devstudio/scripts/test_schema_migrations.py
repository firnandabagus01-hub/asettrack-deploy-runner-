#!/usr/bin/env python3
"""Runtime acceptance tests for DevStudio D1 metadata migrations (SQLite-compatible)."""
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
SCHEMA_DIR = ROOT / "schema"


def rejected(db, statement, params=(), label="operation"):
    try:
        db.execute(statement, params)
    except sqlite3.IntegrityError:
        return
    raise AssertionError(f"Database accepted forbidden {label}")


def main():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON")
    migrations = sorted(SCHEMA_DIR.glob("*.sql"))
    if not migrations:
        raise AssertionError("No D1 migrations found")
    for migration in migrations:
        db.executescript(migration.read_text(encoding="utf-8"))

    for project_id in ("p1", "p2"):
        db.execute(
            "INSERT INTO projects(project_id,slug,display_name) VALUES(?,?,?)",
            (project_id, project_id, project_id),
        )
    environments = (
        ("dev", "p1", "development"),
        ("stage", "p1", "staging"),
        ("prod", "p1", "production"),
        ("other-stage", "p2", "staging"),
        ("other-prod", "p2", "production"),
    )
    for environment_id, project_id, name in environments:
        db.execute(
            "INSERT INTO environments(environment_id,project_id,name) VALUES(?,?,?)",
            (environment_id, project_id, name),
        )
    for revision_id, project_id in (("r1", "p1"), ("r2", "p2")):
        db.execute(
            """INSERT INTO revisions
               (revision_id,project_id,source_object_key,manifest_object_key,
                source_sha256,manifest_sha256,created_by)
               VALUES(?,?,?,?,?,?,?)""",
            (revision_id, project_id, project_id + "/source", project_id + "/manifest",
             "a" * 64, "b" * 64, "validator"),
        )

    # A revision is build-eligible only with an immutable attestation matching both hashes.
    db.execute(
        """INSERT INTO revision_verifications
           (verification_id,project_id,revision_id,source_sha256,manifest_sha256,
            report_sha256,verifier_version,verified_by)
           VALUES(?,?,?,?,?,?,?,?)""",
        ("verify-r1", "p1", "r1", "a" * 64, "b" * 64, "c" * 64, "manifest-verifier-1", "verifier"),
    )
    rejected(
        db,
        """INSERT INTO revision_verifications
           (verification_id,project_id,revision_id,source_sha256,manifest_sha256,
            report_sha256,verifier_version,verified_by)
           VALUES(?,?,?,?,?,?,?,?)""",
        ("verify-bad", "p1", "r1", "d" * 64, "b" * 64, "e" * 64, "manifest-verifier-1", "verifier"),
        "verification attestation with mismatched source hash",
    )
    rejected(
        db,
        "UPDATE revision_verifications SET report_sha256=? WHERE verification_id='verify-r1'",
        ("d" * 64,),
        "verification attestation mutation",
    )
    rejected(
        db,
        "DELETE FROM revision_verifications WHERE verification_id='verify-r1'",
        label="verification attestation deletion",
    )
    assert db.execute(
        """SELECT COUNT(*) FROM revisions r JOIN revision_verifications v
           ON v.project_id=r.project_id AND v.revision_id=r.revision_id
           AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256
           WHERE r.revision_id='r1'"""
    ).fetchone()[0] == 1
    assert db.execute(
        """SELECT COUNT(*) FROM revisions r JOIN revision_verifications v
           ON v.project_id=r.project_id AND v.revision_id=r.revision_id
           AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256
           WHERE r.revision_id='r2'"""
    ).fetchone()[0] == 0

    # B2 source-vault registration is immutable but deliberately not a build attestation.
    db.execute(
        """INSERT INTO source_vault_registrations
           (registration_id,project_id,revision_id,container_object_key,container_sha256,container_bytes,
            archive_sha256,archive_bytes,archive_entries,manifest_object_key,manifest_sha256,
            validation_level,registered_by)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        ("source-r2", "p2", "r2", "p2/source", "c" * 64, 1024,
         "a" * 64, 2048, 205, "p2/manifest", "b" * 64,
         "archive_safety_required_paths", "admin-1"),
    )
    rejected(
        db,
        "UPDATE source_vault_registrations SET container_sha256=? WHERE registration_id='source-r2'",
        ("d" * 64,),
        "B2 source registration mutation",
    )
    rejected(
        db,
        "DELETE FROM source_vault_registrations WHERE registration_id='source-r2'",
        label="B2 source registration deletion",
    )
    assert db.execute(
        """SELECT COUNT(*) FROM revisions r JOIN source_vault_registrations s
           ON s.project_id=r.project_id AND s.revision_id=r.revision_id
           AND s.archive_sha256=r.source_sha256 AND s.manifest_sha256=r.manifest_sha256
           WHERE r.revision_id='r2'"""
    ).fetchone()[0] == 1
    assert db.execute(
        "SELECT COUNT(*) FROM revision_verifications WHERE revision_id='r2'"
    ).fetchone()[0] == 0

    # B2-native runner tickets bind the encrypted container, decrypted archive,
    # manifest, target project, and exact staging workflow identity.
    for project_id, slug, revision_id, target in (
        ("p3", "asettrack-android", "b2-android", "android-group"),
        ("p4", "asettrack-website", "b2-website", "website"),
    ):
        db.execute(
            "INSERT INTO projects(project_id,slug,display_name) VALUES(?,?,?)",
            (project_id, slug, slug),
        )
        db.execute(
            """INSERT INTO revisions
               (revision_id,project_id,source_object_key,manifest_object_key,
                source_sha256,manifest_sha256,created_by)
               VALUES(?,?,?,?,?,?,?)""",
            (revision_id, project_id, "devstudio/source/bundle.enc",
             "devstudio/workspace/manifests/" + revision_id + ".json",
             "a" * 64, "b" * 64, "owner"),
        )
        db.execute(
            """INSERT INTO source_vault_registrations
               (registration_id,project_id,revision_id,container_object_key,container_sha256,
                container_bytes,archive_sha256,archive_bytes,archive_entries,
                manifest_object_key,manifest_sha256,validation_level,registered_by)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            ("registration-" + revision_id, project_id, revision_id,
             "devstudio/source/bundle.enc", "c" * 64, 1024, "a" * 64, 2048, 205,
             "devstudio/workspace/manifests/" + revision_id + ".json", "b" * 64,
             "archive_safety_required_paths", "owner"),
        )
        db.execute(
            """INSERT INTO source_revision_access_tickets
               (ticket_id,ticket_sha256,ticket_kind,registration_id,project_id,revision_id,target,
                container_object_key,container_sha256,container_bytes,source_sha256,archive_bytes,
                manifest_object_key,manifest_sha256,repository_id,owner_id,workflow_sha,
                workflow_ref,environment,run_id,run_attempt,expires_at)
               VALUES(?,?,'verify-download',?,?,?,?,?,?,?,?,?,?,?,?,?,?,'refs/heads/main','staging',?,1,'2099-12-31T23:59:59.000Z')""",
            ("ticket-" + revision_id, "d" * 63 + ("1" if target == "android-group" else "2"), "registration-" + revision_id,
             project_id, revision_id, target, "devstudio/source/bundle.enc", "c" * 64,
             1024, "a" * 64, 2048, "devstudio/workspace/manifests/" + revision_id + ".json",
             "b" * 64, "1488826638", "352497178", "e" * 40,
             "100000000001" if target == "android-group" else "100000000002"),
        )
        rejected(
            db,
            """INSERT INTO source_revision_access_tickets
               (ticket_id,ticket_sha256,ticket_kind,registration_id,project_id,revision_id,target,
                container_object_key,container_sha256,container_bytes,source_sha256,archive_bytes,
                manifest_object_key,manifest_sha256,repository_id,owner_id,workflow_sha,
                workflow_ref,environment,run_id,run_attempt,expires_at)
               VALUES(?,?,'verify-download',?,?,?,?,?,?,?,?,?,?,?,?,?,?,'refs/heads/main','staging',?,1,'2099-12-31T23:59:59.000Z')""",
            ("bad-ticket-" + revision_id, "f" * 64, "registration-" + revision_id,
             project_id, revision_id, target, "devstudio/source/other.enc", "c" * 64,
             1024, "a" * 64, 2048, "devstudio/workspace/manifests/" + revision_id + ".json",
             "b" * 64, "1488826638", "352497178", "e" * 40,
             "100000000003" if target == "android-group" else "100000000004"),
            "B2 ticket with a mismatched encrypted container object key",
        )
        db.execute(
            "UPDATE source_revision_access_tickets SET consumed_at='2026-12-19T00:00:00.000Z' WHERE ticket_id=?",
            ("ticket-" + revision_id,),
        )
        rejected(
            db,
            "UPDATE source_revision_access_tickets SET consumed_at='2026-12-19T00:01:00.000Z' WHERE ticket_id=?",
            ("ticket-" + revision_id,),
            "B2 verification ticket replay",
        )
        rejected(
            db,
            "UPDATE source_revision_access_tickets SET workflow_ref='refs/heads/other' WHERE ticket_id=?",
            ("ticket-" + revision_id,),
            "B2 ticket workflow identity mutation",
        )
        rejected(
            db,
            "DELETE FROM source_revision_access_tickets WHERE ticket_id=?",
            ("ticket-" + revision_id,),
            "B2 ticket audit deletion",
        )
    assert db.execute(
        "SELECT COUNT(*) FROM audit_events WHERE action='source.b2_revision_ticket.issued'"
    ).fetchone()[0] == 2
    assert db.execute(
        "SELECT COUNT(*) FROM audit_events WHERE action='source.b2_revision_ticket.consumed'"
    ).fetchone()[0] == 2

    # A separate ticket ledger permits read-only dependency inspection only after exact Android attestation.
    db.execute(
        """INSERT INTO revision_verifications
           (verification_id,project_id,revision_id,source_sha256,manifest_sha256,
            report_sha256,verifier_version,verified_by)
           VALUES(?,?,?,?,?,?,?,?)""",
        ("verify-b2-android", "p3", "b2-android", "a" * 64, "b" * 64,
         "f" * 64, "1.0.0", "github-actions"),
    )
    db.execute(
        """INSERT INTO android_dependency_preflight_tickets
           (ticket_id,ticket_sha256,registration_id,project_id,revision_id,target,
            container_object_key,container_sha256,container_bytes,source_sha256,archive_bytes,
            manifest_object_key,manifest_sha256,repository_id,owner_id,workflow_sha,
            workflow_ref,environment,run_id,run_attempt,expires_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'refs/heads/main','staging',?,1,
            '2099-12-31T23:59:59.000Z')""",
        ("android-preflight-ticket", "9" * 64, "registration-b2-android", "p3",
         "b2-android", "android-group", "devstudio/source/bundle.enc", "c" * 64,
         1024, "a" * 64, 2048, "devstudio/workspace/manifests/b2-android.json",
         "b" * 64, "1488826638", "352497178", "e" * 40, "100000000099"),
    )
    db.execute(
        """INSERT INTO revisions
           (revision_id,project_id,source_object_key,manifest_object_key,source_sha256,manifest_sha256,created_by)
           VALUES(?,?,?,?,?,?,?)""",
        ("b2-android-unverified", "p3", "devstudio/source/unverified.enc",
         "devstudio/workspace/manifests/unverified.json", "d" * 64, "e" * 64, "owner"),
    )
    db.execute(
        """INSERT INTO source_vault_registrations
           (registration_id,project_id,revision_id,container_object_key,container_sha256,
            container_bytes,archive_sha256,archive_bytes,archive_entries,
            manifest_object_key,manifest_sha256,validation_level,registered_by)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        ("registration-b2-android-unverified", "p3", "b2-android-unverified",
         "devstudio/source/unverified.enc", "f" * 64, 1024, "d" * 64, 2048, 205,
         "devstudio/workspace/manifests/unverified.json", "e" * 64,
         "archive_safety_required_paths", "owner"),
    )
    rejected(
        db,
        """INSERT INTO android_dependency_preflight_tickets
           (ticket_id,ticket_sha256,registration_id,project_id,revision_id,target,
            container_object_key,container_sha256,container_bytes,source_sha256,archive_bytes,
            manifest_object_key,manifest_sha256,repository_id,owner_id,workflow_sha,
            workflow_ref,environment,run_id,run_attempt,expires_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'refs/heads/main','staging',?,1,
            '2099-12-31T23:59:59.000Z')""",
        ("android-preflight-unverified", "8" * 64, "registration-b2-android-unverified", "p3",
         "b2-android-unverified", "android-group", "devstudio/source/unverified.enc", "f" * 64,
         1024, "d" * 64, 2048, "devstudio/workspace/manifests/unverified.json",
         "e" * 64, "1488826638", "352497178", "e" * 40, "100000000098"),
        "Android preflight ticket for an unattested revision",
    )
    rejected(
        db,
        """INSERT INTO android_dependency_preflight_tickets
           (ticket_id,ticket_sha256,registration_id,project_id,revision_id,target,
            container_object_key,container_sha256,container_bytes,source_sha256,archive_bytes,
            manifest_object_key,manifest_sha256,repository_id,owner_id,workflow_sha,
            workflow_ref,environment,run_id,run_attempt,expires_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'refs/heads/main','staging',?,1,
            '2099-12-31T23:59:59.000Z')""",
        ("android-preflight-duplicate", "7" * 64, "registration-b2-android", "p3",
         "b2-android", "android-group", "devstudio/source/bundle.enc", "c" * 64,
         1024, "a" * 64, 2048, "devstudio/workspace/manifests/b2-android.json",
         "b" * 64, "1488826638", "352497178", "e" * 40, "100000000099"),
        "duplicate Android preflight ticket for one workflow run",
    )
    db.execute(
        "UPDATE android_dependency_preflight_tickets SET consumed_at='2026-12-20T00:00:00.000Z' WHERE ticket_id='android-preflight-ticket'"
    )
    rejected(
        db,
        "UPDATE android_dependency_preflight_tickets SET consumed_at='2026-12-20T00:01:00.000Z' WHERE ticket_id='android-preflight-ticket'",
        label="Android preflight ticket replay",
    )
    rejected(
        db,
        "UPDATE android_dependency_preflight_tickets SET revision_id='other' WHERE ticket_id='android-preflight-ticket'",
        label="Android preflight ticket identity mutation",
    )
    rejected(
        db,
        "DELETE FROM android_dependency_preflight_tickets WHERE ticket_id='android-preflight-ticket'",
        label="Android preflight ticket audit deletion",
    )
    assert db.execute(
        "SELECT COUNT(*) FROM audit_events WHERE action='source.android_dependency_preflight_ticket.issued'"
    ).fetchone()[0] == 1
    assert db.execute(
        "SELECT COUNT(*) FROM audit_events WHERE action='source.android_dependency_preflight_ticket.consumed'"
    ).fetchone()[0] == 1

    # An approved immutable patch creates a separate delta revision, never a build attestation.
    db.execute(
        """INSERT INTO code_change_requests
           (change_id,project_id,base_revision_id,patch_object_key,patch_sha256,diff_sha256,status,
            requested_by,reviewed_by,review_reason,submitted_at,reviewed_at)
           VALUES(?,?,?,?,?,?,'approved',?,?,?,?,?)""",
        ("change-r2", "p2", "r2", "p2/patch", "e" * 64, "f" * 64,
         "requester-1", "reviewer-1", "Reviewed and approved.", "2026-12-17T10:00:00Z",
         "2026-12-17T10:01:00Z"),
    )
    db.execute(
        """INSERT INTO revisions
           (revision_id,project_id,source_object_key,manifest_object_key,source_sha256,manifest_sha256,created_by)
           VALUES(?,?,?,?,?,?,?)""",
        ("delta-r2", "p2", "p2/patch", "p2/manifest-delta", "e" * 64, "d" * 64, "reviewer-1"),
    )
    db.execute(
        """INSERT INTO source_revision_deltas
           (delta_id,project_id,revision_id,base_revision_id,change_id,patch_object_key,patch_sha256,
            manifest_object_key,manifest_sha256,file_count,created_by)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
        ("delta-1", "p2", "delta-r2", "r2", "change-r2", "p2/patch", "e" * 64,
         "p2/manifest-delta", "d" * 64, 1, "reviewer-1"),
    )
    rejected(
        db,
        "UPDATE source_revision_deltas SET patch_sha256=? WHERE delta_id='delta-1'",
        ("1" * 64,),
        "B2 source delta mutation",
    )
    rejected(
        db,
        "DELETE FROM source_revision_deltas WHERE delta_id='delta-1'",
        label="B2 source delta deletion",
    )
    assert db.execute(
        "SELECT COUNT(*) FROM revision_verifications WHERE revision_id='delta-r2'"
    ).fetchone()[0] == 0

    # Membership role values are constrained and scoped to a project.
    db.execute(
        "INSERT INTO project_memberships(project_id,user_id,role,granted_by) VALUES(?,?,?,?)",
        ("p1", "operator-1", "operator", "admin-1"),
    )
    rejected(
        db,
        "INSERT INTO project_memberships(project_id,user_id,role,granted_by) VALUES(?,?,?,?)",
        ("p1", "bad-user", "root", "admin-1"),
        "unsupported project role",
    )
    rejected(
        db,
        "INSERT INTO jobs(job_id,project_id,revision_id,environment_id,target,requested_by) VALUES(?,?,?,?,?,?)",
        ("cross-project", "p1", "r2", "dev", "website", "operator-1"),
        "cross-project job reference",
    )

    # A production request is anchored to a successful staging run for the exact revision/hash.
    for job_id, environment_id in (("stage-job", "stage"), ("dev-job", "dev")):
        db.execute(
            """INSERT INTO jobs
               (job_id,project_id,revision_id,environment_id,target,status,requested_by)
               VALUES(?,?,?,?,?,?,?)""",
            (job_id, "p1", "r1", environment_id, "website", "succeeded", "operator-1"),
        )
    db.execute(
        """INSERT INTO production_requests
           (production_request_id,project_id,environment_id,revision_id,staging_job_id,
            manifest_sha256,requested_by)
           VALUES(?,?,?,?,?,?,?)""",
        ("prod-request", "p1", "prod", "r1", "stage-job", "b" * 64, "requester"),
    )
    rejected(
        db,
        """UPDATE production_requests
           SET status='approved',approved_by='requester',approved_at='now'
           WHERE production_request_id='prod-request'""",
        label="self-approved production request",
    )
    db.execute(
        """UPDATE production_requests
           SET status='approved',approved_by='independent-reviewer',approved_at='now'
           WHERE production_request_id='prod-request'"""
    )
    rejected(
        db,
        """UPDATE production_requests SET approved_by='different-user'
           WHERE production_request_id='prod-request'""",
        label="mutation of recorded production approval",
    )
    db.execute(
        """INSERT INTO jobs
           (job_id,project_id,revision_id,environment_id,target,requested_by,production_request_id)
           VALUES(?,?,?,?,?,?,?)""",
        ("prod-job", "p1", "r1", "prod", "website", "operator-1", "prod-request"),
    )
    rejected(
        db,
        """INSERT INTO jobs
           (job_id,project_id,revision_id,environment_id,target,requested_by)
           VALUES(?,?,?,?,?,?)""",
        ("unapproved-prod-job", "p1", "r1", "prod", "website", "operator-1"),
        "production job without approval",
    )
    rejected(
        db,
        """INSERT INTO production_requests
           (production_request_id,project_id,environment_id,revision_id,staging_job_id,
            manifest_sha256,requested_by)
           VALUES(?,?,?,?,?,?,?)""",
        ("bad-stage", "p1", "prod", "r1", "dev-job", "b" * 64, "requester"),
        "production request without staging run",
    )
    rejected(
        db,
        """INSERT INTO production_requests
           (production_request_id,project_id,environment_id,revision_id,staging_job_id,
            manifest_sha256,requested_by)
           VALUES(?,?,?,?,?,?,?)""",
        ("bad-hash", "p1", "prod", "r1", "stage-job", "c" * 64, "requester"),
        "production request with mismatched manifest",
    )
    rejected(
        db,
        """INSERT INTO production_requests
           (production_request_id,project_id,environment_id,revision_id,staging_job_id,
            manifest_sha256,requested_by)
           VALUES(?,?,?,?,?,?,?)""",
        ("cross-project-prod", "p2", "other-prod", "r2", "stage-job", "b" * 64, "requester"),
        "cross-project staging reference",
    )

    # Restore requests use an immutable new destination and independent reviewer.
    db.execute(
        """INSERT INTO restore_requests
           (restore_request_id,project_id,revision_id,manifest_sha256,destination_id,requested_by)
           VALUES(?,?,?,?,?,?)""",
        ("restore-1", "p1", "r1", "b" * 64, "new-empty-destination", "requester"),
    )
    rejected(
        db,
        """UPDATE restore_requests
           SET status='approved',reviewed_by='requester',reviewed_at='now'
           WHERE restore_request_id='restore-1'""",
        label="self-reviewed restore",
    )
    db.execute(
        """UPDATE restore_requests
           SET status='approved',reviewed_by='independent-reviewer',
               review_reason='manifest verified',reviewed_at='now'
           WHERE restore_request_id='restore-1'"""
    )
    rejected(
        db,
        "UPDATE restore_requests SET destination_id='existing-source' WHERE restore_request_id='restore-1'",
        label="restore destination mutation",
    )
    rejected(
        db,
        """UPDATE restore_requests SET status='completed'
           WHERE restore_request_id='restore-1'""",
        label="restore completion without timestamp",
    )
    db.execute(
        """UPDATE restore_requests SET status='completed',finished_at='2026-12-15T00:00:00Z'
           WHERE restore_request_id='restore-1'"""
    )

    # Revisions and job identity are immutable; job states follow the allowed transition graph.
    rejected(
        db,
        "UPDATE revisions SET manifest_sha256=? WHERE revision_id='r1'",
        ("c" * 64,),
        "revision mutation",
    )
    rejected(
        db,
        "UPDATE jobs SET revision_id='r2' WHERE job_id='prod-job'",
        label="job revision mutation",
    )
    rejected(
        db,
        "UPDATE jobs SET status='succeeded' WHERE job_id='prod-job'",
        label="queued-to-succeeded transition",
    )
    db.execute("UPDATE jobs SET status='running' WHERE job_id='prod-job'")
    db.execute(
        "UPDATE jobs SET status='succeeded',finished_at='2026-12-15T00:00:00Z' WHERE job_id='prod-job'"
    )

    # Build targets are fixed to Website and Android Group at the database layer.
    db.execute(
        """INSERT INTO jobs
           (job_id,project_id,revision_id,environment_id,target,requested_by)
           VALUES(?,?,?,?,?,?)""",
        ("android-group-job", "p1", "r1", "stage", "android-group", "operator-1"),
    )
    rejected(
        db,
        """INSERT INTO jobs
           (job_id,project_id,revision_id,environment_id,target,requested_by)
           VALUES(?,?,?,?,?,?)""",
        ("infra-build-job", "p1", "r1", "stage", "infrastructure-check", "operator-1"),
        "infrastructure-check as an application build target",
    )
    rejected(
        db,
        "UPDATE jobs SET target='infrastructure-check' WHERE job_id='android-group-job'",
        label="mutation to an unapproved build target",
    )

    # Audit events can be scoped to a project but remain append-only.
    db.execute(
        """INSERT INTO audit_events
           (event_id,actor_id,action,resource_type,resource_id,project_id)
           VALUES(?,?,?,?,?,?)""",
        ("event-1", "operator-1", "job.created", "job", "prod-job", "p1"),
    )
    rejected(
        db,
        "DELETE FROM audit_events WHERE event_id='event-1'",
        label="audit deletion",
    )
    rejected(
        db,
        "UPDATE audit_events SET action='tampered' WHERE event_id='event-1'",
        label="audit mutation",
    )
    # Android large artifacts use a separate B2 multipart ledger; Website's
    # 50 MiB artifact row and admission contract remain unchanged.
    db.execute(
        "INSERT INTO environments(environment_id,project_id,name) VALUES(?,?,?)",
        ("android-stage", "p3", "staging"),
    )
    db.execute(
        """INSERT INTO jobs
           (job_id,project_id,revision_id,environment_id,target,status,requested_by)
           VALUES(?,?,?,?,?,'queued',?)""",
        ("android-multipart-job", "p3", "b2-android", "android-stage", "android-group", "operator"),
    )
    db.execute(
        "UPDATE jobs SET status='running',runner_run_id=? WHERE job_id=?",
        ("100000000099", "android-multipart-job"),
    )
    db.execute(
        """INSERT INTO b2_revision_build_tickets
           (ticket_id,ticket_sha256,ticket_kind,project_id,revision_id,job_id,target,
            source_sha256,manifest_sha256,repository_id,owner_id,workflow_sha,
            workflow_ref,environment,run_id,run_attempt,expires_at)
           VALUES(?,?,'artifact-upload',?,?,?,?,?,?,?,?,?,'refs/heads/main','staging',?,1,
            '2099-12-31T23:59:59.000Z')""",
        ("android-artifact-ticket", "1" * 64, "p3", "b2-android",
         "android-multipart-job", "android-group", "a" * 64, "b" * 64,
         "1488826638", "352497178", "e" * 40, "100000000099"),
    )
    db.execute(
        "UPDATE b2_revision_build_tickets SET consumed_at='2026-12-21T00:00:00.000Z' WHERE ticket_id=?",
        ("android-artifact-ticket",),
    )
    db.execute(
        """INSERT INTO android_b2_artifact_uploads
           (upload_id,job_id,project_id,revision_id,ticket_id,b2_file_id,object_key,
            file_name,content_type,expected_sha256,expected_bytes,part_count,
            run_id,run_attempt,status)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,'uploading')""",
        ("android-upload-1", "android-multipart-job", "p3", "b2-android",
         "android-artifact-ticket", "4_z-upload-file-id",
         "devstudio/artifacts/android-group/android-multipart-job/build.apk",
         "build.apk", "application/vnd.android.package-archive", "c" * 64,
         10 * 1024 * 1024, 2, "100000000099"),
    )
    db.execute(
        """INSERT INTO android_b2_artifact_upload_parts
           (upload_id,part_number,content_length,sha1,b2_file_id)
           VALUES(?,1,?,?,?)""",
        ("android-upload-1", 5 * 1024 * 1024, "d" * 40, "4_z-upload-file-id"),
    )
    rejected(
        db,
        """UPDATE android_b2_artifact_uploads
           SET status='verified',readback_verified_at='2026-12-21T00:00:30.000Z'
           WHERE upload_id='android-upload-1'""",
        label="multipart verification that bypasses the finishing state",
    )
    rejected(
        db,
        """UPDATE android_b2_artifact_uploads SET status='finishing'
           WHERE upload_id='android-upload-1'""",
        label="multipart finish with missing part",
    )
    db.execute(
        """INSERT INTO android_b2_artifact_upload_parts
           (upload_id,part_number,content_length,sha1,b2_file_id)
           VALUES(?,2,?,?,?)""",
        ("android-upload-1", 5 * 1024 * 1024, "e" * 40, "4_z-upload-file-id"),
    )
    # Part reservations serialize concurrent attempts before any B2 part overwrite.
    db.execute(
        """INSERT INTO android_b2_artifact_part_reservations
           (upload_id,part_number,reservation_id,expected_bytes,expected_sha1,status)
           VALUES(?,?,?,?,?,'uploading')""",
        ("android-upload-1", 1, "reservation-android-part-0001",
         5 * 1024 * 1024, "d" * 40),
    )
    rejected(
        db,
        """INSERT INTO android_b2_artifact_part_reservations
           (upload_id,part_number,reservation_id,expected_bytes,expected_sha1,status)
           VALUES(?,?,?,?,?,'uploading')""",
        ("android-upload-1", 1, "reservation-android-part-0002",
         5 * 1024 * 1024, "d" * 40),
        "concurrent duplicate Android part reservation",
    )
    db.execute(
        """UPDATE android_b2_artifact_part_reservations
           SET status='verified',completed_at='2026-12-21T00:00:20.000Z'
           WHERE upload_id='android-upload-1' AND part_number=1"""
    )
    rejected(
        db,
        """UPDATE android_b2_artifact_part_reservations
           SET expected_sha1=? WHERE upload_id='android-upload-1' AND part_number=1""",
        ("e" * 40,),
        "Android part reservation identity mutation",
    )
    rejected(
        db,
        "DELETE FROM android_b2_artifact_part_reservations WHERE upload_id='android-upload-1'",
        label="Android part reservation deletion",
    )
    db.execute(
        "UPDATE android_b2_artifact_uploads SET status='finishing' WHERE upload_id='android-upload-1'"
    )
    db.execute(
        """UPDATE android_b2_artifact_uploads
           SET status='verified',readback_verified_at='2026-12-21T00:02:00.000Z'
           WHERE upload_id='android-upload-1'"""
    )
    rejected(
        db,
        "UPDATE android_b2_artifact_uploads SET expected_bytes=? WHERE upload_id='android-upload-1'",
        (1,),
        "Android multipart upload identity mutation",
    )
    rejected(
        db,
        "DELETE FROM android_b2_artifact_upload_parts WHERE upload_id='android-upload-1'",
        label="Android multipart part receipt deletion",
    )
    assert db.execute(
        "SELECT COUNT(*) FROM android_b2_artifact_uploads WHERE status='verified'"
    ).fetchone()[0] == 1

    # The dependency capsule is a separate immutable B2 object and cannot be
    # confused with the final APK artifact or complete an Android build job.
    db.execute(
        """INSERT INTO android_dependency_capsules
           (capsule_id,project_id,revision_id,source_sha256,manifest_sha256,b2_file_id,
            object_key,capsule_sha256,expected_bytes,part_count,repository_id,owner_id,
            workflow_sha,workflow_ref,environment,run_id,run_attempt,status)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'refs/heads/main','staging',?,1,'uploading')""",
        ("android-capsule-1","p3","b2-android","a"*64,"b"*64,"4_z-capsule-file",
         "devstudio/artifacts/p3/dependency-capsules/b2-android-capsule.zip",
         "c"*64,10*1024*1024,2,"1488826638","352497178","e"*40,"100000000099"),
    )
    db.execute(
        """INSERT INTO android_dependency_capsule_part_reservations
           (capsule_id,part_number,reservation_id,expected_bytes,expected_sha1,status)
           VALUES(?,1,?,?,?,'uploading')""",
        ("android-capsule-1","capsule-reservation-0001",5*1024*1024,"d"*40),
    )
    db.execute(
        """INSERT INTO android_dependency_capsule_parts
           (capsule_id,part_number,content_length,sha1,b2_file_id)
           VALUES(?,1,?,?,?)""",
        ("android-capsule-1",5*1024*1024,"d"*40,"4_z-capsule-file"),
    )
    rejected(
        db,
        """UPDATE android_dependency_capsules SET status='finishing'
           WHERE capsule_id='android-capsule-1'""",
        label="capsule finish with missing part and unverified reservation",
    )
    db.execute(
        """INSERT INTO android_dependency_capsule_part_reservations
           (capsule_id,part_number,reservation_id,expected_bytes,expected_sha1,status)
           VALUES(?,2,?,?,?,'uploading')""",
        ("android-capsule-1","capsule-reservation-0002",5*1024*1024,"e"*40),
    )
    db.execute(
        """INSERT INTO android_dependency_capsule_parts
           (capsule_id,part_number,content_length,sha1,b2_file_id)
           VALUES(?,2,?,?,?)""",
        ("android-capsule-1",5*1024*1024,"e"*40,"4_z-capsule-file"),
    )
    rejected(
        db,
        """INSERT INTO android_dependency_capsule_part_reservations
           (capsule_id,part_number,reservation_id,expected_bytes,expected_sha1,status)
           VALUES(?,1,?,?,?,'uploading')""",
        ("android-capsule-1","capsule-reservation-0003",5*1024*1024,"d"*40),
        "duplicate dependency capsule part reservation",
    )
    db.execute(
        """UPDATE android_dependency_capsule_part_reservations
           SET status='verified',completed_at='2026-12-21T00:00:20.000Z'
           WHERE capsule_id='android-capsule-1'"""
    )
    rejected(
        db,
        """UPDATE android_dependency_capsule_part_reservations SET expected_sha1=?
           WHERE capsule_id='android-capsule-1' AND part_number=1""",
        ("f"*40,),
        "dependency capsule reservation identity mutation",
    )
    rejected(
        db,
        "DELETE FROM android_dependency_capsule_parts WHERE capsule_id='android-capsule-1'",
        label="dependency capsule part receipt deletion",
    )
    db.execute(
        "UPDATE android_dependency_capsules SET status='finishing' WHERE capsule_id='android-capsule-1'"
    )
    db.execute(
        """UPDATE android_dependency_capsules
           SET status='verified',readback_verified_at='2026-12-21T00:02:00.000Z'
           WHERE capsule_id='android-capsule-1'"""
    )
    rejected(
        db,
        "UPDATE android_dependency_capsules SET capsule_sha256=? WHERE capsule_id='android-capsule-1'",
        ("f"*64,),
        "dependency capsule identity mutation",
    )
    rejected(
        db,
        "DELETE FROM android_dependency_capsules WHERE capsule_id='android-capsule-1'",
        label="dependency capsule ledger deletion",
    )
    assert db.execute(
        "SELECT COUNT(*) FROM android_dependency_capsules WHERE status='verified'"
    ).fetchone()[0] == 1

    # Only the exact pinned, synthetic-validated Android sandbox image can
    # unlock Android job admission. Its validation receipt is append-only.
    image_ref = "ghcr.io/cirruslabs/android-sdk:36@sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea"
    image_digest = "sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea"
    db.execute(
        """INSERT INTO android_sandbox_image_attestations
           (attestation_id,project_id,image_ref,image_digest,platform,jdk_major,android_platform,
            build_tools_version,repository_id,owner_id,workflow_sha,workflow_ref,
            environment,run_id,run_attempt,status,verified_at)
           VALUES(?,?,?,?, 'linux/amd64',21,36,'36.0.0','1488826638','352497178',?,
                  'refs/heads/main','staging',?,1,'verified','2026-12-21T00:03:00.000Z')""",
        ("android-image-attestation-1","p3",image_ref,image_digest,"e"*40,"100000000100"),
    )
    rejected(
        db,
        "UPDATE android_sandbox_image_attestations SET status='failed' WHERE attestation_id='android-image-attestation-1'",
        label="Android sandbox image attestation mutation",
    )
    rejected(
        db,
        "DELETE FROM android_sandbox_image_attestations WHERE attestation_id='android-image-attestation-1'",
        label="Android sandbox image attestation deletion",
    )
    assert db.execute(
        "SELECT COUNT(*) FROM android_sandbox_image_attestations WHERE status='verified' AND image_digest=?",
        (image_digest,),
    ).fetchone()[0] == 1

    db.close()
    print("PASS: migration applies to SQLite-compatible D1 schema")
    print("PASS: immutable verified-revision attestation and exact source/manifest hash binding")
    print("PASS: project role and cross-project integrity guards")
    print("PASS: independent production approval and staging/hash gates")
    print("PASS: production jobs require an approved matching request")
    print("PASS: restore destination immutability and independent review")
    print("PASS: immutable revisions/jobs and legal job transitions")
    print("PASS: fixed Website and Android Group build target allow-list")
    print("PASS: project-scoped append-only audit events")
    print("PASS: B2-native runner tickets bind exact container/archive/manifest/project/workflow identity")
    print("PASS: B2-native tickets reject mismatches, identity mutation, deletion, and replay")
    print("PASS: Android preflight tickets require the exact immutable attestation and are single-use/audited")
    print("DEVSTUDIO_D1_MIGRATION_ACCEPTANCE=PASS")


if __name__ == "__main__":
    main()
