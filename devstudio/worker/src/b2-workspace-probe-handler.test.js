import test from "node:test";
import assert from "node:assert/strict";
import { handleB2WorkspaceProbe } from "./b2-workspace-probe-handler.js";

const env = {
  APP_ORIGIN: "https://palapa-devstudio.firnanda-bagus01.workers.dev",
  DEVSTUDIO_API_ENABLED: "false",
  WORKSPACE_VAULT_PROBE_ENABLED: "true",
  DB: {},
  B2_WORKSPACE_KEY_ID: "key-id",
  B2_WORKSPACE_APPLICATION_KEY: "secret",
  B2_SOURCE_EXPECTED_BUCKET_ID: "14e9650daea37a5dad2a021d",
  API_RATE_LIMITER: { limit: async () => ({ success: true }) }
};
const session = { uid: "owner-uid", role: "admin", csrf: "csrf-token" };
function request() {
  return new Request(env.APP_ORIGIN + "/api/v1/admin/workspace-vault/probe", {
    method: "POST",
    headers: { origin: env.APP_ORIGIN, "x-csrf-token": session.csrf,
      "cf-connecting-ip": "192.0.2.10" }
  });
}

test("workspace probe reports only read-only scope metadata", async () => {
  const response = await handleB2WorkspaceProbe({
    request: request(), env, session,
    vaultFactory: async options => {
      assert.equal(options.applicationKeyId, "key-id");
      assert.equal(options.expectedBucketName, "palapa-devstudio-vault");
      return { probe: async () => ({ connected: true, prefixScoped: true }) };
    }
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.connected, true);
  assert.equal(body.prefix, "devstudio/workspace/");
  assert.equal(body.deleteCapability, false);
  assert.equal(body.writeTestPerformed, false);
  assert.equal(JSON.stringify(body).includes("secret"), false);
});

test("workspace probe works while general API remains locked", async () => {
  assert.equal(env.DEVSTUDIO_API_ENABLED, "false");
  assert.equal(env.WORKSPACE_VAULT_PROBE_ENABLED, "true");
});

test("workspace probe fails closed when its dedicated gate is disabled", async () => {
  const response = await handleB2WorkspaceProbe({ request: request(), env: {
    ...env, WORKSPACE_VAULT_PROBE_ENABLED: "false"
  }, session, vaultFactory: async () => { throw new Error("must_not_run"); } });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "workspace_configuration_unavailable");
});

test("workspace probe rejects non-admin sessions", async () => {
  const response = await handleB2WorkspaceProbe({
    request: request(), env, session: { ...session, role: "operator" },
    vaultFactory: async () => { throw new Error("must_not_run"); }
  });
  assert.equal(response.status, 403);
});

test("workspace probe rejects missing CSRF token", async () => {
  const req = new Request(env.APP_ORIGIN + "/api/v1/admin/workspace-vault/probe", {
    method: "POST", headers: { origin: env.APP_ORIGIN, "cf-connecting-ip": "192.0.2.10" }
  });
  const response = await handleB2WorkspaceProbe({ request: req, env, session,
    vaultFactory: async () => { throw new Error("must_not_run"); } });
  assert.equal(response.status, 403);
});
