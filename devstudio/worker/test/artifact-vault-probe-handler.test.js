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
    reader: "connected", reader_diagnostic: "none",
    upload_activation: "locked", website_build: "not_started", android_build: "not_started"
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].requiredCapabilities, ["listFiles", "readFiles", "writeFiles"]);
  assert.deepEqual(calls[1].requiredCapabilities, ["listFiles", "readFiles"]);
  assert.ok(calls.every(call => call.requiredNamePrefix === "devstudio/artifacts/"));
});

test("probe requires admin and explicit probe flag", async () => {
  const denied = await handleArtifactVaultProbe({ request: request(), env,
    session: { uid: "viewer", role: "operator" } });
  assert.equal(denied.status, 403);
  const disabled = await handleArtifactVaultProbe({ request: request(),
    env: { ...env, B2_ARTIFACT_PROBE_ENABLED: "false" }, session });
  assert.equal(disabled.status, 503);
});

test("probe reports provider failures without leaking provider diagnostics", async () => {
  const result = await handleArtifactVaultProbe({ request: request(), env, session,
    vaultFactory: async () => { throw new Error("secret-provider-detail"); }
  });
  assert.equal(result.status, 200);
  const body = await result.json();
  assert.equal(body.writer, "unavailable");
  assert.equal(body.reader, "unavailable");
  assert.equal(body.writer_diagnostic, "probe_failed");
  assert.equal(body.reader_diagnostic, "probe_failed");
  assert.equal(JSON.stringify(body).includes("secret-provider-detail"), false);
});
