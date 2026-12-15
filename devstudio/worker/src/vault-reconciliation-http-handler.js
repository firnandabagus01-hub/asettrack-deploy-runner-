import { authenticateVaultReconciliationRequest } from "./vault-reconciliation-request-auth.js";
import { reconcilePrivateVault } from "./vault-reconciliation-orchestrator.js";

function response(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  });
}

/**
 * Candidate service-to-service handler. Deliberately not registered in index.js.
 * It is inert unless a separately approved route enables the dedicated flag.
 */
export async function handleVaultReconciliationRequest({
  request,
  env,
  dependencies = {}
}) {
  if (!request || !env || typeof env !== "object")
    return response(503, { status: "unavailable" });

  // This feature flag is intentionally distinct from the general DevStudio API flag.
  if (env.VAULT_RECONCILIATION_ENABLED !== "true" || env.DEVSTUDIO_API_ENABLED !== "true")
    return response(404, { status: "not_found" });

  if (!env.DB || !env.API_RATE_LIMITER ||
      typeof env.VAULT_RECONCILIATION_HMAC_SECRET !== "string" ||
      env.VAULT_RECONCILIATION_HMAC_SECRET.length < 32 ||
      typeof env.B2_APPLICATION_KEY_ID !== "string" ||
      typeof env.B2_APPLICATION_KEY !== "string" ||
      typeof env.B2_EXPECTED_BUCKET_ID !== "string")
    return response(503, { status: "unavailable" });

  const url = new URL(request.url);
  if (request.method !== "POST" || url.pathname !== "/internal/vault/reconcile" ||
      url.search || url.hash)
    return response(404, { status: "not_found" });

  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64)
    return response(503, { status: "unavailable" });

  try {
    const [ipLimit, principalLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "vault-reconcile:ip:" + ip }),
      env.API_RATE_LIMITER.limit({ key: "vault-reconcile:principal:devstudio-vault-reconciler" })
    ]);
    if (ipLimit?.success === false || principalLimit?.success === false)
      return response(429, { status: "rate_limited" });
    if (ipLimit?.success !== true || principalLimit?.success !== true)
      return response(503, { status: "unavailable" });
  } catch {
    return response(503, { status: "unavailable" });
  }

  let authentication;
  try {
    authentication = await authenticateVaultReconciliationRequest({
      request,
      secret: env.VAULT_RECONCILIATION_HMAC_SECRET,
      db: env.DB
    });
  } catch {
    return response(401, { status: "unauthorized" });
  }
  if (!authentication?.authenticated ||
      authentication.principal !== "devstudio-vault-reconciler")
    return response(401, { status: "unauthorized" });

  let result;
  try {
    result = await reconcilePrivateVault({
      db: env.DB,
      env,
      limits: dependencies.limits,
      dependencies: dependencies.orchestrator
    });
  } catch {
    return response(503, { status: "degraded" });
  }

  if (result?.status === "complete") {
    return response(200, {
      status: "complete",
      generation: result.generation,
      observed_bytes: result.observed_bytes,
      object_count: result.object_count,
      inventory_expires_at: result.inventory_expires_at
    });
  }

  return response(503, {
    status: result?.status === "unknown" ? "unknown" : "degraded",
    reason: typeof result?.reason === "string" ? result.reason : "reconciliation_failed"
  });
}
