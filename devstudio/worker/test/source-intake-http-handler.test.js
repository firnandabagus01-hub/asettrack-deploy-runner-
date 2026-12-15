import test from "node:test";
import assert from "node:assert/strict";
import { handleSourceIntakeRequest } from "../src/source-intake-http-handler.js";

const ORIGIN = "https://palapa-devstudio.firnanda-bagus01.workers.dev";
const session = { uid: "owner-test", role: "admin", csrf: "csrf-value-long-enough-for-tests" };

test("source intake remains inert under the independent source-code owner lock", async () => {
  let dbCalls = 0;
  let rateCalls = 0;
  const request = new Request(ORIGIN + "/api/v1/source-intake", {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "x-csrf-token": session.csrf,
      "content-type": "application/zip",
      "content-length": "4"
    },
    body: new Uint8Array([0x50,0x4b,0x03,0x04])
  });
  const response = await handleSourceIntakeRequest({
    request, session,
    env: {
      APP_ORIGIN: ORIGIN, SOURCE_INTAKE_ENABLED: "true", DEVSTUDIO_API_ENABLED: "true",
      SOURCE_INTAKE_HMAC_SECRET: "test-secret-that-is-long-enough-for-hmac",
      B2_SOURCE_APPLICATION_KEY_ID: "not-used", B2_SOURCE_APPLICATION_KEY: "not-used",
      B2_SOURCE_EXPECTED_BUCKET_ID: "0123456789abcdef01234567",
      B2_SOURCE_EXPECTED_BUCKET_NAME: "private-source-vault",
      DB: { prepare() { dbCalls++; }, batch() { dbCalls++; } },
      API_RATE_LIMITER: { async limit() { rateCalls++; return { success: true }; } }
    }
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "service_unavailable" });
  assert.equal(dbCalls, 0);
  assert.equal(rateCalls, 0);
});

test("source intake method and path are checked without activating provider work", async () => {
  const get = await handleSourceIntakeRequest({
    request: new Request(ORIGIN + "/api/v1/source-intake", { method: "GET" }),
    session, env: {}
  });
  assert.equal(get.status, 405);
  const wrongPath = await handleSourceIntakeRequest({
    request: new Request(ORIGIN + "/api/v1/source-intake/extra", { method: "POST" }),
    session, env: {}
  });
  assert.equal(wrongPath.status, 404);
});
