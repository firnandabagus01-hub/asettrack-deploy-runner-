import { authenticateVaultReconciliationRequest } from "./vault-reconciliation-request-auth.js";
import { reconcilePrivateVault } from "./vault-reconciliation-orchestrator.js";

// Owner approval is required to change this source-level lock. Runtime vars alone
// must never be able to activate provider calls while this remains true.
const OWNER_ACTIVATION_REQUIRED = true;

function response(status, payload, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extraHeaders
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
    return response(503, { error: "service_unavailable" });

  if (request.method !== "POST")
    return response(405, { error: "method_not_allowed" }, { allow: "POST" });

  const url = new URL(request.url);
  if (url.pathname !== "/internal/vault/reconcile" || url.search || url.hash)
    return response(404, { error: "not_found" });

  // The endpoint is inert unless both independent feature gates and all
  // server-side prerequisites are explicitly configured.
  if (OWNER_ACTIVATION_REQUIRED ||
      env.VAULT_RECONCILIATION_ENABLED !== "true" ||
      env.DEVSTUDIO_API_ENABLED !== "true" ||
      !env.DB || typeof env.DB.batch !== "function" ||
      !env.API_RATE_LIMITER || typeof env.API_RATE_LIMITER.limit !== "function" ||
      typeof env.VAULT_RECONCILIATION_HMAC_SECRET !== "string" ||
      env.VAULT_RECONCILIATION_HMAC_SECRET.length < 32 ||
      typeof env.B2_APPLICATION_KEY_ID !== "string" || !env.B2_APPLICATION_KEY_ID ||
      typeof env.B2_APPLICATION_KEY !== "string" || !env.B2_APPLICATION_KEY ||
      typeof env.B2_EXPECTED_BUCKET_ID !== "string" ||
      !/^[a-f0-9]{24}$/i.test(env.B2_EXPECTED_BUCKET_ID))
    return response(503, { error: "service_unavailable" });

  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64)
    return response(503, { error: "service_unavailable" });

  try {
    // Apply an IP limit before HMAC work to bound unauthenticated request cost.
    const ipLimit = await env.API_RATE_LIMITER.limit({
      key: "vault-reconciliation-auth:ip:" + ip
    });
    if (ipLimit?.success === false)
      return response(429, { error: "rate_limited" }, { "retry-after": "60" });
    if (!ipLimit?.success) return response(503, { error: "service_unavailable" });
  } catch {
    return response(503, { error: "service_unavailable" });
  }

  let authentication;
  try {
    authentication = await authenticateVaultReconciliationRequest({
      request,
      secret: env.VAULT_RECONCILIATION_HMAC_SECRET,
      db: env.DB
    });
  } catch {
    return response(401, { error: "unauthorized" });
  }
  if (!authentication?.authenticated ||
      authentication.principal !== "devstudio-vault-reconciler")
    return response(401, { error: "unauthorized" });

  try {
    const principalLimit = await env.API_RATE_LIMITER.limit({
      key: "vault-reconciliation-run:principal:" + authentication.principal
    });
    if (principalLimit?.success === false)
      return response(429, { error: "rate_limited" }, { "retry-after": "60" });
    if (!principalLimit?.success) return response(503, { error: "service_unavailable" });
  } catch {
    return response(503, { error: "service_unavailable" });
  }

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
      inventory_expires_at: result.inventory_expires_at
    });
  }

  return response(503, {
    status: result?.status === "unknown" ? "unknown" : "degraded",
    reason: typeof result?.reason === "string" ? result.reason : "reconciliation_failed"
  });
}
