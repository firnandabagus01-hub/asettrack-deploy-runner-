import { createB2SourceVaultInspector } from "./b2-source-vault-inspector.js";
import { decryptDvb2SourceBundle } from "./dvb2-source-decrypt.js";
import { inspectSourceZip } from "./source-zip-safety.js";
import { sha256Hex } from "./source-intake-contract.js";
import { analyzeJsxSource } from "./jsx-source-reader.js";
import { loadSourceRevisionDeltaChain, applySourceDeltaToFile } from "./source-revision-delta.js";

const PATH = "/api/v1/admin/source-vault/file";
const MAX_CONTAINER_BYTES = 50 * 1024 * 1024;
const MAX_PLAINTEXT_BYTES = 250 * 1024 * 1024;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_COMPRESSED_BYTES = 512 * 1024;
const ALLOWED_EXTENSIONS = /\.(?:kt|kts|java|xml|gradle|pro|md|txt|js|jsx|ts|tsx|css|html|json|mjs|cjs|toml|yml|yaml|svg)$/i;
const DENIED_NAME = /(?:^|\/)(?:\.git|\.wrangler|node_modules|_BACKUP[^/]*|_DROPBOX_UPLOAD|backups?)(?:\/|$)|(?:^|\/)(?:\.env[^/]*|local\.properties|google-services\.json|credentials\.json|service-account\.json|firebase-adminsdk\.json|keystore\.properties|gradle\.properties|[^/]+\.(?:bak|backup|old|orig)(?:\.[^/]*)?)$/i;

function json(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'"
  }});
}
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
async function inflateRaw(bytes, expectedSize) {
  if (typeof DecompressionStream !== "function") throw new Error("source_file_decompression_unavailable");
  let stream;
  try { stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")); }
  catch { throw new Error("source_file_compression_unsupported"); }
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_FILE_BYTES || total > expectedSize) {
        await reader.cancel();
        throw new Error("source_file_expansion_limit");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock?.(); }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; }
  return output;
}
function locateZipEntry(bytes, wantedPath) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const min = Math.max(0, bytes.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= min; i--) {
    if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === bytes.length) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("source_file_zip_directory_missing");
  const count = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (centralOffset + centralSize !== eocd || count > 5000) throw new Error("source_file_zip_bounds_rejected");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let cursor = centralOffset;
  let found = null;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > eocd || view.getUint32(cursor, true) !== 0x02014b50) throw new Error("source_file_zip_directory_invalid");
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const crc = view.getUint32(cursor + 16, true);
    const compressed = view.getUint32(cursor + 20, true);
    const uncompressed = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const end = cursor + 46 + nameLength + extraLength + commentLength;
    if (!nameLength || end > eocd) throw new Error("source_file_zip_record_invalid");
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    if (name === wantedPath) {
      if ((flags & 0x0001) || (flags & 0x0040) || (method !== 0 && method !== 8)) throw new Error("source_file_entry_unsupported");
      if (uncompressed > MAX_FILE_BYTES || compressed > MAX_COMPRESSED_BYTES || localOffset + 30 > centralOffset)
        throw new Error("source_file_size_limit");
      if (view.getUint32(localOffset, true) !== 0x04034b50) throw new Error("source_file_local_header_invalid");
      const localFlags = view.getUint16(localOffset + 6, true);
      const localMethod = view.getUint16(localOffset + 8, true);
      const localNameLength = view.getUint16(localOffset + 26, true);
      const localExtraLength = view.getUint16(localOffset + 28, true);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const dataEnd = dataStart + compressed;
      const localName = decoder.decode(bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength));
      if (localFlags !== flags || localMethod !== method || localName !== name || dataEnd > centralOffset)
        throw new Error("source_file_local_central_mismatch");
      found = { method, crc, compressed, uncompressed, data: bytes.subarray(dataStart, dataEnd) };
      break;
    }
    cursor = end;
  }
  if (!found) throw new Error("source_file_not_found");
  return found;
}

export async function extractSourceTextFile(bytes, requestedPath) {
  const entry = locateZipEntry(bytes, requestedPath);
  const extracted = entry.method === 0 ? new Uint8Array(entry.data) : await inflateRaw(entry.data, entry.uncompressed);
  try {
    if (extracted.byteLength !== entry.uncompressed || crc32(extracted) !== entry.crc)
      throw new Error("source_file_integrity_failed");
    const content = new TextDecoder("utf-8", { fatal: true }).decode(extracted);
    if (content.includes("\u0000")) throw new Error("source_file_not_text");
    return { content, bytes: extracted.byteLength };
  } finally { extracted.fill(0); }
}

/** Admin/reviewer extraction plus baseline-only access for the dedicated read-only tester. */
export async function handleB2SourceFile({ request, env, session,
  inspectorFactory = createB2SourceVaultInspector, decrypt = decryptDvb2SourceBundle,
  inspectZip = inspectSourceZip, loadDeltaChain = loadSourceRevisionDeltaChain }) {
  if (!request || !env || !session) return json(503, { error: "service_unavailable" });
  if (request.method !== "GET") return json(405, { error: "method_not_allowed", allow: "GET" });
  const url = new URL(request.url);
  const allowedKeys = ["path", "project_slug", "revision_id"];
  if (url.pathname !== PATH || url.hash ||
      [...url.searchParams.keys()].some(key => !allowedKeys.includes(key)) ||
      url.searchParams.getAll("path").length !== 1 ||
      url.searchParams.getAll("project_slug").length > 1 ||
      url.searchParams.getAll("revision_id").length > 1)
    return json(400, { error: "invalid_file_request" });
  if (!["admin", "operator", "reviewer", "tester_readonly"].includes(session.role)) return json(403, { error: "forbidden" });
  const requestedPath = url.searchParams.get("path");
  const projectSlug = url.searchParams.get("project_slug");
  const revisionId = url.searchParams.get("revision_id");
  if ((session.role === "tester_readonly" && (projectSlug || revisionId)) ||
      (["reviewer", "operator"].includes(session.role) && !revisionId) ||
      Boolean(projectSlug) !== Boolean(revisionId) ||
      (projectSlug && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(projectSlug)) ||
      (revisionId && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(revisionId)))
    return json(400, { error: "invalid_revision_selector" });
  if (typeof requestedPath !== "string" || requestedPath.length > 512 ||
      requestedPath.startsWith("/") || requestedPath.includes("\\") ||
      requestedPath.split("/").some(part => !part || part === "." || part === "..") ||
      DENIED_NAME.test(requestedPath) || !ALLOWED_EXTENSIONS.test(requestedPath))
    return json(403, { error: "source_file_type_or_path_blocked" });
  const sourceObjectName = env.B2_SOURCE_BUNDLE_OBJECT_NAME;
  const sourceSha256 = env.B2_SOURCE_BUNDLE_SHA256;
  const sourceBytes = Number(env.B2_SOURCE_BUNDLE_BYTES);
  if (!/^devstudio\/source\/[A-Za-z0-9._/-]+$/.test(sourceObjectName || "") ||
      !/^[a-f0-9]{64}$/.test(sourceSha256 || "") || !Number.isSafeInteger(sourceBytes) || sourceBytes <= 0 ||
      env.SOURCE_VAULT_DECRYPT_CHECK_ENABLED !== "true" || !env.B2_SOURCE_BUNDLE_DERIVED_KEY_B64 ||
      !env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID || !env.B2_SOURCE_INSPECTION_APPLICATION_KEY ||
      !env.B2_SOURCE_EXPECTED_BUCKET_ID || !env.B2_SOURCE_EXPECTED_BUCKET_NAME ||
      typeof env.API_RATE_LIMITER?.limit !== "function")
    return json(503, { error: "source_file_configuration_unavailable" });
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return json(503, { error: "service_unavailable" });
  let stored = null, plaintext = null;
  let diagnosticStage = "rate_limit";
  try {
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "source-file:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "source-file:ip:" + ip })
    ]);
    if (uidLimit?.success === false || ipLimit?.success === false) return json(429, { error: "rate_limited" });
    if (!uidLimit?.success || !ipLimit?.success) return json(503, { error: "service_unavailable" });

    let project = null, baseline = null, deltaChain = [];
    diagnosticStage = "revision_lookup";
    if (revisionId) {
      if (!env.DB) return json(503, { error: "source_revision_database_unavailable" });
      project = await env.DB.prepare(
        "SELECT p.project_id,p.slug FROM projects p INNER JOIN project_memberships m ON m.project_id=p.project_id " +
        "INNER JOIN revisions r ON r.project_id=p.project_id " +
        "LEFT JOIN source_vault_registrations s ON s.project_id=r.project_id AND s.revision_id=r.revision_id " +
        "AND s.archive_sha256=r.source_sha256 AND s.manifest_sha256=r.manifest_sha256 " +
        "LEFT JOIN source_revision_deltas d ON d.project_id=r.project_id AND d.revision_id=r.revision_id " +
        "AND d.patch_sha256=r.source_sha256 AND d.manifest_sha256=r.manifest_sha256 " +
        "WHERE p.slug=? AND p.status='active' AND m.user_id=? AND m.role IN ('admin','reviewer','operator') " +
        "AND r.revision_id=? AND (s.registration_id IS NOT NULL OR d.delta_id IS NOT NULL) LIMIT 1"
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

    diagnosticStage = "b2_inspector_init";
    const inspector = await inspectorFactory({
      applicationKeyId: env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID,
      applicationKey: env.B2_SOURCE_INSPECTION_APPLICATION_KEY,
      expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_SOURCE_EXPECTED_BUCKET_NAME
    });
    diagnosticStage = "b2_object_read";
    stored = await inspector.readImmutable({
      objectName: baseline?.container_object_key || sourceObjectName,
      expectedSha256: baseline?.container_sha256 || sourceSha256,
      maximumBytes: MAX_CONTAINER_BYTES
    });
    if (!stored.readbackVerified ||
        stored.sha256 !== (baseline?.container_sha256 || sourceSha256) ||
        stored.storedBytes !== (baseline?.container_bytes || sourceBytes))
      return json(503, { error: "source_bundle_identity_rejected" });
    diagnosticStage = "decrypt";
    plaintext = await decrypt({
      containerBytes: stored.bytes, derivedKeyBase64: env.B2_SOURCE_BUNDLE_DERIVED_KEY_B64,
      maximumContainerBytes: MAX_CONTAINER_BYTES, maximumPlaintextBytes: MAX_PLAINTEXT_BYTES
    });
    diagnosticStage = "archive_inspection";
    const checked = inspectZip(plaintext);
    if (!checked?.ok) return json(422, { error: "source_archive_rejected" });
    if (revisionId && await sha256Hex(plaintext) !== baseline.archive_sha256)
      return json(503, { error: "source_baseline_archive_digest_mismatch" });
    let baseContent = null;
    diagnosticStage = "file_extract";
    try { baseContent = (await extractSourceTextFile(plaintext, requestedPath)).content; }
    catch (error) {
      if (error?.message !== "source_file_not_found") throw error;
    }
    diagnosticStage = "delta_overlay";
    const overlay = applySourceDeltaToFile(baseContent, requestedPath, deltaChain.map(item => item.patch));
    if (!overlay.exists) return json(404, { error: "source_file_not_found" });
    const bytes = new TextEncoder().encode(overlay.content).byteLength;
    if (bytes > MAX_FILE_BYTES) return json(413, { error: "source_file_size_limit" });
    const jsxAnalysis = /\.(?:jsx|tsx)$/i.test(requestedPath)
      ? analyzeJsxSource(overlay.content, { filePath: requestedPath }) : null;
    return json(200, { path: requestedPath, content: overlay.content, bytes,
      sourceOfTruth: "backblaze-b2", readOnly: true, revisionId: revisionId || null,
      containerSha256: baseline?.container_sha256 || sourceSha256,
      appliedDeltas: deltaChain.length, jsxAnalysis });
  } catch (error) {
    const recognizedCode = typeof error?.message === "string" &&
      /^(?:source_file|source_delta|b2_workspace|b2_inspector|dvb2)_[a-z0-9_]+$/.test(error.message)
      ? error.message : null;
    // During the immutable B2 read, expose only a coarse transport class.
    // Never log provider response bodies, headers, URLs, or exception messages.
    const readFailureClass = error?.name === "AbortError" || error?.name === "TimeoutError"
      ? "timeout" : error?.name === "TypeError" ? "transport" : "unexpected";
    const code = recognizedCode || (diagnosticStage === "b2_object_read"
      ? "b2_inspector_read_" + readFailureClass
      : "source_file_read_failed_" + diagnosticStage);
    console.error("[DevStudio source file diagnostic]", JSON.stringify({ errorCode: code }));
    if (code === "source_file_integrity_failed") return json(422, { error: code });
    if (code === "source_file_not_text") return json(415, { error: code });
    return json(503, { error: code });
  } finally {
    plaintext?.fill(0);
    stored?.bytes?.fill(0);
  }
}
