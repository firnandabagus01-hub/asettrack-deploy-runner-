import test from "node:test";
import assert from "node:assert/strict";
import { handleB2RevisionRunnerRequest } from "../src/b2-revision-runner-handler.js";

const OIDC_TOKEN = "v".repeat(120);
const claims = {
  repository: "firnandabagus01-hub/asettrack-deploy-runner-",
  repositoryId: "1488826638", ownerId: "352497178",
  workflowSha: "a".repeat(40), workflowRef: "firnandabagus01-hub/asettrack-deploy-runner-/.github/workflows/devstudio-staging.yml@refs/heads/main",
  environment: "staging", runId: "10000000001", runAttempt: "1"
};
const env = {
  B2_REVISION_RUNNER_ENABLED: "true",
  SOURCE_REVISION_ACCESS_TICKETS_READY: "true",
  B2_SOURCE_VAULT_DECRYPT_CHECK_ENABLED: "true",
  DEVSTUDIO_OIDC_AUDIENCE: "palapa-devstudio-staging",
  DEVSTUDIO_GITHUB_REPOSITORY: claims.repository,
  DEVSTUDIO_GITHUB_REPOSITORY_ID: claims.repositoryId,
  DEVSTUDIO_GITHUB_OWNER_ID: claims.ownerId,
  DEVSTUDIO_STAGING_WORKFLOW_REF: claims.workflowRef,
  DEVSTUDIO_STAGING_WORKFLOW_SHA: claims.workflowSha,
  B2_SOURCE_INSPECTION_APPLICATION_KEY_ID: "source-key-id",
  B2_SOURCE_INSPECTION_APPLICATION_KEY: "source-key-secret",
  B2_WORKSPACE_KEY_ID: "workspace-key-id",
  B2_WORKSPACE_APPLICATION_KEY: "workspace-key-secret",
  B2_SOURCE_BUNDLE_DERIVED_KEY_B64: "x".repeat(88),
  B2_SOURCE_EXPECTED_BUCKET_ID: "14e9650daea37a5dad2a021d",
  B2_SOURCE_EXPECTED_BUCKET_NAME: "palapa-devstudio-vault",
  API_RATE_LIMITER: { limit: async () => ({ success: true }) }
};
const verifyOidc = async ({ token, expected }) => ({
  ok: token === OIDC_TOKEN && expected.audience === env.DEVSTUDIO_OIDC_AUDIENCE,
  value: claims
});
function request(path, { method = "POST", body, authorization = "Bearer " + OIDC_TOKEN } = {}) {
  return new Request("https://devstudio.invalid" + path, {
    method,
    headers: {
      authorization, "content-type": "application/json",
      "cf-connecting-ip": "192.0.2.10"
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}
function dbWith({ first, batch } = {}) {
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            first: async () => first ? first(sql, args) : null,
            run: async () => ({ success: true, meta: { changes: 1 } }),
            sql, args
          };
        }
      };
    },
    batch: async statements => batch ? batch(statements) :
      statements.map(() => ({ success: true, meta: { changes: 1 } }))
  };
}
test("B2-native runner remains closed unless its independent gates are enabled", async () => {
  const response = await handleB2RevisionRunnerRequest({
    request: request("/internal/b2-revision-runner/tickets", { body: { revision_id: "r1", target: "website" } }),
    env: { ...env, B2_REVISION_RUNNER_ENABLED: "false" }, verifyOidc
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "service_unavailable" });
});
test("ticket endpoint rejects malformed target/revision requests", async () => {
  const response = await handleB2RevisionRunnerRequest({
    request: request("/internal/b2-revision-runner/tickets", { body: { revision_id: "../source", target: "production" } }),
    env: { ...env, DB: dbWith() }, verifyOidc
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "invalid_b2_revision_ticket_request");
});
test("ticket endpoint binds a B2 revision to the authenticated workflow run", async () => {
  let insertedSql = "";
  let insertedArgs = [];
  const db = dbWith({
    first: async sql => sql.includes("FROM source_vault_registrations") ? ({
      registration_id: "reg-1", project_id: "project-asettrack-website",
      revision_id: "b2-revision-website", container_object_key: "devstudio/source/bundle.enc",
      container_sha256: "c".repeat(64), container_bytes: 1024,
      archive_sha256: "a".repeat(64), archive_bytes: 2048,
      manifest_object_key: "devstudio/workspace/manifests/website.json",
      manifest_sha256: "b".repeat(64), validation_level: "archive_safety_required_paths",
      source_object_key: "devstudio/source/bundle.enc", source_sha256: "a".repeat(64),
      revision_manifest_key: "devstudio/workspace/manifests/website.json",
      revision_manifest_sha: "b".repeat(64), slug: "asettrack-website"
    }) : null
  });
  const originalPrepare = db.prepare.bind(db);
  db.prepare = sql => {
    const statement = originalPrepare(sql);
    const originalBind = statement.bind;
    statement.bind = (...args) => {
      if (sql.includes("INSERT INTO source_revision_access_tickets")) {
        insertedSql = sql; insertedArgs = args;
      }
      return originalBind(...args);
    };
    return statement;
  };
  const response = await handleB2RevisionRunnerRequest({
    request: request("/internal/b2-revision-runner/tickets", {
      body: { revision_id: "b2-revision-website", target: "website" }
    }),
    env: { ...env, DB: db }, verifyOidc
  });
  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.match(payload.ticket, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(payload.source_sha256, "a".repeat(64));
  assert.equal(payload.target, "website");
  assert.match(insertedSql, /INSERT INTO source_revision_access_tickets/);
  assert.equal(insertedArgs[13], claims.repositoryId);
  assert.equal(insertedArgs[14], claims.ownerId);
  assert.equal(insertedArgs[17], "staging");
});
test("source bundle endpoint rejects a ticket from a different OIDC run", async () => {
  const db = dbWith({
    first: async sql => sql.includes("FROM source_revision_access_tickets") ? ({
      ticket_id: "ticket-1", project_id: "project-asettrack-website",
      revision_id: "b2-revision-website", target: "website",
      container_object_key: "devstudio/source/bundle.enc", container_sha256: "c".repeat(64),
      container_bytes: 1024, source_sha256: "a".repeat(64), archive_bytes: 2048,
      manifest_object_key: "devstudio/workspace/manifests/website.json",
      manifest_sha256: "b".repeat(64), repository_id: claims.repositoryId,
      owner_id: claims.ownerId, workflow_sha: claims.workflowSha,
      workflow_ref: claims.workflowRef, environment: "staging",
      run_id: "different-run", run_attempt: 1, expires_at: "2099-01-01T00:00:00.000Z",
      validation_level: "archive_safety_required_paths", slug: "asettrack-website"
    }) : null
  });
  const ticket = "t".repeat(43);
  const response = await handleB2RevisionRunnerRequest({
    request: new Request("https://devstudio.invalid/internal/b2-revision-runner/source-bundle", {
      method: "GET", headers: { authorization: "Bearer " + OIDC_TOKEN,
        "x-b2-revision-ticket": ticket, "cf-connecting-ip": "192.0.2.10" }
    }),
    env: { ...env, DB: db }, verifyOidc,
    inspectorFactory: async () => { throw new Error("must_not_read_b2"); },
    workspaceFactory: async () => { throw new Error("must_not_read_workspace"); }
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "b2_revision_ticket_workflow_identity_mismatch");
});
