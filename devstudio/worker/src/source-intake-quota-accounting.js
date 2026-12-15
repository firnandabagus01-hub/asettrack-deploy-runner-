/**
 * Release intake reservations only after a later complete B2 inventory contains
 * both exact provider file IDs at the exact byte lengths. Called only when the
 * candidate source-intake ledger migration has been applied and opted in.
 */
export async function accountStoredSourceIntakeClaims({ db, generation }) {
  if (!db || typeof db.prepare !== "function" ||
      !Number.isSafeInteger(generation) || generation <= 0)
    throw new TypeError("source_intake_accounting_configuration_invalid");

  const result = await db.prepare(
    "UPDATE source_intake_claims SET storage_status='accounted'," +
    "updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
    "WHERE storage_status='stored' AND reserved_inventory_generation < ? " +
    "AND EXISTS (SELECT 1 FROM vault_inventory_objects source_obj " +
    "WHERE source_obj.generation=? AND source_obj.object_ref_sha256=source_object_ref_sha256 " +
    "AND source_obj.stored_bytes=archive_size) " +
    "AND EXISTS (SELECT 1 FROM vault_inventory_objects manifest_obj " +
    "WHERE manifest_obj.generation=? AND manifest_obj.object_ref_sha256=manifest_object_ref_sha256 " +
    "AND manifest_obj.stored_bytes=manifest_size) " +
    "AND EXISTS (SELECT 1 FROM vault_inventory_snapshots s " +
    "WHERE s.generation=? AND s.complete=1)"
  ).bind(generation, generation, generation, generation).run();

  if (result?.success === false) throw new Error("source_intake_quota_accounting_failed");
  return Number.isSafeInteger(result?.meta?.changes) ? result.meta.changes : 0;
}
