import test from "node:test";
import assert from "node:assert/strict";
import { createB2SourceVaultInspector } from "./b2-source-vault-inspector.js";

const expectedBucketId = "0123456789abcdef01234567";
const expectedBucketName = "palapa-devstudio-vault";

function authResponse({
  capabilities = ["listFiles", "readFiles"],
  bucketId = expectedBucketId,
  bucketName = expectedBucketName,
  namePrefix = "devstudio/source/"
} = {}) {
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

function createWith(options = {}) {
  return createB2SourceVaultInspector({
    applicationKeyId: "test-key-id",
    applicationKey: "test-key-secret",
    expectedBucketId,
    expectedBucketName,
    fetchImpl: async () => authResponse(options)
  });
}

test("accepts an exact read-only B2 key scoped to the expected bucket and prefix", async () => {
  const inspector = await createWith();
  assert.deepEqual(inspector.capabilities, ["listFiles", "readFiles"]);
  assert.equal(Object.isFrozen(inspector), true);
});

for (const capability of ["writeFiles", "deleteFiles", "writeBuckets", "listBuckets", "unknownCapability"]) {
  test(`rejects B2 inspector keys that also grant ${capability}`, async () => {
    await assert.rejects(
      createWith({ capabilities: ["listFiles", "readFiles", capability] }),
      /b2_inspector_key_scope_or_capabilities_rejected/
    );
  });
}

test("rejects a B2 key missing readFiles", async () => {
  await assert.rejects(
    createWith({ capabilities: ["listFiles"] }),
    /b2_inspector_key_scope_or_capabilities_rejected/
  );
});

test("rejects a B2 key missing listFiles", async () => {
  await assert.rejects(
    createWith({ capabilities: ["readFiles"] }),
    /b2_inspector_key_scope_or_capabilities_rejected/
  );
});

test("rejects a B2 key scoped to a different bucket", async () => {
  await assert.rejects(
    createWith({ bucketId: "aaaaaaaaaaaaaaaaaaaaaaaa" }),
    /b2_inspector_key_scope_or_capabilities_rejected/
  );
});

test("rejects a B2 key scoped to a different prefix", async () => {
  await assert.rejects(
    createWith({ namePrefix: "devstudio/" }),
    /b2_inspector_key_scope_or_capabilities_rejected/
  );
});
