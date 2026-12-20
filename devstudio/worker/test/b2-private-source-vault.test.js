import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createB2PrivateSourceVault } from "../src/b2-private-source-vault.js";

globalThis.crypto ??= webcrypto;
if (typeof crypto.DigestStream !== "function") {
  Object.defineProperty(crypto, "DigestStream", {
    configurable: true,
    value: class extends WritableStream {
      constructor() {
        let resolveDigest;
        const digest = new Promise(resolve => { resolveDigest = resolve; });
        const chunks = [];
        super({
          write(chunk) { chunks.push(new Uint8Array(chunk)); },
          async close() {
            const length = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
            const all = new Uint8Array(length);
            let offset = 0;
            for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.byteLength; }
            resolveDigest(await crypto.subtle.digest("SHA-256", all));
          }
        });
        this.digest = digest;
      }
    }
  });
}
if (typeof crypto.DigestStream !== "function") {
  Object.defineProperty(crypto, "DigestStream", {
    configurable: true,
    value: class extends WritableStream {
      constructor() {
        let resolveDigest;
        const digest = new Promise(resolve => { resolveDigest = resolve; });
        const chunks = [];
        super({
          write(chunk) { chunks.push(new Uint8Array(chunk)); },
          async close() {
            const length = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
            const all = new Uint8Array(length);
            let offset = 0;
            for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.byteLength; }
            resolveDigest(await crypto.subtle.digest("SHA-256", all));
          }
        });
        this.digest = digest;
      }
    }
  });
}
const bytes = value => new TextEncoder().encode(value);
async function digest(value) {
  const hash = await crypto.subtle.digest("SHA-256", value);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

function fakeProvider({ capabilities = ["listFiles","readFiles","writeFiles"], prefix = "devstudio/source/", corruptReadback = false, listedFiles = null, listedSize = null } = {}) {
  const calls = [];
  const archive = bytes("synthetic test archive, not project source");
  const apiUrl = "https://api004.backblazeb2.com";
  const downloadUrl = "https://f004.backblazeb2.com";
  const uploadUrl = "https://pod-004.backblazeb2.com/upload";
  let requestedObjectName = "devstudio/source/rev/source.zip";
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET", headers: init.headers || {} });
    if (String(url) === "https://api.backblazeb2.com/b2api/v4/b2_authorize_account")
      return Response.json({ authorizationToken: "account-token", apiInfo: { storageApi: {
        apiUrl, downloadUrl,
        allowed: { capabilities, buckets: [{ id: "0123456789abcdef01234567", name: "private-source-vault" }], namePrefix: prefix }
      } } });
    if (String(url) === apiUrl + "/b2api/v4/b2_get_upload_url")
      return Response.json({ uploadUrl, authorizationToken: "upload-token" });
    if (String(url) === apiUrl + "/b2api/v4/b2_list_file_names") {
      const body = JSON.parse(init.body);
      assert.equal(body.bucketId, "0123456789abcdef01234567");
      requestedObjectName = body.prefix;
      return Response.json({ files: listedFiles || [{
        fileId: "4_zSyntheticFileId", fileName: requestedObjectName,
        contentLength: listedSize ?? archive.byteLength, action: "upload"
      }] });
    }
    if (String(url) === uploadUrl) {
      assert.equal(init.method, "POST");
      requestedObjectName = decodeURIComponent(init.headers["x-bz-file-name"]);
      assert.equal(init.headers["x-bz-file-name"], encodeURIComponent(requestedObjectName));
      return Response.json({ fileId: "4_zSyntheticFileId",
        fileName: requestedObjectName, contentLength: archive.byteLength });
    }
    if (String(url).startsWith(downloadUrl + "/b2api/v4/b2_download_file_by_id?fileId=")) {
      const responseBytes = corruptReadback ? bytes("altered") : archive;
      const headers = {
        "content-length": String(responseBytes.byteLength),
        "x-bz-content-sha1": await (async () => {
          const hash = await crypto.subtle.digest("SHA-1", responseBytes);
          return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
        })(),
        "x-bz-file-id": "4_zSyntheticFileId"
      };
      if (init.method === "HEAD") return new Response(null, { status: 200, headers });
      if (init.headers?.range === "bytes=0-3") {
        return new Response(responseBytes.slice(0, 4), {
          status: 206,
          headers: { ...headers, "content-length": "4", "content-range": `bytes 0-3/${responseBytes.byteLength}` }
        });
      }
      return new Response(responseBytes);
    }
    throw new Error("unexpected_provider_call");
  };
  return { fetchImpl, calls, archive };
}

const config = {
  applicationKeyId: "test-key-id", applicationKey: "test-key-secret",
  expectedBucketId: "0123456789abcdef01234567", expectedBucketName: "private-source-vault"
};

test("B2 private source adapter requires bucket and prefix scoped read/write key", async () => {
  const bad = fakeProvider({ capabilities: ["listFiles","readFiles"] });
  await assert.rejects(() => createB2PrivateSourceVault({ ...config, fetchImpl: bad.fetchImpl }),
    /b2_source_key_required_capability_missing/);
  const wrongPrefix = fakeProvider({ prefix: "source-transfer/" });
  await assert.rejects(() => createB2PrivateSourceVault({ ...config, fetchImpl: wrongPrefix.fetchImpl }),
    /b2_source_key_prefix_mismatch/);
});

test("B2 private source adapter rejects deleteFiles and every capability beyond exact read/write scope", async () => {
  const deleteCapability = fakeProvider({ capabilities: ["listFiles","readFiles","writeFiles","deleteFiles"] });
  await assert.rejects(() => createB2PrivateSourceVault({ ...config, fetchImpl: deleteCapability.fetchImpl }),
    /b2_source_key_unexpected_capability_present/);
  const accountWideCapability = fakeProvider({ capabilities: ["listFiles","readFiles","writeFiles","listAllBucketNames"] });
  await assert.rejects(() => createB2PrivateSourceVault({ ...config, fetchImpl: accountWideCapability.fetchImpl }),
    /b2_source_key_unexpected_capability_present/);
  const scopedWithListBuckets = fakeProvider({ capabilities: ["listFiles","readFiles","writeFiles","listBuckets"] });
  const vault = await createB2PrivateSourceVault({ ...config, fetchImpl: scopedWithListBuckets.fetchImpl });
  assert.deepEqual(vault.capabilities, ["listFiles", "readFiles", "writeFiles"]);
  assert.equal("delete" in vault, false);
  assert.equal("deleteFile" in vault, false);
  assert.equal("hideFile" in vault, false);
});

test("B2 write-only artifact writer accepts only writeFiles and skips listing/read-back", async () => {
  const provider = fakeProvider({ capabilities: ["writeFiles"], prefix: "devstudio/artifacts/", listedFiles: [] });
  const vault = await createB2PrivateSourceVault({
    ...config, requiredNamePrefix: "devstudio/artifacts/",
    requiredCapabilities: ["writeFiles"], fetchImpl: provider.fetchImpl
  });
  const probe = await vault.probe();
  assert.equal(probe.connected, true);
  assert.equal(probe.authorizationOnly, true);
  const result = await vault.putImmutable({
    objectName: "devstudio/artifacts/project/job/run-123-attempt-1-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.zip",
    bytes: provider.archive, expectedSha256: await digest(provider.archive)
  });
  assert.equal(result.uploadReceiptVerified, true);
  assert.equal(result.readbackVerified, false);
  assert.equal(provider.calls.some(call => call.url.includes("b2_list_file_names")), false);
  assert.equal(provider.calls.some(call => call.url.includes("b2_download_file_by_id")), false);
});

test("B2 artifact reader tolerates scoped non-destructive metadata/share capabilities", async () => {
  const provider = fakeProvider({
    capabilities: ["listFiles","readFiles","readBuckets","shareFiles","readBucketEncryption",
      "readBucketNotifications","readBucketLogging","readBucketReplications"],
    prefix: "devstudio/artifacts/"
  });
  const vault = await createB2PrivateSourceVault({
    ...config, requiredNamePrefix: "devstudio/artifacts/",
    requiredCapabilities: ["listFiles","readFiles"], fetchImpl: provider.fetchImpl
  });
  assert.deepEqual(vault.capabilities, ["listFiles","readFiles"]);
});

test("B2 artifact reader still rejects destructive and account-wide capabilities", async () => {
  for (const capability of ["deleteFiles","listAllBucketNames","writeKeys","deleteKeys","writeBuckets","deleteBuckets","bypassGovernance"]) {
    const provider = fakeProvider({
      capabilities: ["listFiles","readFiles",capability], prefix: "devstudio/artifacts/"
    });
    await assert.rejects(() => createB2PrivateSourceVault({
      ...config, requiredNamePrefix: "devstudio/artifacts/",
      requiredCapabilities: ["listFiles","readFiles"], fetchImpl: provider.fetchImpl
    }), /b2_source_key_unexpected_capability_present/);
  }
});

test("B2 artifact reader accepts exact list/read scope and refuses every write attempt", async () => {
  const provider = fakeProvider({ capabilities: ["listFiles","readFiles"], prefix: "devstudio/artifacts/" });
  const vault = await createB2PrivateSourceVault({
    ...config,
    requiredNamePrefix: "devstudio/artifacts/",
    requiredCapabilities: ["listFiles","readFiles"],
    fetchImpl: provider.fetchImpl
  });
  assert.deepEqual(vault.capabilities, ["listFiles","readFiles"]);
  const result = await vault.getImmutable({
    objectName: "devstudio/artifacts/project/job/file.zip",
    expectedSha256: await digest(provider.archive),
    maximumBytes: 1024
  });
  assert.equal(result.readbackVerified, true);
  await assert.rejects(() => vault.putImmutable({
    objectName: "devstudio/artifacts/project/job/file.zip",
    bytes: provider.archive,
    expectedSha256: "a".repeat(64)
  }), /b2_source_write_capability_required/);
  assert.equal(provider.calls.some(call => call.url.includes("b2_get_upload_url")), false);
});

test("B2 private source adapter writes and reads back exact bytes before reporting success", async () => {
  const provider = fakeProvider({ listedFiles: [] });
  const vault = await createB2PrivateSourceVault({ ...config, fetchImpl: provider.fetchImpl });
  const result = await vault.putImmutable({
    objectName: "devstudio/source/rev/source.zip",
    bytes: provider.archive, expectedSha256: await digest(provider.archive)
  });
  assert.equal(result.readbackVerified, true);
  assert.equal(result.storedBytes, provider.archive.byteLength);
  assert.equal(vault.capabilities.includes("deleteFiles"), false);
  assert.equal(provider.calls.filter(call => call.method === "POST").length, 3);
});

 
test("B2 private source adapter reuses an existing identical object without uploading a new version", async () => {
  const provider = fakeProvider();
  const vault = await createB2PrivateSourceVault({ ...config, fetchImpl: provider.fetchImpl });
  const result = await vault.putImmutable({
    objectName: "devstudio/source/rev/source.zip",
    bytes: provider.archive, expectedSha256: await digest(provider.archive)
  });
  assert.equal(result.readbackVerified, true);
  assert.equal(result.reusedExisting, true);
  assert.equal(result.fileId, "4_zSyntheticFileId");
  assert.equal(provider.calls.some(call => call.url.includes("b2_get_upload_url")), false);
});

test("B2 private source adapter rejects an existing object-name conflict", async () => {
  const provider = fakeProvider({ listedSize: 999 });
  const vault = await createB2PrivateSourceVault({ ...config, fetchImpl: provider.fetchImpl });
  await assert.rejects(async () => vault.putImmutable({
    objectName: "devstudio/source/rev/source.zip",
    bytes: provider.archive, expectedSha256: await digest(provider.archive)
  }), /b2_source_object_name_conflict/);
  assert.equal(provider.calls.some(call => call.url.includes("b2_get_upload_url")), false);
});

test("B2 private source adapter rejects a corrupt provider read-back", async () => {
  const provider = fakeProvider({ corruptReadback: true });
  const vault = await createB2PrivateSourceVault({ ...config, fetchImpl: provider.fetchImpl });
  await assert.rejects(async () => vault.putImmutable({
    objectName: "devstudio/source/rev/source.zip",
    bytes: provider.archive, expectedSha256: await digest(provider.archive)
  }), /b2_source_object_name_conflict/);
});

test("B2 private source adapter rejects wrong digest and unsafe object paths before upload", async () => {
  const provider = fakeProvider();
  const vault = await createB2PrivateSourceVault({ ...config, fetchImpl: provider.fetchImpl });
  await assert.rejects(() => vault.putImmutable({
    objectName: "devstudio/source/../outside.zip",
    bytes: provider.archive, expectedSha256: "0".repeat(64)
  }), /b2_source_object_name_rejected/);
  await assert.rejects(() => vault.putImmutable({
    objectName: "devstudio/source/rev/source.zip",
    bytes: provider.archive, expectedSha256: "0".repeat(64)
  }), /b2_source_payload_digest_or_size_rejected/);
  assert.equal(provider.calls.some(call => call.method === "POST"), false);
});


test("B2 private source adapter retrieves only the exact immutable object and verifies its digest", async () => {
  const provider = fakeProvider();
  const vault = await createB2PrivateSourceVault({ ...config, fetchImpl: provider.fetchImpl });
  const result = await vault.getImmutable({
    objectName: "devstudio/source/rev/source.zip",
    expectedSha256: await digest(provider.archive),
    maximumBytes: 1024
  });
  assert.equal(result.readbackVerified, true);
  assert.equal(result.fileId, "4_zSyntheticFileId");
  assert.deepEqual(result.bytes, provider.archive);
  assert.equal(provider.calls.filter(call => call.url.includes("b2_list_file_names")).length, 1);
});

test("B2 private source adapter rejects missing source objects", async () => {
  const provider = fakeProvider();
  const vault = await createB2PrivateSourceVault({ ...config, fetchImpl: async (url, init) => {
    if (String(url) === "https://api004.backblazeb2.com/b2api/v4/b2_list_file_names")
      return Response.json({ files: [] });
    return provider.fetchImpl(url, init);
  }});
  await assert.rejects(async () => vault.getImmutable({
    objectName: "devstudio/source/rev/source.zip", expectedSha256: await digest(provider.archive)
  }), /b2_source_object_not_unique_or_size_rejected/);
});


test("B2 private source adapter rejects duplicate, oversized, and corrupt object read-backs", async () => {
  const duplicate = fakeProvider({ listedFiles: [
    { fileId: "file-a", fileName: "devstudio/source/rev/source.zip", contentLength: 40, action: "upload" },
    { fileId: "file-b", fileName: "devstudio/source/rev/source.zip", contentLength: 40, action: "upload" }
  ] });
  const duplicateVault = await createB2PrivateSourceVault({ ...config, fetchImpl: duplicate.fetchImpl });
  await assert.rejects(() => duplicateVault.getImmutable({
    objectName: "devstudio/source/rev/source.zip", expectedSha256: "a".repeat(64)
  }), /b2_source_object_not_unique_or_size_rejected/);

  const oversized = fakeProvider({ listedSize: 4096 });
  const oversizedVault = await createB2PrivateSourceVault({ ...config, fetchImpl: oversized.fetchImpl });
  await assert.rejects(async () => oversizedVault.getImmutable({
    objectName: "devstudio/source/rev/source.zip", expectedSha256: await digest(oversized.archive),
    maximumBytes: 100
  }), /b2_source_object_not_unique_or_size_rejected/);

  const corrupt = fakeProvider({ corruptReadback: true });
  const corruptVault = await createB2PrivateSourceVault({ ...config, fetchImpl: corrupt.fetchImpl });
  await assert.rejects(async () => corruptVault.getImmutable({
    objectName: "devstudio/source/rev/source.zip", expectedSha256: await digest(corrupt.archive)
  }), /b2_source_readback_digest_mismatch/);
});

test("B2 private artifact vault accepts the Android APK media type with exact read-back", async () => {
  const provider = fakeProvider({ listedFiles: [] });
  const vault = await createB2PrivateSourceVault({ ...config, fetchImpl: provider.fetchImpl });
  const result = await vault.putImmutable({
    objectName: "devstudio/source/rev/group.apk",
    bytes: provider.archive,
    expectedSha256: await digest(provider.archive),
    contentType: "application/vnd.android.package-archive"
  });
  assert.equal(result.readbackVerified, true);
  assert.equal(result.storedBytes, provider.archive.byteLength);
});

test("B2 source prefix inspection validates provider metadata and reads only four prefix bytes", async () => {
  const provider = fakeProvider();
  const vault = await createB2PrivateSourceVault({ ...config, fetchImpl: provider.fetchImpl });
  const result = await vault.inspectPrefix({ maximumObjects: 10, maximumTotalBytes: 1024 });
  assert.equal(result.objectCount, 1);
  assert.equal(result.totalBytes, provider.archive.byteLength);
  assert.equal(result.objects[0].providerSha1, await (async () => {
    const hash = await crypto.subtle.digest("SHA-1", provider.archive);
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
  })());
  assert.equal(result.objects[0].providerChecksumStatus, "reported_by_backblaze");
  assert.equal(result.objects[0].prefixBytesRead, 4);
  assert.equal(result.objects[0].fullContentHashed, false);
  assert.equal(result.objects[0].signatureHex, Array.from(provider.archive.subarray(0, 4), b => b.toString(16).padStart(2, "0")).join(""));
  assert.equal("sha256" in result.objects[0], false);
  assert.equal("bytes" in result.objects[0], false);
  const downloadCalls = provider.calls.filter(call => call.url.startsWith("https://f004.backblazeb2.com/b2api/v4/b2_download_file_by_id"));
  assert.deepEqual(downloadCalls.map(call => call.method), ["HEAD", "GET"]);
  assert.equal(downloadCalls[1].headers.range, "bytes=0-3");
});



test("B2 capability rejections retain precise safe mismatch metadata", async () => {
  const missing = fakeProvider({ capabilities: ["listFiles", "readFiles"] });
  await assert.rejects(
    () => createB2PrivateSourceVault({ ...config, fetchImpl: missing.fetchImpl }),
    error => {
      assert.equal(error.message, "b2_source_key_required_capability_missing");
      assert.deepEqual(error.missingCapabilities, ["writeFiles"]);
      return true;
    }
  );
  const unexpected = fakeProvider({ capabilities: ["listFiles", "readFiles", "deleteFiles"] });
  await assert.rejects(
    () => createB2PrivateSourceVault({
      ...config, requiredNamePrefix: "devstudio/artifacts/",
      requiredCapabilities: ["listFiles", "readFiles"],
      fetchImpl: unexpected.fetchImpl
    }),
    error => {
      assert.equal(error.message, "b2_source_key_unexpected_capability_present");
      assert.deepEqual(error.unexpectedCapabilities, ["deleteFiles"]);
      return true;
    }
  );
});
