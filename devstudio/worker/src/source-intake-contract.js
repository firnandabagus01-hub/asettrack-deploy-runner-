import { inspectSourceZip } from "./source-zip-safety.js";

const encoder = new TextEncoder();

export const SOURCE_BUNDLE_MAX_BYTES = 50 * 1024 * 1024;
export const SOURCE_BUNDLE_CONTENT_TYPE = "application/zip";
export const SOURCE_BUNDLE_TARGETS = Object.freeze(["website", "android-group"]);

export function parseSourceIntakeHeaders(headers) {
  const lengthText = headers.get("content-length");
  const contentType = (headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const sourceSha256 = (headers.get("x-source-sha256") || "").trim().toLowerCase();
  const manifestSha256 = (headers.get("x-manifest-sha256") || "").trim().toLowerCase();
  const timestampText = headers.get("x-palapa-timestamp");
  const nonce = headers.get("x-palapa-nonce");
  const signature = (headers.get("x-palapa-signature") || "").trim().toLowerCase();

  if (!lengthText || !/^(0|[1-9][0-9]*)$/.test(lengthText))
    return { ok: false, reason: "content_length_invalid" };
  const contentLength = Number(lengthText);
  if (!Number.isSafeInteger(contentLength) || contentLength < 1 || contentLength > SOURCE_BUNDLE_MAX_BYTES)
    return { ok: false, reason: "content_length_out_of_range" };
  if (contentType !== SOURCE_BUNDLE_CONTENT_TYPE)
    return { ok: false, reason: "content_type_rejected" };
  if (!/^[a-f0-9]{64}$/.test(sourceSha256) || !/^[a-f0-9]{64}$/.test(manifestSha256))
    return { ok: false, reason: "sha256_header_invalid" };
  if (!timestampText || !/^[0-9]{10}$/.test(timestampText) ||
      !nonce || !/^[A-Za-z0-9_-]{32,128}$/.test(nonce) ||
      !/^[a-f0-9]{64}$/.test(signature))
    return { ok: false, reason: "request_auth_headers_invalid" };

  return { ok: true, value: Object.freeze({
    contentLength, contentType, sourceSha256, manifestSha256,
    timestamp: Number(timestampText), nonce, signature
  }) };
}

export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function verifySourceBundle({ headers, manifestBytes, archiveBytes, nowSeconds = Math.floor(Date.now() / 1000) }) {
  const parsed = parseSourceIntakeHeaders(headers);
  if (!parsed.ok) return parsed;
  const meta = parsed.value;

  if (!(archiveBytes instanceof Uint8Array) || archiveBytes.byteLength !== meta.contentLength)
    return { ok: false, reason: "archive_size_mismatch" };
  const zipSignature = archiveBytes.length >= 4 &&
    archiveBytes[0] === 0x50 && archiveBytes[1] === 0x4b &&
    ((archiveBytes[2] === 0x03 && archiveBytes[3] === 0x04) ||
     (archiveBytes[2] === 0x05 && archiveBytes[3] === 0x06) ||
     (archiveBytes[2] === 0x07 && archiveBytes[3] === 0x08));
  if (!zipSignature) return { ok: false, reason: "archive_format_rejected" };
  const archiveInspection = inspectSourceZip(archiveBytes);
  if (!archiveInspection.ok) return archiveInspection;
  if (!(manifestBytes instanceof Uint8Array) || manifestBytes.byteLength < 2 || manifestBytes.byteLength > 8 * 1024)
    return { ok: false, reason: "manifest_size_invalid" };
  if (Math.abs(nowSeconds - meta.timestamp) > 300)
    return { ok: false, reason: "request_timestamp_expired" };

  const [sourceSha256, manifestSha256] = await Promise.all([
    sha256Hex(archiveBytes), sha256Hex(manifestBytes)
  ]);
  if (sourceSha256 !== meta.sourceSha256) return { ok: false, reason: "source_sha256_mismatch" };
  if (manifestSha256 !== meta.manifestSha256) return { ok: false, reason: "manifest_sha256_mismatch" };

  let manifest;
  try { manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes)); }
  catch { return { ok: false, reason: "manifest_invalid_json" }; }

  const expectedKeys = ["archive_size", "manifest_version", "project_slug", "revision_id", "source_sha256", "target"];
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
      Object.keys(manifest).sort().join(",") !== expectedKeys.sort().join(",") ||
      manifest.manifest_version !== 1 ||
      typeof manifest.project_slug !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(manifest.project_slug) ||
      typeof manifest.revision_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(manifest.revision_id) ||
      !SOURCE_BUNDLE_TARGETS.includes(manifest.target) ||
      manifest.archive_size !== meta.contentLength ||
      manifest.source_sha256 !== sourceSha256)
    return { ok: false, reason: "manifest_fields_rejected" };

  return { ok: true, value: Object.freeze({
    manifest: Object.freeze({ ...manifest }),
    sourceSha256, manifestSha256,
    archiveBytes
  }) };
}

export async function verifySourceIntakeHmac({ method, pathname, headers, secret, nowSeconds = Math.floor(Date.now() / 1000) }) {
  const parsed = parseSourceIntakeHeaders(headers);
  if (!parsed.ok) return parsed;
  if (typeof secret !== "string" || secret.length < 32)
    return { ok: false, reason: "intake_secret_unavailable" };
  if (Math.abs(nowSeconds - parsed.value.timestamp) > 300)
    return { ok: false, reason: "request_timestamp_expired" };

  const canonical = [
    method.toUpperCase(), pathname, String(parsed.value.timestamp), parsed.value.nonce,
    parsed.value.sourceSha256, parsed.value.manifestSha256, String(parsed.value.contentLength)
  ].join("\n");
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const signature = Uint8Array.from(parsed.value.signature.match(/../g), pair => parseInt(pair, 16));
  const valid = await crypto.subtle.verify("HMAC", key, signature, encoder.encode(canonical));
  return valid ? { ok: true, value: Object.freeze({ nonce: parsed.value.nonce, timestamp: parsed.value.timestamp }) }
    : { ok: false, reason: "request_signature_invalid" };
}
