import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { handleB2SourceTree } from "../src/b2-source-tree-handler.js";

globalThis.crypto ??= webcrypto;
const SESSION = { role: "admin", uid: "synthetic-admin" };
const CONTAINER = new Uint8Array([1, 2, 3, 4, 5]);
const DERIVED_KEY_B64 = Buffer.alloc(64, 7).toString("base64");

function makeZip(name = "ANDROID/README.md") {
  const encoded = new TextEncoder().encode(name);
  const local = new Uint8Array(30 + encoded.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(4, 20, true);
  lv.setUint16(26, encoded.length, true);
  local.set(encoded, 30);
  const central = new Uint8Array(46 + encoded.length);
  const cv = new DataView(central.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(4, 20, true);
  cv.setUint16(6, 20, true);
  cv.setUint16(28, encoded.length, true);
  central.set(encoded, 46);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, central.length, true);
  ev.setUint32(16, local.length, true);
  const zip = new Uint8Array(local.length + central.length + end.length);
  zip.set(local, 0); zip.set(central, local.length); zip.set(end, local.length + central.length);
  return zip;
}
async function digest(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    b => b.toString(16).padStart(2, "0")).join("");
}
function request(projectSlug = null, revisionId = null) {
  const query = projectSlug && revisionId
    ? "?project_slug=" + encodeURIComponent(projectSlug) + "&revision_id=" + encodeURIComponent(revisionId) : "";
  return new Request("https://devstudio.example/api/v1/admin/source-vault/tree" + query, {
    headers: { "cf-connecting-ip": "192.0.2.10" }
  });
}
function env(overrides = {}) {
  return {
    SOURCE_VAULT_DECRYPT_CHECK_ENABLED: "true",
    B2_SOURCE_BUNDLE_DERIVED_KEY_B64: DERIVED_KEY_B64,
    B2_SOURCE_BUNDLE_OBJECT_NAME: "devstudio/source/test-current.enc",
    B2_SOURCE_BUNDLE_SHA256: "0".repeat(64), B2_SOURCE_BUNDLE_BYTES: "7731064",
    B2_SOURCE_INSPECTION_APPLICATION_KEY_ID: "synthetic-key-id",
    B2_SOURCE_INSPECTION_APPLICATION_KEY: "synthetic-key",
    B2_SOURCE_EXPECTED_BUCKET_ID: "0123456789abcdef01234567",
    B2_SOURCE_EXPECTED_BUCKET_NAME: "palapa-devstudio-vault",
    API_RATE_LIMITER: { limit: async () => ({ success: true }) },
    ...overrides
  };
}

test("admin B2 source tree returns only safe path metadata", async () => {
  const response = await handleB2SourceTree({
    request: request(), env: env(), session: SESSION,
    inspectorFactory: async () => ({ readImmutable: async args => ({
      objectName: args.objectName, storedBytes: 7731064,
      sha256: args.expectedSha256, readbackVerified: true, bytes: new Uint8Array(CONTAINER)
    }) }),
    decrypt: async () => makeZip(),
    inspectZip: () => ({ ok: true, value: { entryCount: 1, uncompressedBytes: 0 } })
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.connected, true);
  assert.equal(body.readOnly, true);
  assert.deepEqual(body.paths, ["ANDROID/README.md"]);
  assert.equal(body.sourceContentsReturned, false);
  assert.equal(Object.hasOwn(body, "contents"), false);
});

test("B2 source tree overlays approved delta revisions for the selected project", async () => {
  const zip = makeZip();
  const archiveSha = await digest(zip);
  const DB = { prepare(sql) { return { bind() { return this; }, async first() {
    if (sql.includes("SELECT p.project_id,p.slug"))
      return { project_id: "project-android", slug: "asettrack-android" };
    return { container_object_key: "devstudio/source/base.enc",
      container_sha256: "0".repeat(64), container_bytes: 7731064, archive_sha256: archiveSha };
  }}; }};
  const response = await handleB2SourceTree({
    request: request("asettrack-android", "delta-1"), env: env({ DB }), session: SESSION,
    inspectorFactory: async () => ({ readImmutable: async args => ({
      objectName: args.objectName, storedBytes: 7731064,
      sha256: args.expectedSha256, readbackVerified: true, bytes: new Uint8Array(CONTAINER)
    }) }),
    decrypt: async () => zip,
    inspectZip: () => ({ ok: true, value: { entryCount: 1, uncompressedBytes: 0 } }),
    loadDeltaChain: async () => [{ patch: { files: [
      { path: "ANDROID/New.kt", operation: "create", content: "new file" }
    ]}}]
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.paths.includes("ANDROID/New.kt"));
  assert.equal(body.revisionId, "delta-1");
  assert.equal(body.appliedDeltas, 1);
});
test("B2 source tree is admin-only and rate-limited", async () => {
  const denied = await handleB2SourceTree({
    request: request(), env: env(), session: { ...SESSION, role: "viewer" }
  });
  assert.equal(denied.status, 403);
  const technician = await handleB2SourceTree({
    request: request(), env: env(), session: { ...SESSION, role: "operator" }
  });
  assert.equal(technician.status, 503, "technicians pass role authorization but missing B2 configuration remains fail-closed");
  const limited = await handleB2SourceTree({
    request: request(), env: env({ API_RATE_LIMITER: { limit: async () => ({ success: false }) } }),
    session: SESSION
  });
  assert.equal(limited.status, 429);
});

test("B2 source tree fails closed when archive safety inspection rejects", async () => {
  const response = await handleB2SourceTree({
    request: request(), env: env(), session: SESSION,
    inspectorFactory: async () => ({ readImmutable: async args => ({
      objectName: args.objectName, storedBytes: 7731064,
      sha256: args.expectedSha256, readbackVerified: true, bytes: new Uint8Array(CONTAINER)
    }) }),
    decrypt: async () => makeZip(),
    inspectZip: () => ({ ok: false, reason: "archive_sensitive_or_generated_content" })
  });
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), { error: "source_archive_rejected" });
});
