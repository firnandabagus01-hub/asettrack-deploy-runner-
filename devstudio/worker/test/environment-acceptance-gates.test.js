import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const ORIGIN = "https://palapa-devstudio-api.workers.dev";
const SECRET = "test-session-secret-for-api-route-that-is-long";
const UID = "acceptance-operator";
const b64 = value => Buffer.from(JSON.stringify(value)).toString("base64url");

async function sessionCookie() {
  const now = Math.floor(Date.now() / 1000);
  const payload = { uid: UID, email: "acceptance@example.test", role: "operator",
    iat: now, exp: now + 600, csrf: "csrf-value-that-is-long-enough-for-session" };
  const body = b64(payload);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return "devstudio_session=" + body + "." + Buffer.from(signature).toString("base64url");
}

function makeDb(changes = [1, 1]) {
  const statements = [];
  return {
    statements,
    prepare(sql) {
      const item = { sql, values: [] };
      statements.push(item);
      return { bind(...values) { item.values = values; return item; } };
    },
    async batch(items) {
      assert.equal(items.length, 2, "job creation and audit insertion must be atomic");
      return changes.map(count => ({ meta: { changes: count } }));
    }
  };
}

async function submit(environment, db, overrides = {}, target = "website") {
  const cookie = await sessionCookie();
  const request = new Request(ORIGIN + "/api/v1/projects/asettrack-dev/jobs", {
    method: "POST",
    headers: {
      cookie,
      origin: ORIGIN,
      "x-csrf-token": "csrf-value-that-is-long-enough-for-session",
      "content-type": "application/json",
      "cf-connecting-ip": "192.0.2.90"
    },
    body: JSON.stringify({ revision_id: "revision-verified-001", target, environment })
  });
  const env = {
    APP_ORIGIN: ORIGIN,
    FIREBASE_PROJECT_ID: "palapa-devstudio-test",
    FIREBASE_API_KEY: "public-test-api-key",
    FIREBASE_AUTH_DOMAIN: "palapa-devstudio-test.firebaseapp.com",
    FIREBASE_APP_ID: "1:123456:web:abcdef",
    SESSION_SECRET: SECRET,
    ASSETS: { fetch: async () => new Response("private") },
    DEVSTUDIO_API_ENABLED: "true",
    DB: db,
    API_RATE_LIMITER: { async limit() { return { success: true }; } },
    ...overrides
  };
  return worker.fetch(request, env);
}

test("Development and Staging accept only verified revisions and remain queued without dispatch", async () => {
  for (const target of ["website", "android-group"]) {
   for (const environment of ["development", "staging"]) {
    const db = makeDb();
    const response = await submit(environment, db, {}, target);
    assert.equal(response.status, 202, environment);
    const result = await response.json();
    assert.equal(result.job.environment, environment);
    assert.equal(result.job.status, "queued");
    assert.equal(result.dispatch, "disabled_pending_private_source_vault");
    assert.match(db.statements[0].sql, /INNER JOIN revision_verifications v/);
    assert.match(db.statements[0].sql, /v.source_sha256 = r.source_sha256 AND v.manifest_sha256 = r.manifest_sha256/);
    assert.match(db.statements[1].sql, /build.requested/);
    assert.deepEqual(db.statements[0].values.slice(1), [
      target, UID, UID, "revision-verified-001", environment, "asettrack-dev"
    ]);
   }
  }
});

test("Production is rejected before any database write or dispatch", async () => {
  const db = makeDb();
  const response = await submit("production", db);
  assert.equal(response.status, 400);
  assert.deepEqual(db.statements, []);
  assert.deepEqual(await response.json(), { error: "invalid_build_request" });
});

test("A revision without a matching immutable attestation cannot create a job", async () => {
  const db = makeDb([0, 0]);
  const response = await submit("staging", db);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "project_revision_not_found" });
  assert.match(db.statements[0].sql, /INNER JOIN revision_verifications v/);
  assert.match(db.statements[0].sql, /v.source_sha256 = r.source_sha256 AND v.manifest_sha256 = r.manifest_sha256/);
});

test("Missing API flag, D1, or rate limiter fails closed", async () => {
  const db = makeDb();
  const response = await submit("development", db, { DEVSTUDIO_API_ENABLED: "false" });
  assert.equal(response.status, 503);
  assert.deepEqual(db.statements, []);
  const noLimiter = await submit("development", db, { API_RATE_LIMITER: undefined });
  assert.equal(noLimiter.status, 503);
  assert.deepEqual(db.statements, []);
});
