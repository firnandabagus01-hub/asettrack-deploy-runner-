import { verifyGitHubActionsOidcToken } from "./github-oidc-verifier.js";
import { createB2SourceVaultInspector } from "./b2-source-vault-inspector.js";
import { createB2WorkspaceVault } from "./b2-workspace-vault.js";
import { createB2ArtifactVault } from "./b2-artifact-vault.js";
import { decryptDvb2SourceBundle } from "./dvb2-source-decrypt.js";
import { inspectSourceZip } from "./source-zip-safety.js";
import { sha256Hex } from "./source-intake-contract.js";

const TICKET_PATH = "/internal/b2-revision-runner/tickets";
const ANDROID_PREFLIGHT_TICKET_PATH = "/internal/b2-revision-runner/android-dependency-preflight-ticket";
const ANDROID_SOURCE_CANDIDATE_PATH = "/internal/b2-revision-runner/android-source-candidate";
const BUNDLE_PATH = "/internal/b2-revision-runner/source-bundle";
const REPORT_PATH = "/internal/b2-revision-runner/verification-report";
const BUILD_TICKET_PATH = "/internal/b2-revision-runner/build-tickets";
const RECONCILE_BUILD_PATH = "/internal/b2-revision-runner/reconcile-stale-build";
const NEXT_JOB_PATH = "/internal/b2-revision-runner/next-job";
const ANDROID_NEXT_JOB_PATH = "/internal/b2-revision-runner/android-next-job";
const ANDROID_BUILD_TICKET_PATH = "/internal/b2-revision-runner/android-build-tickets";
const ANDROID_BUILD_BUNDLE_PATH = "/internal/b2-revision-runner/android-build-source-bundle";
const ANDROID_SANDBOX_IMAGE_ATTESTATION_PATH = "/internal/b2-revision-runner/android-sandbox-image-attestations";
const RESULT_TICKET_PATH = "/internal/b2-revision-runner/result-tickets";
const ANDROID_RESULT_TICKET_PATH = "/internal/b2-revision-runner/android-result-tickets";
const BUILD_BUNDLE_PATH = "/internal/b2-revision-runner/build-source-bundle";
const BUILD_ARTIFACT_PATH = "/internal/b2-revision-runner/artifact-upload";
const ARTIFACT_RECEIPT_PATH = "/internal/b2-revision-runner/artifact-receipt";
const BUILD_FAILURE_PATH = "/internal/b2-revision-runner/job-failure";
const MAX_ARTIFACT_BYTES = 50 * 1024 * 1024;
const MAX_CONTAINER_BYTES = 50 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 250 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 8 * 1024;
const TARGETS = Object.freeze({
  "android-group": Object.freeze({
    slug: "asettrack-android",
    required: [
      "ANDROID/04_PRODUCTION_WORK/gradle/wrapper/gradle-wrapper.properties",
      "ANDROID/04_PRODUCTION_WORK/gradle/wrapper/gradle-wrapper.jar",
      "ANDROID/04_PRODUCTION_WORK/gradlew"
    ],
    alternatives: [
      "ANDROID/04_PRODUCTION_WORK/app/build.gradle",
      "ANDROID/04_PRODUCTION_WORK/app/build.gradle.kts"
    ],
    settings: [
      "ANDROID/04_PRODUCTION_WORK/settings.gradle",
      "ANDROID/04_PRODUCTION_WORK/settings.gradle.kts"
    ]
  }),
  website: Object.freeze({
    slug: "asettrack-website",
    required: [
      "WEBSITE/02_WORKING/package.json",
      "WEBSITE/02_WORKING/package-lock.json",
      "WEBSITE/02_WORKING/src/App.jsx"
    ]
  })
});

function json(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store", "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer"
  }});
}
function reject(reason, status = 400) { return json(status, { error: reason }); }
function unavailable() { return reject("service_unavailable", 503); }
function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function decodeBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(normalized + "=");
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    return base64url(bytes) === value ? bytes : null;
  } catch { return null; }
}
function bearer(request) {
  const match = (request.headers.get("authorization") || "").match(/^Bearer ([A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{1,8192}\.[A-Za-z0-9_-]{1,4096})$/);
  return match ? match[1] : null;
}
function ticketBearer(request) {
  const match = (request.headers.get("x-b2-revision-ticket") || "").match(/^([A-Za-z0-9_-]{43})$/);
  return match ? match[1] : null;
}
function expectedOidc(env, workflowFile = "devstudio-b2-source-verification.yml") {
  return {
    audience: env.DEVSTUDIO_OIDC_AUDIENCE,
    repository: env.DEVSTUDIO_GITHUB_REPOSITORY,
    repositoryId: env.DEVSTUDIO_GITHUB_REPOSITORY_ID,
    ownerId: env.DEVSTUDIO_GITHUB_OWNER_ID,
    ref: "refs/heads/main",
    workflowRef: "firnandabagus01-hub/asettrack-deploy-runner-/.github/workflows/" + workflowFile + "@refs/heads/main",
    eventNames: workflowFile === "devstudio-android-sandbox-image-validation.yml" ? ["workflow_dispatch","workflow_run"] :
      (workflowFile === "devstudio-b2-website-staging.yml" ? ["workflow_dispatch","schedule","push"] :
      (workflowFile === "devstudio-b2-android-staging.yml" ? ["workflow_dispatch","schedule","push"] :
      (workflowFile === "devstudio-b2-source-verification.yml" ? ["workflow_dispatch","push","workflow_run"] :
      (workflowFile === "devstudio-b2-artifact-receipt-check.yml" ? ["push","workflow_dispatch"] : ["workflow_dispatch"])))),
    workflowSha: null,
    environment: "staging"
  };
}
function configured(env) {
  const expected = expectedOidc(env);
  return env.B2_REVISION_RUNNER_ENABLED === "true" &&
    env.SOURCE_REVISION_ACCESS_TICKETS_READY === "true" &&
    env.SOURCE_VAULT_DECRYPT_CHECK_ENABLED === "true" &&
    env.DB && typeof env.DB.prepare === "function" && typeof env.DB.batch === "function" &&
    typeof env.API_RATE_LIMITER?.limit === "function" &&
    typeof env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID === "string" &&
    typeof env.B2_SOURCE_INSPECTION_APPLICATION_KEY === "string" &&
    typeof env.B2_WORKSPACE_KEY_ID === "string" &&
    typeof env.B2_WORKSPACE_APPLICATION_KEY === "string" &&
    typeof env.B2_SOURCE_BUNDLE_DERIVED_KEY_B64 === "string" &&
    typeof env.B2_SOURCE_EXPECTED_BUCKET_ID === "string" &&
    typeof env.B2_SOURCE_EXPECTED_BUCKET_NAME === "string" &&
    Object.entries(expected).every(([key, value]) => key === "workflowSha" ||
      (key === "eventNames" ? Array.isArray(value) && value.length > 0 :
        (typeof value === "string" && value.length > 0)));
}
async function authenticate(request, env, verifyOidc, expected = expectedOidc(env)) {
  const token = bearer(request);
  if (!token) return { response: json(401, { error: "unauthorized", diagnostic_code: "authorization_header_missing_or_malformed" }) };
  const result = await verifyOidc({ token, expected });
  if (!result?.ok) {
    // Log only a bounded internal reason code. Never log the JWT, claims, or headers.
    const errorCode = typeof result?.reason === "string" &&
      /^[a-z0-9_]{1,80}$/.test(result.reason)
      ? result.reason
      : "github_oidc_verification_rejected";
    console.warn("[DevStudio B2 revision runner] OIDC authentication rejected", JSON.stringify({ errorCode }));
    // Expose only the verifier's fixed, non-secret reason code so staging can
    // diagnose claim/configuration mismatches without ever returning token data.
    return { response: json(401, { error: "unauthorized", diagnostic_code: errorCode }) };
  }
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return { response: unavailable() };
  const claims = result.value;
  try {
    const [runLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "b2-revision-runner:run:" + claims.runId + ":" + claims.runAttempt }),
      env.API_RATE_LIMITER.limit({ key: "b2-revision-runner:ip:" + ip })
    ]);
    if (runLimit?.success === false || ipLimit?.success === false)
      return { response: reject("rate_limited", 429) };
    if (!runLimit?.success || !ipLimit?.success) return { response: unavailable() };
  } catch { return { response: unavailable() }; }
  return { claims };
}
async function readBoundedJson(request, maximum) {
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json"))
    return null;
  if (!request.body?.getReader) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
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
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { return null; }
}
async function readBoundedBytes(request, maximum) {
  const declared = request.headers.get("content-length");
  const validLength = declared !== null && /^\d+$/.test(declared) &&
    Number.isSafeInteger(Number(declared));
  const expected = validLength ? Number(declared) : null;
  if (expected !== null && expected > maximum)
    return { ok:false, reason:"content_length_exceeds_limit" };
  if (!request.body?.getReader)
    return { ok:false, reason:"body_stream_unavailable" };
  const reader = request.body.getReader();
  const capacity = expected === null ? maximum : expected;
  let bytes;
  try { bytes = new Uint8Array(capacity); }
  catch { try { reader.releaseLock(); } catch {} return { ok:false, reason:"body_buffer_allocation_failed" }; }
  let total = 0;
  try {
    while (true) {
      const {done,value}=await reader.read();
      if (done) break;
      if (total + value.byteLength > maximum ||
          (expected !== null && total + value.byteLength > expected)) {
        try { await reader.cancel(); } catch {}
        bytes.fill(0);
        return { ok:false, reason:"body_stream_exceeds_limit" };
      }
      bytes.set(value,total);
      total += value.byteLength;
    }
  } catch {
    bytes.fill(0);
    return { ok:false, reason:"body_stream_read_failed" };
  } finally { try { reader.releaseLock(); } catch {} }
  if (expected !== null && total !== expected) {
    bytes.fill(0);
    return { ok:false, reason:"content_length_mismatch" };
  }
  return { ok:true, bytes:bytes.subarray(0,total) };
}

function archiveHasTarget(entries, target) {
  const names = new Set(entries.map(name => String(name).toLowerCase()));
  const required = target.required.every(name => names.has(name.toLowerCase()));
  if (target === TARGETS.website) return required;
  return required &&
    target.settings.some(name => names.has(name.toLowerCase())) &&
    target.alternatives.some(name => names.has(name.toLowerCase()));
}

/**
 * B2-native verification path. It is isolated from legacy Source Intake tickets and
 * does not depend on DEVSTUDIO_API_ENABLED or mutate the source container.
 */
export async function handleB2RevisionRunnerRequest({
  request, env, verifyOidc = verifyGitHubActionsOidcToken,
  inspectorFactory = createB2SourceVaultInspector,
  workspaceFactory = createB2WorkspaceVault,
  artifactVaultFactory = createB2ArtifactVault,
  decrypt = decryptDvb2SourceBundle,
  inspectZip = inspectSourceZip
}) {
  if (!request || !env || !configured(env)) return unavailable();
  const url = new URL(request.url);
  if (url.search || url.hash) return reject("not_found", 404);
  const buildPaths = [BUILD_TICKET_PATH,NEXT_JOB_PATH,ANDROID_NEXT_JOB_PATH,ANDROID_BUILD_TICKET_PATH,ANDROID_BUILD_BUNDLE_PATH,ANDROID_SANDBOX_IMAGE_ATTESTATION_PATH,"/internal/b2-revision-runner/android-job-failure",RESULT_TICKET_PATH,ANDROID_RESULT_TICKET_PATH,BUILD_BUNDLE_PATH,BUILD_ARTIFACT_PATH,ARTIFACT_RECEIPT_PATH,BUILD_FAILURE_PATH,"/internal/b2-revision-runner/android-capsule-download","/internal/b2-revision-runner/android-capsule-sessions","/internal/b2-revision-runner/android-capsule-parts","/internal/b2-revision-runner/android-capsule-finalize","/internal/b2-revision-runner/android-artifact-sessions","/internal/b2-revision-runner/android-artifact-parts","/internal/b2-revision-runner/android-artifact-finalize"];
  if (buildPaths.includes(url.pathname) &&
      (env.B2_ARTIFACT_UPLOAD_ENABLED !== "true" ||
       typeof env.B2_ARTIFACT_APPLICATION_KEY_ID !== "string" || !env.B2_ARTIFACT_APPLICATION_KEY_ID ||
       typeof env.B2_ARTIFACT_APPLICATION_KEY !== "string" || !env.B2_ARTIFACT_APPLICATION_KEY ||
       typeof env.B2_ARTIFACT_EXPECTED_BUCKET_ID !== "string" || !env.B2_ARTIFACT_EXPECTED_BUCKET_ID ||
       typeof env.B2_ARTIFACT_EXPECTED_BUCKET_NAME !== "string" || !env.B2_ARTIFACT_EXPECTED_BUCKET_NAME))
    return unavailable();
  // The artifact vault uses the existing prefix-scoped combined key for
  // list/read-back when a separate reader key is not configured. Do not
  // require duplicate reader secrets here; createB2ArtifactVault enforces
  // listFiles + readFiles on the effective reader credential.



  // Persist a source-free synthetic validation receipt for the exact pinned Android image.
  if (url.pathname === ANDROID_SANDBOX_IMAGE_ATTESTATION_PATH) {
    if (request.method!=="POST") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-android-sandbox-image-validation.yml"));
    if (auth.response) return auth.response;
    const body=await readBoundedJson(request,2048);
    if (!body || typeof body!=="object" || Array.isArray(body) ||
        Object.keys(body).sort().join(",")!=="android_platform,build_tools_version,image_digest,image_ref,jdk_major,platform" ||
        body.image_ref!=="ghcr.io/cirruslabs/android-sdk:36@sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea" ||
        body.image_digest!=="sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea" ||
        body.platform!=="linux/amd64" || body.jdk_major!==21 ||
        body.android_platform!==36 || body.build_tools_version!=="36.0.0")
      return reject("android_sandbox_image_attestation_mismatch",422);
    const claims=auth.claims;
    if (claims.ref!=="refs/heads/main" || claims.environment!=="staging" ||
        claims.repositoryId!=="1488826638" || claims.ownerId!=="352497178")
      return reject("android_sandbox_image_attestation_identity_mismatch",403);
    try {
      const project=await env.DB.prepare(
        "SELECT project_id FROM projects WHERE slug='asettrack-android' AND status='active'"
      ).bind().first();
      if (!project?.project_id) return reject("active_android_project_not_found",404);
      const attestationId=crypto.randomUUID();
      const verifiedAt=new Date().toISOString();
      await env.DB.prepare(
        "INSERT INTO android_sandbox_image_attestations "+
        "(attestation_id,project_id,image_ref,image_digest,platform,jdk_major,android_platform,build_tools_version,"+
        "repository_id,owner_id,workflow_sha,workflow_ref,environment,run_id,run_attempt,status,verified_at) "+
        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'staging',?,?,'verified',?) "+
        "ON CONFLICT(image_digest,run_id,run_attempt) DO NOTHING"
      ).bind(attestationId,project.project_id,body.image_ref,body.image_digest,body.platform,
        body.jdk_major,body.android_platform,body.build_tools_version,claims.repositoryId,
        claims.ownerId,claims.workflowSha,claims.ref,claims.runId,Number(claims.runAttempt),verifiedAt).run();
      const persisted=await env.DB.prepare(
        "SELECT attestation_id,project_id,image_digest,status,verified_at FROM android_sandbox_image_attestations "+
        "WHERE project_id=? AND image_digest=? AND run_id=? AND run_attempt=? "+
        "AND repository_id=? AND owner_id=? AND workflow_sha=? AND workflow_ref='refs/heads/main' AND environment='staging' "+
        "AND platform='linux/amd64' AND jdk_major=21 AND android_platform=36 AND build_tools_version='36.0.0'"
      ).bind(project.project_id,body.image_digest,claims.runId,Number(claims.runAttempt),
        claims.repositoryId,claims.ownerId,claims.workflowSha).first();
      if (!persisted || persisted.image_digest!==body.image_digest || persisted.status!=="verified")
        return reject("android_sandbox_image_attestation_persistence_failed",503);
      return json(201,{status:"verified",attestation_id:persisted.attestation_id,
        image_digest:persisted.image_digest,platform:"linux/amd64",
        jdk_major:21,android_platform:36,build_tools_version:"36.0.0",
        verified_at:persisted.verified_at,idempotent:persisted.attestation_id!==attestationId});
    } catch { return unavailable(); }
  }

  // Android staging queue is isolated from Website admission and OIDC identity.
  // A single audited retry is allowed after a runner reports failure, but only
  // while the immutable source remains attested and no APK artifact was admitted.
  if (url.pathname === ANDROID_NEXT_JOB_PATH) {
    if (request.method!=="GET") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-android-staging.yml"));
    if (auth.response) return auth.response;
    let stage="queued_job_lookup";
    try {
      const eligible = "p.slug='asettrack-android' AND p.status='active' AND j.target='android-group' "+
        "AND e.name='staging' AND e.approval_required=1 "+
        "AND s.validation_level='archive_safety_required_paths' "+
        "AND s.archive_sha256=r.source_sha256 AND s.manifest_sha256=r.manifest_sha256 "+
        "AND r.source_object_key=s.container_object_key AND r.manifest_object_key=s.manifest_object_key "+
        "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 "+
        "AND EXISTS (SELECT 1 FROM android_sandbox_image_attestations i "+
        "WHERE i.project_id=p.project_id AND i.image_digest='sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea' "+
        "AND i.status='verified' AND i.repository_id='1488826638' AND i.owner_id='352497178' "+
        "AND i.workflow_ref='refs/heads/main' AND i.environment='staging' AND i.platform='linux/amd64' "+
        "AND i.jdk_major=21 AND i.android_platform=36 AND i.build_tools_version='36.0.0') ";
      const joins = "FROM jobs j INNER JOIN projects p ON p.project_id=j.project_id "+
        "INNER JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id "+
        "INNER JOIN revisions r ON r.project_id=j.project_id AND r.revision_id=j.revision_id "+
        "INNER JOIN source_vault_registrations s ON s.project_id=r.project_id AND s.revision_id=r.revision_id "+
        "INNER JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id ";
      const row=await env.DB.prepare(
        "SELECT j.job_id,j.project_id,j.revision_id,j.target FROM jobs j "+
        "INNER JOIN projects p ON p.project_id=j.project_id "+
        "INNER JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id "+
        "INNER JOIN revisions r ON r.project_id=j.project_id AND r.revision_id=j.revision_id "+
        "INNER JOIN source_vault_registrations s ON s.project_id=r.project_id AND s.revision_id=r.revision_id "+
        "INNER JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id "+
        "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 "+
        "AND EXISTS (SELECT 1 FROM android_sandbox_image_attestations i "+
        "WHERE i.project_id=p.project_id AND i.image_digest='sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea' "+
        "AND i.status='verified' AND i.repository_id='1488826638' AND i.owner_id='352497178' "+
        "AND i.workflow_ref='refs/heads/main' AND i.environment='staging' AND i.platform='linux/amd64' "+
        "AND i.jdk_major=21 AND i.android_platform=36 AND i.build_tools_version='36.0.0') "+
        "WHERE p.slug='asettrack-android' AND p.status='active' AND j.target='android-group' "+
        "AND j.status='queued' AND j.runner_run_id IS NULL AND e.name='staging' "+
        "AND e.approval_required=1 AND s.validation_level='archive_safety_required_paths' "+
        "AND s.archive_sha256=r.source_sha256 AND s.manifest_sha256=r.manifest_sha256 "+
        "AND r.source_object_key=s.container_object_key AND r.manifest_object_key=s.manifest_object_key "+
        "ORDER BY j.created_at ASC,j.job_id ASC LIMIT 1"
      ).bind().first();
      if (row) {
        const priorFailure=await env.DB.prepare(
          "SELECT json_extract(details_json,'$.run_id') AS previous_run_id, "+
          "CAST(json_extract(details_json,'$.run_attempt') AS INTEGER) AS previous_run_attempt "+
          "FROM audit_events WHERE resource_type='job' AND resource_id=? "+
          "AND action='build.android_b2_revision_job.failed' "+
          "ORDER BY created_at DESC,event_id DESC LIMIT 1"
        ).bind(row.job_id).first();
        if (priorFailure?.previous_run_id && Number.isSafeInteger(priorFailure.previous_run_attempt)) {
          const priorRequeue=await env.DB.prepare(
            "SELECT event_id FROM audit_events WHERE resource_type='job' AND resource_id=? "+
            "AND action='build.android_b2_revision_job.requeued' "+
            "AND json_extract(details_json,'$.previous_run_id')=? "+
            "AND CAST(json_extract(details_json,'$.previous_run_attempt') AS INTEGER)=? LIMIT 1"
          ).bind(row.job_id,priorFailure.previous_run_id,priorFailure.previous_run_attempt).first();
          if (!priorRequeue) {
            const repairEventId="android-b2-build-requeued:"+row.job_id+":"+auth.claims.runId+":"+auth.claims.runAttempt;
            const repairedAt=new Date().toISOString();
            await env.DB.prepare(
              "INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json) "+
              "SELECT ?,?,'build.android_b2_revision_job.requeued','job',?,?,? "+
              "WHERE EXISTS (SELECT 1 FROM jobs WHERE job_id=? AND status='queued' AND runner_run_id IS NULL) "+
              "AND NOT EXISTS (SELECT 1 FROM audit_events WHERE event_id=?)"
            ).bind(repairEventId,"github-actions:"+auth.claims.repositoryId+":"+auth.claims.runId+":"+auth.claims.runAttempt,
              row.job_id,row.project_id,JSON.stringify({revision_id:row.revision_id,target:"android-group",
                reason_code:"bounded_retry_audit_repair",previous_run_id:priorFailure.previous_run_id,
                previous_run_attempt:priorFailure.previous_run_attempt,run_id:auth.claims.runId,
                run_attempt:Number(auth.claims.runAttempt),requeued_at:repairedAt}),
              row.job_id,repairEventId).run();
            const repairCheck=await env.DB.prepare(
              "SELECT event_id FROM audit_events WHERE event_id=? AND action='build.android_b2_revision_job.requeued'"
            ).bind(repairEventId).first();
            if (!repairCheck) return reject("android_build_job_requeue_audit_repair_failed",503);
          }
        }
        return json(200,{job_id:row.job_id,revision_id:row.revision_id,target:row.target});
      }

      stage="failed_job_lookup";
      const failed=await env.DB.prepare(
        "SELECT j.job_id,j.project_id,j.revision_id,j.target,j.runner_run_id AS previous_run_id, "+
        "(SELECT CAST(json_extract(a3.details_json,'$.run_attempt') AS INTEGER) FROM audit_events a3 "+
        "WHERE a3.resource_type='job' AND a3.resource_id=j.job_id "+
        "AND a3.action='build.android_b2_revision_job.failed' "+
        "AND json_extract(a3.details_json,'$.run_id')=j.runner_run_id "+
        "ORDER BY a3.created_at DESC,a3.event_id DESC LIMIT 1) AS previous_run_attempt "+
        joins+
        "WHERE "+eligible+
        "AND j.status='failed' AND j.runner_run_id IS NOT NULL "+
        "AND EXISTS (SELECT 1 FROM audit_events a WHERE a.resource_type='job' "+
        "AND a.resource_id=j.job_id AND a.action='build.android_b2_revision_job.failed' "+
        "AND json_extract(a.details_json,'$.run_id')=j.runner_run_id) "+
        "AND (SELECT COUNT(*) FROM audit_events a2 WHERE a2.resource_type='job' "+
        "AND a2.resource_id=j.job_id AND a2.action='build.android_b2_revision_job.failed') < 5 "+
        "AND NOT EXISTS (SELECT 1 FROM android_b2_artifact_uploads u WHERE u.job_id=j.job_id) "+
        "ORDER BY j.created_at ASC,j.job_id ASC LIMIT 1"
      ).bind().first();
      if (!failed) return new Response(null,{status:204,headers:{"cache-control":"no-store"}});

      const claims=auth.claims;
      const requeuedAt=new Date().toISOString();
      const eventId="android-b2-build-requeued:"+failed.job_id+":"+claims.runId+":"+claims.runAttempt;
      stage="atomic_requeue";
      const requeue=await env.DB.batch([
        env.DB.prepare(
          "UPDATE jobs SET status='queued',runner_run_id=NULL,finished_at=NULL "+
          "WHERE job_id=? AND revision_id=? AND target='android-group' AND status='failed' "+
          "AND runner_run_id=? AND EXISTS (SELECT 1 FROM audit_events a WHERE a.resource_type='job' "+
          "AND a.resource_id=? AND a.action='build.android_b2_revision_job.failed' "+
          "AND json_extract(a.details_json,'$.run_id')=? "+
        "AND CAST(json_extract(a.details_json,'$.run_attempt') AS INTEGER)=?) "+
          "AND (SELECT COUNT(*) FROM audit_events a2 WHERE a2.resource_type='job' "+
          "AND a2.resource_id=? AND a2.action='build.android_b2_revision_job.failed') < 5 "+
          "AND NOT EXISTS (SELECT 1 FROM android_b2_artifact_uploads u WHERE u.job_id=?)"
        ).bind(failed.job_id,failed.revision_id,failed.previous_run_id,
          failed.job_id,failed.previous_run_id,failed.previous_run_attempt,
          failed.job_id,failed.job_id),
        env.DB.prepare(
          "INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json) "+
          "SELECT ?,?,'build.android_b2_revision_job.requeued','job',?,?,? "+
          "WHERE EXISTS (SELECT 1 FROM jobs WHERE job_id=? AND revision_id=? AND target='android-group' "+
          "AND status='queued' AND runner_run_id IS NULL) "+
          "AND NOT EXISTS (SELECT 1 FROM audit_events WHERE resource_type='job' AND resource_id=? "+
          "AND action='build.android_b2_revision_job.requeued' "+
          "AND json_extract(details_json,'$.previous_run_id')=? "+
          "AND CAST(json_extract(details_json,'$.previous_run_attempt') AS INTEGER)=?)"
        ).bind(eventId,"github-actions:"+claims.repositoryId+":"+claims.runId+":"+claims.runAttempt,
          failed.job_id,failed.project_id,JSON.stringify({revision_id:failed.revision_id,
            target:"android-group",reason_code:"bounded_automatic_retry",
            previous_run_id:failed.previous_run_id,previous_run_attempt:failed.previous_run_attempt,
            run_id:claims.runId,run_attempt:Number(claims.runAttempt),requeued_at:requeuedAt}),
          failed.job_id,failed.revision_id,failed.job_id,failed.previous_run_id,failed.previous_run_attempt)
      ]);
      if (!Array.isArray(requeue) || requeue.length!==2 || requeue.some(x=>x?.success===false))
        return reject("android_build_job_requeue_rejected",409);
      stage="verify_requeue";
      const persisted=await env.DB.prepare(
        "SELECT job_id FROM jobs WHERE job_id=? AND revision_id=? AND target='android-group' "+
        "AND status='queued' AND runner_run_id IS NULL"
      ).bind(failed.job_id,failed.revision_id).first();
      const audited=await env.DB.prepare(
        "SELECT event_id FROM audit_events WHERE event_id=? AND action='build.android_b2_revision_job.requeued'"
      ).bind(eventId).first();
      if (!persisted || !audited) return reject("android_build_job_requeue_persistence_failed",503);
      return json(200,{job_id:failed.job_id,revision_id:failed.revision_id,target:failed.target,
        requeued:true,previous_run_id:failed.previous_run_id});
    } catch (error) {
      const message=String(error?.message||"");
      const errorCode=/no such table/i.test(message)?"sql_missing_table":
        /no such column/i.test(message)?"sql_missing_column":
        /syntax error/i.test(message)?"sql_syntax":
        /constraint/i.test(message)?"sql_constraint":
        /database is locked/i.test(message)?"database_locked":
        /D1_ERROR/i.test(message)?"d1_error":"unknown";
      console.error("[DevStudio Android queue]",JSON.stringify({stage,errorCode}));
      return json(503,{error:"service_unavailable",diagnostic_code:"android_next_job_"+stage+"_"+errorCode});
    }
  }

  // Atomically claim only an attested Android staging job and issue its one-time
  // immutable B2 source-download ticket. This does not alter Website admission.
  if (url.pathname === ANDROID_BUILD_TICKET_PATH) {
    if (request.method!=="POST") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-android-staging.yml"));
    if (auth.response) return auth.response;
    const body=await readBoundedJson(request,2048);
    if (!body || typeof body!=="object" || Array.isArray(body) ||
        Object.keys(body).sort().join(",")!=="job_id,revision_id" ||
        typeof body.job_id!=="string" || !/^[A-Za-z0-9-]{16,64}$/.test(body.job_id) ||
        typeof body.revision_id!=="string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.revision_id))
      return reject("invalid_android_build_ticket_request");
    const claims=auth.claims;
    try {
      const row=await env.DB.prepare(
        "SELECT j.job_id,j.project_id,j.revision_id,j.target,r.source_sha256,r.manifest_sha256 "+
        "FROM jobs j INNER JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id "+
        "INNER JOIN revisions r ON r.project_id=j.project_id AND r.revision_id=j.revision_id "+
        "INNER JOIN source_vault_registrations s ON s.project_id=r.project_id AND s.revision_id=r.revision_id "+
        "INNER JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id "+
        "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 "+
        "AND EXISTS (SELECT 1 FROM android_sandbox_image_attestations i "+
        "WHERE i.project_id=p.project_id AND i.image_digest='sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea' "+
        "AND i.status='verified' AND i.repository_id='1488826638' AND i.owner_id='352497178' "+
        "AND i.workflow_ref='refs/heads/main' AND i.environment='staging' AND i.platform='linux/amd64' "+
        "AND i.jdk_major=21 AND i.android_platform=36 AND i.build_tools_version='36.0.0') "+
        "INNER JOIN projects p ON p.project_id=j.project_id "+
        "WHERE j.job_id=? AND j.revision_id=? AND j.target='android-group' AND j.status='queued' "+
        "AND j.runner_run_id IS NULL AND e.name='staging' AND e.approval_required=1 "+
        "AND s.validation_level='archive_safety_required_paths' "+
        "AND s.archive_sha256=r.source_sha256 AND s.manifest_sha256=r.manifest_sha256 "+
        "AND r.source_object_key=s.container_object_key AND r.manifest_object_key=s.manifest_object_key "+
        "AND p.slug='asettrack-android' AND p.status='active' "+
        "LIMIT 1"
      ).bind(body.job_id,body.revision_id).first();
      if (!row) return reject("verified_android_staging_job_not_found",404);
      const ticket=base64url(crypto.getRandomValues(new Uint8Array(32)));
      const ticketId=crypto.randomUUID();
      const ticketHash=await sha256Hex(new TextEncoder().encode(ticket));
      const failureTicket=base64url(crypto.getRandomValues(new Uint8Array(32)));
      const failureTicketId=crypto.randomUUID();
      const failureTicketHash=await sha256Hex(new TextEncoder().encode(failureTicket));
      const expiresAt=new Date(Date.now()+10*60*1000).toISOString();
      const failureExpiresAt=new Date(Date.now()+2*60*60*1000).toISOString();
      const results=await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO b2_revision_build_tickets "+
          "(ticket_id,ticket_sha256,ticket_kind,project_id,revision_id,job_id,target,source_sha256,"+
          "manifest_sha256,repository_id,owner_id,workflow_sha,workflow_ref,environment,run_id,run_attempt,expires_at) "+
          "VALUES(?,?,'build-download',?,?,?,?,?,?,?,?,?,?,'staging',?,?,?)"
        ).bind(ticketId,ticketHash,row.project_id,row.revision_id,row.job_id,row.target,
          row.source_sha256,row.manifest_sha256,claims.repositoryId,claims.ownerId,
          claims.workflowSha,claims.ref,claims.runId,Number(claims.runAttempt),expiresAt),
        env.DB.prepare(
          "UPDATE jobs SET status='running',runner_run_id=? WHERE job_id=? "+
          "AND status='queued' AND runner_run_id IS NULL"
        ).bind(claims.runId,row.job_id),
        env.DB.prepare(
          "INSERT INTO b2_revision_build_tickets "+
          "(ticket_id,ticket_sha256,ticket_kind,project_id,revision_id,job_id,target,source_sha256,"+
          "manifest_sha256,repository_id,owner_id,workflow_sha,workflow_ref,environment,run_id,run_attempt,expires_at) "+
          "VALUES(?,?,'job-failure',?,?,?,?,?,?,?,?,?,?,'staging',?,?,?)"
        ).bind(failureTicketId,failureTicketHash,row.project_id,row.revision_id,row.job_id,row.target,
          row.source_sha256,row.manifest_sha256,claims.repositoryId,claims.ownerId,
          claims.workflowSha,claims.ref,claims.runId,Number(claims.runAttempt),failureExpiresAt),
        env.DB.prepare(
          "INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json) "+
          "VALUES(?,?,?,?,?,?,?)"
        ).bind("android-b2-build-admitted:"+ticketId,
          "github-actions:"+claims.repositoryId+":"+claims.runId+":"+claims.runAttempt,
          "build.android_b2_revision_job.admitted","job",row.job_id,row.project_id,
          JSON.stringify({revision_id:row.revision_id,target:"android-group",run_id:claims.runId,
            run_attempt:Number(claims.runAttempt),source_sha256:row.source_sha256,
            manifest_sha256:row.manifest_sha256,ticket_id:ticketId}))
      ]);
      if (!Array.isArray(results) || results.length!==4 || results.some(x=>x?.success===false))
        return reject("android_build_ticket_admission_rejected",409);
      const persisted=await env.DB.prepare(
        "SELECT t.ticket_id,f.ticket_id AS failure_ticket_id,j.status,j.runner_run_id "+
        "FROM b2_revision_build_tickets t INNER JOIN jobs j ON j.job_id=t.job_id "+
        "INNER JOIN b2_revision_build_tickets f ON f.job_id=t.job_id AND f.ticket_kind='job-failure' "+
        "AND f.run_id=t.run_id AND f.run_attempt=t.run_attempt "+
        "WHERE t.ticket_id=? AND t.ticket_sha256=? AND f.ticket_id=? AND f.ticket_sha256=? "+
        "AND t.ticket_kind='build-download' AND t.target='android-group' "+
        "AND t.repository_id=? AND t.owner_id=? AND t.workflow_sha=? AND t.workflow_ref=? "+
        "AND t.environment='staging' AND t.run_id=? AND t.run_attempt=? "+
        "AND t.consumed_at IS NULL AND t.expires_at=? AND f.consumed_at IS NULL AND f.expires_at=?"
      ).bind(ticketId,ticketHash,failureTicketId,failureTicketHash,claims.repositoryId,
        claims.ownerId,claims.workflowSha,claims.ref,claims.runId,Number(claims.runAttempt),
        expiresAt,failureExpiresAt).first();
      if (!persisted || persisted.ticket_id!==ticketId ||
          persisted.failure_ticket_id!==failureTicketId || persisted.status!=="running" ||
          persisted.runner_run_id!==claims.runId)
        return reject("android_build_ticket_persistence_failed",503);
      return json(201,{ticket,ticket_id:ticketId,failure_ticket:failureTicket,
        failure_ticket_id:failureTicketId,ticket_kind:"build-download",
        target:"android-group",job_id:row.job_id,revision_id:row.revision_id,
        source_sha256:row.source_sha256,manifest_sha256:row.manifest_sha256,
        expires_at:expiresAt});
    } catch(error) {
      const reason=/^[A-Za-z0-9_]+$/.test(error?.message||"")?error.message:"android_build_ticket_issue_failed";
      return reject(reason,503);
    }
  }

  if (url.pathname === NEXT_JOB_PATH) {
    if (request.method!=="GET") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-website-staging.yml"));
    if (auth.response) return auth.response;
    try {
      const row=await env.DB.prepare(
        "SELECT j.job_id,j.revision_id,j.target FROM jobs j "+
        "INNER JOIN projects p ON p.project_id=j.project_id "+
        "INNER JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id "+
        "INNER JOIN revisions r ON r.project_id=j.project_id AND r.revision_id=j.revision_id "+
        "INNER JOIN source_vault_registrations s ON s.project_id=r.project_id AND s.revision_id=r.revision_id "+
        "INNER JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id "+
        "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 "+
        "WHERE p.slug='asettrack-website' AND p.status='active' AND j.target='website' "+
        "AND j.status='queued' AND j.runner_run_id IS NULL AND e.name='staging' "+
        "AND e.approval_required=1 AND s.validation_level='archive_safety_required_paths' "+
        "ORDER BY j.created_at ASC,j.job_id ASC LIMIT 1"
      ).bind().first();
      if (row) return json(200,{job_id:row.job_id,revision_id:row.revision_id,target:row.target});
      // Recover only a genuinely orphaned admission: the one-time source ticket
      // is still unconsumed and expired, and no immutable artifact receipt exists.
      // A runner that downloaded source has consumed its ticket and is never auto-requeued.
      const orphan = await env.DB.prepare(
        "SELECT j.job_id,j.revision_id,j.target,j.runner_run_id AS previous_run_id FROM jobs j "+
        "INNER JOIN projects p ON p.project_id=j.project_id "+
        "INNER JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id "+
        "INNER JOIN revisions r ON r.project_id=j.project_id AND r.revision_id=j.revision_id "+
        "INNER JOIN source_vault_registrations s ON s.project_id=r.project_id AND s.revision_id=r.revision_id "+
        "INNER JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id "+
        "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 "+
        "INNER JOIN b2_revision_build_tickets t ON t.job_id=j.job_id AND t.revision_id=j.revision_id "+
        "AND t.ticket_kind='build-download' AND t.run_id=j.runner_run_id "+
        "WHERE p.slug='asettrack-website' AND p.status='active' AND j.target='website' "+
        "AND j.status='running' AND j.runner_run_id IS NOT NULL AND e.name='staging' "+
        "AND e.approval_required=1 AND s.validation_level='archive_safety_required_paths' "+
        "AND t.expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now') "+
        "AND NOT EXISTS (SELECT 1 FROM b2_build_artifacts a WHERE a.job_id=j.job_id) "+
        "ORDER BY j.created_at ASC,j.job_id ASC LIMIT 1"
      ).bind().first();
      if (orphan) return json(200,{job_id:orphan.job_id,revision_id:orphan.revision_id,
        target:orphan.target,previous_run_id:orphan.previous_run_id});
      // A failed runner is recoverable only when its exact failure audit exists.
      // The scheduled runner will pass this stored run ID through the same
      // atomic reconciliation endpoint used for explicit recovery.
      const failed = await env.DB.prepare(
        "SELECT j.job_id,j.revision_id,j.target,j.runner_run_id AS previous_run_id FROM jobs j "+
        "INNER JOIN projects p ON p.project_id=j.project_id "+
        "INNER JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id "+
        "INNER JOIN revisions r ON r.project_id=j.project_id AND r.revision_id=j.revision_id "+
        "INNER JOIN source_vault_registrations s ON s.project_id=r.project_id AND s.revision_id=r.revision_id "+
        "INNER JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id "+
        "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 "+
        "WHERE p.slug='asettrack-website' AND p.status='active' AND j.target='website' "+
        "AND j.status='failed' AND j.runner_run_id IS NOT NULL AND e.name='staging' "+
        "AND e.approval_required=1 AND s.validation_level='archive_safety_required_paths' "+
        "AND EXISTS (SELECT 1 FROM audit_events a WHERE a.resource_type='job' "+
        "AND a.resource_id=j.job_id AND a.action='build.b2_revision_job.failed' "+
        "AND json_extract(a.details_json,'$.run_id')=j.runner_run_id) "+
        "AND NOT EXISTS (SELECT 1 FROM b2_build_artifacts a WHERE a.job_id=j.job_id) "+
        "ORDER BY j.created_at ASC,j.job_id ASC LIMIT 1"
      ).bind().first();
      if (!failed) return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
      return json(200,{job_id:failed.job_id,revision_id:failed.revision_id,
        target:failed.target,previous_run_id:failed.previous_run_id});
    } catch { return unavailable(); }
  }

  if (url.pathname === RECONCILE_BUILD_PATH) {
    if (request.method !== "POST") return reject("method_not_allowed",405);
    const auth = await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-website-staging.yml"));
    if (auth.response) return auth.response;
    const body = await readBoundedJson(request,2048);
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).sort().join(",") !== "job_id,previous_run_id,revision_id,target" ||
        typeof body.job_id !== "string" || !/^[A-Za-z0-9-]{16,64}$/.test(body.job_id) ||
        typeof body.revision_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.revision_id) ||
        typeof body.previous_run_id !== "string" || !/^\d{8,20}$/.test(body.previous_run_id) ||
        body.target !== "website" || body.previous_run_id === auth.claims.runId)
      return reject("invalid_stale_build_reconciliation_request");
    let reconcileStage = "lookup_stale_job";
    try {
      const stale = await env.DB.prepare(
        "SELECT j.job_id,j.project_id,j.revision_id,j.runner_run_id,j.status AS job_status,r.source_sha256,r.manifest_sha256 " +
        "FROM jobs j INNER JOIN revisions r ON r.project_id=j.project_id AND r.revision_id=j.revision_id " +
        "INNER JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id " +
        "INNER JOIN projects p ON p.project_id=j.project_id " +
        "WHERE j.job_id=? AND j.revision_id=? AND j.target='website' " +
        "AND j.status IN ('running','failed') AND j.runner_run_id=? " +
        "AND e.name='staging' AND e.approval_required=1 " +
        "AND p.slug='asettrack-website' AND p.status='active' " +
        "AND ((j.status='running' AND EXISTS (SELECT 1 FROM b2_revision_build_tickets t WHERE t.job_id=j.job_id " +
        "AND t.revision_id=j.revision_id AND t.ticket_kind='build-download' " +
        "AND t.run_id=? AND t.expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now'))) " +
        "OR (j.status='failed' AND EXISTS (SELECT 1 FROM audit_events a WHERE a.resource_type='job' " +
        "AND a.resource_id=j.job_id AND a.action='build.b2_revision_job.failed' " +
        "AND json_extract(a.details_json,'$.run_id')=?))) " +
        "AND NOT EXISTS (SELECT 1 FROM b2_build_artifacts a WHERE a.job_id=j.job_id)"
      ).bind(body.job_id,body.revision_id,body.previous_run_id,body.previous_run_id,body.previous_run_id).first();
      if (!stale) {
        // Read-only, fixed-code diagnostics identify which guard excluded this
        // exact job without exposing row values, audit JSON, or D1 errors.
        const diagnostic = await env.DB.prepare(
          "SELECT j.status AS job_status,j.runner_run_id, j.revision_id, j.target, " +
          "p.slug AS project_slug,p.status AS project_status,e.name AS environment_name,e.approval_required, " +
          "EXISTS(SELECT 1 FROM b2_revision_build_tickets t WHERE t.job_id=j.job_id " +
          "AND t.revision_id=j.revision_id AND t.ticket_kind='build-download' AND t.run_id=? " +
          "AND t.expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')) AS expired_ticket, " +
          "EXISTS(SELECT 1 FROM audit_events a WHERE a.resource_type='job' AND a.resource_id=j.job_id " +
          "AND a.action='build.b2_revision_job.failed' AND json_extract(a.details_json,'$.run_id')=?) AS failure_audit, " +
          "EXISTS(SELECT 1 FROM b2_build_artifacts a WHERE a.job_id=j.job_id) AS artifact_exists " +
          "FROM jobs j LEFT JOIN projects p ON p.project_id=j.project_id " +
          "LEFT JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id " +
          "WHERE j.job_id=? AND j.revision_id=? AND j.target='website' LIMIT 1"
        ).bind(body.previous_run_id,body.previous_run_id,body.job_id,body.revision_id).first();
        let diagnosticCode = "job_identity_not_found";
        if (diagnostic) {
          if (diagnostic.job_status !== "running" && diagnostic.job_status !== "failed") diagnosticCode = "job_status_not_reconcilable";
          else if (diagnostic.runner_run_id !== body.previous_run_id) diagnosticCode = "runner_run_id_mismatch";
          else if (diagnostic.project_slug !== "asettrack-website" || diagnostic.project_status !== "active") diagnosticCode = "project_not_eligible";
          else if (diagnostic.environment_name !== "staging" || Number(diagnostic.approval_required) !== 1) diagnosticCode = "staging_environment_not_eligible";
          else if (Number(diagnostic.artifact_exists) === 1) diagnosticCode = "artifact_already_exists";
          else if (diagnostic.job_status === "running" && Number(diagnostic.expired_ticket) !== 1) diagnosticCode = "expired_unconsumed_ticket_missing";
          else if (diagnostic.job_status === "failed" && Number(diagnostic.failure_audit) !== 1) diagnosticCode = "failure_audit_run_mismatch";
          else diagnosticCode = "reconciliation_guard_mismatch";
        }
        const expectedRunId = diagnostic && /^[0-9]{8,20}$/.test(String(diagnostic.runner_run_id || "")) ? String(diagnostic.runner_run_id) : null;
        return json(409,{error:"stale_website_staging_job_not_reconcilable",diagnostic_code:diagnosticCode,...(diagnosticCode === "runner_run_id_mismatch" && expectedRunId ? {expected_previous_run_id:expectedRunId} : {})});
      }
      const eventId = "b2-build-reconcile:"+body.job_id+":"+auth.claims.runId+":"+auth.claims.runAttempt;
      const now = new Date().toISOString();
      reconcileStage = "atomic_requeue_and_audit";
      const results = await env.DB.batch([
        env.DB.prepare("UPDATE jobs SET status='queued',runner_run_id=NULL,finished_at=NULL WHERE job_id=? " +
          "AND revision_id=? AND status=? AND runner_run_id=?")
          .bind(body.job_id,body.revision_id,stale.job_status,body.previous_run_id),
        env.DB.prepare("INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json) " +
          "VALUES(?,?,?,?,?,?,?)").bind(eventId,
            "github-actions:"+auth.claims.repositoryId+":"+auth.claims.runId+":"+auth.claims.runAttempt,
            "build.b2_revision_job.reconciled","job",body.job_id,stale.project_id,
            JSON.stringify({revision_id:body.revision_id,target:"website",
              previous_run_id:body.previous_run_id,reconciliation_run_id:auth.claims.runId,
              reason:stale.job_status==="failed"
                ?"verified_failed_runner_without_artifact"
                :"orphaned_expired_build_ticket_without_artifact"}))
      ]);
      // Expired or already-consumed one-time tickets remain immutable audit history.
      // They are never rewritten during reconciliation.
      if (!Array.isArray(results) || results.length !== 2 || results.some(result=>result?.success===false))
        return reject("b2_build_job_reconciliation_rejected",409);
      reconcileStage = "verify_requeued_job";
      const queued = await env.DB.prepare(
        "SELECT job_id FROM jobs WHERE job_id=? AND revision_id=? AND target='website' " +
        "AND status='queued' AND runner_run_id IS NULL"
      ).bind(body.job_id,body.revision_id).first();
      if (queued?.job_id !== body.job_id) return reject("b2_build_job_reconciliation_rejected",409);
      return json(200,{status:"reconciled",job_id:body.job_id,revision_id:body.revision_id,target:"website"});
    } catch {
      return json(503,{error:"b2_build_job_reconciliation_failed",diagnostic_code:"d1_reconcile_"+reconcileStage});
    }
  }

  if (url.pathname === BUILD_TICKET_PATH) {
    if (request.method !== "POST") return reject("method_not_allowed", 405);
    const expected = expectedOidc(env, "devstudio-b2-website-staging.yml");
    const auth = await authenticate(request, env, verifyOidc, expected);
    if (auth.response) return auth.response;
    const body = await readBoundedJson(request, 2048);
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).sort().join(",") !== "job_id,revision_id,target" ||
        typeof body.job_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.job_id) ||
        typeof body.revision_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.revision_id) ||
        body.target !== "website")
      return reject("invalid_b2_build_ticket_request");
    const claims = auth.claims;
    try {
      const row = await env.DB.prepare(
        "SELECT j.job_id,j.project_id,j.revision_id,j.target,r.source_sha256,r.manifest_sha256 " +
        "FROM jobs j INNER JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id " +
        "INNER JOIN revisions r ON r.project_id=j.project_id AND r.revision_id=j.revision_id " +
        "INNER JOIN source_vault_registrations s ON s.project_id=r.project_id AND s.revision_id=r.revision_id " +
        "INNER JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id " +
        "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 " +
        "INNER JOIN projects p ON p.project_id=j.project_id " +
        "WHERE j.job_id=? AND j.revision_id=? AND j.target='website' AND j.status='queued' " +
        "AND j.runner_run_id IS NULL AND e.name='staging' AND e.approval_required=1 " +
        "AND s.validation_level='archive_safety_required_paths' AND p.slug='asettrack-website' AND p.status='active'"
      ).bind(body.job_id, body.revision_id).first();
      if (!row) {
        // Return only a fixed diagnostic code; never expose project data or raw D1 errors.
        const state = await env.DB.prepare(
          "SELECT j.status AS job_status,j.runner_run_id,p.slug,p.status AS project_status," +
          "e.name AS environment_name,e.approval_required,s.validation_level," +
          "CASE WHEN v.verification_id IS NULL THEN 0 ELSE 1 END AS revision_verified " +
          "FROM jobs j " +
          "LEFT JOIN projects p ON p.project_id=j.project_id " +
          "LEFT JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id " +
          "LEFT JOIN revisions r ON r.project_id=j.project_id AND r.revision_id=j.revision_id " +
          "LEFT JOIN source_vault_registrations s ON s.project_id=r.project_id AND s.revision_id=r.revision_id " +
          "LEFT JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id " +
          "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 " +
          "WHERE j.job_id=? AND j.revision_id=? AND j.target='website' LIMIT 1"
        ).bind(body.job_id,body.revision_id).first();
        let diagnosticCode = "job_identity_not_found";
        if (state) {
          if (state.job_status !== "queued") {
            const knownStatuses = ["running","failed","succeeded","cancelled"];
            diagnosticCode = knownStatuses.includes(state.job_status)
              ? "job_status_" + state.job_status : "job_status_other";
          }
          else if (state.runner_run_id) diagnosticCode = "job_already_claimed";
          else if (state.slug !== "asettrack-website") diagnosticCode = "project_slug_mismatch";
          else if (state.project_status !== "active") diagnosticCode = "project_inactive";
          else if (state.environment_name !== "staging" || Number(state.approval_required) !== 1)
            diagnosticCode = "staging_environment_mismatch";
          else if (state.validation_level !== "archive_safety_required_paths")
            diagnosticCode = "b2_source_registration_not_eligible";
          else if (Number(state.revision_verified) !== 1) diagnosticCode = "revision_attestation_missing";
          else diagnosticCode = "build_admission_predicate_mismatch";
        }
        return json(404,{error:"verified_website_staging_job_not_found",diagnostic_code:diagnosticCode});
      }
      const ticket = base64url(crypto.getRandomValues(new Uint8Array(32)));
      const ticketId = crypto.randomUUID();
      const ticketHash = await sha256Hex(new TextEncoder().encode(ticket));
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      const statements = [
        env.DB.prepare(
          "INSERT INTO b2_revision_build_tickets " +
          "(ticket_id,ticket_sha256,ticket_kind,project_id,revision_id,job_id,target,source_sha256," +
          "manifest_sha256,repository_id,owner_id,workflow_sha,workflow_ref,environment,run_id,run_attempt,expires_at) " +
          "VALUES(?,?,'build-download',?,?,?,?,?,?,?,?,?,?,'staging',?,?,?)"
        ).bind(ticketId,ticketHash,row.project_id,row.revision_id,row.job_id,row.target,
          row.source_sha256,row.manifest_sha256,claims.repositoryId,claims.ownerId,
          claims.workflowSha,claims.ref,claims.runId,Number(claims.runAttempt),expiresAt),
        env.DB.prepare(
          "UPDATE jobs SET status='running',runner_run_id=? " +
          "WHERE job_id=? AND status='queued' AND runner_run_id IS NULL"
        ).bind(claims.runId,row.job_id),
        env.DB.prepare(
          "INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json) " +
          "VALUES(?,?,?,?,?,?,?)"
        ).bind("b2-build-admitted:"+ticketId,
          "github-actions:"+claims.repositoryId+":"+claims.runId+":"+claims.runAttempt,
          "build.b2_revision_job.admitted","job",row.job_id,row.project_id,
          JSON.stringify({revision_id:row.revision_id,target:"website",run_id:claims.runId,
            run_attempt:Number(claims.runAttempt),source_sha256:row.source_sha256,
            manifest_sha256:row.manifest_sha256,ticket_id:ticketId}))
      ];
      const results = await env.DB.batch(statements);
      if (!Array.isArray(results) || results.length !== 3 ||
          results.some(result => result?.success === false))
        return reject("b2_build_ticket_admission_rejected", 409);

      // D1 batch metadata is not a stable cross-runtime proof of affected rows.
      // Confirm the committed ticket and matching running job from durable state.
      // D1 batch is transactional, so a partial write cannot pass this read-back.
      const [persistedTicket, persistedJob] = await Promise.all([
        env.DB.prepare(
          "SELECT ticket_id FROM b2_revision_build_tickets " +
          "WHERE ticket_id=? AND ticket_sha256=? AND ticket_kind='build-download' " +
          "AND project_id=? AND revision_id=? AND job_id=? AND target='website' " +
          "AND source_sha256=? AND manifest_sha256=? AND repository_id=? AND owner_id=? " +
          "AND workflow_sha=? AND workflow_ref=? AND environment='staging' " +
          "AND run_id=? AND run_attempt=? AND consumed_at IS NULL AND expires_at=?"
        ).bind(ticketId,ticketHash,row.project_id,row.revision_id,row.job_id,
          row.source_sha256,row.manifest_sha256,claims.repositoryId,claims.ownerId,
          claims.workflowSha,claims.ref,claims.runId,Number(claims.runAttempt),expiresAt).first(),
        env.DB.prepare(
          "SELECT job_id FROM jobs WHERE job_id=? AND project_id=? AND revision_id=? " +
          "AND target='website' AND status='running' AND runner_run_id=?"
        ).bind(row.job_id,row.project_id,row.revision_id,claims.runId).first()
      ]);
      if (persistedTicket?.ticket_id !== ticketId || persistedJob?.job_id !== row.job_id)
        return reject("b2_build_ticket_admission_rejected", 409);
      return json(201,{ticket,ticket_id:ticketId,ticket_kind:"build-download",
        job_id:row.job_id,revision_id:row.revision_id,target:"website",
        source_sha256:row.source_sha256,manifest_sha256:row.manifest_sha256,
        expires_at:expiresAt});
    } catch (error) {
      const reason=/^[A-Za-z0-9_]+$/.test(error?.message||"")?error.message:"b2_build_ticket_admission_failed";
      return reject(reason,503);
    }
  }

  if (url.pathname === ANDROID_SOURCE_CANDIDATE_PATH) {
    if (request.method!=="POST") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-source-verification.yml"));
    if (auth.response) return auth.response;
    const body=await readBoundedJson(request,1024);
    if (!body || typeof body!=="object" || Array.isArray(body) ||
        body.target!=="android-group" ||
        !["target","revision_id,target"].includes(Object.keys(body).sort().join(",")) ||
        (Object.hasOwn(body,"revision_id") &&
          (typeof body.revision_id!=="string" ||
           !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.revision_id))))
      return reject("invalid_android_source_candidate_request");
    try {
      if (Object.hasOwn(body,"revision_id")) {
        const exact=await env.DB.prepare(
          "SELECT s.revision_id,s.archive_sha256 AS source_sha256,s.manifest_sha256,"+
          "s.archive_bytes,s.registered_at,"+
          "CASE WHEN EXISTS (SELECT 1 FROM revision_verifications v "+
          "WHERE v.project_id=s.project_id AND v.revision_id=s.revision_id "+
          "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256) "+
          "THEN 1 ELSE 0 END AS verified "+
          "FROM source_vault_registrations s "+
          "INNER JOIN revisions r ON r.project_id=s.project_id AND r.revision_id=s.revision_id "+
          "INNER JOIN projects p ON p.project_id=s.project_id "+
          "WHERE s.revision_id=? AND p.slug='asettrack-android' AND p.status='active' "+
          "AND s.validation_level='archive_safety_required_paths' "+
          "AND r.source_object_key=s.container_object_key AND r.source_sha256=s.archive_sha256 "+
          "AND r.manifest_object_key=s.manifest_object_key AND r.manifest_sha256=s.manifest_sha256"
        ).bind(body.revision_id).first();
        if (!exact) return reject("android_source_registration_not_found",404);
        return json(200,{target:"android-group",revision_id:exact.revision_id,
          source_sha256:exact.source_sha256,manifest_sha256:exact.manifest_sha256,
          archive_bytes:Number(exact.archive_bytes),registered_at:exact.registered_at,
          verification_status:Number(exact.verified)===1?"verified":"unverified"});
      }
      const row=await env.DB.prepare(
        "SELECT s.revision_id,s.archive_sha256 AS source_sha256,s.manifest_sha256,"+
        "s.archive_bytes,s.registered_at "+
        "FROM source_vault_registrations s "+
        "INNER JOIN revisions r ON r.project_id=s.project_id AND r.revision_id=s.revision_id "+
        "INNER JOIN projects p ON p.project_id=s.project_id "+
        "WHERE p.slug='asettrack-android' AND p.status='active' "+
        "AND s.validation_level='archive_safety_required_paths' "+
        "AND r.source_object_key=s.container_object_key AND r.source_sha256=s.archive_sha256 "+
        "AND r.manifest_object_key=s.manifest_object_key AND r.manifest_sha256=s.manifest_sha256 "+
        "AND NOT EXISTS (SELECT 1 FROM revision_verifications v "+
        "WHERE v.project_id=s.project_id AND v.revision_id=s.revision_id) "+
        "ORDER BY r.created_at DESC,s.registered_at DESC LIMIT 1"
      ).bind().first();
      if (!row) {
        const latest=await env.DB.prepare(
          "SELECT s.revision_id,s.validation_level,"+
          "CASE WHEN EXISTS (SELECT 1 FROM revision_verifications v "+
          "WHERE v.project_id=s.project_id AND v.revision_id=s.revision_id) THEN 1 ELSE 0 END AS verified "+
          "FROM source_vault_registrations s "+
          "INNER JOIN revisions r ON r.project_id=s.project_id AND r.revision_id=s.revision_id "+
          "INNER JOIN projects p ON p.project_id=s.project_id "+
          "WHERE p.slug='asettrack-android' AND p.status='active' "+
          "ORDER BY r.created_at DESC,s.registered_at DESC LIMIT 1"
        ).bind().first();
        if (!latest) return reject("android_source_registration_missing",404);
        if (Number(latest.verified)===1)
          return json(409,{error:"android_source_revision_already_verified",
            revision_id:latest.revision_id,verification_status:"verified"});
        if (latest.validation_level!=="archive_safety_required_paths")
          return reject("android_source_registration_not_eligible",409);
        return reject("android_source_registration_integrity_mismatch",409);
      }
      return json(200,{target:"android-group",revision_id:row.revision_id,
        source_sha256:row.source_sha256,manifest_sha256:row.manifest_sha256,
        archive_bytes:Number(row.archive_bytes),registered_at:row.registered_at});
    } catch { return unavailable(); }
  }

  if (url.pathname === ANDROID_PREFLIGHT_TICKET_PATH) {
    if (request.method !== "POST") return reject("method_not_allowed",405);
    const auth = await authenticate(request,env,verifyOidc);
    if (auth.response) return auth.response;
    const body = await readBoundedJson(request,2048);
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).join(",") !== "revision_id" ||
        typeof body.revision_id !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.revision_id))
      return reject("invalid_android_preflight_ticket_request");
    try {
      const row = await env.DB.prepare(
        "SELECT s.registration_id,s.project_id,s.revision_id,s.container_object_key,s.container_sha256,"+
        "s.container_bytes,s.archive_sha256,s.archive_bytes,s.manifest_object_key,s.manifest_sha256,"+
        "s.validation_level,r.source_object_key,r.source_sha256,r.manifest_object_key AS revision_manifest_key,"+
        "r.manifest_sha256 AS revision_manifest_sha,p.slug "+
        "FROM source_vault_registrations s "+
        "INNER JOIN revisions r ON r.project_id=s.project_id AND r.revision_id=s.revision_id "+
        "INNER JOIN projects p ON p.project_id=s.project_id "+
        "INNER JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id "+
        "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 "+
        "WHERE s.revision_id=? AND p.slug='asettrack-android' AND p.status='active' "+
        "AND s.validation_level='archive_safety_required_paths' "+
        "AND r.source_object_key=s.container_object_key AND r.source_sha256=s.archive_sha256 "+
        "AND r.manifest_object_key=s.manifest_object_key AND r.manifest_sha256=s.manifest_sha256"
      ).bind(body.revision_id).first();
      if (!row) return reject("verified_android_b2_revision_not_found",404);
      const claims=auth.claims;
      const ticket=base64url(crypto.getRandomValues(new Uint8Array(32)));
      const ticketId=crypto.randomUUID();
      const ticketHash=await sha256Hex(new TextEncoder().encode(ticket));
      const expiresAt=new Date(Date.now()+10*60*1000).toISOString();
      await env.DB.prepare(
        "INSERT INTO android_dependency_preflight_tickets "+
        "(ticket_id,ticket_sha256,registration_id,project_id,revision_id,target,"+
        "container_object_key,container_sha256,container_bytes,source_sha256,archive_bytes,"+
        "manifest_object_key,manifest_sha256,repository_id,owner_id,workflow_sha,workflow_ref,"+
        "environment,run_id,run_attempt,expires_at) "+
        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
      ).bind(ticketId,ticketHash,row.registration_id,row.project_id,row.revision_id,"android-group",
        row.container_object_key,row.container_sha256,row.container_bytes,row.archive_sha256,row.archive_bytes,
        row.manifest_object_key,row.manifest_sha256,claims.repositoryId,claims.ownerId,claims.workflowSha,
        claims.ref,claims.environment,claims.runId,Number(claims.runAttempt),expiresAt).run();
      const persisted=await env.DB.prepare(
        "SELECT ticket_id FROM android_dependency_preflight_tickets WHERE ticket_id=? AND ticket_sha256=? "+
        "AND registration_id=? AND project_id=? AND revision_id=? AND target='android-group' "+
        "AND repository_id=? AND owner_id=? AND workflow_sha=? AND workflow_ref=? AND environment=? "+
        "AND run_id=? AND run_attempt=? AND consumed_at IS NULL AND expires_at=?"
      ).bind(ticketId,ticketHash,row.registration_id,row.project_id,row.revision_id,
        claims.repositoryId,claims.ownerId,claims.workflowSha,claims.ref,claims.environment,
        claims.runId,Number(claims.runAttempt),expiresAt).first();
      if (persisted?.ticket_id!==ticketId) return reject("android_preflight_ticket_issue_rejected",409);
      return json(201,{ticket,ticket_id:ticketId,ticket_kind:"android-dependency-preflight-download",
        revision_id:row.revision_id,target:"android-group",source_sha256:row.archive_sha256,
        manifest_sha256:row.manifest_sha256,expires_at:expiresAt});
    } catch(error) {
      const reason=/^[A-Za-z0-9_]+$/.test(error?.message||"")?error.message:"android_preflight_ticket_issue_failed";
      return reject(reason,503);
    }
  }

  if (url.pathname === TICKET_PATH) {
    if (request.method !== "POST") return reject("method_not_allowed", 405);
    const auth = await authenticate(request, env, verifyOidc);
    if (auth.response) return auth.response;
    const body = await readBoundedJson(request, 2048);
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).sort().join(",") !== "revision_id,target" ||
        typeof body.revision_id !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.revision_id) ||
        !Object.hasOwn(TARGETS, body.target))
      return reject("invalid_b2_revision_ticket_request");
    const target = body.target;
    const expectedSlug = TARGETS[target].slug;
    const claims = auth.claims;
    try {
      const row = await env.DB.prepare(
        "SELECT s.registration_id,s.project_id,s.revision_id,s.container_object_key,s.container_sha256," +
        "s.container_bytes,s.archive_sha256,s.archive_bytes,s.manifest_object_key,s.manifest_sha256," +
        "s.validation_level,r.source_object_key,r.source_sha256,r.manifest_object_key AS revision_manifest_key," +
        "r.manifest_sha256 AS revision_manifest_sha,p.slug " +
        "FROM source_vault_registrations s " +
        "INNER JOIN revisions r ON r.project_id=s.project_id AND r.revision_id=s.revision_id " +
        "INNER JOIN projects p ON p.project_id=s.project_id " +
        "WHERE s.revision_id=? AND p.slug=? AND p.status='active' " +
        "AND s.validation_level='archive_safety_required_paths' " +
        "AND r.source_object_key=s.container_object_key AND r.source_sha256=s.archive_sha256 " +
        "AND r.manifest_object_key=s.manifest_object_key AND r.manifest_sha256=s.manifest_sha256 " +
        "AND NOT EXISTS (SELECT 1 FROM revision_verifications v WHERE v.project_id=s.project_id AND v.revision_id=s.revision_id)"
      ).bind(body.revision_id, expectedSlug).first();
      if (!row) return reject("registered_unverified_b2_revision_not_found", 404);
      const ticket = base64url(crypto.getRandomValues(new Uint8Array(32)));
      const ticketId = crypto.randomUUID();
      const ticketHash = await sha256Hex(new TextEncoder().encode(ticket));
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      await env.DB.prepare(
        "INSERT INTO source_revision_access_tickets " +
        "(ticket_id,ticket_sha256,ticket_kind,registration_id,project_id,revision_id,target," +
        "container_object_key,container_sha256,container_bytes,source_sha256,archive_bytes," +
        "manifest_object_key,manifest_sha256,repository_id,owner_id,workflow_sha,workflow_ref," +
        "environment,run_id,run_attempt,expires_at) " +
        "VALUES(?,?,'verify-download',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
      ).bind(
        ticketId, ticketHash, row.registration_id, row.project_id, row.revision_id,
        target, row.container_object_key, row.container_sha256, row.container_bytes,
        row.archive_sha256, row.archive_bytes, row.manifest_object_key, row.manifest_sha256,
        claims.repositoryId, claims.ownerId, claims.workflowSha, claims.ref,
        claims.environment, claims.runId, Number(claims.runAttempt), expiresAt
      ).run();

      // D1 result metadata can vary across runtime/API versions. The durable row is
      // the authority: confirm the exact one-time ticket was persisted with every
      // authenticated workflow and immutable revision field before releasing it.
      const persistedTicket = await env.DB.prepare(
        "SELECT ticket_id FROM source_revision_access_tickets " +
        "WHERE ticket_id=? AND ticket_sha256=? AND registration_id=? AND project_id=? " +
        "AND revision_id=? AND target=? AND repository_id=? AND owner_id=? AND workflow_sha=? " +
        "AND workflow_ref=? AND environment=? AND run_id=? AND run_attempt=? " +
        "AND consumed_at IS NULL AND expires_at=?"
      ).bind(
        ticketId, ticketHash, row.registration_id, row.project_id, row.revision_id,
        target, claims.repositoryId, claims.ownerId, claims.workflowSha, claims.ref,
        claims.environment, claims.runId, Number(claims.runAttempt), expiresAt
      ).first();
      if (persistedTicket?.ticket_id !== ticketId)
        return reject("b2_revision_ticket_issue_rejected", 409);
      return json(201, {
        ticket, ticket_id: ticketId, ticket_kind: "verify-download", revision_id: row.revision_id,
        target, source_sha256: row.archive_sha256, manifest_sha256: row.manifest_sha256,
        expires_at: expiresAt
      });
    } catch (error) {
      const reason = /^[A-Za-z0-9_]+$/.test(error?.message || "") ? error.message : "b2_revision_ticket_issue_failed";
      return reject(reason, 503);
    }
  }

  if (url.pathname === ARTIFACT_RECEIPT_PATH) {
    if (request.method!=="POST") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-artifact-receipt-check.yml"));
    if (auth.response) return auth.response;
    const body=await readBoundedJson(request,2048);
    if (!body || typeof body!=="object" || Array.isArray(body) ||
        Object.keys(body).sort().join(",")!=="artifact_run_attempt,artifact_run_id,job_id,revision_id" ||
        typeof body.job_id!=="string" || !/^[A-Za-z0-9-]{16,64}$/.test(body.job_id) ||
        typeof body.revision_id!=="string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.revision_id) ||
        typeof body.artifact_run_id!=="string" || !/^[0-9]{8,20}$/.test(body.artifact_run_id) ||
        typeof body.artifact_run_attempt!=="string" || !/^[1-9][0-9]{0,2}$/.test(body.artifact_run_attempt) ||
        Number(body.artifact_run_attempt)>100)
      return reject("invalid_b2_artifact_receipt_request");
    try {
      const row=await env.DB.prepare(
        "SELECT a.artifact_id,a.object_key,a.sha256,a.manifest_sha256,a.byte_length,a.content_type,"+
        "a.file_name,a.run_id,a.run_attempt,a.readback_verified_at "+
        "FROM b2_build_artifacts a INNER JOIN jobs j ON j.job_id=a.job_id "+
        "INNER JOIN projects p ON p.project_id=a.project_id "+
        "INNER JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id "+
        "INNER JOIN revisions r ON r.project_id=a.project_id AND r.revision_id=a.revision_id "+
        "INNER JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id "+
        "WHERE a.job_id=? AND a.revision_id=? AND a.target='website' AND a.run_id=? AND a.run_attempt=? "+
        "AND j.status='succeeded' AND j.runner_run_id=a.run_id "+
        "AND j.artifact_object_key=a.object_key AND j.artifact_sha256=a.sha256 "+
        "AND p.slug='asettrack-website' AND p.status='active' "+
        "AND e.name='staging' AND e.approval_required=1 "+
        "AND a.manifest_sha256=r.manifest_sha256 "+
        "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 "+
        "AND EXISTS (SELECT 1 FROM audit_events au WHERE au.resource_type='artifact' "+
        "AND au.resource_id=a.artifact_id AND au.action='build.artifact.readback_verified' "+
        "AND json_extract(au.details_json,'$.run_id')=a.run_id "+
        "AND json_extract(au.details_json,'$.run_attempt')=a.run_attempt)"
      ).bind(body.job_id,body.revision_id,body.artifact_run_id,Number(body.artifact_run_attempt)).first();
      if (!row) return reject("verified_b2_artifact_receipt_not_found",404);
      return json(200,{status:"succeeded",artifact_id:row.artifact_id,job_id:body.job_id,
        revision_id:body.revision_id,object_key:row.object_key,sha256:row.sha256,
        manifest_sha256:row.manifest_sha256,byte_length:row.byte_length,
        content_type:row.content_type,file_name:row.file_name,run_id:row.run_id,
        run_attempt:Number(row.run_attempt),readback_verified_at:row.readback_verified_at,
        readback_verified:true,immutable:true});
    } catch { return unavailable(); }
  }


  // Read-only Android receipt verifier for Build Center acceptance.
  if (url.pathname === "/internal/b2-revision-runner/android-artifact-receipt") {
    if (request.method!=="POST") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-artifact-receipt-check.yml"));
    if (auth.response) return auth.response;
    const body=await readBoundedJson(request,2048);
    if (!body || typeof body!=="object" || Array.isArray(body) ||
        Object.keys(body).sort().join(",")!=="artifact_run_attempt,artifact_run_id,job_id,revision_id" ||
        typeof body.job_id!=="string" || !/^[A-Za-z0-9-]{16,64}$/.test(body.job_id) ||
        typeof body.revision_id!=="string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.revision_id) ||
        typeof body.artifact_run_id!=="string" || !/^[0-9]{8,20}$/.test(body.artifact_run_id) ||
        typeof body.artifact_run_attempt!=="string" || !/^[1-9][0-9]{0,2}$/.test(body.artifact_run_attempt) ||
        Number(body.artifact_run_attempt)>100)
      return reject("invalid_android_artifact_receipt_request");
    try {
      const row=await env.DB.prepare(
        "SELECT u.upload_id,u.object_key,u.expected_sha256,u.expected_bytes,u.content_type,"+
        "u.file_name,u.run_id,u.run_attempt,u.readback_verified_at "+
        "FROM android_b2_artifact_uploads u INNER JOIN jobs j ON j.job_id=u.job_id "+
        "INNER JOIN projects p ON p.project_id=u.project_id "+
        "INNER JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id "+
        "INNER JOIN revisions r ON r.project_id=u.project_id AND r.revision_id=u.revision_id "+
        "INNER JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id "+
        "WHERE u.job_id=? AND u.revision_id=? AND u.run_id=? AND u.run_attempt=? "+
        "AND u.status='verified' AND u.readback_verified_at IS NOT NULL "+
        "AND j.status='succeeded' AND j.runner_run_id=u.run_id "+
        "AND j.artifact_object_key=u.object_key AND j.artifact_sha256=u.expected_sha256 "+
        "AND j.target='android-group' AND p.slug='asettrack-android' AND p.status='active' "+
        "AND e.name='staging' AND e.approval_required=1 "+
        "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 "+
        "AND EXISTS (SELECT 1 FROM audit_events au WHERE au.resource_type='android_b2_artifact_upload' "+
        "AND au.resource_id=u.upload_id AND au.action='build.android_b2_artifact.readback_verified' "+
        "AND json_extract(au.details_json,'$.run_id')=u.run_id "+
        "AND json_extract(au.details_json,'$.run_attempt')=u.run_attempt)"
      ).bind(body.job_id,body.revision_id,body.artifact_run_id,Number(body.artifact_run_attempt)).first();
      if (!row) return reject("verified_android_b2_artifact_receipt_not_found",404);
      return json(200,{status:"succeeded",artifact_id:row.upload_id,job_id:body.job_id,
        revision_id:body.revision_id,object_key:row.object_key,sha256:row.expected_sha256,
        byte_length:row.expected_bytes,content_type:row.content_type,file_name:row.file_name,
        run_id:row.run_id,run_attempt:Number(row.run_attempt),
        readback_verified_at:row.readback_verified_at,readback_verified:true,immutable:true});
    } catch { return unavailable(); }
  }

  // Android-only multipart session admission. Website's single-request 50 MiB route is untouched.


  // Deliver only a fully read-back-verified capsule for the exact attested source.
  if (url.pathname === "/internal/b2-revision-runner/android-capsule-download") {
    if (request.method!=="POST") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-android-staging.yml"));
    if (auth.response) return auth.response;
    const body=await readBoundedJson(request,2048);
    if (!body || typeof body!=="object" || Array.isArray(body) ||
        Object.keys(body).sort().join(",")!=="job_id,revision_id" ||
        typeof body.job_id!=="string" || !/^[A-Za-z0-9-]{16,64}$/.test(body.job_id) ||
        typeof body.revision_id!=="string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.revision_id))
      return reject("invalid_android_capsule_download_request");
    try {
      const capsule=await env.DB.prepare(
        "SELECT c.capsule_id,c.project_id,c.revision_id,c.source_sha256,c.manifest_sha256,"+
        "c.b2_file_id,c.capsule_sha256,c.expected_bytes,c.readback_verified_at,"+
        "r.source_sha256 AS revision_source_sha256,r.manifest_sha256 AS revision_manifest_sha256 "+
        "FROM android_dependency_capsules c "+
        "INNER JOIN projects p ON p.project_id=c.project_id "+
        "INNER JOIN revisions r ON r.project_id=c.project_id AND r.revision_id=c.revision_id "+
        "INNER JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id "+
        "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 "+
        "INNER JOIN jobs j ON j.project_id=c.project_id AND j.revision_id=c.revision_id "+
        "INNER JOIN b2_revision_build_tickets t ON t.job_id=j.job_id AND t.revision_id=j.revision_id "+
        "AND t.ticket_kind='build-download' AND t.run_id=? AND t.run_attempt=? AND t.consumed_at IS NOT NULL "+
        "WHERE c.revision_id=? AND j.job_id=? AND j.target='android-group' "+
        "AND j.status='running' AND j.runner_run_id=? AND c.status='verified' "+
        "AND c.readback_verified_at IS NOT NULL AND p.slug='asettrack-android' AND p.status='active' "+
        "AND c.source_sha256=r.source_sha256 AND c.manifest_sha256=r.manifest_sha256 "+
        "LIMIT 1"
      ).bind(auth.claims.runId,Number(auth.claims.runAttempt),body.revision_id,
        body.job_id,auth.claims.runId).first();
      if (!capsule || capsule.source_sha256!==capsule.revision_source_sha256 ||
          capsule.manifest_sha256!==capsule.revision_manifest_sha256)
        return reject("verified_android_dependency_capsule_not_found",404);
      const vault=await artifactVaultFactory({
        applicationKeyId:env.B2_ARTIFACT_APPLICATION_KEY_ID,
        applicationKey:env.B2_ARTIFACT_APPLICATION_KEY,
        readerApplicationKeyId:env.B2_ARTIFACT_READ_APPLICATION_KEY_ID,
        readerApplicationKey:env.B2_ARTIFACT_READ_APPLICATION_KEY,
        expectedBucketId:env.B2_ARTIFACT_EXPECTED_BUCKET_ID,
        expectedBucketName:env.B2_ARTIFACT_EXPECTED_BUCKET_NAME
      });
      const downloaded=await vault.downloadLargeFile({
        fileId:capsule.b2_file_id,maximumBytes:capsule.expected_bytes
      });
      if (!downloaded?.body || downloaded.contentLength!==capsule.expected_bytes)
        return reject("android_capsule_download_size_mismatch",502);
      return new Response(downloaded.body,{status:200,headers:{
        "content-type":"application/zip",
        "content-length":String(capsule.expected_bytes),
        "content-disposition":'attachment; filename="android-dependency-capsule.zip"',
        "x-capsule-id":capsule.capsule_id,
        "x-capsule-sha256":capsule.capsule_sha256,
        "x-source-sha256":capsule.source_sha256,
        "x-manifest-sha256":capsule.manifest_sha256,
        "cache-control":"no-store","x-content-type-options":"nosniff",
        "referrer-policy":"no-referrer"
      }});
    } catch(error) {
      const reason=/^[A-Za-z0-9_]+$/.test(error?.message||"")?error.message:"android_capsule_download_failed";
      console.error("[DevStudio Android capsule download]",JSON.stringify({errorCode:reason}));
      return json(503,{error:"android_capsule_download_unavailable",diagnostic_code:reason});
    }
  }

  // Store a revision-bound dependency capsule in the private B2 artifact prefix.
  if (url.pathname === "/internal/b2-revision-runner/android-capsule-sessions") {
    if (request.method!=="POST") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-source-verification.yml"));
    if (auth.response) return auth.response;
    const body=await readBoundedJson(request,4096);
    if (!body || typeof body!=="object" || Array.isArray(body) ||
        Object.keys(body).sort().join(",")!=="expected_bytes,expected_sha256,part_count,revision_id" ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.revision_id || "") ||
        !/^[a-f0-9]{64}$/.test(body.expected_sha256 || "") ||
        !Number.isSafeInteger(body.expected_bytes) || body.expected_bytes<1 || body.expected_bytes>1342177280 ||
        !Number.isSafeInteger(body.part_count) || body.part_count<1 || body.part_count>10000 ||
        body.expected_bytes<(body.part_count-1)*5*1024*1024+1 ||
        body.expected_bytes>body.part_count*100*1024*1024)
      return reject("invalid_android_capsule_session_request");
    const claims=auth.claims;
    let started=null;
    try {
      const row=await env.DB.prepare(
        "SELECT s.project_id,s.revision_id,s.archive_sha256 AS source_sha256,s.manifest_sha256,"+
        "r.source_sha256 AS revision_source_sha256,r.manifest_sha256 AS revision_manifest_sha256 "+
        "FROM source_vault_registrations s "+
        "INNER JOIN revisions r ON r.project_id=s.project_id AND r.revision_id=s.revision_id "+
        "INNER JOIN projects p ON p.project_id=s.project_id "+
        "INNER JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id "+
        "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 "+
        "WHERE s.revision_id=? AND p.slug='asettrack-android' AND p.status='active' "+
        "AND s.validation_level='archive_safety_required_paths' "+
        "AND r.source_object_key=s.container_object_key AND r.source_sha256=s.archive_sha256 "+
        "AND r.manifest_object_key=s.manifest_object_key AND r.manifest_sha256=s.manifest_sha256"
      ).bind(body.revision_id).first();
      if (!row || row.source_sha256!==row.revision_source_sha256 ||
          row.manifest_sha256!==row.revision_manifest_sha256)
        return reject("verified_android_capsule_source_revision_not_found",404);
      const prior=await env.DB.prepare(
        "SELECT capsule_id,object_key,expected_bytes FROM android_dependency_capsules "+
        "WHERE revision_id=? AND source_sha256=? AND manifest_sha256=? "+
        "AND capsule_sha256=? AND expected_bytes=? AND status='verified' "+
        "AND readback_verified_at IS NOT NULL ORDER BY readback_verified_at DESC LIMIT 1"
      ).bind(row.revision_id,row.source_sha256,row.manifest_sha256,
        body.expected_sha256,body.expected_bytes).first();
      if (prior) return json(200,{status:"verified",capsule_id:prior.capsule_id,
        revision_id:row.revision_id,object_key:prior.object_key,
        capsule_sha256:body.expected_sha256,expected_bytes:body.expected_bytes,
        readback_verified:true,idempotent:true});
      const capsuleId=crypto.randomUUID();
      const objectName="devstudio/artifacts/"+row.project_id+"/dependency-capsules/"+
        row.revision_id+"-"+capsuleId+"-"+body.expected_sha256+".zip";
      const vault=await artifactVaultFactory({
        applicationKeyId:env.B2_ARTIFACT_APPLICATION_KEY_ID,
        applicationKey:env.B2_ARTIFACT_APPLICATION_KEY,
        readerApplicationKeyId:env.B2_ARTIFACT_READ_APPLICATION_KEY_ID,
        readerApplicationKey:env.B2_ARTIFACT_READ_APPLICATION_KEY,
        expectedBucketId:env.B2_ARTIFACT_EXPECTED_BUCKET_ID,
        expectedBucketName:env.B2_ARTIFACT_EXPECTED_BUCKET_NAME
      });
      started=await vault.startLargeFile({objectName,contentType:"application/zip",expectedBytes:body.expected_bytes});
      await env.DB.prepare(
        "INSERT INTO android_dependency_capsules "+
        "(capsule_id,project_id,revision_id,source_sha256,manifest_sha256,b2_file_id,object_key,"+
        "capsule_sha256,expected_bytes,part_count,repository_id,owner_id,workflow_sha,workflow_ref,"+
        "environment,run_id,run_attempt,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'staging',?,?,'uploading')"
      ).bind(capsuleId,row.project_id,row.revision_id,row.source_sha256,row.manifest_sha256,
        started.fileId,objectName,body.expected_sha256,body.expected_bytes,body.part_count,
        claims.repositoryId,claims.ownerId,claims.workflowSha,claims.ref,claims.runId,
        Number(claims.runAttempt)).run();
      const persisted=await env.DB.prepare(
        "SELECT capsule_id FROM android_dependency_capsules WHERE capsule_id=? AND project_id=? "+
        "AND revision_id=? AND b2_file_id=? AND object_key=? AND capsule_sha256=? "+
        "AND status='uploading' AND run_id=? AND run_attempt=?"
      ).bind(capsuleId,row.project_id,row.revision_id,started.fileId,objectName,
        body.expected_sha256,claims.runId,Number(claims.runAttempt)).first();
      if (persisted?.capsule_id!==capsuleId) return reject("android_capsule_session_persistence_failed",503);
      return json(201,{status:"uploading",capsule_id:capsuleId,revision_id:row.revision_id,
        part_count:body.part_count,expected_bytes:body.expected_bytes,
        capsule_sha256:body.expected_sha256,object_key:objectName});
    } catch(error) {
      const reason=/^[A-Za-z0-9_]+$/.test(error?.message||"")?error.message:"android_capsule_session_start_failed";
      console.error("[DevStudio Android capsule session]",JSON.stringify({errorCode:reason,b2_file_started:!!started}));
      return json(503,{error:"android_capsule_session_unavailable",diagnostic_code:reason});
    }
  }

  if (url.pathname === "/internal/b2-revision-runner/android-artifact-sessions") {
    if (request.method!=="POST") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-android-staging.yml"));
    if (auth.response) return auth.response;
    const ticket=ticketBearer(new Request(request.url,{headers:{
      "x-b2-revision-ticket":request.headers.get("x-b2-build-ticket") || ""
    }}));
    if (!ticket) return reject("unauthorized",401);
    const body=await readBoundedJson(request,4096);
    if (!body || typeof body!=="object" || Array.isArray(body) ||
        Object.keys(body).sort().join(",")!=="content_type,expected_bytes,expected_sha256,file_name,job_id,part_count,revision_id" ||
        !/^[A-Za-z0-9-]{16,64}$/.test(body.job_id || "") ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.revision_id || "") ||
        !/^[a-f0-9]{64}$/.test(body.expected_sha256 || "") ||
        !Number.isSafeInteger(body.expected_bytes) || body.expected_bytes<1 || body.expected_bytes>1342177280 ||
        !Number.isSafeInteger(body.part_count) || body.part_count<1 || body.part_count>10000 ||
        body.expected_bytes < (body.part_count-1)*5*1024*1024+1 ||
        body.expected_bytes > body.part_count*100*1024*1024 ||
        !["application/zip","application/vnd.android.package-archive"].includes(body.content_type) ||
        typeof body.file_name!=="string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}\.(apk|zip)$/.test(body.file_name))
      return reject("invalid_android_artifact_session_request");
    if ((body.content_type==="application/vnd.android.package-archive" && !body.file_name.toLowerCase().endsWith(".apk")) ||
        (body.content_type==="application/zip" && !body.file_name.toLowerCase().endsWith(".zip")))
      return reject("android_artifact_file_type_mismatch");
    const claims=auth.claims;
    const ticketHash=await sha256Hex(new TextEncoder().encode(ticket));
    let started=null;
    try {
      const row=await env.DB.prepare(
        "SELECT t.ticket_id,t.project_id,t.revision_id,t.job_id,t.target,t.source_sha256,t.manifest_sha256,"+
        "t.repository_id,t.owner_id,t.workflow_sha,t.workflow_ref,t.environment,t.run_id,t.run_attempt,"+
        "j.status AS job_status,j.runner_run_id,r.source_sha256 AS revision_source_sha256,"+
        "r.manifest_sha256 AS revision_manifest_sha256,v.source_sha256 AS verified_source_sha256,"+
        "v.manifest_sha256 AS verified_manifest_sha256 "+
        "FROM b2_revision_build_tickets t INNER JOIN jobs j ON j.job_id=t.job_id "+
        "INNER JOIN revisions r ON r.project_id=t.project_id AND r.revision_id=t.revision_id "+
        "INNER JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id "+
        "WHERE t.ticket_sha256=? AND t.ticket_kind='artifact-upload' AND t.consumed_at IS NULL "+
        "AND t.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')"
      ).bind(ticketHash).first();
      if (!row) return reject("android_artifact_ticket_not_found_or_expired",404);
      if (row.target!=="android-group" || row.job_status!=="running" || row.runner_run_id!==claims.runId ||
          row.repository_id!==claims.repositoryId || row.owner_id!==claims.ownerId ||
          row.workflow_sha!==claims.workflowSha || row.workflow_ref!==claims.ref ||
          row.environment!==claims.environment || row.run_id!==claims.runId ||
          Number(row.run_attempt)!==Number(claims.runAttempt))
        return reject("android_artifact_ticket_workflow_identity_mismatch",403);
      if (row.job_id!==body.job_id || row.revision_id!==body.revision_id ||
          row.source_sha256!==row.revision_source_sha256 || row.manifest_sha256!==row.revision_manifest_sha256 ||
          row.source_sha256!==row.verified_source_sha256 || row.manifest_sha256!==row.verified_manifest_sha256)
        return reject("android_artifact_job_or_revision_identity_mismatch",409);
      const uploadId=crypto.randomUUID();
      const extension=body.content_type==="application/vnd.android.package-archive"?"apk":"zip";
      const objectName="devstudio/artifacts/"+row.project_id+"/"+row.job_id+"/"+
        claims.runId+"-attempt-"+claims.runAttempt+"-"+body.expected_sha256+"."+extension;
      const vault=await artifactVaultFactory({
        applicationKeyId:env.B2_ARTIFACT_APPLICATION_KEY_ID,
        applicationKey:env.B2_ARTIFACT_APPLICATION_KEY,
        readerApplicationKeyId:env.B2_ARTIFACT_READ_APPLICATION_KEY_ID,
        readerApplicationKey:env.B2_ARTIFACT_READ_APPLICATION_KEY,
        expectedBucketId:env.B2_ARTIFACT_EXPECTED_BUCKET_ID,
        expectedBucketName:env.B2_ARTIFACT_EXPECTED_BUCKET_NAME
      });
      started=await vault.startLargeFile({objectName,contentType:body.content_type,expectedBytes:body.expected_bytes});
      const now=new Date().toISOString();
      const results=await env.DB.batch([
        env.DB.prepare("UPDATE b2_revision_build_tickets SET consumed_at=? WHERE ticket_id=? AND ticket_sha256=? "+
          "AND consumed_at IS NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') "+
          "AND run_id=? AND run_attempt=?").bind(now,row.ticket_id,ticketHash,claims.runId,Number(claims.runAttempt)),
        env.DB.prepare("INSERT INTO android_b2_artifact_uploads "+
          "(upload_id,job_id,project_id,revision_id,ticket_id,b2_file_id,object_key,file_name,content_type,"+
          "expected_sha256,expected_bytes,part_count,run_id,run_attempt,status) "+
          "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'uploading')").bind(uploadId,row.job_id,row.project_id,
          row.revision_id,row.ticket_id,started.fileId,objectName,body.file_name,body.content_type,
          body.expected_sha256,body.expected_bytes,body.part_count,claims.runId,Number(claims.runAttempt))
      ]);
      if (!Array.isArray(results) || results.length!==2 || results.some(x=>x?.success===false))
        return reject("android_artifact_session_batch_failed",409);
      const persisted=await env.DB.prepare(
        "SELECT upload_id FROM android_b2_artifact_uploads WHERE upload_id=? AND job_id=? AND ticket_id=? "+
        "AND b2_file_id=? AND object_key=? AND status='uploading' AND run_id=? AND run_attempt=?"
      ).bind(uploadId,row.job_id,row.ticket_id,started.fileId,objectName,claims.runId,Number(claims.runAttempt)).first();
      if (persisted?.upload_id!==uploadId) return reject("android_artifact_session_persistence_failed",503);
      return json(201,{status:"uploading",upload_id:uploadId,job_id:row.job_id,revision_id:row.revision_id,
        part_count:body.part_count,expected_bytes:body.expected_bytes,expected_sha256:body.expected_sha256,
        object_key:objectName});
    } catch(error) {
      const reason=/^[A-Za-z0-9_]+$/.test(error?.message||"")?error.message:"android_artifact_session_start_failed";
      console.error("[DevStudio Android artifact session]",JSON.stringify({errorCode:reason,
        b2_file_started:!!started}));
      return json(503,{error:"android_artifact_session_unavailable",diagnostic_code:reason});
    }
  }


  // Android part upload: reserve the part number in D1 before writing to B2.

  // Upload one B2 dependency-capsule part under an exclusive D1 reservation.
  if (url.pathname === "/internal/b2-revision-runner/android-capsule-parts") {
    if (request.method!=="POST") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-source-verification.yml"));
    if (auth.response) return auth.response;
    const capsuleId=request.headers.get("x-b2-capsule-id") || "";
    const partNumber=Number(request.headers.get("x-b2-part-number"));
    const expectedSha1=request.headers.get("x-b2-part-sha1") || "";
    if (!/^[0-9a-f-]{36}$/.test(capsuleId) ||
        !Number.isSafeInteger(partNumber) || partNumber<1 || partNumber>10000 ||
        !/^[a-f0-9]{40}$/.test(expectedSha1))
      return reject("invalid_android_capsule_part_headers");
    const reservationId=crypto.randomUUID();
    const declared=Number(request.headers.get("content-length"));
    if (!Number.isSafeInteger(declared) || declared<1 || declared>100*1024*1024)
      return reject("invalid_android_capsule_part_length");
    const body=await readBoundedBytes(request,100*1024*1024);
    if (!body.ok) return reject(body.reason,413);
    const bytes=body.bytes;
    try {
      const digest=await crypto.subtle.digest("SHA-1",bytes);
      const actualSha1=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
      if (actualSha1!==expectedSha1) return reject("android_capsule_part_sha1_mismatch",422);
      const claims=auth.claims;
      const capsule=await env.DB.prepare(
        "SELECT capsule_id,project_id,revision_id,b2_file_id,expected_bytes,part_count,"+
        "run_id,run_attempt,status,repository_id,owner_id,workflow_sha,workflow_ref,environment "+
        "FROM android_dependency_capsules WHERE capsule_id=? AND run_id=? AND run_attempt=?"
      ).bind(capsuleId,claims.runId,Number(claims.runAttempt)).first();
      if (!capsule) return reject("android_capsule_upload_not_found",404);
      if (capsule.status!=="uploading" || capsule.repository_id!==claims.repositoryId ||
          capsule.owner_id!==claims.ownerId || capsule.workflow_sha!==claims.workflowSha ||
          capsule.workflow_ref!==claims.ref || capsule.environment!==claims.environment)
        return reject("android_capsule_upload_identity_mismatch",403);
      if (partNumber>capsule.part_count) return reject("android_capsule_part_number_out_of_range");
      if (partNumber<capsule.part_count && bytes.byteLength<5*1024*1024)
        return reject("android_capsule_nonfinal_part_below_b2_minimum",422);
      const existing=await env.DB.prepare(
        "SELECT part_number,content_length,sha1 FROM android_dependency_capsule_parts "+
        "WHERE capsule_id=? AND part_number=?"
      ).bind(capsuleId,partNumber).first();
      if (existing) {
        if (existing.content_length!==bytes.byteLength || existing.sha1!==expectedSha1)
          return reject("android_capsule_part_already_committed",409);
        return json(200,{status:"verified",capsule_id:capsuleId,part_number:partNumber,
          content_length:existing.content_length,sha1:existing.sha1,idempotent:true});
      }
      await env.DB.prepare(
        "INSERT INTO android_dependency_capsule_part_reservations "+
        "(capsule_id,part_number,reservation_id,expected_bytes,expected_sha1,status) "+
        "VALUES(?,?,?,?,?,'uploading') ON CONFLICT(capsule_id,part_number) DO NOTHING"
      ).bind(capsuleId,partNumber,reservationId,bytes.byteLength,expectedSha1).run();
      const reservation=await env.DB.prepare(
        "SELECT reservation_id,expected_bytes,expected_sha1,status "+
        "FROM android_dependency_capsule_part_reservations WHERE capsule_id=? AND part_number=?"
      ).bind(capsuleId,partNumber).first();
      if (!reservation || reservation.reservation_id!==reservationId ||
          reservation.expected_bytes!==bytes.byteLength || reservation.expected_sha1!==expectedSha1)
        return reject("android_capsule_part_reservation_conflict",409);
      if (reservation.status!=="uploading") return reject("android_capsule_part_reservation_closed",409);
      // This route only uploads a part. Reader authorization is retained for
      // session listing and final independent read-back, not repeated per part.
      const vault=await artifactVaultFactory({
        applicationKeyId:env.B2_ARTIFACT_APPLICATION_KEY_ID,
        applicationKey:env.B2_ARTIFACT_APPLICATION_KEY,
        expectedBucketId:env.B2_ARTIFACT_EXPECTED_BUCKET_ID,
        expectedBucketName:env.B2_ARTIFACT_EXPECTED_BUCKET_NAME,
        readerAccess:false
      });
      const receipt=await vault.uploadLargeFilePart({
        fileId:capsule.b2_file_id,partNumber,bytes,expectedSha1,sha1Verified:true
      });
      if (receipt.fileId!==capsule.b2_file_id || receipt.partNumber!==partNumber ||
          receipt.contentLength!==bytes.byteLength || receipt.contentSha1!==expectedSha1)
        throw new Error("android_capsule_part_b2_receipt_mismatch");
      const now=new Date().toISOString();
      const results=await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO android_dependency_capsule_parts(capsule_id,part_number,content_length,sha1,b2_file_id) "+
          "VALUES(?,?,?,?,?)"
        ).bind(capsuleId,partNumber,bytes.byteLength,expectedSha1,capsule.b2_file_id),
        env.DB.prepare(
          "UPDATE android_dependency_capsule_part_reservations SET status='verified',completed_at=? "+
          "WHERE capsule_id=? AND part_number=? AND reservation_id=? AND status='uploading'"
        ).bind(now,capsuleId,partNumber,reservationId)
      ]);
      if (!Array.isArray(results) || results.length!==2 || results.some(x=>x?.success===false))
        throw new Error("android_capsule_part_receipt_write_failed");
      const persisted=await env.DB.prepare(
        "SELECT p.part_number,p.content_length,p.sha1 FROM android_dependency_capsule_parts p "+
        "INNER JOIN android_dependency_capsule_part_reservations r ON r.capsule_id=p.capsule_id "+
        "AND r.part_number=p.part_number WHERE p.capsule_id=? AND p.part_number=? "+
        "AND r.reservation_id=? AND r.status='verified'"
      ).bind(capsuleId,partNumber,reservationId).first();
      if (!persisted || persisted.content_length!==bytes.byteLength || persisted.sha1!==expectedSha1)
        throw new Error("android_capsule_part_persistence_failed");
      return json(201,{status:"verified",capsule_id:capsuleId,part_number:partNumber,
        content_length:bytes.byteLength,sha1:expectedSha1,idempotent:false});
    } catch(error) {
      try {
        const failedAt=new Date().toISOString();
        await env.DB.batch([
          env.DB.prepare(
            "UPDATE android_dependency_capsule_part_reservations SET status='failed',completed_at=? "+
            "WHERE capsule_id=? AND part_number=? AND reservation_id=? AND status='uploading'"
          ).bind(failedAt,capsuleId,partNumber,reservationId),
          env.DB.prepare(
            "UPDATE android_dependency_capsules SET status='failed' "+
            "WHERE capsule_id=? AND status='uploading'"
          ).bind(capsuleId)
        ]);
      } catch {}
      const reason=/^[A-Za-z0-9_]+$/.test(error?.message||"")?error.message:"android_capsule_part_upload_failed";
      console.error("[DevStudio Android capsule part]",JSON.stringify({errorCode:reason}));
      return json(503,{error:"android_capsule_part_unavailable",diagnostic_code:reason});
    } finally { bytes.fill(0); }
  }

  if (url.pathname === "/internal/b2-revision-runner/android-artifact-parts") {
    if (request.method !== "POST") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-android-staging.yml"));
    if (auth.response) return auth.response;
    const uploadId=request.headers.get("x-b2-upload-id") || "";
    const partNumber=Number(request.headers.get("x-b2-part-number"));
    const expectedSha1=request.headers.get("x-b2-part-sha1") || "";
    if (!/^[0-9a-f-]{36}$/.test(uploadId) ||
        !Number.isSafeInteger(partNumber) || partNumber<1 || partNumber>10000 ||
        !/^[a-f0-9]{40}$/.test(expectedSha1))
      return reject("invalid_android_artifact_part_headers");
    // Server-generated token makes concurrent duplicate requests mutually exclusive,
    // even if an untrusted runner replays the same request headers.
    const reservationId=crypto.randomUUID();
    const declared=Number(request.headers.get("content-length"));
    if (!Number.isSafeInteger(declared) || declared<1 || declared>100*1024*1024)
      return reject("invalid_android_artifact_part_length");
    const body=await readBoundedBytes(request,100*1024*1024);
    if (!body.ok) return reject(body.reason,413);
    const bytes=body.bytes;
    try {
      const digest=await crypto.subtle.digest("SHA-1",bytes);
      const actualSha1=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
      if (actualSha1!==expectedSha1) return reject("android_artifact_part_sha1_mismatch",422);
      const claims=auth.claims;
      const upload=await env.DB.prepare(
        "SELECT u.upload_id,u.job_id,u.project_id,u.revision_id,u.b2_file_id,u.expected_bytes,"+
        "u.part_count,u.run_id,u.run_attempt,u.status,j.status AS job_status,j.runner_run_id,"+
        "t.repository_id,t.owner_id,t.workflow_sha,t.workflow_ref,t.environment "+
        "FROM android_b2_artifact_uploads u INNER JOIN jobs j ON j.job_id=u.job_id "+
        "INNER JOIN b2_revision_build_tickets t ON t.ticket_id=u.ticket_id "+
        "WHERE u.upload_id=? AND u.target='android-group' AND u.run_id=? AND u.run_attempt=?"
      ).bind(uploadId,claims.runId,Number(claims.runAttempt)).first();
      if (!upload) return reject("android_artifact_upload_not_found",404);
      if (upload.status!=="uploading" || upload.job_status!=="running" ||
          upload.runner_run_id!==claims.runId || upload.repository_id!==claims.repositoryId ||
          upload.owner_id!==claims.ownerId || upload.workflow_sha!==claims.workflowSha ||
          upload.workflow_ref!==claims.ref || upload.environment!==claims.environment)
        return reject("android_artifact_upload_identity_mismatch",403);
      if (partNumber>upload.part_count) return reject("android_artifact_part_number_out_of_range");
      // B2 requires every non-final multipart part to be at least 5 MiB.
      if (partNumber<upload.part_count && bytes.byteLength<5*1024*1024)
        return reject("android_artifact_nonfinal_part_below_b2_minimum",422);
      const existingPart=await env.DB.prepare(
        "SELECT part_number,content_length,sha1 FROM android_b2_artifact_upload_parts "+
        "WHERE upload_id=? AND part_number=?"
      ).bind(uploadId,partNumber).first();
      if (existingPart) {
        if (existingPart.content_length!==bytes.byteLength || existingPart.sha1!==expectedSha1)
          return reject("android_artifact_part_already_committed",409);
        return json(200,{status:"verified",upload_id:uploadId,part_number:partNumber,
          content_length:existingPart.content_length,sha1:existingPart.sha1,idempotent:true});
      }
      await env.DB.prepare(
        "INSERT INTO android_b2_artifact_part_reservations "+
        "(upload_id,part_number,reservation_id,expected_bytes,expected_sha1,status) "+
        "VALUES(?,?,?,?,?,'uploading') ON CONFLICT(upload_id,part_number) DO NOTHING"
      ).bind(uploadId,partNumber,reservationId,bytes.byteLength,expectedSha1).run();
      const reservation=await env.DB.prepare(
        "SELECT reservation_id,expected_bytes,expected_sha1,status FROM android_b2_artifact_part_reservations "+
        "WHERE upload_id=? AND part_number=?"
      ).bind(uploadId,partNumber).first();
      if (!reservation || reservation.reservation_id!==reservationId ||
          reservation.expected_bytes!==bytes.byteLength || reservation.expected_sha1!==expectedSha1)
        return reject("android_artifact_part_reservation_conflict",409);
      if (reservation.status==="verified")
        return reject("android_artifact_part_receipt_missing",409);
      if (reservation.status!=="uploading") return reject("android_artifact_part_reservation_closed",409);
      const vault=await artifactVaultFactory({
        applicationKeyId:env.B2_ARTIFACT_APPLICATION_KEY_ID,
        applicationKey:env.B2_ARTIFACT_APPLICATION_KEY,
        readerApplicationKeyId:env.B2_ARTIFACT_READ_APPLICATION_KEY_ID,
        readerApplicationKey:env.B2_ARTIFACT_READ_APPLICATION_KEY,
        expectedBucketId:env.B2_ARTIFACT_EXPECTED_BUCKET_ID,
        expectedBucketName:env.B2_ARTIFACT_EXPECTED_BUCKET_NAME
      });
      const receipt=await vault.uploadLargeFilePart({
        fileId:upload.b2_file_id,partNumber,bytes,expectedSha1,sha1Verified:true
      });
      if (receipt.fileId!==upload.b2_file_id || receipt.partNumber!==partNumber ||
          receipt.contentLength!==bytes.byteLength || receipt.contentSha1!==expectedSha1)
        throw new Error("android_artifact_part_b2_receipt_mismatch");
      const now=new Date().toISOString();
      const results=await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO android_b2_artifact_upload_parts(upload_id,part_number,content_length,sha1,b2_file_id) "+
          "VALUES(?,?,?,?,?)"
        ).bind(uploadId,partNumber,bytes.byteLength,expectedSha1,upload.b2_file_id),
        env.DB.prepare(
          "UPDATE android_b2_artifact_part_reservations SET status='verified',completed_at=? "+
          "WHERE upload_id=? AND part_number=? AND reservation_id=? AND status='uploading'"
        ).bind(now,uploadId,partNumber,reservationId)
      ]);
      if (!Array.isArray(results) || results.length!==2 || results.some(x=>x?.success===false))
        throw new Error("android_artifact_part_receipt_write_failed");
      const persisted=await env.DB.prepare(
        "SELECT p.part_number,p.content_length,p.sha1 FROM android_b2_artifact_upload_parts p "+
        "INNER JOIN android_b2_artifact_part_reservations r ON r.upload_id=p.upload_id "+
        "AND r.part_number=p.part_number WHERE p.upload_id=? AND p.part_number=? "+
        "AND r.reservation_id=? AND r.status='verified'"
      ).bind(uploadId,partNumber,reservationId).first();
      if (!persisted || persisted.content_length!==bytes.byteLength || persisted.sha1!==expectedSha1)
        throw new Error("android_artifact_part_persistence_failed");
      return json(201,{status:"verified",upload_id:uploadId,part_number:partNumber,
        content_length:bytes.byteLength,sha1:expectedSha1,idempotent:false});
    } catch(error) {
      // A reservation is terminally failed if its B2 write cannot be confirmed.
      // Never silently retry the same part number against a possibly accepted B2 write.
      try {
        await env.DB.prepare(
          "UPDATE android_b2_artifact_part_reservations SET status='failed',completed_at=? "+
          "WHERE upload_id=? AND part_number=? AND reservation_id=? AND status='uploading'"
        ).bind(new Date().toISOString(),uploadId,partNumber,reservationId).run();
      } catch {}
      const reason=/^[A-Za-z0-9_]+$/.test(error?.message||"")?error.message:"android_artifact_part_upload_failed";
      console.error("[DevStudio Android artifact part]",JSON.stringify({errorCode:reason}));
      return json(503,{error:"android_artifact_part_unavailable",diagnostic_code:reason});
    } finally { bytes.fill(0); }
  }


  // Finalize Android multipart artifact only after ordered part receipts and independent B2 read-back.

  // Stream the exact finishing capsule through the Worker to the OIDC-bound GitHub runner.
  // The runner computes the whole-file SHA-256 locally, avoiding CPU-heavy hashing in Workers Free.
  if (url.pathname === "/internal/b2-revision-runner/android-capsule-readback") {
    if (request.method!=="POST") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-source-verification.yml"));
    if (auth.response) return auth.response;
    const body=await readBoundedJson(request,2048);
    if (!body || typeof body!=="object" || Array.isArray(body) ||
        Object.keys(body).join(",")!=="capsule_id" ||
        !/^[0-9a-f-]{36}$/.test(body.capsule_id || ""))
      return reject("invalid_android_capsule_readback_request");
    const claims=auth.claims;
    try {
      const capsule=await env.DB.prepare(
        "SELECT * FROM android_dependency_capsules WHERE capsule_id=? AND run_id=? AND run_attempt=?"
      ).bind(body.capsule_id,claims.runId,Number(claims.runAttempt)).first();
      if (!capsule) return reject("android_capsule_upload_not_found",404);
      if (capsule.repository_id!==claims.repositoryId || capsule.owner_id!==claims.ownerId ||
          capsule.workflow_sha!==claims.workflowSha || capsule.workflow_ref!==claims.ref ||
          capsule.environment!==claims.environment)
        return reject("android_capsule_upload_identity_mismatch",403);
      if (!["uploading","finishing"].includes(capsule.status))
        return reject("android_capsule_upload_not_readable",409);
      const rows=await env.DB.prepare(
        "SELECT part_number,content_length,sha1,b2_file_id FROM android_dependency_capsule_parts "+
        "WHERE capsule_id=? ORDER BY part_number ASC"
      ).bind(capsule.capsule_id).all();
      const parts=rows?.results || [];
      if (parts.length!==capsule.part_count ||
          parts.some((p,i)=>p.part_number!==i+1 || p.b2_file_id!==capsule.b2_file_id ||
            !Number.isSafeInteger(p.content_length) || p.content_length<1 ||
            !/^[a-f0-9]{40}$/.test(p.sha1 || "")) ||
          parts.reduce((n,p)=>n+p.content_length,0)!==capsule.expected_bytes)
        return reject("android_capsule_parts_incomplete",409);
      const reservations=await env.DB.prepare(
        "SELECT COUNT(*) AS count,SUM(CASE WHEN status='verified' THEN 1 ELSE 0 END) AS verified_count "+
        "FROM android_dependency_capsule_part_reservations WHERE capsule_id=?"
      ).bind(capsule.capsule_id).first();
      if (Number(reservations?.count || 0)!==capsule.part_count ||
          Number(reservations?.verified_count || 0)!==capsule.part_count)
        return reject("android_capsule_part_reservations_incomplete",409);
      if (capsule.status==="uploading") {
        await env.DB.prepare(
          "UPDATE android_dependency_capsules SET status='finishing' "+
          "WHERE capsule_id=? AND status='uploading'"
        ).bind(capsule.capsule_id).run();
        const locked=await env.DB.prepare(
          "SELECT status FROM android_dependency_capsules WHERE capsule_id=?"
        ).bind(capsule.capsule_id).first();
        if (locked?.status!=="finishing") return reject("android_capsule_finalize_lock_failed",409);
      }
      const vault=await artifactVaultFactory({
        applicationKeyId:env.B2_ARTIFACT_APPLICATION_KEY_ID,
        applicationKey:env.B2_ARTIFACT_APPLICATION_KEY,
        readerApplicationKeyId:env.B2_ARTIFACT_READ_APPLICATION_KEY_ID,
        readerApplicationKey:env.B2_ARTIFACT_READ_APPLICATION_KEY,
        expectedBucketId:env.B2_ARTIFACT_EXPECTED_BUCKET_ID,
        expectedBucketName:env.B2_ARTIFACT_EXPECTED_BUCKET_NAME
      });
      const receipts=parts.map(p=>({partNumber:p.part_number,contentLength:p.content_length,contentSha1:p.sha1}));
      try {
        await vault.finishLargeFile({fileId:capsule.b2_file_id,parts:receipts,
          expectedBytes:capsule.expected_bytes,expectedPartCount:capsule.part_count});
      } catch {
        // B2 may already have finalized the immutable object; the following stream must still succeed.
      }
      const downloaded=await vault.downloadLargeFile({
        fileId:capsule.b2_file_id,maximumBytes:capsule.expected_bytes
      });
      if (!downloaded?.body || downloaded.contentLength!==capsule.expected_bytes)
        return reject("android_capsule_readback_size_mismatch",502);
      return new Response(downloaded.body,{status:200,headers:{
        "content-type":"application/zip",
        "content-length":String(capsule.expected_bytes),
        "x-capsule-id":capsule.capsule_id,
        "x-capsule-sha256":capsule.capsule_sha256,
        "x-capsule-bytes":String(capsule.expected_bytes),
        "cache-control":"no-store","x-content-type-options":"nosniff",
        "referrer-policy":"no-referrer"
      }});
    } catch(error) {
      const reason=/^[A-Za-z0-9_]+$/.test(error?.message||"")?error.message:"android_capsule_readback_failed";
      console.error("[DevStudio Android capsule readback]",JSON.stringify({errorCode:reason}));
      return json(503,{error:"android_capsule_readback_unavailable",diagnostic_code:reason});
    }
  }

  // Finalize the immutable dependency capsule only after B2 part and full SHA-256 read-back.
  if (url.pathname === "/internal/b2-revision-runner/android-capsule-finalize") {
    if (request.method!=="POST") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-source-verification.yml"));
    if (auth.response) return auth.response;
    const body=await readBoundedJson(request,2048);
    if (!body || typeof body!=="object" || Array.isArray(body) ||
        Object.keys(body).sort().join(",")!=="capsule_id,readback_bytes,readback_sha256" ||
        !/^[0-9a-f-]{36}$/.test(body.capsule_id || "") ||
        !Number.isSafeInteger(body.readback_bytes) || body.readback_bytes<1 ||
        !/^[a-f0-9]{64}$/.test(body.readback_sha256 || ""))
      return reject("invalid_android_capsule_finalize_request");
    const claims=auth.claims;
    try {
      const capsule=await env.DB.prepare(
        "SELECT * FROM android_dependency_capsules WHERE capsule_id=? AND run_id=? AND run_attempt=?"
      ).bind(body.capsule_id,claims.runId,Number(claims.runAttempt)).first();
      if (!capsule) return reject("android_capsule_upload_not_found",404);
      if (capsule.repository_id!==claims.repositoryId || capsule.owner_id!==claims.ownerId ||
          capsule.workflow_sha!==claims.workflowSha || capsule.workflow_ref!==claims.ref ||
          capsule.environment!==claims.environment)
        return reject("android_capsule_upload_identity_mismatch",403);
      if (capsule.status==="verified")
        return json(200,{status:"verified",capsule_id:capsule.capsule_id,
          object_key:capsule.object_key,sha256:capsule.capsule_sha256,
          byte_length:capsule.expected_bytes,readback_verified:true,idempotent:true});
      if (!["uploading","finishing"].includes(capsule.status))
        return reject("android_capsule_upload_not_finalizable",409);
      const rows=await env.DB.prepare(
        "SELECT part_number,content_length,sha1,b2_file_id FROM android_dependency_capsule_parts "+
        "WHERE capsule_id=? ORDER BY part_number ASC"
      ).bind(capsule.capsule_id).all();
      const parts=rows?.results || [];
      if (parts.length!==capsule.part_count ||
          parts.some((p,i)=>p.part_number!==i+1 || p.b2_file_id!==capsule.b2_file_id) ||
          parts.reduce((n,p)=>n+p.content_length,0)!==capsule.expected_bytes)
        return reject("android_capsule_parts_incomplete",409);
      const reservations=await env.DB.prepare(
        "SELECT COUNT(*) AS count,SUM(CASE WHEN status='verified' THEN 1 ELSE 0 END) AS verified_count "+
        "FROM android_dependency_capsule_part_reservations WHERE capsule_id=?"
      ).bind(capsule.capsule_id).first();
      if (Number(reservations?.count || 0)!==capsule.part_count ||
          Number(reservations?.verified_count || 0)!==capsule.part_count)
        return reject("android_capsule_part_reservations_incomplete",409);
      if (capsule.status!=="finishing")
        return reject("android_capsule_readback_not_started",409);
      if (body.readback_bytes!==capsule.expected_bytes ||
          body.readback_sha256!==capsule.capsule_sha256)
        return reject("android_capsule_independent_readback_rejected",422);
      const verifiedAt=new Date().toISOString();
      await env.DB.prepare(
        "UPDATE android_dependency_capsules SET status='verified',readback_verified_at=? "+
        "WHERE capsule_id=? AND status='finishing'"
      ).bind(verifiedAt,capsule.capsule_id).run();
      const persisted=await env.DB.prepare(
        "SELECT status,readback_verified_at FROM android_dependency_capsules "+
        "WHERE capsule_id=? AND status='verified' AND readback_verified_at=?"
      ).bind(capsule.capsule_id,verifiedAt).first();
      if (!persisted || persisted.status!=="verified")
        return reject("android_capsule_verified_state_persistence_failed",503);
      return json(201,{status:"verified",capsule_id:capsule.capsule_id,
        revision_id:capsule.revision_id,object_key:capsule.object_key,
        sha256:capsule.capsule_sha256,byte_length:capsule.expected_bytes,
        part_count:capsule.part_count,readback_verified_at:verifiedAt,
        readback_verified:true,immutable:true});
    } catch(error) {
      const reason=/^[A-Za-z0-9_]+$/.test(error?.message||"")?error.message:"android_capsule_finalize_failed";
      console.error("[DevStudio Android capsule finalize]",JSON.stringify({errorCode:reason}));
      return json(503,{error:"android_capsule_finalize_unavailable",diagnostic_code:reason});
    }
  }

  if (url.pathname === "/internal/b2-revision-runner/android-artifact-finalize") {
    if (request.method !== "POST") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-android-staging.yml"));
    if (auth.response) return auth.response;
    const body=await readBoundedJson(request,2048);
    if (!body || typeof body!=="object" || Array.isArray(body) ||
        Object.keys(body).sort().join(",")!=="upload_id" ||
        !/^[0-9a-f-]{36}$/.test(body.upload_id || ""))
      return reject("invalid_android_artifact_finalize_request");
    const claims=auth.claims;
    try {
      const upload=await env.DB.prepare(
        "SELECT u.*,j.status AS job_status,j.runner_run_id,t.repository_id,t.owner_id,"+
        "t.workflow_sha,t.workflow_ref,t.environment FROM android_b2_artifact_uploads u "+
        "INNER JOIN jobs j ON j.job_id=u.job_id "+
        "INNER JOIN b2_revision_build_tickets t ON t.ticket_id=u.ticket_id "+
        "WHERE u.upload_id=? AND u.run_id=? AND u.run_attempt=?"
      ).bind(body.upload_id,claims.runId,Number(claims.runAttempt)).first();
      if (!upload) return reject("android_artifact_upload_not_found",404);
      if (upload.runner_run_id!==claims.runId ||
          upload.repository_id!==claims.repositoryId || upload.owner_id!==claims.ownerId ||
          upload.workflow_sha!==claims.workflowSha || upload.workflow_ref!==claims.ref ||
          upload.environment!==claims.environment)
        return reject("android_artifact_upload_identity_mismatch",403);
      if (upload.status==="verified" && upload.job_status==="succeeded")
        return json(200,{status:"verified",upload_id:upload.upload_id,object_key:upload.object_key,
          sha256:upload.expected_sha256,byte_length:upload.expected_bytes,readback_verified:true,idempotent:true});
      if (upload.job_status!=="running")
        return reject("android_artifact_upload_job_not_running",409);
      if (!["uploading","finishing"].includes(upload.status))
        return reject("android_artifact_upload_not_finalizable",409);
      const rows=await env.DB.prepare(
        "SELECT part_number,content_length,sha1,b2_file_id FROM android_b2_artifact_upload_parts "+
        "WHERE upload_id=? ORDER BY part_number ASC"
      ).bind(upload.upload_id).all();
      const parts=rows?.results || [];
      if (parts.length!==upload.part_count ||
          parts.some((p,i)=>p.part_number!==i+1 || p.b2_file_id!==upload.b2_file_id) ||
          parts.reduce((n,p)=>n+p.content_length,0)!==upload.expected_bytes)
        return reject("android_artifact_parts_incomplete",409);
      const pending=await env.DB.prepare(
        "SELECT COUNT(*) AS count,SUM(CASE WHEN status='verified' THEN 1 ELSE 0 END) AS verified_count "+
        "FROM android_b2_artifact_part_reservations WHERE upload_id=?"
      ).bind(upload.upload_id).first();
      if (Number(pending?.count || 0)!==upload.part_count ||
          Number(pending?.verified_count || 0)!==upload.part_count)
        return reject("android_artifact_part_reservations_incomplete",409);
      if (upload.status==="uploading") {
        await env.DB.prepare(
          "UPDATE android_b2_artifact_uploads SET status='finishing' WHERE upload_id=? AND status='uploading'"
        ).bind(upload.upload_id).run();
        const locked=await env.DB.prepare(
          "SELECT status FROM android_b2_artifact_uploads WHERE upload_id=?"
        ).bind(upload.upload_id).first();
        if (locked?.status!=="finishing") return reject("android_artifact_finalize_lock_failed",409);
      }
      const vault=await artifactVaultFactory({
        applicationKeyId:env.B2_ARTIFACT_APPLICATION_KEY_ID,
        applicationKey:env.B2_ARTIFACT_APPLICATION_KEY,
        readerApplicationKeyId:env.B2_ARTIFACT_READ_APPLICATION_KEY_ID,
        readerApplicationKey:env.B2_ARTIFACT_READ_APPLICATION_KEY,
        expectedBucketId:env.B2_ARTIFACT_EXPECTED_BUCKET_ID,
        expectedBucketName:env.B2_ARTIFACT_EXPECTED_BUCKET_NAME
      });
      const receipts=parts.map(p=>({partNumber:p.part_number,contentLength:p.content_length,contentSha1:p.sha1}));
      // Finish the B2 multipart object before attempting range read-back.
      // If finish reports an error, allow an already-finished object to prove
      // completion through read-back; otherwise preserve the finish diagnostic.
      let finishError=null;
      try {
        await vault.finishLargeFile({fileId:upload.b2_file_id,parts:receipts,
          expectedBytes:upload.expected_bytes,expectedPartCount:upload.part_count});
      } catch(error) { finishError=error; }
      let readback;
      try {
        readback=await vault.readbackLargeFileParts({fileId:upload.b2_file_id,parts:receipts,
          expectedBytes:upload.expected_bytes,expectedSha256:upload.expected_sha256});
      } catch(error) {
        throw finishError || error;
      }
      if (!readback?.readbackVerified || readback.verifiedBytes!==upload.expected_bytes ||
          readback.sha256!==upload.expected_sha256)
        return reject("android_artifact_independent_readback_rejected",422);
      const verifiedAt=new Date().toISOString();
      const completed=await env.DB.batch([
        env.DB.prepare(
          "UPDATE android_b2_artifact_uploads SET status='verified',readback_verified_at=? "+
          "WHERE upload_id=? AND status='finishing'"
        ).bind(verifiedAt,upload.upload_id),
        env.DB.prepare(
          "UPDATE jobs SET status='succeeded',artifact_object_key=?,artifact_sha256=?,finished_at=? "+
          "WHERE job_id=? AND project_id=? AND revision_id=? AND target='android-group' "+
          "AND status='running' AND runner_run_id=?"
        ).bind(upload.object_key,upload.expected_sha256,verifiedAt,upload.job_id,
          upload.project_id,upload.revision_id,claims.runId),
        env.DB.prepare(
          "INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json) "+
          "VALUES(?,?,?,?,?,?,?)"
        ).bind("android-b2-job-succeeded:"+upload.upload_id,
          "github-actions:"+claims.repositoryId+":"+claims.runId+":"+claims.runAttempt,
          "build.android_b2_revision_job.succeeded","job",upload.job_id,upload.project_id,
          JSON.stringify({upload_id:upload.upload_id,object_key:upload.object_key,
            sha256:upload.expected_sha256,byte_length:upload.expected_bytes,
            run_id:claims.runId,run_attempt:Number(claims.runAttempt)})),
        env.DB.prepare(
          "INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json) "+
          "VALUES(?,?,?,?,?,?,?)"
        ).bind("android-b2-readback-verified:"+upload.upload_id,
          "github-actions:"+claims.repositoryId+":"+claims.runId+":"+claims.runAttempt,
          "build.android_b2_artifact.readback_verified","android_b2_artifact_upload",
          upload.upload_id,upload.project_id,
          JSON.stringify({job_id:upload.job_id,revision_id:upload.revision_id,
            object_key:upload.object_key,sha256:upload.expected_sha256,
            byte_length:upload.expected_bytes,run_id:claims.runId,
            run_attempt:Number(claims.runAttempt)}))
      ]);
      if (!Array.isArray(completed) || completed.length!==4 ||
          completed.some(result=>result?.success===false))
        return reject("android_artifact_job_completion_batch_failed",409);
      const persisted=await env.DB.prepare(
        "SELECT u.status,u.readback_verified_at,j.status AS job_status,"+
        "j.artifact_object_key,j.artifact_sha256 FROM android_b2_artifact_uploads u "+
        "INNER JOIN jobs j ON j.job_id=u.job_id WHERE u.upload_id=? AND u.status='verified' "+
        "AND u.readback_verified_at=?"
      ).bind(upload.upload_id,verifiedAt).first();
      if (!persisted || persisted.status!=="verified" || persisted.job_status!=="succeeded" ||
          persisted.artifact_object_key!==upload.object_key ||
          persisted.artifact_sha256!==upload.expected_sha256)
        return reject("android_artifact_verified_state_persistence_failed",503);
      return json(201,{status:"verified",upload_id:upload.upload_id,job_id:upload.job_id,
        revision_id:upload.revision_id,object_key:upload.object_key,file_name:upload.file_name,
        content_type:upload.content_type,sha256:upload.expected_sha256,
        byte_length:upload.expected_bytes,part_count:upload.part_count,
        readback_verified_at:verifiedAt,readback_verified:true,immutable:true});
    } catch(error) {
      const reason=/^[A-Za-z0-9_]+$/.test(error?.message||"")?error.message:"android_artifact_finalize_failed";
      console.error("[DevStudio Android artifact finalize]",JSON.stringify({errorCode:reason}));
      return json(503,{error:"android_artifact_finalize_unavailable",diagnostic_code:reason});
    }
  }

  if (url.pathname === BUILD_ARTIFACT_PATH) {
    if (request.method !== "POST") return reject("method_not_allowed",405);
    const auth = await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-website-staging.yml"));
    if (auth.response) return auth.response;
    const ticket = ticketBearer(new Request(request.url,{headers:{
      "x-b2-revision-ticket":request.headers.get("x-b2-build-ticket") || ""
    }}));
    if (!ticket) return reject("unauthorized",401);
    const contentType=(request.headers.get("content-type")||"").split(";")[0].trim().toLowerCase();
    const sourceSha=request.headers.get("x-artifact-sha256")||"";
    const manifestSha=request.headers.get("x-manifest-sha256")||"";
    if (contentType!=="application/zip" || !/^[a-f0-9]{64}$/.test(sourceSha) ||
        !/^[a-f0-9]{64}$/.test(manifestSha))
      return reject("invalid_b2_artifact_metadata");
    const bodyResult=await readBoundedBytes(request,MAX_ARTIFACT_BYTES);
    if (!bodyResult?.ok)
      return json(413,{error:"b2_artifact_body_invalid_or_too_large",
        diagnostic_code:bodyResult?.reason || "body_read_failed"});
    const bytes=bodyResult.bytes;
    if (bytes.byteLength<1) return reject("b2_artifact_body_invalid_or_too_large",413);
    try {
      const actualSha=await sha256Hex(bytes);
      if (actualSha!==sourceSha) return reject("b2_artifact_sha256_mismatch",422);
      const claims=auth.claims;
      const ticketHash=await sha256Hex(new TextEncoder().encode(ticket));
      const row=await env.DB.prepare(
        "SELECT t.ticket_id,t.project_id,t.revision_id,t.job_id,t.target,t.source_sha256,t.manifest_sha256,"+
        "t.repository_id,t.owner_id,t.workflow_sha,t.workflow_ref,t.environment,t.run_id,t.run_attempt,"+
        "j.status AS job_status,j.runner_run_id,v.source_sha256 AS verified_source_sha256,"+
        "v.manifest_sha256 AS verified_manifest_sha256 "+
        "FROM b2_revision_build_tickets t INNER JOIN jobs j ON j.job_id=t.job_id "+
        "INNER JOIN revision_verifications v ON v.project_id=t.project_id AND v.revision_id=t.revision_id "+
        "WHERE t.ticket_sha256=? AND t.ticket_kind='artifact-upload' AND t.consumed_at IS NULL "+
        "AND t.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')"
      ).bind(ticketHash).first();
      if (!row) return reject("b2_artifact_ticket_not_found_or_expired",404);
      if (row.repository_id!==claims.repositoryId || row.owner_id!==claims.ownerId ||
          row.workflow_sha!==claims.workflowSha || row.workflow_ref!==claims.ref ||
          row.environment!==claims.environment || row.run_id!==claims.runId ||
          Number(row.run_attempt)!==Number(claims.runAttempt))
        return reject("b2_artifact_ticket_workflow_identity_mismatch",403);
      if (row.target!=="website" || row.job_status!=="running" || row.runner_run_id!==claims.runId ||
          row.source_sha256!==row.verified_source_sha256 ||
          row.manifest_sha256!==row.verified_manifest_sha256 || row.manifest_sha256!==manifestSha)
        return reject("b2_artifact_job_or_revision_identity_mismatch",409);
      const consumedAt=new Date().toISOString();
      const consumed=await env.DB.prepare(
        "UPDATE b2_revision_build_tickets SET consumed_at=? WHERE ticket_id=? AND consumed_at IS NULL "+
        "AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')"
      ).bind(consumedAt,row.ticket_id).run();
      if (consumed?.success===false)
        return reject("b2_artifact_ticket_already_consumed",409);
      // D1 run() metadata may omit meta.changes; confirm exact durable consumption.
      const consumedReadback=await env.DB.prepare(
        "SELECT ticket_id FROM b2_revision_build_tickets WHERE ticket_id=? AND ticket_sha256=? "+
        "AND ticket_kind='artifact-upload' AND project_id=? AND revision_id=? AND job_id=? "+
        "AND run_id=? AND run_attempt=? AND consumed_at=?"
      ).bind(row.ticket_id,ticketHash,row.project_id,row.revision_id,row.job_id,
        claims.runId,Number(claims.runAttempt),consumedAt).first();
      if (consumedReadback?.ticket_id!==row.ticket_id)
        return reject("b2_artifact_ticket_already_consumed",409);
      const vault=await artifactVaultFactory({
        applicationKeyId:env.B2_ARTIFACT_APPLICATION_KEY_ID,
        applicationKey:env.B2_ARTIFACT_APPLICATION_KEY,
        readerApplicationKeyId:env.B2_ARTIFACT_READ_APPLICATION_KEY_ID,
        readerApplicationKey:env.B2_ARTIFACT_READ_APPLICATION_KEY,
        expectedBucketId:env.B2_ARTIFACT_EXPECTED_BUCKET_ID,
        expectedBucketName:env.B2_ARTIFACT_EXPECTED_BUCKET_NAME
      });
      const receipt=await vault.putImmutable({projectId:row.project_id,jobId:row.job_id,runId:claims.runId,
        runAttempt:Number(claims.runAttempt),bytes,expectedSha256:sourceSha,contentType});
      if (receipt?.readbackVerified!==true || receipt.immutable!==true ||
          receipt.sha256!==sourceSha || receipt.storedBytes!==bytes.byteLength ||
          !receipt.objectName?.startsWith("devstudio/artifacts/"))
        return reject("b2_artifact_readback_not_verified",503);
      const artifactId=crypto.randomUUID();
      const verifiedAt=new Date().toISOString();
      const inserted=await env.DB.prepare(
        "INSERT INTO b2_build_artifacts (artifact_id,job_id,project_id,revision_id,target,object_key,"+
        "sha256,manifest_sha256,byte_length,content_type,file_name,run_id,run_attempt,readback_verified_at) "+
        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
      ).bind(artifactId,row.job_id,row.project_id,row.revision_id,row.target,receipt.objectName,
        sourceSha,manifestSha,bytes.byteLength,contentType,"website-staging.zip",
        claims.runId,Number(claims.runAttempt),verifiedAt).run();
      if (inserted?.success===false)
        return reject("b2_artifact_receipt_persistence_failed",503);
      // The artifact trigger atomically completes the job. Confirm the immutable
      // receipt and succeeded job from durable D1 state; do not depend on meta.changes.
      const persistedArtifact=await env.DB.prepare(
        "SELECT a.artifact_id FROM b2_build_artifacts a INNER JOIN jobs j ON j.job_id=a.job_id "+
        "WHERE a.artifact_id=? AND a.job_id=? AND a.project_id=? AND a.revision_id=? AND a.target='website' "+
        "AND a.object_key=? AND a.sha256=? AND a.manifest_sha256=? AND a.byte_length=? "+
        "AND a.content_type=? AND a.file_name='website-staging.zip' AND a.run_id=? AND a.run_attempt=? "+
        "AND a.readback_verified_at=? AND j.status='succeeded' AND j.runner_run_id=? "+
        "AND j.artifact_object_key=a.object_key AND j.artifact_sha256=a.sha256"
      ).bind(artifactId,row.job_id,row.project_id,row.revision_id,receipt.objectName,
        sourceSha,manifestSha,bytes.byteLength,contentType,claims.runId,Number(claims.runAttempt),
        verifiedAt,claims.runId).first();
      if (persistedArtifact?.artifact_id!==artifactId)
        return reject("b2_artifact_receipt_persistence_failed",503);
      return json(201,{status:"succeeded",artifact_id:artifactId,job_id:row.job_id,
        revision_id:row.revision_id,object_key:receipt.objectName,sha256:sourceSha,
        byte_length:bytes.byteLength,readback_verified:true,finished_at:verifiedAt});
    } catch(error) {
      const reason=/^[A-Za-z0-9_]+$/.test(error?.message||"")?error.message:"b2_artifact_upload_failed";
      console.error("[DevStudio B2 artifact runner]",JSON.stringify({errorCode:reason}));
      return reject(reason,503);
    } finally { bytes.fill(0); }
  }


  // Android failure callback consumes a distinct run-bound failure ticket.
  if (url.pathname === "/internal/b2-revision-runner/android-job-failure") {
    if (request.method!=="POST") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-android-staging.yml"));
    if (auth.response) return auth.response;
    const ticket=ticketBearer(new Request(request.url,{headers:{
      "x-b2-revision-ticket":request.headers.get("x-b2-build-ticket") || ""
    }}));
    if (!ticket) return reject("unauthorized",401);
    const body=await readBoundedJson(request,2048);
    if (!body || typeof body!=="object" || Array.isArray(body) ||
        Object.keys(body).join(",")!=="reason_code" ||
        typeof body.reason_code!=="string" || !/^[a-z0-9_]{1,80}$/.test(body.reason_code))
      return reject("invalid_android_build_failure_report");
    const claims=auth.claims;
    const hash=await sha256Hex(new TextEncoder().encode(ticket));
    try {
      const row=await env.DB.prepare(
        "SELECT t.ticket_id,t.project_id,t.job_id,t.run_id,t.run_attempt,j.revision_id "+
        "FROM b2_revision_build_tickets t INNER JOIN jobs j ON j.job_id=t.job_id "+
        "WHERE t.ticket_sha256=? AND t.ticket_kind='job-failure' AND t.target='android-group' "+
        "AND t.consumed_at IS NULL AND t.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') "+
        "AND j.target='android-group' AND j.status='running' AND j.runner_run_id=t.run_id"
      ).bind(hash).first();
      if (!row) return reject("android_build_failure_ticket_not_found_or_expired",404);
      const ticketIdentity=await env.DB.prepare(
        "SELECT ticket_id FROM b2_revision_build_tickets WHERE ticket_id=? "+
        "AND repository_id=? AND owner_id=? AND workflow_sha=? AND workflow_ref=? "+
        "AND environment=? AND run_id=? AND run_attempt=?"
      ).bind(row.ticket_id,claims.repositoryId,claims.ownerId,claims.workflowSha,
        claims.ref,claims.environment,claims.runId,Number(claims.runAttempt)).first();
      if (!ticketIdentity) return reject("android_build_failure_workflow_identity_mismatch",403);
      const finishedAt=new Date().toISOString();
      const results=await env.DB.batch([
        env.DB.prepare(
          "UPDATE b2_revision_build_tickets SET consumed_at=? WHERE ticket_id=? "+
          "AND consumed_at IS NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')"
        ).bind(finishedAt,row.ticket_id),
        env.DB.prepare(
          "UPDATE jobs SET status='failed',finished_at=? WHERE job_id=? AND target='android-group' "+
          "AND status='running' AND runner_run_id=?"
        ).bind(finishedAt,row.job_id,claims.runId),
        env.DB.prepare(
          "UPDATE android_b2_artifact_uploads SET status='failed' WHERE job_id=? "+
          "AND run_id=? AND run_attempt=? AND status IN ('uploading','finishing')"
        ).bind(row.job_id,claims.runId,Number(claims.runAttempt)),
        env.DB.prepare(
          "INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json) "+
          "VALUES(?,?,?,?,?,?,?)"
        ).bind("android-b2-build-failed:"+row.ticket_id,
          "github-actions:"+claims.repositoryId+":"+claims.runId+":"+claims.runAttempt,
          "build.android_b2_revision_job.failed","job",row.job_id,row.project_id,
          JSON.stringify({reason_code:body.reason_code,revision_id:row.revision_id,
            run_id:claims.runId,run_attempt:Number(claims.runAttempt)}))
      ]);
      if (!Array.isArray(results) || results.length!==4 || results.some(x=>x?.success===false))
        return reject("android_build_failure_record_rejected",409);
      const persisted=await env.DB.prepare(
        "SELECT j.status,t.consumed_at FROM jobs j INNER JOIN b2_revision_build_tickets t "+
        "ON t.job_id=j.job_id WHERE j.job_id=? AND j.status='failed' "+
        "AND j.runner_run_id=? AND t.ticket_id=? AND t.consumed_at=?"
      ).bind(row.job_id,claims.runId,row.ticket_id,finishedAt).first();
      if (!persisted || persisted.status!=="failed" || persisted.consumed_at!==finishedAt)
        return reject("android_build_failure_persistence_failed",503);
      return json(200,{status:"failed",job_id:row.job_id,reason_code:body.reason_code,finished_at:finishedAt});
    } catch { return unavailable(); }
  }

  if (url.pathname === BUILD_FAILURE_PATH) {
    if (request.method!=="POST") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-website-staging.yml"));
    if (auth.response) return auth.response;
    const ticket=ticketBearer(new Request(request.url,{headers:{
      "x-b2-revision-ticket":request.headers.get("x-b2-build-ticket")||""
    }}));
    if (!ticket) return reject("unauthorized",401);
    const body=await readBoundedJson(request,2048);
    if (!body || typeof body!=="object" || Array.isArray(body) ||
        Object.keys(body).join(",")!=="reason_code" ||
        typeof body.reason_code!=="string" || !/^[a-z0-9_]{1,80}$/.test(body.reason_code))
      return reject("invalid_b2_build_failure_report");
    try {
      const claims=auth.claims;
      const hash=await sha256Hex(new TextEncoder().encode(ticket));
      const row=await env.DB.prepare(
        "SELECT ticket_id,project_id,job_id,repository_id,owner_id,workflow_sha,workflow_ref,"+
        "environment,run_id,run_attempt FROM b2_revision_build_tickets "+
        "WHERE ticket_sha256=? AND ticket_kind='job-failure' AND consumed_at IS NULL "+
        "AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')"
      ).bind(hash).first();
      if (!row) return reject("b2_failure_ticket_not_found_or_expired",404);
      if (row.repository_id!==claims.repositoryId || row.owner_id!==claims.ownerId ||
          row.workflow_sha!==claims.workflowSha || row.workflow_ref!==claims.ref ||
          row.environment!==claims.environment || row.run_id!==claims.runId ||
          Number(row.run_attempt)!==Number(claims.runAttempt))
        return reject("b2_failure_ticket_workflow_identity_mismatch",403);
      const now=new Date().toISOString();
      const results=await env.DB.batch([
        env.DB.prepare("UPDATE b2_revision_build_tickets SET consumed_at=? WHERE ticket_id=? "+
          "AND consumed_at IS NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(now,row.ticket_id),
        env.DB.prepare("UPDATE jobs SET status='failed',finished_at=? WHERE job_id=? "+
          "AND status='running' AND runner_run_id=?").bind(now,row.job_id,claims.runId),
        env.DB.prepare("INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json) "+
          "VALUES(?,?,?,?,?,?,?)").bind("b2-build-failed:"+row.ticket_id,
          "github-actions:"+claims.repositoryId+":"+claims.runId+":"+claims.runAttempt,
          "build.b2_revision_job.failed","job",row.job_id,row.project_id,
          JSON.stringify({reason_code:body.reason_code,run_id:claims.runId,
            run_attempt:Number(claims.runAttempt)}))
      ]);
      if (!Array.isArray(results) || results.length!==3 ||
          results.some(result=>result?.success===false) ||
          results.some(result=>Number(result?.meta?.changes)!==1))
        return reject("b2_build_failure_record_rejected",409);
      return json(200,{status:"failed",job_id:row.job_id,reason_code:body.reason_code,finished_at:now});
    } catch { return unavailable(); }
  }

  // Android uses an isolated result-ticket route. Website admission remains unchanged.
  if (url.pathname === ANDROID_RESULT_TICKET_PATH) {
    if (request.method!=="POST") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-android-staging.yml"));
    if (auth.response) return auth.response;
    const body=await readBoundedJson(request,2048);
    if (!body || typeof body!=="object" || Array.isArray(body) ||
        Object.keys(body).sort().join(",")!=="job_id,revision_id,ticket_kind" ||
        typeof body.job_id!=="string" || !/^[A-Za-z0-9-]{16,64}$/.test(body.job_id) ||
        typeof body.revision_id!=="string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.revision_id) ||
        body.ticket_kind!=="artifact-upload")
      return reject("invalid_android_result_ticket_request");
    const claims=auth.claims;
    try {
      const row=await env.DB.prepare(
        "SELECT j.job_id,j.project_id,j.revision_id,j.target,j.status,j.runner_run_id,"+
        "r.source_sha256,r.manifest_sha256 FROM jobs j "+
        "INNER JOIN projects p ON p.project_id=j.project_id "+
        "INNER JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id "+
        "INNER JOIN revisions r ON r.project_id=j.project_id AND r.revision_id=j.revision_id "+
        "INNER JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id "+
        "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 "+
        "WHERE j.job_id=? AND j.revision_id=? AND j.target='android-group' "+
        "AND j.status='running' AND j.runner_run_id=? AND p.slug='asettrack-android' "+
        "AND p.status='active' AND e.name='staging' AND e.approval_required=1"
      ).bind(body.job_id,body.revision_id,claims.runId).first();
      if (!row) return reject("active_verified_android_staging_job_not_found",404);
      const ticket=base64url(crypto.getRandomValues(new Uint8Array(32)));
      const ticketId=crypto.randomUUID();
      const ticketHash=await sha256Hex(new TextEncoder().encode(ticket));
      const expiresAt=new Date(Date.now()+10*60*1000).toISOString();
      const inserted=await env.DB.prepare(
        "INSERT INTO b2_revision_build_tickets "+
        "(ticket_id,ticket_sha256,ticket_kind,project_id,revision_id,job_id,target,source_sha256,"+
        "manifest_sha256,repository_id,owner_id,workflow_sha,workflow_ref,environment,run_id,run_attempt,expires_at) "+
        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'staging',?,?,?)"
      ).bind(ticketId,ticketHash,body.ticket_kind,row.project_id,row.revision_id,row.job_id,row.target,
        row.source_sha256,row.manifest_sha256,claims.repositoryId,claims.ownerId,claims.workflowSha,
        claims.ref,claims.runId,Number(claims.runAttempt),expiresAt).run();
      if (inserted?.success===false) return reject("android_result_ticket_issue_rejected",409);
      const persisted=await env.DB.prepare(
        "SELECT ticket_id FROM b2_revision_build_tickets WHERE ticket_id=? AND ticket_sha256=? "+
        "AND ticket_kind=? AND project_id=? AND revision_id=? AND job_id=? AND target='android-group' "+
        "AND repository_id=? AND owner_id=? AND workflow_sha=? AND workflow_ref=? "+
        "AND environment='staging' AND run_id=? AND run_attempt=? AND expires_at=? AND consumed_at IS NULL"
      ).bind(ticketId,ticketHash,body.ticket_kind,row.project_id,row.revision_id,row.job_id,
        claims.repositoryId,claims.ownerId,claims.workflowSha,claims.ref,claims.runId,
        Number(claims.runAttempt),expiresAt).first();
      if (persisted?.ticket_id!==ticketId) return reject("android_result_ticket_issue_rejected",409);
      return json(201,{ticket,ticket_id:ticketId,ticket_kind:body.ticket_kind,target:"android-group",
        job_id:row.job_id,revision_id:row.revision_id,expires_at:expiresAt});
    } catch(error) {
      const reason=/^[A-Za-z0-9_]+$/.test(error?.message||"")?error.message:"android_result_ticket_issue_failed";
      return reject(reason,503);
    }
  }

  if (url.pathname === RESULT_TICKET_PATH) {
    if (request.method!=="POST") return reject("method_not_allowed",405);
    const auth=await authenticate(request,env,verifyOidc,
      expectedOidc(env,"devstudio-b2-website-staging.yml"));
    if (auth.response) return auth.response;
    const body=await readBoundedJson(request,2048);
    if (!body || typeof body!=="object" || Array.isArray(body) ||
        Object.keys(body).sort().join(",")!=="job_id,revision_id,ticket_kind" ||
        typeof body.job_id!=="string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.job_id) ||
        typeof body.revision_id!=="string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.revision_id) ||
        !["artifact-upload","job-failure"].includes(body.ticket_kind))
      return reject("invalid_b2_result_ticket_request");
    const claims=auth.claims;
    try {
      const row=await env.DB.prepare(
        "SELECT j.job_id,j.project_id,j.revision_id,j.target,j.status,j.runner_run_id,"+
        "r.source_sha256,r.manifest_sha256 FROM jobs j "+
        "INNER JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id "+
        "INNER JOIN revisions r ON r.project_id=j.project_id AND r.revision_id=j.revision_id "+
        "INNER JOIN revision_verifications v ON v.project_id=r.project_id AND v.revision_id=r.revision_id "+
        "AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256 "+
        "WHERE j.job_id=? AND j.revision_id=? AND j.target='website' AND j.status='running' "+
        "AND j.runner_run_id=? AND e.name='staging' AND e.approval_required=1"
      ).bind(body.job_id,body.revision_id,claims.runId).first();
      if (!row) return reject("active_verified_website_staging_job_not_found",404);
      const ticket=base64url(crypto.getRandomValues(new Uint8Array(32)));
      const ticketId=crypto.randomUUID();
      const ticketHash=await sha256Hex(new TextEncoder().encode(ticket));
      const expiresAt=new Date(Date.now()+10*60*1000).toISOString();
      const inserted=await env.DB.prepare(
        "INSERT INTO b2_revision_build_tickets "+
        "(ticket_id,ticket_sha256,ticket_kind,project_id,revision_id,job_id,target,source_sha256,"+
        "manifest_sha256,repository_id,owner_id,workflow_sha,workflow_ref,environment,run_id,run_attempt,expires_at) "+
        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'staging',?,?,?)"
      ).bind(ticketId,ticketHash,body.ticket_kind,row.project_id,row.revision_id,row.job_id,row.target,
        row.source_sha256,row.manifest_sha256,claims.repositoryId,claims.ownerId,claims.workflowSha,
        claims.ref,claims.runId,Number(claims.runAttempt),expiresAt).run();
      if (inserted?.success===false)
        return reject("b2_result_ticket_issue_rejected",409);
      // INSERT audit triggers may affect D1 change metadata; verify the exact ticket row.
      const persistedTicket=await env.DB.prepare(
        "SELECT ticket_id FROM b2_revision_build_tickets WHERE ticket_id=? AND ticket_sha256=? " +
        "AND ticket_kind=? AND project_id=? AND revision_id=? AND job_id=? AND target='website' " +
        "AND repository_id=? AND owner_id=? AND workflow_sha=? AND workflow_ref=? " +
        "AND environment='staging' AND run_id=? AND run_attempt=? AND expires_at=? AND consumed_at IS NULL"
      ).bind(ticketId,ticketHash,body.ticket_kind,row.project_id,row.revision_id,row.job_id,
        claims.repositoryId,claims.ownerId,claims.workflowSha,claims.ref,claims.runId,
        Number(claims.runAttempt),expiresAt).first();
      if (persistedTicket?.ticket_id!==ticketId)
        return reject("b2_result_ticket_issue_rejected",409);
      return json(201,{ticket,ticket_id:ticketId,ticket_kind:body.ticket_kind,
        job_id:row.job_id,revision_id:row.revision_id,expires_at:expiresAt});
    } catch(error) {
      const reason=/^[A-Za-z0-9_]+$/.test(error?.message||"")?error.message:"b2_result_ticket_issue_failed";
      return reject(reason,503);
    }
  }

  if (url.pathname === BUILD_BUNDLE_PATH) {
    if (request.method !== "GET") return reject("method_not_allowed", 405);
    const auth = await authenticate(request, env, verifyOidc,
      expectedOidc(env, "devstudio-b2-website-staging.yml"));
    if (auth.response) return auth.response;
    const ticket = ticketBearer(request);
    if (!ticket) return reject("unauthorized", 401);
    const ticketHash = await sha256Hex(new TextEncoder().encode(ticket));
    let container = null, archive = null, manifest = null;
    try {
      const claims = auth.claims;
      const row = await env.DB.prepare(
        "SELECT t.ticket_id,t.project_id,t.revision_id,t.job_id,t.target,t.source_sha256,t.manifest_sha256," +
        "t.repository_id,t.owner_id,t.workflow_sha,t.workflow_ref,t.environment,t.run_id,t.run_attempt,t.expires_at," +
        "s.container_object_key,s.container_sha256,s.container_bytes,s.archive_bytes,s.manifest_object_key," +
        "s.validation_level,p.slug,j.status AS job_status,j.runner_run_id " +
        "FROM b2_revision_build_tickets t " +
        "INNER JOIN source_vault_registrations s ON s.project_id=t.project_id AND s.revision_id=t.revision_id " +
        "INNER JOIN projects p ON p.project_id=t.project_id " +
        "INNER JOIN jobs j ON j.job_id=t.job_id AND j.project_id=t.project_id AND j.revision_id=t.revision_id " +
        "WHERE t.ticket_sha256=? AND t.ticket_kind='build-download' AND t.consumed_at IS NULL " +
        "AND t.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')"
      ).bind(ticketHash).first();
      if (!row) return reject("b2_build_ticket_not_found_or_expired",404);
      if (row.repository_id !== claims.repositoryId || row.owner_id !== claims.ownerId ||
          row.workflow_sha !== claims.workflowSha || row.workflow_ref !== claims.ref ||
          row.environment !== claims.environment || row.run_id !== claims.runId ||
          Number(row.run_attempt) !== Number(claims.runAttempt))
        return reject("b2_build_ticket_workflow_identity_mismatch",403);
      if (row.target !== "website" || row.slug !== "asettrack-website" ||
          row.validation_level !== "archive_safety_required_paths" ||
          row.job_status !== "running" || row.runner_run_id !== claims.runId)
        return reject("b2_build_ticket_job_or_source_identity_mismatch",409);
      const inspector = await inspectorFactory({
        applicationKeyId:env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID,
        applicationKey:env.B2_SOURCE_INSPECTION_APPLICATION_KEY,
        expectedBucketId:env.B2_SOURCE_EXPECTED_BUCKET_ID,
        expectedBucketName:env.B2_SOURCE_EXPECTED_BUCKET_NAME
      });
      const workspace = await workspaceFactory({
        applicationKeyId:env.B2_WORKSPACE_KEY_ID,
        applicationKey:env.B2_WORKSPACE_APPLICATION_KEY,
        expectedBucketId:env.B2_SOURCE_EXPECTED_BUCKET_ID,
        expectedBucketName:env.B2_SOURCE_EXPECTED_BUCKET_NAME
      });
      [container,manifest] = await Promise.all([
        inspector.readImmutable({objectName:row.container_object_key,
          expectedSha256:row.container_sha256,maximumBytes:MAX_CONTAINER_BYTES}),
        workspace.readImmutable({objectName:row.manifest_object_key,
          expectedSha256:row.manifest_sha256,maximumBytes:MAX_MANIFEST_BYTES})
      ]);
      if (container?.readbackVerified !== true || container.storedBytes !== row.container_bytes ||
          manifest?.readbackVerified !== true || manifest.bytes.byteLength < 2)
        return unavailable();
      archive = await decrypt({containerBytes:container.bytes,
        derivedKeyBase64:env.B2_SOURCE_BUNDLE_DERIVED_KEY_B64,
        maximumContainerBytes:MAX_CONTAINER_BYTES,maximumPlaintextBytes:MAX_ARCHIVE_BYTES});
      if (!(archive instanceof Uint8Array) || archive.byteLength !== row.archive_bytes ||
          await sha256Hex(archive) !== row.source_sha256)
        return reject("b2_build_archive_sha256_mismatch",422);
      const inspection = inspectZip(archive);
      if (!inspection?.ok || !Array.isArray(inspection.value?.entries) ||
          !archiveHasTarget(inspection.value.entries,TARGETS.website))
        return reject("b2_build_archive_safety_or_target_rejected",422);
      let manifestValue;
      try { manifestValue=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(manifest.bytes)); }
      catch { return reject("b2_build_manifest_invalid",422); }
      const expectedManifest = {archive_size:row.archive_bytes,manifest_version:1,
        project_slug:row.slug,revision_id:row.revision_id,
        source_sha256:row.source_sha256,target:"website"};
      if (!manifestValue || typeof manifestValue!=="object" || Array.isArray(manifestValue) ||
          Object.keys(manifestValue).sort().join(",")!==Object.keys(expectedManifest).sort().join(",") ||
          Object.entries(expectedManifest).some(([key,value])=>manifestValue[key]!==value))
        return reject("b2_build_manifest_identity_mismatch",422);
      const consumedAt = new Date().toISOString();
      const consumed = await env.DB.prepare(
        "UPDATE b2_revision_build_tickets SET consumed_at=? WHERE ticket_id=? " +
        "AND ticket_sha256=? AND consumed_at IS NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')"
      ).bind(consumedAt,row.ticket_id,ticketHash).run();
      if (consumed?.success===false)
        return reject("b2_build_ticket_already_consumed",409);
      // D1 meta.changes is not a reliable cross-runtime proof of an UPDATE.
      // Confirm the exact one-time ticket transition from durable state before releasing bytes.
      const consumedTicket = await env.DB.prepare(
        "SELECT ticket_id FROM b2_revision_build_tickets " +
        "WHERE ticket_id=? AND ticket_sha256=? AND consumed_at=?"
      ).bind(row.ticket_id,ticketHash,consumedAt).first();
      if (consumedTicket?.ticket_id !== row.ticket_id)
        return reject("b2_build_ticket_already_consumed",409);
      const headers = new Headers({
        "content-type":"application/zip","content-length":String(archive.byteLength),
        "content-disposition":'attachment; filename="website-source.zip"',
        "x-source-sha256":row.source_sha256,"x-manifest-sha256":row.manifest_sha256,
        "x-palapa-manifest":base64url(manifest.bytes),"x-b2-build-ticket-id":row.ticket_id,
        "cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"
      });
      const bytes=archive; archive=null;
      return new Response(bytes,{status:200,headers});
    } catch(error) {
      const reason=/^[A-Za-z0-9_]+$/.test(error?.message||"")?error.message:"b2_build_source_delivery_failed";
      console.error("[DevStudio B2 build runner]",JSON.stringify({errorCode:reason}));
      return reject(reason,503);
    } finally {
      container?.bytes?.fill(0); manifest?.bytes?.fill(0); archive?.fill(0);
    }
  }

  if (url.pathname === BUNDLE_PATH || url.pathname === ANDROID_BUILD_BUNDLE_PATH) {
    if (request.method !== "GET") return reject("method_not_allowed", 405);
    const androidBuildDownload=url.pathname===ANDROID_BUILD_BUNDLE_PATH;
    const auth = await authenticate(request, env, verifyOidc,
      androidBuildDownload ? expectedOidc(env,"devstudio-b2-android-staging.yml") : undefined);
    if (auth.response) return auth.response;
    const ticket = ticketBearer(request);
    if (!ticket) return reject("unauthorized", 401);
    const ticketHash = await sha256Hex(new TextEncoder().encode(ticket));
    let container = null, archive = null, manifest = null;
    try {
      const claims = auth.claims;
      let row = await env.DB.prepare(
        "SELECT t.ticket_id,'android-dependency-preflight-download' AS ticket_kind,t.project_id,t.revision_id,t.target,"+
        "t.container_object_key,t.container_sha256,t.container_bytes,t.source_sha256,t.archive_bytes,"+
        "t.manifest_object_key,t.manifest_sha256,t.repository_id,t.owner_id,t.workflow_sha,t.workflow_ref,"+
        "t.environment,t.run_id,t.run_attempt,t.expires_at,s.validation_level,p.slug "+
        "FROM android_dependency_preflight_tickets t "+
        "INNER JOIN source_vault_registrations s ON s.registration_id=t.registration_id "+
        "INNER JOIN projects p ON p.project_id=t.project_id "+
        "WHERE t.ticket_sha256=? AND t.consumed_at IS NULL "+
        "AND t.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')"
      ).bind(ticketHash).first();
      if (!row) row = await env.DB.prepare(
        "SELECT t.ticket_id,'verify-download' AS ticket_kind,t.project_id,t.revision_id,t.target,t.container_object_key,t.container_sha256,"+
        "t.container_bytes,t.source_sha256,t.archive_bytes,t.manifest_object_key,t.manifest_sha256,"+
        "t.repository_id,t.owner_id,t.workflow_sha,t.workflow_ref,t.environment,t.run_id,t.run_attempt,"+
        "t.expires_at,s.validation_level,p.slug "+
        "FROM source_revision_access_tickets t "+
        "INNER JOIN source_vault_registrations s ON s.registration_id=t.registration_id "+
        "INNER JOIN projects p ON p.project_id=t.project_id "+
        "WHERE t.ticket_sha256=? AND t.ticket_kind='verify-download' AND t.consumed_at IS NULL "+
        "AND t.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')"
      ).bind(ticketHash).first();
      if (!row) row = await env.DB.prepare(
        "SELECT t.ticket_id,t.ticket_kind,t.project_id,t.revision_id,t.target,"+
        "s.container_object_key,s.container_sha256,s.container_bytes,t.source_sha256,s.archive_bytes,"+
        "s.manifest_object_key,t.manifest_sha256,t.repository_id,t.owner_id,t.workflow_sha,t.workflow_ref,"+
        "t.environment,t.run_id,t.run_attempt,t.expires_at,s.validation_level,p.slug "+
        "FROM b2_revision_build_tickets t "+
        "INNER JOIN source_vault_registrations s ON s.project_id=t.project_id AND s.revision_id=t.revision_id "+
        "INNER JOIN projects p ON p.project_id=t.project_id "+
        "INNER JOIN jobs j ON j.job_id=t.job_id AND j.project_id=t.project_id AND j.revision_id=t.revision_id "+
        "WHERE t.ticket_sha256=? AND t.ticket_kind='build-download' AND t.target='android-group' "+
        "AND t.consumed_at IS NULL AND t.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') "+
        "AND j.target='android-group' AND j.status='running' AND j.runner_run_id=t.run_id"
      ).bind(ticketHash).first();
      if (!row) return reject("b2_revision_ticket_not_found_or_expired", 404);
      if (row.repository_id !== claims.repositoryId || row.owner_id !== claims.ownerId ||
          row.workflow_sha !== claims.workflowSha || row.workflow_ref !== claims.ref ||
          row.environment !== claims.environment || row.run_id !== claims.runId ||
          Number(row.run_attempt) !== Number(claims.runAttempt))
        return reject("b2_revision_ticket_workflow_identity_mismatch", 403);
      if (androidBuildDownload && (row.ticket_kind!=="build-download" ||
          row.target!=="android-group" || row.slug!=="asettrack-android"))
        return reject("android_build_source_ticket_target_mismatch",409);
      if (!androidBuildDownload && row.ticket_kind==="build-download")
        return reject("android_build_source_ticket_wrong_endpoint",403);
      if (row.validation_level !== "archive_safety_required_paths")
        return reject("b2_revision_registration_validation_level_mismatch", 409);
      if (TARGETS[row.target]?.slug !== row.slug)
        return reject("b2_revision_registration_project_slug_mismatch", 409);

      const inspector = await inspectorFactory({
        applicationKeyId: env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID,
        applicationKey: env.B2_SOURCE_INSPECTION_APPLICATION_KEY,
        expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
        expectedBucketName: env.B2_SOURCE_EXPECTED_BUCKET_NAME
      });
      const workspace = await workspaceFactory({
        applicationKeyId: env.B2_WORKSPACE_KEY_ID,
        applicationKey: env.B2_WORKSPACE_APPLICATION_KEY,
        expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
        expectedBucketName: env.B2_SOURCE_EXPECTED_BUCKET_NAME
      });
      [container, manifest] = await Promise.all([
        inspector.readImmutable({
          objectName: row.container_object_key, expectedSha256: row.container_sha256,
          maximumBytes: MAX_CONTAINER_BYTES
        }),
        workspace.readImmutable({
          objectName: row.manifest_object_key, expectedSha256: row.manifest_sha256,
          maximumBytes: MAX_MANIFEST_BYTES
        })
      ]);
      if (container?.readbackVerified !== true || container.storedBytes !== row.container_bytes ||
          manifest?.readbackVerified !== true || manifest.bytes.byteLength < 2)
        return unavailable();

      archive = await decrypt({
        containerBytes: container.bytes,
        derivedKeyBase64: env.B2_SOURCE_BUNDLE_DERIVED_KEY_B64,
        maximumContainerBytes: MAX_CONTAINER_BYTES,
        maximumPlaintextBytes: MAX_ARCHIVE_BYTES
      });
      if (!(archive instanceof Uint8Array) || archive.byteLength !== row.archive_bytes ||
          await sha256Hex(archive) !== row.source_sha256)
        return reject("b2_revision_archive_sha256_mismatch", 422);
      const inspection = inspectZip(archive);
      if (!inspection?.ok || !Array.isArray(inspection.value?.entries) ||
          !archiveHasTarget(inspection.value.entries, TARGETS[row.target]))
        return reject("b2_revision_archive_safety_or_target_rejected", 422);

      let manifestValue;
      try { manifestValue = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifest.bytes)); }
      catch { return reject("b2_revision_manifest_invalid", 422); }
      const expectedManifest = {
        archive_size: row.archive_bytes,
        manifest_version: 1,
        project_slug: row.slug,
        revision_id: row.revision_id,
        source_sha256: row.source_sha256,
        target: row.target
      };
      if (!manifestValue || typeof manifestValue !== "object" || Array.isArray(manifestValue) ||
          Object.keys(manifestValue).sort().join(",") !== Object.keys(expectedManifest).sort().join(",") ||
          Object.entries(expectedManifest).some(([key, value]) => manifestValue[key] !== value))
        return reject("b2_revision_manifest_identity_mismatch", 422);

      const consumedAt = new Date().toISOString();
      const ticketTable=row.ticket_kind==="android-dependency-preflight-download"
        ?"android_dependency_preflight_tickets"
        :row.ticket_kind==="build-download"?"b2_revision_build_tickets":"source_revision_access_tickets";
      await env.DB.prepare(
        "UPDATE "+ticketTable+" SET consumed_at=? "+
        "WHERE ticket_id=? AND ticket_sha256=? AND consumed_at IS NULL "+
        "AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')"
      ).bind(consumedAt,row.ticket_id,ticketHash).run();

      // D1 runtime metadata is not a reliable cross-version indication of UPDATE
      // changes. Confirm the exact one-time transition durably before returning
      // the source bytes. The unique timestamp makes a previously consumed ticket
      // fail closed, while avoiding false 409s when metadata omits the change count.
      const consumedTicket = await env.DB.prepare(
        "SELECT ticket_id FROM "+ticketTable+" WHERE ticket_id=? AND ticket_sha256=? AND consumed_at=?"
      ).bind(row.ticket_id,ticketHash,consumedAt).first();
      if (consumedTicket?.ticket_id !== row.ticket_id)
        return reject("b2_revision_ticket_already_consumed", 409);

      const headers = new Headers({
        "content-type": "application/zip",
        "content-length": String(archive.byteLength),
        "content-disposition": 'attachment; filename="' + row.target + "-source.zip" + '"',
        "x-source-sha256": row.source_sha256,
        "x-manifest-sha256": row.manifest_sha256,
        "x-palapa-manifest": base64url(manifest.bytes),
        "x-b2-revision-ticket-id": row.ticket_id,
        "x-b2-container-sha256": row.container_sha256,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer"
      });
      const responseBytes = archive;
      archive = null;
      return new Response(responseBytes, { status: 200, headers });
    } catch (error) {
      const reason = /^[A-Za-z0-9_]+$/.test(error?.message || "") ? error.message : "b2_revision_delivery_failed";
      console.error("[DevStudio B2 revision runner]", JSON.stringify({ errorCode: reason }));
      return reject(reason, 503);
    } finally {
      container?.bytes?.fill(0);
      manifest?.bytes?.fill(0);
      archive?.fill(0);
    }
  }

  if (url.pathname === REPORT_PATH) {
    if (request.method !== "POST") return reject("method_not_allowed", 405);
    const auth = await authenticate(request, env, verifyOidc);
    if (auth.response) return auth.response;
    const body = await readBoundedJson(request, 16 * 1024);
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).sort().join(",") !== "report_base64url,report_sha256,ticket_id" ||
        typeof body.ticket_id !== "string" || !/^[0-9a-f-]{36}$/.test(body.ticket_id) ||
        typeof body.report_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(body.report_sha256) ||
        typeof body.report_base64url !== "string" || body.report_base64url.length < 4 ||
        body.report_base64url.length > 12000 || !/^[A-Za-z0-9_-]+$/.test(body.report_base64url))
      return reject("invalid_b2_revision_verification_report");
    let reportBytes;
    try {
      const normalized = body.report_base64url.replace(/-/g, "+").replace(/_/g, "/");
      const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
      reportBytes = Uint8Array.from(binary, char => char.charCodeAt(0));
      if (base64url(reportBytes) !== body.report_base64url) return reject("report_encoding_rejected");
    } catch { return reject("report_encoding_rejected"); }
    if (reportBytes.byteLength < 2 || reportBytes.byteLength > 8 * 1024 ||
        await sha256Hex(reportBytes) !== body.report_sha256)
      return reject("report_sha256_mismatch");
    let report;
    try { report = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(reportBytes)); }
    catch { return reject("report_invalid_json"); }
    const baseReportKeys = [
      "archive_size", "entry_count", "expanded_bytes", "expanded_bytes_limit",
      "manifest_sha256", "ok", "project_slug", "report_status",
      "revision_id", "source_sha256", "target", "verifier_version"
    ];
    const androidChecksumKeys = [
      "gradle_distribution_checksum_source", "gradle_distribution_sha256"
    ];
    const expectedReportKeys = report?.target === "android-group"
      ? [...baseReportKeys, ...androidChecksumKeys].sort()
      : baseReportKeys;
    if (!report || typeof report !== "object" || Array.isArray(report) ||
        Object.keys(report).sort().join(",") !== expectedReportKeys.join(",") ||
        report.ok !== true || report.report_status !== "passed" ||
        report.verifier_version !== "1.0.0" ||
        !Number.isSafeInteger(report.archive_size) || report.archive_size < 22 ||
        !Number.isSafeInteger(report.entry_count) || report.entry_count < 1 || report.entry_count > 5000 ||
        !Number.isSafeInteger(report.expanded_bytes) || report.expanded_bytes < 0 ||
        report.expanded_bytes > MAX_ARCHIVE_BYTES ||
        report.expanded_bytes_limit !== MAX_ARCHIVE_BYTES ||
        !/^[a-f0-9]{64}$/.test(report.source_sha256 || "") ||
        !/^[a-f0-9]{64}$/.test(report.manifest_sha256 || "") ||
        typeof report.project_slug !== "string" ||
        !/^[a-z0-9][a-z0-9-]{0,62}$/.test(report.project_slug) ||
        typeof report.revision_id !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(report.revision_id) ||
        !["website", "android-group"].includes(report.target) ||
        (report.target === "android-group" &&
          (!/^[a-f0-9]{64}$/.test(report.gradle_distribution_sha256 || "") ||
           report.gradle_distribution_checksum_source !== "official_external_checksum")))
      return reject("report_policy_rejected");

    try {
      const claims = auth.claims;
      const row = await env.DB.prepare(
        "SELECT t.ticket_id,t.project_id,t.revision_id,t.target,t.source_sha256,t.manifest_sha256," +
        "t.repository_id,t.owner_id,t.workflow_sha,t.workflow_ref,t.environment,t.run_id,t.run_attempt," +
        "t.consumed_at,s.archive_bytes,p.slug " +
        "FROM source_revision_access_tickets t " +
        "INNER JOIN source_vault_registrations s ON s.registration_id=t.registration_id " +
        "INNER JOIN projects p ON p.project_id=t.project_id " +
        "WHERE t.ticket_id=? AND t.ticket_kind='verify-download' AND t.consumed_at IS NOT NULL"
      ).bind(body.ticket_id).first();
      if (!row) return reject("b2_revision_ticket_not_consumed", 403);
      if (row.repository_id !== claims.repositoryId || row.owner_id !== claims.ownerId ||
          row.workflow_sha !== claims.workflowSha || row.workflow_ref !== claims.ref ||
          row.environment !== claims.environment || row.run_id !== claims.runId ||
          Number(row.run_attempt) !== Number(claims.runAttempt))
        return reject("b2_revision_report_workflow_identity_mismatch", 403);
      if (report.project_slug !== row.slug || report.revision_id !== row.revision_id ||
          report.target !== row.target || report.archive_size !== row.archive_bytes ||
          report.source_sha256 !== row.source_sha256 ||
          report.manifest_sha256 !== row.manifest_sha256)
        return reject("b2_revision_report_identity_mismatch", 409);
      const verificationId = crypto.randomUUID();
      const verifiedAt = new Date().toISOString();
      const verifiedBy = "github-actions:" + claims.repositoryId + ":" + claims.runId + ":" + claims.runAttempt;
      const results = await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO revision_verifications " +
          "(verification_id,project_id,revision_id,source_sha256,manifest_sha256,report_sha256," +
          "verifier_version,verified_by,verified_at) VALUES(?,?,?,?,?,?,?,?,?)"
        ).bind(verificationId, row.project_id, row.revision_id, row.source_sha256,
          row.manifest_sha256, body.report_sha256, report.verifier_version, verifiedBy, verifiedAt),
        env.DB.prepare(
          "INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json) " +
          "VALUES(?,?,?,?,?,?,?)"
        ).bind("b2-revision-verified:" + verificationId, verifiedBy, "source.b2_revision.verified",
          "revision", row.revision_id, row.project_id, JSON.stringify({
            target: row.target, source_sha256: row.source_sha256,
            manifest_sha256: row.manifest_sha256, report_sha256: body.report_sha256,
            verifier_version: report.verifier_version, run_id: claims.runId,
            run_attempt: Number(claims.runAttempt),
            ...(report.target === "android-group" ? {
              gradle_distribution_sha256: report.gradle_distribution_sha256,
              gradle_distribution_checksum_source: report.gradle_distribution_checksum_source
            } : {})
          }))
      ]);
      if (!Array.isArray(results) || results.length !== 2 ||
          results.some(result => result?.success === false) ||
          Number(results[0]?.meta?.changes) !== 1 ||
          Number(results[1]?.meta?.changes) !== 1)
        return reject("b2_revision_attestation_write_rejected", 409);
      return json(201, {
        status: "verified", verification_id: verificationId,
        revision_id: row.revision_id, target: row.target,
        source_sha256: row.source_sha256, manifest_sha256: row.manifest_sha256,
        report_sha256: body.report_sha256, verified_at: verifiedAt
      });
    } catch { return unavailable(); }
    finally { reportBytes.fill(0); }
  }

  return reject("not_found", 404);
}
