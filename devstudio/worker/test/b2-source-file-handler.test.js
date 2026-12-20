import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { handleB2SourceFile } from "../src/b2-source-file-handler.js";

globalThis.crypto ??= webcrypto;
const SESSION = { role: "admin", uid: "synthetic-admin" };
const DERIVED_KEY_B64 = Buffer.alloc(64, 7).toString("base64");
const CONTAINER = new Uint8Array([1, 2, 3, 4]);
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  return (crc ^ 0xffffffff) >>> 0;
}
function makeZip(name = "ANDROID/README.md", value = "# Source\nRead-only fixture\n") {
  const encoder = new TextEncoder();
  const encoded = encoder.encode(name), data = encoder.encode(value), crc = crc32(data);
  const local = new Uint8Array(30 + encoded.length + data.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true);
  lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true);
  lv.setUint16(26, encoded.length, true); local.set(encoded, 30); local.set(data, 30 + encoded.length);
  const central = new Uint8Array(46 + encoded.length);
  const cv = new DataView(central.buffer);
  cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
  cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
  cv.setUint16(28, encoded.length, true); central.set(encoded, 46);
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, 1, true); ev.setUint16(10, 1, true);
  ev.setUint32(12, central.length, true); ev.setUint32(16, local.length, true);
  const zip = new Uint8Array(local.length + central.length + end.length);
  zip.set(local); zip.set(central, local.length); zip.set(end, local.length + central.length);
  return zip;
}
async function digest(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    b => b.toString(16).padStart(2, "0")).join("");
}
function request(path = "ANDROID/README.md", projectSlug = null, revisionId = null) {
  const query = "path=" + encodeURIComponent(path) +
    (projectSlug && revisionId ? "&project_slug=" + encodeURIComponent(projectSlug) + "&revision_id=" + encodeURIComponent(revisionId) : "");
  return new Request("https://devstudio.example/api/v1/admin/source-vault/file?" + query, {
    headers: { "cf-connecting-ip": "192.0.2.10" }
  });
}
function env(overrides = {}) {
  return {
    SOURCE_VAULT_DECRYPT_CHECK_ENABLED: "true", B2_SOURCE_BUNDLE_DERIVED_KEY_B64: DERIVED_KEY_B64,
    B2_SOURCE_BUNDLE_OBJECT_NAME: "devstudio/source/test-current.enc",
    B2_SOURCE_BUNDLE_SHA256: "0".repeat(64), B2_SOURCE_BUNDLE_BYTES: "7731064",
    B2_SOURCE_INSPECTION_APPLICATION_KEY_ID: "synthetic-key-id",
    B2_SOURCE_INSPECTION_APPLICATION_KEY: "synthetic-key",
    B2_SOURCE_EXPECTED_BUCKET_ID: "0123456789abcdef01234567",
    B2_SOURCE_EXPECTED_BUCKET_NAME: "palapa-devstudio-vault",
    API_RATE_LIMITER: { limit: async () => ({ success: true }) }, ...overrides
  };
}
function dependencies(zip = makeZip()) {
  return {
    inspectorFactory: async () => ({ readImmutable: async args => ({
      storedBytes: 7731064, sha256: args.expectedSha256, readbackVerified: true, bytes: new Uint8Array(CONTAINER)
    }) }),
    decrypt: async () => zip,
    inspectZip: () => ({ ok: true, value: { entryCount: 1, uncompressedBytes: 100 } })
  };
}
test("admin can read bounded UTF-8 text from pinned B2 source without mutation", async () => {
  const response = await handleB2SourceFile({
    request: request(), env: env(), session: SESSION, ...dependencies()
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.path, "ANDROID/README.md");
  assert.equal(body.content, "# Source\nRead-only fixture\n");
  assert.equal(body.readOnly, true);
  assert.equal(body.sourceOfTruth, "backblaze-b2");
});
test("per-file reader denies non-admin and sensitive or backup paths", async () => {
  const denied = await handleB2SourceFile({
    request: request(), env: env(), session: { ...SESSION, role: "viewer" }, ...dependencies()
  });
  assert.equal(denied.status, 403);
  const secret = await handleB2SourceFile({
    request: request("ANDROID/04_PRODUCTION_WORK/app/google-services.json"),
    env: env(), session: SESSION, ...dependencies()
  });
  assert.equal(secret.status, 403);
  const backup = await handleB2SourceFile({
    request: request("WEBSITE/02_WORKING/src/App.jsx.bak.20261214"),
    env: env(), session: SESSION, ...dependencies()
  });
  assert.equal(backup.status, 403);
});
test("per-file reader fails closed on missing path and corrupted file checksum", async () => {
  const missing = await handleB2SourceFile({
    request: request("ANDROID/not-found.md"), env: env(), session: SESSION, ...dependencies()
  });
  assert.equal(missing.status, 404);
  const corruptZip = makeZip("ANDROID/README.md", "changed");
  const corrupted = new Uint8Array(corruptZip);
  // Mutate the stored file payload without changing the central CRC.
  const marker = new TextEncoder().encode("changed");
  const index = corrupted.findIndex((value, i) => value === marker[0] && marker.every((v, j) => corrupted[i + j] === v));
  corrupted[index] ^= 1;
  const response = await handleB2SourceFile({
    request: request(), env: env(), session: SESSION, ...dependencies(corrupted)
  });
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), { error: "source_file_integrity_failed" });
});
test("operator with project membership can read B2 source as granted by source.read capability", async () => {
  const zip = makeZip("ANDROID/README.md", "operator-readable source");
  const archiveSha = await digest(zip);
  const DB = { prepare(sql) { return { bind() { return this; }, async first() {
    if (sql.includes("SELECT p.project_id,p.slug")) return { project_id: "project-android", slug: "asettrack-android" };
    return { container_object_key: "devstudio/source/base.enc",
      container_sha256: "0".repeat(64), container_bytes: 7731064, archive_sha256: archiveSha };
  }}; }};
  const response = await handleB2SourceFile({
    request: request("ANDROID/README.md", "asettrack-android", "registered-1"),
    env: env({ DB }), session: { ...SESSION, role: "operator" }, ...dependencies(zip),
    loadDeltaChain: async () => []
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.content, "operator-readable source");
  assert.equal(body.revisionId, "registered-1");
});

test("serves the selected revision with approved immutable patch overlays", async () => {
  const zip = makeZip("ANDROID/README.md", "base content");
  const archiveSha = await digest(zip);
  const DB = { prepare(sql) { return { bind() { return this; }, async first() {
    if (sql.includes("SELECT p.project_id,p.slug")) return { project_id: "project-android", slug: "asettrack-android" };
    return { container_object_key: "devstudio/source/base.enc",
      container_sha256: "0".repeat(64), container_bytes: 7731064, archive_sha256: archiveSha };
  }}; }};
  const response = await handleB2SourceFile({
    request: request("ANDROID/README.md", "asettrack-android", "delta-1"),
    env: env({ DB }), session: { ...SESSION, role: "reviewer" },
    ...dependencies(zip),
    loadDeltaChain: async () => [{ patch: { files: [
      { path: "ANDROID/README.md", operation: "modify", content: "approved patch content" }
    ]}}]
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.content, "approved patch content");
  assert.equal(body.revisionId, "delta-1");
  assert.equal(body.appliedDeltas, 1);
});
test("per-file reader is rate limited", async () => {
  const response = await handleB2SourceFile({
    request: request(), env: env({ API_RATE_LIMITER: { limit: async () => ({ success: false }) } }),
    session: SESSION, ...dependencies()
  });
  assert.equal(response.status, 429);
});
