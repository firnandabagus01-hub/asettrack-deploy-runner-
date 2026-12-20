import { createB2PrivateSourceVault } from "./b2-private-source-vault.js";

function response(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer"
  }});
}

/**
 * Owner-admin, read-only live credential probe. Authenticates each dedicated
 * artifact key and lists at most one name under the exact artifact prefix.
 * Never returns provider diagnostics, credentials, bucket IDs, or object names.
 */
export async function handleArtifactVaultProbe({ request, env, session,
  vaultFactory = createB2PrivateSourceVault }) {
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

    const common = {
      expectedBucketId: env.B2_ARTIFACT_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_ARTIFACT_EXPECTED_BUCKET_NAME,
      requiredNamePrefix: "devstudio/artifacts/"
    };
    const probeOne = async (applicationKeyId, applicationKey, capabilities) => {
      if (typeof applicationKeyId !== "string" || !applicationKeyId ||
          typeof applicationKey !== "string" || !applicationKey) return "not_configured";
      try {
        const vault = await vaultFactory({ ...common, applicationKeyId, applicationKey,
          requiredCapabilities: capabilities });
        const result = await vault.probe();
        return result?.connected === true && result?.prefixScoped === true ? "connected" : "unavailable";
      } catch { return "unavailable"; }
    };
    const [writer, reader] = await Promise.all([
      probeOne(env.B2_ARTIFACT_APPLICATION_KEY_ID, env.B2_ARTIFACT_APPLICATION_KEY,
        ["listFiles", "readFiles", "writeFiles"]),
      probeOne(env.B2_ARTIFACT_READ_APPLICATION_KEY_ID, env.B2_ARTIFACT_READ_APPLICATION_KEY,
        ["listFiles", "readFiles"])
    ]);
    return response(200, {
      bucket: "configured",
      prefix: "devstudio/artifacts/",
      writer,
      reader,
      upload_activation: "locked",
      website_build: "not_started",
      android_build: "not_started"
    });
  } catch { return response(503, { error: "service_unavailable" }); }
}
