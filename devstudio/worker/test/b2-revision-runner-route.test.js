import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

test("Android source candidate endpoint is routed through the OIDC runner handler", async () => {
  const env = {
    APP_ORIGIN: "https://palapa-devstudio.firnanda-bagus01.workers.dev",
    FIREBASE_PROJECT_ID: "palapa-devstudio",
    FIREBASE_API_KEY: "test-public-api-key",
    FIREBASE_AUTH_DOMAIN: "palapa-devstudio.firebaseapp.com",
    FIREBASE_APP_ID: "test-app-id",
    SESSION_SECRET: "s".repeat(40),
    ASSETS: { fetch: async () => new Response("assets") },
    B2_REVISION_RUNNER_ENABLED: "true",
    SOURCE_REVISION_ACCESS_TICKETS_READY: "true",
    SOURCE_VAULT_DECRYPT_CHECK_ENABLED: "true",
    B2_SOURCE_INSPECTION_APPLICATION_KEY_ID: "source-key-id",
    B2_SOURCE_INSPECTION_APPLICATION_KEY: "source-key-secret",
    B2_WORKSPACE_KEY_ID: "workspace-key-id",
    B2_WORKSPACE_APPLICATION_KEY: "workspace-key-secret",
    B2_SOURCE_BUNDLE_DERIVED_KEY_B64: "x".repeat(88),
    B2_SOURCE_EXPECTED_BUCKET_ID: "14e9650daea37a5dad2a021d",
    B2_SOURCE_EXPECTED_BUCKET_NAME: "palapa-devstudio-vault",
    DEVSTUDIO_OIDC_AUDIENCE: "palapa-devstudio-staging",
    DEVSTUDIO_GITHUB_REPOSITORY: "firnandabagus01-hub/asettrack-deploy-runner-",
    DEVSTUDIO_GITHUB_REPOSITORY_ID: "1488826638",
    DEVSTUDIO_GITHUB_OWNER_ID: "352497178",
    DB: { prepare() {}, batch() {} },
    API_RATE_LIMITER: { limit: async () => ({ success: true }) }
  };
  const response = await worker.fetch(new Request(
    "https://palapa-devstudio.firnanda-bagus01.workers.dev/internal/b2-revision-runner/android-source-candidate",
    { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.10" }, body: JSON.stringify({target:"android-group"}) }
  ), env);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), {
    error: "unauthorized",
    diagnostic_code: "authorization_header_missing_or_malformed"
  });
});

test("B2 artifact receipt verification is routed through the OIDC runner handler", async () => {
  const env = {
    APP_ORIGIN: "https://palapa-devstudio.firnanda-bagus01.workers.dev",
    FIREBASE_PROJECT_ID: "palapa-devstudio",
    FIREBASE_API_KEY: "test-public-api-key",
    FIREBASE_AUTH_DOMAIN: "palapa-devstudio.firebaseapp.com",
    FIREBASE_APP_ID: "test-app-id",
    SESSION_SECRET: "s".repeat(40),
    ASSETS: { fetch: async () => new Response("assets") },
    B2_REVISION_RUNNER_ENABLED: "true",
    SOURCE_REVISION_ACCESS_TICKETS_READY: "true",
    SOURCE_VAULT_DECRYPT_CHECK_ENABLED: "true",
    B2_ARTIFACT_UPLOAD_ENABLED: "true",
    B2_ARTIFACT_APPLICATION_KEY_ID: "artifact-key-id",
    B2_ARTIFACT_APPLICATION_KEY: "artifact-key-secret",
    B2_ARTIFACT_EXPECTED_BUCKET_ID: "14e9650daea37a5dad2a021d",
    B2_ARTIFACT_EXPECTED_BUCKET_NAME: "palapa-devstudio-vault",
    DEVSTUDIO_OIDC_AUDIENCE: "palapa-devstudio-staging",
    DEVSTUDIO_GITHUB_REPOSITORY: "firnandabagus01-hub/asettrack-deploy-runner-",
    DEVSTUDIO_GITHUB_REPOSITORY_ID: "1488826638",
    DEVSTUDIO_GITHUB_OWNER_ID: "352497178",
    B2_SOURCE_INSPECTION_APPLICATION_KEY_ID: "source-key-id",
    B2_SOURCE_INSPECTION_APPLICATION_KEY: "source-key-secret",
    B2_WORKSPACE_KEY_ID: "workspace-key-id",
    B2_WORKSPACE_APPLICATION_KEY: "workspace-key-secret",
    B2_SOURCE_BUNDLE_DERIVED_KEY_B64: "x".repeat(88),
    B2_SOURCE_EXPECTED_BUCKET_ID: "14e9650daea37a5dad2a021d",
    B2_SOURCE_EXPECTED_BUCKET_NAME: "palapa-devstudio-vault",
    DB: { prepare() {}, batch() {} },
    API_RATE_LIMITER: { limit: async () => ({ success: true }) }
  };
  const response = await worker.fetch(new Request(
    "https://palapa-devstudio.firnanda-bagus01.workers.dev/internal/b2-revision-runner/artifact-receipt",
    { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.10" }, body: "{}" }
  ), env);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), {
    error: "unauthorized",
    diagnostic_code: "authorization_header_missing_or_malformed"
  });
});

test("stale Website staging reconciliation is routed through the OIDC runner handler", async () => {
  const env = {
    APP_ORIGIN: "https://palapa-devstudio.firnanda-bagus01.workers.dev",
    FIREBASE_PROJECT_ID: "palapa-devstudio",
    FIREBASE_API_KEY: "test-public-api-key",
    FIREBASE_AUTH_DOMAIN: "palapa-devstudio.firebaseapp.com",
    FIREBASE_APP_ID: "test-app-id",
    SESSION_SECRET: "s".repeat(40),
    ASSETS: { fetch: async () => new Response("assets") },
    B2_REVISION_RUNNER_ENABLED: "true",
    SOURCE_REVISION_ACCESS_TICKETS_READY: "true",
    SOURCE_VAULT_DECRYPT_CHECK_ENABLED: "true",
    DEVSTUDIO_OIDC_AUDIENCE: "palapa-devstudio-staging",
    DEVSTUDIO_GITHUB_REPOSITORY: "firnandabagus01-hub/asettrack-deploy-runner-",
    DEVSTUDIO_GITHUB_REPOSITORY_ID: "1488826638",
    DEVSTUDIO_GITHUB_OWNER_ID: "352497178",
    B2_SOURCE_INSPECTION_APPLICATION_KEY_ID: "source-key-id",
    B2_SOURCE_INSPECTION_APPLICATION_KEY: "source-key-secret",
    B2_WORKSPACE_KEY_ID: "workspace-key-id",
    B2_WORKSPACE_APPLICATION_KEY: "workspace-key-secret",
    B2_SOURCE_BUNDLE_DERIVED_KEY_B64: "x".repeat(88),
    B2_SOURCE_EXPECTED_BUCKET_ID: "14e9650daea37a5dad2a021d",
    B2_SOURCE_EXPECTED_BUCKET_NAME: "palapa-devstudio-vault",
    DB: { prepare() {}, batch() {} },
    API_RATE_LIMITER: { limit: async () => ({ success: true }) }
  };
  const response = await worker.fetch(new Request(
    "https://palapa-devstudio.firnanda-bagus01.workers.dev/internal/b2-revision-runner/reconcile-stale-build",
    { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.10" }, body: "{}" }
  ), env);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), {
    error: "unauthorized",
    diagnostic_code: "authorization_header_missing_or_malformed"
  });
});


test("Android dependency preflight ticket endpoint is routed through the OIDC runner handler", async () => {
  const env = {
    APP_ORIGIN: "https://palapa-devstudio.firnanda-bagus01.workers.dev",
    FIREBASE_PROJECT_ID: "palapa-devstudio",
    FIREBASE_API_KEY: "test-public-api-key",
    FIREBASE_AUTH_DOMAIN: "palapa-devstudio.firebaseapp.com",
    FIREBASE_APP_ID: "test-app-id",
    SESSION_SECRET: "s".repeat(40),
    ASSETS: { fetch: async () => new Response("assets") },
    B2_REVISION_RUNNER_ENABLED: "true",
    SOURCE_REVISION_ACCESS_TICKETS_READY: "true",
    SOURCE_VAULT_DECRYPT_CHECK_ENABLED: "true",
    B2_SOURCE_INSPECTION_APPLICATION_KEY_ID: "source-key-id",
    B2_SOURCE_INSPECTION_APPLICATION_KEY: "source-key-secret",
    B2_WORKSPACE_KEY_ID: "workspace-key-id",
    B2_WORKSPACE_APPLICATION_KEY: "workspace-key-secret",
    B2_SOURCE_BUNDLE_DERIVED_KEY_B64: "x".repeat(88),
    B2_SOURCE_EXPECTED_BUCKET_ID: "14e9650daea37a5dad2a021d",
    B2_SOURCE_EXPECTED_BUCKET_NAME: "palapa-devstudio-vault",
    DEVSTUDIO_OIDC_AUDIENCE: "palapa-devstudio-staging",
    DEVSTUDIO_GITHUB_REPOSITORY: "firnandabagus01-hub/asettrack-deploy-runner-",
    DEVSTUDIO_GITHUB_REPOSITORY_ID: "1488826638",
    DEVSTUDIO_GITHUB_OWNER_ID: "352497178",
    DB: { prepare() {}, batch() {} },
    API_RATE_LIMITER: { limit: async () => ({ success: true }) }
  };
  const response = await worker.fetch(new Request(
    "https://palapa-devstudio.firnanda-bagus01.workers.dev/internal/b2-revision-runner/android-dependency-preflight-ticket",
    { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.10" }, body: JSON.stringify({revision_id:"b2-4c597b6ecdc7-android-group"}) }
  ), env);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), {
    error: "unauthorized",
    diagnostic_code: "authorization_header_missing_or_malformed"
  });
});
