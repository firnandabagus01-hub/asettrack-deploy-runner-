import { createB2SourceVaultInspector } from "./b2-source-vault-inspector.js";
import { sha256Hex } from "./source-intake-contract.js";

const OBJECT_NAME = "devstudio/source/CURRENT-source-bundle-sanitized-20261217T080614Z-50006674928.enc";
const EXPECTED_SHA256 = "0bb7e2e1ff6a70092967e45c3a0392abc6071befec6e334990a17355e3de9772";
const EXPECTED_BYTES = 7731064;
const MAX_BYTES = 10 * 1024 * 1024;
const FILENAME = "CURRENT-source-bundle-sanitized-20261217T080614Z-50006674928.enc";

function json(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer"
  }});
}
export async function handleB2SourceBundleDownload({ request, env, session,
  inspectorFactory = createB2SourceVaultInspector,
  snapshot = { objectName: OBJECT_NAME, expectedSha256: EXPECTED_SHA256,
    expectedBytes: EXPECTED_BYTES, filename: FILENAME } }) {
  if (!request || !env || !session) return json(503, { error: "service_unavailable" });
  const url = new URL(request.url);
  if (request.method !== "GET") return json(405, { error: "method_not_allowed", allow: "GET" });
  if (url.pathname !== "/api/v1/admin/source-vault/download" || url.search || url.hash)
    return json(404, { error: "not_found" });
  if (session.role !== "admin") return json(403, { error: "forbidden" });
  if (!env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID || !env.B2_SOURCE_INSPECTION_APPLICATION_KEY ||
      !env.B2_SOURCE_EXPECTED_BUCKET_ID || !env.B2_SOURCE_EXPECTED_BUCKET_NAME ||
      typeof env.API_RATE_LIMITER?.limit !== "function")
    return json(503, { error: "source_bundle_download_configuration_unavailable" });
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return json(503, { error: "service_unavailable" });
  let stored = null;
  try {
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "source-bundle-download:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "source-bundle-download:ip:" + ip })
    ]);
    if (uidLimit?.success === false || ipLimit?.success === false) return json(429, { error: "rate_limited" });
    if (!uidLimit?.success || !ipLimit?.success) return json(503, { error: "service_unavailable" });
    const inspector = await inspectorFactory({
      applicationKeyId: env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID,
      applicationKey: env.B2_SOURCE_INSPECTION_APPLICATION_KEY,
      expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_SOURCE_EXPECTED_BUCKET_NAME
    });
    stored = await inspector.readImmutable({
      objectName: snapshot.objectName, expectedSha256: snapshot.expectedSha256, maximumBytes: MAX_BYTES
    });
    if (stored.readbackVerified !== true || stored.sha256 !== snapshot.expectedSha256 ||
        stored.storedBytes !== snapshot.expectedBytes || stored.bytes.byteLength !== snapshot.expectedBytes ||
        await sha256Hex(stored.bytes) !== snapshot.expectedSha256)
      return json(503, { error: "source_bundle_download_integrity_failed" });
    const body = new Uint8Array(stored.bytes);
    const headers = {
      "content-type": "application/octet-stream",
      "content-disposition": 'attachment; filename="' + snapshot.filename + '"',
      "content-length": String(body.byteLength),
      "cache-control": "private, no-store, max-age=0",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "x-checksum-sha256": snapshot.expectedSha256
    };
    stored.bytes.fill(0);
    stored = null;
    return new Response(body, { status: 200, headers });
  } catch (error) {
    const code = typeof error?.message === "string" &&
      /^b2_inspector_[a-z0-9_]+$/.test(error.message)
      ? error.message : "source_bundle_download_failed";
    console.error("[DevStudio source bundle download]", JSON.stringify({ errorCode: code }));
    return json(503, { error: code });
  } finally {
    stored?.bytes?.fill(0);
  }
}
