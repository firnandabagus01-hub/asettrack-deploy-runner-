import test from "node:test";
import assert from "node:assert/strict";
import { handleCodeChangeRequest } from "./code-change-handler.js";

const origin = "https://palapa-devstudio.firnanda-bagus01.workers.dev";
const session = { uid: "owner-uid", role: "admin", csrf: "csrf-token" };
function request(path, body, method = "POST") {
  return new Request(origin + path, { method, headers: {
    origin, "x-csrf-token": session.csrf, "cf-connecting-ip": "192.0.2.5",
    "content-type": "application/json"
  }, body: body === undefined ? undefined : JSON.stringify(body) });
}
function environment() {
  const statements = [];
  const DB = {
    prepare(sql) {
      return { sql, args: [], bind(...args) { this.args = args; return this; },
        async first() {
          if (this.sql.includes("SELECT p.project_id")) return { project_id: "project-1", role: "admin" };
          if (this.sql.includes("SELECT r.revision_id")) return { revision_id: "rev-1" };
          return null;
        },
        async run() { return { meta: { changes: 1 } }; }
      };
    },
    async batch(items) { statements.push(...items); return items.map(() => ({ meta: { changes: 1 } })); }
  };
  return {
    APP_ORIGIN: origin, DEVSTUDIO_API_ENABLED: "true", DB,
    B2_WORKSPACE_KEY_ID: "workspace-id", B2_WORKSPACE_APPLICATION_KEY: "workspace-secret",
    B2_SOURCE_EXPECTED_BUCKET_ID: "14e9650daea37a5dad2a021d",
    API_RATE_LIMITER: { limit: async () => ({ success: true }) }, statements
  };
}
const goodFile = { path: "WEBSITE/02_WORKING/src/app.js", operation: "modify",
  before_sha256: "a".repeat(64), content: "export const ready = true;" };

test("rejects unauthenticated code change requests", async () => {
  const response = await handleCodeChangeRequest({
    request: request("/api/v1/projects/asettrack-website/code-changes", {}),
    env: environment(), session: null
  });
  assert.equal(response.status, 401);
});

test("submits a bounded patch to immutable B2 and writes metadata atomically", async () => {
  const env = environment();
  let storedBytes = 0;
  const response = await handleCodeChangeRequest({
    request: request("/api/v1/projects/asettrack-website/code-changes", {
      base_revision_id: "rev-1", files: [goodFile]
    }),
    env, session,
    vaultFactory: async options => {
      assert.equal(options.expectedBucketName, "palapa-devstudio-vault");
      return { putImmutable: async input => {
        storedBytes = input.bytes.byteLength;
        return { objectName: "devstudio/workspace/patches/change.json",
          storedBytes, sha256: input.expectedSha256, readbackVerified: true };
      }};
    }
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.change.status, "draft");
  assert.equal(body.change.readback_verified, true);
  assert.equal(env.statements.length, 3);
  assert.ok(storedBytes > 0);
});

test("rejects unsafe source paths before writing to B2", async () => {
  const env = environment();
  let writes = 0;
  const response = await handleCodeChangeRequest({
    request: request("/api/v1/projects/asettrack-website/code-changes", {
      base_revision_id: "rev-1", files: [{ ...goodFile, path: "ANDROID/04_PRODUCTION_WORK/local.properties" }]
    }),
    env, session,
    vaultFactory: async () => { writes++; throw new Error("should_not_write"); }
  });
  assert.equal(response.status, 400);
  assert.equal(writes, 0);
});
