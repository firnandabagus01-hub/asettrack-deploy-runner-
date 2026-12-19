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
  const state = { duplicateCandidate: null };
  const DB = {
    prepare(sql) {
      return { sql, args: [], bind(...args) { this.args = args; return this; },
        async first() {
          if (this.sql.includes("SELECT change_id,status,patch_sha256,diff_sha256 FROM code_change_requests")) return state.duplicateCandidate;
          if (this.sql.includes("SELECT c.project_id,c.requested_by,c.status,p.slug,m.role"))
            return { project_id: "project-1", requested_by: "owner-uid", status: "draft", slug: "asettrack-website", role: "admin" };
          if (this.sql.includes("SELECT p.project_id")) return { project_id: "project-1", role: "admin" };
          if (this.sql.includes("SELECT r.revision_id")) return { revision_id: "rev-1" };
          if (this.sql.includes("SELECT c.patch_object_key")) return { patch_object_key: "devstudio/workspace/patches/change.json", patch_sha256: "b".repeat(64), base_revision_id: "rev-1", status: "submitted", requested_by: "other-user" };
          return null;
        },
        async run() { return { meta: { changes: 1 } }; },
        async all() { return { results: [{ file_path: "WEBSITE/02_WORKING/src/app.js", operation: "modify", before_sha256: "a".repeat(64), after_sha256: "eb326958738d171e78bdff8117386308557c0f4d19783441bca3dea03314d2bc" }] }; }
      };
    },
    async batch(items) { statements.push(...items); return items.map(() => ({ meta: { changes: 1 } })); }
  };
  return {
    APP_ORIGIN: origin, DEVSTUDIO_API_ENABLED: "false", DEVSTUDIO_WORKSPACE_READ_API_ENABLED: "true", DEVSTUDIO_PATCH_REVIEW_API_ENABLED: "true", DB,
    B2_WORKSPACE_KEY_ID: "workspace-id", B2_WORKSPACE_APPLICATION_KEY: "workspace-secret",
    B2_SOURCE_EXPECTED_BUCKET_ID: "14e9650daea37a5dad2a021d",
    API_RATE_LIMITER: { limit: async () => ({ success: true }) }, statements, state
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


test("keeps patch submission locked when the dedicated review flag is off", async () => {
  const env = environment();
  env.DEVSTUDIO_PATCH_REVIEW_API_ENABLED = "false";
  let writes = 0;
  const response = await handleCodeChangeRequest({
    request: request("/api/v1/projects/asettrack-website/code-changes", {
      base_revision_id: "rev-1", files: [goodFile]
    }),
    env, session,
    vaultFactory: async () => { writes++; throw new Error("must_not_write"); }
  });
  assert.equal(response.status, 503);
  assert.equal(writes, 0);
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
  assert.equal(env.statements.length, 2);
  assert.ok(storedBytes > 0);
});

test("reuses an existing active patch with the same project, base, author and diff", async () => {
  const env = environment();
  env.state.duplicateCandidate = {
    change_id: "chg_existingduplicate123",
    status: "submitted",
    patch_sha256: "c".repeat(64),
    diff_sha256: "d".repeat(64)
  };
  let writes = 0;
  const response = await handleCodeChangeRequest({
    request: request("/api/v1/projects/asettrack-website/code-changes", {
      base_revision_id: "rev-1", files: [goodFile]
    }),
    env, session,
    vaultFactory: async () => { writes++; throw new Error("must_not_write_duplicate"); }
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.change.change_id, "chg_existingduplicate123");
  assert.equal(body.change.status, "submitted");
  assert.equal(body.idempotent, true);
  assert.equal(body.duplicate_prevented, true);
  assert.equal(writes, 0, "duplicate must not create another immutable B2 object");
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

test("reads a SHA-verified patch for an authorized project member", async () => {
  const env = environment();
  const patch = { format: "palapa-code-patch-v1", change_id: "change_12345678",
    project_slug: "asettrack-website", base_revision_id: "rev-1",
    files: [{ path: "WEBSITE/02_WORKING/src/app.js", operation: "modify", content: "new source" }] };
  const response = await handleCodeChangeRequest({
    request: request("/api/v1/projects/asettrack-website/code-changes/change_12345678/patch", undefined, "GET"),
    env, session,
    vaultFactory: async () => ({ readImmutable: async input => {
      assert.equal(input.objectName, "devstudio/workspace/patches/change.json");
      return { bytes: new TextEncoder().encode(JSON.stringify(patch)), readbackVerified: true };
    }})
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.patch.files[0].content, "new source");
  assert.equal(body.files[0].before_sha256, "a".repeat(64));
});

test("submits an owned draft for review", async () => {
  const env = environment();
  const response = await handleCodeChangeRequest({
    request: request("/api/v1/projects/asettrack-website/code-changes/change_12345678/submit", {}),
    env, session
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { change: { change_id: "change_12345678", status: "submitted" } });
});

test("reports an existing draft in a different project", async () => {
  const env = environment();
  const originalPrepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    const statement = originalPrepare(sql);
    if (sql.includes("SELECT c.project_id,c.requested_by,c.status,p.slug,m.role"))
      statement.first = async () => ({ project_id: "project-1", requested_by: "owner-uid", status: "draft", slug: "asettrack-android", role: "admin" });
    return statement;
  };
  const response = await handleCodeChangeRequest({
    request: request("/api/v1/projects/asettrack-website/code-changes/change_12345678/submit", {}),
    env, session
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "draft_project_mismatch");
});

test("retries an already-submitted owned draft idempotently", async () => {
  const env = environment();
  const originalPrepare = env.DB.prepare.bind(env.DB);
  let updates = 0;
  env.DB.prepare = sql => {
    const statement = originalPrepare(sql);
    if (sql.includes("SELECT c.project_id,c.requested_by,c.status,p.slug,m.role"))
      statement.first = async () => ({ project_id: "project-1", requested_by: "owner-uid", status: "submitted", slug: "asettrack-website", role: "admin" });
    if (sql.includes("UPDATE code_change_requests SET status='submitted'"))
      statement.run = async () => { updates++; return { meta: { changes: 1 } }; };
    return statement;
  };
  const response = await handleCodeChangeRequest({
    request: request("/api/v1/projects/asettrack-website/code-changes/change_12345678/submit", {}),
    env, session
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    change: { change_id: "change_12345678", status: "submitted" }, idempotent: true
  });
  assert.equal(updates, 0, "retry must not mutate an already-submitted row");
});


test("configured DevStudio owner may review their own submitted patch with an audit reason", async () => {
  const env = environment();
  env.DEVSTUDIO_OWNER_EMAIL = "owner@example.test";
  const updates = [];
  const originalPrepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    const statement = originalPrepare(sql);
    if (sql.includes("SELECT c.change_id,c.project_id,c.requested_by")) {
      statement.first = async () => ({ change_id: "change_12345678", project_id: "project-1", requested_by: "owner-uid", status: "submitted", membership_role: null });
    }
    if (sql.includes("UPDATE code_change_requests SET status")) {
      statement.run = async () => { updates.push(statement.args); return { meta: { changes: 1 } }; };
    }
    return statement;
  };
  const response = await handleCodeChangeRequest({
    request: request("/api/v1/projects/asettrack-website/code-changes/change_12345678/review",
      { decision: "rejected", reason: "Patch perlu diperbaiki sebelum diterapkan." }),
    env, session: { ...session, email: "owner@example.test" }
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).change.status, "rejected");
  assert.equal(updates.length, 1);
  assert.equal(updates[0][1], "__devstudio_configured_owner__");
  assert.equal(updates[0][2], "owner-uid");
  assert.equal(updates[0][6], 1);
});

test("configured owner can review own patch when project membership is operator", async () => {
  const env = environment();
  env.DEVSTUDIO_OWNER_EMAIL = "owner@example.test";
  const updates = [];
  const originalPrepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    const statement = originalPrepare(sql);
    if (sql.includes("SELECT c.change_id,c.project_id,c.requested_by")) {
      statement.first = async () => ({ change_id: "change_12345678", project_id: "project-1", requested_by: "owner-uid", status: "submitted", membership_role: "operator" });
      const originalBind = statement.bind.bind(statement);
      statement.bind = (...args) => { originalBind(...args); statement.args = args; return statement; };
    }
    if (sql.includes("UPDATE code_change_requests SET status")) {
      statement.run = async () => { updates.push(statement.args); return { meta: { changes: 1 } }; };
    }
    return statement;
  };
  const response = await handleCodeChangeRequest({
    request: request("/api/v1/projects/asettrack-android/code-changes/change_12345678/review",
      { decision: "rejected", reason: "Patch belum menunjukkan perubahan fungsional." }),
    env, session: { ...session, email: "owner@example.test" }
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).change.status, "rejected");
  assert.equal(updates.length, 1);
  assert.equal(updates[0][1], "__devstudio_configured_owner__");
  assert.equal(updates[0][2], "owner-uid");
  assert.equal(updates[0][6], 1);
});

test("non-owner admin cannot self-review a submitted patch", async () => {
  const env = environment();
  env.DEVSTUDIO_OWNER_EMAIL = "owner@example.test";
  const originalPrepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    const statement = originalPrepare(sql);
    if (sql.includes("SELECT c.change_id,c.project_id,c.requested_by"))
      statement.first = async () => ({ change_id: "change_12345678", project_id: "project-1", requested_by: "owner-uid", status: "submitted", membership_role: "reviewer" });
    return statement;
  };
  const response = await handleCodeChangeRequest({
    request: request("/api/v1/projects/asettrack-website/code-changes/change_12345678/review",
      { decision: "approved", reason: "Reviewed." }),
    env, session: { ...session, email: "other-admin@example.test" }
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "independent_review_required");
});


test("returns a distinct conflict when a change exists but is not submitted", async () => {
  const env = environment();
  const originalPrepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    const statement = originalPrepare(sql);
    if (sql.includes("SELECT c.change_id,c.project_id,c.requested_by"))
      statement.first = async () => ({ change_id: "change_12345678", project_id: "project-1",
        requested_by: "another-user", status: "draft", membership_role: "reviewer" });
    return statement;
  };
  const response = await handleCodeChangeRequest({
    request: request("/api/v1/projects/asettrack-website/code-changes/change_12345678/review",
      { decision: "approved", reason: "Reviewed and accepted." }),
    env, session: { ...session, uid: "reviewer-uid", role: "reviewer" }
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "change_not_submitted");
});

test("allows a project reviewer to review another user's submitted patch", async () => {
  const env = environment();
  const originalPrepare = env.DB.prepare.bind(env.DB);
  const updates = [];
  env.DB.prepare = sql => {
    const statement = originalPrepare(sql);
    if (sql.includes("SELECT c.change_id,c.project_id,c.requested_by"))
      statement.first = async () => ({ change_id: "change_12345678", project_id: "project-1",
        requested_by: "author-uid", status: "submitted", membership_role: "reviewer" });
    if (sql.includes("UPDATE code_change_requests SET status")) {
      statement.run = async () => { updates.push(statement.args); return { meta: { changes: 1 } }; };
    }
    return statement;
  };
  const response = await handleCodeChangeRequest({
    request: request("/api/v1/projects/asettrack-website/code-changes/change_12345678/review",
      { decision: "approved", reason: "Diff and checks have been reviewed." }),
    env, session: { uid: "reviewer-uid", role: "reviewer", csrf: session.csrf,
      permissions: ["patches.review"] }
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).change.status, "approved");
  assert.equal(updates.length, 1);
});
