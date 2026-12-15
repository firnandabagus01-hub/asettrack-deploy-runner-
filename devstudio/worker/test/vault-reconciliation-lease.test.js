import test from "node:test";
import assert from "node:assert/strict";
import {
  acquireVaultReconciliationLease,
  releaseVaultReconciliationLease
} from "../src/vault-reconciliation-lease.js";

function fakeDb({ acquireChanges = [1, 1], generation = 8, releaseChanges = 1 } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        sql,
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          calls.push({ type: "first", sql: this.sql, values: this.values });
          return { active_generation: generation, lease_acquired_at: "2026-12-16T12:00:00.000Z", lease_expires_at: "2026-12-16T12:30:00.000Z" };
        },
        async run() {
          calls.push({ type: "run", sql: this.sql, values: this.values });
          return { success: true, meta: { changes: releaseChanges } };
        }
      };
    },
    async batch(statements) {
      calls.push({ type: "batch", statements: statements.map(s => ({ sql: s.sql, values: s.values })) });
      return statements.map((_, i) => ({ success: true, meta: { changes: acquireChanges[i] ?? 0 } }));
    }
  };
}

test("acquires one lease and degrades quota in the same D1 batch", async () => {
  const db = fakeDb({ generation: 8 });
  const lease = await acquireVaultReconciliationLease({
    db, owner: "trusted-reconciler", runId: "run-8"
  });
  assert.deepEqual(lease, {
    run_id: "run-8",
    generation: 8,
    owner: "trusted-reconciler",
    acquired_at: "2026-12-16T12:00:00.000Z",
    expires_at: "2026-12-16T12:30:00.000Z"
  });
  const batch = db.calls.find(call => call.type === "batch");
  assert.equal(batch.statements.length, 2);
  assert.match(batch.statements[0].sql, /generation_counter=generation_counter\+1/);
  assert.match(batch.statements[0].sql, /lease_expires_at <= strftime/);
  assert.ok(batch.statements[0].sql.includes("EXISTS (SELECT 1 FROM vault_quota_state"));
  assert.match(batch.statements[0].sql, /lease_acquired_at=strftime/);
  assert.match(batch.statements[0].sql, /lease_expires_at=strftime/);
  assert.match(batch.statements[0].sql, /1000\.0/);
  assert.equal(batch.statements[0].sql.includes('milliseconds'), false);
  assert.match(batch.statements[1].sql, /inventory_status='degraded'/);
  assert.equal(batch.statements[0].values.length, 3);
  assert.equal(batch.statements[0].values[2], 30 * 60 * 1000);
  assert.deepEqual(batch.statements[0].values.slice(0, 2), ["run-8", "trusted-reconciler"]);
  assert.equal(db.calls.filter(call => call.type === "first").length, 1);
  const select = db.calls.find(call => call.type === "first");
  assert.match(select.sql, /lease_expires_at > strftime/);
});

test("does not return a lease when another run owns the active lease", async () => {
  const db = fakeDb({ acquireChanges: [0, 0] });
  await assert.rejects(() => acquireVaultReconciliationLease({
    db, owner: "trusted-reconciler", runId: "run-contender",
  }), /lease_unavailable/);
  assert.equal(db.calls.some(call => call.type === "first"), false);
});

test("rejects invalid owner and lease duration before D1 access", async () => {
  const db = fakeDb();
  await assert.rejects(() => acquireVaultReconciliationLease({
    db, owner: "", runId: "run-invalid"
  }), /trusted_lease_owner_required/);
  await assert.rejects(() => acquireVaultReconciliationLease({
    db, owner: "trusted", runId: "run-invalid", ttlMs: 60 * 60 * 1000 + 1
  }), /invalid_lease_limits/);
  assert.equal(db.calls.length, 0);
});

test("release is bound to the exact run, generation, and owner", async () => {
  const db = fakeDb({ releaseChanges: 1 });
  const lease = { run_id: "run-8", generation: 8, owner: "trusted-reconciler" };
  const released = await releaseVaultReconciliationLease({ db, lease });
  assert.equal(released, true);
  const call = db.calls.find(item => item.type === "run");
  assert.match(call.sql, /active_run_id=\? AND active_generation=\? AND lease_owner=\?/);
  assert.deepEqual(call.values.slice(2), ["run-8", 8, "trusted-reconciler"]);
});

test("stale run cannot release a recovered lease", async () => {
  const db = fakeDb({ releaseChanges: 0 });
  const released = await releaseVaultReconciliationLease({
    db,
    lease: { run_id: "old-run", generation: 7, owner: "trusted-reconciler" },
  });
  assert.equal(released, false);
});

test("lease helper never calls provider APIs or exposes an HTTP route", async () => {
  const db = fakeDb();
  await acquireVaultReconciliationLease({
    db, owner: "trusted-reconciler", runId: "run-8",
    nowMs: Date.parse("2026-12-16T12:00:00.000Z")
  });
  assert.equal(db.calls.some(call => JSON.stringify(call).includes("b2_")), false);
});
