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
  const globalApiAlone = await worker.fetch(req("/api/v1/projects", { headers: { cookie } }), env({ DEVSTUDIO_API_ENABLED: "true" }));
  assert.equal(globalApiAlone.status, 503);
  const missingDb = await worker.fetch(req("/api/v1/projects", { headers: { cookie } }),
    env({ DEVSTUDIO_PROJECT_READ_API_ENABLED: "true", API_RATE_LIMITER: { limit: async () => ({ success: true }) } }));
  assert.equal(missingDb.status, 503);
  const missingRateLimit = await worker.fetch(req("/api/v1/projects", { headers: { cookie } }),
    env({ DEVSTUDIO_PROJECT_READ_API_ENABLED: "true", DB: {} }));
  assert.equal(missingRateLimit.status, 503);
});

test("project listing API requires an authenticated session", async () => {
  const response = await worker.fetch(req("/api/v1/projects"), env({
    DEVSTUDIO_PROJECT_READ_API_ENABLED: "true",
    API_RATE_LIMITER: { limit() { throw new Error("rate limiter must not be queried anonymously"); } },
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
  const limits = [];
  const API_RATE_LIMITER = { async limit({ key }) { limits.push(key); return { success: true }; } };
  const response = await worker.fetch(req("/api/v1/projects", { headers: { cookie, "cf-connecting-ip": "192.0.2.10" } }),
    env({ DEVSTUDIO_PROJECT_READ_API_ENABLED: "true", DB, API_RATE_LIMITER }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(bound, UID);
  assert.deepEqual(limits, ["projects:uid:" + UID, "projects:ip:192.0.2.10"]);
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
  const API_RATE_LIMITER = { async limit() { return { success: true }; } };
  const failed = await worker.fetch(req("/api/v1/projects", { headers: { cookie, "cf-connecting-ip": "192.0.2.10" } }),
    env({ DEVSTUDIO_PROJECT_READ_API_ENABLED: "true", DB, API_RATE_LIMITER }));
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: "service_unavailable" });
  const method = await worker.fetch(req("/api/v1/projects", {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}"
  }), env({ DEVSTUDIO_PROJECT_READ_API_ENABLED: "true", DB, API_RATE_LIMITER }));
  assert.equal(method.status, 405);
  assert.equal(method.headers.get("allow"), "GET");
});

test("project listing enforces per-UID and per-IP rate limits", async () => {
  const cookie = await sessionCookie();
  const keys = [];
  const API_RATE_LIMITER = {
    async limit({ key }) {
      keys.push(key);
      return { success: !key.startsWith("projects:ip:") };
    }
  };
  const response = await worker.fetch(req("/api/v1/projects", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.11" }
  }), env({
    DEVSTUDIO_PROJECT_READ_API_ENABLED: "true",
    API_RATE_LIMITER,
    DB: { prepare() { throw new Error("DB must not be queried after rate limit"); } }
  }));
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "60");
  assert.deepEqual(keys, ["projects:uid:" + UID, "projects:ip:192.0.2.11"]);
});


test("project revisions are scoped to the authenticated membership and hide storage keys", async () => {
  const cookie = await sessionCookie();
  let statement = "";
  let bound = [];
  const DB = {
    prepare(sql) {
      statement = sql;
      return { bind(...values) {
        bound = values;
        return { async all() { return { results: [
          { revision_id: "rev-2", source_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
            verified: 1, verified_at: "2026-12-15T10:01:00.000Z",
            created_at: "2026-12-15T10:00:00.000Z", source_object_key: "private/source.zip" },
          { revision_id: "rev-1", source_sha256: "c".repeat(64), manifest_sha256: "d".repeat(64),
            verified: 0, verified_at: null, created_at: "2026-12-14T10:00:00.000Z" }
        ] }; } };
      } };
    }
  };
  const limits = [];
  const API_RATE_LIMITER = { async limit({ key }) { limits.push(key); return { success: true }; } };
  const response = await worker.fetch(req("/api/v1/projects/asettrack-dev/revisions", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.20" }
  }), env({ DEVSTUDIO_PROJECT_READ_API_ENABLED: "true", DB, API_RATE_LIMITER }));
  assert.equal(response.status, 200);
  assert.deepEqual(bound, ["asettrack-dev", UID]);
  assert.match(statement, /INNER JOIN project_memberships/);
  assert.match(statement, /LEFT JOIN revision_verifications v/);
  assert.match(statement, /v\.source_sha256 = r\.source_sha256 AND v\.manifest_sha256 = r\.manifest_sha256/);
  assert.match(statement, /m\.user_id = \?/);
  assert.match(statement, /p\.status = 'active'/);
  assert.match(statement, /LIMIT 50/);
  assert.deepEqual(limits, ["project-revisions:uid:" + UID, "project-revisions:ip:192.0.2.20"]);
  const body = await response.json();
  assert.equal(body.revisions.length, 2);
  assert.equal(body.revisions[0].revision_id, "rev-2");
  assert.equal(body.revisions[0].verified, true);
  assert.equal(body.revisions[0].verified_at, "2026-12-15T10:01:00.000Z");
  assert.equal(body.revisions[1].revision_id, "rev-1");
  assert.equal(body.revisions[1].verified, false);
  assert.equal(body.revisions[1].verified_at, null);
  assert.equal("source_object_key" in body.revisions[0], false);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("project revisions do not reveal projects without membership", async () => {
  const cookie = await sessionCookie();
  const DB = { prepare() { return { bind() { return { async all() { return { results: [] }; } }; } }; } };
  const API_RATE_LIMITER = { async limit() { return { success: true }; } };
  const response = await worker.fetch(req("/api/v1/projects/private-project/revisions", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.21" }
  }), env({ DEVSTUDIO_PROJECT_READ_API_ENABLED: "true", DB, API_RATE_LIMITER }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { revisions: [] });
});

test("project revisions remain locked without infrastructure and reject invalid slugs or methods", async () => {
  const cookie = await sessionCookie();
  const locked = await worker.fetch(req("/api/v1/projects/asettrack-dev/revisions", { headers: { cookie } }), env());
  assert.equal(locked.status, 503);
  const invalid = await worker.fetch(req("/api/v1/projects/Bad%20Slug/revisions", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.22" }
  }), env({ DEVSTUDIO_PROJECT_READ_API_ENABLED: "true",
    DB: { prepare() { throw new Error("DB must not run for invalid slug"); } },
    API_RATE_LIMITER: { async limit() { return { success: true }; } }
  }));
  assert.equal(invalid.status, 400);
  const method = await worker.fetch(req("/api/v1/projects/asettrack-dev/revisions", {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}"
  }), env());
  assert.equal(method.status, 405);
});

test("project revisions enforce rate limits and hide database errors", async () => {
  const cookie = await sessionCookie();
  const rateLimited = await worker.fetch(req("/api/v1/projects/asettrack-dev/revisions", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.23" }
  }), env({ DEVSTUDIO_PROJECT_READ_API_ENABLED: "true",
    DB: { prepare() { throw new Error("DB must not run after rate limit"); } },
    API_RATE_LIMITER: { async limit({ key }) { return { success: !key.startsWith("project-revisions:uid:") }; } }
  }));
  assert.equal(rateLimited.status, 429);
  const failed = await worker.fetch(req("/api/v1/projects/asettrack-dev/revisions", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.24" }
  }), env({ DEVSTUDIO_PROJECT_READ_API_ENABLED: "true",
    DB: { prepare() { throw new Error("sensitive D1 detail"); } },
    API_RATE_LIMITER: { async limit() { return { success: true }; } }
  }));
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: "service_unavailable" });
});


test("project jobs are scoped to active membership and expose only safe job metadata", async () => {
  const cookie = await sessionCookie();
  let statement = "";
  let bound = [];
  const DB = {
    prepare(sql) {
      statement = sql;
      return { bind(...values) {
        bound = values;
        return { async all() { return { results: [
          { job_id: "job-7", revision_id: "rev-2", target: "website", status: "succeeded",
            environment: "staging", created_at: "2026-12-15T10:00:00.000Z",
            finished_at: "2026-12-15T10:01:00.000Z", runner_run_id: "private-run",
            artifact_object_key: "private/artifact.zip" }
        ] }; } };
      } };
    }
  };
  const keys = [];
  const API_RATE_LIMITER = { async limit({ key }) { keys.push(key); return { success: true }; } };
  const response = await worker.fetch(req("/api/v1/projects/asettrack-dev/jobs", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.30" }
  }), env({ DEVSTUDIO_API_ENABLED: "true", DB, API_RATE_LIMITER }));
  assert.equal(response.status, 200);
  assert.deepEqual(bound, ["asettrack-dev", UID]);
  assert.match(statement, /INNER JOIN project_memberships/);
  assert.match(statement, /m\.user_id = \?/);
  assert.match(statement, /p\.status = 'active'/);
  assert.match(statement, /INNER JOIN environments/);
  assert.match(statement, /LIMIT 50/);
  assert.deepEqual(keys, ["project-jobs:uid:" + UID, "project-jobs:ip:192.0.2.30"]);
  const body = await response.json();
  assert.equal(body.jobs.length, 1);
  assert.deepEqual(body.jobs[0], {
    job_id: "job-7", revision_id: "rev-2", target: "website", status: "succeeded",
    environment: "staging", created_at: "2026-12-15T10:00:00.000Z",
    finished_at: "2026-12-15T10:01:00.000Z",
    artifact_available: false, artifact_sha256: null
  });
  assert.equal("runner_run_id" in body.jobs[0], false);
  assert.equal("artifact_object_key" in body.jobs[0], false);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("project jobs do not reveal projects without membership", async () => {
  const cookie = await sessionCookie();
  const DB = { prepare() { return { bind() { return { async all() { return { results: [] }; } }; } }; } };
  const API_RATE_LIMITER = { async limit() { return { success: true }; } };
  const response = await worker.fetch(req("/api/v1/projects/hidden-project/jobs", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.31" }
  }), env({ DEVSTUDIO_API_ENABLED: "true", DB, API_RATE_LIMITER }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { jobs: [] });
});

test("project jobs fail closed and reject invalid slugs or non-GET methods", async () => {
  const cookie = await sessionCookie();
  const locked = await worker.fetch(req("/api/v1/projects/asettrack-dev/jobs", { headers: { cookie } }), env());
  assert.equal(locked.status, 503);
  const invalid = await worker.fetch(req("/api/v1/projects/Bad%20Slug/jobs", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.32" }
  }), env({ DEVSTUDIO_API_ENABLED: "true", DB: {}, API_RATE_LIMITER: { async limit() { return { success: true }; } } }));
  assert.equal(invalid.status, 400);
  // POST is now a supported Build Center action, but must fail closed without same-origin + CSRF.
  const method = await worker.fetch(req("/api/v1/projects/asettrack-dev/jobs", {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}"
  }), env());
  assert.equal(method.status, 403);
});

test("project jobs enforce rate limits and hide database failures", async () => {
  const cookie = await sessionCookie();
  const rateLimited = await worker.fetch(req("/api/v1/projects/asettrack-dev/jobs", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.33" }
  }), env({ DEVSTUDIO_API_ENABLED: "true",
    DB: { prepare() { throw new Error("DB must not run after rate limit"); } },
    API_RATE_LIMITER: { async limit({ key }) { return { success: !key.startsWith("project-jobs:ip:") }; } }
  }));
  assert.equal(rateLimited.status, 429);
  const failed = await worker.fetch(req("/api/v1/projects/asettrack-dev/jobs", {
    headers: { cookie, "cf-connecting-ip": "192.0.2.34" }
  }), env({ DEVSTUDIO_API_ENABLED: "true",
    DB: { prepare() { throw new Error("private D1 failure"); } },
    API_RATE_LIMITER: { async limit() { return { success: true }; } }
  }));
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: "service_unavailable" });
});
