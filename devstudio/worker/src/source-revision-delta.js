import { createB2WorkspaceVault } from "./b2-workspace-vault.js";

const MAX_DELTAS = 50;
const MAX_TOTAL_PATCH_BYTES = 10 * 1024 * 1024;
const MAX_PATCH_BYTES = 512 * 1024;
const PATH_EXT = /\.(?:kt|kts|java|xml|gradle|pro|md|txt|js|jsx|ts|tsx|css|html|json|mjs|cjs|toml|yml|yaml|svg)$/i;
const DENIED = /(?:^|\/)(?:\.git|\.wrangler|node_modules|_BACKUP[^/]*|_DROPBOX_UPLOAD|backups?)(?:\/|$)|(?:^|\/)(?:\.env[^/]*|local\.properties|google-services\.json|credentials\.json|service-account\.json|firebase-adminsdk\.json|keystore\.properties|gradle\.properties|[^/]+\.(?:bak|backup|old|orig)(?:\.[^/]*)?)$/i;

function validPath(path) {
  return typeof path === "string" && path.length <= 512 && !path.startsWith("/") &&
    !path.includes("\\") && !path.split("/").some(part => !part || part === "." || part === "..") &&
    (path.startsWith("ANDROID/04_PRODUCTION_WORK/") || path.startsWith("WEBSITE/02_WORKING/")) &&
    PATH_EXT.test(path) && !DENIED.test(path);
}
export async function loadSourceRevisionDeltaChain({ db, env, projectId, projectSlug, revisionId, vault: suppliedVault = null,
  vaultFactory = createB2WorkspaceVault }) {
  if (!db || !env || !projectId || !projectSlug || !revisionId)
    throw new Error("source_delta_context_invalid");
  const chain = [];
  const seen = new Set();
  let current = revisionId;
  let vault = suppliedVault;
  let totalBytes = 0;
  for (let depth = 0; depth <= MAX_DELTAS; depth++) {
    if (seen.has(current)) throw new Error("source_delta_cycle_rejected");
    seen.add(current);
    const row = await db.prepare(
      "SELECT d.base_revision_id,d.change_id,d.patch_object_key,d.patch_sha256,d.file_count,p.slug " +
      "FROM source_revision_deltas d INNER JOIN projects p ON p.project_id=d.project_id " +
      "WHERE d.project_id=? AND d.revision_id=? AND p.slug=? LIMIT 1"
    ).bind(projectId, current, projectSlug).first();
    if (!row) return chain.reverse();
    if (depth === MAX_DELTAS) throw new Error("source_delta_chain_depth_limit");
    if (!vault) {
      if (!env.B2_WORKSPACE_KEY_ID || !env.B2_WORKSPACE_APPLICATION_KEY ||
          !env.B2_SOURCE_EXPECTED_BUCKET_ID || !env.B2_SOURCE_EXPECTED_BUCKET_NAME)
        throw new Error("source_delta_workspace_configuration_unavailable");
      vault = await vaultFactory({
        applicationKeyId: env.B2_WORKSPACE_KEY_ID,
        applicationKey: env.B2_WORKSPACE_APPLICATION_KEY,
        expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
        expectedBucketName: env.B2_SOURCE_EXPECTED_BUCKET_NAME
      });
    }
    const stored = await vault.readImmutable({
      objectName: row.patch_object_key, expectedSha256: row.patch_sha256,
      maximumBytes: MAX_PATCH_BYTES
    });
    if (stored.readbackVerified !== true || stored.sha256 !== row.patch_sha256) {
      stored.bytes?.fill(0);
      throw new Error("source_delta_patch_readback_failed");
    }
    totalBytes += stored.bytes.byteLength;
    if (totalBytes > MAX_TOTAL_PATCH_BYTES) {
      stored.bytes.fill(0);
      throw new Error("source_delta_chain_size_limit");
    }
    try {
      const patch = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(stored.bytes));
      if (!patch || patch.format !== "palapa-code-patch-v1" ||
          patch.change_id !== row.change_id || patch.base_revision_id !== row.base_revision_id ||
          patch.project_slug !== projectSlug || !Array.isArray(patch.files) ||
          patch.files.length !== row.file_count || patch.files.length > 50)
        throw new Error("source_delta_identity_rejected");
      const patchPaths = new Set();
      for (const file of patch.files) {
        if (!file || !validPath(file.path) || patchPaths.has(file.path) ||
            !["create", "modify", "delete"].includes(file.operation) ||
            (file.operation === "delete" ? file.content !== null : typeof file.content !== "string"))
          throw new Error("source_delta_file_rejected");
        patchPaths.add(file.path);
      }
      chain.push({ revisionId: current, baseRevisionId: row.base_revision_id, patch });
    } finally { stored.bytes.fill(0); }
    current = row.base_revision_id;
  }
  return chain.reverse();
}

export function applySourceDeltaToFile(baseContent, path, patches) {
  let exists = baseContent !== null && baseContent !== undefined;
  let content = exists ? baseContent : null;
  for (const patch of patches) {
    for (const file of patch.files) {
      if (file.path !== path) continue;
      if (file.operation === "delete") { exists = false; content = null; }
      else { exists = true; content = file.content; }
    }
  }
  return { exists, content };
}

export function applySourceDeltasToPaths(basePaths, patches) {
  const paths = new Set(basePaths);
  for (const patch of patches) {
    for (const file of patch.files) {
      if (file.operation === "delete") paths.delete(file.path);
      else paths.add(file.path);
    }
  }
  return [...paths].sort((a, b) => a.localeCompare(b));
}
