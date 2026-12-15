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
