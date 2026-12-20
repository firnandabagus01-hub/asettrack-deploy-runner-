import { readBoundedText } from "./bounded-request-body.js";
import { createB2SourceVaultInspector } from "./b2-source-vault-inspector.js";
import { createB2WorkspaceVault } from "./b2-workspace-vault.js";
import { decryptDvb2SourceBundle } from "./dvb2-source-decrypt.js";
import { inspectSourceZip } from "./source-zip-safety.js";
import { sha256Hex } from "./source-intake-contract.js";

const PATH = "/api/v1/admin/source-vault/register-revisions";
const DEFAULT_sourceContainer.objectName = "devstudio/source/CURRENT-source-bundle-sanitized-20261217T080614Z-50006674928.enc";
const DEFAULT_CONTAINER_SHA256 = "0bb7e2e1ff6a70092967e45c3a0392abc6071befec6e334990a17355e3de9772";
const DEFAULT_CONTAINER_BYTES = 7731064;
const MAX_CONTAINER_BYTES = 50 * 1024 * 1024;
const MAX_PLAINTEXT_BYTES = 250 * 1024 * 1024;
const encoder = new TextEncoder();

function sourceContainerConfig(env) {
  const supplied = [
    env.B2_SOURCE_BUNDLE_sourceContainer.objectName,
    env.B2_SOURCE_BUNDLE_SHA256,
    env.B2_SOURCE_BUNDLE_BYTES
  ];
  if (supplied.every(value => value === undefined || value === "")) {
    return { objectName: DEFAULT_sourceContainer.objectName, sha256: DEFAULT_CONTAINER_SHA256,
      bytes: DEFAULT_CONTAINER_BYTES };
  }
  if (supplied.some(value => value === undefined || value === "")) return null;
  const objectName = String(env.B2_SOURCE_BUNDLE_sourceContainer.objectName);
  const sha256 = String(env.B2_SOURCE_BUNDLE_SHA256);
  const bytes = Number(env.B2_SOURCE_BUNDLE_BYTES);
  if (!objectName.startsWith("devstudio/source/") || objectName.length > 512 ||
      objectName.includes("\\\\") || objectName.split("/").some(part => !part || part === "." || part === "..") ||
      !/^[a-f0-9]{64}$/.test(sha256) || !Number.isSafeInteger(bytes) ||
      bytes < 1 || bytes > MAX_CONTAINER_BYTES) return null;
  return { objectName, sha256, bytes };
}

function json(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer"
  }});
}
function hasPaths(entries, required) {
  const names = new Set(entries.map(value => String(value).toLowerCase()));
  return required.every(path => names.has(path.toLowerCase()));
}
function hasAnyPath(entries, candidates) {
  const names = new Set(entries.map(value => String(value).toLowerCase()));
  return candidates.some(path => names.has(path.toLowerCase()));
}
function targetRequirements(entries) {
  const website = [
    "WEBSITE/02_WORKING/package.json",
    "WEBSITE/02_WORKING/package-lock.json",
    "WEBSITE/02_WORKING/src/App.jsx"
  ];
  const androidBase = "ANDROID/04_PRODUCTION_WORK/";
  const android = [
    androidBase + "app/build.gradle",
    androidBase + "gradle/wrapper/gradle-wrapper.properties",
    androidBase + "gradle/wrapper/gradle-wrapper.jar",
    androidBase + "gradlew"
  ];
  const androidKts = [
    androidBase + "app/build.gradle.kts",
    androidBase + "gradle/wrapper/gradle-wrapper.properties",
    androidBase + "gradle/wrapper/gradle-wrapper.jar",
    androidBase + "gradlew"
  ];
  const androidSettings = [androidBase + "settings.gradle", androidBase + "settings.gradle.kts"];
  const websiteOk = hasPaths(entries, website);
  const androidOk = hasAnyPath(entries, androidSettings) &&
    (hasPaths(entries, android) || hasPaths(entries, androidKts));
  return { websiteOk, androidOk };
}
async function rateLimit(request, session, env) {
  if (typeof env.API_RATE_LIMITER?.limit !== "function") return false;
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return false;
  const [uid, address] = await Promise.all([
    env.API_RATE_LIMITER.limit({ key: "source-vault-register:uid:" + session.uid }),
    env.API_RATE_LIMITER.limit({ key: "source-vault-register:ip:" + ip })
  ]);
  if (uid?.success === false || address?.success === false) return "limited";
  return uid?.success === true && address?.success === true;
}
async function ensureProject(env, session, target) {
  // A source target must map to its canonical project slug. Fuzzy LIKE matching
  // can accidentally bind an immutable Android/Website revision to another
  // active project whose name merely contains the same word.
  const slug = target.slug;
  const projectId = target.projectId;
  let project = await env.DB.prepare(
    "SELECT project_id,slug FROM projects WHERE slug=? AND status='active' LIMIT 1"
  ).bind(slug).first();
  if (!project) {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO projects(project_id,slug,display_name,status) VALUES(?,?,?,'active')"
    ).bind(projectId, slug, target.displayName).run();
    project = await env.DB.prepare(
      "SELECT project_id,slug FROM projects WHERE slug=? AND status='active' LIMIT 1"
    ).bind(slug).first();
  }
  if (!project || project.project_id !== projectId || project.slug !== slug)
    throw new Error("source_revision_project_mapping_mismatch");
  await env.DB.prepare(
    "INSERT INTO project_memberships(project_id,user_id,role,granted_by) VALUES(?,?,'admin',?) " +
    "ON CONFLICT(project_id,user_id) DO UPDATE SET role='admin',granted_by=excluded.granted_by"
  ).bind(project.project_id, session.uid, session.uid).run();
  for (const name of ["development", "staging", "production"]) {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO environments(environment_id,project_id,name,approval_required) VALUES(?,?,?,1)"
    ).bind("env-" + slug + "-" + name, project.project_id, name).run();
  }
  return project;
}
async function registerTarget({ env, session, workspace, archiveSha, archiveBytes, archiveEntries, target, sourceContainer }) {
  const project = await ensureProject(env, session, target);
  const revisionId = "b2-" + sourceContainer.sha256.slice(0, 12) + "-" + target.target;
  const manifest = {
    manifest_version: 1,
    project_slug: project.slug,
    revision_id: revisionId,
    target: target.target,
    archive_size: archiveBytes,
    source_sha256: archiveSha
  };
  const manifestText = JSON.stringify(manifest);
  const manifestBytes = encoder.encode(manifestText);
  const manifestSha = await sha256Hex(manifestBytes);
  const existingRegistration = await env.DB.prepare(
    "SELECT r.revision_id,r.source_sha256,r.manifest_sha256,r.manifest_object_key,s.registration_id,s.validation_level " +
    "FROM revisions r INNER JOIN source_vault_registrations s ON s.project_id=r.project_id AND s.revision_id=r.revision_id " +
    "WHERE r.project_id=? AND r.revision_id=? LIMIT 1"
  ).bind(project.project_id, revisionId).first();
  if (existingRegistration) {
    if (existingRegistration.source_sha256 !== archiveSha || existingRegistration.manifest_sha256 !== manifestSha)
      throw new Error("source_revision_existing_identity_mismatch");
    return {
      project_slug: project.slug, project_id: project.project_id,
      revision_id: revisionId, target: target.target,
      source_sha256: archiveSha, manifest_sha256: manifestSha,
      manifest_object_key: existingRegistration.manifest_object_key,
      archive_bytes: archiveBytes, archive_entries: archiveEntries,
      source_validated: true, build_eligible: false, already_registered: true
    };
  }
  const existingRevision = await env.DB.prepare(
    "SELECT source_sha256,manifest_sha256,manifest_object_key FROM revisions WHERE project_id=? AND revision_id=? LIMIT 1"
  ).bind(project.project_id, revisionId).first();
  let manifestObjectKey;
  if (existingRevision) {
    if (existingRevision.source_sha256 !== archiveSha || existingRevision.manifest_sha256 !== manifestSha)
      throw new Error("source_revision_existing_identity_mismatch");
    manifestObjectKey = existingRevision.manifest_object_key;
  } else {
    const manifestId = "manifest-" + target.target + "-" + sourceContainer.sha256.slice(0, 12);
    const storedManifest = await workspace.putImmutable({
      changeId: manifestId, bytes: manifestBytes, expectedSha256: manifestSha, purpose: "manifest"
    });
    if (storedManifest?.readbackVerified !== true || storedManifest.sha256 !== manifestSha ||
        !storedManifest.objectName.startsWith("devstudio/workspace/manifests/"))
      throw new Error("source_revision_manifest_storage_failed");
    manifestObjectKey = storedManifest.objectName;
  }
  const registrationId = "svr-" + crypto.randomUUID().replaceAll("-", "");
  const results = await env.DB.batch([
    env.DB.prepare(
      "INSERT OR IGNORE INTO revisions(revision_id,project_id,source_object_key,manifest_object_key,source_sha256,manifest_sha256,created_by) " +
      "VALUES(?,?,?,?,?,?,?)"
    ).bind(revisionId, project.project_id, sourceContainer.objectName, manifestObjectKey,
      archiveSha, manifestSha, session.uid),
    env.DB.prepare(
      "INSERT OR IGNORE INTO source_vault_registrations(registration_id,project_id,revision_id,container_object_key,container_sha256,container_bytes," +
      "archive_sha256,archive_bytes,archive_entries,manifest_object_key,manifest_sha256,validation_level,registered_by) " +
      "VALUES(?,?,?,?,?,?,?,?,?,?,?,'archive_safety_required_paths',?)"
    ).bind(registrationId, project.project_id, revisionId, sourceContainer.objectName,
      sourceContainer.sha256, sourceContainer.bytes, archiveSha, archiveBytes,
      archiveEntries, manifestObjectKey, manifestSha, session.uid)
  ]);
  if (!Array.isArray(results) || results.length !== 2 ||
      results.some(result => result?.success === false))
    throw new Error("source_revision_registration_failed");
  const existing = await env.DB.prepare(
    "SELECT r.revision_id,r.source_sha256,r.manifest_sha256,r.manifest_object_key,s.registration_id,s.validation_level " +
    "FROM revisions r INNER JOIN source_vault_registrations s ON s.project_id=r.project_id AND s.revision_id=r.revision_id " +
    "WHERE r.project_id=? AND r.revision_id=? AND r.source_sha256=? AND r.manifest_sha256=? LIMIT 1"
  ).bind(project.project_id, revisionId, archiveSha, manifestSha).first();
  if (!existing) throw new Error("source_revision_registration_not_persisted");
  return {
    project_slug: project.slug, project_id: project.project_id,
    revision_id: revisionId, target: target.target,
    source_sha256: archiveSha, manifest_sha256: manifestSha,
    manifest_object_key: existing.manifest_object_key,
    archive_bytes: archiveBytes, archive_entries: archiveEntries,
    source_validated: true, build_eligible: false
  };
}
export async function handleB2SourceRevisionRegistration({
  request, env, session, inspectorFactory = createB2SourceVaultInspector,
  workspaceFactory = createB2WorkspaceVault, decrypt = decryptDvb2SourceBundle,
  inspectZip = inspectSourceZip
}) {
  if (!request || !env || !session) return json(503, { error: "service_unavailable" });
  if (request.method !== "POST") return json(405, { error: "method_not_allowed", allow: "POST" });
  const url = new URL(request.url);
  if (url.pathname !== PATH || url.search || url.hash) return json(404, { error: "not_found" });
  if (session.role !== "admin") return json(403, { error: "forbidden" });
  if (request.headers.get("origin") !== env.APP_ORIGIN ||
      request.headers.get("x-csrf-token") !== session.csrf) return json(403, { error: "forbidden" });
  if (env.SOURCE_VAULT_REGISTRATION_ENABLED !== "true" || !env.DB ||
      env.SOURCE_VAULT_DECRYPT_CHECK_ENABLED !== "true" ||
      !env.B2_SOURCE_BUNDLE_DERIVED_KEY_B64 ||
      !env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID || !env.B2_SOURCE_INSPECTION_APPLICATION_KEY ||
      !env.B2_WORKSPACE_KEY_ID || !env.B2_WORKSPACE_APPLICATION_KEY ||
      !env.B2_SOURCE_EXPECTED_BUCKET_ID || !env.B2_SOURCE_EXPECTED_BUCKET_NAME ||
      !env.API_RATE_LIMITER)
    return json(503, { error: "source_revision_registration_configuration_unavailable" });
  const sourceContainer = sourceContainerConfig(env);
  if (!sourceContainer) return json(503, { error: "source_revision_container_configuration_rejected" });
  const limited = await rateLimit(request, session, env);
  if (limited === "limited") return json(429, { error: "rate_limited" });
  if (!limited) return json(503, { error: "service_unavailable" });
  const bounded = await readBoundedText(request, 2048);
  if (!bounded.ok) return json(400, { error: "invalid_request" });
  let body;
  try { body = JSON.parse(bounded.text); } catch { return json(400, { error: "invalid_json" }); }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).join(",") !== "confirm" || body.confirm !== "REGISTER_B2_SOURCE_REVISIONS")
    return json(400, { error: "explicit_registration_confirmation_required" });

  let stored = null, plaintext = null;
  try {
    const inspector = await inspectorFactory({
      applicationKeyId: env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID,
      applicationKey: env.B2_SOURCE_INSPECTION_APPLICATION_KEY,
      expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_SOURCE_EXPECTED_BUCKET_NAME
    });
    stored = await inspector.readImmutable({
      objectName: sourceContainer.objectName, expectedSha256: sourceContainer.sha256,
      maximumBytes: MAX_CONTAINER_BYTES
    });
    if (!stored.readbackVerified || stored.storedBytes !== sourceContainer.bytes ||
        stored.sha256 !== sourceContainer.sha256)
      return json(503, { error: "source_bundle_identity_rejected" });
    plaintext = await decrypt({
      containerBytes: stored.bytes,
      derivedKeyBase64: env.B2_SOURCE_BUNDLE_DERIVED_KEY_B64,
      maximumContainerBytes: MAX_CONTAINER_BYTES,
      maximumPlaintextBytes: MAX_PLAINTEXT_BYTES
    });
    const archive = inspectZip(plaintext);
    if (!archive?.ok || !Array.isArray(archive.value?.entries))
      return json(422, { error: "source_archive_safety_rejected", reason: archive?.reason || "archive_entry_manifest_missing" });
    const requirements = targetRequirements(archive.value.entries);
    if (!requirements.websiteOk || !requirements.androidOk)
      return json(422, { error: "source_target_requirements_missing",
        websiteReady: requirements.websiteOk, androidReady: requirements.androidOk });
    const archiveSha = await sha256Hex(plaintext);
    const workspace = await workspaceFactory({
      applicationKeyId: env.B2_WORKSPACE_KEY_ID,
      applicationKey: env.B2_WORKSPACE_APPLICATION_KEY,
      expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
      expectedBucketName: env.B2_SOURCE_EXPECTED_BUCKET_NAME
    });
    const targets = [
      { slug: "asettrack-android", projectId: "project-asettrack-android",
        displayName: "AsetTrack Android", target: "android-group" },
      { slug: "asettrack-website", projectId: "project-asettrack-website",
        displayName: "AsetTrack Website", target: "website" }
    ];
    const registrations = [];
    for (const target of targets) {
      registrations.push(await registerTarget({
        env, session, workspace, archiveSha, archiveBytes: plaintext.byteLength,
        archiveEntries: archive.value.entryCount, target, sourceContainer
      }));
    }
    return json(201, {
      registered: true, sourceOfTruth: "backblaze-b2",
      source_object_name: sourceContainer.objectName, container_sha256: sourceContainer.sha256,
      archive_sha256: archiveSha, archive_entries: archive.value.entryCount,
      source_bytes_returned: false, build_eligible: false, registrations
    });
  } catch (error) {
    const errorCode = typeof error?.message === "string" &&
      /^(?:b2_workspace|dvb2|source_revision)_[a-z0-9_]+$/.test(error.message) ? error.message :
      typeof error?.message === "string" && /^source_revision_[a-z0-9_]+$/.test(error.message)
        ? error.message : "source_revision_registration_failed";
    console.error("[DevStudio B2 source registration]", JSON.stringify({ errorCode }));
    return json(503, { error: errorCode });
  } finally {
    plaintext?.fill(0);
    stored?.bytes?.fill(0);
  }
}
