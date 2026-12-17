import test from "node:test";
import assert from "node:assert/strict";
import { handleB2SourceTree } from "./b2-source-tree-handler.js";

const request = () => new Request("https://devstudio.example/api/v1/admin/source-vault/tree", {
  method: "GET",
  headers: { "cf-connecting-ip": "192.0.2.10" }
});

test("tester_readonly may reach baseline tree read path", async () => {
  const response = await handleB2SourceTree({
    request: request(), env: {}, session: { uid: "tester-1", role: "tester_readonly" }
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "source_tree_configuration_unavailable");
});

test("viewer cannot read the source tree", async () => {
  const response = await handleB2SourceTree({
    request: request(), env: {}, session: { uid: "viewer-1", role: "viewer" }
  });
  assert.equal(response.status, 403);
});

test("tester_readonly cannot request revision overlays", async () => {
  const response = await handleB2SourceTree({
    request: new Request("https://devstudio.example/api/v1/admin/source-vault/tree?project_slug=asettrack&revision_id=rev-1", {
      headers: { "cf-connecting-ip": "192.0.2.10" }
    }),
    env: {}, session: { uid: "tester-1", role: "tester_readonly" }
  });
  assert.equal(response.status, 403);
});
