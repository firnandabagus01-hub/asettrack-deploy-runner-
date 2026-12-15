import test from "node:test";
import assert from "node:assert/strict";
import { reconcilePrivateVault } from "../src/vault-reconciliation-orchestrator.js";

const LEASE = {
  run_id: "orchestrator-run-1",
  generation: 9,
  owner: "devstudio-vault-reconciler",
  expires_at: "2026-12-17T12:30:00.000Z"
};
const ENV = {
  B2_APPLICATION_KEY_ID: "secret-key-id",
  B2_APPLICATION_KEY: "secret-application-key",
  B2_EXPECTED_BUCKET_ID: "0123456789abcdef01234567",
  owner: "untrusted-caller-value"
};

function dependencies({
  inventory = { complete: true, status: "complete", objects: [] },
  recordResult = {
    status: "complete", generation: LEASE.generation,
    observed_bytes: 120, object_count: 2, inventory_expires_at: "2026-12-17T13:00:00.000Z"
  },
  acquireError = null,
  clientError = null,
  releaseResult = true,
  auditError = null
} = {}) {
  const events = [];
  return {
    events,
    acquireLease: async args => {
      events.push({ step: "acquire", args });
      if (acquireError) throw acquireError;
      return LEASE;
    },
    createClient: async args => {
      events.push({ step: "client", args });
      if (clientError) throw clientError;
      return { capabilities: ["listFiles"] };
    },
    buildInventory: async args => {
      events.push({ step: "scan", args });
      return inventory;
    },
    recordInventory: async args => {
      events.push({ step: "record", args });
      return recordResult;
    },
    releaseLease: async args => {
      events.push({ step: "release", args });
      return releaseResult;
    },
    recordFailureAudit: async args => {
      events.push({ step: "audit", args });
      if (auditError) throw auditError;
      return true;
    }
  };
}

test("acquires lease before provider authorization, scan, and writer; then releases", async () => {
  const deps = dependencies();
  const result = await reconcilePrivateVault({
    db: {}, env: ENV, nowMs: Date.parse("2026-12-16T12:00:00Z"), dependencies: deps
  });
  assert.deepEqual(deps.events.map(item => item.step), ["acquire", "client", "scan", "record", "release"]);
  assert.equal(deps.events[0].args.owner, "devstudio-vault-reconciler");
  assert.equal(deps.events[0].args.owner === ENV.owner, false);
  assert.equal(deps.events[1].args.applicationKeyId, ENV.B2_APPLICATION_KEY_ID);
  assert.equal(deps.events[1].args.applicationKey, ENV.B2_APPLICATION_KEY);
  assert.equal(deps.events[1].args.expectedBucketId, ENV.B2_EXPECTED_BUCKET_ID);
  assert.equal(deps.events[3].args.lease, LEASE);
  assert.equal(deps.events[3].args.recordedBy, "devstudio-vault-reconciler");
  assert.equal(result.status, "complete");
  assert.equal(result.generation, LEASE.generation);
});

test("degraded provider inventory never reaches the D1 writer and always releases lease", async () => {
  const deps = dependencies({
    inventory: { complete: false, status: "degraded/unknown", reason: "unfinished_large_upload_present" }
  });
  const result = await reconcilePrivateVault({ db: {}, env: ENV, dependencies: deps });
  assert.deepEqual(deps.events.map(item => item.step), ["acquire", "client", "scan", "release", "audit"]);
  assert.equal(result.status, "degraded");
  assert.equal(result.reason, "unfinished_large_upload_present");
  assert.deepEqual(deps.events.at(-1).args, {
    db: {},
    lease: LEASE,
    reason: "unfinished_large_upload_present"
  });
});

test("provider authorization failure keeps quota degraded and releases lease", async () => {
  const deps = dependencies({ clientError: new Error("private-provider-response-body") });
  const result = await reconcilePrivateVault({ db: {}, env: ENV, dependencies: deps });
  assert.deepEqual(deps.events.map(item => item.step), ["acquire", "client", "release", "audit"]);
  assert.equal(result.status, "degraded");
  assert.equal(result.reason, "reconciliation_failed");
  assert.equal(JSON.stringify(result).includes("private-provider-response-body"), false);
});

test("lease acquisition failure prevents all provider calls", async () => {
  const deps = dependencies({ acquireError: new Error("vault_reconciliation_lease_unavailable") });
  const result = await reconcilePrivateVault({ db: {}, env: ENV, dependencies: deps });
  assert.deepEqual(deps.events.map(item => item.step), ["acquire"]);
  assert.equal(result.status, "degraded");
  assert.equal(result.reason, "vault_reconciliation_lease_unavailable");
});

test("writer cannot publish a generation different from the lease", async () => {
  const deps = dependencies({ recordResult: { status: "complete", generation: 10 } });
  const result = await reconcilePrivateVault({ db: {}, env: ENV, dependencies: deps });
  assert.equal(result.status, "degraded");
  assert.equal(result.reason, "vault_reconciliation_lease_lost_before_finalize");
  assert.deepEqual(deps.events.slice(-2).map(item => item.step), ["release", "audit"]);
});

test("a failed lease release prevents reporting a complete outcome", async () => {
  const deps = dependencies({ releaseResult: false });
  const result = await reconcilePrivateVault({ db: {}, env: ENV, dependencies: deps });
  assert.equal(result.status, "unknown");
  assert.equal(result.reason, "lease_release_unconfirmed");
});


test("failure audit write failure is surfaced as a coarse degraded state", async () => {
  const deps = dependencies({
    inventory: { complete: false, status: "degraded/unknown", reason: "unfinished_large_upload_present" },
    auditError: new Error("database error details")
  });
  const result = await reconcilePrivateVault({ db: {}, env: ENV, dependencies: deps });
  assert.equal(result.status, "degraded");
  assert.equal(result.reason, "failure_audit_unavailable");
  assert.equal(JSON.stringify(result).includes("database error details"), false);
});

test("invalid configuration fails before lease or provider activity", async () => {
  const deps = dependencies();
  await assert.rejects(() => reconcilePrivateVault({
    db: null, env: ENV, dependencies: deps
  }), /vault_reconciliation_configuration_required/);
  assert.equal(deps.events.length, 0);
});
