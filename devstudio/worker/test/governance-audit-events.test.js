import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const schema = new URL("../../schema/", import.meta.url);
const read = name => readFileSync(new URL(name, schema), "utf8");
const hashA = "a".repeat(64);
const hashB = "b".repeat(64);

function database() {
  const db = new DatabaseSync(":memory:");
  for (const name of ["0001_devstudio_metadata.sql","0002_operational_guards.sql",
    "0003_code_change_reviews.sql","0004_verified_revision_attestations.sql",
    "0005_atomic_vault_quota_ledger.sql","0006_staged_vault_inventory_finalization.sql",
    "0007_finalized_inventory_object_insert_guard.sql","0008_vault_reconciliation_lease.sql",
    "0009_vault_reconciliation_request_nonces.sql","0010_build_target_allowlist.sql",
    "0011_private_source_intake_claims.sql","0012_source_intake_evidence_guards.sql",
    "0013_source_access_tickets.sql","0014_revision_registration_audit.sql",
    "0015_governance_audit_events.sql"]) db.exec(read(name));
  db.prepare("INSERT INTO projects(project_id,slug,display_name) VALUES('p1','asettrack','AsetTrack')").run();
  db.prepare("INSERT INTO environments(environment_id,project_id,name) VALUES('dev','p1','development'),('stage','p1','staging'),('prod','p1','production')").run();
  db.prepare("INSERT INTO revisions(revision_id,project_id,source_object_key,manifest_object_key,source_sha256,manifest_sha256,created_by) VALUES('r1','p1','private/source.zip','private/manifest.json',?,?, 'owner')").run(hashA,hashB);
  return db;
}
function events(db, resourceType, resourceId) {
  return db.prepare("SELECT actor_id,action,details_json FROM audit_events WHERE resource_type=? AND resource_id=? ORDER BY rowid").all(resourceType,resourceId);
}

test("Code Studio draft, submission and independent review are each audited", () => {
  const db = database();
  try {
    db.prepare("INSERT INTO code_change_requests(change_id,project_id,base_revision_id,patch_object_key,patch_sha256,diff_sha256,requested_by) VALUES('c1','p1','r1','private/patch.diff',?,?, 'owner')").run(hashA,hashB);
    db.prepare("UPDATE code_change_requests SET status='submitted',submitted_at='2026-12-16T00:00:00.000Z' WHERE change_id='c1'").run();
    db.prepare("UPDATE code_change_requests SET status='approved',reviewed_by='reviewer',reviewed_at='2026-12-16T00:01:00.000Z' WHERE change_id='c1'").run();
    const rows = events(db,"code_change","c1");
    assert.deepEqual(rows.map(row=>row.action),["code.change.draft.created","code.change.status.changed","code.change.status.changed"]);
    assert.equal(rows[2].actor_id,"reviewer");
    assert.deepEqual(JSON.parse(rows[2].details_json).from,"submitted");
    assert.deepEqual(JSON.parse(rows[2].details_json).to,"approved");
  } finally { db.close(); }
});

test("Restore request and review lifecycle are audited without exposing object keys", () => {
  const db = database();
  try {
    db.prepare("INSERT INTO restore_requests(restore_request_id,project_id,revision_id,manifest_sha256,destination_id,requested_by) VALUES('restore-1','p1','r1',?,'new-empty-destination','owner')").run(hashB);
    db.prepare("UPDATE restore_requests SET status='approved',reviewed_by='reviewer',reviewed_at='2026-12-16T00:01:00.000Z' WHERE restore_request_id='restore-1'").run();
    const rows = events(db,"restore_request","restore-1");
    assert.deepEqual(rows.map(row=>row.action),["backup.restore.requested","backup.restore.status.changed"]);
    assert.equal(rows[1].actor_id,"reviewer");
    assert.equal(JSON.parse(rows[0].details_json).destination_id,"new-empty-destination");
    assert.equal(JSON.parse(rows[0].details_json).source_object_key,undefined);
  } finally { db.close(); }
});

test("Production release request and independent approval are audited", () => {
  const db = database();
  try {
    db.prepare("INSERT INTO jobs(job_id,project_id,revision_id,environment_id,target,status,requested_by) VALUES('stage-job','p1','r1','stage','website','queued','owner')").run();
    db.prepare("UPDATE jobs SET status='running' WHERE job_id='stage-job'").run();
    db.prepare("UPDATE jobs SET status='succeeded',finished_at='2026-12-16T00:00:00.000Z',artifact_sha256=? WHERE job_id='stage-job'").run(hashA);
    db.prepare("INSERT INTO production_requests(production_request_id,project_id,environment_id,revision_id,staging_job_id,manifest_sha256,requested_by) VALUES('prod-1','p1','prod','r1','stage-job',?,'owner')").run(hashB);
    db.prepare("UPDATE production_requests SET status='approved',approved_by='approver',approved_at='2026-12-16T00:02:00.000Z' WHERE production_request_id='prod-1'").run();
    const rows = events(db,"production_request","prod-1");
    assert.deepEqual(rows.map(row=>row.action),["production.release.requested","production.release.status.changed"]);
    assert.equal(rows[1].actor_id,"approver");
    assert.equal(JSON.parse(rows[1].details_json).staging_job_id,"stage-job");
  } finally { db.close(); }
});