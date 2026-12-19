import test from "node:test";
import assert from "node:assert/strict";
import { handleCodeChangeRequest } from "../src/code-change-handler.js";

function makeDb() {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async first() {
              calls.push({ kind: "first", sql, values });
              if (sql.includes("SELECT c.change_id,c.project_id,c.requested_by")) {
                return { change_id: "chg_12345678", project_id: "project-1", requested_by: "someone-else", status: "submitted", membership_role: "operator" };
              }
              throw new Error("Unexpected first query");
            },
            async run() {
              calls.push({ kind: "run", sql, values });
              return { meta: { changes: 1 } };
            }
          };
        }
      };
    }
  };
}

function makeRequest() {
  return new Request("https://devstudio.example/api/v1/projects/asettrack-android/code-changes/chg_12345678/review", {
    method: "POST",
    headers: {
      origin: "https://devstudio.example",
      "content-type": "application/json",
      "x-csrf-token": "csrf-token",
      "cf-connecting-ip": "203.0.113.10"
    },
    body: JSON.stringify({ decision: "rejected", reason: "Perlu perbaikan." })
  });
}

test("technician with patches.review can review an operator project membership", async () => {
  const DB = makeDb();
  const env = {
    APP_ORIGIN: "https://devstudio.example",
    DEVSTUDIO_PATCH_REVIEW_API_ENABLED: "true",
    DB,
    API_RATE_LIMITER: { limit: async () => ({ success: true }) }
  };
  const session = {
    uid: "technician-1",
    email: "tech@example.com",
    role: "operator",
    csrf: "csrf-token",
    permissions: ["patches.review"]
  };

  const response = await handleCodeChangeRequest({ request: makeRequest(), env, session });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).change.status, "rejected");
  const reviewLookup = DB.calls.find(call => call.kind === "first");
  assert.deepEqual(reviewLookup.values, ["technician-1", "chg_12345678", "asettrack-android"]);
  assert.equal(DB.calls.filter(call => call.kind === "run").length, 1);
});

test("operator without patches.review cannot review a patch", async () => {
  const DB = makeDb();
  const env = {
    APP_ORIGIN: "https://devstudio.example",
    DEVSTUDIO_PATCH_REVIEW_API_ENABLED: "true",
    DB,
    API_RATE_LIMITER: { limit: async () => ({ success: true }) }
  };
  const session = {
    uid: "technician-2",
    email: "limited@example.com",
    role: "operator",
    csrf: "csrf-token",
    permissions: ["projects.read"]
  };

  const response = await handleCodeChangeRequest({ request: makeRequest(), env, session });
  assert.equal(response.status, 403);
  assert.equal(DB.calls.length, 0);
});
