import { createB2PrivateSourceVault } from "./b2-private-source-vault.js";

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

/**
 * Admin-only, bounded, read-only inspection of existing objects under the fixed
 * devstudio/source/ prefix. It hashes bytes in the Worker and never returns them.
 * No D1 binding is used and no provider mutation operation is called.
 */
export async function handleSourceVaultInspection({ request, env, session }) {
  if (!request || !env || !session) return json(503, { error: "service_unavailable" });
  if (request.method !== "GET")
    return json(405, { error: "method_not_allowed", allow: "GET" });
  const url = new URL(request.url);
  if (url.pathname !== PATH || url.search || url.hash)
    return json(404, { error: "not_found" });
  if (session.role !== "admin") return json(403, { error: "forbidden" });

  // Independent fail-closed activation switch; does not unlock the API globally.
  if (env.SOURCE_VAULT_INSPECTION_ENABLED !== "true" ||
      !env.B2_SOURCE_APPLICATION_KEY_ID || !env.B2_SOURCE_APPLICATION_KEY ||
      !env.B2_SOURCE_EXPECTED_BUCKET_ID || !env.B2_SOURCE_EXPECTED_BUCKET_NAME ||
      typeof env.API_RATE_LIMITER?.limit !== "function")
    return json(503, { error: "service_unavailable" });

  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return json(503, { error: "service_unavailable" });
  try {
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "source-vault-inspect:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "source-vault-inspect:ip:" + ip })
    ]);
    if (uidLimit?.success === false || ipLimit?.success === false)
      return json(429, { error: "rate_limited" });
    if (!uidLimit?.success || !ipLimit?.success)
      return json(503, { error: "service_unavailable" });

    const vault = await createB2PrivateSourceVault({
      applicationKeyId: env.B2_SOURCE_APPLICATION_KEY_ID,
      applicationKey: env.B2_SOURCE_APPLICATION_KEY,
      expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_SOURCE_EXPECTED_BUCKET_NAME
    });
    const result = await vault.inspectPrefix({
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
  } catch {
    // Do not leak provider response bodies, object identifiers, or credentials.
    return json(503, { error: "source_vault_inspection_failed" });
  }
}
