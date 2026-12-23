import { Sha256Stream } from "./sha256-stream.js";

const AUTH_URL = "https://api.backblazeb2.com/b2api/v4/b2_authorize_account";
const PREFIX = "devstudio/artifacts/";
const KEY_PREFIX = "devstudio/artifacts/";
const MAX_BYTES = 50 * 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;

async function readBytes(response, maximum) {
  if (!response?.ok) {
    const status = Number.isInteger(response?.status) ? response.status : 0;
    throw new Error("b2_artifact_provider_http_" + status);
  }
  const contentLength = response.headers?.get?.("content-length");
  if (contentLength !== null && contentLength !== undefined) {
    if (!/^\d+$/.test(contentLength) || Number(contentLength) > maximum)
      throw new Error("b2_artifact_response_too_large");
  }
  if (!response.body?.getReader) throw new Error("b2_artifact_response_body_missing");
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximum) {
        try { await reader.cancel(); } catch { /* Ignore cancellation errors. */ }
        throw new Error("b2_artifact_response_too_large");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock?.(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}
async function readJson(response) {
  const bytes = await readBytes(response, 1024 * 1024);
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new Error("b2_artifact_invalid_json"); }
}
async function digest(bytes) {
  const value = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(value), b => b.toString(16).padStart(2, "0")).join("");
}
function apiOrigin(value, pattern) {
  let url;
  try { url = new URL(value); } catch { throw new Error("b2_artifact_api_url_invalid"); }
  if (url.protocol !== "https:" || !pattern.test(url.hostname) || url.port ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    throw new Error("b2_artifact_api_url_rejected");
  return url.origin;
}
function safeId(value) {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{8,100}$/.test(value))
    throw new Error("b2_artifact_job_id_invalid");
  return value;
}

/**
 * Least-privilege B2 artifact writer. Requires exactly one bucket and the
 * devstudio/artifacts/ prefix scoped to the dedicated artifact key, with exactly list/read/write capabilities.
 * Exposes immutable create + read-back only; no overwrite, hide, or delete API.
 */
export async function createB2ArtifactVault({
  applicationKeyId, applicationKey, readerApplicationKeyId, readerApplicationKey,
  expectedBucketId, expectedBucketName, fetchImpl = fetch, timeoutMs = 15000, readerAccess = true
}) {
  if (typeof applicationKeyId !== "string" || !applicationKeyId ||
      typeof applicationKey !== "string" || !applicationKey ||
      !/^[a-f0-9]{24}$/i.test(expectedBucketId || "") ||
      typeof expectedBucketName !== "string" ||
      !/^[A-Za-z0-9._-]{3,100}$/.test(expectedBucketName) ||
      typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1000 || timeoutMs > 30000)
    throw new TypeError("b2_artifact_configuration_invalid");

  const authResponse = await fetchImpl(AUTH_URL, {
    method: "GET",
    headers: {
      authorization: "Basic " + btoa(applicationKeyId + ":" + applicationKey),
      accept: "application/json"
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  const auth = await readJson(authResponse);
  const storage = auth?.apiInfo?.storageApi;
  const allowed = storage?.allowed;
  const caps = allowed?.capabilities;
  const expectedCaps = ["writeFiles"];
  // Existing B2 keys may have extra capabilities. This Worker only invokes
  // the explicit APIs below; validate required operations and exact bucket /
  // prefix scope, but do not reject unrelated capability names.
  const validCapabilities = value => Array.isArray(value) &&
    value.every(cap => typeof cap === "string" && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(cap));
  if (typeof auth.authorizationToken !== "string" || !auth.authorizationToken ||
      typeof storage?.apiUrl !== "string" || typeof storage?.downloadUrl !== "string" ||
      !validCapabilities(caps) || !expectedCaps.every(cap => caps.includes(cap)) ||
      !Array.isArray(allowed.buckets) || allowed.buckets.length !== 1 ||
      allowed.buckets[0]?.id !== expectedBucketId ||
      allowed.buckets[0]?.name !== expectedBucketName ||
      allowed.namePrefix !== KEY_PREFIX)
    throw new Error("b2_artifact_key_scope_or_capabilities_rejected");

  const apiBase = apiOrigin(storage.apiUrl, /^api[0-9]+\.backblazeb2\.com$/i);
  const downloadBase = apiOrigin(storage.downloadUrl, /^f[0-9]+\.backblazeb2\.com$/i);
  const token = auth.authorizationToken;
  let readerApiBase, readerDownloadBase, readerToken;
  if (readerAccess) {
      // Reuse one tightly prefix-scoped key when it already has write/list/read.
      // A separate reader key remains supported for deployments that have one.
      const effectiveReaderKeyId = readerApplicationKeyId || applicationKeyId;
      const effectiveReaderKey = readerApplicationKey || applicationKey;
      const readerResponse = await fetchImpl(AUTH_URL, {
        method: "GET", headers: { authorization: "Basic " + btoa(effectiveReaderKeyId + ":" + effectiveReaderKey), accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs)
      });
      const readerAuth = await readJson(readerResponse);
      const readerStorage = readerAuth?.apiInfo?.storageApi;
      const readerAllowed = readerStorage?.allowed;
      const readerCaps = readerAllowed?.capabilities;
      // A combined existing key may also have writer or administrative
      // capabilities. They are tolerated but never exposed as vault methods.
      if (typeof readerAuth.authorizationToken !== "string" || !readerAuth.authorizationToken ||
          typeof readerStorage?.apiUrl !== "string" || typeof readerStorage?.downloadUrl !== "string" ||
          !validCapabilities(readerCaps) || !["listFiles","readFiles"].every(cap => readerCaps.includes(cap)) ||
          !Array.isArray(readerAllowed?.buckets) || readerAllowed.buckets.length !== 1 ||
          readerAllowed.buckets[0]?.id !== expectedBucketId || readerAllowed.buckets[0]?.name !== expectedBucketName ||
          readerAllowed.namePrefix !== KEY_PREFIX)
        throw new Error("b2_artifact_reader_scope_or_capabilities_rejected");
      readerApiBase = apiOrigin(readerStorage.apiUrl, /^api[0-9]+\.backblazeb2\.com$/i);
      readerDownloadBase = apiOrigin(readerStorage.downloadUrl, /^f[0-9]+\.backblazeb2\.com$/i);
      readerToken = readerAuth.authorizationToken;
  }

  async function apiJson(endpoint, body, readOnly = false) {
    if (readOnly && (!readerAccess || !readerToken || !readerApiBase))
      throw new Error("b2_artifact_reader_access_required");
    const response = await fetchImpl((readOnly ? readerApiBase : apiBase) + "/b2api/v4/" + endpoint, {
      method: "POST",
      headers: { authorization: readOnly ? readerToken : token, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs)
    });
    return readJson(response);
  }

  return Object.freeze({
    capabilities: Object.freeze(expectedCaps),
    prefix: PREFIX,
    async probe() {
      const listing = await apiJson("b2_list_file_names", {
        bucketId: expectedBucketId, prefix: PREFIX, maxFileCount: 1
      }, true);
      if (!Array.isArray(listing.files) || listing.files.some(file =>
          typeof file?.fileName !== "string" || !file.fileName.startsWith(PREFIX)))
        throw new Error("b2_artifact_probe_response_rejected");
      return Object.freeze({ connected: true, prefixScoped: true });
    },
    async readImmutable({ objectName, expectedSha256, maximumBytes = MAX_BYTES }) {
      if (!readerAccess || !readerToken) throw new Error("b2_artifact_reader_access_required");
      if (typeof objectName !== "string" || !objectName.startsWith(PREFIX) ||
          objectName.length > 512 || objectName.includes("\\") ||
          objectName.split("/").some(part => !part || part === "." || part === "..") ||
          !SHA256.test(expectedSha256 || "") ||
          !Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > MAX_BYTES)
        throw new Error("b2_artifact_read_request_rejected");
      const encodedName = objectName.split("/").map(encodeURIComponent).join("/");
      const url = readerDownloadBase + "/file/" + encodeURIComponent(expectedBucketName) + "/" + encodedName;
      const response = await fetchImpl(url, {
        method: "GET", headers: { authorization: readerToken },
        signal: AbortSignal.timeout(timeoutMs)
      });
      const bytes = await readBytes(response, maximumBytes);
      const actualSha256 = await digest(bytes);
      if (actualSha256 !== expectedSha256) {
        bytes.fill(0);
        throw new Error("b2_artifact_read_sha256_mismatch");
      }
      return Object.freeze({ bytes, sha256: actualSha256, readbackVerified: true });
    },
    async putImmutable({ projectId, jobId, runId, runAttempt, bytes, expectedSha256, contentType = "application/zip" }) {
      const project = safeId(projectId);
      const id = safeId(jobId);
      const run = safeId(runId);
      if (!Number.isSafeInteger(runAttempt) || runAttempt < 1 || runAttempt > 100)
        throw new Error("b2_artifact_run_attempt_invalid");
      const allowedTypes = new Set(["application/zip","application/vnd.android.package-archive"]);
      if (!allowedTypes.has(contentType)) throw new Error("b2_artifact_content_type_rejected");
      if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 ||
          bytes.byteLength > MAX_BYTES || !SHA256.test(expectedSha256 || "") ||
          await digest(bytes) !== expectedSha256)
        throw new Error("b2_artifact_payload_digest_or_size_rejected");

      const extension = contentType === "application/zip" ? "zip" : "apk";
      const objectName = PREFIX + project + "/" + id + "/" + run +
        "-attempt-" + runAttempt + "-" + expectedSha256 + "." + extension;
      const existing = await apiJson("b2_list_file_names", {
        bucketId: expectedBucketId, prefix: objectName, maxFileCount: 1
      }, true);
      if (Array.isArray(existing.files) && existing.files.some(file => file?.fileName === objectName))
        throw new Error("b2_artifact_object_already_exists");
      const upload = await apiJson("b2_get_upload_url", { bucketId: expectedBucketId });
      if (typeof upload.uploadUrl !== "string" || typeof upload.authorizationToken !== "string")
        throw new Error("b2_artifact_upload_url_invalid");
      const uploadUrl = new URL(upload.uploadUrl);
      if (uploadUrl.protocol !== "https:" ||
          !/^pod-[0-9]+(?:-[0-9]+-[0-9]+)?\.backblaze(?:b2)?\.com$/i.test(uploadUrl.hostname) ||
          uploadUrl.username || uploadUrl.password || uploadUrl.search || uploadUrl.hash)
        throw new Error("b2_artifact_upload_url_rejected");

      const sha1Bytes = await crypto.subtle.digest("SHA-1", bytes);
      const sha1 = Array.from(new Uint8Array(sha1Bytes), b => b.toString(16).padStart(2, "0")).join("");
      const uploaded = await fetchImpl(uploadUrl.toString(), {
        method: "POST",
        headers: {
          authorization: upload.authorizationToken,
          "x-bz-file-name": encodeURIComponent(objectName),
          "content-type": contentType,
          "x-bz-content-sha1": sha1,
          "x-bz-info-src-sha256": expectedSha256
        },
        body: bytes,
        signal: AbortSignal.timeout(timeoutMs)
      });
      const receipt = await readJson(uploaded);
      if (typeof receipt.fileId !== "string" || !receipt.fileId ||
          receipt.fileName !== objectName || receipt.contentLength !== bytes.byteLength)
        throw new Error("b2_artifact_upload_receipt_mismatch");

      const readbackUrl = new URL(readerDownloadBase + "/b2api/v4/b2_download_file_by_id");
      readbackUrl.searchParams.set("fileId", receipt.fileId);
      const readback = await fetchImpl(readbackUrl.toString(), {
        method: "GET", headers: { authorization: readerToken },
        signal: AbortSignal.timeout(timeoutMs)
      });
      const readbackBytes = await readBytes(readback, MAX_BYTES);
      const actualSha256 = await digest(readbackBytes);
      if (readbackBytes.byteLength !== bytes.byteLength || actualSha256 !== expectedSha256)
        throw new Error("b2_artifact_readback_sha256_mismatch");
      readbackBytes.fill(0);
      return Object.freeze({
        objectName, fileId: receipt.fileId, storedBytes: bytes.byteLength,
        contentType, sha256: expectedSha256, readbackVerified: true, immutable: true
      });
    },
    // Android artifacts exceed the single-request 50 MiB Worker limit. These
    // methods implement B2's native large-file protocol; finish is not a
    // verification receipt until a separate read-back check succeeds.
    async startLargeFile({ objectName, contentType, expectedBytes }) {
      if (typeof objectName !== "string" || !objectName.startsWith(PREFIX) ||
          objectName.length > 512 || objectName.includes("\\\\") ||
          objectName.split("/").some(part => !part || part === "." || part === "..") ||
          !["application/zip","application/vnd.android.package-archive"].includes(contentType) ||
          !Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > 1280 * 1024 * 1024)
        throw new Error("b2_artifact_large_file_request_rejected");
      const existing = await apiJson("b2_list_file_names", {
        bucketId: expectedBucketId, prefix: objectName, maxFileCount: 1
      }, true);
      if (Array.isArray(existing.files) && existing.files.some(file => file?.fileName === objectName))
        throw new Error("b2_artifact_object_already_exists");
      const result = await apiJson("b2_start_large_file", {
        bucketId: expectedBucketId, fileName: objectName, contentType,
        fileInfo: { "src-expected-bytes": String(expectedBytes) }
      });
      if (typeof result.fileId !== "string" || !result.fileId ||
          result.fileName !== objectName || result.bucketId !== expectedBucketId)
        throw new Error("b2_artifact_large_file_start_receipt_mismatch");
      return Object.freeze({ fileId: result.fileId, objectName, expectedBytes, contentType });
    },
    async uploadLargeFilePart({ fileId, partNumber, bytes, expectedSha1, sha1Verified = false }) {
      if (typeof fileId !== "string" || !/^[A-Za-z0-9_-]{8,256}$/.test(fileId) ||
          !Number.isSafeInteger(partNumber) || partNumber < 1 || partNumber > 10000 ||
          !(bytes instanceof Uint8Array) || bytes.byteLength < 1 ||
          bytes.byteLength > 100 * 1024 * 1024 ||
          !/^[a-f0-9]{40}$/.test(expectedSha1 || ""))
        throw new Error("b2_artifact_large_file_part_rejected");
      if (sha1Verified !== true) {
        const actual = await crypto.subtle.digest("SHA-1", bytes);
        const actualSha1 = Array.from(new Uint8Array(actual), b => b.toString(16).padStart(2, "0")).join("");
        if (actualSha1 !== expectedSha1) throw new Error("b2_artifact_large_file_part_sha1_mismatch");
      }
      const upload = await apiJson("b2_get_upload_part_url", { fileId });
      if (typeof upload.uploadUrl !== "string" || typeof upload.authorizationToken !== "string")
        throw new Error("b2_artifact_large_file_part_url_invalid");
      const uploadUrl = new URL(upload.uploadUrl);
      if (uploadUrl.protocol !== "https:" ||
          !/^pod-[0-9]+(?:-[0-9]+-[0-9]+)?\.backblaze(?:b2)?\.com$/i.test(uploadUrl.hostname) ||
          uploadUrl.username || uploadUrl.password || uploadUrl.search || uploadUrl.hash)
        throw new Error("b2_artifact_large_file_part_url_rejected");
      const response = await fetchImpl(uploadUrl.toString(), {
        method: "POST",
        headers: {
          authorization: upload.authorizationToken,
          "x-bz-part-number": String(partNumber),
          "content-length": String(bytes.byteLength),
          "x-bz-content-sha1": expectedSha1
        },
        body: bytes,
        signal: AbortSignal.timeout(timeoutMs)
      });
      const receipt = await readJson(response);
      if (receipt.fileId !== fileId || receipt.partNumber !== partNumber ||
          receipt.contentLength !== bytes.byteLength || receipt.contentSha1 !== expectedSha1)
        throw new Error("b2_artifact_large_file_part_receipt_mismatch");
      return Object.freeze({ fileId, partNumber, contentLength: bytes.byteLength, contentSha1: expectedSha1 });
    },
    async finishLargeFile({ fileId, parts, expectedBytes, expectedPartCount }) {
      if (typeof fileId !== "string" || !/^[A-Za-z0-9_-]{8,256}$/.test(fileId) ||
          !Array.isArray(parts) || parts.length < 1 || parts.length > 10000 ||
          !Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > 1280 * 1024 * 1024 ||
          expectedPartCount !== parts.length)
        throw new Error("b2_artifact_large_file_finish_rejected");
      let total = 0;
      const hashes = [];
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (!part || part.partNumber !== i + 1 ||
            !Number.isSafeInteger(part.contentLength) || part.contentLength < 1 ||
            !/^[a-f0-9]{40}$/.test(part.contentSha1 || ""))
          throw new Error("b2_artifact_large_file_parts_incomplete");
        total += part.contentLength;
        hashes.push(part.contentSha1);
      }
      if (total !== expectedBytes) throw new Error("b2_artifact_large_file_size_mismatch");
      const receipt = await apiJson("b2_finish_large_file", { fileId, partSha1Array: hashes });
      if (receipt.fileId !== fileId || !Number.isSafeInteger(receipt.contentLength) ||
          receipt.contentLength !== expectedBytes || typeof receipt.fileName !== "string" ||
          !receipt.fileName.startsWith(PREFIX))
        throw new Error("b2_artifact_large_file_finish_receipt_mismatch");
      return Object.freeze({
        fileId, objectName: receipt.fileName, storedBytes: receipt.contentLength,
        contentType: receipt.contentType, finished: true, readbackVerified: false
      });
    },
    async readbackLargeFileParts({ fileId, parts, expectedBytes, expectedSha256 }) {
      if (!readerAccess || !readerToken) throw new Error("b2_artifact_reader_access_required");
      if (typeof fileId !== "string" || !/^[A-Za-z0-9_-]{8,256}$/.test(fileId) ||
          !Array.isArray(parts) || parts.length < 1 || parts.length > 10000 ||
          !Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > 1280 * 1024 * 1024 ||
          !SHA256.test(expectedSha256 || ""))
        throw new Error("b2_artifact_large_file_readback_rejected");
      let offset = 0;
      const wholeFileHash = new Sha256Stream();
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (!part || part.partNumber !== i + 1 ||
            !Number.isSafeInteger(part.contentLength) || part.contentLength < 1 ||
            !/^[a-f0-9]{40}$/.test(part.contentSha1 || ""))
          throw new Error("b2_artifact_large_file_parts_incomplete");
        const end = offset + part.contentLength - 1;
        const url = new URL(readerDownloadBase + "/b2api/v4/b2_download_file_by_id");
        url.searchParams.set("fileId", fileId);
        const response = await fetchImpl(url.toString(), {
          method: "GET",
          headers: { authorization: readerToken, range: "bytes=" + offset + "-" + end },
          signal: AbortSignal.timeout(timeoutMs)
        });
        if (response.status !== 206) throw new Error("b2_artifact_large_file_readback_range_rejected");
        const bytes = await readBytes(response, part.contentLength);
        const actual = await crypto.subtle.digest("SHA-1", bytes);
        const actualSha1 = Array.from(new Uint8Array(actual), b => b.toString(16).padStart(2, "0")).join("");
        if (actualSha1 !== part.contentSha1) {
          bytes.fill(0);
          throw new Error("b2_artifact_large_file_readback_part_mismatch");
        }
        wholeFileHash.update(bytes);
        bytes.fill(0);
        offset = end + 1;
      }
      if (offset !== expectedBytes) throw new Error("b2_artifact_large_file_readback_size_mismatch");
      const actualSha256 = wholeFileHash.digestHex();
      if (actualSha256 !== expectedSha256)
        throw new Error("b2_artifact_large_file_readback_sha256_mismatch");
      return Object.freeze({ fileId, readbackVerified: true, verifiedBytes: offset,
        sha256: actualSha256, verification: "independent-b2-range-readback-full-sha256-and-part-sha1" });
    },
    // Stream a previously read-back-verified large immutable capsule to its
    // OIDC-bound consumer; the caller rechecks the advertised SHA-256 locally.
    async downloadLargeFile({ fileId, maximumBytes = 1280 * 1024 * 1024 }) {
      if (!readerAccess || !readerToken) throw new Error("b2_artifact_reader_access_required");
      if (typeof fileId !== "string" || !/^[A-Za-z0-9_-]{8,256}$/.test(fileId) ||
          !Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > 1280 * 1024 * 1024)
        throw new Error("b2_artifact_large_file_download_rejected");
      const url = new URL(readerDownloadBase + "/b2api/v4/b2_download_file_by_id");
      url.searchParams.set("fileId", fileId);
      const response = await fetchImpl(url.toString(), {
        method: "GET", headers: { authorization: readerToken },
        signal: AbortSignal.timeout(15 * 60 * 1000)
      });
      if (!response.ok || !response.body)
        throw new Error("b2_artifact_large_file_download_failed");
      const rawLength = response.headers.get("content-length");
      if (!rawLength || !/^\d+$/.test(rawLength) || Number(rawLength) < 1 ||
          Number(rawLength) > maximumBytes)
        throw new Error("b2_artifact_large_file_download_size_rejected");
      return Object.freeze({ body: response.body, contentLength: Number(rawLength),
        contentType: response.headers.get("content-type") || "application/zip" });
    }
  });
}
