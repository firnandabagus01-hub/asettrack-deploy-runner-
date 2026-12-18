import test from "node:test";
import assert from "node:assert/strict";
import { createB2SourceVaultInspector } from "./b2-source-vault-inspector.js";

const config = {
  applicationKeyId: "safe-test-key-id",
  applicationKey: "safe-test-key-secret",
  expectedBucketId: "0123456789abcdef01234567",
  expectedBucketName: "palapa-devstudio-vault"
};

test("B2 authorization diagnostics preserve safe HTTP status and provider code", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({
    status: 401,
    code: "bad_auth_token",
    message: "do not expose this response detail or credentials"
  }), { status: 401, headers: { "content-type": "application/json" } });
  await assert.rejects(
    createB2SourceVaultInspector({ ...config, fetchImpl }),
    error => {
      assert.equal(error.message, "b2_inspector_provider_http_401_bad_auth_token");
      assert.equal(error.message.includes("credentials"), false);
      return true;
    }
  );
});

test("B2 authorization diagnostics omit unsafe provider error text", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({
    status: 403,
    code: "permission denied / secret-value",
    message: "sensitive provider response"
  }), { status: 403, headers: { "content-type": "application/json" } });
  await assert.rejects(
    createB2SourceVaultInspector({ ...config, fetchImpl }),
    error => {
      assert.equal(error.message, "b2_inspector_provider_http_403_unknown");
      assert.equal(error.message.includes("secret-value"), false);
      return true;
    }
  );
});


test("B2 inspector accepts provider read-only lifecycle and replication capabilities", async () => {
  const auth = {
    authorizationToken: "safe-test-authorization-token",
    apiInfo: { storageApi: {
      apiUrl: "https://api001.backblazeb2.com",
      downloadUrl: "https://f001.backblazeb2.com",
      allowed: {
        capabilities: ["listFiles", "readFiles", "readBucketLifecycleRules", "readBucketReplications"],
        buckets: [{ id: config.expectedBucketId, name: config.expectedBucketName }],
        namePrefix: "devstudio/source/"
      }
    } }
  };
  const fetchImpl = async () => new Response(JSON.stringify(auth), {
    status: 200, headers: { "content-type": "application/json" }
  });
  const inspector = await createB2SourceVaultInspector({ ...config, fetchImpl });
  assert.deepEqual(inspector.capabilities, ["listFiles", "readFiles"]);
});

test("B2 inspector continues to reject mutation capabilities", async () => {
  const auth = {
    authorizationToken: "safe-test-authorization-token",
    apiInfo: { storageApi: {
      apiUrl: "https://api001.backblazeb2.com",
      downloadUrl: "https://f001.backblazeb2.com",
      allowed: {
        capabilities: ["listFiles", "readFiles", "writeFiles"],
        buckets: [{ id: config.expectedBucketId, name: config.expectedBucketName }],
        namePrefix: "devstudio/source/"
      }
    } }
  };
  const fetchImpl = async () => new Response(JSON.stringify(auth), {
    status: 200, headers: { "content-type": "application/json" }
  });
  await assert.rejects(
    createB2SourceVaultInspector({ ...config, fetchImpl }),
    /b2_inspector_unsupported_capability_writefiles/
  );
});


test("B2 inspector accepts the complete documented non-mutating capability set", async () => {
  const readonly = [
    "listKeys", "listBuckets", "listAllBucketNames", "readBuckets",
    "readBucketRetentions", "readBucketEncryption",
    "listFiles", "readFiles", "shareFiles",
    "readFileLegalHolds", "readFileRetentions",
    "readBucketReplications", "readBucketNotifications", "readBucketLogging"
  ];
  const auth = {
    authorizationToken: "safe-test-authorization-token",
    apiInfo: { storageApi: {
      apiUrl: "https://api001.backblazeb2.com",
      downloadUrl: "https://f001.backblazeb2.com",
      allowed: {
        capabilities: readonly,
        buckets: [{ id: config.expectedBucketId, name: config.expectedBucketName }],
        namePrefix: "devstudio/source/"
      }
    } }
  };
  const fetchImpl = async () => new Response(JSON.stringify(auth), {
    status:  200, headers: { "content-type": "application/json" }
  });
  const inspector = await createB2SourceVaultInspector({ ...config, fetchImpl });
  assert.deepEqual(inspector.capabilities, ["listFiles", "readFiles"]);
});

test("B2 inspector rejects every documented mutating or governance-bypass capability", async () => {
  const mutations = [
    "writeKeys", "deleteKeys", "writeBuckets", "deleteBuckets",
    "writeBucketRetentions", "writeBucketEncryption",
    "writeFiles", "deleteFiles", "writeFileLegalHolds",
    "writeFileRetentions", "bypassGovernance",
    "writeBucketReplications", "writeBucketNotifications", "writeBucketLogging"
  ];
  for (const mutation of mutations) {
    const auth = {
      authorizationToken: "safe-test-authorization-token",
      apiInfo: { storageApi: {
        apiUrl: "https://api001.backblazeb2.com",
        downloadUrl: "https://f001.backblazeb2.com",
        allowed: {
          capabilities: ["listFiles", "readFiles", mutation],
          buckets: [{ id: config.expectedBucketId, name: config.expectedBucketName }],
          namePrefix: "devstudio/source/"
        }
      } }
    };
    const fetchImpl = async () => new Response(JSON.stringify(auth), {
      status: 200, headers: { "content-type": "application/json" }
    });
    await assert.rejects(
      createB2SourceVaultInspector({ ...config, fetchImpl }),
      new RegExp("b2_inspector_unsupported_capability_" + mutation.toLowerCase())
    );
  }
});
