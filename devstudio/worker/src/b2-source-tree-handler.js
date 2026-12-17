import { createB2SourceVaultInspector } from "./b2-source-vault-inspector.js";
import { decryptDvb2SourceBundle } from "./dvb2-source-decrypt.js";
import { inspectSourceZip } from "./source-zip-safety.js";

const PATH = "/api/v1/admin/source-vault/tree";
const OBJECT_NAME = "devstudio/source/CURRENT-source-bundle-sanitized-20261217T080614Z-50006674928.enc";
const EXPECTED_SHA256 = "0bb7e2e1ff6a70092967e45c3a0392abc6071befec6e334990a17355e3de9772";
const MAX_CONTAINER_BYTES = 50 * 1024 * 1024;
const MAX_PLAINTEXT_BYTES = 250 * 1024 * 1024;
const MAX_RETURNED_PATHS = 1000;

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

function listSafeZipPaths(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const min = Math.max(0, bytes.byteLength - 22 - 0xffff);
  let eocd = -1;
  for (let offset = bytes.byteLength - 22; offset >= min; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50 &&
        offset + 22 + view.getUint16(offset + 20, true) === bytes.byteLength) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new Error("source_tree_zip_eocd_missing");
  const count = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (!count || count > MAX_RETURNED_PATHS || centralOffset + centralSize !== eocd)
    throw new Error("source_tree_zip_bounds_rejected");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const paths = [];
  let cursor = centralOffset;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > eocd || view.getUint32(cursor, true) !== 0x02014b50)
      throw new Error("source_tree_zip_directory_invalid");
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const end = cursor + 46 + nameLength + extraLength + commentLength;
    if (!nameLength || end > eocd) throw new Error("source_tree_zip_record_invalid");
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    if (!name || name.length > 512 || name.startsWith("/") || name.includes("\\") ||
        (name.endsWith("/") ? name.slice(0, -1) : name).split("/").some(part => part === ".." || part === "." || part === ""))
      throw new Error("source_tree_path_rejected");
    paths.push(name);
    cursor = end;
  }
  if (cursor !== centralOffset + centralSize) throw new Error("source_tree_zip_size_mismatch");
  return paths;
}

/** Admin-only path metadata view. It never returns source file contents or mutates B2. */
export async function handleB2SourceTree({ request, env, session,
  inspectorFactory = createB2SourceVaultInspector, decrypt = decryptDvb2SourceBundle,
  inspectZip = inspectSourceZip }) {
  if (!request || !env || !session) return json(503, { error: "service_unavailable" });
  if (request.method !== "GET") return json(405, { error: "method_not_allowed", allow: "GET" });
  const url = new URL(request.url);
  if (url.pathname !== PATH || url.search || url.hash) return json(404, { error: "not_found" });
  if (session.role !== "admin") return json(403, { error: "forbidden" });
  if (env.SOURCE_VAULT_DECRYPT_CHECK_ENABLED !== "true" ||
      !env.B2_SOURCE_BUNDLE_DERIVED_KEY_B64 ||
      !env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID ||
      !env.B2_SOURCE_INSPECTION_APPLICATION_KEY ||
      !env.B2_SOURCE_EXPECTED_BUCKET_ID || !env.B2_SOURCE_EXPECTED_BUCKET_NAME ||
      typeof env.API_RATE_LIMITER?.limit !== "function")
    return json(503, { error: "source_tree_configuration_unavailable" });
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return json(503, { error: "service_unavailable" });
  try {
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "source-tree:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "source-tree:ip:" + ip })
    ]);
    if (uidLimit?.success === false || ipLimit?.success === false)
      return json(429, { error: "rate_limited" });
    if (!uidLimit?.success || !ipLimit?.success) return json(503, { error: "service_unavailable" });
    const inspector = await inspectorFactory({
      applicationKeyId: env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID,
      applicationKey: env.B2_SOURCE_INSPECTION_APPLICATION_KEY,
      expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_SOURCE_EXPECTED_BUCKET_NAME
    });
    const stored = await inspector.readImmutable({
      objectName: OBJECT_NAME, expectedSha256: EXPECTED_SHA256,
      maximumBytes: MAX_CONTAINER_BYTES
    });
    if (!stored.readbackVerified || stored.sha256 !== EXPECTED_SHA256 || stored.storedBytes !== 7731064)
      return json(503, { error: "source_bundle_identity_rejected" });
    let plaintext = null;
    try {
      plaintext = await decrypt({
        containerBytes: stored.bytes,
        derivedKeyBase64: env.B2_SOURCE_BUNDLE_DERIVED_KEY_B64,
        maximumContainerBytes: MAX_CONTAINER_BYTES,
        maximumPlaintextBytes: MAX_PLAINTEXT_BYTES
      });
      const checked = inspectZip(plaintext);
      if (!checked?.ok) return json(422, { error: "source_archive_rejected" });
      const paths = listSafeZipPaths(plaintext);
      return json(200, {
        connected: true, readOnly: true, sourceOfTruth: "backblaze-b2",
        objectName: OBJECT_NAME, containerSha256: EXPECTED_SHA256,
        archiveEntries: paths.length, paths, sourceContentsReturned: false
      });
    } finally {
      plaintext?.fill(0);
      stored.bytes.fill(0);
    }
  } catch (error) {
    const code = typeof error?.message === "string" &&
      /^source_tree_[a-z0-9_]+$/.test(error.message) ? error.message : "source_tree_read_failed";
    console.error("[DevStudio source tree diagnostic]", JSON.stringify({ errorCode: code }));
    return json(503, { error: code });
  }
}
