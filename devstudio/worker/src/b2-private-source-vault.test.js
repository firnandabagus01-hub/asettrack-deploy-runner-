import test from "node:test";
import assert from "node:assert/strict";
import { createB2PrivateSourceVault } from "./b2-private-source-vault.js";

const bucketId = "14e9650daea37a5dad2a021d";
const bucketName = "palapa-devstudio-vault";

function authResponse(capabilities = ["listFiles", "readFiles", "writeFiles", "deleteFiles"], namePrefix = "devstudio/source/") {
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

test("rejects capabilities beyond the known existing key scope", async () => {
  await assert.rejects(
    createB2PrivateSourceVault({
      applicationKeyId: "test-key-id",
      applicationKey: "test-key",
      expectedBucketId: bucketId,
      expectedBucketName: bucketName,
      fetchImpl: async () => authResponse(["listFiles", "readFiles", "writeFiles", "deleteFiles", "listBuckets"])
    }),
    /b2_source_key_scope_rejected/
  );
});
