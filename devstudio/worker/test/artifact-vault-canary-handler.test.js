import test from "node:test";
import assert from "node:assert/strict";
import { handleArtifactVaultCanary } from "../src/artifact-vault-canary-handler.js";

const baseEnv = {
  DEVSTUDIO_OWNER_EMAIL: "owner@example.com",
  B2_ARTIFACT_UPLOAD_ENABLED: "true",
  B2_ARTIFACT_APPLICATION_KEY_ID: "key-id",
  B2_ARTIFACT_APPLICATION_KEY: "key-secret",
  B2_ARTIFACT_EXPECTED_BUCKET_ID: "14e9650daea37a5dad2a021d",
  B2_ARTIFACT_EXPECTED_BUCKET_NAME: "palapa-devstudio-vault",
  API_RATE_LIMITER: { limit: async () => ({ success: true }) },
  DB: { prepare: sql => ({ bind: (...args) => ({ run: async () => ({
    success: true, meta: { changes: 1 }, sql, args
  }) }) }) }
};
const request = () => new Request("https://devstudio.example/api/v1/admin/artifact-vault/canary", {
  method: "POST", headers: { "cf-connecting-ip": "192.0.2.1" }
});
const owner = { uid: "owner-uid", email: "owner@example.com", role: "admin" };

test("owner canary writes only under artifact prefix and verifies read-back before audit success", async () => {
  let upload;
  const result = await handleArtifactVaultCanary({ request: request(), env: baseEnv, session: owner,
    vaultFactory: async options => {
      assert.equal(options.applicationKeyId, "key-id");
      assert.equal(options.expectedBucketId, baseEnv.B2_ARTIFACT_EXPECTED_BUCKET_ID);
      return { putImmutable: async input => {
        upload = input;
        return { objectName: "devstudio/artifacts/artifact-canary/test-job/test-run-attempt-1-" +
          input.expectedSha256 + ".zip", readbackVerified: true,
          sha256: input.expectedSha256, storedBytes: input.bytes.byteLength };
      }};
    }
  });
  assert.equal(result.status, 201);
  const body = await result.json();
  assert.equal(body.status, "verified");
  assert.equal(body.prefix, "devstudio/artifacts/");
  assert.equal(body.readback_verified, true);
  assert.equal(body.deleted, false);
  assert.ok(body.sha256.match(/^[a-f0-9]{64}$/));
  assert.equal(upload.contentType, "application/zip");
  assert.equal(upload.projectId, "artifact-canary");
  assert.equal(upload.expectedSha256, body.sha256);
});

test("canary denies non-owner, missing activation, and failed read-back", async () => {
  const denied = await handleArtifactVaultCanary({ request: request(), env: baseEnv,
    session: { uid: "other", email: "other@example.com", role: "admin" } });
  assert.equal(denied.status, 403);
  const disabled = await handleArtifactVaultCanary({ request: request(),
    env: { ...baseEnv, B2_ARTIFACT_UPLOAD_ENABLED: "false" }, session: owner });
  assert.equal(disabled.status, 503);
  const mismatch = await handleArtifactVaultCanary({ request: request(), env: baseEnv, session: owner,
    vaultFactory: async () => ({ putImmutable: async input => ({
      objectName: "devstudio/artifacts/artifact-canary/test.zip",
      readbackVerified: false, sha256: input.expectedSha256, storedBytes: input.bytes.byteLength
    }) })
  });
  assert.equal(mismatch.status, 503);
});

test("canary enforces rate limit and records audit event only after verified read-back", async () => {
  let audited = 0;
  const limited = await handleArtifactVaultCanary({ request: request(),
    env: { ...baseEnv, API_RATE_LIMITER: { limit: async () => ({ success: false }) } },
    session: owner, vaultFactory: async () => { throw new Error("must_not_upload"); }
  });
  assert.equal(limited.status, 429);
  const env = { ...baseEnv, DB: { prepare: () => ({ bind: () => ({ run: async () => {
    audited += 1; return { meta: { changes: 1 } };
  } }) }) } };
  const result = await handleArtifactVaultCanary({ request: request(), env, session: owner,
    vaultFactory: async () => ({ putImmutable: async input => ({
      objectName: "devstudio/artifacts/artifact-canary/test-job/test-run-" + input.expectedSha256 + ".zip",
      readbackVerified: true, sha256: input.expectedSha256, storedBytes: input.bytes.byteLength
    }) })
  });
  assert.equal(result.status, 201);
  assert.equal(audited, 1);
});
