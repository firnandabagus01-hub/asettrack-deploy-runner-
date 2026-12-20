import { verifyGitHubActionsOidcToken } from "./github-oidc-verifier.js";
import { createB2PrivateSourceVault } from "./b2-private-source-vault.js";
import { sha256Hex } from "./source-intake-contract.js";

const OWNER_ACTIVATION_REQUIRED = true;
const PATH = "/internal/runner/artifact-upload";
const MAX_ARTIFACT_BYTES = 50 * 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9-]{16,64}$/;

function json(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer"
  }});
}
function reject(error, status = 400) { return json(status, { error }); }
function expectedOidc(env) {
  return { audience: env.DEVSTUDIO_OIDC_AUDIENCE, repository: env.DEVSTUDIO_GITHUB_REPOSITORY,
    repositoryId: env.DEVSTUDIO_GITHUB_REPOSITORY_ID, ownerId: env.DEVSTUDIO_GITHUB_OWNER_ID,
    ref: "refs/heads/main", workflowRef: env.DEVSTUDIO_STAGING_WORKFLOW_REF,
    workflowSha: env.DEVSTUDIO_STAGING_WORKFLOW_SHA, environment: "staging" };
}
function configuredRunner(env) {
  return env.DEVSTUDIO_API_ENABLED === "true" && env.DEVSTUDIO_RUNNER_ENABLED === "true" &&
    env.SOURCE_ACCESS_TICKETS_READY === "true" && env.DB &&
    typeof env.DB.prepare === "function" && typeof env.DB.batch === "function" &&
    typeof env.API_RATE_LIMITER?.limit === "function" &&
    ["DEVSTUDIO_OIDC_AUDIENCE","DEVSTUDIO_GITHUB_REPOSITORY",
      "DEVSTUDIO_GITHUB_REPOSITORY_ID","DEVSTUDIO_GITHUB_OWNER_ID",
      "DEVSTUDIO_STAGING_WORKFLOW_REF","DEVSTUDIO_STAGING_WORKFLOW_SHA"]
      .every(key => typeof env[key] === "string" && env[key].length > 0);
}
function configuredArtifactVault(env) {
  return configuredRunner(env) &&
    ["B2_ARTIFACT_APPLICATION_KEY_ID","B2_ARTIFACT_APPLICATION_KEY",
      "B2_ARTIFACT_READ_APPLICATION_KEY_ID","B2_ARTIFACT_READ_APPLICATION_KEY",
      "B2_ARTIFACT_EXPECTED_BUCKET_ID","B2_ARTIFACT_EXPECTED_BUCKET_NAME"]
      .every(key => typeof env[key] === "string" && env[key].length > 0);
}
function ticket(request) {
  const match = (request.headers.get("x-runner-ticket") || "").match(/^([A-Za-z0-9_-]{43})$/);
  return match?.[1] || null;
}
async function readBounded(request, maximum = MAX_ARTIFACT_BYTES) {
  if (!request.body?.getReader) return null;
  const reader = request.body.getReader(), chunks = [];
  let total = 0;
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximum) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } catch { return null; }
  finally { try { reader.releaseLock(); } catch {} }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

/** Upload one verified build artifact; source code is never executed by this endpoint. */
export async function handleRunnerArtifactUpload({
  request, env, verifyOidc = verifyGitHubActionsOidcToken,
  vaultFactory = createB2PrivateSourceVault, ownerActivationRequired = OWNER_ACTIVATION_REQUIRED
}) {
  if (!request || !env) return reject("service_unavailable", 503);
  if (request.method !== "PUT") return reject("method_not_allowed", 405);
  const url = new URL(request.url);
  if (url.pathname !== PATH || url.search || url.hash) return reject("not_found", 404);
  if (ownerActivationRequired || !configuredArtifactVault(env)) return reject("service_unavailable", 503);

  const token = (request.headers.get("authorization") || "").match(/^Bearer ([A-Za-z0-9_-]{100,8192})$/)?.[1];
  if (!token) return reject("unauthorized", 401);
  const identity = await verifyOidc({ token, expected: expectedOidc(env) });
  if (!identity?.ok) return reject("unauthorized", 401);
  const claims = identity.value;
  const opaque = ticket(request);
  if (!opaque) return reject("ticket_required", 401);
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return reject("service_unavailable", 503);
  try {
    const hash = await sha256Hex(new TextEncoder().encode(opaque));
    const [runLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({key:"artifact-upload:run:"+claims.runId+":"+claims.runAttempt}),
      env.API_RATE_LIMITER.limit({key:"artifact-upload:ip:"+ip})
    ]);
    if (runLimit?.success === false || ipLimit?.success === false) return reject("rate_limited",429);
    if (!runLimit?.success || !ipLimit?.success) return reject("service_unavailable",503);

    const row = await env.DB.prepare(
      "SELECT t.ticket_id,t.ticket_sha256,t.ticket_kind,t.run_id,t.run_attempt,t.repository_id,t.workflow_sha,"+
      "t.project_id,t.revision_id,t.target,t.source_sha256,t.manifest_sha256,t.job_id,j.status AS job_status,"+
      "j.runner_run_id,j.artifact_object_key,j.artifact_sha256,e.name AS environment_name "+
      "FROM source_access_tickets t INNER JOIN jobs j ON j.job_id=t.job_id AND j.project_id=t.project_id "+
      "INNER JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id "+
      "WHERE t.ticket_sha256=? AND t.ticket_kind='artifact-upload' AND t.consumed_at IS NULL "+
      "AND t.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')"
    ).bind(hash).first();
    if (!row) return reject("ticket_not_found_or_expired",404);
    if (row.run_id !== claims.runId || Number(row.run_attempt) !== Number(claims.runAttempt) ||
        row.repository_id !== claims.repositoryId || row.workflow_sha !== claims.workflowSha)
      return reject("runner_identity_mismatch",403);
    if (row.job_status !== "running" || row.environment_name !== "staging" ||
        row.runner_run_id !== claims.runId)
      return reject("job_not_uploadable",409);

    const type = row.target === "android-group"
      ? "application/vnd.android.package-archive" : row.target === "website" ? "application/zip" : null;
    if (!type || request.headers.get("content-type") !== type) return reject("artifact_content_type_rejected",415);
    const declared = Number(request.headers.get("content-length"));
    if (!Number.isSafeInteger(declared) || declared < 1 || declared > MAX_ARTIFACT_BYTES)
      return reject("artifact_size_rejected",413);
    const expectedSha = request.headers.get("x-artifact-sha256");
    if (!SHA256.test(expectedSha || "")) return reject("artifact_digest_required");
    const bytes = await readBounded(request);
    if (!bytes || bytes.byteLength !== declared) return reject("artifact_size_rejected",413);
    const actualSha = await sha256Hex(bytes);
    if (actualSha !== expectedSha) return reject("artifact_digest_mismatch",422);
    if (row.target === "android-group" &&
        !(bytes[0] === 0x50 && bytes[1] === 0x4b)) return reject("apk_container_rejected",422);
    if (row.target === "website" &&
        !(bytes[0] === 0x50 && bytes[1] === 0x4b)) return reject("website_archive_rejected",422);

    const extension = row.target === "android-group" ? "apk" : "zip";
    const objectName = "devstudio/artifacts/" + row.project_id + "/" + row.job_id + "/run-" +
      claims.runId + "-attempt-" + claims.runAttempt + "-" + actualSha + "." + extension;
    const writer = await vaultFactory({
      applicationKeyId: env.B2_ARTIFACT_APPLICATION_KEY_ID,
      applicationKey: env.B2_ARTIFACT_APPLICATION_KEY,
      expectedBucketId: env.B2_ARTIFACT_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_ARTIFACT_EXPECTED_BUCKET_NAME,
      requiredNamePrefix: "devstudio/artifacts/",
      requiredCapabilities: ["writeFiles"]
    });
    const stored = await writer.putImmutable({
      objectName, bytes, expectedSha256: actualSha, contentType: type
    });
    if (!stored?.uploadReceiptVerified || stored.sha256 !== actualSha ||
        stored.storedBytes !== bytes.byteLength || stored.objectName !== objectName)
      return reject("artifact_upload_receipt_failed",503);

    // The write-only credential never lists or downloads. A separate reader
    // independently resolves the immutable object and verifies its SHA-256.
    const reader = await vaultFactory({
      applicationKeyId: env.B2_ARTIFACT_READ_APPLICATION_KEY_ID,
      applicationKey: env.B2_ARTIFACT_READ_APPLICATION_KEY,
      expectedBucketId: env.B2_ARTIFACT_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_ARTIFACT_EXPECTED_BUCKET_NAME,
      requiredNamePrefix: "devstudio/artifacts/",
      requiredCapabilities: ["listFiles", "readFiles"]
    });
    const verified = await reader.getImmutable({
      objectName, expectedSha256: actualSha, maximumBytes: MAX_ARTIFACT_BYTES
    });
    if (!verified?.readbackVerified || verified.sha256 !== actualSha ||
        !(verified.bytes instanceof Uint8Array) ||
        verified.bytes.byteLength !== bytes.byteLength ||
        verified.storedBytes !== bytes.byteLength)
      return reject("artifact_readback_failed",503);

    const finishedAt = new Date().toISOString();
    const actor = "github-actions:" + claims.repositoryId + ":" + claims.runId + ":" + claims.runAttempt;
    const batch = await env.DB.batch([
      env.DB.prepare("UPDATE source_access_tickets SET consumed_at=? WHERE ticket_id=? "+
        "AND ticket_sha256=? AND consumed_at IS NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')")
        .bind(finishedAt,row.ticket_id,hash),
      env.DB.prepare("UPDATE jobs SET status='succeeded',runner_run_id=?,artifact_object_key=?,artifact_sha256=?,finished_at=? "+
        "WHERE job_id=? AND project_id=? AND status='running' AND runner_run_id=? "+
        "AND artifact_object_key IS NULL AND artifact_sha256 IS NULL AND finished_at IS NULL")
        .bind(claims.runId,objectName,actualSha,finishedAt,row.job_id,row.project_id,claims.runId),
      env.DB.prepare("INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json) "+
        "VALUES(?,?,?,?,?,?,?)").bind("job-artifact:"+row.job_id,actor,"job.artifact.uploaded",
          "job",row.job_id,row.project_id,JSON.stringify({
            target:row.target,artifact_object_key:objectName,artifact_sha256:actualSha,
            artifact_bytes:bytes.byteLength,run_id:claims.runId,run_attempt:Number(claims.runAttempt)
          }))
    ]);
    if (!Array.isArray(batch) || batch.length !== 3 ||
        batch.some(result => result?.success === false) ||
        Number(batch[0]?.meta?.changes) !== 1 || Number(batch[1]?.meta?.changes) !== 1 ||
        Number(batch[2]?.meta?.changes) !== 1)
      return reject("job_completion_conflict",409);
    return json(201,{status:"succeeded",job_id:row.job_id,target:row.target,
      artifact_sha256:actualSha,artifact_bytes:bytes.byteLength,finished_at:finishedAt});
  } catch { return reject("service_unavailable",503); }
}


const FAILURE_PATH = "/internal/runner/job-failure";
const FAILURE_CODES = new Set([
  "build_failed", "artifact_validation_failed", "artifact_upload_failed", "runner_cancelled"
]);

/** Record a bounded, non-sensitive runner failure against the same one-time job ticket. */
export async function handleRunnerJobFailure({
  request, env, verifyOidc = verifyGitHubActionsOidcToken,
  ownerActivationRequired = OWNER_ACTIVATION_REQUIRED
}) {
  if (!request || !env) return reject("service_unavailable",503);
  if (request.method !== "POST") return reject("method_not_allowed",405);
  const url = new URL(request.url);
  if (url.pathname !== FAILURE_PATH || url.search || url.hash) return reject("not_found",404);
  if (ownerActivationRequired || !configuredRunner(env)) return reject("service_unavailable",503);
  const token = (request.headers.get("authorization") || "").match(/^Bearer ([A-Za-z0-9_-]{100,8192})$/)?.[1];
  if (!token) return reject("unauthorized",401);
  const identity = await verifyOidc({token,expected:expectedOidc(env)});
  if (!identity?.ok) return reject("unauthorized",401);
  const claims = identity.value;
  const opaque = ticket(request);
  if (!opaque) return reject("ticket_required",401);
  if ((request.headers.get("content-type") || "").toLowerCase() !== "application/json")
    return reject("invalid_content_type",415);
  const raw = await readBounded(request,1024);
  if (!raw || raw.byteLength < 2) return reject("failure_payload_rejected",413);
  let body;
  try { body = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw)); }
  catch { return reject("invalid_request"); }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).length !== 1 || Object.keys(body)[0] !== "failure_code" ||
      !FAILURE_CODES.has(body.failure_code)) return reject("failure_code_rejected");
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return reject("service_unavailable",503);
  try {
    const hash = await sha256Hex(new TextEncoder().encode(opaque));
    const [runLimit,ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({key:"runner-failure:run:"+claims.runId+":"+claims.runAttempt}),
      env.API_RATE_LIMITER.limit({key:"runner-failure:ip:"+ip})
    ]);
    if (runLimit?.success === false || ipLimit?.success === false) return reject("rate_limited",429);
    if (!runLimit?.success || !ipLimit?.success) return reject("service_unavailable",503);
    const row = await env.DB.prepare(
      "SELECT t.ticket_id,t.run_id,t.run_attempt,t.repository_id,t.workflow_sha,t.job_id,t.project_id,"+
      "j.status AS job_status,j.runner_run_id,e.name AS environment_name "+
      "FROM source_access_tickets t INNER JOIN jobs j ON j.job_id=t.job_id AND j.project_id=t.project_id "+
      "INNER JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id "+
      "WHERE t.ticket_sha256=? AND t.ticket_kind='job-failure' AND t.consumed_at IS NULL "+
      "AND t.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')"
    ).bind(hash).first();
    if (!row) return reject("ticket_not_found_or_expired",404);
    if (row.run_id !== claims.runId || Number(row.run_attempt) !== Number(claims.runAttempt) ||
        row.repository_id !== claims.repositoryId || row.workflow_sha !== claims.workflowSha)
      return reject("runner_identity_mismatch",403);
    if (row.job_status !== "running" || row.environment_name !== "staging" ||
        row.runner_run_id !== claims.runId)
      return reject("job_not_failible",409);
    const finishedAt = new Date().toISOString();
    const actor = "github-actions:"+claims.repositoryId+":"+claims.runId+":"+claims.runAttempt;
    const batch = await env.DB.batch([
      env.DB.prepare("UPDATE source_access_tickets SET consumed_at=? WHERE ticket_id=? "+
        "AND consumed_at IS NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')")
        .bind(finishedAt,row.ticket_id),
      env.DB.prepare("UPDATE jobs SET status='failed',runner_run_id=?,finished_at=? "+
        "WHERE job_id=? AND project_id=? AND status='running' AND (runner_run_id IS NULL OR runner_run_id=?) "+
        "AND artifact_object_key IS NULL AND artifact_sha256 IS NULL AND finished_at IS NULL")
        .bind(claims.runId,finishedAt,row.job_id,row.project_id,claims.runId),
      env.DB.prepare("INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json) "+
        "VALUES(?,?,?,?,?,?,?)").bind("job-failure:"+row.job_id,actor,"job.runner.failed",
          "job",row.job_id,row.project_id,JSON.stringify({failure_code:body.failure_code,
            run_id:claims.runId,run_attempt:Number(claims.runAttempt)}))
    ]);
    if (!Array.isArray(batch) || batch.length !== 3 || batch.some(result=>result?.success===false) ||
        Number(batch[0]?.meta?.changes)!==1 || Number(batch[1]?.meta?.changes)!==1 ||
        Number(batch[2]?.meta?.changes)!==1) return reject("job_failure_conflict",409);
    return json(200,{status:"failed",job_id:row.job_id,failure_code:body.failure_code,finished_at:finishedAt});
  } catch { return reject("service_unavailable",503); }
}
