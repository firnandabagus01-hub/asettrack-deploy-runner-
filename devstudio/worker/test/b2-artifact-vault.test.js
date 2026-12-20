import test from "node:test";
import assert from "node:assert/strict";
import { createB2ArtifactVault } from "../src/b2-artifact-vault.js";

const bucketId="14e9650daea37a5dad2a021d";
const bucketName="palapa-devstudio-vault";
const writerAuthPayload={
  authorizationToken:"account-token",
  apiInfo:{storageApi:{
    apiUrl:"https://api1.backblazeb2.com",
    downloadUrl:"https://f001.backblazeb2.com",
    allowed:{capabilities:["writeFiles","listFiles","readFiles","deleteFiles","writeBucketEncryption","writeBucketLogging","writeBucketLifecycleRules","writeBucketNotifications","writeBucketReplications","readBucketReplications","shareFiles","futureCapabilityX"],
      buckets:[{id:bucketId,name:bucketName}],namePrefix:"devstudio/artifacts/"}
  }}
};
const readerAuthPayload={...writerAuthPayload,authorizationToken:"reader-token",apiInfo:{storageApi:{...writerAuthPayload.apiInfo.storageApi,
  allowed:{...writerAuthPayload.apiInfo.storageApi.allowed,capabilities:["listFiles","readFiles"]}}}};

test("B2 artifact vault enforces exact artifact prefix and verifies upload by SHA-256 read-back",async()=>{
  const bytes=new Uint8Array([80,75,3,4,1,2,3,4]);
  const sha=async value=>{
    const digest=await crypto.subtle.digest("SHA-256",value);
    return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
  };
  const expectedSha=await sha(bytes);
  const calls=[];
  const fetchImpl=async(url,options={})=>{
    calls.push({url:String(url),options});
    if(String(url).includes("b2_authorize_account")) return Response.json(options.headers.authorization === "Basic " + btoa("writer-key-id:artifact-key-secret") ? writerAuthPayload : readerAuthPayload);
    if(String(url).includes("b2_list_file_names")) return Response.json({files:[]});
    if(String(url).includes("b2_get_upload_url")) return Response.json({
      uploadUrl:"https://pod-123.backblazeb2.com",authorizationToken:"upload-token"
    });
    if(String(url).startsWith("https://pod-123.backblazeb2.com")) {
      const objectName=decodeURIComponent(options.headers["x-bz-file-name"]);
      return Response.json({fileId:"file-123",fileName:objectName,contentLength:bytes.byteLength});
    }
    if(String(url).includes("b2_download_file_by_id")) { assert.equal(options.headers.authorization,"reader-token"); return new Response(bytes); }
    throw new Error("unexpected_b2_request");
  };
  const vault=await createB2ArtifactVault({applicationKeyId:"writer-key-id",
    applicationKey:"artifact-key-secret",readerApplicationKeyId:"reader-key-id",readerApplicationKey:"reader-secret",expectedBucketId:bucketId,
    expectedBucketName:bucketName,fetchImpl});
  const receipt=await vault.putImmutable({projectId:"project-website",jobId:"job-website-123",runId:"100000000001",runAttempt:1,bytes,
    expectedSha256:expectedSha,contentType:"application/zip"});
  assert.equal(receipt.readbackVerified,true);
  assert.equal(receipt.immutable,true);
  assert.equal(receipt.sha256,expectedSha);
  assert.equal(receipt.storedBytes,bytes.byteLength);
  assert.ok(receipt.objectName.startsWith("devstudio/artifacts/project-website/job-website-123/"));
  assert.ok(receipt.objectName.includes("100000000001-attempt-1-"+expectedSha));
  assert.ok(receipt.objectName.endsWith(".zip"));
  const upload=calls.find(call=>call.url.startsWith("https://pod-123.backblazeb2.com"));
  assert.equal(upload.options.headers["content-type"],"application/zip");
  assert.equal(upload.options.headers["x-bz-info-src-sha256"],expectedSha);
});

test("B2 artifact vault rejects wrong prefix and non-artifact content types while isolating writer permissions",async()=>{
  const wrongPrefix={...writerAuthPayload,apiInfo:{storageApi:{...writerAuthPayload.apiInfo.storageApi,
    allowed:{...writerAuthPayload.apiInfo.storageApi.allowed,namePrefix:"devstudio/workspace/"}}}};
  await assert.rejects(()=>createB2ArtifactVault({applicationKeyId:"k",applicationKey:"s",
    expectedBucketId:bucketId,expectedBucketName:bucketName,
    fetchImpl:async()=>Response.json(wrongPrefix)}),/b2_artifact_key_scope_or_capabilities_rejected/);
  const vault=await createB2ArtifactVault({applicationKeyId:"writer-key-id",applicationKey:"s",
    readerApplicationKeyId:"reader-key-id",readerApplicationKey:"reader-secret",
    expectedBucketId:bucketId,expectedBucketName:bucketName,
    fetchImpl:async(url,options={})=>Response.json(String(url).includes("b2_authorize_account") && options.headers.authorization === "Basic " + btoa("writer-key-id:s") ? writerAuthPayload : readerAuthPayload)});
  await assert.rejects(()=>vault.putImmutable({projectId:"project-website",jobId:"job-website-123",runId:"100000000001",runAttempt:1,
    bytes:new Uint8Array([1]),expectedSha256:"a".repeat(64),contentType:"text/html"}),
    /b2_artifact_content_type_rejected/);
});


test("B2 artifact vault supports one combined key for upload, listing and read-back",async()=>{
  const calls=[];
  const fetchImpl=async(url,options={})=>{
    calls.push({url:String(url),options});
    if(String(url).includes("b2_authorize_account")) {
      assert.equal(options.headers.authorization,"Basic "+btoa("combined-key-id:combined-key-secret"));
      return Response.json(writerAuthPayload);
    }
    if(String(url).includes("b2_list_file_names")) return Response.json({files:[]});
    throw new Error("unexpected_b2_request");
  };
  const vault=await createB2ArtifactVault({
    applicationKeyId:"combined-key-id",applicationKey:"combined-key-secret",
    expectedBucketId:bucketId,expectedBucketName:bucketName,fetchImpl
  });
  const result=await vault.probe();
  assert.deepEqual(result,{connected:true,prefixScoped:true});
  assert.equal(calls.filter(call=>call.url.includes("b2_authorize_account")).length,2);
  assert.ok(calls.every(call=>call.options.headers.authorization==="Basic "+btoa("combined-key-id:combined-key-secret") ||
    call.options.headers.authorization==="account-token"));
});
