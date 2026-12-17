import test from "node:test";
import assert from "node:assert/strict";
import { createB2WorkspaceVault } from "./b2-workspace-vault.js";

const bucketId = "14e9650daea37a5dad2a021d";
const bucketName = "palapa-devstudio-vault";
const keyId = "workspace-key-id";
const key = "workspace-application-key";
const apiUrl = "https://api001.backblazeb2.com";
const downloadUrl = "https://f001.backblazeb2.com";

function response(value, status = 200, headers = {}) {
  return new Response(typeof value === "string" ? value : JSON.stringify(value), {
    status, headers: { "content-type": "application/json", ...headers }
  });
}
function authPayload(capabilities = ["listFiles", "readFiles", "writeFiles"]) {
  return {
    authorizationToken: "b2-token",
    apiInfo: { storageApi: {
      apiUrl, downloadUrl,
      allowed: {
        capabilities,
        buckets: [{ id: bucketId, name: bucketName }],
        namePrefix: "devstudio/workspace/"
      }
    }}
  };
}

test("rejects a workspace key carrying deleteFiles", async () => {
  const fetchImpl = async () => response(authPayload(["listFiles", "readFiles", "writeFiles", "deleteFiles"]));
  await assert.rejects(
    createB2WorkspaceVault({ applicationKeyId: keyId, applicationKey: key,
      expectedBucketId: bucketId, expectedBucketName: bucketName, fetchImpl }),
    /b2_workspace_key_scope_or_capabilities_rejected/
  );
});

test("rejects a key with a source prefix", async () => {
  const payload = authPayload();
  payload.apiInfo.storageApi.allowed.namePrefix = "devstudio/source/";
  const fetchImpl = async () => response(payload);
  await assert.rejects(
    createB2WorkspaceVault({ applicationKeyId: keyId, applicationKey: key,
      expectedBucketId: bucketId, expectedBucketName: bucketName, fetchImpl }),
    /b2_workspace_key_scope_or_capabilities_rejected/
  );
});

test("uploads immutable patch and confirms SHA-256 by read-back", async () => {
  const bytes = new TextEncoder().encode('{"patch":"sample"}');
  const sha = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    b => b.toString(16).padStart(2, "0")).join("");
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET", headers: init.headers || {} });
    if (String(url) === "https://api.backblazeb2.com/b2api/v4/b2_authorize_account")
      return response(authPayload());
    if (String(url) === apiUrl + "/b2api/v4/b2_get_upload_url")
      return response({ uploadUrl: "https://pod-001.backblazeb2.com/upload",
        authorizationToken: "upload-token" });
    if (String(url) === "https://pod-001.backblazeb2.com/upload") {
      const name = init.headers["x-bz-file-name"];
      return response({ fileId: "file-123", fileName: decodeURIComponent(name),
        contentLength: bytes.byteLength });
    }
    if (String(url).startsWith(downloadUrl + "/b2api/v4/b2_download_file_by_id"))
      return new Response(bytes, { status: 200, headers: { "content-length": String(bytes.byteLength) } });
    throw new Error("unexpected_test_request");
  };

  const vault = await createB2WorkspaceVault({
    applicationKeyId: keyId, applicationKey: key,
    expectedBucketId: bucketId, expectedBucketName: bucketName, fetchImpl
  });
  const stored = await vault.putImmutable({ changeId: "change_12345678", bytes, expectedSha256: sha });
  assert.equal(stored.readbackVerified, true);
  assert.equal(stored.immutable, true);
  assert.equal(stored.sha256, sha);
  assert.match(stored.objectName, /^devstudio\/workspace\/patches\/change_12345678-[0-9a-f-]+\.json$/);
  assert.equal(calls.some(call => /delete|hide/i.test(call.url)), false);
});

test("stores immutable source manifests in a separate workspace subprefix", async () => {
  const bytes = new TextEncoder().encode('{"manifest_version":1}');
  const sha = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    b => b.toString(16).padStart(2, "0")).join("");
  const fetchImpl = async (url, init = {}) => {
    if (String(url) === "https://api.backblazeb2.com/b2api/v4/b2_authorize_account")
      return response(authPayload());
    if (String(url) === apiUrl + "/b2api/v4/b2_get_upload_url")
      return response({ uploadUrl: "https://pod-001.backblazeb2.com/upload", authorizationToken: "upload-token" });
    if (String(url) === "https://pod-001.backblazeb2.com/upload")
      return response({ fileId: "manifest-file", fileName: decodeURIComponent(init.headers["x-bz-file-name"]),
        contentLength: bytes.byteLength });
    if (String(url).startsWith(downloadUrl + "/b2api/v4/b2_download_file_by_id"))
      return new Response(bytes, { status: 200, headers: { "content-length": String(bytes.byteLength) } });
    throw new Error("unexpected_test_request");
  };
  const vault = await createB2WorkspaceVault({ applicationKeyId: keyId, applicationKey: key,
    expectedBucketId: bucketId, expectedBucketName: bucketName, fetchImpl });
  const stored = await vault.putImmutable({ changeId: "manifest-website-123456",
    bytes, expectedSha256: sha, purpose: "manifest" });
  assert.equal(stored.readbackVerified, true);
  assert.match(stored.objectName, /^devstudio\\/workspace\\/manifests\\/manifest-website-123456-[0-9a-f-]+\\.json$/);
});

test("rejects payload with mismatched digest before upload", async () => {
  const fetchImpl = async () => response(authPayload());
  const vault = await createB2WorkspaceVault({
    applicationKeyId: keyId, applicationKey: key,
    expectedBucketId: bucketId, expectedBucketName: bucketName, fetchImpl
  });
  await assert.rejects(vault.putImmutable({
    changeId: "change_12345678",
    bytes: new TextEncoder().encode("tampered"),
    expectedSha256: "0".repeat(64)
  }), /b2_workspace_payload_digest_or_size_rejected/);
});
