const DEFAULT_BATCH_SIZE = 50;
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
 * Stage and finalize an inventory using a lease allocated before provider scanning.
 * Every write is conditioned on the exact active run, generation, owner, and lease expiry.
 * The finalization and quota publication share one atomic D1 batch.
 */
export async function recordVaultInventoryToD1({
  db, inventory, lease, recordedBy, nowMs = Date.now(),
  ttlMs = 30 * 60 * 1000, batchSize = DEFAULT_BATCH_SIZE
}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function")
    throw new TypeError("d1_binding_required");
  if (!lease || typeof lease.run_id !== "string" || !lease.run_id || lease.run_id.length > 128 ||
      !Number.isSafeInteger(lease.generation) || lease.generation <= 0 ||
      typeof lease.owner !== "string" || !lease.owner || lease.owner.length > 128 ||
      typeof lease.expires_at !== "string" || !Number.isFinite(Date.parse(lease.expires_at)))
    throw new TypeError("valid_reconciliation_lease_required");
  if (typeof recordedBy !== "string" || !recordedBy || recordedBy.length > 128 ||
      recordedBy !== lease.owner)
    throw new TypeError("recorder_must_match_lease_owner");
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 ||
      !Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > 60 * 60 * 1000 ||
      !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > DEFAULT_BATCH_SIZE)
    throw new TypeError("invalid_inventory_writer_limits");
  if (Date.parse(lease.expires_at) <= nowMs)
    throw new Error("vault_reconciliation_lease_expired");

  const objects = await validateInventory(inventory);
  const generation = lease.generation;
  const leasePredicate =
    "EXISTS (SELECT 1 FROM vault_reconciliation_control WHERE singleton_id=1 " +
    "AND active_run_id=? AND active_generation=? AND lease_owner=? " +
    "AND lease_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))";
  const leaseValues = [lease.run_id, generation, lease.owner];

  const snapshot = db.prepare(
    "INSERT INTO vault_inventory_snapshots " +
    "(generation,observed_bytes,object_count,inventory_sha256,complete,recorded_by) " +
    "SELECT ?,?,?,?,?,? WHERE " + leasePredicate
  ).bind(generation, inventory.observed_bytes, inventory.object_count,
    inventory.inventory_sha256, 0, recordedBy, ...leaseValues);

  const firstChunk = objects.slice(0, batchSize).map(object => db.prepare(
    "INSERT INTO vault_inventory_objects(generation,object_ref_sha256,stored_bytes) " +
    "SELECT ?,?,? WHERE " + leasePredicate
  ).bind(generation, object.ref, object.bytes, ...leaseValues));
  const firstResults = await db.batch([snapshot, ...firstChunk]);
  assertBatchSuccess(firstResults);
  if (firstResults[0]?.meta?.changes !== 1 ||
      firstResults.slice(1).some(result => result?.meta?.changes !== 1))
    throw new Error("vault_reconciliation_lease_lost_during_staging");

  for (let offset = batchSize; offset < objects.length; offset += batchSize) {
    const chunk = objects.slice(offset, offset + batchSize).map(object => db.prepare(
      "INSERT INTO vault_inventory_objects(generation,object_ref_sha256,stored_bytes) " +
      "SELECT ?,?,? WHERE " + leasePredicate
    ).bind(generation, object.ref, object.bytes, ...leaseValues));
    const chunkResults = await db.batch(chunk);
    assertBatchSuccess(chunkResults);
    if (chunkResults.some(result => result?.meta?.changes !== 1))
      throw new Error("vault_reconciliation_lease_lost_during_staging");
  }

  // Start the freshness window from D1's clock inside the same atomic
  // finalization/publication batch; Worker wall-clock skew must not extend validity.
  const finalize = db.prepare(
    "UPDATE vault_inventory_snapshots SET complete=1 WHERE generation=? AND complete=0 AND " +
    leasePredicate
  ).bind(generation, ...leaseValues);
  const publishQuota = db.prepare(
    "UPDATE vault_quota_state SET observed_bytes=?,inventory_generation=?,inventory_sha256=?," +
    "inventory_completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')," +
    "inventory_expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','+' || (? / 1000.0) || ' seconds')," +
    "inventory_status='complete' " +
    "WHERE singleton_id=1 AND (inventory_generation IS NULL OR inventory_generation < ?) AND " +
    leasePredicate
  ).bind(inventory.observed_bytes, generation, inventory.inventory_sha256,
    ttlMs, generation, ...leaseValues);
  const finalResults = await db.batch([finalize, publishQuota]);
  assertBatchSuccess(finalResults);
  if (finalResults[0]?.meta?.changes !== 1)
    throw new Error("vault_reconciliation_lease_lost_before_finalize");
  if (finalResults[1]?.meta?.changes !== 1)
    throw new Error("inventory_generation_superseded");

  const published = await db.prepare(
    "SELECT inventory_completed_at,inventory_expires_at FROM vault_quota_state " +
    "WHERE singleton_id=1 AND inventory_generation=? AND inventory_sha256=? " +
    "AND inventory_status='complete'"
  ).bind(generation, inventory.inventory_sha256).first();
  if (typeof published?.inventory_completed_at !== "string" ||
      typeof published?.inventory_expires_at !== "string" ||
      !Number.isFinite(Date.parse(published.inventory_completed_at)) ||
      !Number.isFinite(Date.parse(published.inventory_expires_at)) ||
      Date.parse(published.inventory_expires_at) <= Date.parse(published.inventory_completed_at))
    throw new Error("vault_inventory_publication_unconfirmed");

  return {
    generation,
    status: "complete",
    observed_bytes: inventory.observed_bytes,
    object_count: inventory.object_count,
    inventory_sha256: inventory.inventory_sha256,
    inventory_completed_at: published.inventory_completed_at,
    inventory_expires_at: published.inventory_expires_at
  };
}
