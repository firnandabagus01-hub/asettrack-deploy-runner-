import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { handleDvb2SourceBundleValidation } from "../src/dvb2-source-validation-handler.js";

globalThis.crypto ??= webcrypto;
const SESSION = { role: "admin", uid: "synthetic-admin", csrf: "csrf-synthetic-token" };
const ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
const CONTAINER = new Uint8Array([1, 2, 3, 4, 5]);
const DERIVED_KEY_B64 = Buffer.alloc(64, 7).toString("base64");

function request() {
  return new Request("https://devstudio.example/api/v1/admin/source-vault/validate-bundle", {
    method: "POST",
    headers: {
      origin: "https://devstudio.example",
      "x-csrf-token": SESSION.csrf,
      "cf-connecting-ip": "192.0.2.10"
    }
  });
}
function env(overrides = {}) {
  return {
    APP_ORIGIN: "https://devstudio.example",
    SOURCE_VAULT_DECRYPT_CHECK_ENABLED: "true",
    B2_SOURCE_BUNDLE_DERIVED_KEY_B64: DERIVED_KEY_B64,
    B2_SOURCE_INSPECTION_APPLICATION_KEY_ID: "synthetic-key-id",
    B2_SOURCE_INSPECTION_APPLICATION_KEY: "synthetic-key",
    B2_SOURCE_EXPECTED_BUCKET_ID: "0123456789abcdef01234567",
    B2_SOURCE_EXPECTED_BUCKET_NAME: "palapa-devstudio-vault",
    API_RATE_LIMITER: { limit: async () => ({ success: true }) },
    ...overrides
  };
}

test("admin DVB2 validation reads fixed B2 object and returns metadata only", async () => {
  let requested;
  const response = await handleDvb2SourceBundleValidation({
    request: request(), env: env(), session: SESSION,
    inspectorFactory: async options => {
      assert.equal(options.expectedBucketName, "palapa-devstudio-vault");
      return { readImmutable: async args => {
        requested = args;
        return {
          objectName: args.objectName, storedBytes: 7731064,
          sha256: args.expectedSha256, readbackVerified: true,
          bytes: new Uint8Array(CONTAINER)
        };
      }};
    },
    decrypt: async args => {
      assert.equal(args.derivedKeyBase64, DERIVED_KEY_B64);
      assert.deepEqual(args.containerBytes, CONTAINER);
      return new Uint8Array(ZIP);
    },
    inspectZip: bytes => ({ ok: true, value: { entryCount: 178, uncompressedBytes: 12345 } })
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.validated, true);
  assert.equal(body.sourceOfTruth, "backblaze-b2");
  assert.equal(body.archiveEntries, 178);
  assert.equal(body.sourceBytesReturned, false);
  assert.equal(Object.hasOwn(body, "archive"), false);
  assert.equal(requested.objectName, "devstudio/source/CURRENT-source-bundle-sanitized-20261217T080614Z-50006674928.enc");
  assert.equal(requested.expectedSha256, "0bb7e2e1ff6a70092967e45c3a0392abc6071befec6e334990a17355e3de9772");
});

test("DVB2 validation identifies safe stage when inspector initialization fails", async () => {
  const response = await handleDvb2SourceBundleValidation({
    request: request(), env: env(), session: SESSION,
    inspectorFactory: async () => { throw new TypeError("synthetic network failure"); }
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: "source_bundle_validation_b2_inspector_initialization_failed"
  });
});

test("DVB2 validation identifies safe stage when B2 object read fails", async () => {
  const response = await handleDvb2SourceBundleValidation({
    request: request(), env: env(), session: SESSION,
    inspectorFactory: async () => ({
      readImmutable: async () => { throw new TypeError("synthetic network failure"); }
    })
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: "source_bundle_validation_b2_object_read_failed"
  });
});

test("DVB2 validation remains disabled until the owner enables its feature flag", async () => {
  const response = await handleDvb2SourceBundleValidation({
    request: request(), env: env({ SOURCE_VAULT_DECRYPT_CHECK_ENABLED: "false" }),
    session: SESSION
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "source_validation_feature_disabled" });
});

test("DVB2 validation rejects non-admin and invalid source archives", async () => {
  const denied = await handleDvb2SourceBundleValidation({
    request: request(), env: env(), session: { ...SESSION, role: "operator" }
  });
  assert.equal(denied.status, 403);

  const invalid = await handleDvb2SourceBundleValidation({
    request: request(), env: env(), session: SESSION,
    inspectorFactory: async () => ({ readImmutable: async args => ({
      objectName: args.objectName, storedBytes: 11479816,
      sha256: args.expectedSha256, readbackVerified: true, bytes: new Uint8Array(CONTAINER)
    }) }),
    decrypt: async () => new Uint8Array([0x50, 0x4b, 0x00]),
    inspectZip: () => ({
      ok: false, reason: "archive_sensitive_or_generated_content",
      rejectedComponent: "build",
      excludedCandidates: [{ path: "android/local.properties", category: "secret_or_machine_local_configuration" }],
      excludedCandidateCount: 1,
      excludedCandidatesTruncated: false
    })
  });
  assert.equal(invalid.status, 422);
  assert.deepEqual(await invalid.json(), {
    error: "source_archive_rejected", reason: "archive_sensitive_or_generated_content",
    rejectedComponent: "build",
    excludedCandidates: [{ path: "android/local.properties", category: "secret_or_machine_local_configuration" }],
    excludedCandidateCount: 1,
    excludedCandidatesTruncated: false
  });
});

test("DVB2 validation rejects missing derived-key secret before contacting B2", async () => {
  let inspectorCalled = false;
  const response = await handleDvb2SourceBundleValidation({
    request: request(), env: env({ B2_SOURCE_BUNDLE_DERIVED_KEY_B64: "" }), session: SESSION,
    inspectorFactory: async () => { inspectorCalled = true; }
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "source_derived_key_secret_missing" });
  assert.equal(inspectorCalled, false);
});
