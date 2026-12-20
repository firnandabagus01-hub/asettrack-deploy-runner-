import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const ORIGIN = "https://palapa-devstudio-api.workers.dev";
const SECRET = "test-session-secret-for-api-route-that-is-long";
const UID = "security-reader";
const b64 = value => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

function req(path, options = {}) { return new Request(ORIGIN + path, options); }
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
async function sessionCookie() {
  const now = Math.floor(Date.now() / 1000);
  const body = b64({ uid: UID, email: "security@example.test", role: "viewer",
    iat: now, exp: now + 600, csrf: "csrf-value-that-is-long-enough-for-session" });
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return "devstudio_session=" + body + "." + Buffer.from(signature).toString("base64url");
}
function limiter(fn = async () => ({ success: true })) {
  const keys = [];
  return { keys, API_RATE_LIMITER: { async limit({ key }) { keys.push(key); return fn(key); } } };
}

test("security posture requires an authenticated session and rate limiter", async () => {
  const anonymous = await worker.fetch(req("/api/v1/security/status"), env({
    API_RATE_LIMITER: { async limit() { throw new Error("anonymous must not reach limiter"); } }
  }));
  assert.equal(anonymous.status, 401);
  const cookie = await sessionCookie();
  const missingLimiter = await worker.fetch(req("/api/v1/security/status", { headers: { cookie } }), env());
  assert.equal(missingLimiter.status, 503);
});

test("security posture returns only coarse readiness states and no secret values", async () => {
  const cookie = await sessionCookie();
  const rate = limiter();
  const response = await worker.fetch(req("/api/v1/security/status", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.70" }
  }), env({
    DEVSTUDIO_API_ENABLED: "false",
    DB: { marker: "private-database-binding" },
    SESSION_SECRET: SECRET,
    API_RATE_LIMITER: rate.API_RATE_LIMITER
  }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(rate.keys, ["security-status:uid:" + UID, "security-status:ip:192.0.2.70"]);
  const body = await response.json();
  assert.deepEqual(body.checks, [
    { id: "session", status: "authenticated" },
    { id: "firebase_auth", status: "configured" },
    { id: "api_feature_flag", status: "disabled" },
    { id: "metadata_database", status: "configured" },
    { id: "rate_limiter", status: "configured" },
    { id: "private_source_vault", status: "not_connected" },
    { id: "source_vault_inspector", status: "disabled" },
    { id: "build_center", status: "disabled" },
    { id: "artifact_bucket", status: "not_configured" },
    { id: "artifact_upload", status: "not_configured" },
    { id: "artifact_download", status: "not_configured" },
    { id: "website_staging_runner", status: "not_configured" },
    { id: "runner_verifier", status: "not_connected" },
    { id: "storage_cost_controls", status: "owner_confirmation_required" },
    { id: "free_tier_confirmation", status: "owner_confirmation_required" },
    { id: "production", status: "locked" }
  ]);
  assert.doesNotMatch(JSON.stringify(body), /test-session-secret|private-database-binding|SESSION_SECRET/);
});

test("security posture reports unconfigured metadata without pretending it is ready", async () => {
  const cookie = await sessionCookie();
  const response = await worker.fetch(req("/api/v1/security/status", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.71" }
  }), env({ API_RATE_LIMITER: limiter().API_RATE_LIMITER }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.checks.find(item => item.id === "metadata_database").status, "not_configured");
  assert.equal(body.checks.find(item => item.id === "private_source_vault").status, "not_connected");
  assert.equal(body.checks.find(item => item.id === "production").status, "locked");
});

test("security posture rate limits both UID and IP and hides limiter failures", async () => {
  const cookie = await sessionCookie();
  const rate = limiter(async key => ({ success: !key.startsWith("security-status:ip:") }));
  const limited = await worker.fetch(req("/api/v1/security/status", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.72" }
  }), env({ API_RATE_LIMITER: rate.API_RATE_LIMITER }));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  const missingIp = await worker.fetch(req("/api/v1/security/status", { headers: { cookie } }),
    env({ API_RATE_LIMITER: limiter().API_RATE_LIMITER }));
  assert.equal(missingIp.status, 503);
  const failed = await worker.fetch(req("/api/v1/security/status", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.73" }
  }), env({ API_RATE_LIMITER: { async limit() { throw new Error("private rate-limit diagnostic"); } } }));
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: "service_unavailable" });
});

test("security posture rejects non-GET methods", async () => {
  const cookie = await sessionCookie();
  const response = await worker.fetch(req("/api/v1/security/status", {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}"
  }), env({ API_RATE_LIMITER: limiter().API_RATE_LIMITER }));
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "GET");
});
