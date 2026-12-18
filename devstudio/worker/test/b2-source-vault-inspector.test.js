import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createB2SourceVaultInspector } from "../src/b2-source-vault-inspector.js";

const bucketId = "0123456789abcdef01234567";
const archive = new TextEncoder().encode("DVB2 synthetic test object");
const sha1 = bytes => createHash("sha1").update(bytes).digest("hex");
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function provider(capabilities = ["listFiles", "readFiles"], payload = archive) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET", headers: init.headers || {} });
    if (String(url) === "https://api.backblazeb2.com/b2api/v4/b2_authorize_account")
      return Response.json({ authorizationToken: "token", apiInfo: { storageApi: {
        apiUrl: "https://api004.backblazeb2.com",
        downloadUrl: "https://f004.backblazeb2.com",
        allowed: { capabilities, buckets: [{ id: bucketId, name: "private-source-vault" }],
          namePrefix: "devstudio/source/" }
      } } });
    if (String(url) === "https://api004.backblazeb2.com/b2api/v4/b2_list_file_names")
      return Response.json({ files: [{ fileId: "file-id", fileName: "devstudio/source/current.enc",
        contentLength: payload.byteLength, action: "upload" }] });
    if (String(url).startsWith("https://f004.backblazeb2.com/b2api/v4/b2_download_file_by_id")) {
      const headers = { "content-length": String(payload.byteLength),
        "x-bz-content-sha1": sha1(payload), "x-bz-file-id": "file-id" };
      if (init.method === "HEAD") return new Response(null, { status: 200, headers });
      return new Response(payload, { status: 200, headers });
    }
    throw new Error("unexpected_provider_call");
  };
  return { fetchImpl, calls };
}
const config = { applicationKeyId: "id", applicationKey: "secret",
  expectedBucketId: bucketId, expectedBucketName: "private-source-vault" };

test("scoped inspector fully reads and hashes immutable B2 objects using only list/read APIs", async () => {
  const p = provider();
  const inspector = await createB2SourceVaultInspector({ ...config, fetchImpl: p.fetchImpl });
  assert.deepEqual(inspector.capabilities, ["listFiles", "readFiles"]);
  assert.equal("putImmutable" in inspector, false);
  assert.equal("delete" in inspector, false);
  const result = await inspector.inspectPrefix({ maximumObjects: 10, maximumTotalBytes: 1024 });
  const object = result.objects[0];
  assert.equal(result.objectCount, 1);
  assert.equal(object.signatureHex, "44564232");
  assert.equal(object.formatHint, "DVB2_CONTAINER_NEEDS_FORMAT_SPEC");
  assert.equal(object.prefixBytesRead, 4);
  assert.equal(object.fullContentHashed, true);
  assert.equal(object.sha256, sha256(archive));
  assert.equal(object.providerSha1, sha1(archive));
  assert.equal(object.providerSha1Verified, true);
  assert.equal(object.decrypted, false);
  assert.equal(p.calls.some(call => call.method === "POST" &&
    call.url.includes("b2_get_upload_url")), false);
  const reads = p.calls.filter(call => call.url.includes("b2_download_file_by_id"));
  assert.deepEqual(reads.map(call => call.method), ["HEAD", "GET"]);
  assert.equal(reads[1].headers.range, undefined);
});

test("scoped inspector accepts the explicit read-only capability allow-list", async () => {
  for (const capabilities of [
    ["listFiles", "readFiles"],
    ["readFiles", "listFiles"],
    ["listBuckets", "readBuckets", "listFiles", "readFiles"],
    ["listFiles", "readFiles", "readBucketEncryption", "readBucketLifecycle",
      "readBucketReplications", "readBucketNotifications", "readBucketLogging",
      "readBucketAccess", "readBucketLifecycleRules", "readFileRetentions",
      "readFileLegalHolds", "shareFiles", "readBucketRetentions",
      "readBucketReplications", "listKeys", "listAllBucketNames", "readBuckets"]
  ]) {
    const p = provider(capabilities);
    const inspector = await createB2SourceVaultInspector({ ...config, fetchImpl: p.fetchImpl });
    assert.deepEqual(inspector.capabilities, ["listFiles", "readFiles"]);
  }
});

test("scoped inspector rejects mutation, governance, and unknown capabilities with safe diagnostics", async () => {
  const rejected = [
    [["listFiles", "readFiles", "writeFiles"], /b2_inspector_unsupported_capability_writefiles/],
    [["listFiles", "readFiles", "deleteFiles"], /b2_inspector_unsupported_capability_deletefiles/],
    [["listFiles", "readFiles", "writeFiles", "deleteFiles"], /b2_inspector_unsupported_capability_deletefiles/],
    [["listFiles", "readFiles", "writeBuckets"], /b2_inspector_unsupported_capability_writebuckets/],
    [["listFiles", "readFiles", "writeKeys"], /b2_inspector_unsupported_capability_writekeys/],
    [["listFiles", "readFiles", "bypassGovernance"], /b2_inspector_unsupported_capability_bypassgovernance/],
    [["listFiles", "readFiles", "unknownCapability"], /b2_inspector_unsupported_capability_unknowncapability/],
    [["readFiles", "writeFiles"], /b2_inspector_missing_listfiles/],
    [["listFiles"], /b2_inspector_missing_readfiles/],
    [["listFiles", "readFiles", "readBuckets", "writeKeys"], /b2_inspector_unsupported_capability_writekeys/]
  ];
  for (const [capabilities, expected] of rejected) {
    const p = provider(capabilities);
    await assert.rejects(() => createB2SourceVaultInspector({ ...config, fetchImpl: p.fetchImpl }), expected);
  }
  const malformed = provider(null);
  await assert.rejects(() => createB2SourceVaultInspector({ ...config, fetchImpl: malformed.fetchImpl }),
    /b2_inspector_capabilities_not_array/);
});

test("scoped inspector rejects invalid limits", async () => {
  const p = provider();
  const inspector = await createB2SourceVaultInspector({ ...config, fetchImpl: p.fetchImpl });
  await assert.rejects(() => inspector.inspectPrefix({ maximumObjects: 11 }),
    /b2_inspector_limits_rejected/);
});

test("scoped inspector rejects provider SHA-1 mismatch after full bounded read", async () => {
  const p = provider();
  const fetchImpl = async (url, init = {}) => {
    const response = await p.fetchImpl(url, init);
    if (String(url).startsWith("https://f004.backblazeb2.com/") && init.method === "HEAD") {
      const headers = new Headers(response.headers);
      headers.set("x-bz-content-sha1", "b".repeat(40));
      return new Response(null, { status: 200, headers });
    }
    return response;
  };
  const inspector = await createB2SourceVaultInspector({ ...config, fetchImpl });
  await assert.rejects(() => inspector.inspectPrefix({ maximumObjects: 10, maximumTotalBytes: 1024 }),
    /b2_inspector_provider_sha1_mismatch/);
});
