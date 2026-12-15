import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { authenticateVaultReconciliationRequest } from "../src/vault-reconciliation-request-auth.js";

globalThis.crypto ??= webcrypto;

const SECRET = "test-only-secret-material-with-at-least-32-bytes";
const NOW_SECONDS = 1797336000;

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function sign(timestamp, nonce, body = "{}") {
  const bodyHash = await sha256(body);
  const canonical = ["POST", "/internal/vault/reconcile", timestamp, nonce, bodyHash].join("\n");
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, "0")).join("");
}

function fakeDb({ nowSeconds = NOW_SECONDS } = {}) {
  const calls = [];
  const claimed = new Set();
  return {
    calls,
    claimed,
    prepare(sql) {
      return {
        sql,
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          calls.push({ type: "first", sql: this.sql, values: this.values });
          return { now_seconds: nowSeconds };
        }
      };
    },
    async batch(statements) {
      calls.push({ type: "batch", statements: statements.map(s => ({ sql: s.sql, values: s.values })) });
      const insert = statements[1];
      const hash = insert.values[0];
      if (claimed.has(hash)) return [
        { success: true, meta: { changes: 0 } },
        { success: true, meta: { changes: 0 } }
      ];
      claimed.add(hash);
      return [
        { success: true, meta: { changes: 0 } },
        { success: true, meta: { changes: 1 } }
      ];
    }
  };
}

async function requestFor({ timestamp = String(NOW_SECONDS), nonce = "a".repeat(64),
  body = "{}", path = "/internal/vault/reconcile", origin = null, signatureOverride = null } = {}) {
  const signature = signatureOverride || await sign(timestamp, nonce, body);
  const headers = {
    "content-type": "application/json",
    "x-palapa-timestamp": timestamp,
    "x-palapa-nonce": nonce,
    "x-palapa-signature": signature
  };
  if (origin !== null) headers.origin = origin;
  return new Request("https://worker.example" + path, { method: "POST", headers, body });
}

test("accepts valid HMAC request and stores only a nonce hash", async () => {
  const db = fakeDb();
  const nonce = "a".repeat(64);
  const request = await requestFor({ nonce });
  const result = await authenticateVaultReconciliationRequest({ request, secret: SECRET, db });
  assert.deepEqual(result, {
    authenticated: true,
    principal: "devstudio-vault-reconciler"
  });
  const batch = db.calls.find(call => call.type === "batch");
  assert.equal(batch.statements.length, 2);
  assert.match(batch.statements[0].sql, /expires_at <= strftime/);
  assert.match(batch.statements[0].sql, /ORDER BY expires_at,nonce_sha256 LIMIT 100/);
  assert.match(batch.statements[1].sql, /ON CONFLICT\(nonce_sha256\) DO NOTHING/);
  assert.equal(batch.statements[1].values[0], await sha256(nonce));
  assert.notEqual(batch.statements[1].values[0], nonce);
  assert.equal(batch.statements[1].values[1], "devstudio-vault-reconciler");
  assert.equal(batch.statements[1].values[2], 600);
});

test("rejects replayed nonce even when the HMAC signature is valid", async () => {
  const db = fakeDb();
  const request = await requestFor({ nonce: "b".repeat(64) });
  const first = await authenticateVaultReconciliationRequest({ request, secret: SECRET, db });
  const replay = await authenticateVaultReconciliationRequest({
    request: await requestFor({ nonce: "b".repeat(64) }), secret: SECRET, db
  });
  assert.equal(first.authenticated, true);
  assert.deepEqual(replay, { authenticated: false });
  assert.equal(db.calls.filter(call => call.type === "batch").length, 2);
});

test("rejects invalid signatures and stale timestamps before claiming a nonce", async () => {
  const db = fakeDb();
  const badSignature = await requestFor({
    nonce: "c".repeat(64), signatureOverride: "0".repeat(64)
  });
  const staleTimestamp = String(NOW_SECONDS - 301);
  const stale = await requestFor({ timestamp: staleTimestamp, nonce: "d".repeat(64) });
  assert.deepEqual(await authenticateVaultReconciliationRequest({
    request: badSignature, secret: SECRET, db
  }), { authenticated: false });
  assert.deepEqual(await authenticateVaultReconciliationRequest({
    request: stale, secret: SECRET, db
  }), { authenticated: false });
  assert.equal(db.calls.filter(call => call.type === "batch").length, 0);
});

test("rejects browser-originated, wrong-path, query-bearing, and nonempty-body requests", async () => {
  const db = fakeDb();
  for (const request of [
    await requestFor({ nonce: "e".repeat(64), origin: "https://attacker.example" }),
    await requestFor({ nonce: "f".repeat(64), path: "/internal/other" }),
    await requestFor({ nonce: "1".repeat(64), path: "/internal/vault/reconcile?force=1" }),
    await requestFor({ nonce: "2".repeat(64), body: "{\"run\":\"caller-controlled\"}" })
  ]) {
    assert.deepEqual(await authenticateVaultReconciliationRequest({
      request, secret: SECRET, db
    }), { authenticated: false });
  }
  assert.equal(db.calls.filter(call => call.type === "batch").length, 0);
});

test("rejects oversized body with a two-byte read limit before hashing or D1 access", async () => {
  const db = fakeDb();
  const oversized = await requestFor({
    nonce: "4".repeat(64),
    body: "x".repeat(1024 * 1024)
  });
  assert.deepEqual(await authenticateVaultReconciliationRequest({
    request: oversized, secret: SECRET, db
  }), { authenticated: false });
  assert.equal(db.calls.length, 0);
});

test("rejects missing or short secrets and malformed headers before D1 access", async () => {
  const db = fakeDb();
  const request = await requestFor({ nonce: "3".repeat(64) });
  assert.deepEqual(await authenticateVaultReconciliationRequest({
    request, secret: "short", db
  }), { authenticated: false });
  const malformed = new Request("https://worker.example/internal/vault/reconcile", {
    method: "POST",
    headers: { "content-type": "application/json", "x-palapa-timestamp": "bad" },
    body: "{}"
  });
  assert.deepEqual(await authenticateVaultReconciliationRequest({
    request: malformed, secret: SECRET, db
  }), { authenticated: false });
  assert.equal(db.calls.length, 0);
});
