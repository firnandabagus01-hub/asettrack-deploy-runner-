import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const ORIGIN = "https://palapa-devstudio-api.workers.dev";
const SECRET = "test-session-secret-for-api-route-that-is-long";
const UID = "project-audit-reader";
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
async function sessionCookie(overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { uid: UID, email: "audit@example.test", role: "viewer",
    iat: now, exp: now + 600, csrf: "csrf-value-that-is-long-enough-for-session" };
  Object.assign(payload, overrides);
  const body = b64(payload);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return "devstudio_session=" + body + "." + Buffer.from(signature).toString("base64url");
}
function apiEnv(DB, API_RATE_LIMITER, extra = {}) {
  return env({ DEVSTUDIO_API_ENABLED: "true", DB, API_RATE_LIMITER, ...extra });
}
function emptyDb() {
  return { prepare() { return { bind() { return { async all() { return { results: [] }; } }; } }; } };
}
function limiter(fn = async () => ({ success: true })) {
  const keys = [];
  return { keys, API_RATE_LIMITER: { async limit({ key }) { keys.push(key); return fn(key); } } };
}

test("audit events require a signed session and remain disabled without explicit infrastructure", async () => {
  const anonymous = await worker.fetch(req("/api/v1/projects/palapa/audit-events"), env());
  assert.equal(anonymous.status, 401);
  const cookie = await sessionCookie();
  const locked = await worker.fetch(req("/api/v1/projects/palapa/audit-events", { headers: { cookie } }), env());
  assert.equal(locked.status, 503);
  const missingDb = await worker.fetch(req("/api/v1/projects/palapa/audit-events", { headers: { cookie } }),
    env({ DEVSTUDIO_API_ENABLED: "true", API_RATE_LIMITER: { limit: async () => ({ success: true }) } }));
  assert.equal(missingDb.status, 503);
});

test("audit events are membership-scoped and exclude arbitrary details_json", async () => {
  const cookie = await sessionCookie();
  let sql = "";
  let values = [];
  const DB = { prepare(statement) {
    sql = statement;
    return { bind(...args) {
      values = args;
      return { async all() { return { results: [{
        event_id: "evt-9", actor_id: "actor-2", action: "revision.created",
        resource_type: "revision", resource_id: "rev-2",
        created_at: "2026-12-15T10:00:00.000Z",
        details_json: '{"secret":"must-not-leak"}'
      }] }; } };
    } };
  } };
  const rate = limiter();
  const response = await worker.fetch(req("/api/v1/projects/palapa/audit-events", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.44" }
  }), apiEnv(DB, rate.API_RATE_LIMITER));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(values, ["palapa", UID]);
  assert.match(sql, /INNER JOIN project_memberships/);
  assert.match(sql, /INNER JOIN audit_events a ON a\.project_id = p\.project_id/);
  assert.match(sql, /m\.user_id = \?/);
  assert.match(sql, /p\.status = 'active'/);
  assert.match(sql, /LIMIT 50/);
  assert.doesNotMatch(sql, /details_json/);
  assert.deepEqual(rate.keys, ["project-audit:uid:" + UID, "project-audit:ip:192.0.2.44"]);
  const body = await response.json();
  assert.deepEqual(body, { events: [{
    event_id: "evt-9", actor_id: "actor-2", action: "revision.created",
    resource_type: "revision", resource_id: "rev-2", created_at: "2026-12-15T10:00:00.000Z"
  }] });
  assert.doesNotMatch(JSON.stringify(body), /must-not-leak|secret/);
});

test("audit events do not reveal projects without membership", async () => {
  const cookie = await sessionCookie();
  const response = await worker.fetch(req("/api/v1/projects/hidden/audit-events", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.45" }
  }), apiEnv(emptyDb(), limiter().API_RATE_LIMITER));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { events: [] });
});

test("audit events reject invalid slugs and non-GET methods", async () => {
  const cookie = await sessionCookie();
  const rate = limiter();
  const invalid = await worker.fetch(req("/api/v1/projects/Bad%20Slug/audit-events", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.46" }
  }), apiEnv(emptyDb(), rate.API_RATE_LIMITER));
  assert.equal(invalid.status, 400);
  const method = await worker.fetch(req("/api/v1/projects/palapa/audit-events", {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}"
  }), env());
  assert.equal(method.status, 405);
  assert.equal(method.headers.get("allow"), "GET");
});

test("audit events enforce per-UID and per-IP rate limits before D1 queries", async () => {
  const cookie = await sessionCookie();
  const rate = limiter(async key => ({ success: !key.startsWith("project-audit:ip:") }));
  const response = await worker.fetch(req("/api/v1/projects/palapa/audit-events", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.47" }
  }), apiEnv({ prepare() { throw new Error("D1 must not be queried after rate limit"); } }, rate.API_RATE_LIMITER));
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "60");
  assert.deepEqual(rate.keys, ["project-audit:uid:" + UID, "project-audit:ip:192.0.2.47"]);
});

test("audit events fail closed on missing client IP and hide D1 errors", async () => {
  const cookie = await sessionCookie();
  const rate = limiter();
  const missingIp = await worker.fetch(req("/api/v1/projects/palapa/audit-events", { headers: { cookie } }),
    apiEnv(emptyDb(), rate.API_RATE_LIMITER));
  assert.equal(missingIp.status, 503);
  const failed = await worker.fetch(req("/api/v1/projects/palapa/audit-events", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.48" }
  }), apiEnv({ prepare() { throw new Error("private D1 diagnostic"); } }, limiter().API_RATE_LIMITER));
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: "service_unavailable" });
});
