const AUTH_URL = "https://api.backblazeb2.com/b2api/v4/b2_authorize_account";
const MAX_BYTES = 50 * 1024 * 1024;
const BUCKET_ID = /^[a-f0-9]{24}$/i;
async function providerHttpError(response) {
  const status = Number.isInteger(response?.status) ? response.status : 0;
  let providerCode = "unknown";
  try {
    const copy = response.clone();
    const declared = Number(copy.headers?.get?.("content-length"));
    if (!Number.isFinite(declared) || declared <= 65536) {
      const bytes = new Uint8Array(await copy.arrayBuffer());
      if (bytes.byteLength <= 65536) {
        const payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        const candidate = typeof payload?.code === "string" ? payload.code
          : typeof payload?.error === "string" ? payload.error : "";
        if (/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(candidate))
          providerCode = candidate.toLowerCase();
      }
    }
  } catch { /* Never expose provider response bodies or credentials. */ }
  throw new Error("b2_inspector_provider_http_" + status + "_" + providerCode);
}
async function readBoundedBytes(response, maximum) {
  if (!response?.ok && response?.status !== 206) await providerHttpError(response);
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > maximum) throw new Error("b2_inspector_response_too_large");
  if (!response.body?.getReader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maximum) throw new Error("b2_inspector_response_too_large");
    return bytes;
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
        throw new Error("b2_inspector_response_too_large");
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
  const bytes = await readBoundedBytes(response, 1024 * 1024);
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new Error("b2_inspector_invalid_json"); }
}
async function digestHex(algorithm, bytes) {
  const digest = await crypto.subtle.digest(algorithm, bytes);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
}
function apiOrigin(value, pattern) {
  let url;
  try { url = new URL(value); } catch { throw new Error("b2_inspector_api_url_invalid"); }
  if (url.protocol !== "https:" || !pattern.test(url.hostname) || url.port ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    throw new Error("b2_inspector_api_url_rejected");
  return url.origin;
}
function objectName(value) {
  if (typeof value !== "string" || !value.startsWith("devstudio/source/") ||
      value.length > 512 || value.includes("..") || value.startsWith("/") ||
      !/^[A-Za-z0-9/_.-]+$/.test(value))
    throw new Error("b2_inspector_object_name_rejected");
  return value;
}
/**
 * Scoped inspector. It only accepts a least-privilege B2 key with list/read capabilities.
 * Keys with any write, delete, or unrelated capability are rejected before source access.
 */
export async function createB2SourceVaultInspector({
  applicationKeyId, applicationKey, expectedBucketId, expectedBucketName,
  fetchImpl = fetch, timeoutMs = 15000
}) {
  if (!applicationKeyId || !applicationKey || !BUCKET_ID.test(expectedBucketId || "") ||
      typeof expectedBucketName !== "string" || !/^[A-Za-z0-9._-]{3,100}$/.test(expectedBucketName) ||
      typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1000 || timeoutMs > 30000)
    throw new TypeError("b2_inspector_configuration_invalid");
  const authResponse = await fetchImpl(AUTH_URL, {
    method: "GET",
    headers: { authorization: "Basic " + btoa(applicationKeyId + ":" + applicationKey), accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs)
  });
  const auth = await readJson(authResponse);
  const storage = auth?.apiInfo?.storageApi;
  const allowed = storage?.allowed;
  const capabilities = allowed?.capabilities;
  if (typeof auth.authorizationToken !== "string" || !auth.authorizationToken ||
      typeof storage?.apiUrl !== "string" || typeof storage?.downloadUrl !== "string")
    throw new Error("b2_inspector_auth_response_rejected");
  // Backblaze's built-in Read Only preset may include extra non-mutating metadata capabilities.
  // Accept only this explicit read-only allow-list; all mutation, sharing, key-management,
  // governance-bypass and unknown capabilities remain rejected.
  // Complete documented non-mutating B2 Native/S3 capability set. In particular,
  // Read Only application keys can include shareFiles and additional bucket/file
  // metadata capabilities. The inspector itself still invokes only listFiles/readFiles.
  // Any capability that can mutate data, keys, buckets, retention, or governance is excluded.
  const readOnlyCapabilities = new Set([
    "listKeys", "listBuckets", "listAllBucketNames", "readBuckets",
    "readBucketRetentions", "readBucketEncryption", "readBucketLifecycle",
    "listFiles", "readFiles", "shareFiles",
    "readBucketAccess", "readBucketLifecycleRules",
    "readFileLegalHolds", "readFileRetentions",
    "readBucketReplications", "readBucketNotifications", "readBucketLogging"
  ]);
  if (!Array.isArray(capabilities))
    throw new Error("b2_inspector_capabilities_not_array");
  if (!capabilities.includes("listFiles"))
    throw new Error("b2_inspector_missing_listfiles");
  if (!capabilities.includes("readFiles"))
    throw new Error("b2_inspector_missing_readfiles");
  const unsupported = [...new Set(capabilities.filter(capability =>
    typeof capability !== "string" || !readOnlyCapabilities.has(capability)
  ).map(capability => typeof capability === "string" && /^[A-Za-z][A-Za-z0-9]{0,48}$/.test(capability)
    ? capability.toLowerCase() : "malformed"))].sort();
  if (unsupported.length) {
    const safeName = unsupported[0].replace(/[^a-z0-9]/g, "").slice(0, 40) || "unknown";
    throw new Error("b2_inspector_unsupported_capability_" + safeName);
  }
  if (!Array.isArray(allowed.buckets) || allowed.buckets.length !== 1 ||
      allowed.buckets[0]?.id !== expectedBucketId || allowed.buckets[0]?.name !== expectedBucketName)
    throw new Error("b2_inspector_bucket_scope_rejected");
  if (allowed.namePrefix !== "devstudio/source/")
    throw new Error("b2_inspector_prefix_scope_rejected");
  const apiBase = apiOrigin(storage.apiUrl, /^api[0-9]+\.backblazeb2\.com$/i);
  const downloadBase = apiOrigin(storage.downloadUrl, /^f[0-9]+\.backblazeb2\.com$/i);
  const token = auth.authorizationToken;
  async function list() {
    const response = await fetchImpl(apiBase + "/b2api/v4/b2_list_file_names", {
      method: "POST",
      headers: { authorization: token, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ bucketId: expectedBucketId, prefix: "devstudio/source/", maxFileCount: 11 }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    return readJson(response);
  }
  return Object.freeze({
    capabilities: Object.freeze(["listFiles", "readFiles"]),
    async inspectPrefix({ maximumObjects = 10, maximumTotalBytes = MAX_BYTES } = {}) {
      if (!Number.isSafeInteger(maximumObjects) || maximumObjects < 1 || maximumObjects > 10 ||
          !Number.isSafeInteger(maximumTotalBytes) || maximumTotalBytes < 1 || maximumTotalBytes > MAX_BYTES)
        throw new Error("b2_inspector_limits_rejected");
      const listing = await list();
      if (!Array.isArray(listing.files) || listing.nextFileName)
        throw new Error("b2_inspector_listing_incomplete");
      if (listing.files.some(file => file?.action !== "upload" && file?.action !== "hide"))
        throw new Error("b2_inspector_unexpected_file_action");
      const files = listing.files.filter(file => file.action === "upload");
      if (files.length > maximumObjects) throw new Error("b2_inspector_object_count_exceeded");
      let totalBytes = 0;
      const objects = [];
      for (const file of files) {
        const name = objectName(file?.fileName);
        const size = Number(file?.contentLength);
        if (typeof file.fileId !== "string" || !file.fileId || !Number.isSafeInteger(size) ||
            size < 4 || size > MAX_BYTES || totalBytes + size > maximumTotalBytes)
          throw new Error("b2_inspector_object_metadata_rejected");
        totalBytes += size;
        const url = new URL(downloadBase + "/b2api/v4/b2_download_file_by_id");
        url.searchParams.set("fileId", file.fileId);
        const head = await fetchImpl(url.toString(), {
          method: "HEAD", headers: { authorization: token }, signal: AbortSignal.timeout(timeoutMs)
        });
        const sha1 = head.headers?.get?.("x-bz-content-sha1") || "";
        if (!head.ok || Number(head.headers?.get?.("content-length")) !== size ||
            head.headers?.get?.("x-bz-file-id") !== file.fileId ||
            (sha1 !== "none" && !/^[a-f0-9]{40}$/i.test(sha1)))
          throw new Error("b2_inspector_provider_metadata_rejected");
        const response = await fetchImpl(url.toString(), {
          method: "GET", headers: { authorization: token },
          signal: AbortSignal.timeout(timeoutMs)
        });
        if (!response.ok || Number(response.headers?.get?.("content-length")) !== size ||
            response.headers?.get?.("x-bz-file-id") !== file.fileId)
          throw new Error("b2_inspector_full_read_metadata_mismatch");
        const bytes = await readBoundedBytes(response, size);
        if (bytes.byteLength !== size)
          throw new Error("b2_inspector_full_read_size_mismatch");
        const prefix = bytes.subarray(0, 4);
        const signatureHex = Array.from(prefix, byte => byte.toString(16).padStart(2, "0")).join("");
        const [sha256, computedSha1] = await Promise.all([
          digestHex("SHA-256", bytes), digestHex("SHA-1", bytes)
        ]);
        const providerSha1Verified = sha1 === "none" ? null : computedSha1 === sha1.toLowerCase();
        if (providerSha1Verified === false)
          throw new Error("b2_inspector_provider_sha1_mismatch");
        const formatHint = signatureHex === "44564232" ? "DVB2_CONTAINER_NEEDS_FORMAT_SPEC"
          : signatureHex === "41544231" ? "ATB1_CONTAINER_NEEDS_FORMAT_SPEC"
          : ["504b0304", "504b0506", "504b0708"].includes(signatureHex) ? "ZIP_CONTAINER"
          : "OPAQUE_OR_UNKNOWN";
        objects.push(Object.freeze({
          objectName: name, storedBytes: size,
          uploadTimestamp: Number.isSafeInteger(file.uploadTimestamp) ? file.uploadTimestamp : null,
          providerSha1: sha1 === "none" ? null : sha1.toLowerCase(),
          providerChecksumStatus: sha1 === "none" ? "unavailable" : "verified_by_worker",
          providerSha1Verified, sha256, signatureHex, formatHint,
          prefixBytesRead: 4, fullContentHashed: true, decrypted: false
        }));
      }
      return Object.freeze({ objectCount: objects.length, totalBytes, objects: Object.freeze(objects) });
    },

    async readImmutable({ objectName: nameValue, expectedSha256, maximumBytes = MAX_BYTES }) {
      const name = objectName(nameValue);
      if (typeof expectedSha256 !== "string" || !/^[a-f0-9]{64}$/.test(expectedSha256) ||
          !Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > MAX_BYTES)
        throw new Error("b2_inspector_read_configuration_rejected");
      const listing = await list();
      if (!Array.isArray(listing.files) || listing.nextFileName ||
          listing.files.some(file => file?.action !== "upload" && file?.action !== "hide"))
        throw new Error("b2_inspector_read_listing_rejected");
      const matches = listing.files.filter(file => file?.action === "upload" && file?.fileName === name);
      if (matches.length !== 1) throw new Error("b2_inspector_read_object_not_unique");
      const file = matches[0];
      const size = Number(file.contentLength);
      if (typeof file.fileId !== "string" || !file.fileId ||
          !Number.isSafeInteger(size) || size < 1 || size > maximumBytes)
        throw new Error("b2_inspector_read_metadata_rejected");
      const url = new URL(downloadBase + "/b2api/v4/b2_download_file_by_id");
      url.searchParams.set("fileId", file.fileId);
      const head = await fetchImpl(url.toString(), {
        method: "HEAD", headers: { authorization: token }, signal: AbortSignal.timeout(timeoutMs)
      });
      const providerSha1 = head.headers?.get?.("x-bz-content-sha1") || "";
      if (!head.ok || Number(head.headers?.get?.("content-length")) !== size ||
          head.headers?.get?.("x-bz-file-id") !== file.fileId ||
          (providerSha1 !== "none" && !/^[a-f0-9]{40}$/i.test(providerSha1)))
        throw new Error("b2_inspector_read_provider_metadata_rejected");
      const response = await fetchImpl(url.toString(), {
        method: "GET", headers: { authorization: token }, signal: AbortSignal.timeout(timeoutMs)
      });
      if (!response.ok || Number(response.headers?.get?.("content-length")) !== size ||
          response.headers?.get?.("x-bz-file-id") !== file.fileId)
        throw new Error("b2_inspector_read_response_metadata_rejected");
      const bytes = await readBoundedBytes(response, maximumBytes);
      if (bytes.byteLength !== size ||
          await digestHex("SHA-256", bytes) !== expectedSha256)
        throw new Error("b2_inspector_read_sha256_mismatch");
      if (providerSha1 !== "none" &&
          await digestHex("SHA-1", bytes) !== providerSha1.toLowerCase())
        throw new Error("b2_inspector_read_provider_sha1_mismatch");
      return Object.freeze({
        objectName: name, fileId: file.fileId, storedBytes: size,
        sha256: expectedSha256, bytes, readbackVerified: true
      });
    },

  });
}
