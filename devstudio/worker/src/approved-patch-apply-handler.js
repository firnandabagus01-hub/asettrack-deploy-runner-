import { readBoundedText } from "./bounded-request-body.js";
import { createB2WorkspaceVault } from "./b2-workspace-vault.js";
import { createB2SourceVaultInspector } from "./b2-source-vault-inspector.js";
import { decryptDvb2SourceBundle } from "./dvb2-source-decrypt.js";
import { inspectSourceZip } from "./source-zip-safety.js";
import { extractSourceTextFile } from "./b2-source-file-handler.js";
import { loadSourceRevisionDeltaChain, applySourceDeltaToFile } from "./source-revision-delta.js";
import { sha256Hex } from "./source-intake-contract.js";

const MAX_PATCH_BYTES = 512 * 1024;
const MAX_CONTAINER_BYTES = 50 * 1024 * 1024;
const MAX_PLAINTEXT_BYTES = 250 * 1024 * 1024;
const encoder = new TextEncoder();
const PATH_ALLOWED = /^(?:ANDROID\/04_PRODUCTION_WORK|WEBSITE\/02_WORKING)\//;
const EXT_ALLOWED = /\.(?:kt|kts|java|xml|gradle|pro|md|txt|js|jsx|ts|tsx|css|html|json|mjs|cjs|toml|yml|yaml|svg)$/i;
const PATH_DENIED = /(?:^|\/)(?:\.git|\.wrangler|node_modules|_BACKUP[^/]*|_DROPBOX_UPLOAD|backups?)(?:\/|$)|(?:^|\/)(?:\.env[^/]*|local\.properties|google-services\.json|credentials\.json|service-account\.json|firebase-adminsdk\.json|keystore\.properties|gradle\.properties|[^/]+\.(?:bak|backup|old|orig)(?:\.[^/]*)?)$/i;

function json(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer"
  }});
}
function validPath(path) {
  return typeof path === "string" && path.length <= 512 && PATH_ALLOWED.test(path) &&
    !path.includes("\\") && !path.split("/").some(part => !part || part === "." || part === "..") &&
    EXT_ALLOWED.test(path) && !PATH_DENIED.test(path);
}
async function rateLimit(request, session, env) {
  if (typeof env.API_RATE_LIMITER?.limit !== "function") return false;
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return false;
  const [uid, address] = await Promise.all([
    env.API_RATE_LIMITER.limit({ key: "code-change-apply:uid:" + session.uid }),
    env.API_RATE_LIMITER.limit({ key: "code-change-apply:ip:" + ip })
  ]);
  if (uid?.success === false || address?.success === false) return "limited";
  return uid?.success === true && address?.success === true;
}
export async function handleApprovedPatchApply({
  request, env, session, workspaceFactory = createB2WorkspaceVault,
  inspectorFactory = createB2SourceVaultInspector, decrypt = decryptDvb2SourceBundle,
  inspectZip = inspectSourceZip, extractFile = extractSourceTextFile,
  loadDeltaChain = loadSourceRevisionDeltaChain
}) {
  if (!request || !env || !session) return json(503, { error: "service_unavailable" });
  const url = new URL(request.url);
  const match = url.pathname.match(/^\/api\/v1\/projects\/([a-z0-9][a-z0-9-]{0,62})\/code-changes\/([A-Za-z0-9_-]{8,100})\/apply$/);
  if (!match || url.search || url.hash) return json(404, { error: "not_found" });
  if (request.method !== "POST") return json(405, { error: "method_not_allowed", allow: "POST" });
  if (!["admin", "operator", "reviewer"].includes(session.role)) return json(403, { error: "forbidden" });
  if (request.headers.get("origin") !== env.APP_ORIGIN ||
      request.headers.get("x-csrf-token") !== session.csrf) return json(403, { error: "forbidden" });
  if (env.DEVSTUDIO_API_ENABLED !== "true" || !env.DB || !env.API_RATE_LIMITER ||
      !env.B2_WORKSPACE_KEY_ID || !env.B2_WORKSPACE_APPLICATION_KEY ||
      !env.B2_SOURCE_EXPECTED_BUCKET_ID || !env.B2_SOURCE_EXPECTED_BUCKET_NAME ||
      !env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID || !env.B2_SOURCE_INSPECTION_APPLICATION_KEY ||
      !env.B2_SOURCE_BUNDLE_DERIVED_KEY_B64 || env.SOURCE_VAULT_DECRYPT_CHECK_ENABLED !== "true")
    return json(503, { error: "patch_apply_configuration_unavailable" });
  const limited = await rateLimit(request, session, env);
  if (limited === "limited") return json(429, { error: "rate_limited" });
  if (!limited) return json(503, { error: "service_unavailable" });
  const bounded = await readBoundedText(request, 2048);
  if (!bounded.ok) return json(400, { error: "invalid_request" });
  let body;
  try { body = JSON.parse(bounded.text || "{}"); } catch { return json(400, { error: "invalid_json" }); }
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 0)
    return json(400, { error: "empty_apply_confirmation_required" });

  let baseContainer = null, plaintext = null, patchBytes = null;
  try {
    const change = await env.DB.prepare(
      "SELECT c.change_id,c.project_id,c.base_revision_id,c.patch_object_key,c.patch_sha256,c.status,p.slug " +
      "FROM code_change_requests c INNER JOIN projects p ON p.project_id=c.project_id " +
      "INNER JOIN project_memberships m ON m.project_id=p.project_id " +
      "WHERE c.change_id=? AND p.slug=? AND p.status='active' AND m.user_id=? AND m.role IN ('admin','reviewer') " +
      "AND c.status='approved' LIMIT 1"
    ).bind(match[2], match[1], session.uid).first();
    if (!change) return json(404, { error: "approved_change_not_found" });
    const applied = await env.DB.prepare(
      "SELECT revision_id FROM source_revision_deltas WHERE change_id=? LIMIT 1"
    ).bind(change.change_id).first();
    if (applied) return json(200, { applied: true, already_applied: true, revision_id: applied.revision_id });

    const latest = await env.DB.prepare(
      "SELECT r.revision_id FROM revisions r " +
      "LEFT JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id " +
      "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 " +
      "LEFT JOIN source_vault_registrations s ON s.project_id=r.project_id AND s.revision_id=r.revision_id " +
      "AND s.archive_sha256=r.source_sha256 AND s.manifest_sha256=r.manifest_sha256 " +
      "LEFT JOIN source_revision_deltas d ON d.project_id=r.project_id AND d.revision_id=r.revision_id " +
      "WHERE r.project_id=? AND (v.verification_id IS NOT NULL OR s.registration_id IS NOT NULL OR d.delta_id IS NOT NULL) " +
      "ORDER BY r.created_at DESC,r.rowid DESC LIMIT 1"
    ).bind(change.project_id).first();
    if (!latest || latest.revision_id !== change.base_revision_id)
      return json(409, { error: "patch_base_revision_is_stale", latest_revision_id: latest?.revision_id || null });

    const baseline = await env.DB.prepare(
      "SELECT container_object_key,container_sha256,container_bytes,archive_sha256 FROM source_vault_registrations " +
      "WHERE project_id=? ORDER BY registered_at ASC LIMIT 1"
    ).bind(change.project_id).first();
    if (!baseline) return json(409, { error: "immutable_b2_baseline_not_found" });

    const workspace = await workspaceFactory({
      applicationKeyId: env.B2_WORKSPACE_KEY_ID,
      applicationKey: env.B2_WORKSPACE_APPLICATION_KEY,
      expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_SOURCE_EXPECTED_BUCKET_NAME
    });
    const patchStored = await workspace.readImmutable({
      objectName: change.patch_object_key, expectedSha256: change.patch_sha256,
      maximumBytes: MAX_PATCH_BYTES
    });
    patchBytes = patchStored.bytes;
    if (patchStored.readbackVerified !== true || patchStored.sha256 !== change.patch_sha256)
      return json(503, { error: "approved_patch_readback_failed" });
    const patch = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(patchBytes));
    if (!patch || patch.format !== "palapa-code-patch-v1" || patch.change_id !== change.change_id ||
        patch.base_revision_id !== change.base_revision_id || patch.project_slug !== change.slug ||
        !Array.isArray(patch.files) || patch.files.length < 1 || patch.files.length > 50)
      return json(422, { error: "approved_patch_identity_rejected" });
    const fileRows = await env.DB.prepare(
      "SELECT file_path,operation,before_sha256,after_sha256 FROM code_change_files WHERE change_id=? ORDER BY file_path"
    ).bind(change.change_id).all();
    if (!Array.isArray(fileRows?.results) || fileRows.results.length !== patch.files.length ||
        new Set(patch.files.map(file => file?.path)).size !== patch.files.length)
      return json(422, { error: "approved_patch_manifest_mismatch" });

    const inspector = await inspectorFactory({
      applicationKeyId: env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID,
      applicationKey: env.B2_SOURCE_INSPECTION_APPLICATION_KEY,
      expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_SOURCE_EXPECTED_BUCKET_NAME
    });
    baseContainer = await inspector.readImmutable({
      objectName: baseline.container_object_key, expectedSha256: baseline.container_sha256,
      maximumBytes: MAX_CONTAINER_BYTES
    });
    if (!baseContainer.readbackVerified || baseContainer.storedBytes !== baseline.container_bytes)
      return json(503, { error: "source_baseline_identity_rejected" });
    plaintext = await decrypt({
      containerBytes: baseContainer.bytes,
      derivedKeyBase64: env.B2_SOURCE_BUNDLE_DERIVED_KEY_B64,
      maximumContainerBytes: MAX_CONTAINER_BYTES,
      maximumPlaintextBytes: MAX_PLAINTEXT_BYTES
    });
    const archive = inspectZip(plaintext);
    if (!archive?.ok) return json(422, { error: "source_baseline_archive_rejected" });
    if (await sha256Hex(plaintext) !== baseline.archive_sha256)
      return json(503, { error: "source_baseline_archive_digest_mismatch" });
    const priorPatches = await loadDeltaChain({
      db: env.DB, env, projectId: change.project_id, projectSlug: change.slug,
      revisionId: change.base_revision_id, vault: workspace
    });

    const manifestByPath = new Map(fileRows.results.map(file => [file.file_path, file]));
    for (const file of patch.files) {
      const manifest = manifestByPath.get(file.path);
      if (!manifest || !validPath(file.path) || !["create", "modify", "delete"].includes(file.operation) || manifest.operation !== file.operation)
        return json(422, { error: "approved_patch_file_manifest_mismatch" });
      let baseContent = null;
      try { baseContent = (await extractFile(plaintext, file.path)).content; }
      catch (error) {
        if (error?.message !== "source_file_not_found") throw error;
      }
      const current = applySourceDeltaToFile(baseContent, file.path, priorPatches.map(item => item.patch));
      if (file.operation === "create") {
        if (manifest.before_sha256 !== null || current.exists)
          return json(409, { error: "patch_create_target_already_exists", path: file.path });
      } else {
        if (!current.exists || typeof current.content !== "string" ||
            await sha256Hex(encoder.encode(current.content)) !== manifest.before_sha256)
          return json(409, { error: "patch_base_content_mismatch", path: file.path });
      }
      const afterSha = file.operation === "delete" && file.content === null
        ? null : (typeof file.content === "string" ? await sha256Hex(encoder.encode(file.content)) : undefined);
      if (afterSha === undefined || afterSha !== manifest.after_sha256)
        return json(422, { error: "patch_after_content_digest_mismatch", path: file.path });
    }

    const revisionId = "delta-" + Date.now() + "-" + crypto.randomUUID().replaceAll("-", "");
    const manifest = {
      manifest_version: 1, project_slug: change.slug, revision_id: revisionId,
      target: /android|mobile|group/i.test(change.slug) ? "android-group" : "website",
      base_revision_id: change.base_revision_id, change_id: change.change_id,
      patch_object_key: change.patch_object_key, patch_sha256: change.patch_sha256,
      file_count: patch.files.length, source_kind: "approved_patch_delta"
    };
    const manifestText = JSON.stringify(manifest);
    const manifestBytes = encoder.encode(manifestText);
    const manifestSha = await sha256Hex(manifestBytes);
    const storedManifest = await workspace.putImmutable({
      changeId: "manifest-" + revisionId, bytes: manifestBytes,
      expectedSha256: manifestSha, purpose: "manifest"
    });
    if (!storedManifest?.readbackVerified || storedManifest.sha256 !== manifestSha ||
        !storedManifest.objectName.startsWith("devstudio/workspace/manifests/"))
      return json(503, { error: "patch_revision_manifest_storage_failed" });
    const deltaId = "delta_" + crypto.randomUUID().replaceAll("-", "");
    const results = await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO revisions(revision_id,project_id,source_object_key,manifest_object_key,source_sha256,manifest_sha256,created_by) " +
        "VALUES(?,?,?,?,?,?,?)"
      ).bind(revisionId, change.project_id, change.patch_object_key, storedManifest.objectName,
        change.patch_sha256, manifestSha, session.uid),
      env.DB.prepare(
        "INSERT INTO source_revision_deltas(delta_id,project_id,revision_id,base_revision_id,change_id," +
        "patch_object_key,patch_sha256,manifest_object_key,manifest_sha256,file_count,created_by) " +
        "VALUES(?,?,?,?,?,?,?,?,?,?,?)"
      ).bind(deltaId, change.project_id, revisionId, change.base_revision_id, change.change_id,
        change.patch_object_key, change.patch_sha256, storedManifest.objectName, manifestSha,
        patch.files.length, session.uid)
    ]);
    if (!Array.isArray(results) || results.length !== 2 || results.some(result => result?.success === false))
      return json(503, { error: "patch_revision_registration_failed" });
    return json(201, { applied: true, revision: {
      revision_id: revisionId, base_revision_id: change.base_revision_id,
      source_sha256: change.patch_sha256, manifest_sha256: manifestSha,
      source_validated: true, build_eligible: false, file_count: patch.files.length
    }});
  } catch (error) {
    const code = typeof error?.message === "string" &&
      /^(?:b2_workspace|b2_inspector|dvb2|source_file|source_delta)_[a-z0-9_]+$/.test(error.message)
      ? error.message : "approved_patch_apply_failed";
    console.error("[DevStudio approved patch apply]", JSON.stringify({ errorCode: code }));
    return json(503, { error: code });
  } finally {
    patchBytes?.fill(0);
    plaintext?.fill(0);
    baseContainer?.bytes?.fill(0);
  }
}
