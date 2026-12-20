import { createB2ArtifactVault } from "./b2-artifact-vault.js";
import { sha256Hex } from "./source-intake-contract.js";

const PATH = "/api/v1/admin/artifact-vault/canary";
const PREFIX = "devstudio/artifacts/";
const MARKER = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new TextEncoder().encode("PALAPA-DEVSTUDIO-B2-ARTIFACT-CANARY-V1\\n")]);

function json(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer"
  }});
}

/** Owner-only, bounded B2 write/read-back canary. Never touches source objects or deletes data. */
export async function handleArtifactVaultCanary({ request, env, session, vaultFactory = createB2ArtifactVault }) {
  if (!request || !env || !session) return json(503, { error: "service_unavailable" });
  if (request.method !== "POST") return json(405, { error: "method_not_allowed" });
  const url = new URL(request.url);
  if (url.pathname !== PATH || url.search || url.hash) return json(404, { error: "not_found" });
  const owner = String(env.DEVSTUDIO_OWNER_EMAIL || "").trim().toLowerCase();
  if (session.role !== "admin" || !owner || String(session.email || "").trim().toLowerCase() !== owner)
    return json(403, { error: "owner_only" });
  if (env.B2_ARTIFACT_UPLOAD_ENABLED !== "true" ||
      !env.DB || typeof env.DB.prepare !== "function" ||
      typeof env.API_RATE_LIMITER?.limit !== "function" ||
      !env.B2_ARTIFACT_APPLICATION_KEY_ID || !env.B2_ARTIFACT_APPLICATION_KEY ||
      !env.B2_ARTIFACT_EXPECTED_BUCKET_ID || !env.B2_ARTIFACT_EXPECTED_BUCKET_NAME)
    return json(503, { error: "canary_not_configured" });
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return json(503, { error: "service_unavailable" });
  try {
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "artifact-canary:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "artifact-canary:ip:" + ip })
    ]);
    if (uidLimit?.success === false || ipLimit?.success === false)
      return json(429, { error: "rate_limited" });
    if (!uidLimit?.success || !ipLimit?.success) return json(503, { error: "service_unavailable" });

    const vault = await vaultFactory({
      applicationKeyId: env.B2_ARTIFACT_APPLICATION_KEY_ID,
      applicationKey: env.B2_ARTIFACT_APPLICATION_KEY,
      readerApplicationKeyId: env.B2_ARTIFACT_READ_APPLICATION_KEY_ID,
      readerApplicationKey: env.B2_ARTIFACT_READ_APPLICATION_KEY,
      expectedBucketId: env.B2_ARTIFACT_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_ARTIFACT_EXPECTED_BUCKET_NAME
    });
    const id = crypto.randomUUID();
    const bytes = MARKER.slice();
    const sha256 = await sha256Hex(bytes);
    const stored = await vault.putImmutable({
      projectId: "artifact-canary",
      jobId: "canary-" + id,
      runId: "manual-" + id,
      runAttempt: 1,
      bytes,
      expectedSha256: sha256,
      contentType: "application/zip"
    });
    if (typeof stored?.objectName !== "string" || !stored.objectName.startsWith(PREFIX + "artifact-canary/") ||
        !stored.readbackVerified || stored.sha256 !== sha256 || stored.storedBytes !== bytes.byteLength)
      return json(503, { error: "artifact_canary_readback_failed" });

    const eventId = "artifact-canary:" + id;
    const audit = await env.DB.prepare(
      "INSERT INTO audit_events(event_id,actor_id,action,resource_type,resource_id,details_json) VALUES(?,?,?,?,?,?)"
    ).bind(eventId, session.uid, "artifact.vault.canary_verified", "b2_object", stored.objectName,
      JSON.stringify({ prefix: PREFIX, bytes: bytes.byteLength, sha256, readback_verified: true })).run();
    if (Number(audit?.meta?.changes) !== 1) return json(503, { error: "audit_write_failed" });
    return json(201, {
      status: "verified",
      object_name: stored.objectName,
      prefix: PREFIX,
      bytes: bytes.byteLength,
      sha256,
      readback_verified: true,
      deleted: false
    });
  } catch {
    return json(503, { error: "artifact_canary_failed" });
  }
}
