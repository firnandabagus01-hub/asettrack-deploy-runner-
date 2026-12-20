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


function safeObjectName(value, prefix) {
  if (typeof value !== "string" || !value.startsWith(prefix) ||
      value.length > 512 || value.includes("..") || value.startsWith("/") ||
      !/^[A-Za-z0-9/_.-]+$/.test(value)) throw new TypeError("b2_source_object_name_rejected");
  return value;
}

/**
 * Prefix-scoped private B2 client. Each instance is locked to one exact allowlisted
 * prefix (source or build artifacts); only list/read/write operations are exposed.
 * It has no delete operation and reports success only after file-ID read-back hashing.
 */
export async function createB2PrivateSourceVault({
  applicationKeyId, applicationKey, expectedBucketId, expectedBucketName,
  requiredNamePrefix = "devstudio/source/",
  requiredCapabilities = ["listFiles", "readFiles", "writeFiles"],
  fetchImpl = fetch, timeoutMs = 15000
}) {
  if (typeof applicationKeyId !== "string" || !applicationKeyId ||
      typeof applicationKey !== "string" || !applicationKey ||
      !BUCKET_ID.test(expectedBucketId || "") ||
      typeof expectedBucketName !== "string" || !/^[A-Za-z0-9._-]{3,100}$/.test(expectedBucketName) ||
      typeof requiredNamePrefix !== "string" ||
      !["devstudio/source/", "devstudio/artifacts/"].includes(requiredNamePrefix) ||
      !Array.isArray(requiredCapabilities) ||
      !([["writeFiles"],["listFiles","readFiles"],["listFiles","readFiles","writeFiles"]].some(allowed =>
        allowed.length === requiredCapabilities.length && allowed.every((capability,index) => capability === requiredCapabilities[index]))) ||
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
  if (typeof auth.authorizationToken !== "string" || !auth.authorizationToken ||
      typeof storage?.apiUrl !== "string" || typeof storage?.downloadUrl !== "string" ||
      !allowed || typeof allowed !== "object" || !Array.isArray(allowed.buckets) ||
      !Array.isArray(allowed.capabilities) || typeof allowed.namePrefix !== "string")
    throw new Error("b2_source_key_scope_response_invalid");

  // Keep the rejection reason precise without ever exposing provider values.
  if (allowed.buckets.length !== 1 ||
      allowed.buckets[0]?.id !== expectedBucketId ||
      allowed.buckets[0]?.name !== expectedBucketName)
    throw new Error("b2_source_key_bucket_scope_mismatch");

  const capabilities = allowed.capabilities;
  const capabilitySet = new Set(capabilities);
  const missingCapabilities = requiredCapabilities.filter(capability => !capabilitySet.has(capability));
  // Extra capabilities are tolerated only inside this bucket+prefix-scoped key.
  // Account-wide access, deletion, key administration, bucket mutation, retention
  // mutation, and governance bypass remain hard failures. shareFiles is tolerated
  // because the existing reader key has it; this Worker never calls those APIs.
  const forbiddenExtras = new Set([
    "listAllBucketNames", "listKeys", "writeKeys", "deleteKeys",
    "writeBuckets", "deleteBuckets", "deleteFiles", "bypassGovernance",
    "writeBucketEncryption", "writeBucketRetentions", "writeBucketReplications",
    "writeBucketNotifications", "writeBucketLogging", "writeFileLegalHolds",
    "writeFileRetentions"
  ]);
  if (!requiredCapabilities.includes("writeFiles")) forbiddenExtras.add("writeFiles");
  const unexpectedCapabilities = capabilities.filter(capability =>
    !requiredCapabilities.includes(capability) && forbiddenExtras.has(capability));
  if (missingCapabilities.length) {
    const error = new Error("b2_source_key_required_capability_missing");
    error.missingCapabilities = missingCapabilities;
    throw error;
  }
  if (unexpectedCapabilities.length) {
    const error = new Error("b2_source_key_unexpected_capability_present");
    error.unexpectedCapabilities = unexpectedCapabilities;
    throw error;
  }

  if (allowed.namePrefix !== requiredNamePrefix)
    throw new Error("b2_source_key_prefix_mismatch");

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
    capabilities: Object.freeze([...requiredCapabilities]),
    // A bounded, read-only live connectivity probe. It never returns object names
    // and cannot list outside the fixed bucket/prefix or mutate provider state.
    async probe() {
      // Write-only keys cannot list files. Authorization proves bucket/prefix scope;
      // a real write is verified later by the separate read-only key.
      if (!requiredCapabilities.includes("listFiles"))
        return Object.freeze({ connected: true, prefixScoped: true, authorizationOnly: true });
      const listing = await apiJson("b2_list_file_names", {
        bucketId: expectedBucketId, prefix: requiredNamePrefix, maxFileCount: 1
      });
      if (!Array.isArray(listing.files)) throw new Error("b2_source_probe_response_invalid");
      return Object.freeze({ connected: true, prefixScoped: true, authorizationOnly: false });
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
        const head = await fetchImpl(downloadUrl.toString(), {
          method: "HEAD", headers: { authorization: authToken },
          signal: AbortSignal.timeout(timeoutMs)
        });
        const providerSha1 = head.headers?.get?.("x-bz-content-sha1") || "";
        const headLength = Number(head.headers?.get?.("content-length"));
        const headFileId = head.headers?.get?.("x-bz-file-id");
        if (!head.ok || headLength !== size || headFileId !== file.fileId ||
            (providerSha1 !== "none" && !/^[a-f0-9]{40}$/i.test(providerSha1)))
          throw new Error("b2_source_inspection_provider_metadata_rejected");
        const response = await fetchImpl(downloadUrl.toString(), {
          method: "GET",
          headers: { authorization: authToken, range: "bytes=0-3" },
          signal: AbortSignal.timeout(timeoutMs)
        });
        const expectedRange = "bytes 0-3/" + size;
        if (size < 4 || response.status !== 206 ||
            response.headers?.get?.("content-range") !== expectedRange ||
            Number(response.headers?.get?.("content-length")) !== 4)
          throw new Error("b2_source_inspection_range_rejected");
        const prefix = await boundedBytes(response, 4);
        if (prefix.byteLength !== 4)
          throw new Error("b2_source_inspection_prefix_length_mismatch");
        const signatureHex = Array.from(prefix, value => value.toString(16).padStart(2, "0")).join("");
        const formatHint = signatureHex === "41544231" ? "ATB1_ENCRYPTED_CONTAINER"
          : signatureHex === "504b0304" || signatureHex === "504b0506" || signatureHex === "504b0708"
            ? "ZIP_CONTAINER" : "OPAQUE_OR_UNKNOWN";
        inspected.push(Object.freeze({
          objectName: name, storedBytes: size,
          uploadTimestamp: Number.isSafeInteger(file.uploadTimestamp) ? file.uploadTimestamp : null,
          providerSha1: providerSha1 === "none" ? null : providerSha1.toLowerCase(),
          providerChecksumStatus: providerSha1 === "none" ? "unavailable" : "reported_by_backblaze",
          signatureHex, formatHint, prefixBytesRead: 4, fullContentHashed: false, decrypted: false
        }));
      }
      return Object.freeze({ objectCount: inspected.length, totalBytes, objects: Object.freeze(inspected) });
    },
    async putImmutable({ objectName, bytes, expectedSha256, contentType = "application/zip" }) {
      if (!requiredCapabilities.includes("writeFiles"))
        throw new Error("b2_source_write_capability_required");
      const name = safeObjectName(objectName, requiredNamePrefix);
      if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > MAX_ARCHIVE_BYTES ||
          !SHA256.test(expectedSha256 || "") || await digestHex("SHA-256", bytes) !== expectedSha256 ||
          typeof contentType !== "string" || !/^(application\/zip|application\/json|application\/vnd\.android\.package-archive)$/.test(contentType))
        throw new Error("b2_source_payload_digest_or_size_rejected");

      // Read-capable source keys retain the stronger idempotent preflight.
      // A write-only artifact key cannot list or download; its upload receipt is
      // verified by the separate artifact reader after this method returns.
      if (requiredCapabilities.includes("listFiles") && requiredCapabilities.includes("readFiles")) {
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

      if (!requiredCapabilities.includes("readFiles")) {
        return Object.freeze({
          fileId: stored.fileId, objectName: name, storedBytes: bytes.byteLength,
          sha256: expectedSha256, uploadReceiptVerified: true, readbackVerified: false
        });
      }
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
        uploadReceiptVerified: true, readbackVerified: true
      });
    }
  });
}
