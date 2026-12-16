import { verifyGitHubActionsOidcToken } from "./github-oidc-verifier.js";
import { createB2PrivateSourceVault } from "./b2-private-source-vault.js";
import { sha256Hex } from "./source-intake-contract.js";

// Independent source lock. Runtime flags and secrets cannot activate runner access.
const OWNER_ACTIVATION_REQUIRED = true;
const TICKET_PATH = "/internal/runner/tickets";
const BUNDLE_PATH = "/internal/runner/source-bundle";
const MAX_BODY_BYTES = 2048;
const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 8 * 1024;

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

function unavailable() { return json(503, { error: "service_unavailable" }); }
function reject(reason, status = 400) { return json(status, { error: reason }); }
function isD1(db) {
  return db && typeof db.prepare === "function" && typeof db.batch === "function";
}
function encodeBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function randomTicket() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return encodeBase64Url(bytes);
}
function getRunnerExpected(env) {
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
function hasRunnerConfiguration(env) {
  const expected = getRunnerExpected(env);
  return env.DEVSTUDIO_API_ENABLED === "true" &&
    env.DEVSTUDIO_RUNNER_ENABLED === "true" &&
    env.SOURCE_ACCESS_TICKETS_READY === "true" &&
    env.SOURCE_INTAKE_LEDGER_READY === "true" &&
    isD1(env.DB) && typeof env.API_RATE_LIMITER?.limit === "function" &&
    typeof env.B2_SOURCE_APPLICATION_KEY_ID === "string" &&
    typeof env.B2_SOURCE_APPLICATION_KEY === "string" &&
    typeof env.B2_SOURCE_EXPECTED_BUCKET_ID === "string" &&
    typeof env.B2_SOURCE_EXPECTED_BUCKET_NAME === "string" &&
    Object.values(expected).every(value => typeof value === "string" && value.length > 0);
}

async function readBoundedBody(request, maximum) {
  if (!request.body?.getReader) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximum) {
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

function bearerToken(request) {
  const value = request.headers.get("authorization") || "";
  const match = value.match(/^Bearer ([A-Za-z0-9_-]{100,8192})$/);
  return match ? match[1] : null;
}
function bearerTicket(request) {
  const value = request.headers.get("authorization") || "";
  const match = value.match(/^Bearer ([A-Za-z0-9_-]{43})$/);
  return match ? match[1] : null;
}

async function runnerRateLimit(env, claims, ip, prefix) {
  if (!ip || ip.length > 64) return false;
  const [runLimit, ipLimit] = await Promise.all([
    env.API_RATE_LIMITER.limit({ key: prefix + ":run:" + claims.runId + ":" + claims.runAttempt }),
    env.API_RATE_LIMITER.limit({ key: prefix + ":ip:" + ip })
  ]);
  return runLimit?.success === true && ipLimit?.success === true;
}

async function authenticateRunner(request, env, verifyOidc) {
  const token = bearerToken(request);
  if (!token) return { ok: false, response: reject("unauthorized", 401) };
  const verified = await verifyOidc({
    token, expected: getRunnerExpected(env)
  });
  if (!verified.ok) return { ok: false, response: reject("unauthorized", 401) };
  const ip = request.headers.get("cf-connecting-ip");
  return { ok: true, claims: verified.value, ip };
}

/**
 * Issue a one-time ticket to a trusted GitHub-hosted staging workflow.
 * No source object key or B2 credential is returned to the runner.
 */
export async function handleRunnerTicketRequest({
  request, env, verifyOidc = verifyGitHubActionsOidcToken,
  ownerActivationRequired = OWNER_ACTIVATION_REQUIRED
}) {
  if (!request || !env) return unavailable();
  if (request.method !== "POST") return reject("method_not_allowed", 405);
  const url = new URL(request.url);
  if (url.pathname !== TICKET_PATH || url.search || url.hash) return reject("not_found", 404);
  if (ownerActivationRequired || !hasRunnerConfiguration(env)) return unavailable();

  const auth = await authenticateRunner(request, env, verifyOidc);
  if (!auth.ok) return auth.response;
  const { claims, ip } = auth;
  try {
    if (!(await runnerRateLimit(env, claims, ip, "runner-ticket")))
      return reject("rate_limited", 429);
  } catch { return unavailable(); }

  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json"))
    return reject("invalid_content_type", 415);
  const raw = await readBoundedBody(request, MAX_BODY_BYTES);
  if (!raw) return reject("request_too_large", 413);
  let body;
  try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); }
  catch { return reject("invalid_request"); }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).sort().join(",") !== "claim_id,job_id,ticket_kind" ||
      typeof body.claim_id !== "string" || !/^[A-Za-z0-9-]{16,64}$/.test(body.claim_id) ||
      !["verify-download", "build-download", "artifact-upload", "job-failure"].includes(body.ticket_kind) ||
      (body.ticket_kind === "verify-download" && body.job_id !== null) ||
      (["build-download", "artifact-upload", "job-failure"].includes(body.ticket_kind) &&
        (typeof body.job_id !== "string" || !/^[A-Za-z0-9-]{16,64}$/.test(body.job_id))))
    return reject("invalid_ticket_request");

  try {
    const claim = await env.DB.prepare(
      "SELECT c.claim_id,c.project_id,c.revision_id,c.target,c.source_sha256,c.manifest_sha256," +
      "c.storage_status,c.verification_id,r.source_object_key,r.manifest_object_key " +
      "FROM source_intake_claims c INNER JOIN revisions r " +
      "ON r.project_id=c.project_id AND r.revision_id=c.revision_id " +
      "WHERE c.claim_id=? AND c.storage_status IN ('stored','accounted') " +
      "AND c.source_readback_verified_at IS NOT NULL AND c.manifest_readback_verified_at IS NOT NULL"
    ).bind(body.claim_id).first();
    if (!claim) return reject("source_claim_not_found", 404);
    if (body.ticket_kind === "verify-download" && claim.verification_id !== null)
      return reject("revision_already_verified", 409);

    let job = null;
    if (body.ticket_kind !== "verify-download") {
      job = await env.DB.prepare(
        "SELECT j.job_id,j.project_id,j.revision_id,j.target,j.status,j.runner_run_id,e.name AS environment_name " +
        "FROM jobs j INNER JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id " +
        "INNER JOIN revision_verifications v ON v.project_id=j.project_id AND v.revision_id=j.revision_id " +
        "AND v.source_sha256=? AND v.manifest_sha256=? " +
        "WHERE j.job_id=? AND j.project_id=? AND j.revision_id=? AND j.target=?"
      ).bind(claim.source_sha256,claim.manifest_sha256,body.job_id,
        claim.project_id,claim.revision_id,claim.target).first();
      if (!job || job.environment_name !== "staging")
        return reject("staging_job_not_found",404);
      if (body.ticket_kind === "build-download" &&
          (job.status !== "queued" || job.runner_run_id !== null))
        return reject("staging_job_not_queued",409);
      if (["artifact-upload", "job-failure"].includes(body.ticket_kind) &&
          (job.status !== "running" || job.runner_run_id !== claims.runId))
        return reject("staging_job_not_owned_by_run",409);
    }

    const token = randomTicket();
    const ticketHash = await sha256Hex(new TextEncoder().encode(token));
    const expiresAt = new Date(Date.now() + (body.ticket_kind === "job-failure" ? 60 : 5) * 60 * 1000).toISOString();
    const insertTicket = env.DB.prepare(
      "INSERT INTO source_access_tickets " +
      "(ticket_id,ticket_sha256,ticket_kind,claim_id,job_id,project_id,revision_id,target," +
      "source_sha256,manifest_sha256,repository_id,workflow_sha,run_id,run_attempt,expires_at) " +
      "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
    ).bind(
      crypto.randomUUID(), ticketHash, body.ticket_kind, claim.claim_id, body.job_id,
      claim.project_id, claim.revision_id, claim.target, claim.source_sha256,
      claim.manifest_sha256, claims.repositoryId, claims.workflowSha,
      claims.runId, Number(claims.runAttempt), expiresAt
    );

    let failureToken = null;
    if (body.ticket_kind === "build-download") {
      failureToken = randomTicket();
      const failureHash = await sha256Hex(new TextEncoder().encode(failureToken));
      const failureExpiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      const insertFailureTicket = env.DB.prepare(
        "INSERT INTO source_access_tickets " +
        "(ticket_id,ticket_sha256,ticket_kind,claim_id,job_id,project_id,revision_id,target," +
        "source_sha256,manifest_sha256,repository_id,workflow_sha,run_id,run_attempt,expires_at) " +
        "VALUES(?,?,'job-failure',?,?,?,?,?,?,?,?,?,?,?,?)"
      ).bind(
        crypto.randomUUID(),failureHash,claim.claim_id,body.job_id,claim.project_id,
        claim.revision_id,claim.target,claim.source_sha256,claim.manifest_sha256,
        claims.repositoryId,claims.workflowSha,claims.runId,Number(claims.runAttempt),failureExpiresAt
      );
      const startedAt = new Date().toISOString();
      const actor = "github-actions:"+claims.repositoryId+":"+claims.runId+":"+claims.runAttempt;
      const results = await env.DB.batch([
        env.DB.prepare(
          "UPDATE jobs SET status='running',runner_run_id=? WHERE job_id=? AND project_id=? " +
          "AND revision_id=? AND target=? AND status='queued' AND runner_run_id IS NULL"
        ).bind(claims.runId,body.job_id,claim.project_id,claim.revision_id,claim.target),
        insertTicket,
        insertFailureTicket,
        env.DB.prepare(
          "INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json) " +
          "VALUES(?,?,?,?,?,?,?)"
        ).bind("job-runner-start:"+body.job_id+":"+claims.runId+":"+claims.runAttempt,
          actor,"job.runner.started","job",body.job_id,claim.project_id,
          JSON.stringify({run_id:claims.runId,run_attempt:Number(claims.runAttempt),
            target:claim.target,started_at:startedAt}))
      ]);
      if (!Array.isArray(results) || results.length !== 4 ||
          results.some(item=>item?.success===false) ||
          results.some(item=>Number(item?.meta?.changes)!==1))
        return reject("staging_job_admission_conflict",409);
    } else {
      const result = await insertTicket.run();
      if (result?.success === false || Number(result?.meta?.changes) !== 1)
        return reject("ticket_admission_rejected",409);
    }

    return json(201, {
      ticket: token, ticket_kind: body.ticket_kind, expires_at: expiresAt,
      run_id: claims.runId, run_attempt: Number(claims.runAttempt),
      ...(failureToken ? { failure_ticket: failureToken } : {})
    });
  } catch { return unavailable(); }
}

/**
 * Read the exact source bundle and consume its ticket only after successful
 * provider read-back, so a transient B2 error does not burn the ticket.
 */
export async function handleRunnerSourceBundleRequest({
  request, env, vaultFactory = createB2PrivateSourceVault,
  ownerActivationRequired = OWNER_ACTIVATION_REQUIRED
}) {
  if (!request || !env) return unavailable();
  if (request.method !== "GET") return reject("method_not_allowed", 405);
  const url = new URL(request.url);
  if (url.pathname !== BUNDLE_PATH || url.search || url.hash) return reject("not_found", 404);
  if (ownerActivationRequired || !hasRunnerConfiguration(env)) return unavailable();

  const token = bearerTicket(request);
  if (!token) return reject("unauthorized", 401);
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return unavailable();
  const ticketHash = await sha256Hex(new TextEncoder().encode(token));
  try {
    const [ticketLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "runner-source:ticket:" + ticketHash }),
      env.API_RATE_LIMITER.limit({ key: "runner-source:ip:" + ip })
    ]);
    if (ticketLimit?.success === false || ipLimit?.success === false)
      return reject("rate_limited", 429);
    if (!ticketLimit?.success || !ipLimit?.success) return unavailable();

    const row = await env.DB.prepare(
      "SELECT t.ticket_id,t.ticket_sha256,t.ticket_kind,t.claim_id,t.source_sha256,t.manifest_sha256," +
      "c.source_object_key,c.manifest_object_key,c.archive_size,c.manifest_size " +
      "FROM source_access_tickets t INNER JOIN source_intake_claims c ON c.claim_id=t.claim_id " +
      "INNER JOIN revisions r ON r.project_id=t.project_id AND r.revision_id=t.revision_id " +
      "WHERE t.ticket_sha256=? AND t.consumed_at IS NULL " +
      "AND t.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
      "AND t.ticket_kind IN ('verify-download','build-download') " +
      "AND c.storage_status IN ('stored','accounted') " +
      "AND c.source_sha256=t.source_sha256 AND c.manifest_sha256=t.manifest_sha256 " +
      "AND r.source_sha256=t.source_sha256 AND r.manifest_sha256=t.manifest_sha256"
    ).bind(ticketHash).first();
    if (!row) return reject("ticket_not_found_or_expired", 404);

    const vault = await vaultFactory({
      applicationKeyId: env.B2_SOURCE_APPLICATION_KEY_ID,
      applicationKey: env.B2_SOURCE_APPLICATION_KEY,
      expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_SOURCE_EXPECTED_BUCKET_NAME
    });
    const [source, manifest] = await Promise.all([
      vault.getImmutable({
        objectName: row.source_object_key, expectedSha256: row.source_sha256,
        maximumBytes: MAX_ARCHIVE_BYTES
      }),
      vault.getImmutable({
        objectName: row.manifest_object_key, expectedSha256: row.manifest_sha256,
        maximumBytes: MAX_MANIFEST_BYTES
      })
    ]);
    if (!source.readbackVerified || !manifest.readbackVerified ||
        source.storedBytes !== row.archive_size || manifest.storedBytes !== row.manifest_size ||
        await sha256Hex(source.bytes) !== row.source_sha256 ||
        await sha256Hex(manifest.bytes) !== row.manifest_sha256)
      return unavailable();

    const consumedAt = new Date().toISOString();
    const consumed = await env.DB.prepare(
      "UPDATE source_access_tickets SET consumed_at=? " +
      "WHERE ticket_sha256=? AND consumed_at IS NULL " +
      "AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')"
    ).bind(consumedAt, ticketHash).run();
    if (consumed?.success === false || Number(consumed?.meta?.changes) !== 1)
      return reject("ticket_already_consumed", 409);

    return new Response(source.bytes, {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-length": String(source.storedBytes),
        "content-disposition": 'attachment; filename="source.zip"',
        "x-palapa-manifest": encodeBase64Url(manifest.bytes),
        "x-source-sha256": row.source_sha256,
        "x-manifest-sha256": row.manifest_sha256,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer"
      }
    });
  } catch { return unavailable(); }
}
