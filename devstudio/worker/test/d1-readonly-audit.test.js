import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const ORIGIN = "https://palapa-devstudio-api.workers.dev";
const SECRET = "test-session-secret-for-d1-audit-route-that-is-long";
const UID = "d1-audit-owner";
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
async function sessionCookie(role = "admin") {
  const now = Math.floor(Date.now() / 1000);
  const body = b64({ uid: UID, email: "owner@example.test", role,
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
function database({ withMigrations = true } = {}) {
  const statements = [];
  return {
    statements,
    DB: {
      prepare(sql) {
        statements.push(sql);
        return {
          bind(...values) {
            this.values = values;
            return this;
          },
          async all() {
            assert.match(sql, /^SELECT\b/i);
            assert.equal(sql.includes(";"), false);
            if (sql.includes("sqlite_master")) {
              return { results: [
                { name: "assets", type: "table", sql: "CREATE TABLE assets(id TEXT)" },
                { name: "projects", type: "table", sql: "CREATE TABLE projects(...)" },
                { name: "project_memberships", type: "table", sql: "CREATE TABLE project_memberships(...)" },
                { name: "revisions", type: "table", sql: "CREATE TABLE revisions(...)" },
                ...(withMigrations ? [{ name: "d1_migrations", type: "table", sql: "CREATE TABLE d1_migrations(id INTEGER)" }] : []),
                { name: "audit_trigger", type: "trigger", sql: "CREATE TRIGGER audit_trigger ..." }
              ] };
            }
            if (sql.includes("FROM projects p JOIN project_memberships")) {
              assert.deepEqual(this.values, [UID, UID, UID, UID]);
              return { results: [{
                projects_total: 2, projects_active: 2, user_memberships: 1,
                user_active_projects: 1, user_build_eligible_projects: 1, user_revisions: 3
              }] };
            }
            if (sql === "SELECT id, name, applied_at FROM d1_migrations ORDER BY id") {
              return { results: [
                { id: 1, name: "0001_initial.sql", applied_at: "2026-12-01T00:00:00.000Z" },
                { id: 2, name: "0002_indexes.sql", applied_at: "2026-12-02T00:00:00.000Z" }
              ] };
            }
            throw new Error("unexpected SQL");
          }
        };
      }
    }
  };
}

test("D1 audit requires an authenticated admin session", async () => {
  const noSession = await worker.fetch(req("/api/v1/admin/d1-readonly-audit"), env());
  assert.equal(noSession.status, 401);

  const viewerCookie = await sessionCookie("viewer");
  const viewer = await worker.fetch(req("/api/v1/admin/d1-readonly-audit", {
    headers: { cookie: viewerCookie }
  }), env());
  assert.equal(viewer.status, 403);
});

test("D1 audit executes only fixed SELECTs and returns schema plus migration ledger", async () => {
  const cookie = await sessionCookie("admin");
  const db = database();
  const rate = limiter();
  const response = await worker.fetch(req("/api/v1/admin/d1-readonly-audit", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.81" }
  }), env({ DB: db.DB, API_RATE_LIMITER: rate.API_RATE_LIMITER }));

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(rate.keys, [
    "d1-readonly-audit:uid:" + UID,
    "d1-readonly-audit:ip:192.0.2.81"
  ]);
  assert.equal(db.statements.length, 3);
  assert.equal(db.statements[0],
    "SELECT name, type, sql FROM sqlite_master WHERE type IN ('table','trigger') ORDER BY type, name");
  assert.equal(db.statements[1], "SELECT id, name, applied_at FROM d1_migrations ORDER BY id");
  assert.match(db.statements[2], /user_build_eligible_projects/);
  const body = await response.json();
  assert.equal(body.audit_mode, "owner-session-fixed-select-only");
  assert.equal(body.migration_table_present, true);
  assert.deepEqual(body.project_diagnostics, {
    available: true,
    counts: {
      projects_total: 2, projects_active: 2, user_memberships: 1,
      user_active_projects: 1, user_build_eligible_projects: 1, user_revisions: 3
    }
  });
  assert.deepEqual(body.applied_migrations.map(row => row.name), [
    "0001_initial.sql", "0002_indexes.sql"
  ]);
  assert.deepEqual(body.live_schema_objects.map(row => row.name),
    ["assets", "projects", "project_memberships", "revisions", "d1_migrations", "audit_trigger"]);
});

test("D1 audit handles a database without a migration ledger", async () => {
  const cookie = await sessionCookie("admin");
  const db = database({ withMigrations: false });
  const response = await worker.fetch(req("/api/v1/admin/d1-readonly-audit", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.82" }
  }), env({ DB: db.DB, API_RATE_LIMITER: limiter().API_RATE_LIMITER }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.migration_table_present, false);
  assert.equal(body.applied_migrations, null);
  assert.equal(body.project_diagnostics.available, true);
  assert.equal(db.statements.length, 2);
});

test("D1 audit rate-limits, ignores unused query parameters, and hides database errors", async () => {
  const cookie = await sessionCookie("admin");
  const limited = await worker.fetch(req("/api/v1/admin/d1-readonly-audit", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.83" }
  }), env({ DB: { prepare() { throw new Error("rate-limited request must not query D1"); } }, API_RATE_LIMITER: limiter(async key => ({ success: !key.endsWith(":ip:192.0.2.83") })).API_RATE_LIMITER }));
  assert.equal(limited.status, 429);

  const queryDb = database();
  const query = await worker.fetch(req("/api/v1/admin/d1-readonly-audit?sql=DROP", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.84" }
  }), env({ DB: queryDb.DB, API_RATE_LIMITER: limiter().API_RATE_LIMITER }));
  assert.equal(query.status, 200);
  assert.equal(queryDb.statements.length, 3);
  assert.equal(queryDb.statements[0],
    "SELECT name, type, sql FROM sqlite_master WHERE type IN ('table','trigger') ORDER BY type, name");
  assert.equal(queryDb.statements[1], "SELECT id, name, applied_at FROM d1_migrations ORDER BY id");
  assert.match(queryDb.statements[2], /user_build_eligible_projects/);

  const failed = await worker.fetch(req("/api/v1/admin/d1-readonly-audit", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.85" }
  }), env({
    DB: { prepare() { throw new Error("private database detail"); } },
    API_RATE_LIMITER: limiter().API_RATE_LIMITER
  }));
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: "service_unavailable" });
});

test("D1 audit rejects non-GET methods", async () => {
  const cookie = await sessionCookie("admin");
  const response = await worker.fetch(req("/api/v1/admin/d1-readonly-audit", {
    method: "POST", headers: { cookie, "cf-connecting-ip": "192.0.2.86" }
  }), env({ API_RATE_LIMITER: limiter().API_RATE_LIMITER }));
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "GET");
});
