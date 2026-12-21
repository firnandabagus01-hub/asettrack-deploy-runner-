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


test("B2 capsule part writer skips reader authorization but rejects read operations",async()=>{
  const bytes=new Uint8Array([1,2,3,4]);
  const sha1=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-1",bytes)),
    b=>b.toString(16).padStart(2,"0")).join("");
  const calls=[];
  const fetchImpl=async(url,options={})=>{
    const target=String(url);
    calls.push({target,options});
    if(target.includes("b2_authorize_account")) {
      assert.equal(options.headers.authorization,"Basic "+btoa("writer-key-id:artifact-key-secret"));
      return Response.json(writerAuthPayload);
    }
    if(target.includes("b2_get_upload_part_url"))
      return Response.json({uploadUrl:"https://pod-123.backblazeb2.com",authorizationToken:"part-upload-token"});
    if(target.startsWith("https://pod-123.backblazeb2.com/"))
      return Response.json({fileId:"4_z-large-file-123",partNumber:1,
        contentLength:bytes.byteLength,contentSha1:sha1});
    throw new Error("unexpected_b2_request:"+target);
  };
  const vault=await createB2ArtifactVault({
    applicationKeyId:"writer-key-id",applicationKey:"artifact-key-secret",
    expectedBucketId:bucketId,expectedBucketName:bucketName,fetchImpl,readerAccess:false
  });
  const receipt=await vault.uploadLargeFilePart({
    fileId:"4_z-large-file-123",partNumber:1,bytes,expectedSha1:sha1
  });
  assert.equal(receipt.contentSha1,sha1);
  assert.equal(calls.filter(call=>call.target.includes("b2_authorize_account")).length,1);
  await assert.rejects(()=>vault.probe(),/b2_artifact_reader_access_required/);
  assert.equal(calls.filter(call=>call.target.includes("b2_authorize_account")).length,1);
});

test("B2 artifact vault uploads Android large files through ordered native multipart calls",async()=>{
  const bytes=new Uint8Array([1,2,3,4,5,6]);
  const partSha=async value=>{
    const digest=await crypto.subtle.digest("SHA-1",value);
    return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
  };
  const sha1=await partSha(bytes);
  const wholeDigest=await crypto.subtle.digest("SHA-256",bytes);
  const wholeSha256=Array.from(new Uint8Array(wholeDigest),b=>b.toString(16).padStart(2,"0")).join("");
  const objectName="devstudio/artifacts/project-android/job-android-123/100000000099-attempt-1-"+ "a".repeat(64)+".apk";
  const calls=[];
  const fetchImpl=async(url,options={})=>{
    const target=String(url); calls.push({url:target,options});
    if(target.includes("b2_authorize_account"))
      return Response.json(options.headers.authorization==="Basic "+btoa("writer-key-id:artifact-key-secret")?writerAuthPayload:readerAuthPayload);
    if(target.includes("b2_list_file_names")) return Response.json({files:[]});
    if(target.includes("b2_start_large_file")) {
      const body=JSON.parse(options.body);
      assert.equal(body.fileName,objectName);
      return Response.json({fileId:"4_z-large-file-123",fileName:objectName,bucketId});
    }
    if(target.includes("b2_get_upload_part_url"))
      return Response.json({uploadUrl:"https://pod-123.backblazeb2.com",authorizationToken:"part-upload-token"});
    if(target.startsWith("https://pod-123.backblazeb2.com/"))
      return Response.json({fileId:"4_z-large-file-123",partNumber:1,contentLength:bytes.byteLength,contentSha1:sha1});
    if(target.includes("b2_finish_large_file")) {
      const body=JSON.parse(options.body);
      assert.deepEqual(body.partSha1Array,[sha1]);
      return Response.json({fileId:"4_z-large-file-123",fileName:objectName,
        contentLength:bytes.byteLength,contentType:"application/vnd.android.package-archive"});
    }
    if(target.includes("b2_download_file_by_id")) {
      assert.equal(options.headers.authorization,"reader-token");
      assert.equal(options.headers.range,"bytes=0-"+(bytes.byteLength-1));
      return new Response(bytes,{status:206,headers:{"content-length":String(bytes.byteLength)}});
    }
    throw new Error("unexpected_b2_request:"+target);
  };
  const vault=await createB2ArtifactVault({
    applicationKeyId:"writer-key-id",applicationKey:"artifact-key-secret",
    readerApplicationKeyId:"reader-key-id",readerApplicationKey:"reader-secret",
    expectedBucketId:bucketId,expectedBucketName:bucketName,fetchImpl
  });
  const started=await vault.startLargeFile({objectName,contentType:"application/vnd.android.package-archive",expectedBytes:bytes.byteLength});
  assert.equal(started.fileId,"4_z-large-file-123");
  const part=await vault.uploadLargeFilePart({fileId:started.fileId,partNumber:1,bytes,expectedSha1:sha1});
  assert.equal(part.contentSha1,sha1);
  const finished=await vault.finishLargeFile({fileId:started.fileId,parts:[part],expectedBytes:bytes.byteLength,expectedPartCount:1});
  assert.equal(finished.finished,true);
  assert.equal(finished.readbackVerified,false);
  const readback=await vault.readbackLargeFileParts({fileId:started.fileId,parts:[part],expectedBytes:bytes.byteLength,expectedSha256:wholeSha256});
  assert.equal(readback.readbackVerified,true);
  assert.equal(readback.verifiedBytes,bytes.byteLength);
  assert.equal(readback.sha256,wholeSha256);
  assert.equal(readback.verification,"independent-b2-range-readback-full-sha256-and-part-sha1");
  await assert.rejects(()=>vault.readbackLargeFileParts({fileId:started.fileId,parts:[part],
    expectedBytes:bytes.byteLength,expectedSha256:"0".repeat(64)}),/b2_artifact_large_file_readback_sha256_mismatch/);
  assert.equal(calls.filter(call=>call.url.includes("b2_start_large_file")).length,1);
  assert.equal(calls.filter(call=>call.url.includes("b2_get_upload_part_url")).length,1);
  assert.equal(calls.filter(call=>call.url.includes("b2_finish_large_file")).length,1);
  const upload=calls.find(call=>call.url.startsWith("https://pod-123.backblazeb2.com/"));
  assert.equal(upload.options.headers["x-bz-part-number"],"1");
  assert.equal(upload.options.headers["x-bz-content-sha1"],sha1);
});

test("B2 artifact vault streams a large immutable object when content-length is numeric",async()=>{
  const bytes=new Uint8Array([7,8,9,10,11]);
  const calls=[];
  const fetchImpl=async(url,options={})=>{
    calls.push({url:String(url),options});
    if(String(url).includes("b2_authorize_account"))
      return Response.json(options.headers.authorization==="Basic "+btoa("writer-key-id:artifact-key-secret")
        ? writerAuthPayload : readerAuthPayload);
    if(String(url).includes("b2_download_file_by_id")) {
      assert.equal(options.headers.authorization,"reader-token");
      assert.equal(new URL(String(url)).searchParams.get("fileId"),"4_z-large-file-123");
      return new Response(bytes,{status:200,headers:{"content-length":String(bytes.byteLength)}});
    }
    throw new Error("unexpected_b2_request:"+String(url));
  };
  const vault=await createB2ArtifactVault({
    applicationKeyId:"writer-key-id",applicationKey:"artifact-key-secret",
    readerApplicationKeyId:"reader-key-id",readerApplicationKey:"reader-secret",
    expectedBucketId:bucketId,expectedBucketName:bucketName,fetchImpl
  });
  const downloaded=await vault.downloadLargeFile({fileId:"4_z-large-file-123",maximumBytes:10});
  assert.equal(downloaded.contentLength,bytes.byteLength);
  assert.deepEqual(new Uint8Array(await new Response(downloaded.body).arrayBuffer()),bytes);
  assert.equal(calls.filter(call=>call.url.includes("b2_download_file_by_id")).length,1);
});

test("B2 multipart vault rejects incomplete, unordered, or size-mismatched part receipts",async()=>{
  const fetchImpl=async(url,options={})=>{
    if(String(url).includes("b2_authorize_account"))
      return Response.json(options.headers.authorization==="Basic "+btoa("writer-key-id:s")?writerAuthPayload:readerAuthPayload);
    if(String(url).includes("b2_finish_large_file"))
      return Response.json({fileId:"4_z-large-file-123",fileName:"devstudio/artifacts/p/j/r.apk",
        contentLength:4,contentType:"application/vnd.android.package-archive"});
    throw new Error("unexpected_b2_request");
  };
  const vault=await createB2ArtifactVault({applicationKeyId:"writer-key-id",applicationKey:"s",
    readerApplicationKeyId:"reader-key-id",readerApplicationKey:"reader-secret",
    expectedBucketId:bucketId,expectedBucketName:bucketName,fetchImpl});
  await assert.rejects(()=>vault.finishLargeFile({fileId:"4_z-large-file-123",
    parts:[{partNumber:2,contentLength:4,contentSha1:"a".repeat(40)}],
    expectedBytes:4,expectedPartCount:1}),/b2_artifact_large_file_parts_incomplete/);
  await assert.rejects(()=>vault.finishLargeFile({fileId:"4_z-large-file-123",
    parts:[{partNumber:1,contentLength:3,contentSha1:"a".repeat(40)}],
    expectedBytes:4,expectedPartCount:1}),/b2_artifact_large_file_size_mismatch/);
});
