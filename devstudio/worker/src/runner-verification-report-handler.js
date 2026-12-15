import { verifyGitHubActionsOidcToken } from "./github-oidc-verifier.js";
import { sha256Hex } from "./source-intake-contract.js";

const OWNER_ACTIVATION_REQUIRED = true;
const REPORT_PATH = "/internal/runner/verification-report";
const MAX_BODY_BYTES = 16 * 1024;
const MAX_EXPANDED_BYTES = 250 * 1024 * 1024;
const EXPECTED_REPORT_KEYS = [
  "archive_size", "entry_count", "expanded_bytes", "expanded_bytes_limit",
  "manifest_sha256", "ok", "project_slug", "report_status",
  "revision_id", "source_sha256", "target", "verifier_version"
];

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
function reject(reason, status = 400) { return json(status, { error: reason }); }
function unavailable() { return reject("service_unavailable", 503); }
function expectedOidc(env) {
  return {
    audience: env.DEVSTUDIO_OIDC_AUDIENCE,
    repository: env.DEVSTUDIO_GITHUB_REPOSITORY,
    repositoryId: env.DEVSTUDIO_GITHUB_REPOSITORY_ID,
    ownerId: env.DEVSTUDIO_GITHUB_OWNER_ID,
    ref: "refs/heads/main",
    workflowRef: env.DEVSTUDIO_STAGING_WORKFLOW_REF,
    workflowSha: env.DEVSTUDIO_STAGING_WORKFLOW_SHA,
    environment: "staging"
  };
}
function configured(env) {
  const expected = expectedOidc(env);
  return env.DEVSTUDIO_API_ENABLED === "true" &&
    env.DEVSTUDIO_RUNNER_ENABLED === "true" &&
    env.SOURCE_ACCESS_TICKETS_READY === "true" &&
    env.SOURCE_INTAKE_LEDGER_READY === "true" &&
    env.DB && typeof env.DB.prepare === "function" && typeof env.DB.batch === "function" &&
    typeof env.API_RATE_LIMITER?.limit === "function" &&
    Object.values(expected).every(value => typeof value === "string" && value.length > 0);
}
function bearer(request) {
  const match = (request.headers.get("authorization") || "").match(/^Bearer ([A-Za-z0-9_-]{100,8192})$/);
  return match ? match[1] : null;
}
function decodeBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  try {
    const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    return encodeBase64Url(bytes) === value ? bytes : null;
  } catch { return null; }
}
function encodeBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
async function readBody(request) {
  if (!request.body?.getReader) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch { return null; }
  finally { try { reader.releaseLock(); } catch {} }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

/**
 * Convert a consumed verification ticket into an immutable D1 attestation.
 * The report bytes are hashed exactly as received; source-supplied code is never run here.
 */
export async function handleRunnerVerificationReport({
  request, env, verifyOidc = verifyGitHubActionsOidcToken,
  ownerActivationRequired = OWNER_ACTIVATION_REQUIRED
}) {
  if (!request || !env) return unavailable();
  if (request.method !== "POST") return reject("method_not_allowed", 405);
  const url = new URL(request.url);
  if (url.pathname !== REPORT_PATH || url.search || url.hash) return reject("not_found", 404);
  if (ownerActivationRequired || !configured(env)) return unavailable();
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json"))
    return reject("invalid_content_type", 415);

  const token = bearer(request);
  if (!token) return reject("unauthorized", 401);
  const identity = await verifyOidc({ token, expected: expectedOidc(env) });
  if (!identity.ok) return reject("unauthorized", 401);
  const claims = identity.value;
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return unavailable();
  try {
    const [runLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "runner-report:run:" + claims.runId + ":" + claims.runAttempt }),
      env.API_RATE_LIMITER.limit({ key: "runner-report:ip:" + ip })
    ]);
    if (runLimit?.success === false || ipLimit?.success === false) return reject("rate_limited", 429);
    if (!runLimit?.success || !ipLimit?.success) return unavailable();
  } catch { return unavailable(); }

  const rawBody = await readBody(request);
  if (!rawBody) return reject("request_too_large", 413);
  let body;
  try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody)); }
  catch { return reject("invalid_request"); }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).sort().join(",") !== "claim_id,report_base64url,report_sha256" ||
      typeof body.claim_id !== "string" || !/^[A-Za-z0-9-]{16,64}$/.test(body.claim_id) ||
      typeof body.report_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(body.report_sha256))
    return reject("invalid_report_request");

  const reportBytes = decodeBase64Url(body.report_base64url);
  if (!reportBytes || reportBytes.byteLength < 2 || reportBytes.byteLength > 8 * 1024)
    return reject("report_encoding_rejected");
  if (await sha256Hex(reportBytes) !== body.report_sha256)
    return reject("report_sha256_mismatch");
  let report;
  try { report = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(reportBytes)); }
  catch { return reject("report_invalid_json"); }
  if (!report || typeof report !== "object" || Array.isArray(report) ||
      Object.keys(report).sort().join(",") !== EXPECTED_REPORT_KEYS.join(",") ||
      report.ok !== true || report.report_status !== "passed" ||
      report.verifier_version !== "1.0.0" ||
      !Number.isSafeInteger(report.archive_size) || report.archive_size < 22 ||
      !Number.isSafeInteger(report.entry_count) || report.entry_count < 1 || report.entry_count > 5000 ||
      !Number.isSafeInteger(report.expanded_bytes) || report.expanded_bytes < 0 ||
      report.expanded_bytes > MAX_EXPANDED_BYTES ||
      report.expanded_bytes_limit !== MAX_EXPANDED_BYTES ||
      !["website", "android-group"].includes(report.target) ||
      !/^[a-f0-9]{64}$/.test(report.source_sha256 || "") ||
      !/^[a-f0-9]{64}$/.test(report.manifest_sha256 || "") ||
      typeof report.project_slug !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(report.project_slug) ||
      typeof report.revision_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(report.revision_id))
    return reject("report_policy_rejected");

  try {
    const row = await env.DB.prepare(
      "SELECT t.ticket_id,t.ticket_kind,t.run_id,t.run_attempt,t.repository_id,t.workflow_sha," +
      "c.claim_id,c.project_id,c.revision_id,c.target,c.source_sha256,c.manifest_sha256," +
      "c.archive_size,c.verification_id,c.storage_status,p.slug " +
      "FROM source_access_tickets t INNER JOIN source_intake_claims c ON c.claim_id=t.claim_id " +
      "INNER JOIN projects p ON p.project_id=c.project_id " +
      "INNER JOIN revisions r ON r.project_id=c.project_id AND r.revision_id=c.revision_id " +
      "WHERE t.claim_id=? AND t.ticket_kind='verify-download' AND t.consumed_at IS NOT NULL " +
      "AND t.run_id=? AND t.run_attempt=? AND t.repository_id=? AND t.workflow_sha=?"
    ).bind(body.claim_id, claims.runId, Number(claims.runAttempt),
      claims.repositoryId, claims.workflowSha).first();
    if (!row) return reject("verification_ticket_not_consumed", 403);
    if (row.verification_id !== null) return reject("revision_already_verified", 409);
    if (row.storage_status !== "stored" && row.storage_status !== "accounted")
      return reject("source_claim_not_stored", 409);
    if (report.project_slug !== row.slug || report.revision_id !== row.revision_id ||
        report.target !== row.target || report.archive_size !== row.archive_size ||
        report.source_sha256 !== row.source_sha256 ||
        report.manifest_sha256 !== row.manifest_sha256)
      return reject("report_revision_mismatch", 409);

    const verificationId = crypto.randomUUID();
    const verifiedAt = new Date().toISOString();
    const verifiedBy = "github-actions:" + claims.repositoryId + ":" +
      claims.runId + ":" + claims.runAttempt;
    const batch = await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO revision_verifications " +
        "(verification_id,project_id,revision_id,source_sha256,manifest_sha256," +
        "report_sha256,verifier_version,verified_by,verified_at) VALUES(?,?,?,?,?,?,?,?,?)"
      ).bind(verificationId, row.project_id, row.revision_id, row.source_sha256,
        row.manifest_sha256, body.report_sha256, report.verifier_version, verifiedBy, verifiedAt),
      env.DB.prepare(
        "UPDATE source_intake_claims SET verification_id=?,verified_at=? " +
        "WHERE claim_id=? AND verification_id IS NULL AND verified_at IS NULL"
      ).bind(verificationId, verifiedAt, row.claim_id),
      env.DB.prepare(
        "INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json) " +
        "VALUES(?,?,?,?,?,?,?)"
      ).bind(
        "source-verification:" + verificationId, verifiedBy, "source.revision.verified",
        "revision", row.revision_id, row.project_id,
        JSON.stringify({
          target: row.target, source_sha256: row.source_sha256,
          manifest_sha256: row.manifest_sha256, report_sha256: body.report_sha256,
          verifier_version: report.verifier_version, run_id: claims.runId
        })
      )
    ]);
    if (!Array.isArray(batch) || batch.length !== 3 ||
        batch.some(result => result?.success === false) ||
        Number(batch[0]?.meta?.changes) !== 1 ||
        Number(batch[1]?.meta?.changes) !== 1)
      return reject("verification_attestation_write_rejected", 409);
    return json(201, {
      status: "verified", verification_id: verificationId,
      revision_id: row.revision_id, target: row.target,
      source_sha256: row.source_sha256, manifest_sha256: row.manifest_sha256,
      report_sha256: body.report_sha256, verified_at: verifiedAt
    });
  } catch { return unavailable(); }
}
