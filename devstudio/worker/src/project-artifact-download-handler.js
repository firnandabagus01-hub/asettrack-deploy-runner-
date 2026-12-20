import { createB2PrivateSourceVault } from "./b2-private-source-vault.js";

const MAX_ARTIFACT_BYTES = 50 * 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;

function json(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer"
  }});
}
function reject(error, status = 400) { return json(status, { error }); }
function configured(env) {
  return env?.DEVSTUDIO_BUILD_CENTER_ENABLED === "true" && env.DB &&
    typeof env.DB.prepare === "function" && typeof env.API_RATE_LIMITER?.limit === "function" &&
    ["B2_ARTIFACT_READ_APPLICATION_KEY_ID","B2_ARTIFACT_READ_APPLICATION_KEY",
      "B2_ARTIFACT_EXPECTED_BUCKET_ID","B2_ARTIFACT_EXPECTED_BUCKET_NAME"]
      .every(key => typeof env[key] === "string" && env[key].length > 0);
}

/**
 * Stream a completed staging artifact only to a member of the owning project.
 * The object key is cross-checked against project/job identity and the stored
 * digest before B2 bytes are returned. The artifact credential is prefix-scoped.
 */
export async function handleProjectArtifactDownload({
  request, env, session, slug, jobId,
  vaultFactory = createB2PrivateSourceVault
}) {
  if (!request || !env || !session) return reject("service_unavailable", 503);
  if (request.method !== "GET") return reject("method_not_allowed", 405);
  if (!["operator", "admin"].includes(session.role))
    return reject("forbidden", 403);
  if (!SLUG.test(slug || "") || !JOB_ID.test(jobId || "")) return reject("invalid_job", 400);
  if (!configured(env)) return reject("service_unavailable", 503);

  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return reject("service_unavailable", 503);
  try {
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "artifact-download:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "artifact-download:ip:" + ip })
    ]);
    if (uidLimit?.success === false || ipLimit?.success === false)
      return reject("rate_limited", 429);
    if (!uidLimit?.success || !ipLimit?.success) return reject("service_unavailable", 503);

    // Membership is included in the lookup so unknown and unauthorized projects
    // are indistinguishable. No caller-supplied B2 key or digest is accepted.
    const row = await env.DB.prepare(
      "SELECT p.project_id,j.job_id,j.target,j.status,j.artifact_object_key,j.artifact_sha256,"+
      "e.name AS environment_name FROM projects p "+
      "INNER JOIN project_memberships m ON m.project_id=p.project_id "+
      "INNER JOIN jobs j ON j.project_id=p.project_id "+
      "INNER JOIN environments e ON e.project_id=j.project_id AND e.environment_id=j.environment_id "+
      "WHERE p.slug=? AND m.user_id=? AND p.status='active' AND j.job_id=? LIMIT 1"
    ).bind(slug, session.uid, jobId).first();
    if (!row) return reject("artifact_not_found", 404);
    if (row.status !== "succeeded" || row.environment_name !== "staging" ||
        typeof row.artifact_object_key !== "string" || !SHA256.test(row.artifact_sha256 || ""))
      return reject("artifact_not_available", 404);

    const extension = row.target === "android-group" ? "apk" :
      row.target === "website" ? "zip" : null;
    const expectedPrefix = "devstudio/artifacts/" + row.project_id + "/" + row.job_id + "/";
    const objectSuffix = row.artifact_object_key.startsWith(expectedPrefix)
      ? row.artifact_object_key.slice(expectedPrefix.length) : "";
    const keyPattern = extension
      ? new RegExp("^[A-Za-z0-9-]+-attempt-[1-9][0-9]*-" + row.artifact_sha256 + "\\." + extension + "$")
      : null;
    if (!keyPattern || !keyPattern.test(objectSuffix))
      return reject("artifact_metadata_rejected", 503);

    const vault = await vaultFactory({
      applicationKeyId: env.B2_ARTIFACT_READ_APPLICATION_KEY_ID,
      applicationKey: env.B2_ARTIFACT_READ_APPLICATION_KEY,
      expectedBucketId: env.B2_ARTIFACT_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_ARTIFACT_EXPECTED_BUCKET_NAME,
      requiredNamePrefix: "devstudio/artifacts/",
      requiredCapabilities: ["listFiles", "readFiles"]
    });
    const artifact = await vault.getImmutable({
      objectName: row.artifact_object_key,
      expectedSha256: row.artifact_sha256,
      maximumBytes: MAX_ARTIFACT_BYTES
    });
    if (!artifact?.readbackVerified || artifact.sha256 !== row.artifact_sha256 ||
        !(artifact.bytes instanceof Uint8Array) || artifact.bytes.byteLength < 1 ||
        artifact.bytes.byteLength !== artifact.storedBytes ||
        artifact.bytes.byteLength > MAX_ARTIFACT_BYTES)
      return reject("artifact_integrity_check_failed", 503);

    const audit = await env.DB.prepare(
      "INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,project_id,details_json) " +
      "VALUES(?,?,?,?,?,?,?)"
    ).bind(
      "artifact-download:" + crypto.randomUUID(),
      session.uid,
      "build.artifact_downloaded",
      "job",
      row.job_id,
      row.project_id,
      JSON.stringify({ target: row.target, artifact_sha256: row.artifact_sha256,
        artifact_bytes: artifact.bytes.byteLength })
    ).run();
    if (!audit?.success || Number(audit?.meta?.changes) !== 1)
      return reject("artifact_audit_write_failed", 503);

    const filename = "palapa-" + row.target + "-" + row.job_id + "." + extension;
    return new Response(artifact.bytes, { status: 200, headers: {
      "content-type": extension === "apk" ? "application/vnd.android.package-archive" : "application/zip",
      "content-length": String(artifact.bytes.byteLength),
      "content-disposition": 'attachment; filename="' + filename + '"',
      "x-artifact-sha256": row.artifact_sha256,
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store, max-age=0",
      "referrer-policy": "no-referrer",
      "vary": "cookie"
    }});
  } catch {
    return reject("service_unavailable", 503);
  }
}
