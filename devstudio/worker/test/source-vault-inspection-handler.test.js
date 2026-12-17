import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { handleSourceVaultInspection } from "../src/source-vault-inspection-handler.js";

const bucketId = "0123456789abcdef01234567";
const bytes = new Uint8Array([0x44, 0x56, 0x42, 0x32]);
const sha1 = createHash("sha1").update(bytes).digest("hex");
const sha256 = createHash("sha256").update(bytes).digest("hex");
function providerFetch() {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET" });
    if (String(url) === "https://api.backblazeb2.com/b2api/v4/b2_authorize_account")
      return Response.json({ authorizationToken: "test-token", apiInfo: { storageApi: {
        apiUrl: "https://api004.backblazeb2.com", downloadUrl: "https://f004.backblazeb2.com",
        allowed: { capabilities: ["listFiles", "readFiles", "writeFiles"],
          buckets: [{ id: bucketId, name: "private-source-vault" }],
          namePrefix: "devstudio/source/" }
      } } });
    if (String(url) === "https://api004.backblazeb2.com/b2api/v4/b2_list_file_names")
      return Response.json({ files: [{ fileId: "test-file-id",
        fileName: "devstudio/source/archive.enc", contentLength: 4,
        uploadTimestamp: 1760000000000, action: "upload" }] });
    if (String(url).startsWith("https://f004.backblazeb2.com/b2api/v4/b2_download_file_by_id")) {
      const common = { "content-length": String(bytes.byteLength), "x-bz-content-sha1": sha1,
        "x-bz-file-id": "test-file-id" };
      if (init.method === "HEAD") return new Response(null, { status: 200, headers: common });
      return new Response(bytes, { status: 206, headers: {
        ...common, "content-range": "bytes 0-3/4"
      } });
    }
    throw new Error("unexpected_provider_request");
  };
  return { fetchImpl, calls };
}
function setup(overrides = {}) {
  const provider = providerFetch();
  const limitCalls = [];
  const env = {
    SOURCE_VAULT_INSPECTION_ENABLED: "true",
    B2_SOURCE_INSPECTION_APPLICATION_KEY_ID: "test-key-id",
    B2_SOURCE_INSPECTION_APPLICATION_KEY: "test-key-secret",
    B2_SOURCE_EXPECTED_BUCKET_ID: bucketId,
    B2_SOURCE_EXPECTED_BUCKET_NAME: "private-source-vault",
    API_RATE_LIMITER: { async limit(input) {
      limitCalls.push(input);
      return { success: true };
    } },
    ...overrides
  };
  const request = new Request("https://devstudio.example/api/v1/admin/source-vault/inspect", {
    headers: { "cf-connecting-ip": "203.0.113.10" }
  });
  return { env, request, provider, limitCalls };
}
const admin = { uid: "admin-uid", role: "admin" };

test("inspection handler is fail-closed when feature flag or dedicated key is absent", async () => {
  for (const overrides of [
    { SOURCE_VAULT_INSPECTION_ENABLED: "false" },
    { B2_SOURCE_INSPECTION_APPLICATION_KEY_ID: "" },
    { B2_SOURCE_INSPECTION_APPLICATION_KEY: "" }
  ]) {
    const s = setup(overrides);
    const response = await handleSourceVaultInspection({ request: s.request, env: s.env, session: admin });
    assert.equal(response.status, 503);
    assert.equal(s.provider.calls.length, 0);
    assert.equal(s.limitCalls.length, 0);
  }
});

test("inspection handler rejects non-admin, non-GET, and non-canonical paths", async () => {
  const s = setup();
  let response = await handleSourceVaultInspection({ request: s.request, env: s.env,
    session: { uid: "viewer", role: "viewer" } });
  assert.equal(response.status, 403);
  response = await handleSourceVaultInspection({ request: new Request(s.request.url, { method: "POST" }),
    env: s.env, session: admin });
  assert.equal(response.status, 405);
  response = await handleSourceVaultInspection({ request: new Request(s.request.url + "?unexpected=1"),
    env: s.env, session: admin });
  assert.equal(response.status, 404);
  assert.equal(s.provider.calls.length, 0);
});

test("inspection handler applies UID and IP rate limits before contacting B2", async () => {
  const s = setup({ API_RATE_LIMITER: { async limit() { return { success: false }; } } });
  const response = await handleSourceVaultInspection({ request: s.request, env: s.env, session: admin });
  assert.equal(response.status, 429);
  assert.equal(s.provider.calls.length, 0);
});

test("inspection handler returns bounded metadata only and never uses D1", async () => {
  const s = setup();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = s.provider.fetchImpl;
  try {
    const trackedRequest = new Request(s.request.url + "?utm_source=chatgpt.com", {
      headers: { "cf-connecting-ip": "203.0.113.10" }
    });
    const response = await handleSourceVaultInspection({ request: trackedRequest, env: s.env, session: admin });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    const body = await response.json();
    assert.equal(body.readOnly, true);
    assert.equal(body.prefixScoped, true);
    assert.equal(body.objectCount, 1);
    assert.equal(body.objects[0].prefixBytesRead, 4);
    assert.equal(body.objects[0].fullContentHashed, true);\n    assert.equal(body.objects[0].signatureHex, "44564232");\n    assert.equal(body.objects[0].sha256, sha256);\n    assert.equal(body.objects[0].providerSha1Verified, true);
    assert.equal(body.objects[0].decrypted, false);
    assert.equal("fileId" in body.objects[0], false);
    assert.equal(s.provider.calls.length, 4);
    assert.equal(s.limitCalls.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
