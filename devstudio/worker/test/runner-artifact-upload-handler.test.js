import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { handleRunnerArtifactUpload, handleRunnerJobFailure } from "../src/runner-artifact-upload-handler.js";
import { sha256Hex } from "../src/source-intake-contract.js";
globalThis.crypto ??= webcrypto;

const bytes = new Uint8Array([0x50,0x4b,0x03,0x04,1,2,3]);
const digest = await sha256Hex(bytes);
const claims = { repository:"firnandabagus01-hub/asettrack-deploy-runner-", repositoryId:"1488826638",
  ownerId:"352497178", workflowSha:"a".repeat(40), runId:"49600000001", runAttempt:"1" };
const env = {
  DEVSTUDIO_API_ENABLED:"true",DEVSTUDIO_RUNNER_ENABLED:"true",SOURCE_ACCESS_TICKETS_READY:"true",
  DEVSTUDIO_OIDC_AUDIENCE:"palapa-devstudio-staging",DEVSTUDIO_GITHUB_REPOSITORY:claims.repository,
  DEVSTUDIO_GITHUB_REPOSITORY_ID:claims.repositoryId,DEVSTUDIO_GITHUB_OWNER_ID:claims.ownerId,
  DEVSTUDIO_STAGING_WORKFLOW_REF:claims.repository+"/.github/workflows/devstudio-staging.yml@refs/heads/main",
  DEVSTUDIO_STAGING_WORKFLOW_SHA:claims.workflowSha,
  B2_ARTIFACT_APPLICATION_KEY_ID:"synthetic-id",B2_ARTIFACT_APPLICATION_KEY:"synthetic-secret",
  B2_ARTIFACT_READ_APPLICATION_KEY_ID:"synthetic-reader-id",B2_ARTIFACT_READ_APPLICATION_KEY:"synthetic-reader-secret",
  B2_ARTIFACT_EXPECTED_BUCKET_ID:"0123456789abcdef01234567",
  B2_ARTIFACT_EXPECTED_BUCKET_NAME:"private-artifacts",
  API_RATE_LIMITER:{limit:async()=>({success:true})}
};
const row = {ticket_id:"ticket-1",ticket_sha256:"a".repeat(64),ticket_kind:"artifact-upload",
  run_id:claims.runId,run_attempt:1,repository_id:claims.repositoryId,workflow_sha:claims.workflowSha,
  project_id:"project-1",revision_id:"revision-1",target:"android-group",source_sha256:"b".repeat(64),
  manifest_sha256:"c".repeat(64),job_id:"11111111-1111-4111-8111-111111111111",
  job_status:"running",runner_run_id:claims.runId,artifact_object_key:null,artifact_sha256:null,environment_name:"staging"};
function request() {
 return new Request("https://worker.example/internal/runner/artifact-upload",{method:"PUT",
  headers:{authorization:"Bearer "+"x".repeat(120), "x-runner-ticket":"T".repeat(43), "content-type":"application/vnd.android.package-archive",
   "content-length":String(bytes.byteLength),"x-artifact-sha256":digest,
   "cf-connecting-ip":"203.0.113.10"},
  body:bytes});
}
function dbMock({failure=false}={}) {
 const calls=[];
 const DB={
  calls,
  prepare(sql) {
   return {
    bind(...params) {
     return { first: async()=>{ calls.push({sql,params,kind:"first"}); return failure ? {...row,ticket_kind:"job-failure"} : row; } };
    }
   };
  },
  batch: async statements => {
   calls.push({kind:"batch",statements});
   return statements.map(()=>({success:true,meta:{changes:1}}));
  }
 };
 return DB;
}
test("artifact endpoint remains owner-locked before OIDC, D1 or B2",async()=>{
 let oidc=0,vault=0;
 const response=await handleRunnerArtifactUpload({request:request(),env,
  verifyOidc:async()=>{oidc++;return {ok:true,value:claims};},
  vaultFactory:async()=>{vault++;throw Error("must not run");}});
 assert.equal(response.status,503);assert.equal(oidc,0);assert.equal(vault,0);
});
test("uploads readback-verified APK then atomically consumes ticket, completes job and audits",async()=>{
 const DB=dbMock();let storedArgs;
 const req=request();req.headers.set("authorization","Bearer "+"x".repeat(120));
 const response=await handleRunnerArtifactUpload({request:req,
  env:{...env,DB},ownerActivationRequired:false,
  verifyOidc:async()=>({ok:true,value:claims}),
  vaultFactory:async config=>{
   assert.equal(config.requiredNamePrefix,"devstudio/artifacts/");
   if(config.requiredCapabilities.includes("writeFiles")) {
    assert.deepEqual(config.requiredCapabilities,["writeFiles"]);
    return {putImmutable:async args=>{storedArgs=args;return {
     uploadReceiptVerified:true,readbackVerified:false,sha256:digest,storedBytes:bytes.length,
     objectName:args.objectName
    };}};
   }
   assert.deepEqual(config.requiredCapabilities,["listFiles","readFiles"]);
   return {getImmutable:async args=>({
    readbackVerified:true,sha256:digest,storedBytes:bytes.length,bytes
   })};
  }});
 assert.equal(response.status,201);
 const payload=await response.json();
 assert.equal(payload.status,"succeeded");
 assert.equal(payload.artifact_sha256,digest);
 assert.equal(storedArgs.expectedSha256,digest);
 assert.equal(storedArgs.objectName,"devstudio/artifacts/"+row.project_id+"/"+row.job_id+"/run-"+claims.runId+"-attempt-1-"+digest+".apk");
 const lookup=DB.calls.find(call=>call.kind==="first");
 assert.match(lookup.sql,/ticket_kind='artifact-upload'/);
 const batch=DB.calls.find(call=>call.kind==="batch");
 assert.equal(batch.statements.length,3);
});

test("runner failure callback atomically fails the running staging job and audits a fixed code",async()=>{
 const DB=dbMock({failure:true});
 const req=new Request("https://worker.example/internal/runner/job-failure",{method:"POST",
  headers:{authorization:"Bearer "+"x".repeat(120),"x-runner-ticket":"T".repeat(43),
   "content-type":"application/json","cf-connecting-ip":"203.0.113.11"},
  body:JSON.stringify({failure_code:"build_failed"})});
 const response=await handleRunnerJobFailure({request:req,env:{...env,DB},ownerActivationRequired:false,
  verifyOidc:async()=>({ok:true,value:claims})});
 assert.equal(response.status,200);
 assert.equal((await response.json()).status,"failed");
 const lookup=DB.calls.find(call=>call.kind==="first");
 assert.match(lookup.sql,/ticket_kind='job-failure'/);
 const batch=DB.calls.find(call=>call.kind==="batch");
 assert.equal(batch.statements.length,3);
});

test("runner failure callback remains available when the dedicated artifact vault is not configured",async()=>{
 const DB=dbMock({failure:true});
 const envWithoutArtifactVault={...env,DB};
 delete envWithoutArtifactVault.B2_ARTIFACT_APPLICATION_KEY_ID;
 delete envWithoutArtifactVault.B2_ARTIFACT_APPLICATION_KEY;
 delete envWithoutArtifactVault.B2_ARTIFACT_EXPECTED_BUCKET_ID;
 delete envWithoutArtifactVault.B2_ARTIFACT_EXPECTED_BUCKET_NAME;
 const req=new Request("https://worker.example/internal/runner/job-failure",{method:"POST",
  headers:{authorization:"Bearer "+"x".repeat(120),"x-runner-ticket":"T".repeat(43),
   "content-type":"application/json","cf-connecting-ip":"203.0.113.12"},
  body:JSON.stringify({failure_code:"build_failed"})});
 const response=await handleRunnerJobFailure({request:req,env:envWithoutArtifactVault,
  ownerActivationRequired:false,verifyOidc:async()=>({ok:true,value:claims})});
 assert.equal(response.status,200);
});
