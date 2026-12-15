import test from "node:test";
import assert from "node:assert/strict";
import { accountStoredSourceIntakeClaims } from "../src/source-intake-quota-accounting.js";

function fakeDb(result = { success: true, meta: { changes: 2 } }) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        sql, values: [],
        bind(...values) { this.values = values; return this; },
        async run() { calls.push({ sql: this.sql, values: this.values }); return result; }
      };
    }
  };
}

test("quota reservation releases only after later complete inventory confirms both object IDs and sizes", async () => {
  const db = fakeDb();
  const changes = await accountStoredSourceIntakeClaims({ db, generation: 17 });
  assert.equal(changes, 2);
  assert.match(db.calls[0].sql, /storage_status='stored'/);
  assert.match(db.calls[0].sql, /reserved_inventory_generation < \?/);
  assert.match(db.calls[0].sql, /source_obj\.stored_bytes=archive_size/);
  assert.match(db.calls[0].sql, /manifest_obj\.stored_bytes=manifest_size/);
  assert.match(db.calls[0].sql, /s\.complete=1/);
  assert.deepEqual(db.calls[0].values, [17,17,17,17]);
});

test("quota accounting fails closed on D1 errors", async () => {
  const db = fakeDb({ success: false, meta: { changes: 0 } });
  await assert.rejects(() => accountStoredSourceIntakeClaims({ db, generation: 18 }),
    /source_intake_quota_accounting_failed/);
});

test("quota accounting rejects invalid generation before database access", async () => {
  const db = fakeDb();
  await assert.rejects(() => accountStoredSourceIntakeClaims({ db, generation: 0 }),
    /source_intake_accounting_configuration_invalid/);
  assert.equal(db.calls.length, 0);
});
