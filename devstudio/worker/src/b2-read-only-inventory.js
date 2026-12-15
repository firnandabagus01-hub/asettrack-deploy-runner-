const DEFAULT_LIMITS = Object.freeze({
  maxPages: 100,
  maxItems: 100000,
  maxPageSize: 1000,
  maxUnfinishedPageSize: 100
});

function fail(reason) {
  return { complete: false, status: "degraded/unknown", reason, observed_bytes: null, object_count: null };
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function sha256(value) {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function canonicalJson(value) {
  return JSON.stringify(value);
}

function validateClient(client) {
  if (!isRecord(client) ||
      typeof client.listFileVersions !== "function" ||
      typeof client.listUnfinishedLargeFiles !== "function") {
    throw new TypeError("A read-only B2 client adapter is required");
  }
  const capabilities = client.capabilities;
  if (!Array.isArray(capabilities) ||
      !capabilities.includes("listFiles") ||
      capabilities.includes("writeFiles") ||
      capabilities.includes("deleteFiles")) {
    throw new TypeError("Inventory client must declare listFiles only");
  }
}

function pageToken(name, id) {
  if (name == null && id == null) return null;
  if (typeof name !== "string" || !name || typeof id !== "string" || !id) {
    throw new Error("invalid_continuation_token");
  }
  return [name, id];
}

async function scanVersions(client, bucketId, limits) {
  const seenTokens = new Set();
  const seenIds = new Map();
  const versions = [];
  let startFileName = null;
  let startFileId = null;

  for (let pageNumber = 0; pageNumber < limits.maxPages; pageNumber += 1) {
    const page = await client.listFileVersions({
      bucketId, startFileName, startFileId, maxFileCount: limits.maxPageSize
    });
    if (!isRecord(page) || !Array.isArray(page.files)) throw new Error("malformed_versions_page");
    for (const file of page.files) {
      if (!isRecord(file) || typeof file.fileId !== "string" || !file.fileId ||
          typeof file.fileName !== "string" || typeof file.action !== "string") {
        throw new Error("malformed_file_version");
      }
      if (!["upload", "hide", "folder"].includes(file.action)) throw new Error("unexpected_file_action");
      if (file.action === "upload") {
        if (!Number.isSafeInteger(file.contentLength) || file.contentLength < 0) {
          throw new Error("invalid_file_size");
        }
        const prior = seenIds.get(file.fileId);
        const record = { fileId: file.fileId, fileName: file.fileName, action: file.action, bytes: file.contentLength };
        if (prior && canonicalJson(prior) !== canonicalJson(record)) throw new Error("conflicting_duplicate_identity");
        if (prior) throw new Error("duplicate_file_identity");
        seenIds.set(file.fileId, record);
        versions.push(record);
      } else if (file.action === "hide") {
        // Hide markers do not erase retained older upload versions.
        const prior = seenIds.get(file.fileId);
        const record = { fileId: file.fileId, fileName: file.fileName, action: file.action };
        if (prior && canonicalJson(prior) !== canonicalJson(record)) throw new Error("conflicting_duplicate_identity");
        if (prior) throw new Error("duplicate_file_identity");
        seenIds.set(file.fileId, record);
      } else if (file.action === "folder") {
        const prior = seenIds.get(file.fileId);
        const record = { fileId: file.fileId, fileName: file.fileName, action: file.action };
        if (prior && canonicalJson(prior) !== canonicalJson(record)) throw new Error("conflicting_duplicate_identity");
        if (prior) throw new Error("duplicate_file_identity");
        seenIds.set(file.fileId, record);
      }
      if (seenIds.size > limits.maxItems) throw new Error("item_limit_exceeded");
    }
    const token = pageToken(page.nextFileName, page.nextFileId);
    if (token === null) return versions;
    const tokenKey = canonicalJson(token);
    if (seenTokens.has(tokenKey)) throw new Error("pagination_cycle");
    seenTokens.add(tokenKey);
    [startFileName, startFileId] = token;
  }
  throw new Error("page_limit_exceeded");
}

async function scanUnfinished(client, bucketId, limits) {
  const seenTokens = new Set();
  const seenIds = new Set();
  let startFileId = null;
  let count = 0;

  for (let pageNumber = 0; pageNumber < limits.maxPages; pageNumber += 1) {
    const page = await client.listUnfinishedLargeFiles({
      bucketId, startFileId, maxFileCount: limits.maxUnfinishedPageSize
    });
    if (!isRecord(page) || !Array.isArray(page.files)) throw new Error("malformed_unfinished_page");
    for (const file of page.files) {
      if (!isRecord(file) || typeof file.fileId !== "string" || !file.fileId ||
          typeof file.fileName !== "string" || !file.fileName) {
        throw new Error("malformed_unfinished_file");
      }
      if (seenIds.has(file.fileId)) throw new Error("duplicate_unfinished_identity");
      seenIds.add(file.fileId);
      count += 1;
      if (count > limits.maxItems) throw new Error("item_limit_exceeded");
    }
    const token = page.nextFileId;
    if (token == null) return count;
    if (typeof token !== "string" || !token) throw new Error("invalid_unfinished_continuation_token");
    if (seenTokens.has(token)) throw new Error("pagination_cycle");
    seenTokens.add(token);
    startFileId = token;
  }
  throw new Error("page_limit_exceeded");
}

async function scanOnce(client, bucketId, limits) {
  const unfinishedCount = await scanUnfinished(client, bucketId, limits);
  if (unfinishedCount > 0) return { unfinishedCount, versions: null };
  const versions = await scanVersions(client, bucketId, limits);
  return { unfinishedCount, versions };
}

/**
 * Build a deterministic B2 inventory using an injected read-only client.
 * This module performs no network I/O and never calls b2_list_parts.
 * Two bounded scans are compared because B2's listing endpoints are not atomic.
 */
export async function buildReadOnlyB2Inventory({ client, bucketId, limits: suppliedLimits = {} }) {
  validateClient(client);
  if (typeof bucketId !== "string" || !bucketId) throw new TypeError("Trusted bucketId is required");
  const limits = { ...DEFAULT_LIMITS, ...suppliedLimits };
  for (const key of Object.keys(DEFAULT_LIMITS)) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] <= 0) throw new TypeError("Invalid scan limits");
  }
  if (limits.maxPages > 100) throw new TypeError("B2 scan page count cannot exceed 100");
  if (limits.maxItems > 100000) throw new TypeError("B2 scan item count cannot exceed 100000");
  if (limits.maxPageSize > 1000) throw new TypeError("B2 version page size cannot exceed 1000");
  if (limits.maxUnfinishedPageSize > 100) throw new TypeError("B2 unfinished-upload page size cannot exceed 100");
  try {
    const first = await scanOnce(client, bucketId, limits);
    if (first.unfinishedCount > 0) return fail("unfinished_large_upload_present");
    const second = await scanOnce(client, bucketId, limits);
    if (second.unfinishedCount > 0) return fail("unfinished_large_upload_present");
    // Bracket the two version scans with a final unfinished-upload listing.
    // This narrows, but cannot eliminate, races because B2 offers no atomic cross-endpoint snapshot.
    const finalUnfinishedCount = await scanUnfinished(client, bucketId, limits);
    if (finalUnfinishedCount > 0) return fail("unfinished_large_upload_present");

    const canonicalize = rows => rows
      .map(row => ({ ...row }))
      .sort((a, b) => a.fileId.localeCompare(b.fileId));
    const firstRows = canonicalize(first.versions);
    const secondRows = canonicalize(second.versions);
    const firstJson = canonicalJson(firstRows);
    const secondJson = canonicalJson(secondRows);
    if (firstJson !== secondJson) return fail("inventory_changed_during_scan");

    const observedBytes = firstRows.reduce((sum, row) => {
      if (!Number.isSafeInteger(sum + row.bytes)) throw new Error("byte_total_overflow");
      return sum + row.bytes;
    }, 0);
    const objects = (await Promise.all(firstRows.map(async row => ({
      ref: await sha256(canonicalJson([bucketId, row.fileId])),
      bytes: row.bytes
    })))).sort((a, b) => a.ref.localeCompare(b.ref));
    const inventorySha256 = await sha256(canonicalJson(objects));

    return {
      complete: true,
      status: "complete",
      observed_bytes: observedBytes,
      object_count: objects.length,
      inventory_sha256: inventorySha256,
      objects
    };
  } catch (error) {
    // Never expose provider IDs, names, response bodies, or credentials.
    const safeReasons = new Set([
      "malformed_versions_page", "malformed_file_version", "unexpected_file_action",
      "invalid_file_size", "conflicting_duplicate_identity", "duplicate_file_identity",
      "item_limit_exceeded", "pagination_cycle", "page_limit_exceeded",
      "malformed_unfinished_page", "malformed_unfinished_file",
      "duplicate_unfinished_identity", "invalid_unfinished_continuation_token",
      "byte_total_overflow"
    ]);
    return fail(safeReasons.has(error?.message) ? error.message : "provider_scan_failed");
  }
}
