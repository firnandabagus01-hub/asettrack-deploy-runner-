import test from "node:test";
import assert from "node:assert/strict";
import { createB2SourceVaultInspector } from "../src/b2-source-vault-inspector.js";

const bucketId = "0123456789abcdef01234567";
const archive = new TextEncoder().encode("ATB1 synthetic test object");
function provider(capabilities = ["listFiles", "readFiles"], rangeBytes = archive.slice(0, 4)) {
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
        contentLength: archive.byteLength, action: "upload" }] });
    if (String(url).startsWith("https://f004.backblazeb2.com/b2api/v4/b2_download_file_by_id")) {
      const headers = { "content-length": String(archive.byteLength),
        "x-bz-content-sha1": "a".repeat(40), "x-bz-file-id": "file-id" };
      if (init.method === "HEAD") return new Response(null, { status: 200, headers });
      if (init.headers?.range === "bytes=0-3")
        return new Response(rangeBytes, { status: 206, headers: {
          ...headers, "content-length": "4", "content-range": `bytes 0-3/${archive.byteLength}`
        } });
    }
    throw new Error("unexpected_provider_call");
  };
  return { fetchImpl, calls };
}
const config = { applicationKeyId: "id", applicationKey: "secret",
  expectedBucketId: bucketId, expectedBucketName: "private-source-vault" };

test("scoped inspector uses list/read only and reads four bytes with the supplied write-scoped key", async () => {
  const p = provider(["listFiles", "readFiles", "writeFiles"]);
  const inspector = await createB2SourceVaultInspector({ ...config, fetchImpl: p.fetchImpl });
  assert.deepEqual(inspector.capabilities, ["listFiles", "readFiles"]);
  assert.equal("putImmutable" in inspector, false);
  assert.equal("delete" in inspector, false);
  const result = await inspector.inspectPrefix({ maximumObjects: 10, maximumTotalBytes: 1024 });
  assert.equal(result.objectCount, 1);
  assert.equal(result.objects[0].signatureHex, "41544231");
  assert.equal(result.objects[0].formatHint, "ATB1_ENCRYPTED_CONTAINER");
  assert.equal(result.objects[0].prefixBytesRead, 4);
  assert.equal(result.objects[0].fullContentHashed, false);
  assert.equal(p.calls.some(call => call.method === "POST" &&
    call.url.includes("b2_get_upload_url")), false);
  const reads = p.calls.filter(call => call.url.includes("b2_download_file_by_id"));
  assert.deepEqual(reads.map(call => call.method), ["HEAD", "GET"]);
  assert.equal(reads[1].headers.range, "bytes=0-3");
});

test("scoped inspector rejects delete capability and any unexpected capability set", async () => {
  for (const capabilities of [
    ["listFiles", "readFiles", "deleteFiles"],
    ["listFiles", "readFiles", "writeFiles", "deleteFiles"],
    ["listFiles", "readFiles"],
    ["listFiles", "readFiles", "writeFiles", "writeBuckets"]
  ]) {
    const p = provider(capabilities);
    await assert.rejects(() => createB2SourceVaultInspector({ ...config, fetchImpl: p.fetchImpl }),
      /b2_inspector_key_scope_or_capabilities_rejected/);
  }
});

test("scoped inspector rejects unscoped bucket and invalid limits", async () => {
  const p = provider(["listFiles", "readFiles", "writeFiles"]);
  const inspector = await createB2SourceVaultInspector({ ...config, fetchImpl: p.fetchImpl });
  await assert.rejects(() => inspector.inspectPrefix({ maximumObjects: 11 }),
    /b2_inspector_limits_rejected/);
});

test("scoped inspector cancels a range response that exceeds four bytes", async () => {
  const p = provider(["listFiles", "readFiles", "writeFiles"], new Uint8Array([65, 84, 66, 49, 99]));
  const inspector = await createB2SourceVaultInspector({ ...config, fetchImpl: p.fetchImpl });
  await assert.rejects(() => inspector.inspectPrefix({ maximumObjects: 10, maximumTotalBytes: 1024 }),
    /b2_inspector_response_too_large/);
});
