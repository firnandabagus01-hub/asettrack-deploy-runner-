import { createReadOnlyB2NativeClient } from "./b2-read-only-native-client.js";
import { buildReadOnlyB2Inventory } from "./b2-read-only-inventory.js";
import { acquireVaultReconciliationLease, releaseVaultReconciliationLease } from "./vault-reconciliation-lease.js";
import { recordVaultInventoryToD1 } from "./vault-inventory-d1-writer.js";
import { accountStoredSourceIntakeClaims } from "./source-intake-quota-accounting.js";

const RECONCILER_OWNER = "devstudio-vault-reconciler";

async function writeFailureAudit({ db, lease, reason }) {
  const result = await db.prepare(
    "INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,details_json) " +
    "VALUES(?,?,'storage.reconciliation.failed','vault_reconciliation',?,?)"
  ).bind(
    "vault-reconciliation-failed:" + lease.run_id,
    RECONCILER_OWNER,
    lease.run_id,
    JSON.stringify({ generation: lease.generation, reason })
  ).run();
  if (result?.success === false || result?.meta?.changes !== 1)
    throw new Error("vault_reconciliation_failure_audit_failed");
}

function safeFailureReason(error) {
  const known = new Set([
    "vault_reconciliation_lease_unavailable",
    "vault_reconciliation_lease_lost",
    "vault_reconciliation_lease_expired",
    "vault_reconciliation_lease_lost_during_staging",
    "vault_reconciliation_lease_lost_before_finalize",
    "inventory_generation_superseded",
    "b2_key_scope_rejected",
    "b2_api_url_rejected",
    "b2_api_url_invalid",
    "b2_provider_request_failed",
    "b2_response_too_large",
    "b2_response_invalid_json",
    "unfinished_large_upload_present",
    "inventory_changed_during_scan",
    "malformed_versions_page",
    "malformed_file_version",
    "unexpected_file_action",
    "invalid_file_size",
    "conflicting_duplicate_identity",
    "duplicate_file_identity",
    "invalid_continuation_token",
    "malformed_unfinished_page",
    "malformed_unfinished_file",
    "duplicate_unfinished_identity",
    "invalid_unfinished_continuation_token",
    "byte_total_overflow",
    "pagination_cycle",
    "page_limit_exceeded",
    "item_limit_exceeded"
  ]);
  return known.has(error?.message) ? error.message : "reconciliation_failed";
}

/**
 * Candidate orchestration for one complete vault reconciliation.
 *
 * The trusted owner is fixed in code, the lease is acquired before any B2 call,
 * and quota admission is degraded by lease acquisition. Provider failures never
 * restore the previous inventory to an admissible state. This module is not
 * called by an HTTP route and must not be activated until separate approval.
 */
export async function reconcilePrivateVault({
  db,
  env,
  nowMs = Date.now(),
  limits,
  dependencies = {}
}) {
  if (!db || !env || typeof env !== "object")
    throw new TypeError("vault_reconciliation_configuration_required");
  if (!Number.isSafeInteger(nowMs) || nowMs < 0)
    throw new TypeError("vault_reconciliation_clock_invalid");

  const acquireLease = dependencies.acquireLease || acquireVaultReconciliationLease;
  const releaseLease = dependencies.releaseLease || releaseVaultReconciliationLease;
  const createClient = dependencies.createClient || createReadOnlyB2NativeClient;
  const buildInventory = dependencies.buildInventory || buildReadOnlyB2Inventory;
  const recordInventory = dependencies.recordInventory || recordVaultInventoryToD1;
  const recordFailureAudit = dependencies.recordFailureAudit || writeFailureAudit;

  let lease = null;
  let outcome = { status: "unknown", reason: "reconciliation_failed" };

  try {
    // This must be the first stateful step. It allocates the generation and
    // marks quota inventory degraded before any provider authorization/listing.
    lease = await acquireLease({
      db,
      owner: RECONCILER_OWNER,
      nowMs
    });

    const bucketId = env.B2_EXPECTED_BUCKET_ID;
    const client = await createClient({
      applicationKeyId: env.B2_APPLICATION_KEY_ID,
      applicationKey: env.B2_APPLICATION_KEY,
      expectedBucketId: bucketId
    });
    const inventory = await buildInventory({ client, bucketId, limits });

    if (!inventory?.complete || inventory.status !== "complete") {
      outcome = {
        status: "degraded",
        reason: safeFailureReason({ message: inventory?.reason })
      };
    } else {
      const recorded = await recordInventory({
        db,
        inventory,
        lease,
        recordedBy: RECONCILER_OWNER
      });
      if (recorded?.status !== "complete" || recorded.generation !== lease.generation) {
        throw new Error("vault_reconciliation_lease_lost_before_finalize");
      }
      if (env.SOURCE_INTAKE_LEDGER_READY === "true") {
        await accountStoredSourceIntakeClaims({ db, generation: recorded.generation });
      }
      outcome = {
        status: "complete",
        generation: recorded.generation,
        observed_bytes: recorded.observed_bytes,
        object_count: recorded.object_count,
        inventory_expires_at: recorded.inventory_expires_at
      };
    }
  } catch (error) {
    outcome = {
      status: "degraded",
      reason: safeFailureReason(error)
    };
  }

  if (lease) {
    try {
      const released = await releaseLease({ db, lease });
      if (!released && outcome.status === "complete") {
        outcome = { status: "unknown", reason: "lease_release_unconfirmed" };
      }
    } catch {
      if (outcome.status === "complete")
        outcome = { status: "unknown", reason: "lease_release_unconfirmed" };
    }

    if (outcome.status !== "complete") {
      try {
        await recordFailureAudit({ db, lease, reason: outcome.reason });
      } catch {
        outcome = { status: "degraded", reason: "failure_audit_unavailable" };
      }
    }
  }

  return outcome;
}
