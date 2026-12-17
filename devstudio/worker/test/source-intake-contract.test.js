import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  SOURCE_BUNDLE_MAX_BYTES, parseSourceIntakeHeaders, sha256Hex,
  verifySourceBundle, verifySourceIntakeHmac
} from "../src/source-intake-contract.js";
import { inspectSourceZip } from "../src/source-zip-safety.js";

globalThis.crypto ??= webcrypto;

const SECRET = "candidate-source-intake-hmac-secret-32-bytes-minimum";
const bytes = value => new TextEncoder().encode(value);

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(entries, overrides = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = bytes(entry.name);
    const data = bytes(entry.data ?? "");
    const crc = crc32(data);
    const compressed = entry.compressedSize ?? data.byteLength;
    const expanded = entry.uncompressedSize ?? data.byteLength;
    const flags = entry.flags ?? 0;
    const method = entry.method ?? 0;
    const local = new Uint8Array(30 + name.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true); lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true); lv.setUint32(18, compressed, true);
    lv.setUint32(22, expanded, true); lv.setUint16(26, name.length, true);
    local.set(name, 30); local.set(data, 30 + name.length);
    locals.push(local);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, entry.unix ? 0x0314 : 20, true);
    cv.setUint16(6, 20, true); cv.setUint16(8, flags, true); cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, compressed, true);
    cv.setUint32(24, expanded, true); cv.setUint16(28, name.length, true);
    cv.setUint32(38, entry.externalAttributes ?? (entry.unix ? (0x81a4 << 16) : 0), true);
    cv.setUint32(42, offset, true); central.set(name, 46);
    centrals.push(central);
    offset += local.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true); ev.setUint32(16, offset, true);
  const total = offset + centralSize + end.length;
  const result = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...locals, ...centrals, end]) { result.set(part, cursor); cursor += part.length; }
  if (overrides.corruptCentralSignature) result[offset] = 0;
  return result;
}

async function signedHeaders(archive, manifest, overrides = {}) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = "nonce_value_0123456789_abcdefghijklmnop";
  const sourceSha256 = await sha256Hex(archive);
  const manifestSha256 = await sha256Hex(manifest);
  const canonical = ["POST", "/api/v1/source-intake", timestamp, nonce,
    sourceSha256, manifestSha256, String(archive.byteLength)].join("\n");
  const key = await crypto.subtle.importKey("raw", bytes(SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes(canonical)));
  const signatureHex = Array.from(signature, b => b.toString(16).padStart(2, "0")).join("");
  return new Headers({
    "content-type": "application/zip",
    "content-length": String(archive.byteLength),
    "x-source-sha256": sourceSha256,
    "x-manifest-sha256": manifestSha256,
    "x-palapa-timestamp": timestamp,
    "x-palapa-nonce": nonce,
    "x-palapa-signature": signatureHex,
    ...overrides
  });
}

async function fixture(target = "website", archive = makeZip([{ name: "bundle.txt", data: "synthetic payload only; no project source" }])) {
  const manifest = bytes(JSON.stringify({
    manifest_version: 1, project_slug: "asettrack", revision_id: "rev-2026-12-16-a",
    target, archive_size: archive.byteLength, source_sha256: await sha256Hex(archive)
  }));
  return { archive, manifest, headers: await signedHeaders(archive, manifest) };
}

test("source intake accepts a bounded structurally valid ZIP with signed SHA-256 metadata", async () => {
  const { archive, manifest, headers } = await fixture();
  const parsed = parseSourceIntakeHeaders(headers);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.value.contentLength, archive.byteLength);
  const verified = await verifySourceBundle({ headers, manifestBytes: manifest, archiveBytes: archive });
  assert.equal(verified.ok, true);
  assert.equal(verified.value.manifest.target, "website");
  assert.equal(Object.isFrozen(verified.value.manifest), true);
  assert.equal((await verifySourceIntakeHmac({
    method: "POST", pathname: "/api/v1/source-intake", headers, secret: SECRET
  })).ok, true);
});

test("ZIP inspection rejects traversal, absolute paths, Windows paths, duplicate names, and symlinks", () => {
  for (const name of ["../escape.txt", "/root.txt", "C:/drive.txt", "folder\\escape.txt"])
    assert.equal(inspectSourceZip(makeZip([{ name, data: "x" }])).reason, "archive_unsafe_path");
  assert.equal(inspectSourceZip(makeZip([
    { name: "Readme.txt", data: "a" }, { name: "readme.TXT", data: "b" }
  ])).reason, "archive_duplicate_path");
  assert.equal(inspectSourceZip(makeZip([{
    name: "link", data: "target", unix: true, externalAttributes: (0xa1ff << 16) >>> 0
  }])).reason, "archive_symlink_entry");
});

test("ZIP inspection rejects encrypted, excessive-ratio, and oversized expanded entries", () => {
  assert.equal(inspectSourceZip(makeZip([{ name: "secret", data: "x", flags: 1 }])).reason,
    "archive_encrypted_entry");
  assert.equal(inspectSourceZip(makeZip([{
    name: "bomb.txt", data: "x", compressedSize: 1, uncompressedSize: 101
  }])).reason, "archive_compression_ratio_limit");
  assert.equal(inspectSourceZip(makeZip([{
    name: "huge.bin", data: "x", compressedSize: 1, uncompressedSize: 50 * 1024 * 1024 + 1
  }])).reason, "archive_entry_size_limit");
});

test("ZIP inspection rejects corrupt central directories and truncated/non-ZIP archives", () => {
  assert.equal(inspectSourceZip(new Uint8Array([0x50, 0x4b, 0x03, 0x04])).reason,
    "archive_structure_invalid");
  const valid = makeZip([{ name: "file.txt", data: "x" }], { corruptCentralSignature: true });
  assert.equal(inspectSourceZip(valid).reason, "archive_central_directory_invalid");
});


test("ZIP intake rejects secret files, local machine config, generated state, and backup debris", () => {
  const rejected = [
    ".env.local",
    "website/.env.production",
    "android/local.properties",
    "website/.npmrc",
    "website/.wrangler/state.json",
    "website/_backups/snapshot.zip",
    "website/backups/old.zip",
    "website/src/App.jsx.bak",
    "website/config.old"
  ];
  for (const name of rejected) {
    const result = inspectSourceZip(makeZip([{ name, data: "synthetic-only" }]));
    assert.equal(result.ok, false, name);
    assert.equal(result.reason, "archive_sensitive_or_generated_content", name);
  }
});

test("ZIP inspection reports every sensitive/generated candidate in one complete pass", () => {
  const names = [
    "android/local.properties",
    "android/.gradle/caches/state.bin",
    "android/app/build/outputs/app.apk",
    "website/node_modules/pkg/index.js",
    "website/dist/assets/app.js",
    "website/.env.production",
    "website/src/config.json.bak",
    "website/.wrangler/state.json",
    "website/coverage/report.txt",
    "website/_backups/old.zip"
  ];
  const result = inspectSourceZip(makeZip(names.map(name => ({ name, data: "synthetic-only" }))));
  assert.equal(result.ok, false);
  assert.equal(result.reason, "archive_sensitive_or_generated_content");
  assert.equal(result.excludedCandidateCount, names.length);
  assert.equal(result.excludedCandidatesTruncated, false);
  assert.deepEqual(result.excludedCandidates.map(item => item.path), names);
  assert.equal(result.excludedCandidates.find(item => item.path === "android/local.properties").category,
    "secret_or_machine_local_configuration");
  assert.equal(result.excludedCandidates.find(item => item.path === "website/node_modules/pkg/index.js").category,
    "generated_or_dependency_directory");
  assert.equal(result.excludedCandidates.find(item => item.path === "website/src/config.json.bak").category,
    "backup_or_temporary_file");
});

test("source intake rejects oversized and malformed request headers", async () => {
  const { headers } = await fixture();
  const wrongType = new Headers(headers); wrongType.set("content-type", "application/octet-stream");
  assert.equal(parseSourceIntakeHeaders(wrongType).reason, "content_type_rejected");
  const oversized = new Headers(headers); oversized.set("content-length", String(SOURCE_BUNDLE_MAX_BYTES + 1));
  assert.equal(parseSourceIntakeHeaders(oversized).reason, "content_length_out_of_range");
  const malformed = new Headers(headers); malformed.set("x-source-sha256", "not-a-hash");
  assert.equal(parseSourceIntakeHeaders(malformed).reason, "sha256_header_invalid");
});

test("source intake rejects changed archive bytes, manifest bytes, and mismatched archive size", async () => {
  const { archive, manifest, headers } = await fixture();
  const changedArchive = bytes("different synthetic archive");
  assert.equal((await verifySourceBundle({ headers, manifestBytes: manifest, archiveBytes: changedArchive })).reason,
    "archive_size_mismatch");
  const changedManifest = bytes("{}");
  assert.equal((await verifySourceBundle({ headers, manifestBytes: changedManifest, archiveBytes: archive })).reason,
    "manifest_sha256_mismatch");
  const changedBytes = new Uint8Array(archive); changedBytes[4] ^= 1;
  assert.equal((await verifySourceBundle({ headers, manifestBytes: manifest, archiveBytes: changedBytes })).reason,
    "source_sha256_mismatch");
});

test("source manifest rejects unknown targets, extra fields, and expired signed requests", async () => {
  const { archive, manifest, headers } = await fixture("android-debug");
  assert.equal((await verifySourceBundle({ headers, manifestBytes: manifest, archiveBytes: archive })).reason,
    "manifest_fields_rejected");
  assert.equal((await verifySourceIntakeHmac({
    method: "POST", pathname: "/api/v1/source-intake", headers, secret: SECRET,
    nowSeconds: Math.floor(Date.now() / 1000) + 301
  })).reason, "request_timestamp_expired");
  assert.equal((await verifySourceIntakeHmac({
    method: "POST", pathname: "/api/v1/source-intake", headers, secret: "short"
  })).reason, "intake_secret_unavailable");
});

test("source intake signature is bound to the method and exact route", async () => {
  const { headers } = await fixture();
  assert.equal((await verifySourceIntakeHmac({
    method: "GET", pathname: "/api/v1/source-intake", headers, secret: SECRET
  })).reason, "request_signature_invalid");
  assert.equal((await verifySourceIntakeHmac({
    method: "POST", pathname: "/api/v1/other", headers, secret: SECRET
  })).reason, "request_signature_invalid");
});

test("source intake rejects non-ZIP payloads even when size and digest match", async () => {
  const archive = bytes("not a zip archive");
  const manifest = bytes(JSON.stringify({
    manifest_version: 1, project_slug: "asettrack", revision_id: "rev-invalid-zip",
    target: "website", archive_size: archive.byteLength, source_sha256: await sha256Hex(archive)
  }));
  const headers = await signedHeaders(archive, manifest);
  assert.equal((await verifySourceBundle({ headers, manifestBytes: manifest, archiveBytes: archive })).reason,
    "archive_format_rejected");
});
