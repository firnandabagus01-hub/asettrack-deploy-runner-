import test from "node:test";
import assert from "node:assert/strict";
import { handleB2RevisionRunnerRequest } from "../src/b2-revision-runner-handler.js";

const token = "e".repeat(120) + "." + "c".repeat(80) + "." + "s".repeat(120);
const env = {
  B2_REVISION_RUNNER_ENABLED: "true",
  SOURCE_REVISION_ACCESS_TICKETS_READY: "true",
  SOURCE_VAULT_DECRYPT_CHECK_ENABLED: "true",
  DEVSTUDIO_OIDC_AUDIENCE: "palapa-devstudio-staging",
  DEVSTUDIO_GITHUB_REPOSITORY: "firnandabagus01-hub/asettrack-deploy-runner-",
  DEVSTUDIO_GITHUB_REPOSITORY_ID: "1488826638",
  DEVSTUDIO_GITHUB_OWNER_ID: "352497178",
  DEVSTUDIO_STAGING_WORKFLOW_REF: "firnandabagus01-hub/asettrack-deploy-runner-/.github/workflows/devstudio-b2-source-verification.yml@refs/heads/main",
  DEVSTUDIO_STAGING_WORKFLOW_SHA: "9c40c52fde96790e6f473fe8a900d2b5fba885dd",
  B2_SOURCE_INSPECTION_APPLICATION_KEY_ID: "source-key-id",
  B2_SOURCE_INSPECTION_APPLICATION_KEY: "source-key-secret",
  B2_WORKSPACE_KEY_ID: "workspace-key-id",
  B2_WORKSPACE_APPLICATION_KEY: "workspace-key-secret",
  B2_SOURCE_BUNDLE_DERIVED_KEY_B64: "x".repeat(88),
  B2_SOURCE_EXPECTED_BUCKET_ID: "14e9650daea37a5dad2a021d",
  B2_SOURCE_EXPECTED_BUCKET_NAME: "palapa-devstudio-vault",
  // The handler checks D1 bindings before reaching the injected OIDC verifier.
  DB: { prepare() {}, batch() {} },
  API_RATE_LIMITER: { limit: async () => ({ success: true }) }
};

test("OIDC rejection exposes only a safe diagnostic code and keeps 401 response", async () => {
  const logs = [];
  const originalWarn = console.warn;
  console.warn = (...args) => logs.push(args.join(" "));
  try {
    const response = await handleB2RevisionRunnerRequest({
      request: new Request("https://devstudio.invalid/internal/b2-revision-runner/tickets", {
        method: "POST",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
          "cf-connecting-ip": "192.0.2.10"
        },
        body: JSON.stringify({ revision_id: "r1", target: "website" })
      }),
      env,
      verifyOidc: async () => ({ ok: false, reason: "github_oidc_claims_rejected" })
    });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "unauthorized", diagnostic_code: "github_oidc_claims_rejected" });
    assert.equal(logs.length, 1);
    assert.match(logs[0], /github_oidc_claims_rejected/);
    assert.equal(logs.join("\n").includes(token), false);
    assert.equal(logs.join("\n").includes("source-key-secret"), false);
  } finally {
    console.warn = originalWarn;
  }
});

test("OIDC rejection never logs an unsafe or unbounded reason value", async () => {
  const logs = [];
  const originalWarn = console.warn;
  console.warn = (...args) => logs.push(args.join(" "));
  try {
    const response = await handleB2RevisionRunnerRequest({
      request: new Request("https://devstudio.invalid/internal/b2-revision-runner/tickets", {
        method: "POST",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
          "cf-connecting-ip": "192.0.2.10"
        },
        body: JSON.stringify({ revision_id: "r1", target: "website" })
      }),
      env,
      verifyOidc: async () => ({ ok: false, reason: "token=secret\nclaims=private" })
    });
    assert.equal(response.status, 401);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /github_oidc_verification_rejected/);
    assert.equal(logs.join("\n").includes("token=secret"), false);
    assert.equal(logs.join("\n").includes(token), false);
  } finally {
    console.warn = originalWarn;
  }
});
test("missing or malformed bearer header returns a safe diagnostic", async () => {
  for (const authorization of [undefined, "Bearer not-a-jwt", "Basic " + token]) {
    const headers = { "cf-connecting-ip": "192.0.2.10" };
    if (authorization !== undefined) headers.authorization = authorization;
    const response = await handleB2RevisionRunnerRequest({
      request: new Request("https://devstudio.invalid/internal/b2-revision-runner/tickets", { method: "POST", headers, body: JSON.stringify({ revision_id: "r1", target: "website" }) }),
      env,
      verifyOidc: async () => { throw new Error("Verifier must not run without a valid bearer header"); }
    });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "unauthorized", diagnostic_code: "authorization_header_missing_or_malformed" });
  }
});
