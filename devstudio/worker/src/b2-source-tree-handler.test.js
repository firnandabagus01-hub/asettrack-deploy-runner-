import test from "node:test";
import assert from "node:assert/strict";
import { handleB2SourceTree } from "./b2-source-tree-handler.js";

const zip = Uint8Array.from(atob("UEsDBBQAAAAAAM1okV1WYQyNIAAAACAAAAAbAAAAQU5EUk9JRC9zcmMvTWFpbkFjdGl2aXR5Lmt0cGFja2FnZSB0ZXN0CmNsYXNzIE1haW5BY3Rpdml0eQpQSwECFAMUAAAAAADNaJFdVmEMjSAAAAAgAAAAGwAAAAAAAAAAAAAAgAEAAAAAQU5EUk9JRC9zcmMvTWFpbkFjdGl2aXR5Lmt0UEsFBgAAAAABAAEASQAAAFkAAAAAAA=="), c => c.charCodeAt(0));
const env = {
  SOURCE_VAULT_DECRYPT_CHECK_ENABLED: "true",
  B2_SOURCE_BUNDLE_DERIVED_KEY_B64: "test-derived-key",
  B2_SOURCE_BUNDLE_OBJECT_NAME: "devstudio/source/CURRENT-source-bundle-sanitized-test.enc",
  B2_SOURCE_BUNDLE_SHA256: "0bb7e2e1ff6a70092967e45c3a0392abc6071befec6e334990a17355e3de9772",
  B2_SOURCE_BUNDLE_BYTES: "7731064",
  B2_SOURCE_INSPECTION_APPLICATION_KEY_ID: "test-key-id",
  B2_SOURCE_INSPECTION_APPLICATION_KEY: "test-key",
  B2_SOURCE_EXPECTED_BUCKET_ID: "test-bucket-id",
  B2_SOURCE_EXPECTED_BUCKET_NAME: "test-bucket",
  API_RATE_LIMITER: { limit: async () => ({ success: true }) }
};
const request = (url = "https://devstudio.example/api/v1/admin/source-vault/tree") =>
  new Request(url, { method: "GET", headers: { "cf-connecting-ip": "192.0.2.10" } });
const inspectorFactory = async () => ({
  readImmutable: async () => ({
    readbackVerified: true,
    sha256: "0bb7e2e1ff6a70092967e45c3a0392abc6071befec6e334990a17355e3de9772",
    storedBytes: 7731064,
    bytes: new Uint8Array([1])
  })
});
const decrypt = async () => new Uint8Array(zip);
const inspectZip = () => ({ ok: true });

test("tester_readonly can read baseline source path metadata", async () => {
  const response = await handleB2SourceTree({
    request: request(), env, session: { uid: "tester-1", role: "tester_readonly" },
    inspectorFactory, decrypt, inspectZip
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.readOnly, true);
  assert.equal(body.sourceOfTruth, "backblaze-b2");
  assert.deepEqual(body.paths, ["ANDROID/src/MainActivity.kt"]);
  assert.equal(body.sourceContentsReturned, false);
});

test("viewer cannot read the source tree", async () => {
  const response = await handleB2SourceTree({
    request: request(), env, session: { uid: "viewer-1", role: "viewer" }
  });
  assert.equal(response.status, 403);
});

test("tester_readonly cannot request revision overlays", async () => {
  const response = await handleB2SourceTree({
    request: request("https://devstudio.example/api/v1/admin/source-vault/tree?project_slug=asettrack&revision_id=rev-1"),
    env, session: { uid: "tester-1", role: "tester_readonly" }
  });
  assert.equal(response.status, 403);
});
