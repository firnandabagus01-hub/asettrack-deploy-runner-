import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const schema = new URL("../../schema/", import.meta.url);
const read = name => readFileSync(new URL(name, schema), "utf8");

test("revision registration creates one project-scoped append-only audit event", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(read("0001_devstudio_metadata.sql"));
    db.exec(read("0002_operational_guards.sql"));
    db.exec(read("0014_revision_registration_audit.sql"));
    db.prepare("INSERT INTO projects(project_id,slug,display_name) VALUES(?,?,?)")
      .run("project-1", "asettrack-website", "AsetTrack Website");
    const sourceHash = "a".repeat(64);
    const manifestHash = "b".repeat(64);
    db.prepare("INSERT INTO revisions(revision_id,project_id,source_object_key,manifest_object_key,source_sha256,manifest_sha256,created_by) VALUES(?,?,?,?,?,?,?)")
      .run("revision-1", "project-1", "source/private/1.zip", "source/private/1.json", sourceHash, manifestHash, "owner-uid");
    const rows = db.prepare("SELECT project_id,actor_id,action,resource_type,resource_id,details_json FROM audit_events WHERE action='source.revision.registered'").all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].project_id, "project-1");
    assert.equal(rows[0].actor_id, "owner-uid");
    assert.equal(rows[0].resource_type, "revision");
    assert.equal(rows[0].resource_id, "revision-1");
    assert.deepEqual(JSON.parse(rows[0].details_json), { source_sha256: sourceHash, manifest_sha256: manifestHash });
    assert.throws(() => db.prepare("UPDATE audit_events SET action='tampered' WHERE resource_id='revision-1'").run(), /append-only/);
    assert.throws(() => db.prepare("DELETE FROM audit_events WHERE resource_id='revision-1'").run(), /append-only/);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE action='source.revision.registered'").get().count, 1);
  } finally {
    db.close();
  }
});