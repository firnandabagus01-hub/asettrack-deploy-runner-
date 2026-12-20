import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {Script} from "node:vm";
const pages=new URL("../../pages/",import.meta.url);
const app=await readFile(new URL("app.js",pages),"utf8");
const css=await readFile(new URL("app.css",pages),"utf8");
test("dashboard uses authenticated read-only APIs for project, job, revision, and audit data",()=>{
  for(const route of ["/api/v1/projects","/jobs","/revisions","/audit-events","/code-changes"]) assert.ok(app.includes(route),"missing "+route);
  assert.match(app,/credentials:"same-origin"/);
  assert.match(app,/cache:"no-store"/);
  assert.match(app,/loadWorkspaceData\(\)/);
  assert.match(app,/workspaceState\.api="ready"/);
});
test("dashboard displays API lock and quota blockers without simulating success",()=>{
  assert.match(app,/API masih terkunci/);
  assert.match(app,/tidak ada data simulasi/i);
  assert.match(app,/Artefak build terverifikasi/);
  assert.match(app,/x-artifact-sha256/);
  assert.match(app,/artifact_available/);
  assert.match(app,/Tidak ada operasi upload atau restore/);
  assert.match(app,/hanya-baca/);
});
test("live workspace rendering uses textContent and does not inject API values as HTML",()=>{
  assert.match(app,/node\.textContent=String\(text\)/);
  assert.doesNotMatch(app,/\.innerHTML\s*=/);
  assert.match(css,/\.live-panel/);
});
test("integrated dashboard JavaScript parses",()=>{assert.doesNotThrow(()=>new Script(app))});



test("dashboard bounds per-project API fan-out and labels source metadata accurately",()=>{
  assert.match(app,/workspaceState\.projects\.slice\(0,5\)/);
  assert.match(app,/REGISTERED REVISIONS/);
});


test("Activity Log UI supports bounded cursor pagination without injecting API content",()=>{
  assert.match(app,/eventCursors/);
  assert.match(app,/next_cursor/);
  assert.ok(app.includes("audit-events?cursor="));
  assert.match(app,/Muat aktivitas sebelumnya/);
  assert.ok(app.includes("node.textContent=String(text)"));
});


test("Build Center includes a read-only Release Center for verified staging artifacts",()=>{
  assert.match(app,/release-candidates/);
  assert.match(app,/releaseCandidates/);
  assert.match(app,/Release Center/);
  assert.ok(app.includes("item.status"));
  assert.ok(app.includes("item.publication"));
  assert.ok(app.includes("item.artifact_sha256"));
  assert.match(app,/Tidak ada rilis yang dipublikasikan/);
  assert.ok(!app.includes("/api/v1/release-publish"));
});


test("Security Center renders only authenticated coarse readiness labels",()=>{
  assert.ok(app.includes("/api/v1/security/status"));
  assert.ok(app.includes("async function loadSecurityStatus()"));
  assert.match(app,/Status keamanan live/);
  assert.match(app,/Status live belum tersedia/);
});

test("Backup & Restore exposes the current encrypted B2 snapshot without overwriting the stale Dropbox copy",()=>{
  assert.ok(app.includes("/api/v1/admin/source-vault/download"));
  assert.ok(app.includes("CURRENT-source-bundle-sanitized-20261220T053517Z-50586662985.enc"));
  assert.ok(app.includes("Dropbox last-known STALE"));
  assert.ok(app.includes("7.731.112 byte"));
});
test("approved patches create immutable B2 delta revisions and remain build-locked",()=>{
  assert.ok(app.includes("/apply"));
  assert.ok(app.includes("Terapkan sebagai revisi baru"));
  assert.ok(app.includes("applied_revision_id"));
  assert.ok(app.includes("sourceRevisionQueryForPath"));
  assert.match(app,/Build tetap terkunci/);
});
test("B2 source registrations enable Code Studio edits without making builds eligible",()=>{
  assert.ok(app.includes("/api/v1/admin/source-vault/register-revisions"));
  assert.match(app,/source_validated/);
  assert.match(app,/Build tetap terkunci/);
  assert.match(app,/B2 SOURCE VALIDATED · BUILD LOCKED/);
  assert.ok(app.includes("/restore-requests"));
});
test("Code Studio renders membership-scoped patch content as text and keeps patch metadata bounded",()=>{assert.match(app,/codeChanges:new Map\(\)/);assert.ok(app.includes("/code-changes"));assert.ok(app.includes("/patch"));assert.match(app,/change\.patch_sha256/);assert.match(app,/change\.diff_sha256/);assert.match(app,/element\("pre","",file\.content/);assert.match(app,/node\.textContent=String\(text\)/);assert.doesNotMatch(app,/\.innerHTML\s*=/);assert.doesNotMatch(app,/change\.patch_content|change\.object_key/)});
