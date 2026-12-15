import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const ORIGIN = "https://palapa-devstudio.firnanda-bagus01.workers.dev";
const NOW_SECONDS = 1797336000;

function baseEnv(overrides = {}) {
  return {
    APP_ORIGIN: ORIGIN,
    FIREBASE_PROJECT_ID: "palapa-devstudio",
    FIREBASE_API_KEY: "test-public-api-key",
    FIREBASE_AUTH_DOMAIN: "palapa-devstudio.firebaseapp.com",
    FIREBASE_APP_ID: "test-app-id",
    SESSION_SECRET: "s".repeat(40),
    ASSETS: { fetch: async () => new Response("assets") },
    ...overrides
  };
}

function serviceEnv(overrides = {}) {
  const calls = { db: [], limits: [] };
  const DB = {
    calls: calls.db,
    prepare(sql) {
      return {
        sql,
        async first() {
          calls.db.push({ type: "first", sql });
          return { now_seconds: NOW_SECONDS };
        }
      };
    },
    async batch(statements) {
      calls.db.push({ type: "batch", statements });
      throw new Error("nonce batch must not run for invalid signature");
    }
  };
  const API_RATE_LIMITER = {
    async limit({ key }) {
      calls.limits.push(key);
      return { success: true };
    }
  };
  return {
    calls,
    env: baseEnv({
      DEVSTUDIO_API_ENABLED: "true",
      VAULT_RECONCILIATION_ENABLED: "true",
      VAULT_RECONCILIATION_HMAC_SECRET: "test-only-secret-material-with-at-least-32-bytes",
      B2_APPLICATION_KEY_ID: "test-key-id",
      B2_APPLICATION_KEY: "test-application-key",
      B2_EXPECTED_BUCKET_ID: "0123456789abcdef01234567",
      DB,
      API_RATE_LIMITER,
      ...overrides
    })
  };
}

function signedShapeRequest({ method = "POST", origin = null } = {}) {
  const headers = {
    "content-type": "application/json",
    "cf-connecting-ip": "203.0.113.10",
    "x-palapa-timestamp": String(NOW_SECONDS),
    "x-palapa-nonce": "a".repeat(64),
    "x-palapa-signature": "0".repeat(64)
  };
  if (origin !== null) headers.origin = origin;
  return new Request(ORIGIN + "/internal/vault/reconcile", {
    method, headers, body: method === "POST" ? "{}" : undefined
  });
}

test("reconciliation route is locked by default and does not touch D1 or B2", async () => {
  const request = signedShapeRequest();
  const response = await worker.fetch(request, baseEnv({
    VAULT_RECONCILIATION_ENABLED: "false"
  }));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "service_unavailable" });
});

test("route remains locked when any required secret or provider configuration is absent", async () => {
  const { env } = serviceEnv({ B2_APPLICATION_KEY: "" });
  const response = await worker.fetch(signedShapeRequest(), env);
  assert.equal(response.status, 503);
});

test("only POST is accepted on the internal route", async () => {
  const response = await worker.fetch(signedShapeRequest({ method: "GET" }), baseEnv());
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST");
});

test("per-IP limit is applied before HMAC verification", async () => {
  const { env, calls } = serviceEnv();
  env.API_RATE_LIMITER.limit = async ({ key }) => {
    calls.limits.push(key);
    return { success: false };
  };
  const response = await worker.fetch(signedShapeRequest(), env);
  assert.equal(response.status, 429);
  assert.equal(calls.db.length, 0);
  assert.deepEqual(calls.limits, ["vault-reconciliation-auth:ip:203.0.113.10"]);
});

test("invalid HMAC is rejected before provider authorization and does not require a browser session", async () => {
  const { env, calls } = serviceEnv();
  const response = await worker.fetch(signedShapeRequest(), env);
  assert.equal(response.status, 401);
  assert.equal(calls.db.filter(call => call.type === "first").length, 1);
  assert.equal(calls.db.some(call => call.type === "batch"), false);
  assert.equal(calls.limits.length, 1);
});

test("browser Origin is rejected before nonce claim or provider access", async () => {
  const { env, calls } = serviceEnv();
  const response = await worker.fetch(signedShapeRequest({
    origin: "https://attacker.example"
  }), env);
  assert.equal(response.status, 401);
  assert.equal(calls.db.some(call => call.type === "batch"), false);
});
