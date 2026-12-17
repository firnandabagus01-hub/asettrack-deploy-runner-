import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { recordVaultInventoryToD1 as recordVaultInventoryToD1Impl } from "../src/vault-inventory-d1-writer.js";

globalThis.crypto ??= webcrypto;

// Keep lease fixtures deterministic as wall-clock time advances.
const TEST_NOW_MS = Date.parse("2026-12-17T12:00:00.000Z");
const recordVaultInventoryToD1 = args =>
  recordVaultInventoryToD1Impl({ nowMs: TEST_NOW_MS, ...args });

async function digest(objects) {
  const canonical = objects.map(({ ref, bytes }) => ({ ref, bytes }))
    .sort((a, b) => a.ref.localeCompare(b.ref));
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(canonical)));
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, "0")).join("");
}

const lease = {
  run_id: "run-41",
  generation: 42,
  owner: "trusted-reconciler",
  expires_at: "2026-12-17T12:30:00.000Z"
};

function fakeDb({ failBatchAt = -1, superseded = false, leaseLostAt = -1 } = {}) {
  const calls = [];
  let batchNumber = 0;
  return {
    calls,
    prepare(sql) {
      return {
        sql,
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          calls.push({ type: "first", sql: this.sql, values: this.values });
          return {
            inventory_completed_at: "2026-12-16T12:00:00.000Z",
            inventory_expires_at: "2026-12-16T12:30:00.000Z"
          };
        }
      };
    },
    async batch(statements) {
      batchNumber += 1;
      calls.push({ type: "batch", statements: statements.map(s => ({ sql: s.sql, values: s.values })) });
      if (batchNumber === failBatchAt) return [{ success: false }];
      return statements.map(statement => ({
        success: true,
        meta: {
          changes: batchNumber === leaseLostAt ? 0 :
            superseded && /UPDATE vault_quota_state/.test(statement.sql) ? 0 : 1
        }
      }));
    }
  };
}

function inventoryFrom(objects) {
  return digest(objects).then(inventory_sha256 => ({
    complete: true, status: "complete", objects,
    object_count: objects.length,
    observed_bytes: objects.reduce((sum, item) => sum + item.bytes, 0),
    inventory_sha256
  }));
}

test("stages objects in bounded batches and publishes only with the preallocated lease generation", async () => {
  const objects = Array.from({ length: 121 }, (_, i) => ({
    ref: i.toString(16).padStart(64, "0"), bytes: i + 1
  }));
  const inventory = await inventoryFrom(objects);
  const db = fakeDb();
  const result = await recordVaultInventoryToD1({
    db, inventory, lease, recordedBy: lease.owner,
    nowMs: Date.parse("2026-12-15T12:00:00Z")
  });

  assert.equal(result.generation, lease.generation);
  assert.equal(result.status, "complete");
  const batches = db.calls.filter(call => call.type === "batch");
  assert.equal(batches.length, 4);
  assert.match(batches[0].statements[0].sql, /^INSERT INTO vault_inventory_snapshots/);
  assert.match(batches[0].statements[0].sql, /SELECT \?,\?,\?,\?,\?,\? WHERE EXISTS/);
  assert.match(batches[0].statements[0].sql, /active_run_id=\?/);
  assert.match(batches[0].statements[0].sql, /active_generation=\?/);
  assert.match(batches[0].statements[0].sql, /lease_owner=\?/);
  assert.match(batches[0].statements[0].sql, /lease_expires_at > strftime/);
  assert.equal(batches[0].statements[0].values[0], lease.generation);
  assert.equal(batches[0].statements[0].values[5], lease.owner);
  assert.equal(batches[0].statements[0].values[6], lease.run_id);
  assert.equal(batches[0].statements.length, 51);
  assert.equal(batches[1].statements.length, 50);
  assert.equal(batches[2].statements.length, 21);
  assert.match(batches[3].statements[0].sql, /SET complete=1/);
  assert.match(batches[3].statements[0].sql, /active_generation=\?/);
  assert.match(batches[3].statements[1].sql, /inventory_status='complete'/);
  assert.match(batches[3].statements[1].sql, /active_run_id=\?/);
  assert.match(batches[3].statements[1].sql, /inventory_completed_at=strftime/);
  assert.match(batches[3].statements[1].sql, /inventory_expires_at=strftime/);
  assert.match(batches[3].statements[1].sql, /1000\.0/);
  assert.equal(batches[3].statements[1].values.includes("2026-12-16T12:00:00.000Z"), false);
  const publicationRead = db.calls.find(call => call.type === "first");
  assert.match(publicationRead.sql, /inventory_status='complete'/);
  assert.deepEqual(publicationRead.values, [lease.generation, inventory.inventory_sha256]);
  assert.equal(result.inventory_completed_at, "2026-12-16T12:00:00.000Z");
  assert.equal(result.inventory_expires_at, "2026-12-16T12:30:00.000Z");
});

test("rejects incomplete or digest-mismatched inventory before touching D1", async () => {
  const db = fakeDb();
  await assert.rejects(() => recordVaultInventoryToD1({
    db, inventory: { complete: false }, lease, recordedBy: lease.owner
  }), /complete_inventory_required/);
  assert.equal(db.calls.length, 0);

  const objects = [{ ref: "a".repeat(64), bytes: 5 }];
  await assert.rejects(() => recordVaultInventoryToD1({
    db, inventory: {
      complete: true, status: "complete", objects, object_count: 1,
      observed_bytes: 5, inventory_sha256: "0".repeat(64)
    }, lease, recordedBy: lease.owner
  }), /inventory_digest_mismatch/);
  assert.equal(db.calls.length, 0);
});

test("requires a valid lease and recorder identity before touching D1", async () => {
  const db = fakeDb();
  const inventory = await inventoryFrom([]);
  await assert.rejects(() => recordVaultInventoryToD1({
    db, inventory, recordedBy: lease.owner
  }), /valid_reconciliation_lease_required/);
  await assert.rejects(() => recordVaultInventoryToD1({
    db, inventory, lease, recordedBy: "browser-user"
  }), /recorder_must_match_lease_owner/);
  await assert.rejects(() => recordVaultInventoryToD1({
    db, inventory, lease: { ...lease, expires_at: "2026-12-15T11:59:00Z" },
    recordedBy: lease.owner, nowMs: Date.parse("2026-12-15T12:00:00Z")
  }), /vault_reconciliation_lease_expired/);
  assert.equal(db.calls.length, 0);
});

test("failed staging batch never attempts finalization or quota publication", async () => {
  const inventory = await inventoryFrom([{ ref: "b".repeat(64), bytes: 7 }]);
  const db = fakeDb({ failBatchAt: 1 });
  await assert.rejects(() => recordVaultInventoryToD1({
    db, inventory, lease, recordedBy: lease.owner
  }), /d1_inventory_batch_failed/);
  const batches = db.calls.filter(call => call.type === "batch");
  assert.equal(batches.length, 1);
  assert.equal(batches[0].statements.some(s => /SET complete=1/.test(s.sql)), false);
});

test("does not stage objects if lease ownership is lost during first batch", async () => {
  const inventory = await inventoryFrom([{ ref: "d".repeat(64), bytes: 9 }]);
  const db = fakeDb({ leaseLostAt: 1 });
  await assert.rejects(() => recordVaultInventoryToD1({
    db, inventory, lease, recordedBy: lease.owner
  }), /vault_reconciliation_lease_lost_during_staging/);
  assert.equal(db.calls.filter(call => call.type === "batch").length, 1);
});

test("does not report success when a newer inventory generation already won", async () => {
  const inventory = await inventoryFrom([{ ref: "c".repeat(64), bytes: 11 }]);
  const db = fakeDb({ superseded: true });
  await assert.rejects(() => recordVaultInventoryToD1({
    db, inventory, lease, recordedBy: lease.owner
  }), /inventory_generation_superseded/);
  const batches = db.calls.filter(call => call.type === "batch");
  const finalBatch = batches.at(-1);
  assert.match(finalBatch.statements[1].sql, /inventory_generation IS NULL OR inventory_generation < \?/);
  assert.match(finalBatch.statements[1].sql, /active_generation=\?/);
});

test("zero-object inventory still requires and finalizes the current lease", async () => {
  const inventory = await inventoryFrom([]);
  const db = fakeDb();
  const result = await recordVaultInventoryToD1({
    db, inventory, lease, recordedBy: lease.owner
  });
  assert.equal(result.generation, lease.generation);
  const batches = db.calls.filter(call => call.type === "batch");
  assert.equal(batches.length, 2);
  assert.equal(batches[0].statements.length, 1);
});
