import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { createB2PrivateSourceVault } from "./b2-private-source-vault.js";

const bucketId = "14e9650daea37a5dad2a021d";
const bucketName = "palapa-devstudio-vault";

function authResponse(capabilities = ["listFiles", "readFiles", "writeFiles"], namePrefix = "devstudio/source/") {
  return new Response(JSON.stringify({
    authorizationToken: "test-token",
    apiInfo: {
      storageApi: {
        apiUrl: "https://api001.backblazeb2.com",
        downloadUrl: "https://f001.backblazeb2.com",
        allowed: {
          capabilities,
          buckets: [{ id: bucketId, name: bucketName }],
          namePrefix
        }
      }
    }
  }), { status: 200, headers: { "content-type": "application/json" } });
}

test("accepts the existing devstudio/source key while exposing no delete operation", async () => {
  const vault = await createB2PrivateSourceVault({
    applicationKeyId: "test-key-id",
    applicationKey: "test-key",
    expectedBucketId: bucketId,
    expectedBucketName: bucketName,
    fetchImpl: async () => authResponse()
  });

  assert.deepEqual(vault.capabilities, ["listFiles", "readFiles", "writeFiles"]);
  assert.equal("delete" in vault, false);
  assert.equal("deleteFile" in vault, false);
  assert.equal("hideFile" in vault, false);
});

test("accepts harmless listBuckets metadata capability on scoped artifact keys", async () => {
  const writer = await createB2PrivateSourceVault({
    applicationKeyId: "writer-key-id",
    applicationKey: "writer-key",
    expectedBucketId: bucketId,
    expectedBucketName: bucketName,
    requiredNamePrefix: "devstudio/artifacts/",
    fetchImpl: async () => authResponse(
      ["listBuckets", "listFiles", "readFiles", "writeFiles"], "devstudio/artifacts/"
    )
  });
  const reader = await createB2PrivateSourceVault({
    applicationKeyId: "reader-key-id",
    applicationKey: "reader-key",
    expectedBucketId: bucketId,
    expectedBucketName: bucketName,
    requiredNamePrefix: "devstudio/artifacts/",
    requiredCapabilities: ["listFiles", "readFiles"],
    fetchImpl: async () => authResponse(
      ["listBuckets", "listFiles", "readFiles"], "devstudio/artifacts/"
    )
  });
  assert.deepEqual(writer.capabilities, ["listFiles", "readFiles", "writeFiles"]);
  assert.deepEqual(reader.capabilities, ["listFiles", "readFiles"]);
});

test("probes only the fixed B2 bucket and source prefix without exposing object names", async () => {
  let listRequest = null;
  const vault = await createB2PrivateSourceVault({
    applicationKeyId: "test-key-id",
    applicationKey: "test-key",
    expectedBucketId: bucketId,
    expectedBucketName: bucketName,
    fetchImpl: async (input, init = {}) => {
      const url = String(input);
      if (url.includes("b2_authorize_account")) return authResponse();
      if (url.includes("b2_list_file_names")) {
        listRequest = JSON.parse(init.body);
        return new Response(JSON.stringify({ files: [{ fileName: "private-name-hidden", fileId: "hidden" }] }), {
          status: 200, headers: { "content-type": "application/json" }
        });
      }
      throw new Error("probe_must_not_read_or_mutate_objects");
    }
  });

  assert.deepEqual(await vault.probe(), { connected: true, prefixScoped: true, authorizationOnly: false });
  assert.deepEqual(listRequest, {
    bucketId, prefix: "devstudio/source/", maxFileCount: 1
  });
  assert.equal("delete" in vault, false);
  assert.equal("hideFile" in vault, false);
});

test("rejects a prefix other than the existing devstudio/source scope", async () => {
  let fetchCalled = false;
  await assert.rejects(
    createB2PrivateSourceVault({
      applicationKeyId: "test-key-id",
      applicationKey: "test-key",
      expectedBucketId: bucketId,
      expectedBucketName: bucketName,
      requiredNamePrefix: "source-transfer/",
      fetchImpl: async () => { fetchCalled = true; return authResponse(); }
    }),
    /b2_private_source_vault_configuration_invalid/
  );
  assert.equal(fetchCalled, false);
});

test("distinguishes missing required capabilities from unexpected permissions", async () => {
  await assert.rejects(() => createB2PrivateSourceVault({
    applicationKeyId: "key-id",
    applicationKey: "key-secret",
    expectedBucketId: bucketId,
    expectedBucketName: bucketName,
    fetchImpl: async () => authResponse(["listFiles", "readFiles"])
  }), /b2_source_key_required_capability_missing/);
  await assert.rejects(() => createB2PrivateSourceVault({
    applicationKeyId: "key-id",
    applicationKey: "key-secret",
    expectedBucketId: bucketId,
    expectedBucketName: bucketName,
    fetchImpl: async () => authResponse(["listFiles", "readFiles", "writeFiles", "deleteFiles"])
  }), /b2_source_key_unexpected_capability_present/);
  await assert.rejects(() => createB2PrivateSourceVault({
    applicationKeyId: "test-key-id",
    applicationKey: "test-key",
    expectedBucketId: bucketId,
    expectedBucketName: bucketName,
    fetchImpl: async () => authResponse(["listFiles", "readFiles", "writeFiles", "listAllBucketNames"])
  }), /b2_source_key_unexpected_capability_present/);
});


function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function b2ReadFetch({ objectName, bytes }) {
  return async (input, init = {}) => {
    const url = String(input);
    if (url.includes("b2_authorize_account")) return authResponse();
    if (url.includes("b2_list_file_names")) {
      return new Response(JSON.stringify({
        files: [{
          fileName: objectName, fileId: "file-id-1",
          contentLength: bytes.byteLength, contentSha1: createHash("sha1").update(bytes).digest("hex"), action: "upload"
        }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("b2_download_file_by_id")) {
      const headers = {
        "content-length": String(bytes.byteLength),
        "x-bz-content-sha1": createHash("sha1").update(bytes).digest("hex"),
        "x-bz-file-id": "file-id-1"
      };
      if (init.method === "HEAD") return new Response(null, { status: 200, headers });
      if (init.headers?.range === "bytes=0-3") {
        return new Response(bytes.slice(0, 4), {
          status: 206,
          headers: { ...headers, "content-length": "4", "content-range": `bytes 0-3/${bytes.byteLength}` }
        });
      }
      return new Response(bytes, { status: 200, headers });
    }
    throw new Error("unexpected_test_request");
  };
}

test("reads immutable B2 object using the actual contentLength listing field", async () => {
  const objectName = "devstudio/source/test/source.zip";
  const bytes = new TextEncoder().encode("verified source bytes");
  const vault = await createB2PrivateSourceVault({
    applicationKeyId: "test-key-id",
    applicationKey: "test-key",
    expectedBucketId: bucketId,
    expectedBucketName: bucketName,
    fetchImpl: b2ReadFetch({ objectName, bytes })
  });

  const result = await vault.getImmutable({
    objectName, expectedSha256: sha256(bytes), maximumBytes: 1024
  });
  assert.equal(result.fileId, "file-id-1");
  assert.equal(result.storedBytes, bytes.byteLength);
  assert.equal(result.sha256, sha256(bytes));
  assert.equal(result.readbackVerified, true);
  assert.deepEqual(result.bytes, bytes);
});

test("reuses existing immutable B2 object using contentLength without uploading", async () => {
  const objectName = "devstudio/source/test/source.zip";
  const bytes = new TextEncoder().encode("already stored source bytes");
  const vault = await createB2PrivateSourceVault({
    applicationKeyId: "test-key-id",
    applicationKey: "test-key",
    expectedBucketId: bucketId,
    expectedBucketName: bucketName,
    fetchImpl: b2ReadFetch({ objectName, bytes })
  });

  const result = await vault.putImmutable({
    objectName, bytes, expectedSha256: sha256(bytes)
  });
  assert.equal(result.fileId, "file-id-1");
  assert.equal(result.storedBytes, bytes.byteLength);
  assert.equal(result.readbackVerified, true);
  assert.equal(result.reusedExisting, true);
});

test("inspects existing prefix objects read-only and reports hash plus container signature", async () => {
  const objectName = "devstudio/source/existing/encrypted-source.bin";
  const bytes = new Uint8Array([0x41, 0x54, 0x42, 0x31, 1, 2, 3, 4]);
  const vault = await createB2PrivateSourceVault({
    applicationKeyId: "test-key-id",
    applicationKey: "test-key",
    expectedBucketId: bucketId,
    expectedBucketName: bucketName,
    fetchImpl: b2ReadFetch({ objectName, bytes })
  });
  const result = await vault.inspectPrefix({ maximumObjects: 2, maximumTotalBytes: 1024 });
  assert.equal(result.objectCount, 1);
  assert.equal(result.totalBytes, bytes.byteLength);
  assert.equal(result.objects[0].objectName, objectName);
  assert.equal(result.objects[0].providerSha1, createHash("sha1").update(bytes).digest("hex"));
  assert.equal(result.objects[0].providerChecksumStatus, "reported_by_backblaze");
  assert.equal(result.objects[0].prefixBytesRead, 4);
  assert.equal(result.objects[0].fullContentHashed, false);
  assert.equal(result.objects[0].formatHint, "ATB1_ENCRYPTED_CONTAINER");
  assert.equal(result.objects[0].decrypted, false);
  assert.equal("sha256" in result.objects[0], false);
  assert.equal("bytes" in result.objects[0], false);
});

test("rejects source inspection limits outside strict bounds", async () => {
  const vault = await createB2PrivateSourceVault({
    applicationKeyId: "test-key-id",
    applicationKey: "test-key",
    expectedBucketId: bucketId,
    expectedBucketName: bucketName,
    fetchImpl: async () => authResponse()
  });
  await assert.rejects(vault.inspectPrefix({ maximumObjects: 11 }), /b2_source_inspection_limits_rejected/);
});



test("accepts the dedicated artifact prefix only when the B2 key is scoped to it", async () => {
  let listRequest = null;
  const vault = await createB2PrivateSourceVault({
    applicationKeyId: "artifact-key-id",
    applicationKey: "artifact-key",
    expectedBucketId: bucketId,
    expectedBucketName: bucketName,
    requiredNamePrefix: "devstudio/artifacts/",
    fetchImpl: async (input, init = {}) => {
      const url = String(input);
      if (url.includes("b2_authorize_account")) return authResponse(
        ["listFiles", "readFiles", "writeFiles"], "devstudio/artifacts/"
      );
      if (url.includes("b2_list_file_names")) {
        listRequest = JSON.parse(init.body);
        return new Response(JSON.stringify({ files: [] }), {
          status: 200, headers: { "content-type": "application/json" }
        });
      }
      throw new Error("artifact_prefix_probe_must_not_read_or_mutate_objects");
    }
  });

  assert.deepEqual(vault.capabilities, ["listFiles", "readFiles", "writeFiles"]);
  assert.deepEqual(await vault.probe(), { connected: true, prefixScoped: true, authorizationOnly: false });
  assert.deepEqual(listRequest, {
    bucketId, prefix: "devstudio/artifacts/", maxFileCount: 1
  });
  assert.equal("delete" in vault, false);
  assert.equal("deleteFile" in vault, false);
});
