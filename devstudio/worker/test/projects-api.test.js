import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const ORIGIN = "https://palapa-devstudio-api.workers.dev";
const SECRET = "test-session-secret-for-api-route-that-is-long";
const UID = "project-reader-uid";
const b64 = value => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

function req(path, options = {}) {
  return new Request(ORIGIN + path, options);
}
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
  const payload = {
    uid: UID, email: "reader@example.test", role: "viewer",
    iat: now, exp: now + 600, csrf: "csrf-value-that-is-long-enough-for-session"
  };
  Object.assign(payload, overrides);
  const body = b64(payload);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return "devstudio_session=" + body + "." + Buffer.from(signature).toString("base64url");
}

test("project listing API is unavailable unless explicitly enabled with D1", async () => {
  const cookie = await sessionCookie();
  const disabled = await worker.fetch(req("/api/v1/projects", { headers: { cookie } }), env());
  assert.equal(disabled.status, 503);
  const missingDb = await worker.fetch(req("/api/v1/projects", { headers: { cookie } }),
    env({ DEVSTUDIO_API_ENABLED: "true" }));
  assert.equal(missingDb.status, 503);
});

test("project listing API requires an authenticated session", async () => {
  const response = await worker.fetch(req("/api/v1/projects"), env({
    DEVSTUDIO_API_ENABLED: "true",
    DB: { prepare() { throw new Error("DB must not be queried anonymously"); } }
  }));
  assert.equal(response.status, 401);
});

test("project listing binds the authenticated UID and returns only active memberships", async () => {
  const cookie = await sessionCookie();
  let statement = "";
  let bound = null;
  const DB = {
    prepare(sql) {
      statement = sql;
      return {
        bind(value) {
          bound = value;
          return {
            async all() {
              return { results: [
                { project_id: "p-1", slug: "asettrack-dev", display_name: "AsetTrack Dev", status: "active", role: "viewer" }
              ] };
            }
          };
        }
      };
    }
  };
  const response = await worker.fetch(req("/api/v1/projects", { headers: { cookie } }),
    env({ DEVSTUDIO_API_ENABLED: "true", DB }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(bound, UID);
  assert.match(statement, /INNER JOIN project_memberships/);
  assert.match(statement, /m\.user_id = \?/);
  assert.match(statement, /p\.status = 'active'/);
  assert.match(statement, /LIMIT 100/);
  assert.deepEqual(await response.json(), {
    projects: [{ project_id: "p-1", slug: "asettrack-dev", display_name: "AsetTrack Dev", role: "viewer" }]
  });
});

test("project listing never leaks database errors or allows non-GET methods", async () => {
  const cookie = await sessionCookie();
  const DB = { prepare() { throw new Error("sensitive database detail"); } };
  const failed = await worker.fetch(req("/api/v1/projects", { headers: { cookie } }),
    env({ DEVSTUDIO_API_ENABLED: "true", DB }));
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: "service_unavailable" });
  const method = await worker.fetch(req("/api/v1/projects", {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}"
  }), env({ DEVSTUDIO_API_ENABLED: "true", DB }));
  assert.equal(method.status, 405);
  assert.equal(method.headers.get("allow"), "GET");
});
