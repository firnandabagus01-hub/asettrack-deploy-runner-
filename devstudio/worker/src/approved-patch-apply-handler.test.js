import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { handleApprovedPatchApply } from "./approved-patch-apply-handler.js";

globalThis.crypto ??= webcrypto;
const origin = "https://palapa-devstudio.firnanda-bagus01.workers.dev";
const session = { uid: "admin-1", role: "admin", csrf: "csrf-token" };
const containerSha = "0".repeat(64);
const path = "WEBSITE/02_WORKING/src/App.jsx";
const encoder = new TextEncoder();
async function digest(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
    typeof value === "string" ? encoder.encode(value) : value)), b => b.toString(16).padStart(2, "0")).join("");
}
function makeRequest(changeId = "change-12345678") {
  return new Request(origin + "/api/v1/projects/asettrack-website/code-changes/" + changeId + "/apply", {
    method: "POST", headers: { origin, "x-csrf-token": session.csrf,
      "cf-connecting-ip": "192.0.2.4", "content-type": "application/json" }, body: "{}"
  });
}
function makeEnv({ latestRevision = "base-revision", beforeSha, afterSha, patchSha, patchBytes, archiveSha } = {}) {
  const DB = {
    prepare(sql) {
      return { sql, args: [], bind(...args) { this.args = args; return this; },
        async first() {
          if (this.sql.includes("FROM code_change_requests c")) return {
            change_id: "change-12345678", project_id: "project-website",
            base_revision_id: "base-revision", patch_object_key: "devstudio/workspace/patches/change-12345678.json",
            patch_sha256: patchSha, status: "approved", slug: "asettrack-website"
          };
          if (this.sql.includes("FROM source_revision_deltas WHERE change_id")) return null;
          if (this.sql.includes("SELECT r.revision_id FROM revisions")) return { revision_id: latestRevision };
          if (this.sql.includes("SELECT container_object_key")) return {
            container_object_key: "devstudio/source/base.enc", container_sha256: containerSha, container_bytes: 7731064, archive_sha256: archiveSha
          };
          return null;
        },
        async all() { return { results: [{ file_path: path, operation: "modify",
          before_sha256: beforeSha, after_sha256: afterSha }] }; }
      };
    },
    async batch(statements) { return statements.map(() => ({ meta: { changes: 1 } })); }
  };
  return { APP_ORIGIN: origin, DEVSTUDIO_API_ENABLED: "true",
    SOURCE_VAULT_DECRYPT_CHECK_ENABLED: "true",
    B2_SOURCE_BUNDLE_DERIVED_KEY_B64: "derived-key",
    B2_SOURCE_INSPECTION_APPLICATION_KEY_ID: "source-id",
    B2_SOURCE_INSPECTION_APPLICATION_KEY: "source-secret",
    B2_WORKSPACE_KEY_ID: "workspace-id", B2_WORKSPACE_APPLICATION_KEY: "workspace-secret",
    B2_SOURCE_EXPECTED_BUCKET_ID: "0123456789abcdef01234567",
    B2_SOURCE_EXPECTED_BUCKET_NAME: "palapa-devstudio-vault",
    API_RATE_LIMITER: { limit: async () => ({ success: true }) }, DB, patchBytes };
}
async function fixture() {
  const patch = { format: "palapa-code-patch-v1", change_id: "change-12345678",
    project_slug: "asettrack-website", base_revision_id: "base-revision",
    files: [{ path, operation: "modify", content: "new content" }] };
  const patchBytes = encoder.encode(JSON.stringify(patch));
  const patchSha = await digest(patchBytes);
  const beforeSha = await digest("old content");
  const afterSha = await digest("new content");
  const archiveSha = await digest(new Uint8Array([1,2,3,4]));
  return { patchBytes, patchSha, beforeSha, afterSha, archiveSha };
}
test("applies an independently approved patch as an immutable B2 delta revision", async () => {
  const f = await fixture();
  const env = makeEnv(f);
  const response = await handleApprovedPatchApply({
    request: makeRequest(), env, session,
    workspaceFactory: async () => ({
      readImmutable: async () => ({ bytes: new Uint8Array(f.patchBytes), readbackVerified: true, sha256: f.patchSha }),
      putImmutable: async input => ({ objectName: "devstudio/workspace/manifests/new-revision.json",
        sha256: input.expectedSha256, readbackVerified: true })
    }),
    inspectorFactory: async () => ({ readImmutable: async () => ({
      bytes: new Uint8Array([1,2,3]), storedBytes: 7731064, sha256: containerSha, readbackVerified: true
    }) }),
    decrypt: async () => new Uint8Array([1,2,3,4]),
    inspectZip: () => ({ ok: true, value: { entryCount: 205 } }),
    extractFile: async () => ({ content: "old content" }),
    loadDeltaChain: async () => []
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.applied, true);
  assert.equal(body.revision.source_validated, true);
  assert.equal(body.revision.build_eligible, false);
  assert.equal(body.revision.base_revision_id, "base-revision");
});
test("refuses applying an approved patch against a stale base revision", async () => {
  const f = await fixture();
  const env = makeEnv({ ...f, latestRevision: "newer-revision" });
  const response = await handleApprovedPatchApply({
    request: makeRequest(), env, session,
    workspaceFactory: async () => { throw new Error("must_not_read_patch"); }
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "patch_base_revision_is_stale");
});
