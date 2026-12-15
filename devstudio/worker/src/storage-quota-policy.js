// Internal DevStudio vault capacity policy. This is a pure admission helper;
// it does not query B2 usage or activate an upload path by itself.
export const STORAGE_QUOTA = Object.freeze({
  warningBytes: 6 * 1024 ** 3,
  criticalBytes: 7.5 * 1024 ** 3,
  hardLimitBytes: 8 * 1024 ** 3
});

export function evaluateStorageAdmission(currentBytes, incomingBytes) {
  if (!Number.isSafeInteger(currentBytes) || currentBytes < 0 ||
      !Number.isSafeInteger(incomingBytes) || incomingBytes <= 0) {
    return { allowed: false, level: "unknown", reason: "invalid_byte_count" };
  }
  if (currentBytes > STORAGE_QUOTA.hardLimitBytes ||
      incomingBytes > STORAGE_QUOTA.hardLimitBytes - currentBytes) {
    return {
      allowed: false,
      level: currentBytes >= STORAGE_QUOTA.hardLimitBytes ? "full" :
        currentBytes >= STORAGE_QUOTA.criticalBytes ? "critical" :
        currentBytes >= STORAGE_QUOTA.warningBytes ? "warning" : "normal",
      reason: "storage_limit_exceeded",
      currentBytes,
      incomingBytes,
      projectedBytes: currentBytes + incomingBytes,
      hardLimitBytes: STORAGE_QUOTA.hardLimitBytes
    };
  }
  const projectedBytes = currentBytes + incomingBytes;
  const level = projectedBytes >= STORAGE_QUOTA.hardLimitBytes ? "full" :
    projectedBytes >= STORAGE_QUOTA.criticalBytes ? "critical" :
    projectedBytes >= STORAGE_QUOTA.warningBytes ? "warning" : "normal";
  return {
    allowed: true,
    level,
    reason: null,
    currentBytes,
    incomingBytes,
    projectedBytes,
    hardLimitBytes: STORAGE_QUOTA.hardLimitBytes
  };
}

export function classifyStorageUsage(currentBytes) {
  if (!Number.isSafeInteger(currentBytes) || currentBytes < 0) {
    return { level: "unknown", valid: false };
  }
  if (currentBytes >= STORAGE_QUOTA.hardLimitBytes) return { level: "full", valid: true };
  if (currentBytes >= STORAGE_QUOTA.criticalBytes) return { level: "critical", valid: true };
  if (currentBytes >= STORAGE_QUOTA.warningBytes) return { level: "warning", valid: true };
  return { level: "normal", valid: true };
}


// Admission bridge for a future trusted inventory + atomic reservation route.
// This is a pure policy function: callers must load inventory and reservations
// from trusted storage; this helper does not fetch providers or mutate a ledger.
export function evaluateInventoryGatedAdmission(inventory, reservedBytes, incomingBytes, nowMs) {
  if (!inventory || typeof inventory !== "object" || Array.isArray(inventory) ||
      inventory.complete !== true || inventory.status !== "complete" ||
      !Number.isSafeInteger(inventory.observed_bytes) || inventory.observed_bytes < 0) {
    return { allowed: false, level: "unknown", reason: "inventory_unavailable" };
  }
  if (!Number.isSafeInteger(inventory.expires_at_ms) ||
      !Number.isSafeInteger(nowMs) || nowMs < 0) {
    return { allowed: false, level: "unknown", reason: "inventory_expiry_invalid" };
  }
  if (inventory.expires_at_ms <= nowMs) {
    return { allowed: false, level: "unknown", reason: "inventory_stale" };
  }
  if (!Number.isSafeInteger(reservedBytes) || reservedBytes < 0) {
    return { allowed: false, level: "unknown", reason: "reservation_total_invalid" };
  }
  if (inventory.observed_bytes > Number.MAX_SAFE_INTEGER - reservedBytes) {
    return { allowed: false, level: "unknown", reason: "accounting_total_overflow" };
  }
  const accountedBytes = inventory.observed_bytes + reservedBytes;
  return evaluateStorageAdmission(accountedBytes, incomingBytes);
}
