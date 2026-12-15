const DEFAULT_TTL_MS = 30 * 60 * 1000;
const MAX_TTL_MS = 60 * 60 * 1000;

function validDb(db) {
  return db && typeof db.prepare === "function" && typeof db.batch === "function";
}

/**
 * Acquire the single D1 reconciliation lease before any provider scan.
 * Generation allocation, quota-admission invalidation, and lease timestamps
 * use D1's clock and share one atomic batch. No caller clock is trusted.
 */
export async function acquireVaultReconciliationLease({
  db, owner, runId = crypto.randomUUID(), ttlMs = DEFAULT_TTL_MS
}) {
  if (!validDb(db)) throw new TypeError("d1_binding_required");
  if (typeof owner !== "string" || !owner || owner.length > 128)
    throw new TypeError("trusted_lease_owner_required");
  if (typeof runId !== "string" || !runId || runId.length > 128)
    throw new TypeError("valid_run_id_required");
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > MAX_TTL_MS)
    throw new TypeError("invalid_lease_limits");

  const results = await db.batch([
    db.prepare(
      "UPDATE vault_reconciliation_control SET generation_counter=generation_counter+1," +
      "active_run_id=?,active_generation=generation_counter+1,lease_owner=?," +
      "lease_acquired_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')," +
      "lease_expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','+' || (? / 1000.0) || ' seconds')," +
      "updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
      "WHERE singleton_id=1 AND (active_run_id IS NULL OR " +
      "lease_expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')) " +
      "AND EXISTS (SELECT 1 FROM vault_quota_state WHERE singleton_id=1)"
    ).bind(runId, owner, ttlMs),
    db.prepare(
      "UPDATE vault_quota_state SET inventory_status='degraded'," +
      "updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
      "WHERE singleton_id=1 AND EXISTS (" +
      "SELECT 1 FROM vault_reconciliation_control WHERE singleton_id=1 " +
      "AND active_run_id=? AND lease_owner=?)"
    ).bind(runId, owner)
  ]);

  if (results?.[0]?.meta?.changes !== 1 || results?.[1]?.meta?.changes !== 1)
    throw new Error("vault_reconciliation_lease_unavailable");

  const row = await db.prepare(
    "SELECT active_generation,lease_acquired_at,lease_expires_at " +
    "FROM vault_reconciliation_control " +
    "WHERE singleton_id=1 AND active_run_id=? AND lease_owner=? " +
    "AND lease_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')"
  ).bind(runId, owner).first();

  if (!Number.isSafeInteger(row?.active_generation) || row.active_generation <= 0 ||
      typeof row.lease_acquired_at !== "string" ||
      typeof row.lease_expires_at !== "string" ||
      !Number.isFinite(Date.parse(row.lease_acquired_at)) ||
      !Number.isFinite(Date.parse(row.lease_expires_at)) ||
      Date.parse(row.lease_expires_at) <= Date.parse(row.lease_acquired_at))
    throw new Error("vault_reconciliation_lease_lost");

  return Object.freeze({
    run_id: runId,
    generation: row.active_generation,
    owner,
    acquired_at: row.lease_acquired_at,
    expires_at: row.lease_expires_at
  });
}

/**
 * Release only the exact lease acquired by this run. A stale run cannot release
 * a lease recovered by a newer generation.
 */
export async function releaseVaultReconciliationLease({ db, lease }) {
  if (!validDb(db)) throw new TypeError("d1_binding_required");
  if (!lease || typeof lease.run_id !== "string" || !lease.run_id ||
      !Number.isSafeInteger(lease.generation) || lease.generation <= 0 ||
      typeof lease.owner !== "string" || !lease.owner)
    throw new TypeError("valid_lease_required");

  const result = await db.prepare(
    "UPDATE vault_reconciliation_control SET active_run_id=NULL,active_generation=NULL," +
    "lease_owner=NULL,lease_acquired_at=NULL,lease_expires_at=NULL," +
    "last_released_run_id=?,last_released_generation=?," +
    "updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
    "WHERE singleton_id=1 AND active_run_id=? AND active_generation=? AND lease_owner=?"
  ).bind(lease.run_id, lease.generation,
    lease.run_id, lease.generation, lease.owner).run();

  return result?.meta?.changes === 1;
}
