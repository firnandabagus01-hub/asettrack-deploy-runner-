import { createB2WorkspaceVault } from "./b2-workspace-vault.js";

const PATH = "/api/v1/admin/workspace-vault/probe";
const BUCKET_NAME = "palapa-devstudio-vault";

function json(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer"
  }});
}

/** Admin-only read-only connectivity check. It never writes or deletes B2 objects. */
export async function handleB2WorkspaceProbe({ request, env, session,
  vaultFactory = createB2WorkspaceVault }) {
  if (!request || !env || !session) return json(503, { error: "service_unavailable" });
  if (request.method !== "POST") return json(405, { error: "method_not_allowed", allow: "POST" });
  if (new URL(request.url).pathname !== PATH || new URL(request.url).search)
    return json(404, { error: "not_found" });
  if (session.role !== "admin") return json(403, { error: "forbidden" });
  if (request.headers.get("origin") !== env.APP_ORIGIN ||
      request.headers.get("x-csrf-token") !== session.csrf)
    return json(403, { error: "forbidden" });
  if (env.WORKSPACE_VAULT_PROBE_ENABLED !== "true" || !env.DB ||
      !env.B2_WORKSPACE_KEY_ID || !env.B2_WORKSPACE_APPLICATION_KEY ||
      !env.B2_SOURCE_EXPECTED_BUCKET_ID ||
      typeof env.API_RATE_LIMITER?.limit !== "function")
    return json(503, { error: "workspace_configuration_unavailable" });
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return json(503, { error: "service_unavailable" });
  try {
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "workspace-probe:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "workspace-probe:ip:" + ip })
    ]);
    if (uidLimit?.success === false || ipLimit?.success === false)
      return json(429, { error: "rate_limited" });
    if (!uidLimit?.success || !ipLimit?.success) return json(503, { error: "service_unavailable" });

    const vault = await vaultFactory({
      applicationKeyId: env.B2_WORKSPACE_KEY_ID,
      applicationKey: env.B2_WORKSPACE_APPLICATION_KEY,
      expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
      expectedBucketName: BUCKET_NAME
    });
    const result = await vault.probe();
    if (result?.connected !== true || result?.prefixScoped !== true)
      return json(503, { error: "workspace_probe_failed" });
    return json(200, {
      connected: true,
      bucket: BUCKET_NAME,
      prefix: "devstudio/workspace/",
      capabilities: ["listFiles", "readFiles", "writeFiles"],
      deleteCapability: false,
      probe: "read_only",
      writeTestPerformed: false
    });
  } catch (error) {
    const code = typeof error?.message === "string" &&
      /^b2_workspace_[a-z0-9_]+$/.test(error.message)
      ? error.message : "workspace_probe_failed";
    console.error("[DevStudio workspace probe]", JSON.stringify({ errorCode: code }));
    return json(503, { error: code });
  }
}
