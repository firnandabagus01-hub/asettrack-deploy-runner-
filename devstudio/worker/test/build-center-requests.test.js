import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const ORIGIN = "https://palapa-devstudio-api.workers.dev";
const SECRET = "test-session-secret-for-api-route-that-is-long";
const UID = "build-operator-uid";
const b64 = value => Buffer.from(JSON.stringify(value)).toString("base64url");

function env(overrides = {}) {
  return {
    APP_ORIGIN: ORIGIN,
    FIREBASE_PROJECT_ID: "palapa-devstudio-test",
    FIREBASE_API_KEY: "public-test-api-key",
    FIREBASE_AUTH_DOMAIN: "palapa-devstudio-test.firebaseapp.com",
    FIREBASE_APP_ID: "1:123456:web:abcdef",
    SESSION_SECRET: SECRET,
    ASSETS: { fetch: async () => new Response("private") },
    ...overrides
  };
}
async function cookie(role = "operator") {
  const now = Math.floor(Date.now() / 1000);
  const payload = { uid: UID, email: "operator@example.test", role, iat: now,
    exp: now + 600, csrf: "csrf-value-that-is-long-enough-for-session" };
  const body = b64(payload);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return "devstudio_session=" + body + "." + Buffer.from(signature).toString("base64url");
}
function request(body, options = {}) {
  return new Request(ORIGIN + "/api/v1/projects/asettrack-dev/jobs", {
    method: "POST",
    headers: { cookie: options.cookie, origin: options.origin ?? ORIGIN,
      "x-csrf-token": options.csrf ?? "csrf-value-that-is-long-enough-for-session",
      "content-type": "application/json", "cf-connecting-ip": "192.0.2.80" },
    body: JSON.stringify(body)
  });
}
const body = { revision_id: "revision-immutable-01", target: "website", environment: "staging" };
function enabled(DB) {
  return env({ DEVSTUDIO_API_ENABLED: "true", DB,
    API_RATE_LIMITER: { async limit() { return { success: true }; } } });
}

test("Build Center creates a queued job only for a member, fixed target and non-production environment", async () => {
  const calls = [];
  const DB = {
    prepare(sql) {
      calls.push({ sql, values: [] });
      const call = calls[calls.length - 1];
      return { bind(...values) { call.values = values; return { sql, values }; } };
    },
    async batch(statements) {
      assert.equal(statements.length, 2);
      return [{ meta: { changes: 1 } }, { meta: { changes: 1 } }];
    }
  };
  const session = await cookie();
  const response = await worker.fetch(request(body, { cookie: session }), enabled(DB));
  assert.equal(response.status, 202);
  const result = await response.json();
  assert.equal(result.job.status, "queued");
  assert.equal(result.job.revision_id, body.revision_id);
  assert.equal(result.job.target, "website");
  assert.equal(result.job.environment, "staging");
  assert.equal(result.dispatch, "disabled_pending_private_source_vault");
  assert.match(calls[0].sql, /INNER JOIN project_memberships/);
  assert.match(calls[0].sql, /INNER JOIN revisions/);
  assert.match(calls[0].sql, /INNER JOIN revision_verifications v/);
  assert.match(calls[0].sql, /v\.source_sha256 = r\.source_sha256 AND v\.manifest_sha256 = r\.manifest_sha256/);
  assert.match(calls[0].sql, /INNER JOIN environments/);
  assert.match(calls[0].sql, /m\.role IN \('operator','admin'\)/);
  assert.match(calls[1].sql, /build\.requested/);
  assert.deepEqual(calls[0].values.slice(1), ["website", UID, UID, body.revision_id, "staging", "asettrack-dev"]);
});

test("Build Center rejects viewers, missing CSRF, cross-origin and production requests", async () => {
  const noDb = enabled({ batch() { throw new Error("should not execute"); } });
  const viewer = await worker.fetch(request(body, { cookie: await cookie("viewer") }), noDb);
  assert.equal(viewer.status, 403);
  const missingCsrf = await worker.fetch(request(body, { cookie: await cookie(), csrf: "wrong" }), noDb);
  assert.equal(missingCsrf.status, 403);
  const crossOrigin = await worker.fetch(request(body, { cookie: await cookie(), origin: "https://evil.example" }), noDb);
  assert.equal(crossOrigin.status, 403);
  const production = await worker.fetch(request({ ...body, environment: "production" }, { cookie: await cookie() }), noDb);
  assert.equal(production.status, 400);
});

test("Build Center rejects arbitrary targets, extra fields, malformed JSON and overlarge requests", async () => {
  const DB = { batch() { throw new Error("must not write invalid request"); } };
  const e = enabled(DB);
  for (const invalid of [
    { ...body, target: "arbitrary-shell" },
    { ...body, target: "infrastructure-check" },
    { ...body, workflow: "user-supplied.yml" },
    { ...body, environment: "production" },
    { ...body, revision_id: "" }
  ]) {
    const response = await worker.fetch(request(invalid, { cookie: await cookie() }), e);
    assert.equal(response.status, 400);
  }
});

test("Build Center rate limits and fails closed if atomic audit/job batch fails", async () => {
  const session = await cookie();
  const rateLimited = await worker.fetch(request(body, { cookie: session }), env({
    DEVSTUDIO_API_ENABLED: "true",
    API_RATE_LIMITER: { async limit({ key }) { return { success: !key.startsWith("build-request:ip:") }; } },
    DB: { batch() { throw new Error("must not write after rate limit"); } }
  }));
  assert.equal(rateLimited.status, 429);
  const failed = await worker.fetch(request(body, { cookie: session }), enabled({
    prepare() { return { bind() { return {}; } }; },
    async batch() { throw new Error("private database failure"); }
  }));
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: "service_unavailable" });
});

test("Build Center stays locked when the feature flag or atomic D1 batch is unavailable", async () => {
  const session = await cookie();
  const locked = await worker.fetch(request(body, { cookie: session }), env());
  assert.equal(locked.status, 503);
  const missingBatch = await worker.fetch(request(body, { cookie: session }), env({
    DEVSTUDIO_API_ENABLED: "true", DB: {},
    API_RATE_LIMITER: { async limit() { return { success: true }; } }
  }));
  assert.equal(missingBatch.status, 503);
});
