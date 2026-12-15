import test from "node:test";
import assert from "node:assert/strict";
import { createReadOnlyB2NativeClient } from "../src/b2-read-only-native-client.js";

const KEY_ID = "test-key-id";
const KEY = "test-application-key";
const BUCKET = "0123456789abcdef01234567";
const API = "https://api001.backblazeb2.com";
const TOKEN = "opaque-b2-auth-token";

function response(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...headers }
  });
}

function authData(overrides = {}) {
  return {
    authorizationToken: TOKEN,
    apiInfo: {
      storageApi: {
        apiUrl: API,
        allowed: {
          capabilities: ["listFiles"],
          buckets: [{ id: BUCKET, name: "restricted-bucket" }],
          namePrefix: null
        },
        ...overrides
      }
    }
  };
}

function mockFetch({ auth = authData(), version = { files: [], nextFileName: null, nextFileId: null },
  unfinished = { files: [], nextFileId: null } } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url) === "https://api.backblazeb2.com/b2api/v4/b2_authorize_account")
      return response(auth);
    if (String(url).includes("/b2_list_file_versions?")) return response(version);
    if (String(url).includes("/b2_list_unfinished_large_files?")) return response(unfinished);
    throw new Error("unexpected_test_endpoint");
  };
  return { calls, fetchImpl };
}

test("authorizes through B2 Native API v4 and accepts only a bucket-restricted listFiles key", async () => {
  const mock = mockFetch();
  const client = await createReadOnlyB2NativeClient({
    applicationKeyId: KEY_ID, applicationKey: KEY, expectedBucketId: BUCKET,
    fetchImpl: mock.fetchImpl
  });
  assert.deepEqual(client.capabilities, ["listFiles"]);
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.calls[0].url, "https://api.backblazeb2.com/b2api/v4/b2_authorize_account");
  assert.equal(mock.calls[0].options.method, "GET");
  assert.equal(mock.calls[0].options.headers.authorization, "Basic " + btoa(KEY_ID + ":" + KEY));
  assert.equal(JSON.stringify(client).includes(TOKEN), false);
});

test("uses the raw authorization token and correct v4 GET pagination endpoints", async () => {
  const mock = mockFetch();
  const client = await createReadOnlyB2NativeClient({
    applicationKeyId: KEY_ID, applicationKey: KEY, expectedBucketId: BUCKET,
    fetchImpl: mock.fetchImpl
  });
  const versions = await client.listFileVersions({
    bucketId: BUCKET, startFileName: "folder/a", startFileId: "file-id", maxFileCount: 1000
  });
  const unfinished = await client.listUnfinishedLargeFiles({
    bucketId: BUCKET, startFileId: "unfinished-id", maxFileCount: 100
  });
  assert.deepEqual(versions.files, []);
  assert.deepEqual(unfinished.files, []);
  const versionCall = mock.calls[1];
  const versionUrl = new URL(versionCall.url);
  assert.equal(versionUrl.pathname, "/b2api/v4/b2_list_file_versions");
  assert.equal(versionUrl.searchParams.get("bucketId"), BUCKET);
  assert.equal(versionUrl.searchParams.get("startFileName"), "folder/a");
  assert.equal(versionUrl.searchParams.get("startFileId"), "file-id");
  assert.equal(versionUrl.searchParams.get("maxFileCount"), "1000");
  assert.equal(versionCall.options.headers.authorization, TOKEN);
  assert.equal(versionCall.options.method, "GET");

  const unfinishedCall = mock.calls[2];
  const unfinishedUrl = new URL(unfinishedCall.url);
  assert.equal(unfinishedUrl.pathname, "/b2api/v4/b2_list_unfinished_large_files");
  assert.equal(unfinishedUrl.searchParams.get("startFileId"), "unfinished-id");
  assert.equal(unfinishedUrl.searchParams.get("maxFileCount"), "100");
  assert.equal(unfinishedCall.options.headers.authorization, TOKEN);
});

test("rejects keys with extra capabilities, wrong bucket scope, or name-prefix restriction", async () => {
  for (const auth of [
    authData({ allowed: { capabilities: ["listFiles", "writeFiles"], buckets: [{ id: BUCKET }], namePrefix: null } }),
    authData({ allowed: { capabilities: ["listFiles"], buckets: [{ id: "aaaaaaaaaaaaaaaaaaaaaaaa" }], namePrefix: null } }),
    authData({ allowed: { capabilities: ["listFiles"], buckets: [{ id: BUCKET }], namePrefix: "partial/" } })
  ]) {
    const mock = mockFetch({ auth });
    await assert.rejects(() => createReadOnlyB2NativeClient({
      applicationKeyId: KEY_ID, applicationKey: KEY, expectedBucketId: BUCKET,
      fetchImpl: mock.fetchImpl
    }), /b2_key_scope_rejected/);
    assert.equal(mock.calls.length, 1);
  }
});

test("rejects untrusted API URLs and never follows an arbitrary host", async () => {
  const mock = mockFetch({ auth: authData({ apiUrl: "https://attacker.example/" }) });
  await assert.rejects(() => createReadOnlyB2NativeClient({
    applicationKeyId: KEY_ID, applicationKey: KEY, expectedBucketId: BUCKET,
    fetchImpl: mock.fetchImpl
  }), /b2_api_url_rejected/);
  assert.equal(mock.calls.length, 1);
});

test("enforces bucket and endpoint page limits before list requests", async () => {
  const mock = mockFetch();
  const client = await createReadOnlyB2NativeClient({
    applicationKeyId: KEY_ID, applicationKey: KEY, expectedBucketId: BUCKET,
    fetchImpl: mock.fetchImpl
  });
  await assert.rejects(() => client.listFileVersions({
    bucketId: "aaaaaaaaaaaaaaaaaaaaaaaa", maxFileCount: 10
  }), /b2_bucket_scope_rejected/);
  await assert.rejects(() => client.listFileVersions({
    bucketId: BUCKET, maxFileCount: 1001
  }), /b2_version_page_size_invalid/);
  await assert.rejects(() => client.listUnfinishedLargeFiles({
    bucketId: BUCKET, maxFileCount: 101
  }), /b2_unfinished_page_size_invalid/);
  assert.equal(mock.calls.length, 1);
});

test("provider errors and oversized responses do not expose provider bodies", async () => {
  const failing = mockFetch();
  const client = await createReadOnlyB2NativeClient({
    applicationKeyId: KEY_ID, applicationKey: KEY, expectedBucketId: BUCKET,
    fetchImpl: async (url, options) => {
      if (String(url).endsWith("b2_authorize_account")) return response(authData());
      return response({ message: "sensitive provider detail" }, 403);
    }
  });
  await assert.rejects(() => client.listFileVersions({ bucketId: BUCKET }), /b2_provider_request_failed/);
  const oversized = await createReadOnlyB2NativeClient({
    applicationKeyId: KEY_ID, applicationKey: KEY, expectedBucketId: BUCKET,
    fetchImpl: async (url, options) => {
      if (String(url).endsWith("b2_authorize_account")) return response(authData());
      return response({ data: "x".repeat(100) }, 200, { "content-length": String(6 * 1024 * 1024) });
    }
  });
  await assert.rejects(() => oversized.listFileVersions({ bucketId: BUCKET }), /b2_response_too_large/);
  assert.equal(failing.calls.length, 0);
});
