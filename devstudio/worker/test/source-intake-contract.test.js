import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  SOURCE_BUNDLE_MAX_BYTES, parseSourceIntakeHeaders, sha256Hex,
  verifySourceBundle, verifySourceIntakeHmac
} from "../src/source-intake-contract.js";

globalThis.crypto ??= webcrypto;

const SECRET = "candidate-source-intake-hmac-secret-32-bytes-minimum";
const bytes = value => new TextEncoder().encode(value);
const zipBytes = value => new Uint8Array([0x50,0x4b,0x03,0x04,...bytes(value)]);
const hex = value => sha256Hex(bytes(value));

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

async function fixture(target = "website") {
  const archive = zipBytes("synthetic zip payload only; no project source");
  const manifest = bytes(JSON.stringify({
    manifest_version: 1, project_slug: "asettrack", revision_id: "rev-2026-12-16-a",
    target, archive_size: archive.byteLength, source_sha256: await sha256Hex(archive)
  }));
  return { archive, manifest, headers: await signedHeaders(archive, manifest) };
}

test("source intake accepts only a bounded ZIP with SHA-256 and signed request metadata", async () => {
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

test("source intake rejects oversized, malformed, and non-ZIP requests before accepting a body", async () => {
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
  const changedBytes = new Uint8Array(archive); changedBytes[0] ^= 1;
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
