import { readBoundedText } from "./bounded-request-body.js";
import { createB2WorkspaceVault } from "./b2-workspace-vault.js";

const PREFIX = "/api/v1/projects/";
const MAX_PATCH_BYTES = 480 * 1024;
const MAX_FILES = 50;
const EXT = /\.(?:kt|kts|java|xml|gradle|pro|md|txt|js|jsx|ts|tsx|css|html|json|mjs|cjs|toml|yml|yaml|svg)$/i;
const DENIED = /(?:^|\/)(?:\.git|\.wrangler|node_modules|backups?|_BACKUP[^/]*|_DROPBOX_UPLOAD)(?:\/|$)|(?:^|\/)(?:\.env[^/]*|local\.properties|google-services\.json|credentials\.json|service-account\.json|firebase-adminsdk\.json|keystore\.properties|gradle\.properties|[^/]+\.(?:bak|backup|old|orig)(?:\.[^/]*)?)$/i;
const HEX = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();

function json(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer"
  }});
}
async function sha256(value) {
  const bytes = value instanceof Uint8Array ? value : encoder.encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}
function validPath(path) {
  return typeof path === "string" && path.length <= 512 && !path.startsWith("/") &&
    !path.includes("\\") && !path.split("/").some(p => !p || p === "." || p === "..") &&
    (path.startsWith("ANDROID/04_PRODUCTION_WORK/") || path.startsWith("WEBSITE/02_WORKING/")) &&
    EXT.test(path) && !DENIED.test(path);
}
function parseChangeId(value) {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{8,100}$/.test(value);
}
async function rateLimit(request, session, env, scope) {
  if (typeof env.API_RATE_LIMITER?.limit !== "function") return false;
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return false;
  const [uid, address] = await Promise.all([
    env.API_RATE_LIMITER.limit({ key: scope + ":uid:" + session.uid }),
    env.API_RATE_LIMITER.limit({ key: scope + ":ip:" + ip })
  ]);
  if (uid?.success === false || address?.success === false) return "limited";
  return uid?.success === true && address?.success === true;
}
function authorizedMutation(request, env, session) {
  return request.headers.get("origin") === env.APP_ORIGIN &&
    request.headers.get("x-csrf-token") === session.csrf;
}
async function handleSubmit({ request, env, session, slug, vaultFactory = createB2WorkspaceVault }) {
  if (!["admin", "operator"].includes(session.role)) return json(403, { error: "forbidden" });
  if (!authorizedMutation(request, env, session)) return json(403, { error: "forbidden" });
  const missing = [];
  if (env.DEVSTUDIO_PATCH_REVIEW_API_ENABLED !== "true") missing.push("DEVSTUDIO_PATCH_REVIEW_API_ENABLED");
  if (!env.DB) missing.push("D1 binding DB");
  if (!env.B2_WORKSPACE_KEY_ID) missing.push("B2_WORKSPACE_KEY_ID secret");
  if (!env.B2_WORKSPACE_APPLICATION_KEY) missing.push("B2_WORKSPACE_APPLICATION_KEY secret");
  if (!env.B2_SOURCE_EXPECTED_BUCKET_ID) missing.push("B2_SOURCE_EXPECTED_BUCKET_ID");
  if (!env.API_RATE_LIMITER) missing.push("API_RATE_LIMITER binding");
  if (missing.length) return json(503, { error: "workspace_configuration_unavailable", missing });
  const limited = await rateLimit(request, session, env, "code-change-submit");
  if (limited === "limited") return json(429, { error: "rate_limited" });
  if (!limited) return json(503, { error: "service_unavailable" });
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json"))
    return json(415, { error: "invalid_content_type" });
  const bounded = await readBoundedText(request, MAX_PATCH_BYTES);
  if (!bounded.ok) return json(bounded.reason === "too_large" ? 413 : 400,
    { error: bounded.reason === "too_large" ? "patch_too_large" : "invalid_request" });
  let body;
  try { body = JSON.parse(bounded.text); } catch { return json(400, { error: "invalid_json" }); }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).sort().join(",") !== "base_revision_id,files" ||
      typeof body.base_revision_id !== "string" || body.base_revision_id.length > 128 ||
      !Array.isArray(body.files) || body.files.length < 1 || body.files.length > MAX_FILES)
    return json(400, { error: "invalid_patch_manifest" });

  const project = await env.DB.prepare(
    "SELECT p.project_id, m.role FROM projects p INNER JOIN project_memberships m ON m.project_id=p.project_id " +
    "WHERE p.slug=? AND p.status='active' AND m.user_id=? AND m.role IN ('operator','admin','reviewer') LIMIT 1"
  ).bind(slug, session.uid).first();
  if (!project) return json(404, { error: "project_not_found" });
  const revision = await env.DB.prepare(
    "SELECT r.revision_id FROM revisions r " +
    "LEFT JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id " +
    "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 " +
    "LEFT JOIN source_vault_registrations s ON s.project_id=r.project_id AND s.revision_id=r.revision_id " +
    "AND s.archive_sha256=r.source_sha256 AND s.manifest_sha256=r.manifest_sha256 " +
    "LEFT JOIN source_revision_deltas d ON d.project_id=r.project_id AND d.revision_id=r.revision_id " +
    "AND d.patch_sha256=r.source_sha256 AND d.manifest_sha256=r.manifest_sha256 " +
    "WHERE r.project_id=? AND r.revision_id=? AND (v.verification_id IS NOT NULL OR s.registration_id IS NOT NULL OR d.delta_id IS NOT NULL) LIMIT 1"
  ).bind(project.project_id, body.base_revision_id).first();
  if (!revision) return json(409, { error: "base_revision_not_verified" });

  const seen = new Set();
  const manifest = [];
  const patchFiles = [];
  let total = 0;
  for (const file of body.files) {
    if (!file || typeof file !== "object" || Array.isArray(file) ||
        !validPath(file.path) || seen.has(file.path) ||
        !["create", "modify", "delete"].includes(file.operation))
      return json(400, { error: "invalid_patch_file" });
    seen.add(file.path);
    if (file.operation === "create" && file.before_sha256 !== null) return json(400, { error: "invalid_before_digest" });
    if (file.operation !== "create" && !HEX.test(file.before_sha256 || "")) return json(400, { error: "invalid_before_digest" });
    let content = null, after = null;
    if (file.operation !== "delete") {
      if (typeof file.content !== "string" || file.content.includes("\u0000")) return json(400, { error: "invalid_file_content" });
      const bytes = encoder.encode(file.content);
      total += bytes.byteLength;
      if (total > MAX_PATCH_BYTES) return json(413, { error: "patch_too_large" });
      after = await sha256(bytes);
      content = file.content;
    } else if (file.content !== null) return json(400, { error: "delete_content_must_be_null" });
    manifest.push({ path: file.path, operation: file.operation, before_sha256: file.before_sha256, after_sha256: after });
    patchFiles.push({ path: file.path, operation: file.operation, content });
  }
  const changeId = "chg_" + crypto.randomUUID().replaceAll("-", "");
  const patch = { format: "palapa-code-patch-v1", change_id: changeId,
    project_slug: slug, base_revision_id: body.base_revision_id, files: patchFiles };
  const patchText = JSON.stringify(patch);
  const patchSha = await sha256(patchText);
  const diffText = JSON.stringify(manifest);
  const diffSha = await sha256(diffText);

  // A repeated Save/Submit with the same project, base revision, author and
  // content manifest must reuse the existing active change, not create a new
  // immutable B2 object and review-queue entry.
  const existing = await env.DB.prepare(
    "SELECT change_id,status,patch_sha256,diff_sha256 FROM code_change_requests " +
    "WHERE project_id=? AND base_revision_id=? AND requested_by=? AND diff_sha256=? " +
    "AND status IN ('draft','submitted') ORDER BY created_at ASC,change_id ASC LIMIT 1"
  ).bind(project.project_id, body.base_revision_id, session.uid, diffSha).first();
  if (existing) return json(200, { change: {
    change_id: existing.change_id, base_revision_id: body.base_revision_id,
    status: existing.status, patch_sha256: existing.patch_sha256,
    diff_sha256: existing.diff_sha256, file_count: manifest.length,
    readback_verified: true
  }, idempotent: true, duplicate_prevented: true });

  try {
    const vault = await vaultFactory({
      applicationKeyId: env.B2_WORKSPACE_KEY_ID,
      applicationKey: env.B2_WORKSPACE_APPLICATION_KEY,
      expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
      expectedBucketName: "palapa-devstudio-vault"
    });
    const stored = await vault.putImmutable({
      changeId, bytes: encoder.encode(patchText), expectedSha256: patchSha
    });
    if (stored?.readbackVerified !== true || stored.sha256 !== patchSha ||
        stored.objectName !== "devstudio/workspace/patches/" + stored.objectName.split("/").at(-1))
      return json(503, { error: "patch_storage_verification_failed" });

    const statements = [
      env.DB.prepare(
        "INSERT INTO code_change_requests (change_id,project_id,base_revision_id,patch_object_key,patch_sha256,diff_sha256,status,requested_by) " +
        "VALUES (?,?,?,?,?,?,'draft',?)"
      ).bind(changeId, project.project_id, body.base_revision_id, stored.objectName, patchSha, diffSha, session.uid),
      ...manifest.map(file => env.DB.prepare(
        "INSERT INTO code_change_files (change_id,file_path,operation,before_sha256,after_sha256) VALUES (?,?,?,?,?)"
      ).bind(changeId, file.path, file.operation, file.before_sha256, file.after_sha256)),
    ];
    await env.DB.batch(statements);
    return json(201, { change: { change_id: changeId, base_revision_id: body.base_revision_id,
      status: "draft", patch_sha256: patchSha, diff_sha256: diffSha, file_count: manifest.length,
      stored_bytes: stored.storedBytes, readback_verified: true } });
  } catch (error) {
    // The partial unique index is the final concurrency guard. If two
    // identical submissions race past the preflight lookup, return the
    // winner's existing request instead of surfacing a false failure.
    try {
      const duplicate = await env.DB.prepare(
        "SELECT change_id,status,patch_sha256,diff_sha256 FROM code_change_requests " +
        "WHERE project_id=? AND base_revision_id=? AND requested_by=? AND diff_sha256=? " +
        "AND status IN ('draft','submitted') ORDER BY created_at ASC,change_id ASC LIMIT 1"
      ).bind(project.project_id, body.base_revision_id, session.uid, diffSha).first();
      if (duplicate) return json(200, { change: {
        change_id: duplicate.change_id, base_revision_id: body.base_revision_id,
        status: duplicate.status, patch_sha256: duplicate.patch_sha256,
        diff_sha256: duplicate.diff_sha256, file_count: manifest.length,
        readback_verified: true
      }, idempotent: true, duplicate_prevented: true });
    } catch { /* Preserve the original failure if reconciliation is unavailable. */ }
    const code = typeof error?.message === "string" && /^b2_workspace_[a-z0-9_]+$/.test(error.message)
      ? error.message : "code_change_storage_or_metadata_failed";
    console.error("[DevStudio code change]", JSON.stringify({ stage: "submit", errorCode: code }));
    return json(503, { error: code });
  }
}
async function handleReview({ request, env, session, slug, changeId }) {
  // Technicians use the normal operator session, while project membership
  // grants the separate reviewer capability for patch review.
  if (!["admin", "reviewer", "operator"].includes(session.role)) return json(403, { error: "forbidden" });
  // Managed technician accounts carry explicit capabilities in their signed,
  // D1-revalidated session. Do not rely on the legacy role label alone.
  const hasReviewCapability = Array.isArray(session.permissions)
    ? session.permissions.includes("patches.review")
    : ["admin", "reviewer"].includes(session.role);
  if (!hasReviewCapability) return json(403, { error: "forbidden" });
  const configuredOwnerEmail = String(env.DEVSTUDIO_OWNER_EMAIL || "").trim().toLowerCase();
  const isConfiguredOwner = session.role === "admin" && !!configuredOwnerEmail &&
    String(session.email || "").trim().toLowerCase() === configuredOwnerEmail;
  if (!authorizedMutation(request, env, session)) return json(403, { error: "forbidden" });
  if (env.DEVSTUDIO_PATCH_REVIEW_API_ENABLED !== "true" || !env.DB || !env.API_RATE_LIMITER)
    return json(503, { error: "service_unavailable" });
  const limited = await rateLimit(request, session, env, "code-change-review");
  if (limited === "limited") return json(429, { error: "rate_limited" });
  if (!limited) return json(503, { error: "service_unavailable" });
  const bounded = await readBoundedText(request, 4096);
  if (!bounded.ok) return json(400, { error: "invalid_request" });
  let body;
  try { body = JSON.parse(bounded.text); } catch { return json(400, { error: "invalid_json" }); }
  if (!body || !["approved", "rejected"].includes(body.decision) ||
      typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.length > 1000)
    return json(400, { error: "invalid_review_decision" });
  // Resolve the change independently from reviewer membership. The previous
  // INNER JOIN + status predicate collapsed missing, wrong-project, and
  // not-submitted states into submitted_change_not_found. It also hid a valid
  // change from the configured owner when the owner's membership role differed.
  const row = await env.DB.prepare(
    "SELECT c.change_id,c.project_id,c.requested_by,c.status,m.role AS membership_role " +
    "FROM code_change_requests c INNER JOIN projects p ON p.project_id=c.project_id " +
    "LEFT JOIN project_memberships m ON m.project_id=p.project_id AND m.user_id=? " +
    "WHERE c.change_id=? AND p.slug=? AND p.status='active' LIMIT 1"
  ).bind(session.uid, changeId, slug).first();
  if (!row) return json(404, { error: "change_not_found_for_project" });
  if (row.status !== "submitted")
    return json(409, { error: "change_not_submitted", status: row.status || "unknown" });
  const memberRole = row.membership_role || null;
  const ownerAccess = isConfiguredOwner;
  const memberCanReview = memberRole === "reviewer" || memberRole === "admin" ||
    (memberRole === "operator" && session.role === "operator" && hasReviewCapability);
  if (!ownerAccess && !memberCanReview) return json(403, { error: "review_access_denied" });
  if (row.requested_by === session.uid && !isConfiguredOwner)
    return json(403, { error: "independent_review_required" });
  // D1's original table CHECK requires reviewed_by <> requested_by. For the
  // verified owner reviewing their own patch, persist a reserved marker in that
  // legacy column and the real authenticated UID in owner_reviewed_by.
  // All other reviewers continue to store their UID in reviewed_by.
  const ownerSelfReview = isConfiguredOwner && row.requested_by === session.uid;
  const result = await env.DB.prepare(
    "UPDATE code_change_requests SET status=?,reviewed_by=?,owner_reviewed_by=?,review_reason=?,reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
    "WHERE change_id=? AND status='submitted' AND (requested_by<>? OR ?=1)"
  ).bind(body.decision, ownerSelfReview ? '__devstudio_configured_owner__' : session.uid,
    ownerSelfReview ? session.uid : null, body.reason.trim(), changeId, session.uid,
    isConfiguredOwner ? 1 : 0).run();
  if (Number(result?.meta?.changes ?? 0) !== 1) return json(409, { error: "review_state_changed" });
  return json(200, { change: { change_id: changeId, status: body.decision, reviewed_by: session.uid } });
}

async function handleReadPatch({ request, env, session, slug, changeId, vaultFactory = createB2WorkspaceVault }) {
  if (!["admin", "operator", "reviewer"].includes(session.role)) return json(403, { error: "forbidden" });
  if ((env.DEVSTUDIO_WORKSPACE_READ_API_ENABLED !== "true" && env.DEVSTUDIO_API_ENABLED !== "true") || !env.DB ||
      !env.B2_WORKSPACE_KEY_ID || !env.B2_WORKSPACE_APPLICATION_KEY ||
      !env.B2_SOURCE_EXPECTED_BUCKET_ID || !env.API_RATE_LIMITER)
    return json(503, { error: "workspace_configuration_unavailable" });
  const limited = await rateLimit(request, session, env, "code-change-read");
  if (limited === "limited") return json(429, { error: "rate_limited" });
  if (!limited) return json(503, { error: "service_unavailable" });
  try {
    const row = await env.DB.prepare(
      "SELECT c.patch_object_key,c.patch_sha256,c.base_revision_id,c.status,c.requested_by " +
      "FROM code_change_requests c INNER JOIN projects p ON p.project_id=c.project_id " +
      "INNER JOIN project_memberships m ON m.project_id=p.project_id " +
      "WHERE c.change_id=? AND p.slug=? AND p.status='active' AND m.user_id=? " +
      "AND m.role IN ('operator','admin','reviewer') LIMIT 1"
    ).bind(changeId, slug, session.uid).first();
    if (!row) return json(404, { error: "change_not_found" });
    const vault = await vaultFactory({
      applicationKeyId: env.B2_WORKSPACE_KEY_ID,
      applicationKey: env.B2_WORKSPACE_APPLICATION_KEY,
      expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
      expectedBucketName: "palapa-devstudio-vault"
    });
    const stored = await vault.readImmutable({
      objectName: row.patch_object_key, expectedSha256: row.patch_sha256,
      maximumBytes: MAX_PATCH_BYTES
    });
    try {
      const patch = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(stored.bytes));
      if (!patch || patch.format !== "palapa-code-patch-v1" ||
          patch.change_id !== changeId || patch.base_revision_id !== row.base_revision_id ||
          patch.project_slug !== slug || !Array.isArray(patch.files) || patch.files.length > MAX_FILES)
        return json(503, { error: "patch_identity_rejected" });
      const files = await env.DB.prepare(
        "SELECT file_path,operation,before_sha256,after_sha256 FROM code_change_files WHERE change_id=? ORDER BY file_path"
      ).bind(changeId).all();
      if (!Array.isArray(files?.results) || files.results.length !== patch.files.length)
        return json(503, { error: "patch_manifest_mismatch" });
      const manifestByPath = new Map(files.results.map(file => [file.file_path, file]));
      for (const file of patch.files) {
        const manifest = manifestByPath.get(file.path);
        if (!manifest || !validPath(file.path) || manifest.operation !== file.operation)
          return json(503, { error: "patch_manifest_mismatch" });
        const actualAfter = file.operation === "delete"
          ? (file.content === null ? null : undefined)
          : (typeof file.content === "string" ? await sha256(file.content) : undefined);
        if (actualAfter === undefined || actualAfter !== manifest.after_sha256)
          return json(503, { error: "patch_content_digest_mismatch" });
      }
      return json(200, {
        change: { change_id: changeId, status: row.status,
          base_revision_id: row.base_revision_id, patch_sha256: row.patch_sha256 },
        files: files.results, patch: { format: patch.format, files: patch.files }
      });
    } finally { stored.bytes.fill(0); }
  } catch (error) {
    const code = typeof error?.message === "string" && /^b2_workspace_[a-z0-9_]+$/.test(error.message)
      ? error.message : "code_change_read_failed";
    console.error("[DevStudio code change]", JSON.stringify({ stage: "read", errorCode: code }));
    return json(503, { error: code });
  }
}

async function handleSubmitForReview({ request, env, session, slug, changeId }) {
  if (!["admin", "operator"].includes(session.role)) return json(403, { error: "forbidden" });
  if (!authorizedMutation(request, env, session)) return json(403, { error: "forbidden" });
  if (env.DEVSTUDIO_PATCH_REVIEW_API_ENABLED !== "true" || !env.DB || !env.API_RATE_LIMITER)
    return json(503, { error: "service_unavailable" });
  const limited = await rateLimit(request, session, env, "code-change-submit-for-review");
  if (limited === "limited") return json(429, { error: "rate_limited" });
  if (!limited) return json(503, { error: "service_unavailable" });
  const bounded = await readBoundedText(request, 4096);
  if (!bounded.ok) return json(400, { error: "invalid_request" });
  try { JSON.parse(bounded.text || "{}"); } catch { return json(400, { error: "invalid_json" }); }
  // Resolve the draft first so a failed conditional update has an actionable,
  // non-sensitive reason instead of collapsing every mismatch into one 409.
  const draft = await env.DB.prepare(
    "SELECT c.project_id,c.requested_by,c.status,p.slug,m.role " +
    "FROM code_change_requests c INNER JOIN projects p ON p.project_id=c.project_id " +
    "LEFT JOIN project_memberships m ON m.project_id=p.project_id AND m.user_id=? " +
    "WHERE c.change_id=? AND c.requested_by=? AND p.status='active' LIMIT 1"
  ).bind(session.uid, changeId, session.uid).first();
  if (!draft) return json(404, { error: "draft_not_found_or_not_owned" });
  if (draft.slug !== slug) return json(409, { error: "draft_project_mismatch" });
  if (!["operator", "admin"].includes(draft.role)) return json(403, { error: "project_access_denied" });
  // Submission can be retried after the first request committed but its response
  // was lost. Treat the same owner's already-submitted draft as success; never
  // reopen or alter a reviewed (approved/rejected) change.
  if (draft.status === "submitted")
    return json(200, { change: { change_id: changeId, status: "submitted" }, idempotent: true });
  if (draft.status !== "draft") return json(409, { error: "draft_state_conflict", status: draft.status });

  const result = await env.DB.prepare(
    "UPDATE code_change_requests SET status='submitted',submitted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
    "WHERE change_id=? AND requested_by=? AND status='draft' AND project_id=?"
  ).bind(changeId, session.uid, draft.project_id).run();
  if (Number(result?.meta?.changes ?? 0) !== 1)
    return json(409, { error: "draft_state_conflict", status: "changed_during_submit" });
  return json(200, { change: { change_id: changeId, status: "submitted" } });
}

export async function handleCodeChangeRequest({ request, env, session,
  vaultFactory = createB2WorkspaceVault }) {
  const url = new URL(request.url);
  const match = url.pathname.match(/^\/api\/v1\/projects\/([a-z0-9][a-z0-9-]{0,62})\/code-changes(?:\/([a-zA-Z0-9_-]{8,100})\/(review|submit|patch))?$/);
  if (!match || url.search || url.hash) return json(404, { error: "not_found" });
  if (!session) return json(401, { error: "unauthorized" });
  if (match[2] && match[3] === "patch" && request.method === "GET") return handleReadPatch({ request, env, session, slug: match[1], changeId: match[2], vaultFactory });
  if (request.method !== "POST") return json(405, { error: "method_not_allowed", allow: "GET, POST" });
  if (match[2] && match[3] === "review") return handleReview({ request, env, session, slug: match[1], changeId: match[2] });
  if (match[2] && match[3] === "submit") return handleSubmitForReview({ request, env, session, slug: match[1], changeId: match[2] });
  return handleSubmit({ request, env, session, slug: match[1], vaultFactory });
}
