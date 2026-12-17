import { createB2SourceVaultInspector } from "./b2-source-vault-inspector.js";
import { decryptDvb2SourceBundle } from "./dvb2-source-decrypt.js";
import { inspectSourceZip } from "./source-zip-safety.js";

const PATH = "/api/v1/admin/source-vault/validate-bundle";
const OBJECT_NAME = "devstudio/source/CURRENT-source-bundle-sanitized-20261217T080614Z-50006674928.enc";
const EXPECTED_SHA256 = "0bb7e2e1ff6a70092967e45c3a0392abc6071befec6e334990a17355e3de9772";
const MAX_CONTAINER_BYTES = 50 * 1024 * 1024;
const MAX_PLAINTEXT_BYTES = 250 * 1024 * 1024;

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

/**
 * Admin-only, read-only validation of the one existing encrypted B2 source bundle.
 * Plaintext and derived key remain in Worker memory; response contains metadata only.
 */
export async function handleDvb2SourceBundleValidation({
  request, env, session, inspectorFactory = createB2SourceVaultInspector,
  decrypt = decryptDvb2SourceBundle, inspectZip = inspectSourceZip
}) {
  if (!request || !env || !session) return json(503, { error: "service_unavailable" });
  if (request.method !== "POST") return json(405, { error: "method_not_allowed", allow: "POST" });
  const url = new URL(request.url);
  if (url.pathname !== PATH || url.search || url.hash) return json(404, { error: "not_found" });
  if (session.role !== "admin") return json(403, { error: "forbidden" });
  if (request.headers.get("origin") !== env.APP_ORIGIN ||
      request.headers.get("x-csrf-token") !== session.csrf)
    return json(403, { error: "forbidden" });

  if (env.SOURCE_VAULT_DECRYPT_CHECK_ENABLED !== "true")
    return json(503, { error: "source_validation_feature_disabled" });
  if (typeof env.B2_SOURCE_BUNDLE_DERIVED_KEY_B64 !== "string" || !env.B2_SOURCE_BUNDLE_DERIVED_KEY_B64.length)
    return json(503, { error: "source_derived_key_secret_missing" });
  if (!env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID || !env.B2_SOURCE_INSPECTION_APPLICATION_KEY)
    return json(503, { error: "b2_inspection_credentials_missing" });
  if (!env.B2_SOURCE_EXPECTED_BUCKET_ID || !env.B2_SOURCE_EXPECTED_BUCKET_NAME)
    return json(503, { error: "b2_bucket_identity_missing" });
  if (typeof env.API_RATE_LIMITER?.limit !== "function")
    return json(503, { error: "source_validation_rate_limiter_unavailable" });

  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return json(503, { error: "source_validation_client_ip_unavailable" });
  let failureStage = "b2_inspector_initialization";
  try {
    let uidLimit, ipLimit;
    try {
      [uidLimit, ipLimit] = await Promise.all([
        env.API_RATE_LIMITER.limit({ key: "source-vault-validate:uid:" + session.uid }),
        env.API_RATE_LIMITER.limit({ key: "source-vault-validate:ip:" + ip })
      ]);
    } catch {
      return json(503, { error: "source_validation_rate_limiter_failed" });
    }
    if (uidLimit?.success === false || ipLimit?.success === false)
      return json(429, { error: "rate_limited" });
    if (!uidLimit?.success || !ipLimit?.success)
      return json(503, { error: "source_validation_rate_limiter_unavailable" });

    const inspector = await inspectorFactory({
      applicationKeyId: env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID,
      applicationKey: env.B2_SOURCE_INSPECTION_APPLICATION_KEY,
      expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_SOURCE_EXPECTED_BUCKET_NAME
    });
    failureStage = "b2_object_read";
    const stored = await inspector.readImmutable({
      objectName: OBJECT_NAME, expectedSha256: EXPECTED_SHA256,
      maximumBytes: MAX_CONTAINER_BYTES
    });
    if (!stored.readbackVerified || stored.sha256 !== EXPECTED_SHA256 ||
        stored.storedBytes !== 7731064)
      return json(503, { error: "source_bundle_identity_rejected" });

    let plaintext = null;
    try {
      failureStage = "bundle_decryption";
      plaintext = await decrypt({
        containerBytes: stored.bytes,
        derivedKeyBase64: env.B2_SOURCE_BUNDLE_DERIVED_KEY_B64,
        maximumContainerBytes: MAX_CONTAINER_BYTES,
        maximumPlaintextBytes: MAX_PLAINTEXT_BYTES
      });
      failureStage = "archive_safety_inspection";
      const archive = inspectZip(plaintext);
      if (!archive?.ok) return json(422, {
        error: "source_archive_rejected", reason: archive?.reason || "archive_validation_failed",
        rejectedComponent: typeof archive?.rejectedComponent === "string"
          ? archive.rejectedComponent.slice(0, 120) : null,
        excludedCandidates: Array.isArray(archive?.excludedCandidates)
          ? archive.excludedCandidates.slice(0, 100).map(item => ({
            path: String(item.path || "").slice(0, 512),
            category: String(item.category || "review_required").slice(0, 80)
          })) : [],
        excludedCandidateCount: Number.isSafeInteger(archive?.excludedCandidateCount)
          ? archive.excludedCandidateCount : 0,
        excludedCandidatesTruncated: archive?.excludedCandidatesTruncated === true
      });
      return json(200, {
        validated: true,
        readOnly: true,
        sourceOfTruth: "backblaze-b2",
        objectName: OBJECT_NAME,
        storedBytes: stored.storedBytes,
        containerSha256: EXPECTED_SHA256,
        decrypted: true,
        archiveFormat: "ZIP",
        archiveEntries: archive.value.entryCount,
        uncompressedBytes: archive.value.uncompressedBytes,
        sourceBytesReturned: false,
        buildEligible: false
      });
    } finally {
      plaintext?.fill(0);
      stored.bytes.fill(0);
    }
  } catch (error) {
    // Internal diagnostic only: never log passphrase, credentials, object bytes, or source content.
    const errorCode = typeof error?.message === "string" &&
      /^(?:dvb2|b2_inspector)_[a-z0-9_]+$/.test(error.message)
      ? error.message : "unclassified_error";
    console.error("[DevStudio source validation diagnostic]", JSON.stringify({
      stage: failureStage,
      errorName: typeof error?.name === "string" ? error.name.slice(0, 40) : "Error",
      errorCode,
      cryptoCauseName: typeof error?.name === "string" &&
        /^([A-Za-z]{1,40})$/.test(error.name) ? error.name : null,
      cryptoCauseCode: typeof error?.causeCode === "string" &&
        /^[a-z0-9_]{1,96}$/.test(error.causeCode) ? error.causeCode : null,
      rayId: request.headers.get("cf-ray") || null
    }));
    // Preserve the existing safe client response contract.
    const reason = errorCode !== "unclassified_error"
      ? errorCode : "source_bundle_validation_" + failureStage + "_failed";
    return json(reason === "dvb2_authentication_failed" ? 422 : 503, { error: reason });
  }
}
