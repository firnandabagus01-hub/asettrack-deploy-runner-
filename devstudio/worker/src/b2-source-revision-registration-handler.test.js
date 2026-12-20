import test from "node:test";
import assert from "node:assert/strict";
import { handleB2SourceRevisionRegistration } from "./b2-source-revision-registration-handler.js";

const origin = "https://palapa-devstudio.firnanda-bagus01.workers.dev";
const session = { uid: "admin-user", role: "admin", csrf: "csrf-token" };
const containerSha = "0bb7e2e1ff6a70092967e45c3a0392abc6071befec6e334990a17355e3de9772";
const entries = [
  "WEBSITE/02_WORKING/package.json","WEBSITE/02_WORKING/package-lock.json",
  "WEBSITE/02_WORKING/src/App.jsx",
  "ANDROID/04_PRODUCTION_WORK/settings.gradle",
  "ANDROID/04_PRODUCTION_WORK/app/build.gradle",
  "ANDROID/04_PRODUCTION_WORK/gradle/wrapper/gradle-wrapper.properties",
  "ANDROID/04_PRODUCTION_WORK/gradle/wrapper/gradle-wrapper.jar",
  "ANDROID/04_PRODUCTION_WORK/gradlew"
];
function request(body = { confirm: "REGISTER_B2_SOURCE_REVISIONS" }) {
  return new Request(origin + "/api/v1/admin/source-vault/register-revisions", {
    method: "POST", headers: { origin, "x-csrf-token": session.csrf,
      "content-type": "application/json", "cf-connecting-ip": "192.0.2.9" },
    body: JSON.stringify(body)
  });
}
function makeEnv() {
  const calls = [];
  const DB = {
    prepare(sql) {
      calls.push({ prepared: sql });
      return { sql, args: [], bind(...args) { this.args = args; return this; },
        async all() { return { results: [] }; },
        async first() {
          if (this.sql.includes("SELECT project_id,slug FROM projects")) {
            const slug = this.args[0]; return { project_id: "project-" + slug, slug };
          }
          if (this.sql.includes("INNER JOIN source_vault_registrations")) {
            if (this.args.length === 2) return null;
            return {
              revision_id: this.args[1], source_sha256: this.args[2], manifest_sha256: this.args[3],
              manifest_object_key: "devstudio/workspace/manifests/persisted.json",
              registration_id: "svr-persisted", validation_level: "archive_safety_required_paths"
            };
          }
          if (this.sql.includes("FROM revisions WHERE project_id")) return null;
          return null;
        },
        async run() { calls.push({ sql: this.sql, args: this.args }); return { meta: { changes: 1 } }; }
      };
    },
    async batch(statements) { calls.push({ batch: statements.length }); return statements.map(() => ({ meta: { changes: 1 } })); }
  };
  return { calls, env: {
    APP_ORIGIN: origin, DEVSTUDIO_API_ENABLED: "false", SOURCE_VAULT_REGISTRATION_ENABLED: "true", SOURCE_VAULT_DECRYPT_CHECK_ENABLED: "true",
    B2_SOURCE_BUNDLE_DERIVED_KEY_B64: "derived-key",
    B2_SOURCE_INSPECTION_APPLICATION_KEY_ID: "inspection-id",
    B2_SOURCE_INSPECTION_APPLICATION_KEY: "inspection-secret",
    B2_WORKSPACE_KEY_ID: "workspace-id", B2_WORKSPACE_APPLICATION_KEY: "workspace-secret",
    B2_SOURCE_EXPECTED_BUCKET_ID: "14e9650daea37a5dad2a021d",
    B2_SOURCE_EXPECTED_BUCKET_NAME: "palapa-devstudio-vault",
    API_RATE_LIMITER: { limit: async () => ({ success: true }) }, DB
  }};
}
test("registers separate B2-validated Website and Android baselines without build attestations", async () => {
  const { env, calls } = makeEnv();
  const response = await handleB2SourceRevisionRegistration({
    request: request(), env, session,
    inspectorFactory: async () => ({ readImmutable: async input => {
      assert.equal(input.objectName, "devstudio/source/CURRENT-source-bundle-sanitized-20261217T080614Z-50006674928.enc");
      return { bytes: new Uint8Array([1,2,3]), storedBytes: 7731064, sha256: containerSha, readbackVerified: true };
    }}),
    decrypt: async () => new Uint8Array([1,2,3,4]),
    inspectZip: () => ({ ok: true, value: { entryCount: 205, uncompressedBytes: 4000, entries } }),
    workspaceFactory: async () => ({ putImmutable: async input => ({
      objectName: "devstudio/workspace/manifests/" + input.changeId + ".json",
      storedBytes: input.bytes.byteLength, sha256: input.expectedSha256, readbackVerified: true
    })})
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.registrations.length, 2);
  assert.equal(body.build_eligible, false);
  assert.ok(body.registrations.every(item => item.source_validated === true && item.build_eligible === false));
  assert.ok(calls.some(call => call.batch === 2));
  assert.ok(calls.some(call => call.prepared?.includes("WHERE slug=? AND status='active'")));
  assert.ok(!calls.some(call => call.prepared?.includes("lower(slug) LIKE")));
});
test("requires explicit admin confirmation and does not register on invalid confirmation", async () => {
  const { env } = makeEnv();
  const response = await handleB2SourceRevisionRegistration({
    request: request({ confirm: "YES" }), env, session,
    inspectorFactory: async () => { throw new Error("must_not_read"); }
  });
  assert.equal(response.status, 400);
});

test("keeps registration closed unless its dedicated flag is enabled, independent of general API flag", async () => {
  const { env } = makeEnv();
  env.SOURCE_VAULT_REGISTRATION_ENABLED = "false";
  let sourceRead = false;
  const response = await handleB2SourceRevisionRegistration({
    request: request(), env, session,
    inspectorFactory: async () => { sourceRead = true; throw new Error("must_not_read"); }
  });
  assert.equal(response.status, 503);
  assert.equal(sourceRead, false);
});


test("rejects partial versioned B2 source identity before reading or registering", async () => {
  const { env } = makeEnv();
  env.B2_SOURCE_BUNDLE_OBJECT_NAME = "devstudio/source/CURRENT-source-bundle-v2.enc";
  let sourceRead = false;
  const response = await handleB2SourceRevisionRegistration({
    request: request(), env, session,
    inspectorFactory: async () => { sourceRead = true; throw new Error("must_not_read"); }
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "source_revision_container_configuration_rejected");
  assert.equal(sourceRead, false);
});

test("rejects unsafe or malformed versioned B2 source identity before reading", async () => {
  const { env } = makeEnv();
  env.B2_SOURCE_BUNDLE_OBJECT_NAME = "devstudio/source/../outside.enc";
  env.B2_SOURCE_BUNDLE_SHA256 = "a".repeat(64);
  env.B2_SOURCE_BUNDLE_BYTES = "1234";
  let sourceRead = false;
  const response = await handleB2SourceRevisionRegistration({
    request: request(), env, session,
    inspectorFactory: async () => { sourceRead = true; throw new Error("must_not_read"); }
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "source_revision_container_configuration_rejected");
  assert.equal(sourceRead, false);
});
