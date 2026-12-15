import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { handleVaultReconciliationRequest } from "../src/vault-reconciliation-http-handler.js";

globalThis.crypto ??= webcrypto;

const SECRET = "candidate-only-hmac-secret-with-at-least-32-bytes";
const NOW = 1797336000;
const LEASE = {
  run_id: "handler-run-1",
  generation: 12,
  owner: "devstudio-vault-reconciler",
  expires_at: "2026-12-17T12:30:00.000Z"
};

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function signedRequest({ nonce = "a".repeat(64), origin = null } = {}) {
  const timestamp = String(NOW);
  const bodyHash = await sha256("{}");
  const canonical = ["POST", "/internal/vault/reconcile", timestamp, nonce, bodyHash].join("\n");
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(canonical));
  const hex = Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, "0")).join("");
  const headers = {
    "content-type": "application/json",
    "x-palapa-timestamp": timestamp,
    "x-palapa-nonce": nonce,
    "x-palapa-signature": hex,
    "cf-connecting-ip": "203.0.113.10"
  };
  if (origin) headers.origin = origin;
  return new Request("https://worker.example/internal/vault/reconcile", {
    method: "POST", headers, body: "{}"
  });
}

function fakeDb() {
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
          return { now_seconds: NOW };
        }
      };
    },
    async batch(statements) {
      calls.push({ type: "batch", statements });
      return [
        { success: true, meta: { changes: 0 } },
        { success: true, meta: { changes: 1 } }
      ];
    }
  };
}

function environment({ enabled = "true", limiter = null } = {}) {
  const limitCalls = [];
  const rateLimiter = limiter || {
    async limit({ key }) {
      limitCalls.push(key);
      return { success: true };
    }
  };
  return {
    env: {
      VAULT_RECONCILIATION_ENABLED: enabled,
      DEVSTUDIO_API_ENABLED: "true",
      VAULT_RECONCILIATION_HMAC_SECRET: SECRET,
      B2_APPLICATION_KEY_ID: "candidate-key-id",
      B2_APPLICATION_KEY: "candidate-application-key",
      B2_EXPECTED_BUCKET_ID: "0123456789abcdef01234567",
      DB: fakeDb(),
      API_RATE_LIMITER: rateLimiter
    },
    limitCalls
  };
}

function orchestratorDependencies(events) {
  return {
    acquireLease: async args => { events.push("lease"); return LEASE; },
    createClient: async () => { events.push("authorize"); return { capabilities: ["listFiles"] }; },
    buildInventory: async () => { events.push("scan"); return { complete: true, status: "complete" }; },
    recordInventory: async () => {
      events.push("record");
      return {
        status: "complete", generation: LEASE.generation,
        observed_bytes: 1234, object_count: 4,
        inventory_expires_at: "2026-12-17T13:00:00.000Z"
      };
    },
    releaseLease: async () => { events.push("release"); return true; }
  };
}

test("disabled feature flag leaves handler inert and performs no D1 or rate-limit work", async () => {
  const { env, limitCalls } = environment({ enabled: "false" });
  const response = await handleVaultReconciliationRequest({
    request: await signedRequest(), env
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "service_unavailable" });
  assert.equal(env.DB.calls.length, 0);
  assert.equal(limitCalls.length, 0);
});

test("source-level owner lock blocks activation even when all runtime flags and secrets are present", async () => {
  const { env, limitCalls } = environment({ enabled: "true" });
  env.DEVSTUDIO_API_ENABLED = "true";
  const response = await handleVaultReconciliationRequest({
    request: await signedRequest(), env
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "service_unavailable" });
  assert.equal(env.DB.calls.length, 0);
  assert.equal(limitCalls.length, 0);
});

test("general DevStudio API gate also keeps reconciliation handler inert", async () => {
  const { env, limitCalls } = environment();
  env.DEVSTUDIO_API_ENABLED = "false";
  const response = await handleVaultReconciliationRequest({
    request: await signedRequest(), env
  });
  assert.equal(response.status, 503);
  assert.equal(env.DB.calls.length, 0);
  assert.equal(limitCalls.length, 0);
});

test("rate limits before HMAC verification and does not reconcile when limited", async () => {
  const { env, limitCalls } = environment();
  env.API_RATE_LIMITER.limit = async ({ key }) => {
    limitCalls.push(key);
    return { success: false };
  };
  const response = await handleVaultReconciliationRequest({
    request: await signedRequest(), env
  });
  assert.equal(response.status, 429);
  assert.deepEqual(await response.json(), { error: "rate_limited" });
  assert.deepEqual(limitCalls, ["vault-reconciliation-auth:ip:203.0.113.10"]);
  assert.equal(env.DB.calls.length, 0);
});

test("valid signed request runs lease, B2 scan, D1 writer, and release in order", async () => {
  const { env, limitCalls } = environment();
  const events = [];
  const response = await handleVaultReconciliationRequest({
    request: await signedRequest(), env,
    dependencies: { orchestrator: orchestratorDependencies(events) }
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: "complete",
    generation: 12,
    inventory_expires_at: "2026-12-17T13:00:00.000Z"
  });
  assert.deepEqual(events, ["lease", "authorize", "scan", "record", "release"]);
  assert.equal(limitCalls.length, 2);
  assert.ok(limitCalls.some(key => key.startsWith("vault-reconciliation-auth:ip:")));
  assert.ok(limitCalls.some(key => key.includes("vault-reconciliation-run:principal:")));
  assert.equal(env.DB.calls.filter(call => call.type === "batch").length, 1);
});

test("invalid signature is rejected and never starts a reconciliation", async () => {
  const { env } = environment();
  const request = await signedRequest({ nonce: "b".repeat(64) });
  const headers = new Headers(request.headers);
  headers.set("x-palapa-signature", "0".repeat(64));
  const invalid = new Request(request.url, { method: "POST", headers, body: "{}" });
  const events = [];
  const response = await handleVaultReconciliationRequest({
    request: invalid, env,
    dependencies: { orchestrator: orchestratorDependencies(events) }
  });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "unauthorized" });
  assert.deepEqual(events, []);
  assert.equal(env.DB.calls.filter(call => call.type === "batch").length, 0);
  assert.equal(env.DB.calls.filter(call => call.type === "first").length, 1);
});

test("only POST is accepted and the method check precedes feature gates", async () => {
  const { env } = environment({ enabled: "false" });
  const response = await handleVaultReconciliationRequest({
    request: new Request("https://worker.example/internal/vault/reconcile", { method: "GET" }),
    env
  });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST");
});

test("missing client IP or rate-limit binding fails closed", async () => {
  const { env } = environment();
  const request = await signedRequest();
  const headers = new Headers(request.headers);
  headers.delete("cf-connecting-ip");
  const noIp = new Request(request.url, { method: "POST", headers, body: "{}" });
  assert.equal((await handleVaultReconciliationRequest({ request: noIp, env })).status, 503);

  const noLimiter = { ...env, API_RATE_LIMITER: undefined };
  assert.equal((await handleVaultReconciliationRequest({
    request: await signedRequest(), env: noLimiter
  })).status, 503);
});
