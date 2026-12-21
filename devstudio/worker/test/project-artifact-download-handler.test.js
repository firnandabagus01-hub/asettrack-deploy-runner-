import test from "node:test";
import assert from "node:assert/strict";
import { handleProjectArtifactDownload } from "../src/project-artifact-download-handler.js";

const sha = "a".repeat(64);
const bytes = new Uint8Array([0x50,0x4b,0x03,0x04,1,2,3]);
const row = {
  project_id:"project-1", job_id:"job-123", target:"website", status:"succeeded",
  artifact_object_key:"devstudio/artifacts/project-1/job-123/987654-attempt-1-"+sha+".zip",
  artifact_sha256:sha, environment_name:"staging"
};
function harness({dbRow=row,artifact={bytes,storedBytes:bytes.byteLength,sha256:sha,readbackVerified:true}}={}) {
  let vaultCalls=0;
  const auditCalls=[];
  const env={
    DEVSTUDIO_API_ENABLED:"false", DEVSTUDIO_BUILD_CENTER_ENABLED:"true", DB:{prepare(sql){return {bind(...args){return {
      first:async()=>sql.includes("SELECT event_id FROM audit_events")?{event_id:args[0]}:dbRow,args,
      run:async()=>{auditCalls.push({sql,args});return {success:true,meta:{changes:1}}}
    }}}}},
    API_RATE_LIMITER:{limit:async()=>({success:true})},
    B2_ARTIFACT_APPLICATION_KEY_ID:"read-key-id",B2_ARTIFACT_APPLICATION_KEY:"read-key-secret",
    B2_ARTIFACT_EXPECTED_BUCKET_ID:"a".repeat(24),B2_ARTIFACT_EXPECTED_BUCKET_NAME:"palapa-devstudio-vault"
  };
  const vaultFactory=async config=>{
    assert.equal(config.expectedBucketName,"palapa-devstudio-vault");
    assert.equal(config.applicationKeyId,env.B2_ARTIFACT_APPLICATION_KEY_ID);
    assert.equal(config.applicationKey,env.B2_ARTIFACT_APPLICATION_KEY);
    vaultCalls++;
    return {readImmutable:async input=>{
      assert.equal(input.objectName,row.artifact_object_key);
      assert.equal(input.expectedSha256,sha);
      assert.equal(input.maximumBytes,50*1024*1024);
      return artifact;
    }};
  };
  const request=new Request("https://example.workers.dev/api/v1/projects/web/jobs/job-123/artifact",{
    headers:{"cf-connecting-ip":"203.0.113.10"}
  });
  return {request,env,session:{uid:"member-1",role:"operator"},slug:"web",jobId:"job-123",vaultFactory,
    get vaultCalls(){return vaultCalls},get auditCalls(){return auditCalls}};
}

test("serves a verified staging artifact to a project member",async()=>{
  const h=harness();
  const response=await handleProjectArtifactDownload(h);
  assert.equal(response.status,200);
  assert.equal(response.headers.get("content-type"),"application/zip");
  assert.equal(response.headers.get("x-artifact-sha256"),sha);
  assert.match(response.headers.get("content-disposition"),/\.zip"/);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()),bytes);
  assert.equal(h.vaultCalls,1);
  assert.equal(h.auditCalls.length,1);
  assert.match(h.auditCalls[0].sql,/INSERT INTO audit_events/);
  assert.equal(h.auditCalls[0].args[2],"build.artifact_downloaded");
  assert.equal(h.auditCalls[0].args[3],"job");
  assert.equal(h.auditCalls[0].args[4],"job-123");
  assert.equal(h.auditCalls[0].args[5],"project-1");
  assert.equal(JSON.parse(h.auditCalls[0].args[6]).artifact_sha256,sha);
});

test("does not reveal or fetch artifacts for a non-member project",async()=>{
  const h=harness({dbRow:null});
  const response=await handleProjectArtifactDownload(h);
  assert.equal(response.status,404);
  assert.equal(h.vaultCalls,0);
});

test("rejects an artifact whose B2 read-back checksum does not match metadata",async()=>{
  const h=harness({artifact:{bytes,storedBytes:bytes.byteLength,sha256:"b".repeat(64),readbackVerified:true}});
  const response=await handleProjectArtifactDownload(h);
  assert.equal(response.status,503);
});

test("rejects a stored object key outside the requested project/job identity",async()=>{
  const h=harness({dbRow:{...row,artifact_object_key:"devstudio/artifacts/other-project/job-123/x-attempt-1-"+sha+".zip"}});
  const response=await handleProjectArtifactDownload(h);
  assert.equal(response.status,503);
  assert.equal(h.vaultCalls,0);
});

test("rejects unfinished or non-staging jobs without reading B2",async()=>{
  const h=harness({dbRow:{...row,status:"running"}});
  const response=await handleProjectArtifactDownload(h);
  assert.equal(response.status,404);
  assert.equal(h.vaultCalls,0);
});


test("artifact download follows the isolated Build Center flag rather than global API flag",async()=>{
  const h=harness();
  h.env.DEVSTUDIO_BUILD_CENTER_ENABLED="false";
  h.env.DEVSTUDIO_API_ENABLED="true";
  const response=await handleProjectArtifactDownload(h);
  assert.equal(response.status,503);
  assert.equal(h.vaultCalls,0);
});


test("downloads can use the same combined artifact key for upload and read-back",async()=>{
  const h=harness();
  h.env.B2_ARTIFACT_APPLICATION_KEY_ID="writer-key-id";
  h.env.B2_ARTIFACT_APPLICATION_KEY="writer-key-secret";
  const response=await handleProjectArtifactDownload(h);
  assert.equal(response.status,200);
  assert.equal(h.vaultCalls,1);
  assert.equal(h.auditCalls.length,1);
});

test("fails closed when the permanent download audit event cannot be written",async()=>{
  const h=harness();
  h.env.DB={prepare(sql){return {bind(...args){return {
    first:async()=>row,args,
    run:async()=>({success:false,meta:{changes:0}})
  }}}}};
  const response=await handleProjectArtifactDownload(h);
  assert.equal(response.status,503);
  assert.equal(h.vaultCalls,1);
});


test("rejects artifact downloads for viewer and read-only roles",async()=>{
  for (const role of ["viewer","reviewer","production_approver","tester_readonly"]) {
    const h=harness();
    h.session.role=role;
    const response=await handleProjectArtifactDownload(h);
    assert.equal(response.status,403);
    assert.equal(h.vaultCalls,0);
    assert.equal(h.auditCalls.length,0);
  }
});


test("rate limits artifact downloads before any B2 read or audit write",async()=>{
  const h=harness();
  h.env.API_RATE_LIMITER={limit:async()=>({success:false})};
  const response=await handleProjectArtifactDownload(h);
  assert.equal(response.status,429);
  assert.equal(h.vaultCalls,0);
  assert.equal(h.auditCalls.length,0);
});

test("rejects an oversized artifact before returning bytes",async()=>{
  const h=harness({artifact:{
    bytes:new Uint8Array(50*1024*1024+1),
    storedBytes:50*1024*1024+1,
    sha256:sha,
    readbackVerified:true
  }});
  const response=await handleProjectArtifactDownload(h);
  assert.equal(response.status,503);
  assert.equal(h.auditCalls.length,0);
});

test("streams a B2 read-back-verified Android APK without buffering it in Worker memory",async()=>{
  const androidKey="devstudio/artifacts/project-1/job-123/987654-attempt-1-"+sha+".apk";
  const androidRow={
    ...row,target:"android-group",revision_id:"revision-1",runner_run_id:"987654",artifact_object_key:androidKey,
    upload_id:"33333333-3333-4333-8333-333333333333",upload_project_id:"project-1",
    upload_revision_id:"revision-1",upload_target:"android-group",upload_run_id:"987654",run_attempt:1,
    upload_ticket_kind:"artifact-upload",ticket_run_id:"987654",ticket_run_attempt:1,upload_ticket_consumed_at:"2026-12-21T16:29:00.000Z",
    b2_file_id:"4_z-androidfile",upload_object_key:androidKey,
    upload_sha256:sha,expected_bytes:bytes.byteLength,upload_status:"verified",
    readback_verified_at:"2026-12-21T16:30:00.000Z"
  };
  const h=harness({dbRow:androidRow});
  let downloadArgs;
  h.vaultFactory=async()=>({
    downloadLargeFile:async args=>{
      downloadArgs=args;
      return {body:new ReadableStream({
        start(controller){controller.enqueue(bytes);controller.close();}
      }),contentLength:bytes.byteLength};
    }
  });
  const response=await handleProjectArtifactDownload(h);
  assert.equal(response.status,200);
  assert.equal(response.headers.get("content-type"),"application/vnd.android.package-archive");
  assert.equal(response.headers.get("x-artifact-sha256"),sha);
  assert.equal(response.headers.get("content-length"),String(bytes.byteLength));
  assert.match(response.headers.get("content-disposition"),/\.apk"/);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()),bytes);
  assert.deepEqual(downloadArgs,{fileId:"4_z-androidfile",maximumBytes:1280*1024*1024});
  assert.equal(h.auditCalls.length,1);
});
