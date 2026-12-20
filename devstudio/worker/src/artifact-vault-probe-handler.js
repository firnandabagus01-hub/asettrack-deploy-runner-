import { createB2ArtifactVault } from "./b2-artifact-vault.js";

function response(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer"
  }});
}

// Expose only bounded capability identifiers; never serialize provider errors or secrets.
function safeCapabilityNames(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(item => typeof item === "string" && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(item)).slice(0, 32);
}

function safeDiagnostic(error) {
  const code = typeof error?.message === "string" ? error.message : "";
  if (code === "b2_private_source_vault_configuration_invalid" ||
      code === "b2_artifact_configuration_invalid") return "worker_configuration_rejected";
  if (code === "b2_artifact_key_scope_or_capabilities_rejected" ||
      code === "b2_artifact_reader_scope_or_capabilities_rejected") return "b2_key_scope_or_capabilities_rejected";
  if (code === "b2_source_key_bucket_scope_mismatch") return "b2_key_bucket_scope_mismatch";
  if (code === "b2_source_key_capabilities_mismatch") return "b2_key_capabilities_mismatch";
  if (code === "b2_source_key_required_capability_missing") return "required_capability_missing";
  if (code === "b2_source_key_unexpected_capability_present") return "unexpected_capability_present";
  if (code === "b2_source_key_prefix_mismatch") return "b2_key_prefix_mismatch";
  if (code === "b2_source_key_scope_response_invalid") return "b2_key_scope_response_invalid";
  if (code === "b2_source_key_scope_rejected") return "b2_key_scope_mismatch";
  if (code === "b2_source_provider_request_failed") return "b2_provider_http_error";
  if (code === "b2_source_provider_invalid_json") return "b2_provider_response_invalid";
  if (code === "b2_source_api_url_invalid" || code === "b2_source_api_url_rejected") return "b2_provider_endpoint_rejected";
  if (code === "b2_source_probe_response_invalid") return "b2_prefix_listing_invalid";
  return "probe_failed";
}

/**
 * Owner-admin, read-only live credential probe. Authenticates each dedicated
 * artifact key and lists at most one name under the exact artifact prefix.
 * Diagnostic fields are allowlisted categories only; no provider details leak.
 */
export async function handleArtifactVaultProbe({ request, env, session,
  vaultFactory = createB2ArtifactVault }) {
  if (!request || !env || !session) return response(503, { error: "service_unavailable" });
  if (request.method !== "GET") return response(405, { error: "method_not_allowed" });
  if (session.role !== "admin") return response(403, { error: "forbidden" });
  if (env.B2_ARTIFACT_PROBE_ENABLED !== "true" ||
      typeof env.API_RATE_LIMITER?.limit !== "function") return response(503, { error: "service_unavailable" });
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return response(503, { error: "service_unavailable" });
  try {
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "artifact-probe:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "artifact-probe:ip:" + ip })
    ]);
    if (uidLimit?.success === false || ipLimit?.success === false)
      return response(429, { error: "rate_limited" });
    if (!uidLimit?.success || !ipLimit?.success) return response(503, { error: "service_unavailable" });

    const applicationKeyId = env.B2_ARTIFACT_APPLICATION_KEY_ID;
    const applicationKey = env.B2_ARTIFACT_APPLICATION_KEY;
    let combined;
    if (typeof applicationKeyId !== "string" || !applicationKeyId ||
        typeof applicationKey !== "string" || !applicationKey) {
      combined = { status: "not_configured", diagnostic: "worker_secret_missing",
        missingCapabilities: [], unexpectedCapabilities: [] };
    } else {
      try {
        const vault = await vaultFactory({
          applicationKeyId, applicationKey,
          readerApplicationKeyId: env.B2_ARTIFACT_READ_APPLICATION_KEY_ID,
          readerApplicationKey: env.B2_ARTIFACT_READ_APPLICATION_KEY,
          expectedBucketId: env.B2_ARTIFACT_EXPECTED_BUCKET_ID,
          expectedBucketName: env.B2_ARTIFACT_EXPECTED_BUCKET_NAME
        });
        const result = await vault.probe();
        combined = result?.connected === true && result?.prefixScoped === true
          ? { status: "connected", diagnostic: "none", missingCapabilities: [], unexpectedCapabilities: [] }
          : { status: "unavailable", diagnostic: "probe_result_invalid", missingCapabilities: [], unexpectedCapabilities: [] };
      } catch (error) {
        combined = { status: "unavailable", diagnostic: safeDiagnostic(error),
          missingCapabilities: safeCapabilityNames(error?.missingCapabilities),
          unexpectedCapabilities: safeCapabilityNames(error?.unexpectedCapabilities) };
      }
    }
    const writer = combined;
    const reader = combined;
    return response(200, {
      bucket: "configured",
      prefix: "devstudio/artifacts/",
      writer: writer.status,
      writer_diagnostic: writer.diagnostic,
      writer_missing_capabilities: writer.missingCapabilities,
      writer_unexpected_capabilities: writer.unexpectedCapabilities,
      reader: reader.status,
      reader_diagnostic: reader.diagnostic,
      reader_missing_capabilities: reader.missingCapabilities,
      reader_unexpected_capabilities: reader.unexpectedCapabilities,
      upload_activation: "locked",
      website_build: "not_started",
      android_build: "not_started"
    });
  } catch { return response(503, { error: "service_unavailable" }); }
}
