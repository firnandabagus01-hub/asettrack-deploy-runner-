import {
  parseSourceIntakeHeaders, verifySourceBundle, verifySourceIntakeHmac, sha256Hex
} from "./source-intake-contract.js";
import { createB2PrivateSourceVault } from "./b2-private-source-vault.js";

// Independent source-code lock: runtime flags and secrets cannot activate intake.
const OWNER_ACTIVATION_REQUIRED = true;
const PATH = "/api/v1/source-intake";
const MAX_MANIFEST_BYTES = 8 * 1024;
const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;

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

function decodeBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
    if (binary.length > MAX_MANIFEST_BYTES) return null;
    return Uint8Array.from(binary, char => char.charCodeAt(0));
  } catch { return null; }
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

function isD1(db) {
  return db && typeof db.prepare === "function" &&
    typeof db.batch === "function";
}

/**
 * Protected route implementation. It remains source-locked and is not operational
 * until the owner deliberately changes the source lock after vault/account tests.
 */
export async function handleSourceIntakeRequest({ request, env, session }) {
  if (!request || !env || !session) return json(503, { error: "service_unavailable" });
  if (request.method !== "POST")
    return json(405, { error: "method_not_allowed", allow: "POST" });
  const url = new URL(request.url);
  if (url.pathname !== PATH || url.search || url.hash)
    return json(404, { error: "not_found" });

  if (OWNER_ACTIVATION_REQUIRED ||
      env.SOURCE_INTAKE_ENABLED !== "true" ||
      env.DEVSTUDIO_API_ENABLED !== "true" ||
      env.SOURCE_INTAKE_LEDGER_READY !== "true" ||
      !isD1(env.DB) || typeof env.API_RATE_LIMITER?.limit !== "function" ||
      typeof env.SOURCE_INTAKE_HMAC_SECRET !== "string" ||
      env.SOURCE_INTAKE_HMAC_SECRET.length < 32 ||
      !env.B2_SOURCE_APPLICATION_KEY_ID || !env.B2_SOURCE_APPLICATION_KEY ||
      !env.B2_SOURCE_EXPECTED_BUCKET_ID || !env.B2_SOURCE_EXPECTED_BUCKET_NAME)
    return json(503, { error: "service_unavailable" });

  if (!["operator", "admin"].includes(session.role) ||
      request.headers.get("origin") !== env.APP_ORIGIN ||
      request.headers.get("x-csrf-token") !== session.csrf)
    return json(403, { error: "forbidden" });

  const parsed = parseSourceIntakeHeaders(request.headers);
  if (!parsed.ok) return json(400, { error: parsed.reason });
  const manifestHeader = request.headers.get("x-palapa-manifest") || "";
  const manifestBytes = decodeBase64Url(manifestHeader);
  if (!manifestBytes) return json(400, { error: "manifest_header_invalid" });

  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return json(503, { error: "service_unavailable" });
  try {
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "source-intake:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "source-intake:ip:" + ip })
    ]);
    if (uidLimit?.success === false || ipLimit?.success === false)
      return json(429, { error: "rate_limited" });
    if (!uidLimit?.success || !ipLimit?.success)
      return json(503, { error: "service_unavailable" });
  } catch { return json(503, { error: "service_unavailable" }); }

  const authentication = await verifySourceIntakeHmac({
    method: request.method, pathname: PATH, headers: request.headers,
    secret: env.SOURCE_INTAKE_HMAC_SECRET
  });
  if (!authentication.ok) return json(401, { error: "unauthorized" });

  const archiveBytes = await readBoundedBody(request, MAX_ARCHIVE_BYTES);
  if (!archiveBytes || archiveBytes.byteLength !== parsed.value.contentLength)
    return json(413, { error: "archive_body_size_rejected" });

  const verified = await verifySourceBundle({
    headers: request.headers, manifestBytes, archiveBytes
  });
  if (!verified.ok) return json(400, { error: verified.reason });

  try {
    const project = await env.DB.prepare(
      "SELECT p.project_id FROM projects p INNER JOIN project_memberships m " +
      "ON m.project_id=p.project_id WHERE p.slug=? AND p.status='active' " +
      "AND m.user_id=? AND m.role IN ('operator','admin') LIMIT 1"
    ).bind(verified.value.manifest.project_slug, session.uid).first();
    if (!project?.project_id) return json(404, { error: "project_not_found" });

    const claimId = crypto.randomUUID();
    const sourceObjectKey = "devstudio/source/" + verified.value.manifest.project_slug +
      "/" + crypto.randomUUID() + "-source.zip";
    const manifestObjectKey = "devstudio/source/" + verified.value.manifest.project_slug +
      "/" + crypto.randomUUID() + "-manifest.json";
    const nonceHash = await sha256Hex(new TextEncoder().encode(authentication.value.nonce));

    const claims = await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO source_intake_claims (claim_id,project_id,revision_id,target,source_sha256," +
        "manifest_sha256,archive_size,manifest_size,source_object_key,manifest_object_key," +
        "reserved_inventory_generation,created_by) " +
        "SELECT ?,?,?,?,?,?,?,?,?,?,q.inventory_generation,? FROM vault_quota_state q " +
        "WHERE q.singleton_id=1 AND q.inventory_status='complete' " +
        "AND q.inventory_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
        "AND NOT EXISTS (SELECT 1 FROM source_intake_nonces WHERE nonce_sha256=?) " +
        "ON CONFLICT DO NOTHING"
      ).bind(claimId, project.project_id, verified.value.manifest.revision_id,
        verified.value.manifest.target, verified.value.sourceSha256,
        verified.value.manifestSha256, archiveBytes.byteLength, manifestBytes.byteLength,
        sourceObjectKey, manifestObjectKey, session.uid, nonceHash),
      env.DB.prepare(
        "INSERT INTO source_intake_nonces(nonce_sha256,principal,created_at,expires_at) " +
        "SELECT ?,'devstudio-source-intake',strftime('%Y-%m-%dT%H:%M:%fZ','now')," +
        "strftime('%Y-%m-%dT%H:%M:%fZ','now','+600 seconds') WHERE EXISTS " +
        "(SELECT 1 FROM source_intake_claims WHERE claim_id=? AND storage_status='reserved') " +
        "ON CONFLICT DO NOTHING"
      ).bind(nonceHash, claimId)
    ]);
    if (claims?.[0]?.meta?.changes !== 1 || claims?.[1]?.meta?.changes !== 1)
      return json(409, { error: "revision_or_nonce_already_claimed" });

    const vault = await createB2PrivateSourceVault({
      applicationKeyId: env.B2_SOURCE_APPLICATION_KEY_ID,
      applicationKey: env.B2_SOURCE_APPLICATION_KEY,
      expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_SOURCE_EXPECTED_BUCKET_NAME
    });
    const sourceReceipt = await vault.putImmutable({
      objectName: sourceObjectKey, bytes: archiveBytes,
      expectedSha256: verified.value.sourceSha256, contentType: "application/zip"
    });
    const manifestReceipt = await vault.putImmutable({
      objectName: manifestObjectKey, bytes: manifestBytes,
      expectedSha256: verified.value.manifestSha256, contentType: "application/json"
    });
    if (!sourceReceipt.readbackVerified || !manifestReceipt.readbackVerified)
      return json(503, { error: "provider_readback_not_verified" });

    const bucketId = env.B2_SOURCE_EXPECTED_BUCKET_ID;
    const sourceObjectRef = await sha256Hex(new TextEncoder().encode(JSON.stringify([bucketId, sourceReceipt.fileId])));
    const manifestObjectRef = await sha256Hex(new TextEncoder().encode(JSON.stringify([bucketId, manifestReceipt.fileId])));
    const committed = await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO revisions(revision_id,project_id,source_object_key,manifest_object_key," +
        "source_sha256,manifest_sha256,created_by) VALUES(?,?,?,?,?,?,?)"
      ).bind(verified.value.manifest.revision_id, project.project_id,
        sourceObjectKey, manifestObjectKey, verified.value.sourceSha256,
        verified.value.manifestSha256, session.uid),
      env.DB.prepare(
        "UPDATE source_intake_claims SET storage_status='stored'," +
        "source_object_ref_sha256=?,manifest_object_ref_sha256=?," +
        "source_readback_verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')," +
        "manifest_readback_verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')," +
        "updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
        "WHERE claim_id=? AND storage_status='reserved'"
      ).bind(sourceObjectRef, manifestObjectRef, claimId)
    ]);
    if (committed?.[0]?.meta?.changes !== 1 || committed?.[1]?.meta?.changes !== 1)
      return json(503, { error: "revision_registration_failed" });

    return json(201, {
      accepted: true, revision_id: verified.value.manifest.revision_id,
      target: verified.value.manifest.target, status: "stored_unverified",
      source_sha256: verified.value.sourceSha256,
      manifest_sha256: verified.value.manifestSha256,
      build_eligible: false
    });
  } catch {
    // A reserved claim is intentionally retained for reconciliation. Never delete
    // provider objects or silently reuse a revision identity after partial failure.
    return json(503, { error: "source_intake_failed_reserved_for_review" });
  }
}
