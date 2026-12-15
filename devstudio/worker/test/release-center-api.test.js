import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const ORIGIN = "https://palapa-devstudio-api.workers.dev";
const SECRET = "test-session-secret-for-api-route-that-is-long";
const UID = "release-reader";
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
  const body = b64({ uid: UID, email: "release@example.test", role: "viewer",
    iat: now, exp: now + 600, csrf: "csrf-value-that-is-long-enough-for-session" });
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return "devstudio_session=" + body + "." + Buffer.from(signature).toString("base64url");
}
function apiEnv(DB, API_RATE_LIMITER) {
  return env({ DEVSTUDIO_API_ENABLED: "true", DB, API_RATE_LIMITER });
}
function limiter(fn = async () => ({ success: true })) {
  const keys = [];
  return { keys, API_RATE_LIMITER: { async limit({ key }) { keys.push(key); return fn(key); } } };
}

test("release candidates require a signed session and remain locked without infrastructure", async () => {
  const anonymous = await worker.fetch(req("/api/v1/projects/palapa/release-candidates"), env());
  assert.equal(anonymous.status, 401);
  const cookie = await sessionCookie();
  const locked = await worker.fetch(req("/api/v1/projects/palapa/release-candidates", {
    headers: { cookie }
  }), env());
  assert.equal(locked.status, 503);
  const missingDb = await worker.fetch(req("/api/v1/projects/palapa/release-candidates", {
    headers: { cookie }
  }), env({ DEVSTUDIO_API_ENABLED: "true", API_RATE_LIMITER: { limit: async () => ({ success: true }) } }));
  assert.equal(missingDb.status, 503);
});

test("release candidates include only verified successful staging artifacts and hide object keys", async () => {
  const cookie = await sessionCookie();
  let sql = "";
  let bound = [];
  const DB = { prepare(statement) {
    sql = statement;
    return { bind(...values) {
      bound = values;
      return { async all() { return { results: [{
        job_id: "job-stage-1", revision_id: "rev-verified-1", target: "website",
        artifact_sha256: "e".repeat(64), finished_at: "2026-12-15T12:00:00.000Z",
        source_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
        verified_at: "2026-12-15T11:00:00.000Z", artifact_object_key: "private/bucket/object"
      }] }; } };
    } };
  } };
  const rate = limiter();
  const response = await worker.fetch(req("/api/v1/projects/palapa/release-candidates", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.60" }
  }), apiEnv(DB, rate.API_RATE_LIMITER));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(bound, ["palapa", UID]);
  assert.match(sql, /INNER JOIN project_memberships/);
  assert.match(sql, /INNER JOIN revision_verifications/);
  assert.match(sql, /v\.source_sha256 = r\.source_sha256/);
  assert.match(sql, /e\.name = 'staging'/);
  assert.match(sql, /j\.status = 'succeeded'/);
  assert.match(sql, /j\.artifact_sha256 IS NOT NULL/);
  assert.match(sql, /LIMIT 50/);
  assert.deepEqual(rate.keys, ["release-candidates:uid:" + UID, "release-candidates:ip:192.0.2.60"]);
  const body = await response.json();
  assert.deepEqual(body.candidates[0], {
    job_id: "job-stage-1", revision_id: "rev-verified-1", target: "website",
    environment: "staging", status: "verified_staging_candidate",
    source_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
    artifact_sha256: "e".repeat(64), verified_at: "2026-12-15T11:00:00.000Z",
    finished_at: "2026-12-15T12:00:00.000Z",
    publication: "locked_pending_separate_approval"
  });
  assert.doesNotMatch(JSON.stringify(body), /private\/bucket|artifact_object_key/);
});

test("release candidates do not reveal projects without membership", async () => {
  const cookie = await sessionCookie();
  const DB = { prepare() { return { bind() { return { async all() { return { results: [] }; } }; } }; } };
  const response = await worker.fetch(req("/api/v1/projects/hidden/release-candidates", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.61" }
  }), apiEnv(DB, limiter().API_RATE_LIMITER));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { candidates: [] });
});

test("release candidates reject invalid slugs and non-GET methods", async () => {
  const cookie = await sessionCookie();
  const invalid = await worker.fetch(req("/api/v1/projects/Bad%20Slug/release-candidates", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.62" }
  }), apiEnv({ prepare() { throw new Error("D1 must not run"); } }, limiter().API_RATE_LIMITER));
  assert.equal(invalid.status, 400);
  const method = await worker.fetch(req("/api/v1/projects/palapa/release-candidates", {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}"
  }), env());
  assert.equal(method.status, 405);
  assert.equal(method.headers.get("allow"), "GET");
});

test("release candidates enforce per-UID and per-IP limits and hide D1 errors", async () => {
  const cookie = await sessionCookie();
  const rate = limiter(async key => ({ success: !key.startsWith("release-candidates:ip:") }));
  const limited = await worker.fetch(req("/api/v1/projects/palapa/release-candidates", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.63" }
  }), apiEnv({ prepare() { throw new Error("D1 must not run after rate limit"); } }, rate.API_RATE_LIMITER));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  const missingIp = await worker.fetch(req("/api/v1/projects/palapa/release-candidates", {
    headers: { cookie }
  }), apiEnv({ prepare() { throw new Error("D1 must not run without IP"); } }, limiter().API_RATE_LIMITER));
  assert.equal(missingIp.status, 503);
  const failed = await worker.fetch(req("/api/v1/projects/palapa/release-candidates", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.64" }
  }), apiEnv({ prepare() { throw new Error("private D1 diagnostic"); } }, limiter().API_RATE_LIMITER));
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: "service_unavailable" });
});
