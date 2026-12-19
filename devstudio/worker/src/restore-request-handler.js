import { readBoundedText } from "./bounded-request-body.js";

const encoder = new TextEncoder();
function json(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer"
  }});
}
function validSlug(value) { return /^[a-z0-9][a-z0-9-]{0,62}$/.test(value); }
function validRevision(value) { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value); }
function validDigest(value) { return typeof value === "string" && /^[a-f0-9]{64}$/.test(value); }
function csrfOk(request, env, session) {
  return request.headers.get("origin") === env.APP_ORIGIN &&
    request.headers.get("x-csrf-token") === session.csrf;
}
async function limit(request, session, env, scope) {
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
async function listRequests({ request, env, session, slug }) {
  if (!["admin", "operator", "reviewer", "viewer", "production_approver"].includes(session.role))
    return json(403, { error: "forbidden" });
  if ((env.DEVSTUDIO_WORKSPACE_READ_API_ENABLED !== "true" && env.DEVSTUDIO_API_ENABLED !== "true") || !env.DB || !env.API_RATE_LIMITER)
    return json(503, { error: "service_unavailable" });
  const limited = await limit(request, session, env, "restore-list");
  if (limited === "limited") return json(429, { error: "rate_limited" });
  if (!limited) return json(503, { error: "service_unavailable" });
  try {
    const result = await env.DB.prepare(
      "SELECT rr.restore_request_id,rr.revision_id,rr.manifest_sha256,rr.destination_id,rr.status," +
      "rr.requested_by,rr.reviewed_by,rr.review_reason,rr.created_at,rr.reviewed_at,rr.finished_at " +
      "FROM restore_requests rr INNER JOIN projects p ON p.project_id=rr.project_id " +
      "INNER JOIN project_memberships m ON m.project_id=p.project_id " +
      "WHERE p.slug=? AND p.status='active' AND m.user_id=? " +
      "ORDER BY rr.created_at DESC,rr.restore_request_id DESC LIMIT 50"
    ).bind(slug, session.uid).all();
    if (!Array.isArray(result?.results)) return json(503, { error: "database_unavailable" });
    return json(200, { restore_requests: result.results });
  } catch { return json(503, { error: "service_unavailable" }); }
}
async function createRequest({ request, env, session, slug }) {
  if (!["admin", "operator", "reviewer"].includes(session.role)) return json(403, { error: "forbidden" });
  if (!csrfOk(request, env, session)) return json(403, { error: "forbidden" });
  if (env.DEVSTUDIO_API_ENABLED !== "true" || !env.DB || !env.API_RATE_LIMITER)
    return json(503, { error: "service_unavailable" });
  const limited = await limit(request, session, env, "restore-create");
  if (limited === "limited") return json(429, { error: "rate_limited" });
  if (!limited) return json(503, { error: "service_unavailable" });
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json"))
    return json(415, { error: "invalid_content_type" });
  const bounded = await readBoundedText(request, 4096);
  if (!bounded.ok) return json(bounded.reason === "too_large" ? 413 : 400, { error: "invalid_request" });
  let body;
  try { body = JSON.parse(bounded.text); } catch { return json(400, { error: "invalid_json" }); }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).sort().join(",") !== "manifest_sha256,revision_id" ||
      !validRevision(body.revision_id) || !validDigest(body.manifest_sha256))
    return json(400, { error: "invalid_restore_target" });
  const restoreId = "rst_" + crypto.randomUUID().replaceAll("-", "");
  const destinationId = "restore-" + crypto.randomUUID();
  try {
    const result = await env.DB.prepare(
      "INSERT INTO restore_requests (restore_request_id,project_id,revision_id,manifest_sha256,destination_id,status,requested_by) " +
      "SELECT ?,p.project_id,r.revision_id,r.manifest_sha256,?,'pending',? " +
      "FROM projects p INNER JOIN project_memberships m ON m.project_id=p.project_id " +
      "INNER JOIN revisions r ON r.project_id=p.project_id " +
      "LEFT JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id " +
      "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 " +
      "LEFT JOIN source_vault_registrations s ON s.project_id=r.project_id AND s.revision_id=r.revision_id " +
      "AND s.archive_sha256=r.source_sha256 AND s.manifest_sha256=r.manifest_sha256 " +
      "LEFT JOIN source_revision_deltas d ON d.project_id=r.project_id AND d.revision_id=r.revision_id " +
      "AND d.patch_sha256=r.source_sha256 AND d.manifest_sha256=r.manifest_sha256 " +
      "WHERE p.slug=? AND p.status='active' AND m.user_id=? AND m.role IN ('operator','admin','reviewer') " +
      "AND r.revision_id=? AND r.manifest_sha256=? AND (v.verification_id IS NOT NULL OR s.registration_id IS NOT NULL OR d.delta_id IS NOT NULL)"
    ).bind(restoreId, destinationId, session.uid, slug, session.uid, body.revision_id, body.manifest_sha256).run();
    if (Number(result?.meta?.changes ?? 0) !== 1) return json(409, { error: "verified_restore_point_not_found" });
    return json(201, { restore_request: { restore_request_id: restoreId,
      revision_id: body.revision_id, manifest_sha256: body.manifest_sha256,
      destination_id: destinationId, status: "pending" } });
  } catch { return json(503, { error: "restore_request_write_failed" }); }
}
async function reviewRequest({ request, env, session, slug, restoreId }) {
  if (!["admin", "reviewer", "operator"].includes(session.role)) return json(403, { error: "forbidden" });
  if (!csrfOk(request, env, session)) return json(403, { error: "forbidden" });
  if (env.DEVSTUDIO_API_ENABLED !== "true" || !env.DB || !env.API_RATE_LIMITER)
    return json(503, { error: "service_unavailable" });
  const limited = await limit(request, session, env, "restore-review");
  if (limited === "limited") return json(429, { error: "rate_limited" });
  if (!limited) return json(503, { error: "service_unavailable" });
  const bounded = await readBoundedText(request, 4096);
  if (!bounded.ok) return json(400, { error: "invalid_request" });
  let body;
  try { body = JSON.parse(bounded.text); } catch { return json(400, { error: "invalid_json" }); }
  if (!body || !["approved", "rejected"].includes(body.decision) ||
      typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.length > 1000)
    return json(400, { error: "invalid_review_decision" });
  try {
    const row = await env.DB.prepare(
      "SELECT rr.requested_by FROM restore_requests rr INNER JOIN projects p ON p.project_id=rr.project_id " +
      "INNER JOIN project_memberships m ON m.project_id=p.project_id " +
      "WHERE rr.restore_request_id=? AND p.slug=? AND p.status='active' AND m.user_id=? " +
      "AND m.role IN ('reviewer','admin') AND rr.status='pending' LIMIT 1"
    ).bind(restoreId, slug, session.uid).first();
    if (!row) return json(404, { error: "pending_restore_request_not_found" });
    if (row.requested_by === session.uid) return json(403, { error: "independent_review_required" });
    const result = await env.DB.prepare(
      "UPDATE restore_requests SET status=?,reviewed_by=?,review_reason=?,reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
      "WHERE restore_request_id=? AND status='pending' AND requested_by<>?"
    ).bind(body.decision, session.uid, body.reason.trim(), restoreId, session.uid).run();
    if (Number(result?.meta?.changes ?? 0) !== 1) return json(409, { error: "restore_request_state_changed" });
    return json(200, { restore_request: { restore_request_id: restoreId, status: body.decision } });
  } catch { return json(503, { error: "restore_review_failed" }); }
}
export async function handleRestoreRequest({ request, env, session }) {
  if (!session) return json(401, { error: "unauthorized" });
  const url = new URL(request.url);
  const match = url.pathname.match(/^\/api\/v1\/projects\/([a-z0-9][a-z0-9-]{0,62})\/restore-requests(?:\/([A-Za-z0-9_-]{8,100})\/review)?$/);
  if (!match || url.search || url.hash) return json(404, { error: "not_found" });
  if (request.method === "GET" && !match[2]) return listRequests({ request, env, session, slug: match[1] });
  if (request.method !== "POST") return json(405, { error: "method_not_allowed", allow: "GET, POST" });
  if (match[2]) return reviewRequest({ request, env, session, slug: match[1], restoreId: match[2] });
  return createRequest({ request, env, session, slug: match[1] });
}
