import test from "node:test";
import assert from "node:assert/strict";
import { handleB2SourceFile } from "./b2-source-file-handler.js";

const request = (path = "ANDROID/src/MainActivity.kt") => new Request(
  "https://devstudio.example/api/v1/admin/source-vault/file?path=" + encodeURIComponent(path),
  { method: "GET", headers: { "cf-connecting-ip": "192.0.2.10" } }
);

test("tester_readonly may reach baseline file read path", async () => {
  const response = await handleB2SourceFile({
    request: request(), env: {}, session: { uid: "tester-1", role: "tester_readonly" }
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "source_file_configuration_unavailable");
});

test("viewer cannot read source files", async () => {
  const response = await handleB2SourceFile({
    request: request(), env: {}, session: { uid: "viewer-1", role: "viewer" }
  });
  assert.equal(response.status, 403);
});

test("tester_readonly cannot read a revision overlay", async () => {
  const response = await handleB2SourceFile({
    request: new Request("https://devstudio.example/api/v1/admin/source-vault/file?path=ANDROID%2Fsrc%2FMainActivity.kt&project_slug=asettrack&revision_id=rev-1", {
      headers: { "cf-connecting-ip": "192.0.2.10" }
    }),
    env: {}, session: { uid: "tester-1", role: "tester_readonly" }
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "invalid_revision_selector");
});
