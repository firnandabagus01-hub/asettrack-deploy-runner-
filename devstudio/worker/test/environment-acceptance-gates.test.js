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

function makeDb(changes = [1, 1], claimId = "claim-verified-001") {
  const statements = [];
  return {
    statements,
    prepare(sql) {
      const item = { sql, values: [] };
      statements.push(item);
      return { bind(...values) {
        item.values = values;
        return { ...item, async first() { return sql.includes("source_intake_claims") && claimId ? { claim_id: claimId } : null; } };
      } };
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
    DEVSTUDIO_API_ENABLED: "false",
    DEVSTUDIO_BUILD_CENTER_ENABLED: "true",
    DB: db,
    API_RATE_LIMITER: { async limit() { return { success: true }; } },
    ...overrides
  };
  return worker.fetch(request, env);
}

test("Website Staging queues a verified B2 revision or safely falls back to legacy verified intake", async () => {
  const db = makeDb();
  const response = await submit("staging", db, {}, "website");
  assert.equal(response.status, 202);
  const result = await response.json();
  assert.equal(result.job.environment, "staging");
  assert.equal(result.job.target, "website");
  assert.equal(result.job.status, "queued");
  assert.equal(result.claim_id, "claim-verified-001");
  assert.equal(result.dispatch, "manual_workflow_dispatch_required");
  const b2Lookup = db.statements.find(item => item.sql.includes("source_vault_registrations"));
  const legacyClaim = db.statements.find(item => item.sql.includes("SELECT c.claim_id"));
  const jobInsert = db.statements.find(item => item.sql.includes("INSERT INTO jobs"));
  const auditInsert = db.statements.find(item => item.sql.includes("build.requested"));
  assert.ok(b2Lookup);
  assert.deepEqual(b2Lookup.values, [UID, "revision-verified-001", "asettrack-dev"]);
  assert.ok(legacyClaim);
  assert.match(legacyClaim.sql, /c.source_readback_verified_at IS NOT NULL/);
  assert.match(legacyClaim.sql, /c.manifest_readback_verified_at IS NOT NULL/);
  assert.match(legacyClaim.sql, /c.verification_id = v.verification_id/);
  assert.ok(jobInsert);
  assert.match(jobInsert.sql, /INNER JOIN source_intake_claims c/);
  assert.ok(auditInsert);
});

test("Android requires a B2 source registration and Development remains unavailable", async () => {
  const androidDb=makeDb();
  const android=await submit("staging",androidDb,{},"android-group");
  assert.equal(android.status,409);
  assert.deepEqual(await android.json(),{error:"android_b2_source_registration_required"});
  assert.equal(androidDb.statements.length,1);
  assert.match(androidDb.statements[0].sql,/source_vault_registrations/);

  const developmentDb=makeDb();
  const development=await submit("development",developmentDb,{},"website");
  assert.equal(development.status,409);
  assert.deepEqual(await development.json(),{error:"build_target_not_available"});
  assert.deepEqual(developmentDb.statements,[]);
});

test("Production is rejected before any database write or dispatch", async () => {
  const db = makeDb();
  const response = await submit("production", db);
  assert.equal(response.status, 409);
  assert.deepEqual(db.statements, []);
  assert.deepEqual(await response.json(), { error: "build_target_not_available" });
});

test("A revision without a matching immutable attestation and B2 claim cannot create a job", async () => {
  const db = makeDb([1, 1], null);
  const response = await submit("staging", db);
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "verified_b2_source_claim_required" });
  assert.equal(db.statements.length, 2);
  assert.ok(db.statements.some(item => item.sql.includes("source_vault_registrations")));
  assert.ok(db.statements.some(item => item.sql.includes("INNER JOIN source_intake_claims c")));
});

test("Missing dedicated Build Center flag, D1, or rate limiter fails closed", async () => {
  const db = makeDb();
  const response = await submit("staging", db, { DEVSTUDIO_BUILD_CENTER_ENABLED: "false" });
  assert.equal(response.status, 503);
  assert.deepEqual(db.statements, []);
  const noLimiter = await submit("staging", db, { API_RATE_LIMITER: undefined });
  assert.equal(noLimiter.status, 503);
  assert.deepEqual(db.statements, []);
});
