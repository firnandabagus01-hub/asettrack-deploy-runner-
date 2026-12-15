import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const workflow = await readFile(
  new URL("../../../.github/workflows/build-local-source-ephemeral.yml", import.meta.url),
  "utf8"
);

test("local-source workflow is manual and uses only the public GitHub-hosted runner", () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /runs-on:\s*ubuntu-24\.04/);
  assert.doesNotMatch(workflow, /runs-on:\s*self-hosted/);
  assert.doesNotMatch(workflow, /actions\/checkout/);
});

test("source transfer is one-time, encrypted, checksum verified and never published as an artifact", () => {
  assert.match(workflow, /LOCAL_SOURCE_BUNDLE_URL/);
  assert.match(workflow, /LOCAL_SOURCE_BUNDLE_SHA256/);
  assert.match(workflow, /LOCAL_SOURCE_BUNDLE_PASSPHRASE/);
  assert.match(workflow, /aes-256-gcm/);
  assert.match(workflow, /scryptSync/);
  assert.match(workflow, /sha256sum/);
  assert.match(workflow, /CURRENT-source-bundle\.enc/);
  assert.match(workflow, /retention-days:\s*1/);
  assert.doesNotMatch(workflow, /upload-artifact[\s\S]{0,400}source\/android/);
  assert.doesNotMatch(workflow, /upload-artifact[\s\S]{0,400}source\/website/);
});

test("B2 backup requires exact bucket scope and read/write verification", () => {
  assert.match(workflow, /bucket_id != bucket\.id_/);
  assert.match(workflow, /"listBuckets", "readFiles", "writeFiles"/);
  assert.match(workflow, /download_file_by_name/);
  assert.match(workflow, /read-back checksum mismatch/);
});

test("Android build is Group Release with a temporary non-production certificate", () => {
  assert.match(workflow, /:app:testGroupReleaseUnitTest/);
  assert.match(workflow, /:app:assembleGroupRelease/);
  assert.match(workflow, /com\.palapa\.toserba\.group/);
  assert.match(workflow, /AsetTrack-Group-CI-TEST-ONLY\.apk/);
  assert.match(workflow, /NONPRODUCTION-EPHEMERAL/);
  assert.match(workflow, /group-ci-test\.jks/);
  assert.doesNotMatch(workflow, /PALAPA_PRODUCTION_KEY|KEYSTORE_BASE64|FIREBASE_SERVICE_ACCOUNT/);
});

test("workflow does not deploy production or create a release", () => {
  assert.doesNotMatch(workflow, /firebase-tools.*deploy|wrangler.*deploy|gh release create|publish-group-android-release/);
  assert.match(workflow, /Remove decrypted source, temporary key and transfer files/);
});
