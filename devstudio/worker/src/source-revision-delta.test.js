import test from "node:test";
import assert from "node:assert/strict";
import { loadSourceRevisionDeltaChain, applySourceDeltaToFile, applySourceDeltasToPaths } from "./source-revision-delta.js";

function patch(changeId, baseRevisionId, files) {
  return { format: "palapa-code-patch-v1", change_id: changeId,
    base_revision_id: baseRevisionId, project_slug: "asettrack-website", files };
}
test("loads B2 delta chain oldest-to-newest and validates immutable patch identity", async () => {
  const latest = patch("change-two", "delta-one", [
    { path: "WEBSITE/02_WORKING/src/App.jsx", operation: "modify", content: "two" }
  ]);
  const first = patch("change-one", "base-one", [
    { path: "WEBSITE/02_WORKING/src/App.jsx", operation: "modify", content: "one" }
  ]);
  const rows = {
    "delta-two": { base_revision_id: "delta-one", change_id: "change-two",
      patch_object_key: "devstudio/workspace/patches/two.json", patch_sha256: "b".repeat(64),
      file_count: 1, slug: "asettrack-website" },
    "delta-one": { base_revision_id: "base-one", change_id: "change-one",
      patch_object_key: "devstudio/workspace/patches/one.json", patch_sha256: "a".repeat(64),
      file_count: 1, slug: "asettrack-website" }
  };
  const db = { prepare() { return { bind(_projectId, revisionId) { this.revisionId = revisionId; return this; },
    async first() { return rows[this.revisionId] || null; } }; } };
  const objects = new Map([
    ["devstudio/workspace/patches/two.json", new TextEncoder().encode(JSON.stringify(latest))],
    ["devstudio/workspace/patches/one.json", new TextEncoder().encode(JSON.stringify(first))]
  ]);
  const vault = { readImmutable: async ({ objectName, expectedSha256 }) => ({ bytes: new Uint8Array(objects.get(objectName)), readbackVerified: true, sha256: expectedSha256 }) };
  const chain = await loadSourceRevisionDeltaChain({
    db, env: {}, projectId: "project-web", projectSlug: "asettrack-website",
    revisionId: "delta-two", vault
  });
  assert.deepEqual(chain.map(item => item.revisionId), ["delta-one", "delta-two"]);
  const current = applySourceDeltaToFile("base", "WEBSITE/02_WORKING/src/App.jsx", chain.map(item => item.patch));
  assert.deepEqual(current, { exists: true, content: "two" });
});
test("applies create, modify, and delete operations to source tree paths", () => {
  const patches = [
    patch("change-one", "base-one", [
      { path: "WEBSITE/02_WORKING/src/New.jsx", operation: "create", content: "new" },
      { path: "WEBSITE/02_WORKING/src/Old.jsx", operation: "delete", content: null }
    ])
  ];
  assert.deepEqual(applySourceDeltasToPaths([
    "WEBSITE/02_WORKING/src/Old.jsx", "WEBSITE/02_WORKING/src/App.jsx"
  ], patches), ["WEBSITE/02_WORKING/src/App.jsx", "WEBSITE/02_WORKING/src/New.jsx"]);
  assert.deepEqual(applySourceDeltaToFile(null, "WEBSITE/02_WORKING/src/New.jsx", patches),
    { exists: true, content: "new" });
  assert.deepEqual(applySourceDeltaToFile("old", "WEBSITE/02_WORKING/src/Old.jsx", patches),
    { exists: false, content: null });
});
