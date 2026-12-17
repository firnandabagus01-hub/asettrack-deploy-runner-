const AUTH_URL = "https://api.backblazeb2.com/b2api/v4/b2_authorize_account";
const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
const MAX_PROVIDER_RESPONSE_BYTES = 1024 * 1024;
const BUCKET_ID = /^[a-f0-9]{24}$/i;
const SHA256 = /^[a-f0-9]{64}$/;

async function boundedBytes(response, maximum) {
  if (!response?.ok) throw new Error("b2_source_provider_request_failed");
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > maximum) throw new Error("b2_source_response_too_large");
  if (!response.body?.getReader) {
    const value = new Uint8Array(await response.arrayBuffer());
    if (value.byteLength > maximum) throw new Error("b2_source_response_too_large");
    return value;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximum) {
        await reader.cancel();
        throw new Error("b2_source_response_too_large");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock?.(); }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
}

async function boundedJson(response) {
  const bytes = await boundedBytes(response, MAX_PROVIDER_RESPONSE_BYTES);
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new Error("b2_source_provider_invalid_json"); }
}

function validHttpsApi(value, pattern) {
  let url;
  try { url = new URL(value); } catch { throw new Error("b2_source_api_url_invalid"); }
  if (url.protocol !== "https:" || !pattern.test(url.hostname) || url.port ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    throw new Error("b2_source_api_url_rejected");
  return url.origin;
}

async function digestHex(algorithm, bytes) {
  const digest = await crypto.subtle.digest(algorithm, bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

async function streamedDigestAndSignature(response, maximum) {
  if (!response?.ok) throw new Error("b2_source_provider_request_failed");
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > maximum)
    throw new Error("b2_source_response_too_large");
  if (!response.body?.tee || typeof crypto.DigestStream !== "function")
    throw new Error("b2_source_streaming_digest_unavailable");

  const [hashBody, signatureBody] = response.body.tee();
  const digestStream = new crypto.DigestStream("SHA-256");
  let total = 0;
  const bounded = new TransformStream({
    transform(chunk, controller) {
      total += chunk.byteLength;
      if (total > maximum) throw new Error("b2_source_response_too_large");
      controller.enqueue(chunk);
    }
  });
  const digestDone = hashBody.pipeThrough(bounded).pipeTo(digestStream);
  const reader = signatureBody.getReader();
  const firstBytes = [];
  try {
    while (firstBytes.length < 4) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const byte of value) {
        if (firstBytes.length < 4) firstBytes.push(byte);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock?.();
  }
  await digestDone;
  const digest = await digestStream.digest;
  return Object.freeze({
    totalBytes: total,
    sha256: Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join(""),
    signatureHex: firstBytes.map(b => b.toString(16).padStart(2, "0")).join("")
  });
}

function safeObjectName(value, prefix) {
  if (typeof value !== "string" || !value.startsWith(prefix) ||
      value.length > 512 || value.includes("..") || value.startsWith("/") ||
      !/^[A-Za-z0-9/_.-]+$/.test(value)) throw new TypeError("b2_source_object_name_rejected");
  return value;
}

/**
 * Dedicated private source-vault client, separate from the read-only inventory key.
 * It requires a single bucket and exact prefix; only list/read/write operations are exposed.
 * It has no delete operation and reports success only after file-ID read-back hashing.
 */
export async function createB2PrivateSourceVault({
  applicationKeyId, applicationKey, expectedBucketId, expectedBucketName,
  requiredNamePrefix = "devstudio/source/", fetchImpl = fetch, timeoutMs = 15000
}) {
  if (typeof applicationKeyId !== "string" || !applicationKeyId ||
      typeof applicationKey !== "string" || !applicationKey ||
      !BUCKET_ID.test(expectedBucketId || "") ||
      typeof expectedBucketName !== "string" || !/^[A-Za-z0-9._-]{3,100}$/.test(expectedBucketName) ||
      typeof requiredNamePrefix !== "string" || requiredNamePrefix !== "devstudio/source/" ||
      typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1000 || timeoutMs > 30000)
    throw new TypeError("b2_private_source_vault_configuration_invalid");

  const authResponse = await fetchImpl(AUTH_URL, {
    method: "GET",
    headers: {
      authorization: "Basic " + btoa(applicationKeyId + ":" + applicationKey),
      accept: "application/json"
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  const auth = await boundedJson(authResponse);
  const storage = auth?.apiInfo?.storageApi;
  const allowed = storage?.allowed;
  const capabilities = allowed?.capabilities;
  if (typeof auth.authorizationToken !== "string" || !auth.authorizationToken ||
      typeof storage?.apiUrl !== "string" || typeof storage?.downloadUrl !== "string" ||
      !Array.isArray(capabilities) ||
      !["listFiles", "readFiles", "writeFiles"].every(capability => capabilities.includes(capability)) ||
      // Existing owner-managed key also carries deleteFiles. The adapter deliberately
      // tolerates that known capability for compatibility, but never exposes or calls
      // a delete operation. This is not equivalent to a least-privilege B2 key.
      capabilities.some(capability => !["listFiles", "readFiles", "writeFiles", "deleteFiles"].includes(capability)) ||
      !Array.isArray(allowed.buckets) || allowed.buckets.length !== 1 ||
      allowed.buckets[0]?.id !== expectedBucketId ||
      allowed.buckets[0]?.name !== expectedBucketName ||
      allowed.namePrefix !== requiredNamePrefix)
    throw new Error("b2_source_key_scope_rejected");

  const apiBase = validHttpsApi(storage.apiUrl, /^api[0-9]+\.backblazeb2\.com$/i);
  const downloadBase = validHttpsApi(storage.downloadUrl, /^f[0-9]+\.backblazeb2\.com$/i);
  const authToken = auth.authorizationToken;

  async function apiJson(endpoint, body) {
    const response = await fetchImpl(apiBase + "/b2api/v4/" + endpoint, {
      method: "POST",
      headers: { authorization: authToken, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });
    return boundedJson(response);
  }

  return Object.freeze({
    capabilities: Object.freeze(["listFiles", "readFiles", "writeFiles"]),
    // A bounded, read-only live connectivity probe. It never returns object names
    // and cannot list outside the fixed bucket/prefix or mutate provider state.
    async probe() {
      const listing = await apiJson("b2_list_file_names", {
        bucketId: expectedBucketId, prefix: requiredNamePrefix, maxFileCount: 1
      });
      if (!Array.isArray(listing.files)) throw new Error("b2_source_probe_response_invalid");
      return Object.freeze({ connected: true, prefixScoped: true });
    },
    async getImmutable({ objectName, expectedSha256, maximumBytes = MAX_ARCHIVE_BYTES }) {
      const name = safeObjectName(objectName, requiredNamePrefix);
      if (!SHA256.test(expectedSha256 || "") || !Number.isSafeInteger(maximumBytes) ||
          maximumBytes < 1 || maximumBytes > MAX_ARCHIVE_BYTES)
        throw new Error("b2_source_read_configuration_invalid");
      const listing = await apiJson("b2_list_file_names", {
        bucketId: expectedBucketId, startFileName: name, prefix: name, maxFileCount: 100
      });
      const matches = Array.isArray(listing.files)
        ? listing.files.filter(file => file?.fileName === name && file.action !== "hide")
        : [];
      if (matches.length !== 1 || typeof matches[0].fileId !== "string" || !matches[0].fileId ||
          !Number.isSafeInteger(Number(matches[0].contentLength)) ||
          Number(matches[0].contentLength) < 0 || Number(matches[0].contentLength) > maximumBytes)
        throw new Error("b2_source_object_not_unique_or_size_rejected");
      const readbackUrl = new URL(downloadBase + "/b2api/v4/b2_download_file_by_id");
      readbackUrl.searchParams.set("fileId", matches[0].fileId);
      const readback = await fetchImpl(readbackUrl.toString(), {
        method: "GET", headers: { authorization: authToken },
        signal: AbortSignal.timeout(timeoutMs)
      });
      const readbackBytes = await boundedBytes(readback, maximumBytes);
      if (readbackBytes.byteLength !== Number(matches[0].contentLength) ||
          await digestHex("SHA-256", readbackBytes) !== expectedSha256)
        throw new Error("b2_source_readback_digest_mismatch");
      return Object.freeze({
        fileId: matches[0].fileId, objectName: name,
        storedBytes: readbackBytes.byteLength, sha256: expectedSha256,
        bytes: readbackBytes, readbackVerified: true
      });
    },
    // Read-only inventory and hashing of a tightly bounded set of existing objects.
    // No object bytes leave the Worker; no B2 or D1 mutation is performed.
    async inspectPrefix({ maximumObjects = 10, maximumTotalBytes = MAX_ARCHIVE_BYTES } = {}) {
      if (!Number.isSafeInteger(maximumObjects) || maximumObjects < 1 || maximumObjects > 10 ||
          !Number.isSafeInteger(maximumTotalBytes) || maximumTotalBytes < 1 ||
          maximumTotalBytes > MAX_ARCHIVE_BYTES)
        throw new Error("b2_source_inspection_limits_rejected");
      const listing = await apiJson("b2_list_file_names", {
        bucketId: expectedBucketId, prefix: requiredNamePrefix, maxFileCount: 1000
      });
      if (!Array.isArray(listing.files) || listing.nextFileName)
        throw new Error("b2_source_inspection_listing_incomplete");
      const files = listing.files.filter(file => file?.action !== "hide");
      if (files.length > maximumObjects) throw new Error("b2_source_inspection_object_count_exceeded");
      let totalBytes = 0;
      const inspected = [];
      for (const file of files) {
        const name = safeObjectName(file?.fileName, requiredNamePrefix);
        const size = Number(file?.contentLength);
        if (typeof file.fileId !== "string" || !file.fileId ||
            !Number.isSafeInteger(size) || size < 0 || size > MAX_ARCHIVE_BYTES ||
            totalBytes + size > maximumTotalBytes)
          throw new Error("b2_source_inspection_size_or_metadata_rejected");
        totalBytes += size;
        const downloadUrl = new URL(downloadBase + "/b2api/v4/b2_download_file_by_id");
        downloadUrl.searchParams.set("fileId", file.fileId);
        const response = await fetchImpl(downloadUrl.toString(), {
          method: "GET", headers: { authorization: authToken },
          signal: AbortSignal.timeout(timeoutMs)
        });
        const streamed = await streamedDigestAndSignature(response, size);
        if (streamed.totalBytes !== size)
          throw new Error("b2_source_inspection_length_mismatch");
        const formatHint = streamed.signatureHex === "41544231" ? "ATB1_ENCRYPTED_CONTAINER"
          : streamed.signatureHex === "504b0304" || streamed.signatureHex === "504b0506" || streamed.signatureHex === "504b0708"
            ? "ZIP_CONTAINER" : "OPAQUE_OR_UNKNOWN";
        inspected.push(Object.freeze({
          objectName: name, storedBytes: size, uploadTimestamp: Number.isSafeInteger(file.uploadTimestamp) ? file.uploadTimestamp : null,
          sha256: streamed.sha256, signatureHex: streamed.signatureHex, formatHint, contentRead: true, decrypted: false
        }));
      }
      return Object.freeze({ objectCount: inspected.length, totalBytes, objects: Object.freeze(inspected) });
    },
    async putImmutable({ objectName, bytes, expectedSha256, contentType = "application/zip" }) {
      const name = safeObjectName(objectName, requiredNamePrefix);
      if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > MAX_ARCHIVE_BYTES ||
          !SHA256.test(expectedSha256 || "") || await digestHex("SHA-256", bytes) !== expectedSha256 ||
          typeof contentType !== "string" || !/^(application\/zip|application\/json|application\/vnd\.android\.package-archive)$/.test(contentType))
        throw new Error("b2_source_payload_digest_or_size_rejected");

      // Idempotent retry: never create a second B2 version for an existing object name.
      // A pre-existing object is reusable only when its unique file version, size, and
      // independently read-back SHA-256 all match the caller's immutable identity.
      const existingListing = await apiJson("b2_list_file_names", {
        bucketId: expectedBucketId, startFileName: name, prefix: name, maxFileCount: 100
      });
      const existingMatches = Array.isArray(existingListing.files)
        ? existingListing.files.filter(file => file?.fileName === name && file.action !== "hide")
        : [];
      if (existingMatches.length > 1)
        throw new Error("b2_source_object_name_conflict");
      if (existingMatches.length === 1) {
        const existing = existingMatches[0];
        if (typeof existing.fileId !== "string" || !existing.fileId ||
            Number(existing.contentLength) !== bytes.byteLength)
          throw new Error("b2_source_object_name_conflict");
        const existingUrl = new URL(downloadBase + "/b2api/v4/b2_download_file_by_id");
        existingUrl.searchParams.set("fileId", existing.fileId);
        const existingResponse = await fetchImpl(existingUrl.toString(), {
          method: "GET", headers: { authorization: authToken },
          signal: AbortSignal.timeout(timeoutMs)
        });
        const existingBytes = await boundedBytes(existingResponse, MAX_ARCHIVE_BYTES);
        if (existingBytes.byteLength !== bytes.byteLength ||
            await digestHex("SHA-256", existingBytes) !== expectedSha256)
          throw new Error("b2_source_object_name_conflict");
        return Object.freeze({
          fileId: existing.fileId, objectName: name,
          storedBytes: existingBytes.byteLength, sha256: expectedSha256,
          readbackVerified: true, reusedExisting: true
        });
      }

      const upload = await apiJson("b2_get_upload_url", { bucketId: expectedBucketId });
      if (typeof upload.uploadUrl !== "string" || typeof upload.authorizationToken !== "string")
        throw new Error("b2_source_upload_url_invalid");
      const uploadUrl = new URL(upload.uploadUrl);
      if (uploadUrl.protocol !== "https:" || !/^pod-[0-9]+(?:-[0-9]+)?\.backblazeb2\.com$/i.test(uploadUrl.hostname) ||
          uploadUrl.username || uploadUrl.password || uploadUrl.search || uploadUrl.hash)
        throw new Error("b2_source_upload_url_rejected");

      const response = await fetchImpl(uploadUrl.toString(), {
        method: "POST",
        headers: {
          authorization: upload.authorizationToken,
          "x-bz-file-name": encodeURIComponent(name),
          "content-type": contentType,
          "x-bz-content-sha1": await digestHex("SHA-1", bytes),
          "x-bz-info-src-sha256": expectedSha256
        },
        body: bytes,
        signal: AbortSignal.timeout(timeoutMs)
      });
      const stored = await boundedJson(response);
      if (typeof stored.fileId !== "string" || !stored.fileId ||
          stored.fileName !== name || stored.contentLength !== bytes.byteLength)
        throw new Error("b2_source_upload_receipt_mismatch");

      const readbackUrl = new URL(downloadBase + "/b2api/v4/b2_download_file_by_id");
      readbackUrl.searchParams.set("fileId", stored.fileId);
      const readback = await fetchImpl(readbackUrl.toString(), {
        method: "GET", headers: { authorization: authToken },
        signal: AbortSignal.timeout(timeoutMs)
      });
      const readbackBytes = await boundedBytes(readback, MAX_ARCHIVE_BYTES);
      if (readbackBytes.byteLength !== bytes.byteLength ||
          await digestHex("SHA-256", readbackBytes) !== expectedSha256)
        throw new Error("b2_source_readback_digest_mismatch");

      return Object.freeze({
        fileId: stored.fileId, objectName: name,
        storedBytes: readbackBytes.byteLength, sha256: expectedSha256,
        readbackVerified: true
      });
    }
  });
}
