import test from "node:test";
import assert from "node:assert/strict";
import { handleArtifactVaultProbe } from "../src/artifact-vault-probe-handler.js";

const env = {
  B2_ARTIFACT_PROBE_ENABLED: "true",
  B2_ARTIFACT_EXPECTED_BUCKET_ID: "14e9650daea37a5dad2a021d",
  B2_ARTIFACT_EXPECTED_BUCKET_NAME: "palapa-devstudio-vault",
  B2_ARTIFACT_APPLICATION_KEY_ID: "writer-id",
  B2_ARTIFACT_APPLICATION_KEY: "writer-secret",
  B2_ARTIFACT_READ_APPLICATION_KEY_ID: "reader-id",
  B2_ARTIFACT_READ_APPLICATION_KEY: "reader-secret",
  API_RATE_LIMITER: { limit: async () => ({ success: true }) }
};
const request = () => new Request("https://devstudio.example/api/v1/admin/artifact-vault/probe",
  { headers: { "cf-connecting-ip": "192.0.2.1" } });
const session = { uid: "owner-user", role: "admin" };

test("probes writer and reader independently with exact artifact prefix and capabilities", async () => {
  const calls = [];
  const result = await handleArtifactVaultProbe({ request: request(), env, session,
    vaultFactory: async options => {
      calls.push(options);
      return { probe: async () => ({ connected: true, prefixScoped: true }) };
    }
  });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), {
    bucket: "configured", prefix: "devstudio/artifacts/",
    writer: "connected", writer_diagnostic: "none",
    writer_missing_capabilities: [], writer_unexpected_capabilities: [],
    reader: "connected", reader_diagnostic: "none",
    reader_missing_capabilities: [], reader_unexpected_capabilities: [],
    upload_activation: "locked", website_build: "not_started", android_build: "not_started"
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].applicationKeyId, env.B2_ARTIFACT_APPLICATION_KEY_ID);
  assert.equal(calls[0].expectedBucketName, "palapa-devstudio-vault");
});

test("probe requires admin and explicit probe flag", async () => {
  const denied = await handleArtifactVaultProbe({ request: request(), env,
    session: { uid: "viewer", role: "operator" } });
  assert.equal(denied.status, 403);
  const disabled = await handleArtifactVaultProbe({ request: request(),
    env: { ...env, B2_ARTIFACT_PROBE_ENABLED: "false" }, session });
  assert.equal(disabled.status, 503);
});

test("probe distinguishes safe B2 scope failures without leaking provider values", async () => {
  const cases = [
    ["b2_source_key_bucket_scope_mismatch", "b2_key_bucket_scope_mismatch"],
    ["b2_source_key_capabilities_mismatch", "b2_key_capabilities_mismatch"],
    ["b2_source_key_required_capability_missing", "required_capability_missing"],
    ["b2_source_key_unexpected_capability_present", "unexpected_capability_present"],
    ["b2_source_key_prefix_mismatch", "b2_key_prefix_mismatch"],
    ["b2_source_key_scope_response_invalid", "b2_key_scope_response_invalid"]
  ];
  for (const [providerCode, diagnostic] of cases) {
    const result = await handleArtifactVaultProbe({ request: request(), env, session,
      vaultFactory: async () => { throw new Error(providerCode); }
    });
    assert.equal(result.status, 200);
    const body = await result.json();
    assert.equal(body.writer_diagnostic, diagnostic);
    assert.equal(body.reader_diagnostic, diagnostic);
    assert.deepEqual(body.writer_missing_capabilities, []);
    assert.deepEqual(body.reader_unexpected_capabilities, []);
    assert.equal(JSON.stringify(body).includes("sensitive-provider-data"), false);
  }
});


test("probe uses one combined prefix-scoped artifact key when no separate reader is configured", async () => {
  const singleKeyEnv = { ...env };
  delete singleKeyEnv.B2_ARTIFACT_READ_APPLICATION_KEY_ID;
  delete singleKeyEnv.B2_ARTIFACT_READ_APPLICATION_KEY;
  const result = await handleArtifactVaultProbe({ request: request(), env: singleKeyEnv, session,
    vaultFactory: async options => {
      assert.equal(options.applicationKeyId, "writer-id");
      assert.equal(options.readerApplicationKeyId, undefined);
      return { probe: async () => ({ connected: true, prefixScoped: true }) };
    }
  });
  const body = await result.json();
  assert.equal(body.writer, "connected");
  assert.equal(body.reader, "connected");
});

test("probe reports only bounded capability names for precise repair", async () => {
  const result = await handleArtifactVaultProbe({ request: request(), env, session,
    vaultFactory: async options => {
      const error = options.requiredCapabilities.includes("writeFiles")
        ? new Error("b2_source_key_required_capability_missing")
        : new Error("b2_source_key_unexpected_capability_present");
      if (options.requiredCapabilities.includes("writeFiles")) error.missingCapabilities = ["writeFiles"];
      else error.unexpectedCapabilities = ["deleteFiles", "unexpected/provider-secret"];
      throw error;
    }
  });
  const body = await result.json();
  assert.deepEqual(body.writer_missing_capabilities, ["writeFiles"]);
  assert.deepEqual(body.reader_unexpected_capabilities, ["deleteFiles"]);
  assert.deepEqual(body.writer_unexpected_capabilities, []);
  assert.deepEqual(body.reader_missing_capabilities, []);
  assert.equal(JSON.stringify(body).includes("provider-secret"), false);
});
