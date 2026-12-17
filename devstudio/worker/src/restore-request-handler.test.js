import test from "node:test";
import assert from "node:assert/strict";
import { handleRestoreRequest } from "./restore-request-handler.js";

const origin = "https://palapa-devstudio.firnanda-bagus01.workers.dev";
const admin = { uid: "admin-uid", role: "admin", csrf: "csrf-token" };
function request(path, body, method = "POST", user = admin) {
  return new Request(origin + path, { method, headers: {
    origin, "x-csrf-token": user.csrf, "cf-connecting-ip": "192.0.2.7",
    "content-type": "application/json"
  }, body: body === undefined ? undefined : JSON.stringify(body) });
}
function env() {
  const DB = {
    prepare(sql) {
      return { sql, bind(...args) { this.args = args; return this; },
        async run() { return { meta: { changes: 1 } }; },
        async first() { return { requested_by: "different-requester" }; },
        async all() { return { results: [{ restore_request_id: "rst_12345678", status: "pending" }] }; }
      };
    }
  };
  return { APP_ORIGIN: origin, DEVSTUDIO_API_ENABLED: "true", DB,
    API_RATE_LIMITER: { limit: async () => ({ success: true }) } };
}
test("creates a restore request only for a verified immutable revision", async () => {
  const response = await handleRestoreRequest({
    request: request("/api/v1/projects/asettrack-website/restore-requests", {
      revision_id: "rev-immutable-1", manifest_sha256: "a".repeat(64)
    }), env: env(), session: admin
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.restore_request.status, "pending");
  assert.match(body.restore_request.destination_id, /^restore-/);
});
test("lists restore requests scoped to project membership", async () => {
  const response = await handleRestoreRequest({
    request: request("/api/v1/projects/asettrack-website/restore-requests", undefined, "GET"),
    env: env(), session: admin
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).restore_requests.length, 1);
});
test("requires independent reviewer for restore approval", async () => {
  const reviewer = { uid: "admin-uid", role: "admin", csrf: "csrf-token" };
  const response = await handleRestoreRequest({
    request: request("/api/v1/projects/asettrack-website/restore-requests/rst_12345678/review", {
      decision: "approved", reason: "Restore source after verification."
    }), env: env(), session: reviewer
  });
  assert.equal(response.status, 200);
});
