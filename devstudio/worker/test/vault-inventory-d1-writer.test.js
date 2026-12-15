import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { recordVaultInventoryToD1 } from "../src/vault-inventory-d1-writer.js";

globalThis.crypto ??= webcrypto;

async function digest(objects) {
  const canonical = objects.map(({ ref, bytes }) => ({ ref, bytes }))
    .sort((a, b) => a.ref.localeCompare(b.ref));
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(canonical)));
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, "0")).join("");
}

function fakeDb({ failBatchAt = -1, superseded = false } = {}) {
  const calls = [];
  let batchNumber = 0;
  return {
    calls,
    prepare(sql) {
      return {
        sql,
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() { calls.push({ type: "first", sql }); return { generation: 42 }; }
      };
    },
    async batch(statements) {
      batchNumber += 1;
      calls.push({ type: "batch", statements: statements.map(s => ({ sql: s.sql, values: s.values })) });
      if (batchNumber === failBatchAt) return [{ success: false }];
      return statements.map(statement => ({\n        success: true,\n        meta: { changes: superseded && /UPDATE vault_quota_state/.test(statement.sql) ? 0 : 1 }\n      }));
    }
  };
}

test("stages objects in bounded batches and publishes only in final batch", async () => {
  const objects = Array.from({ length: 121 }, (_, i) => ({
    ref: i.toString(16).padStart(64, "0"), bytes: i + 1
  }));
  const inventory = {
    complete: true, status: "complete", objects,
    object_count: objects.length,
    observed_bytes: objects.reduce((sum, item) => sum + item.bytes, 0),
    inventory_sha256: await digest(objects)
  };
  const db = fakeDb();
  const result = await recordVaultInventoryToD1({
    db, inventory, recordedBy: "trusted-reconciler", nowMs: Date.parse("2026-12-15T12:00:00Z")
  });

  assert.equal(result.generation, 42);
  assert.equal(result.status, "complete");
  const batches = db.calls.filter(call => call.type === "batch");
  assert.equal(batches.length, 4); // 50 objects + snapshot, 50, 21, finalization
  assert.equal(batches[0].statements[0].sql.startsWith("INSERT INTO vault_inventory_snapshots"), true);
  assert.match(batches[0].statements[0].sql, /VALUES\\(\\?,\\?,\\?,\\?,0,\\?\\)/);\n  assert.equal(batches[0].statements[0].values[4], "trusted-reconciler");
  assert.equal(batches[0].statements.length, 51);
  assert.equal(batches[1].statements.length, 50);
  assert.equal(batches[2].statements.length, 21);
  assert.match(batches[3].statements[0].sql, /SET complete=1/);
  assert.match(batches[3].statements[1].sql, /inventory_status='complete'/);
});

test("rejects incomplete or digest-mismatched inventory before touching D1", async () => {
  const db = fakeDb();
  await assert.rejects(() => recordVaultInventoryToD1({
    db, inventory: { complete: false }, recordedBy: "trusted"
  }), /complete_inventory_required/);
  assert.equal(db.calls.length, 0);

  const objects = [{ ref: "a".repeat(64), bytes: 5 }];
  await assert.rejects(() => recordVaultInventoryToD1({
    db, inventory: {
      complete: true, status: "complete", objects, object_count: 1,
      observed_bytes: 5, inventory_sha256: "0".repeat(64)
    }, recordedBy: "trusted"
  }), /inventory_digest_mismatch/);
  assert.equal(db.calls.length, 0);
});

test("failed staging batch never attempts finalization or quota publication", async () => {
  const objects = [{ ref: "b".repeat(64), bytes: 7 }];
  const inventory = {
    complete: true, status: "complete", objects, object_count: 1,
    observed_bytes: 7, inventory_sha256: await digest(objects)
  };
  const db = fakeDb({ failBatchAt: 1 });
  await assert.rejects(() => recordVaultInventoryToD1({
    db, inventory, recordedBy: "trusted"
  }), /d1_inventory_batch_failed/);
  const batches = db.calls.filter(call => call.type === "batch");
  assert.equal(batches.length, 1);
  assert.equal(batches[0].statements.some(s => /SET complete=1/.test(s.sql)), false);
});

test("does not report success when a newer inventory generation already won", async () => {
  const objects = [{ ref: "c".repeat(64), bytes: 11 }];
  const inventory = {
    complete: true, status: "complete", objects, object_count: 1,
    observed_bytes: 11, inventory_sha256: await digest(objects)
  };
  const db = fakeDb({ superseded: true });
  await assert.rejects(() => recordVaultInventoryToD1({
    db, inventory, recordedBy: "trusted"
  }), /inventory_generation_superseded/);
  const batches = db.calls.filter(call => call.type === "batch");
  const finalBatch = batches.at(-1);
  assert.match(finalBatch.statements[1].sql, /inventory_generation IS NULL OR inventory_generation < \\?/);
});
