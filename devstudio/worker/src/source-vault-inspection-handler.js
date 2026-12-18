import { createB2SourceVaultInspector } from "./b2-source-vault-inspector.js";

const PATH = "/api/v1/admin/source-vault/inspect";
const MAX_OBJECTS = 10;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;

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

/** Admin-only, bounded inspection using a bucket/prefix-scoped B2 key; inspector operations are list/read only. */
export async function handleSourceVaultInspection({ request, env, session }) {
  if (!request || !env || !session) return json(503, { error: "service_unavailable" });
  if (request.method !== "GET")
    return json(405, { error: "method_not_allowed", allow: "GET" });
  const url = new URL(request.url);
  // Permit only the harmless tracking parameter sometimes appended by shared links.
  // Reject all functional/unknown query parameters so the inspection contract stays canonical.
  const queryKeys = [...url.searchParams.keys()];
  if (url.pathname !== PATH || url.hash ||
      queryKeys.some((key) => key !== "utm_source") ||
      url.searchParams.getAll("utm_source").length > 1 ||
      (url.searchParams.get("utm_source") || "").length > 128)
    return json(404, { error: "not_found" });
  if (session.role !== "admin") return json(403, { error: "forbidden" });

  // Separate credentials and exact bucket/prefix checks isolate inspection; the inspector exposes no write/delete operations.
  if (env.SOURCE_VAULT_INSPECTION_ENABLED !== "true" ||
      !env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID ||
      !env.B2_SOURCE_INSPECTION_APPLICATION_KEY ||
      !env.B2_SOURCE_EXPECTED_BUCKET_ID || !env.B2_SOURCE_EXPECTED_BUCKET_NAME ||
      typeof env.API_RATE_LIMITER?.limit !== "function")
    return json(503, { error: "service_unavailable" });

  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return json(503, { error: "service_unavailable" });
  let diagnosticStage = "rate_limit";
  try {
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "source-vault-inspect:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "source-vault-inspect:ip:" + ip })
    ]);
    if (uidLimit?.success === false || ipLimit?.success === false)
      return json(429, { error: "rate_limited" });
    if (!uidLimit?.success || !ipLimit?.success)
      return json(503, { error: "service_unavailable" });

    diagnosticStage = "b2_authorize_and_scope";
    const inspector = await createB2SourceVaultInspector({
      applicationKeyId: env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID,
      applicationKey: env.B2_SOURCE_INSPECTION_APPLICATION_KEY,
      expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_SOURCE_EXPECTED_BUCKET_NAME
    });
    diagnosticStage = "b2_list_and_verify_objects";
    const result = await inspector.inspectPrefix({
      maximumObjects: MAX_OBJECTS,
      maximumTotalBytes: MAX_TOTAL_BYTES
    });
    return json(200, {
      inspected: true,
      readOnly: true,
      prefixScoped: true,
      objectCount: result.objectCount,
      totalBytes: result.totalBytes,
      objects: result.objects
    });
  } catch (error) {
    const errorCode = typeof error?.message === "string" &&
      /^b2_inspector_[a-z0-9_]{1,80}$/.test(error.message)
      ? error.message : "provider_or_runtime_error";
    console.error("[DevStudio B2 inspector diagnostic]", JSON.stringify({
      stage: diagnosticStage,
      errorCode,
      errorType: typeof error?.name === "string" ? error.name.slice(0, 48) : "Error"
    }));
    return json(503, {
      error: "source_vault_inspection_failed",
      diagnostic: { stage: diagnosticStage, code: errorCode }
    });
  }
}
