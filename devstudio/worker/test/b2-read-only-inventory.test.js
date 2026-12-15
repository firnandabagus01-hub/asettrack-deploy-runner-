import test from "node:test";
import assert from "node:assert/strict";
import { buildReadOnlyB2Inventory } from "../src/b2-read-only-inventory.js";

function makeClient({ versionPages, unfinishedPages = [{ files: [], nextFileId: null }] }) {
  let versionCalls = 0;
  let unfinishedCalls = 0;
  const calls = [];
  return {
    calls,
    capabilities: ["listFiles"],
    async listFileVersions(args) {
      calls.push({ method: "listFileVersions", args });
      const page = versionPages[versionCalls % versionPages.length];
      versionCalls += 1;
      return structuredClone(page);
    },
    async listUnfinishedLargeFiles(args) {
      calls.push({ method: "listUnfinishedLargeFiles", args });
      const page = unfinishedPages[unfinishedCalls % unfinishedPages.length];
      unfinishedCalls += 1;
      return structuredClone(page);
    }
  };
}

const versionPage = files => ({ files, nextFileName: null, nextFileId: null });

test("complete stable inventory counts retained upload versions only", async () => {
  const client = makeClient({ versionPages: [versionPage([
    { fileId: "v1", fileName: "asset/a", action: "upload", contentLength: 120 },
    { fileId: "h1", fileName: "asset/a", action: "hide" },
    { fileId: "f1", fileName: "asset/", action: "folder" },
    { fileId: "v2", fileName: "asset/a", action: "upload", contentLength: 30 }
  ])] });
  const result = await buildReadOnlyB2Inventory({ client, bucketId: "trusted-bucket" });
  assert.equal(result.complete, true);
  assert.equal(result.observed_bytes, 150);
  assert.equal(result.object_count, 2);
  assert.equal(result.objects.length, 2);
  assert.equal(result.objects.every(item => /^[a-f0-9]{64}$/.test(item.ref)), true);
  assert.equal(client.calls.filter(call => call.method === "listFileVersions").length, 2);
});

test("pagination follows the exact file-version continuation pair", async () => {
  const pages = [
    { files: [{ fileId: "a", fileName: "a", action: "upload", contentLength: 4 }], nextFileName: "next", nextFileId: "id-next" },
    versionPage([{ fileId: "b", fileName: "b", action: "upload", contentLength: 5 }])
  ];
  const client = makeClient({ versionPages: pages });
  const result = await buildReadOnlyB2Inventory({ client, bucketId: "bucket" });
  assert.equal(result.complete, true);
  assert.equal(result.observed_bytes, 9);
  const versionCalls = client.calls.filter(call => call.method === "listFileVersions");
  assert.equal(versionCalls[1].args.startFileName, "next");
  assert.equal(versionCalls[1].args.startFileId, "id-next");
});

test("unfinished large uploads degrade inventory and never call b2_list_parts", async () => {
  const client = makeClient({
    versionPages: [versionPage([])],
    unfinishedPages: [{ files: [{ fileId: "large-1", fileName: "pending" }], nextFileId: null }]
  });
  const result = await buildReadOnlyB2Inventory({ client, bucketId: "bucket" });
  assert.equal(result.complete, false);
  assert.equal(result.observed_bytes, null);
  assert.equal(result.reason, "unfinished_large_upload_present");
  assert.equal(client.calls.some(call => call.method === "listFileVersions"), false);
  assert.equal(client.calls.some(call => call.method === "listParts"), false);
});

test("unfinished-upload pagination is fully enumerated", async () => {
  const client = makeClient({
    versionPages: [versionPage([])],
    unfinishedPages: [
      { files: [], nextFileId: "cursor-1" },
      { files: [{ fileId: "unfinished", fileName: "pending" }], nextFileId: null }
    ]
  });
  const result = await buildReadOnlyB2Inventory({ client, bucketId: "bucket" });
  assert.equal(result.reason, "unfinished_large_upload_present");
  assert.equal(client.calls.filter(call => call.method === "listUnfinishedLargeFiles").length, 2);
});

test("repeated continuation tokens fail closed", async () => {
  const client = makeClient({
    versionPages: [versionPage([])],
    unfinishedPages: [
      { files: [], nextFileId: "loop" },
      { files: [], nextFileId: "loop" }
    ]
  });
  const result = await buildReadOnlyB2Inventory({ client, bucketId: "bucket" });
  assert.equal(result.complete, false);
  assert.equal(result.reason, "pagination_cycle");
});

test("duplicate identities and unexpected actions fail closed", async () => {
  for (const files of [
    [
      { fileId: "same", fileName: "a", action: "upload", contentLength: 1 },
      { fileId: "same", fileName: "a", action: "upload", contentLength: 1 }
    ],
    [{ fileId: "x", fileName: "x", action: "delete", contentLength: 2 }]
  ]) {
    const client = makeClient({ versionPages: [versionPage(files)] });
    const result = await buildReadOnlyB2Inventory({ client, bucketId: "bucket" });
    assert.equal(result.complete, false);
  }
});

test("mutation between verification scans fails closed", async () => {
  const client = makeClient({
    versionPages: [
      versionPage([{ fileId: "v1", fileName: "a", action: "upload", contentLength: 10 }]),
      versionPage([{ fileId: "v1", fileName: "a", action: "upload", contentLength: 11 }])
    ]
  });
  const result = await buildReadOnlyB2Inventory({ client, bucketId: "bucket" });
  assert.equal(result.complete, false);
  assert.equal(result.reason, "inventory_changed_during_scan");
});

test("page and item limits fail closed", async () => {
  const pageLimitClient = makeClient({
    versionPages: [versionPage([])],
    unfinishedPages: [{ files: [], nextFileId: "more" }]
  });
  const pageLimit = await buildReadOnlyB2Inventory({
    client: pageLimitClient, bucketId: "bucket", limits: { maxPages: 1 }
  });
  assert.equal(pageLimit.reason, "page_limit_exceeded");

  const itemLimitClient = makeClient({
    versionPages: [versionPage([
      { fileId: "v1", fileName: "a", action: "upload", contentLength: 1 },
      { fileId: "v2", fileName: "b", action: "upload", contentLength: 1 }
    ])]
  });
  const itemLimit = await buildReadOnlyB2Inventory({
    client: itemLimitClient, bucketId: "bucket", limits: { maxItems: 1 }
  });
  assert.equal(itemLimit.reason, "item_limit_exceeded");
});

test("client capability escalation is rejected before any provider method", async () => {
  const client = makeClient({ versionPages: [versionPage([])] });
  client.capabilities = ["listFiles", "writeFiles"];
  await assert.rejects(
    buildReadOnlyB2Inventory({ client, bucketId: "bucket" }),
    /listFiles only/
  );
  assert.equal(client.calls.length, 0);
});

test("malformed provider response and invalid byte sizes fail closed", async () => {
  const malformed = makeClient({ versionPages: [{ files: "not-an-array" }] });
  const malformedResult = await buildReadOnlyB2Inventory({ client: malformed, bucketId: "bucket" });
  assert.equal(malformedResult.complete, false);

  const badSize = makeClient({
    versionPages: [versionPage([{ fileId: "v1", fileName: "a", action: "upload", contentLength: -1 }])]
  });
  const badSizeResult = await buildReadOnlyB2Inventory({ client: badSize, bucketId: "bucket" });
  assert.equal(badSizeResult.complete, false);
});


test("unfinished upload appearing after the second version scan fails closed", async () => {
  const client = makeClient({
    versionPages: [versionPage([])],
    unfinishedPages: [
      { files: [], nextFileId: null },
      { files: [], nextFileId: null },
      { files: [{ fileId: "late-upload", fileName: "pending" }], nextFileId: null }
    ]
  });
  const result = await buildReadOnlyB2Inventory({ client, bucketId: "bucket" });
  assert.equal(result.complete, false);
  assert.equal(result.reason, "unfinished_large_upload_present");
  assert.equal(client.calls.filter(call => call.method === "listUnfinishedLargeFiles").length, 3);
});

test("B2 page size above provider maximum is rejected before provider calls", async () => {
  const client = makeClient({ versionPages: [versionPage([])] });
  await assert.rejects(
    buildReadOnlyB2Inventory({ client, bucketId: "bucket", limits: { maxPageSize: 1001 } }),
    /cannot exceed 1000/
  );
  assert.equal(client.calls.length, 0);
});

test("B2 scan page and item budgets cannot be raised above the hard ceiling", async () => {
  for (const limits of [{ maxPages: 101 }, { maxItems: 100001 }]) {
    const client = makeClient({ versionPages: [versionPage([])] });
    await assert.rejects(
      buildReadOnlyB2Inventory({ client, bucketId: "bucket", limits }),
      /cannot exceed/
    );
    assert.equal(client.calls.length, 0);
  }
});

test("unfinished-upload pages use their own 100-item provider maximum", async () => {
  const client = makeClient({ versionPages: [versionPage([])] });
  await buildReadOnlyB2Inventory({ client, bucketId: "bucket" });
  const unfinishedCalls = client.calls.filter(call => call.method === "listUnfinishedLargeFiles");
  assert.equal(unfinishedCalls.length, 3);
  assert.equal(unfinishedCalls.every(call => call.args.maxFileCount === 100), true);

  const invalidClient = makeClient({ versionPages: [versionPage([])] });
  await assert.rejects(
    buildReadOnlyB2Inventory({
      client: invalidClient, bucketId: "bucket", limits: { maxUnfinishedPageSize: 101 }
    }),
    /cannot exceed 100/
  );
  assert.equal(invalidClient.calls.length, 0);
});


test("default scan page budget caps a single inventory pass at 100 version pages", async () => {
  let versionCalls = 0;
  let unfinishedCalls = 0;
  const client = {
    capabilities: ["listFiles"],
    async listUnfinishedLargeFiles() {
      unfinishedCalls += 1;
      return { files: [], nextFileId: null };
    },
    async listFileVersions() {
      versionCalls += 1;
      return {
        files: [],
        nextFileName: "next-" + versionCalls,
        nextFileId: "id-" + versionCalls
      };
    }
  };
  const result = await buildReadOnlyB2Inventory({ client, bucketId: "bucket" });
  assert.equal(result.complete, false);
  assert.equal(result.reason, "page_limit_exceeded");
  assert.equal(versionCalls, 100);
  assert.equal(unfinishedCalls, 1);
});

test("digest is deterministic across page boundaries and ordering", async () => {
  const rows = [
    { fileId: "a", fileName: "a", action: "upload", contentLength: 3 },
    { fileId: "b", fileName: "b", action: "upload", contentLength: 7 }
  ];
  const onePage = makeClient({ versionPages: [versionPage(rows)] });
  const twoPages = makeClient({ versionPages: [
    { files: [rows[1]], nextFileName: "b", nextFileId: "b" },
    versionPage([rows[0]])
  ] });
  const first = await buildReadOnlyB2Inventory({ client: onePage, bucketId: "bucket" });
  const second = await buildReadOnlyB2Inventory({ client: twoPages, bucketId: "bucket" });
  assert.equal(first.inventory_sha256, second.inventory_sha256);
});
