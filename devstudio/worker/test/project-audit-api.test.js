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
  assert.deepEqual(values, ["palapa", UID, null, null, null, null]);
  assert.match(sql, /INNER JOIN project_memberships/);
  assert.match(sql, /INNER JOIN audit_events a ON a\.project_id = p\.project_id/);
  assert.match(sql, /m\.user_id = \?/);
  assert.match(sql, /p\.status = 'active'/);
  assert.match(sql, /LIMIT 51/);
  assert.match(sql, /a\.created_at < \?/);
  assert.match(sql, /a\.event_id < \?/);
  assert.doesNotMatch(sql, /details_json/);
  assert.deepEqual(rate.keys, ["project-audit:uid:" + UID, "project-audit:ip:192.0.2.44"]);
  const body = await response.json();
  assert.deepEqual(body, { events: [{
    event_id: "evt-9", actor_id: "actor-2", action: "revision.created",
    resource_type: "revision", resource_id: "rev-2", created_at: "2026-12-15T10:00:00.000Z"
  }], next_cursor: null });
  assert.doesNotMatch(JSON.stringify(body), /must-not-leak|secret/);
});
test("audit events return a stable opaque cursor and bind it to the next page", async () => {
  const cookie = await sessionCookie();
  const rows = Array.from({ length: 51 }, (_, index) => ({
    event_id: "evt-" + String(100 - index).padStart(3, "0"),
    actor_id: "actor", action: "asset.updated", resource_type: "asset",
    resource_id: "asset-" + index,
    created_at: "2026-12-15T10:" + String(59 - Math.floor(index / 60)).padStart(2, "0") + ":" +
      String(59 - (index % 60)).padStart(2, "0") + ".000Z"
  }));
  let firstBindings = [];
  const DB = { prepare(sql) {
    assert.match(sql, /LIMIT 51/);
    return { bind(...values) {
      firstBindings = values;
      return { async all() { return { results: rows }; } };
    } };
  } };
  const response = await worker.fetch(req("/api/v1/projects/palapa/audit-events", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.49" }
  }), apiEnv(DB, limiter().API_RATE_LIMITER));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.events.length, 50);
  assert.equal(typeof body.next_cursor, "string");
  assert.deepEqual(firstBindings, ["palapa", UID, null, null, null, null]);
  const decoded = JSON.parse(Buffer.from(body.next_cursor, "base64url").toString("utf8"));
  assert.deepEqual(decoded, {
    created_at: body.events[49].created_at,
    event_id: body.events[49].event_id
  });

  let secondBindings = [];
  const secondDb = { prepare() { return { bind(...values) {
    secondBindings = values;
    return { async all() { return { results: [] }; } };
  } }; } };
  const second = await worker.fetch(req("/api/v1/projects/palapa/audit-events?cursor=" +
    encodeURIComponent(body.next_cursor), {
      headers: { cookie, "cf-connecting-ip": "192.0.2.50" }
    }), apiEnv(secondDb, limiter().API_RATE_LIMITER));
  assert.equal(second.status, 200);
  assert.deepEqual(secondBindings, [
    "palapa", UID, decoded.created_at, decoded.created_at, decoded.created_at, decoded.event_id
  ]);
  assert.deepEqual(await second.json(), { events: [], next_cursor: null });
});

test("audit events reject malformed and oversized cursors before querying D1", async () => {
  const cookie = await sessionCookie();
  const DB = { prepare() { throw new Error("D1 must not run for an invalid cursor"); } };
  const rate = limiter();
  const malformed = await worker.fetch(req("/api/v1/projects/palapa/audit-events?cursor=not-base64", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.51" }
  }), apiEnv(DB, rate.API_RATE_LIMITER));
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: "invalid_cursor" });
  const oversized = await worker.fetch(req("/api/v1/projects/palapa/audit-events?cursor=" + "a".repeat(513), {
    headers: { cookie, "cf-connecting-ip": "192.0.2.52" }
  }), apiEnv(DB, rate.API_RATE_LIMITER));
  assert.equal(oversized.status, 400);
  assert.deepEqual(await oversized.json(), { error: "invalid_cursor" });
});


test("audit events do not reveal projects without membership", async () => {
  const cookie = await sessionCookie();
  const response = await worker.fetch(req("/api/v1/projects/hidden/audit-events", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.45" }
  }), apiEnv(emptyDb(), limiter().API_RATE_LIMITER));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { events: [], next_cursor: null });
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

test("Code Studio change list returns only member-scoped review metadata", async () => {
  const cookie = await sessionCookie(); let sql = ""; let values = [];
  const DB = { prepare(statement) { sql = statement; return { bind(...args) { values = args; return { async all() { return { results: [{
    change_id: "chg-1", base_revision_id: "rev-1", patch_sha256: "a".repeat(64),
    diff_sha256: "b".repeat(64), status: "submitted", requested_by: UID,
    reviewed_by: null, created_at: "2026-12-16T10:00:00Z", submitted_at: "2026-12-16T10:01:00Z"
  }] }; } }; } }; } };
  const response = await worker.fetch(req("/api/v1/projects/palapa/code-changes", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.80" }
  }), apiEnv(DB, limiter().API_RATE_LIMITER));
  assert.equal(response.status, 200);
  assert.deepEqual(values, ["palapa", UID]);
  assert.match(sql, /INNER JOIN project_memberships/);
  assert.match(sql, /m\.user_id = \?/);
  assert.doesNotMatch(sql, /object_key|review_reason|file_path/);
  assert.equal((await response.json()).changes[0].change_id, "chg-1");
});

test("Code Studio change list fails closed without metadata infrastructure", async () => {
  const cookie = await sessionCookie();
  const response = await worker.fetch(req("/api/v1/projects/palapa/code-changes", { headers: { cookie } }), env());
  assert.equal(response.status, 503);
});
