import test from "node:test";
import assert from "node:assert/strict";
import { handleSourceVaultInspection } from "./source-vault-inspection-handler.js";

function request(method = "GET", url = "https://example.workers.dev/api/v1/admin/source-vault/inspect") {
  return new Request(url, { method, headers: { "cf-connecting-ip": "192.0.2.10" } });
}

test("source vault inspection is admin-only", async () => {
  const response = await handleSourceVaultInspection({
    request: request(),
    env: {},
    session: { role: "operator", uid: "u1" }
  });
  assert.equal(response.status, 403);
});

test("source vault inspection stays fail-closed unless its dedicated flag is enabled", async () => {
  const response = await handleSourceVaultInspection({
    request: request(),
    env: {},
    session: { role: "admin", uid: "u1" }
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "service_unavailable" });
});

test("source vault inspection accepts GET only and rejects query parameters", async () => {
  const env = {};
  const session = { role: "admin", uid: "u1" };
  const methodResponse = await handleSourceVaultInspection({
    request: request("POST"), env, session
  });
  assert.equal(methodResponse.status, 405);
  const queryResponse = await handleSourceVaultInspection({
    request: request("GET", "https://example.workers.dev/api/v1/admin/source-vault/inspect?all=true"),
    env, session
  });
  assert.equal(queryResponse.status, 404);
});
