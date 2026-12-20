import { createB2SourceVaultInspector } from "./b2-source-vault-inspector.js";
import { decryptDvb2SourceBundle } from "./dvb2-source-decrypt.js";
import { inspectSourceZip } from "./source-zip-safety.js";
import { sha256Hex } from "./source-intake-contract.js";
import { loadSourceRevisionDeltaChain, applySourceDeltasToPaths } from "./source-revision-delta.js";

const PATH = "/api/v1/admin/source-vault/tree";
const MAX_CONTAINER_BYTES = 50 * 1024 * 1024;
const MAX_PLAINTEXT_BYTES = 250 * 1024 * 1024;
const MAX_RETURNED_PATHS = 1000;

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer"
    }
  });
}

function listSafeZipPaths(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const min = Math.max(0, bytes.byteLength - 22 - 0xffff);
  let eocd = -1;
  for (let offset = bytes.byteLength - 22; offset >= min; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50 &&
        offset + 22 + view.getUint16(offset + 20, true) === bytes.byteLength) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new Error("source_tree_zip_eocd_missing");
  const count = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (!count || count > MAX_RETURNED_PATHS || centralOffset + centralSize !== eocd)
    throw new Error("source_tree_zip_bounds_rejected");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const paths = [];
  let cursor = centralOffset;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > eocd || view.getUint32(cursor, true) !== 0x02014b50)
      throw new Error("source_tree_zip_directory_invalid");
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const end = cursor + 46 + nameLength + extraLength + commentLength;
    if (!nameLength || end > eocd) throw new Error("source_tree_zip_record_invalid");
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    if (!name || name.length > 512 || name.startsWith("/") || name.includes("\\") ||
        (name.endsWith("/") ? name.slice(0, -1) : name).split("/").some(part => part === ".." || part === "." || part === ""))
      throw new Error("source_tree_path_rejected");
    paths.push(name);
    cursor = end;
  }
  if (cursor !== centralOffset + centralSize) throw new Error("source_tree_zip_size_mismatch");
  return paths;
}

/** Admin and dedicated read-only tester path metadata view. */
export async function handleB2SourceTree({ request, env, session,
  inspectorFactory = createB2SourceVaultInspector, decrypt = decryptDvb2SourceBundle,
  inspectZip = inspectSourceZip, loadDeltaChain = loadSourceRevisionDeltaChain }) {
  if (!request || !env || !session) return json(503, { error: "service_unavailable" });
  if (request.method !== "GET") return json(405, { error: "method_not_allowed", allow: "GET" });
  const url = new URL(request.url);
  const allowedKeys = ["project_slug", "revision_id"];
  if (url.pathname !== PATH || url.hash ||
      [...url.searchParams.keys()].some(key => !allowedKeys.includes(key)) ||
      url.searchParams.getAll("project_slug").length > 1 ||
      url.searchParams.getAll("revision_id").length > 1) return json(404, { error: "not_found" });
  if (!["admin", "operator", "reviewer", "tester_readonly"].includes(session.role)) return json(403, { error: "forbidden" });
  if (session.role === "tester_readonly" && (url.searchParams.has("project_slug") || url.searchParams.has("revision_id")))
    return json(403, { error: "forbidden" });
  const projectSlug = url.searchParams.get("project_slug");
  const revisionId = url.searchParams.get("revision_id");
  if (Boolean(projectSlug) !== Boolean(revisionId) ||
      (projectSlug && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(projectSlug)) ||
      (revisionId && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(revisionId)))
    return json(400, { error: "invalid_revision_selector" });
  const sourceObjectName = env.B2_SOURCE_BUNDLE_OBJECT_NAME;
  const sourceSha256 = env.B2_SOURCE_BUNDLE_SHA256;
  const sourceBytes = Number(env.B2_SOURCE_BUNDLE_BYTES);
  if (!/^devstudio\/source\/[A-Za-z0-9._/-]+$/.test(sourceObjectName || "") ||
      !/^[a-f0-9]{64}$/.test(sourceSha256 || "") || !Number.isSafeInteger(sourceBytes) || sourceBytes <= 0 ||
      env.SOURCE_VAULT_DECRYPT_CHECK_ENABLED !== "true" ||
      !env.B2_SOURCE_BUNDLE_DERIVED_KEY_B64 ||
      !env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID ||
      !env.B2_SOURCE_INSPECTION_APPLICATION_KEY ||
      !env.B2_SOURCE_EXPECTED_BUCKET_ID || !env.B2_SOURCE_EXPECTED_BUCKET_NAME ||
      typeof env.API_RATE_LIMITER?.limit !== "function")
    return json(503, { error: "source_tree_configuration_unavailable" });
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return json(503, { error: "service_unavailable" });
  let stored = null, plaintext = null;
  try {
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "source-tree:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "source-tree:ip:" + ip })
    ]);
    if (uidLimit?.success === false || ipLimit?.success === false) return json(429, { error: "rate_limited" });
    if (!uidLimit?.success || !ipLimit?.success) return json(503, { error: "service_unavailable" });

    let project = null, baseline = null, deltaChain = [];
    if (revisionId) {
      if (!env.DB) return json(503, { error: "source_revision_database_unavailable" });
      project = await env.DB.prepare(
        "SELECT p.project_id,p.slug FROM projects p INNER JOIN project_memberships m ON m.project_id=p.project_id " +
        "INNER JOIN revisions r ON r.project_id=p.project_id " +
        "LEFT JOIN source_vault_registrations s ON s.project_id=r.project_id AND s.revision_id=r.revision_id " +
        "AND s.archive_sha256=r.source_sha256 AND s.manifest_sha256=r.manifest_sha256 " +
        "LEFT JOIN source_revision_deltas d ON d.project_id=r.project_id AND d.revision_id=r.revision_id " +
        "AND d.patch_sha256=r.source_sha256 AND d.manifest_sha256=r.manifest_sha256 " +
        "WHERE p.slug=? AND p.status='active' AND m.user_id=? AND r.revision_id=? " +
        "AND (s.registration_id IS NOT NULL OR d.delta_id IS NOT NULL) LIMIT 1"
      ).bind(projectSlug, session.uid, revisionId).first();
      if (!project) return json(404, { error: "source_revision_not_found" });
      baseline = await env.DB.prepare(
        "SELECT container_object_key,container_sha256,container_bytes,archive_sha256 FROM source_vault_registrations " +
        "WHERE project_id=? ORDER BY registered_at ASC LIMIT 1"
      ).bind(project.project_id).first();
      if (!baseline) return json(404, { error: "source_revision_baseline_not_found" });
      deltaChain = await loadDeltaChain({
        db: env.DB, env, projectId: project.project_id, projectSlug: project.slug, revisionId
      });
    }

    const inspector = await inspectorFactory({
      applicationKeyId: env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID,
      applicationKey: env.B2_SOURCE_INSPECTION_APPLICATION_KEY,
      expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_SOURCE_EXPECTED_BUCKET_NAME
    });
    stored = await inspector.readImmutable({
      objectName: baseline?.container_object_key || sourceObjectName,
      expectedSha256: baseline?.container_sha256 || sourceSha256,
      maximumBytes: MAX_CONTAINER_BYTES
    });
    if (!stored.readbackVerified ||
        stored.sha256 !== (baseline?.container_sha256 || sourceSha256) ||
        stored.storedBytes !== (baseline?.container_bytes || sourceBytes))
      return json(503, { error: "source_bundle_identity_rejected" });
    plaintext = await decrypt({
      containerBytes: stored.bytes, derivedKeyBase64: env.B2_SOURCE_BUNDLE_DERIVED_KEY_B64,
      maximumContainerBytes: MAX_CONTAINER_BYTES, maximumPlaintextBytes: MAX_PLAINTEXT_BYTES
    });
    const checked = inspectZip(plaintext);
    if (!checked?.ok) return json(422, { error: "source_archive_rejected" });
    if (revisionId && await sha256Hex(plaintext) !== baseline.archive_sha256)
      return json(503, { error: "source_baseline_archive_digest_mismatch" });
    let paths = listSafeZipPaths(plaintext);
    if (revisionId) paths = applySourceDeltasToPaths(paths, deltaChain.map(item => item.patch));
    if (paths.length > MAX_RETURNED_PATHS) return json(413, { error: "source_tree_path_limit" });
    return json(200, {
      connected: true, readOnly: true, sourceOfTruth: "backblaze-b2",
      objectName: baseline?.container_object_key || sourceObjectName,
      containerSha256: baseline?.container_sha256 || sourceSha256,
      archiveEntries: paths.length, paths, sourceContentsReturned: false,
      revisionId: revisionId || null, appliedDeltas: deltaChain.length
    });
  } catch (error) {
    const code = typeof error?.message === "string" &&
      /^(?:source_tree|source_delta|b2_workspace|dvb2)_[a-z0-9_]+$/.test(error.message)
      ? error.message : "source_tree_read_failed";
    console.error("[DevStudio source tree diagnostic]", JSON.stringify({ errorCode: code }));
    return json(503, { error: code });
  } finally {
    plaintext?.fill(0);
    stored?.bytes?.fill(0);
  }
}
