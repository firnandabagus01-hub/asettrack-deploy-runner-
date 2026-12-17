import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { handleB2SourceBundleDownload } from "./b2-source-bundle-download-handler.js";

globalThis.crypto ??= webcrypto;
const bytes = new Uint8Array([1, 2, 3, 4, 5]);
const sha = "74f81fe167d99b4cb41d6d0ccda82278caee9f3e2f7e9d7f7a4f2c2e6c8a1b5f";
async function actualSha(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", value)),
    b => b.toString(16).padStart(2, "0")).join("");
}
const env = { B2_SOURCE_INSPECTION_APPLICATION_KEY_ID: "source-id",
  B2_SOURCE_INSPECTION_APPLICATION_KEY: "source-key",
  B2_SOURCE_EXPECTED_BUCKET_ID: "bucket-id", B2_SOURCE_EXPECTED_BUCKET_NAME: "palapa-devstudio-vault",
  API_RATE_LIMITER: { limit: async () => ({ success: true }) } };
const request = () => new Request("https://devstudio.example/api/v1/admin/source-vault/download", {
  headers: { "cf-connecting-ip": "192.0.2.10" }
});
test("downloads only the SHA-verified encrypted B2 source object for admins", async () => {
  const expected = await actualSha(bytes);
  const response = await handleB2SourceBundleDownload({
    request: request(), env, session: { uid: "admin-1", role: "admin" },
    snapshot: { objectName: "devstudio/source/test.enc", expectedSha256: expected,
      expectedBytes: bytes.length, filename: "test.enc" },
    inspectorFactory: async () => ({ readImmutable: async () => ({
      bytes: new Uint8Array(bytes), storedBytes: bytes.length, sha256: expected, readbackVerified: true
    }) })
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-disposition"), 'attachment; filename="test.enc"');
  assert.equal(response.headers.get("x-checksum-sha256"), expected);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
});
test("source bundle download is admin-only", async () => {
  const response = await handleB2SourceBundleDownload({
    request: request(), env, session: { uid: "reviewer-1", role: "reviewer" }
  });
  assert.equal(response.status, 403);
});
test("rejects a source bundle whose bytes do not match the pinned digest", async () => {
  const response = await handleB2SourceBundleDownload({
    request: request(), env, session: { uid: "admin-1", role: "admin" },
    snapshot: { objectName: "devstudio/source/test.enc", expectedSha256: "0".repeat(64),
      expectedBytes: bytes.length, filename: "test.enc" },
    inspectorFactory: async () => ({ readImmutable: async () => ({
      bytes: new Uint8Array(bytes), storedBytes: bytes.length, sha256: "0".repeat(64), readbackVerified: true
    }) })
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "source_bundle_download_integrity_failed");
});
