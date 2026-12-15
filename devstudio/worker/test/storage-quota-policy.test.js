import test from "node:test";
import assert from "node:assert/strict";
import {
  STORAGE_QUOTA,
  classifyStorageUsage,
  evaluateStorageAdmission
} from "../src/storage-quota-policy.js";

const GiB = 1024 ** 3;

test("quota policy defines warning, critical, and hard thresholds", () => {
  assert.equal(STORAGE_QUOTA.warningBytes, 6 * GiB);
  assert.equal(STORAGE_QUOTA.criticalBytes, 7.5 * GiB);
  assert.equal(STORAGE_QUOTA.hardLimitBytes, 8 * GiB);
});

test("usage classification changes at exact thresholds", () => {
  assert.equal(classifyStorageUsage(6 * GiB - 1).level, "normal");
  assert.equal(classifyStorageUsage(6 * GiB).level, "warning");
  assert.equal(classifyStorageUsage(7.5 * GiB).level, "critical");
  assert.equal(classifyStorageUsage(8 * GiB).level, "full");
});

test("admission permits an upload that reaches but does not exceed the hard cap", () => {
  const result = evaluateStorageAdmission(7 * GiB, 1 * GiB);
  assert.equal(result.allowed, true);
  assert.equal(result.projectedBytes, 8 * GiB);
  assert.equal(result.level, "critical");
});

test("admission rejects an upload that would exceed the hard cap", () => {
  const result = evaluateStorageAdmission(7 * GiB, 1 * GiB + 1);
  assert.equal(result.allowed, false);
  assert.equal(result.reason, "storage_limit_exceeded");
});

test("admission rejects when current usage is already at the hard cap", () => {
  assert.equal(evaluateStorageAdmission(8 * GiB, 1).allowed, false);
});

test("invalid, negative, fractional, and unsafe byte counts fail closed", () => {
  for (const [current, incoming] of [
    [-1, 1], [0, 0], [0, -1], [1.5, 1], [0, Number.MAX_SAFE_INTEGER + 1],
    [Number.NaN, 1], [Number.POSITIVE_INFINITY, 1]
  ]) {
    assert.equal(evaluateStorageAdmission(current, incoming).allowed, false);
  }
  assert.equal(classifyStorageUsage(-1).valid, false);
  assert.equal(classifyStorageUsage(Number.NaN).valid, false);
});

test("failed admission does not mutate usage or storage state", () => {
  const current = 8 * GiB - 10;
  const result = evaluateStorageAdmission(current, 11);
  assert.equal(result.allowed, false);
  assert.equal(current, 8 * GiB - 10);
});
