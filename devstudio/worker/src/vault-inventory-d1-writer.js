const DEFAULT_BATCH_SIZE = 50;
const DEFAULT_TTL_MS = 5 * 60 * 1000;
const MAX_TTL_MS = 60 * 60 * 1000;
const HEX_256 = /^[0-9a-f]{64}$/;

function assertRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function canonicalObjects(objects) {
  return objects.map(({ ref, bytes }) => ({ ref, bytes }))
    .sort((a, b) => a.ref.localeCompare(b.ref));
}

async function validateInventory(inventory) {
  if (!assertRecord(inventory) || inventory.complete !== true || inventory.status !== "complete" ||
      !Array.isArray(inventory.objects) || !Number.isSafeInteger(inventory.object_count) ||
      inventory.object_count !== inventory.objects.length ||
      !Number.isSafeInteger(inventory.observed_bytes) || inventory.observed_bytes < 0 ||
      !HEX_256.test(inventory.inventory_sha256 || "")) {
    throw new TypeError("complete_inventory_required");
  }
  const seen = new Set();
  let total = 0;
  for (const object of inventory.objects) {
    if (!assertRecord(object) || !HEX_256.test(object.ref || "") ||
        !Number.isSafeInteger(object.bytes) || object.bytes < 0 || seen.has(object.ref)) {
      throw new TypeError("invalid_inventory_object");
    }
    seen.add(object.ref);
    total += object.bytes;
    if (!Number.isSafeInteger(total)) throw new TypeError("inventory_byte_total_overflow");
  }
  if (total !== inventory.observed_bytes) throw new TypeError("inventory_byte_total_mismatch");
  const digest = await sha256(JSON.stringify(canonicalObjects(inventory.objects)));
  if (digest !== inventory.inventory_sha256) throw new TypeError("inventory_digest_mismatch");
  return canonicalObjects(inventory.objects);
}

function assertBatchSuccess(results) {
  if (!Array.isArray(results) || results.some(result => result?.success === false)) {
    throw new Error("d1_inventory_batch_failed");
  }
}

/**
 * Stage and finalize a previously scanned read-only B2 inventory.
 *
 * This is a candidate-only D1 writer: callers must supply an authenticated,
 * trusted reconciliation context. It performs no B2 calls and exposes no HTTP
 * route. Each object chunk is committed while the generation remains incomplete;
 * only the final D1 batch makes it authoritative and updates quota state.
 */
export async function recordVaultInventoryToD1({
  db, inventory, recordedBy, nowMs = Date.now(),
  ttlMs = DEFAULT_TTL_MS, batchSize = DEFAULT_BATCH_SIZE
}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function")
    throw new TypeError("d1_binding_required");
  if (typeof recordedBy !== "string" || !recordedBy || recordedBy.length > 128)
    throw new TypeError("valid_recorder_required");
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 ||
      !Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > MAX_TTL_MS ||
      !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 50)
    throw new TypeError("invalid_inventory_writer_limits");

  const objects = await validateInventory(inventory);
  const completedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlMs).toISOString();
  if (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= nowMs)
    throw new TypeError("invalid_inventory_expiry");

  const current = await db.prepare(
    "SELECT COALESCE(MAX(generation), 0) + 1 AS generation FROM vault_inventory_snapshots"
  ).first();
  const generation = current?.generation;
  if (!Number.isSafeInteger(generation) || generation <= 0)
    throw new Error("d1_inventory_generation_unavailable");

  const snapshot = db.prepare(
    "INSERT INTO vault_inventory_snapshots " +
    "(generation,observed_bytes,object_count,inventory_sha256,complete,recorded_by) " +
    "VALUES(?,?,?,?,0,?)"
  ).bind(generation, inventory.observed_bytes, inventory.object_count, inventory.inventory_sha256, recordedBy);

  const firstChunk = objects.slice(0, batchSize).map(object => db.prepare(
    "INSERT INTO vault_inventory_objects(generation,object_ref_sha256,stored_bytes) VALUES(?,?,?)"
  ).bind(generation, object.ref, object.bytes));
  assertBatchSuccess(await db.batch([snapshot, ...firstChunk]));

  for (let offset = batchSize; offset < objects.length; offset += batchSize) {
    const chunk = objects.slice(offset, offset + batchSize).map(object => db.prepare(
      "INSERT INTO vault_inventory_objects(generation,object_ref_sha256,stored_bytes) VALUES(?,?,?)"
    ).bind(generation, object.ref, object.bytes));
    assertBatchSuccess(await db.batch(chunk));
  }

  const finalize = db.prepare(
    "UPDATE vault_inventory_snapshots SET complete=1 WHERE generation=? AND complete=0"
  ).bind(generation);
  const publishQuota = db.prepare(
    "UPDATE vault_quota_state SET observed_bytes=?,inventory_generation=?,inventory_sha256=?," +
    "inventory_completed_at=?,inventory_expires_at=?,inventory_status='complete' " +
    "WHERE singleton_id=1 AND (inventory_generation IS NULL OR inventory_generation < ?)"
  ).bind(inventory.observed_bytes, generation, inventory.inventory_sha256, completedAt, expiresAt, generation);
  const finalResults = await db.batch([finalize, publishQuota]);
  assertBatchSuccess(finalResults);
  if (finalResults[1]?.meta?.changes !== 1) throw new Error("inventory_generation_superseded");

  return {
    generation,
    status: "complete",
    observed_bytes: inventory.observed_bytes,
    object_count: inventory.object_count,
    inventory_sha256: inventory.inventory_sha256,
    inventory_completed_at: completedAt,
    inventory_expires_at: expiresAt
  };
}
