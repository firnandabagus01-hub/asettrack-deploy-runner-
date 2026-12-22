import { handleVaultReconciliationRequest } from "./vault-reconciliation-http-handler.js";
import { handleAiChat } from "./ai-assistant.js";
import { handleOwnerAuthRequest } from "./owner-auth.js";
import { handleSourceIntakeRequest } from "./source-intake-http-handler.js";
import {
  handleRunnerTicketRequest, handleRunnerSourceBundleRequest
} from "./runner-ticket-http-handler.js";
import { handleRunnerVerificationReport } from "./runner-verification-report-handler.js";
import { handleB2RevisionRunnerRequest } from "./b2-revision-runner-handler.js";
import { handleRunnerArtifactUpload, handleRunnerJobFailure } from "./runner-artifact-upload-handler.js";
import { handleProjectArtifactDownload } from "./project-artifact-download-handler.js";
import { readBoundedText } from "./bounded-request-body.js";
import { handleD1ReadonlyAudit } from "./d1-readonly-audit.js";
import { createB2PrivateSourceVault } from "./b2-private-source-vault.js";
import { handleArtifactVaultProbe } from "./artifact-vault-probe-handler.js";
import { handleArtifactVaultCanary } from "./artifact-vault-canary-handler.js";
import { handleSourceVaultInspection } from "./source-vault-inspection-handler.js";
import { handleDvb2SourceBundleValidation } from "./dvb2-source-validation-handler.js";
import { handleB2SourceTree } from "./b2-source-tree-handler.js";
import { handleB2SourceFile } from "./b2-source-file-handler.js";
import { handleB2SourceBundleDownload } from "./b2-source-bundle-download-handler.js";
import { handleB2SourceRevisionRegistration } from "./b2-source-revision-registration-handler.js";
import { handleB2WorkspaceProbe } from "./b2-workspace-probe-handler.js";
import { handleRestoreRequest } from "./restore-request-handler.js";
import { handleApprovedPatchApply } from "./approved-patch-apply-handler.js";
import { handleCodeChangeRequest } from "./code-change-handler.js";
import { handleTeamManagement } from "./team-management.js";
import { handleReadonlyMcpRequest } from "./readonly-mcp-handler.js";

const SESSION_COOKIE = "devstudio_session";
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const VALID_ROLES = new Set(["viewer", "operator", "reviewer", "production_approver", "admin", "tester_readonly"]);
const TECHNICIAN_CAPABILITIES = [
  "projects.read", "projects.manage", "source.read", "source.edit",
  "patches.submit", "patches.review", "builds.request", "staging.manage",
  "backup.read", "backup.request_restore", "backup.review_restore", "activity.read",
  "security.read"
];
const ADMIN_CAPABILITIES = [...TECHNICIAN_CAPABILITIES, "revisions.manage", "team.read", "team.invite", "team.manage"];
const ALL_CAPABILITIES = [...ADMIN_CAPABILITIES];
function accountCapabilities(role, overridesJson) {
  const defaults = role === "owner" ? ALL_CAPABILITIES :
    role === "admin" ? ADMIN_CAPABILITIES : TECHNICIAN_CAPABILITIES;
  const result = new Set(defaults);
  let overrides = {};
  try { overrides = JSON.parse(overridesJson || "{}"); } catch {}
  for (const [capability, enabled] of Object.entries(overrides)) {
    if ([...ALL_CAPABILITIES].includes(capability) && typeof enabled === "boolean")
      enabled ? result.add(capability) : result.delete(capability);
  }
  return [...result];
}
function requiredCapability(pathname, method) {
  const parts = pathname.split("/");
  if (pathname === "/api/v1/projects") return "projects.read";
  if (parts[1] === "api" && parts[2] === "v1" && parts[3] === "projects") {
    const action = parts[5];
    if (action === "jobs") return method === "POST" ? "builds.request" : "projects.read";
    if (action === "revisions") return method === "POST" ? "revisions.manage" : "projects.read";
    if (action === "audit-events") return "activity.read";
    if (action === "code-changes") {
      if (parts[7] === "review") return "patches.review";
      if (parts[7] === "patch") return "source.read";
      return method === "POST" ? "patches.submit" : "source.read";
    }
    if (action === "restore-requests") {
      if (parts[7] === "review") return "backup.review_restore";
      return method === "POST" ? "backup.request_restore" : "backup.read";
    }
    if (action === "release-candidates") return "projects.read";
  }
  if (pathname === "/api/v1/source-intake") return "source.edit";
  if (pathname === "/api/v1/admin/source-vault/tree" || pathname === "/api/v1/admin/source-vault/file" ||
      pathname === "/api/v1/admin/source-vault/download" || pathname === "/api/v1/admin/source-vault/inspect" ||
      pathname === "/api/v1/admin/source-vault/validate-bundle" ||
      pathname === "/api/v1/admin/workspace-vault/probe") return "source.read";
  if (pathname === "/api/v1/admin/source-vault/register-revisions") return "revisions.manage";
  if (pathname === "/api/v1/admin/d1-readonly-audit") return "activity.read";
  if (pathname === "/api/v1/security/status") return "security.read";
  if (pathname === "/api/v1/admin/artifact-vault/probe" ||
      pathname === "/api/v1/admin/artifact-vault/canary") return "security.read";
  if (pathname === "/api/v1/team/accounts" && method === "GET") return "team.read";
  if (pathname === "/api/v1/team/invites" && method === "POST") return "team.invite";
  if (pathname.startsWith("/api/v1/team/accounts/") && method === "PATCH") return "team.manage";
  if (parts[1] === "api" && parts[2] === "v1" && parts[3] === "projects" &&
      parts[5] === "code-changes" && parts[7] === "apply") return "source.edit";
  return null;
}
let jwksCache = null;
let jwksExpiresAt = 0;

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    ...headers
  }
});
const unauthorized = () => json({ error: "unauthorized" }, 401);
const forbidden = () => json({ error: "forbidden" }, 403);
const unavailable = () => json({ error: "service_unavailable" }, 503);

function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function decodeBase64url(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("invalid_base64url");
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(normalized + "=".repeat((4 - normalized.length % 4) % 4)), c => c.charCodeAt(0));
}
function decodeJsonPart(value) {
  return JSON.parse(decoder.decode(decodeBase64url(value)));
}
function readCookie(request, name) {
  const matches = (request.headers.get("cookie") || "").split(";").map(v => v.trim()).filter(v => v.startsWith(name + "="));
  if (matches.length > 1) return null;
  return matches.length ? matches[0].slice(name.length + 1) : null;
}
function cookie(name, value, maxAge) {
  return `${name}=${value}; Max-Age=${maxAge}; Path=/; Secure; HttpOnly; SameSite=Lax`;
}
function clearCookie() { return cookie(SESSION_COOKIE, "", 0); }
function sameOrigin(request, origin) { return request.headers.get("origin") === origin; }

function getConfig(env) {
  const originValue = String(env.APP_ORIGIN || "").trim();
  let origin;
  try {
    const parsed = new URL(originValue);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.pathname !== "/" ||
        parsed.search || parsed.hash || !parsed.hostname.endsWith(".workers.dev")) return null;
    origin = parsed.origin;
  } catch { return null; }
  const projectId = String(env.FIREBASE_PROJECT_ID || "").trim();
  const apiKey = String(env.FIREBASE_API_KEY || "").trim();
  const authDomain = String(env.FIREBASE_AUTH_DOMAIN || "").trim();
  const appId = String(env.FIREBASE_APP_ID || "").trim();
  const sessionSecret = String(env.SESSION_SECRET || "");
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId) || !apiKey || !authDomain ||
      !appId || sessionSecret.length < 32) return null;
  return { origin, projectId, apiKey, authDomain, appId, sessionSecret };
}

async function hmacKey(secret) {
  return crypto.subtle.importKey("raw", encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function signSession(payload, secret) {
  const body = base64url(encoder.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(body)));
  return body + "." + base64url(sig);
}
async function verifySession(request, secret) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token || token.length > 4096) return null;
  try {
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const valid = await crypto.subtle.verify("HMAC", await hmacKey(secret),
      decodeBase64url(parts[1]), encoder.encode(parts[0]));
    if (!valid) return null;
    const p = decodeJsonPart(parts[0]);
    const now = Math.floor(Date.now() / 1000);
    if (typeof p.uid !== "string" || !p.uid || p.uid.length > 128 ||
        typeof p.email !== "string" || !p.email || !VALID_ROLES.has(p.role) ||
        typeof p.csrf !== "string" || p.csrf.length < 32 ||
        !Number.isSafeInteger(p.iat) || !Number.isSafeInteger(p.exp) ||
        p.iat > now + 60 || p.exp <= now || p.exp - p.iat > SESSION_SECONDS) return null;
    return p;
  } catch { return null; }
}

async function verifyAuthorizedSession(request, config, env) {
  const session = await verifySession(request, config.sessionSecret);
  // Only sessions issued from D1-managed accounts need live revalidation.
  // Legacy Firestore-allowlisted sessions remain compatible.
  if (!session || !env.DB || session.accountManaged !== true) return session;
  try {
    const account = await env.DB.prepare(
      "SELECT status,role,permission_overrides_json FROM devstudio_accounts WHERE user_id=?"
    ).bind(session.uid).first();
    if (!account) return session;
    if (account.status !== "active") return null;
    const role = account.role === "technician" ? "operator" :
      account.role === "owner" || account.role === "admin" ? "admin" : null;
    if (!role) return null;
    session.role = role;
    session.permissions = accountCapabilities(account.role, account.permission_overrides_json);
    return session;
  } catch {
    return null;
  }
}

async function getFirebaseKeys(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && jwksCache && now < jwksExpiresAt) return jwksCache;
  const response = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com",
    { signal: AbortSignal.timeout(8000), headers: { accept: "application/json" } });
  if (!response.ok) throw new Error("firebase_keys_unavailable");
  const data = await response.json();
  if (!Array.isArray(data.keys) || !data.keys.length) throw new Error("firebase_keys_invalid");
  const cacheControl = response.headers.get("cache-control") || "";
  const maxAge = Number((cacheControl.match(/max-age=(\d+)/i) || [])[1] || 3600);
  jwksCache = data.keys;
  jwksExpiresAt = now + Math.min(Math.max(maxAge, 60), 6 * 60 * 60) * 1000;
  return jwksCache;
}

function authDiagnostic(stage, reason) {
  // Deliberately exclude tokens, cookies, UID, email, request bodies, and Firestore data.
  console.warn("[DevStudio auth diagnostic]", JSON.stringify({ stage, reason }));
}

async function verifyFirebaseIdToken(token, projectId) {
  if (typeof token !== "string" || token.length < 100 || token.length > 8192)
    return { claims: null, reason: "token_missing_or_invalid_length" };
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return { claims: null, reason: "token_malformed" };
    const header = decodeJsonPart(parts[0]);
    const claims = decodeJsonPart(parts[1]);
    if (header.alg !== "RS256" || typeof header.kid !== "string" || header.typ !== "JWT")
      return { claims: null, reason: "token_header_rejected" };
    let keys = await getFirebaseKeys();
    let jwk = keys.find(key => key.kid === header.kid && key.kty === "RSA" && key.use === "sig");
    if (!jwk) {
      keys = await getFirebaseKeys(true);
      jwk = keys.find(key => key.kid === header.kid && key.kty === "RSA" && key.use === "sig");
    }
    if (!jwk) return { claims: null, reason: "signing_key_not_found" };
    const key = await crypto.subtle.importKey("jwk", jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key,
      decodeBase64url(parts[2]), encoder.encode(parts[0] + "." + parts[1]));
    if (!valid) return { claims: null, reason: "token_signature_invalid" };
    const now = Math.floor(Date.now() / 1000);
    if (claims.iss !== "https://securetoken.google.com/" + projectId)
      return { claims: null, reason: "issuer_mismatch" };
    if (claims.aud !== projectId) return { claims: null, reason: "audience_mismatch" };
    if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 128)
      return { claims: null, reason: "uid_claim_invalid" };
    if (!Number.isFinite(claims.iat) || !Number.isFinite(claims.exp) ||
        !Number.isFinite(claims.auth_time)) return { claims: null, reason: "token_time_claim_invalid" };
    if (claims.iat > now + 60 || claims.exp <= now || claims.auth_time > now + 60 ||
        claims.exp - claims.iat > 3600)
      return { claims: null, reason: "token_expired_or_time_window_rejected" };
    if (claims.email_verified !== true) return { claims: null, reason: "email_not_verified" };
    if (typeof claims.email !== "string" || claims.email.length > 320)
      return { claims: null, reason: "email_claim_invalid" };
    return { claims, reason: null };
  } catch {
    return { claims: null, reason: "token_decode_or_signature_check_failed" };
  }
}

async function checkFirestoreAllowlist(claims, projectId) {
  const url = "https://firestore.googleapis.com/v1/projects/" + encodeURIComponent(projectId) +
    "/databases/(default)/documents/devstudio_users/" + encodeURIComponent(claims.sub);
  const response = await fetch(url, {
    headers: { authorization: "Bearer " + claims.__token, accept: "application/json" },
    signal: AbortSignal.timeout(8000)
  });
  if (response.status === 404) return { access: null, reason: "allowlist_document_not_found" };
  if (response.status === 403) return { access: null, reason: "firestore_permission_denied" };
  if (!response.ok) throw new Error("firestore_access_check_failed");
  const doc = await response.json();
  const fields = doc.fields || {};
  const active = fields.active?.booleanValue === true;
  const roleField = fields.role;
  const rawRole = roleField?.stringValue;
  const role = typeof rawRole === "string" ? rawRole.trim().toLowerCase() : null;
  const email = fields.email?.stringValue;
  if (!active) return { access: null, reason: "allowlist_inactive_or_active_not_boolean_true" };
  if (!roleField) return { access: null, reason: "allowlist_role_field_missing" };
  if (typeof rawRole !== "string") return { access: null, reason: "allowlist_role_field_not_string" };
  if (!VALID_ROLES.has(role)) return { access: null, reason: "allowlist_role_value_unsupported" };
  if (email && email.toLowerCase() !== claims.email.toLowerCase())
    return { access: null, reason: "allowlist_email_mismatch" };
  return { access: { role }, reason: null };
}

async function handleLogin(request, env, config) {
  const assetUrl = new URL("/login.html", config.origin);
  const response = await env.ASSETS.fetch(new Request(assetUrl, { headers: { accept: "text/html" } }));
  if (!response.ok) return unavailable();
  let html = await response.text();
  // Login credentials are proxied server-side; no owner email or Firebase token is exposed to the browser.
  const nonce = base64url(crypto.getRandomValues(new Uint8Array(18)));
  const moduleTag = '<script type="module">';
  if (!html.includes(moduleTag)) return unavailable();
  html = html.replace(moduleTag, '<script type="module" nonce="' + nonce + '">');
  return new Response(html, { status: 200, headers: {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
  }});
}

async function createSession(request, config, env) {
  if (!sameOrigin(request, config.origin)) return forbidden();
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return json({ error: "invalid_content_type" }, 415);
  const bounded = await readBoundedText(request, 12000);
  if (!bounded.ok) {
    if (bounded.reason === "too_large") return json({ error: "request_too_large" }, 413);
    return json({ error: "invalid_request" }, 400);
  }
  let body;
  try { body = JSON.parse(bounded.text); } catch { return json({ error: "invalid_request" }, 400); }
  const verification = await verifyFirebaseIdToken(body.idToken, config.projectId);
  if (!verification.claims) {
    authDiagnostic("firebase_id_token", verification.reason);
    return unauthorized();
  }
  const claimsWithToken = { ...verification.claims, __token: body.idToken };
  const claims = verification.claims;
  let access = null;
  let accountManaged = false;
  let accountRoleForSession = null;
  let accountOverridesForSession = "{}";
  // D1 is authoritative after the account migration. Before that binding is
  // present, preserve the existing Firestore allow-list login path.
  if (!env.DB) {
    const legacy = await checkFirestoreAllowlist(claimsWithToken, config.projectId);
    if (!legacy.access) {
      authDiagnostic("firestore_allowlist", legacy.reason);
      return unauthorized();
    }
    access = legacy.access;
  } else {
    try {
      const account = await env.DB.prepare(
        "SELECT user_id,email,status,role,permission_overrides_json FROM devstudio_accounts WHERE user_id=?"
      ).bind(claims.sub).first();
      if (account) {
        accountManaged = true;
        accountRoleForSession = account.role;
        accountOverridesForSession = account.permission_overrides_json || "{}";
        if (account.status !== "active") return unauthorized();
        access = { role: account.role === "technician" ? "operator" :
          account.role === "owner" || account.role === "admin" ? "admin" : null };
        if (!access.role) return unauthorized();
        await env.DB.prepare(
          "UPDATE devstudio_accounts SET last_login_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id=?"
        ).bind(claims.sub).run();
        if (account.role === "owner") {
          await env.DB.prepare(
            "INSERT OR IGNORE INTO project_memberships(project_id,user_id,role,granted_by) " +
            "SELECT project_id,?,'admin',? FROM projects WHERE status='active'"
          ).bind(claims.sub, claims.sub).run();
          await env.DB.prepare("UPDATE project_memberships SET role='admin' WHERE user_id=?")
            .bind(claims.sub).run();
        }
      } else if (String(env.DEVSTUDIO_OWNER_EMAIL || "").trim().toLowerCase() === claims.email.toLowerCase()) {
        accountManaged = true;
        accountRoleForSession = "owner";
        // Bootstrap only the verified identity matching the configured owner email.
        await env.DB.prepare(
          "INSERT INTO devstudio_accounts(user_id,email,status,role,approved_by,approved_at) VALUES(?,?,'active','owner',?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))"
        ).bind(claims.sub, claims.email, claims.sub).run();
        await env.DB.prepare(
          "INSERT OR IGNORE INTO project_memberships(project_id,user_id,role,granted_by) " +
          "SELECT project_id,?,'admin',? FROM projects WHERE status='active'"
        ).bind(claims.sub, claims.sub).run();
        await env.DB.prepare("UPDATE project_memberships SET role='admin' WHERE user_id=?")
          .bind(claims.sub).run();
        await env.DB.prepare(
          "INSERT INTO devstudio_account_audit(event_id,actor_id,target_user_id,action,details_json) VALUES(?,?,?,?,?)"
        ).bind(crypto.randomUUID(), claims.sub, claims.sub, "account.owner.bootstrapped",
          JSON.stringify({ email: claims.email })).run();
        access = { role: "admin" };
      } else {
        const legacy = await checkFirestoreAllowlist(claimsWithToken, config.projectId);
        if (!legacy.access) {
          authDiagnostic("firestore_allowlist", legacy.reason);
          return unauthorized();
        }
        access = legacy.access;
      }
    } catch {
      authDiagnostic("d1_account_authority", "account_lookup_or_update_failed");
      return unavailable();
    }
  }
  const now = Math.floor(Date.now() / 1000);
  const session = { uid: claims.sub, email: claims.email, role: access.role,
    ...(accountManaged ? { permissions: accountCapabilities(accountRoleForSession, accountOverridesForSession) } : {}),
    accountManaged, iat: now, exp: now + SESSION_SECONDS,
    csrf: base64url(crypto.getRandomValues(new Uint8Array(32))) };
  const signed = await signSession(session, config.sessionSecret);
  return json({ authenticated: true, role: access.role }, 200, {
    "set-cookie": cookie(SESSION_COOKIE, signed, SESSION_SECONDS)
  });
}

async function handleLogout(request, config, session) {
  if (!sameOrigin(request, config.origin)) return forbidden();
  if (!session || request.headers.get("x-csrf-token") !== session.csrf) return forbidden();
  return json({ logged_out: true }, 200, { "set-cookie": clearCookie() });
}

async function listAuthorizedProjects(request, session, env) {
  // Fail closed, but record only configuration presence (never values or user data).
  if ((env.DEVSTUDIO_WORKSPACE_READ_API_ENABLED !== "true" && env.DEVSTUDIO_PROJECT_READ_API_ENABLED !== "true" && env.DEVSTUDIO_API_ENABLED !== "true") || !env.DB || !env.API_RATE_LIMITER) {
    console.error("[DevStudio projects diagnostic]", JSON.stringify({
      stage: "configuration_guard",
      projectReadApiEnabled: env.DEVSTUDIO_PROJECT_READ_API_ENABLED === "true",
      databaseBound: Boolean(env.DB),
      rateLimiterBound: Boolean(env.API_RATE_LIMITER)
    }));
    return unavailable();
  }
  let failureStage = "rate_limit";
  try {
    const ip = request.headers.get("cf-connecting-ip");
    if (!ip || ip.length > 64) return unavailable();
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "projects:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "projects:ip:" + ip })
    ]);
    if (!uidLimit?.success || !ipLimit?.success) {
      if (uidLimit?.success === false || ipLimit?.success === false)
        return json({ error: "rate_limited" }, 429, { "retry-after": "60" });
      return unavailable();
    }
    failureStage = "database_query";
    const result = await env.DB.prepare(
      `SELECT p.project_id, p.slug, p.display_name, p.status, m.role
       FROM projects p
       INNER JOIN project_memberships m ON m.project_id = p.project_id
       WHERE m.user_id = ? AND p.status = 'active'
       ORDER BY p.display_name
       LIMIT 100`
    ).bind(session.uid).all();
    if (!result || !Array.isArray(result.results)) return unavailable();
    return json({ projects: result.results.map(row => ({
      project_id: row.project_id,
      slug: row.slug,
      display_name: row.display_name,
      role: row.role
    })) });
  } catch (error) {
    console.error("[DevStudio projects diagnostic]", JSON.stringify({
      stage: failureStage,
      errorName: typeof error?.name === "string" ? error.name.slice(0, 40) : "Error",
      errorCode: typeof error?.message === "string" && /^[a-zA-Z0-9_:-]{1,100}$/.test(error.message)
        ? error.message : "unclassified_error"
    }));
    return unavailable();
  }
}


async function listProjectRevisions(request, session, env, slug) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) return json({ error: "invalid_project" }, 400);
  if ((env.DEVSTUDIO_WORKSPACE_READ_API_ENABLED !== "true" && env.DEVSTUDIO_PROJECT_READ_API_ENABLED !== "true" && env.DEVSTUDIO_API_ENABLED !== "true") || !env.DB || !env.API_RATE_LIMITER) return unavailable();
  try {
    const ip = request.headers.get("cf-connecting-ip");
    if (!ip || ip.length > 64) return unavailable();
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "project-revisions:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "project-revisions:ip:" + ip })
    ]);
    if (!uidLimit?.success || !ipLimit?.success) {
      if (uidLimit?.success === false || ipLimit?.success === false)
        return json({ error: "rate_limited" }, 429, { "retry-after": "60" });
      return unavailable();
    }
    // Membership is part of the query: an unknown project and a project the
    // caller cannot access both return an empty list without revealing existence.
    const result = await env.DB.prepare(
      `SELECT r.revision_id, r.source_sha256, r.manifest_sha256, r.created_at,
              CASE WHEN v.verification_id IS NULL THEN 0 ELSE 1 END AS verified,
              v.verified_at,
              CASE WHEN s.registration_id IS NULL AND d.delta_id IS NULL THEN 0 ELSE 1 END AS source_validated,
              CASE WHEN EXISTS (
                SELECT 1 FROM android_dependency_capsules c
                WHERE c.project_id=r.project_id AND c.revision_id=r.revision_id
                  AND c.status='verified' AND c.readback_verified_at IS NOT NULL
                  AND c.source_sha256=r.source_sha256 AND c.manifest_sha256=r.manifest_sha256
              ) THEN 1 ELSE 0 END AS android_capsule_verified,
              CASE WHEN EXISTS (
                SELECT 1 FROM android_sandbox_image_attestations i
                WHERE i.project_id=p.project_id AND i.status='verified'
                  AND i.image_digest='sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea'
                  AND i.repository_id='1488826638' AND i.owner_id='352497178'
                  AND i.workflow_ref='refs/heads/main' AND i.environment='staging'
                  AND i.platform='linux/amd64' AND i.jdk_major=21
                  AND i.android_platform=36 AND i.build_tools_version='36.0.0'
              ) THEN 1 ELSE 0 END AS android_sandbox_image_verified,
              CASE WHEN d.delta_id IS NOT NULL THEN 'approved_patch_delta' ELSE s.validation_level END AS validation_level,
              COALESCE(d.created_at,s.registered_at) AS registered_at
       FROM projects p
       INNER JOIN project_memberships m ON m.project_id = p.project_id
       INNER JOIN revisions r ON r.project_id = p.project_id
       LEFT JOIN revision_verifications v
         ON v.project_id = r.project_id AND v.revision_id = r.revision_id
        AND v.source_sha256 = r.source_sha256 AND v.manifest_sha256 = r.manifest_sha256
       LEFT JOIN source_vault_registrations s
         ON s.project_id = r.project_id AND s.revision_id = r.revision_id
        AND s.archive_sha256 = r.source_sha256 AND s.manifest_sha256 = r.manifest_sha256
       LEFT JOIN source_revision_deltas d
         ON d.project_id = r.project_id AND d.revision_id = r.revision_id
        AND d.patch_sha256 = r.source_sha256 AND d.manifest_sha256 = r.manifest_sha256
       WHERE p.slug = ? AND m.user_id = ? AND p.status = 'active'
       ORDER BY r.created_at DESC, r.rowid DESC
       LIMIT 50`
    ).bind(slug, session.uid).all();
    if (!result || !Array.isArray(result.results)) return unavailable();
    return json({ revisions: result.results.map(row => ({
      revision_id: row.revision_id,
      source_sha256: row.source_sha256,
      manifest_sha256: row.manifest_sha256,
      verified: row.verified === 1,
      verified_at: row.verified_at || null,
      source_validated: row.source_validated === 1,
      android_capsule_verified: row.android_capsule_verified === 1,
      android_sandbox_image_verified: row.android_sandbox_image_verified === 1,
      source_validation_level: row.validation_level || null,
      source_registered_at: row.registered_at || null,
      created_at: row.created_at
    })) });
  } catch {
    return unavailable();
  }
}


async function listProjectJobs(request, session, env, slug) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) return json({ error: "invalid_project" }, 400);
  if ((env.DEVSTUDIO_WORKSPACE_READ_API_ENABLED !== "true" && env.DEVSTUDIO_PROJECT_READ_API_ENABLED !== "true" && env.DEVSTUDIO_API_ENABLED !== "true") || !env.DB || !env.API_RATE_LIMITER) return unavailable();
  try {
    const ip = request.headers.get("cf-connecting-ip");
    if (!ip || ip.length > 64) return unavailable();
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "project-jobs:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "project-jobs:ip:" + ip })
    ]);
    if (!uidLimit?.success || !ipLimit?.success) {
      if (uidLimit?.success === false || ipLimit?.success === false)
        return json({ error: "rate_limited" }, 429, { "retry-after": "60" });
      return unavailable();
    }
    // Membership is checked in SQL; unauthorized and unknown projects are indistinguishable.
    const result = await env.DB.prepare(
      `SELECT j.job_id, j.revision_id, j.target, j.status, j.created_at, j.finished_at,
              j.artifact_sha256, j.artifact_object_key,
              e.name AS environment
       FROM projects p
       INNER JOIN project_memberships m ON m.project_id = p.project_id
       INNER JOIN jobs j ON j.project_id = p.project_id
       INNER JOIN environments e ON e.project_id = j.project_id AND e.environment_id = j.environment_id
       WHERE p.slug = ? AND m.user_id = ? AND p.status = 'active'
       ORDER BY j.created_at DESC, j.job_id DESC
       LIMIT 50`
    ).bind(slug, session.uid).all();
    if (!result || !Array.isArray(result.results)) return unavailable();
    return json({ jobs: result.results.map(row => ({
      job_id: row.job_id,
      revision_id: row.revision_id,
      target: row.target,
      status: row.status,
      environment: row.environment,
      created_at: row.created_at,
      finished_at: row.finished_at,
      artifact_available: row.status === "succeeded" && !!row.artifact_object_key && !!row.artifact_sha256,
      artifact_sha256: row.artifact_sha256 || null
    })) });
  } catch {
    return unavailable();
  }
}


async function createProjectJob(request, session, env, config, slug) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) return json({ error: "invalid_project" }, 400);
  if (!sameOrigin(request, config.origin) || request.headers.get("x-csrf-token") !== session.csrf)
    return forbidden();
  if (!["operator", "admin"].includes(session.role)) return forbidden();
  // Build Center has its own narrow feature flag; never require or enable the
  // global private API switch just to admit audited B2-native staging requests.
  if (env.DEVSTUDIO_BUILD_CENTER_ENABLED !== "true" || !env.DB || !env.API_RATE_LIMITER ||
      typeof env.DB.batch !== "function") return unavailable();
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json"))
    return json({ error: "invalid_content_type" }, 415);
  const bounded = await readBoundedText(request, 2048);
  if (!bounded.ok) {
    if (bounded.reason === "too_large") return json({ error: "request_too_large" }, 413);
    return json({ error: "invalid_request" }, 400);
  }
  let body;
  try { body = JSON.parse(bounded.text); } catch { return json({ error: "invalid_request" }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).sort().join(",") !== "environment,revision_id,target" ||
      typeof body.revision_id !== "string" || !body.revision_id ||
      body.revision_id.length > 128 ||
      typeof body.target !== "string" || typeof body.environment !== "string")
    return json({ error: "invalid_build_request" }, 400);
  if (!["website","android-group"].includes(body.target) || body.environment !== "staging")
    return json({ error: "build_target_not_available" }, 409);
  try {
    const ip = request.headers.get("cf-connecting-ip");
    if (!ip || ip.length > 64) return unavailable();
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "build-request:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "build-request:ip:" + ip })
    ]);
    if (!uidLimit?.success || !ipLimit?.success) {
      if (uidLimit?.success === false || ipLimit?.success === false)
        return json({ error: "rate_limited" }, 429, { "retry-after": "60" });
      return unavailable();
    }
    // Prefer the current B2 source-of-truth path. Legacy Source Intake remains
    // available only for revisions that have no B2-native registration.
    const b2Registration = await env.DB.prepare(
      `SELECT s.registration_id,s.project_id,r.revision_id,r.source_sha256,r.manifest_sha256
       FROM projects p
       INNER JOIN project_memberships m
         ON m.project_id=p.project_id AND m.user_id=? AND m.role IN ('operator','admin')
       INNER JOIN revisions r ON r.project_id=p.project_id AND r.revision_id=?
       INNER JOIN source_vault_registrations s
         ON s.project_id=r.project_id AND s.revision_id=r.revision_id
       INNER JOIN revision_verifications v
         ON v.project_id=r.project_id AND v.revision_id=r.revision_id
        AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256
       WHERE p.slug=? AND p.status='active'
         AND s.validation_level='archive_safety_required_paths'
         AND s.archive_sha256=r.source_sha256 AND s.manifest_sha256=r.manifest_sha256
         AND r.source_object_key=s.container_object_key AND r.manifest_object_key=s.manifest_object_key
       LIMIT 1`
    ).bind(session.uid,body.revision_id,slug).first();
    if (b2Registration?.registration_id) {
      const target=body.target;
      const isWebsiteB2=slug==="asettrack-website" && target==="website";
      const isAndroidB2=slug==="asettrack-android" && target==="android-group";
      if (!isWebsiteB2 && !isAndroidB2)
        return json({ error: "b2_staging_target_project_mismatch" }, 409);
      if (isAndroidB2) {
        const prerequisites=await env.DB.prepare(
          "SELECT c.capsule_id,c.capsule_sha256,i.attestation_id "+
          "FROM android_dependency_capsules c "+
          "INNER JOIN android_sandbox_image_attestations i ON i.project_id=c.project_id "+
          "AND i.status='verified' AND i.image_digest='sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea' "+
          "AND i.platform='linux/amd64' AND i.jdk_major=21 AND i.android_platform=36 "+
          "AND i.build_tools_version='36.0.0' AND i.repository_id='1488826638' "+
          "AND i.owner_id='352497178' AND i.workflow_ref='refs/heads/main' AND i.environment='staging' "+
          "WHERE c.project_id=? AND c.revision_id=? AND c.status='verified' "+
          "AND c.readback_verified_at IS NOT NULL AND c.source_sha256=? AND c.manifest_sha256=? "+
          "ORDER BY c.readback_verified_at DESC LIMIT 1"
        ).bind(b2Registration.project_id,b2Registration.revision_id,
          b2Registration.source_sha256,b2Registration.manifest_sha256).first();
        if (!prerequisites?.capsule_id || !prerequisites?.attestation_id)
          return json({ error: "android_staging_prerequisites_not_verified" }, 409);
      }
      // Never queue a B2-native job unless the matching runner and private
      // artifact read-back path are explicitly enabled on the Worker.
      if (env.B2_REVISION_RUNNER_ENABLED!=="true" ||
          env.SOURCE_REVISION_ACCESS_TICKETS_READY!=="true" ||
          env.SOURCE_VAULT_DECRYPT_CHECK_ENABLED!=="true" ||
          env.B2_ARTIFACT_UPLOAD_ENABLED!=="true" ||
          !env.B2_ARTIFACT_APPLICATION_KEY_ID || !env.B2_ARTIFACT_APPLICATION_KEY ||
          !env.B2_ARTIFACT_EXPECTED_BUCKET_ID || !env.B2_ARTIFACT_EXPECTED_BUCKET_NAME)
        return unavailable();
      const jobId=crypto.randomUUID();
      const androidPrerequisiteJoin=isAndroidB2
        ? "INNER JOIN (SELECT DISTINCT project_id,revision_id,source_sha256,manifest_sha256 "+
          "FROM android_dependency_capsules WHERE status='verified' AND readback_verified_at IS NOT NULL) c "+
          "ON c.project_id=r.project_id AND c.revision_id=r.revision_id "+
          "AND c.source_sha256=r.source_sha256 AND c.manifest_sha256=r.manifest_sha256 "+
          "INNER JOIN (SELECT DISTINCT project_id FROM android_sandbox_image_attestations "+
          "WHERE status='verified' AND image_digest='sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea' "+
          "AND repository_id='1488826638' AND owner_id='352497178' "+
          "AND workflow_ref='refs/heads/main' AND environment='staging' "+
          "AND platform='linux/amd64' AND jdk_major=21 AND android_platform=36 "+
          "AND build_tools_version='36.0.0') i ON i.project_id=p.project_id "
        : "";
      const insertJob=env.DB.prepare(
        `INSERT INTO jobs (job_id,project_id,revision_id,environment_id,target,status,requested_by)
         SELECT ?,p.project_id,r.revision_id,e.environment_id,?,'queued',?
         FROM projects p
         INNER JOIN project_memberships m ON m.project_id=p.project_id AND m.user_id=?
         INNER JOIN revisions r ON r.project_id=p.project_id AND r.revision_id=?
         INNER JOIN source_vault_registrations s
           ON s.project_id=r.project_id AND s.revision_id=r.revision_id AND s.registration_id=?
         INNER JOIN revision_verifications v
           ON v.project_id=r.project_id AND v.revision_id=r.revision_id
          AND v.source_sha256=r.source_sha256 AND v.manifest_sha256=r.manifest_sha256
         INNER JOIN environments e
           ON e.project_id=p.project_id AND e.name='staging' AND e.approval_required=1
         ${androidPrerequisiteJoin}
         WHERE p.slug=? AND p.status='active' AND m.role IN ('operator','admin')
           AND s.validation_level='archive_safety_required_paths'
           AND s.archive_sha256=r.source_sha256 AND s.manifest_sha256=r.manifest_sha256
           AND r.source_object_key=s.container_object_key AND r.manifest_object_key=s.manifest_object_key`
      ).bind(jobId,target,session.uid,session.uid,body.revision_id,b2Registration.registration_id,slug);
      const auditAction=isAndroidB2?"build.b2_android_staging.requested":"build.b2_website_staging.requested";
      const audit=env.DB.prepare(
        `INSERT INTO audit_events (event_id,project_id,actor_id,action,resource_type,resource_id,details_json)
         SELECT ?,j.project_id,?,?,'job',j.job_id,?
         FROM jobs j WHERE j.job_id=? AND j.requested_by=?`
      ).bind(crypto.randomUUID(),session.uid,auditAction,JSON.stringify({
        target,environment:"staging",revision_id:body.revision_id,
        source:"b2",registration_id:b2Registration.registration_id,
        source_sha256:b2Registration.source_sha256,manifest_sha256:b2Registration.manifest_sha256
      }),jobId,session.uid);
      const results=await env.DB.batch([insertJob,audit]);
      if (!Array.isArray(results) || results.length!==2 || results.some(result=>result?.success===false))
        return json({error:"verified_b2_revision_or_staging_environment_not_found"},409);
      const persisted=await env.DB.prepare(
        "SELECT job_id,revision_id,target,status FROM jobs "+
        "WHERE job_id=? AND requested_by=? AND target=? AND status='queued'"
      ).bind(jobId,session.uid,target).first();
      const auditPersisted=await env.DB.prepare(
        "SELECT event_id FROM audit_events WHERE resource_id=? AND action=?"
      ).bind(jobId,auditAction).first();
      if (!persisted || persisted.job_id!==jobId || persisted.revision_id!==body.revision_id ||
          persisted.target!==target || persisted.status!=="queued" || !auditPersisted?.event_id)
        return json({error:"verified_b2_job_persistence_failed"},503);
      return json({job:{job_id:jobId,revision_id:body.revision_id,target,
        environment:"staging",status:"queued"},source:"b2",
        dispatch:"queued_for_runner_poll",
        workflow:isAndroidB2?"devstudio-b2-android-staging.yml":"devstudio-b2-website-staging.yml"},202);
    }

    if (slug==="asettrack-android" || body.target!=="website")
      return json({error:"android_b2_source_registration_required"},409);

    const claim = await env.DB.prepare(
      `SELECT c.claim_id
       FROM projects p
       INNER JOIN project_memberships m
         ON m.project_id = p.project_id AND m.user_id = ? AND m.role IN ('operator','admin')
       INNER JOIN revisions r ON r.project_id = p.project_id AND r.revision_id = ?
       INNER JOIN revision_verifications v
         ON v.project_id = r.project_id AND v.revision_id = r.revision_id
        AND v.source_sha256 = r.source_sha256 AND v.manifest_sha256 = r.manifest_sha256
       INNER JOIN source_intake_claims c
         ON c.project_id = r.project_id AND c.revision_id = r.revision_id
        AND c.target = 'website' AND c.source_sha256 = r.source_sha256
        AND c.manifest_sha256 = r.manifest_sha256
        AND c.storage_status IN ('stored','accounted')
        AND c.source_readback_verified_at IS NOT NULL
        AND c.manifest_readback_verified_at IS NOT NULL
        AND c.verification_id = v.verification_id
       WHERE p.slug = ? AND p.status = 'active' LIMIT 1`
    ).bind(session.uid, body.revision_id, slug).first();
    if (!claim?.claim_id) return json({ error: "verified_b2_source_claim_required" }, 409);

    const jobId = crypto.randomUUID();
    const insertJob = env.DB.prepare(
      `INSERT INTO jobs (job_id, project_id, revision_id, environment_id, target, status, requested_by)
       SELECT ?, p.project_id, r.revision_id, e.environment_id, 'website', 'queued', ?
       FROM projects p
       INNER JOIN project_memberships m ON m.project_id = p.project_id AND m.user_id = ?
       INNER JOIN revisions r ON r.project_id = p.project_id AND r.revision_id = ?
       INNER JOIN revision_verifications v
         ON v.project_id = r.project_id AND v.revision_id = r.revision_id
        AND v.source_sha256 = r.source_sha256 AND v.manifest_sha256 = r.manifest_sha256
       INNER JOIN source_intake_claims c
         ON c.project_id = r.project_id AND c.revision_id = r.revision_id
        AND c.claim_id = ? AND c.target = 'website'
        AND c.source_sha256 = r.source_sha256 AND c.manifest_sha256 = r.manifest_sha256
        AND c.storage_status IN ('stored','accounted')
        AND c.source_readback_verified_at IS NOT NULL
        AND c.manifest_readback_verified_at IS NOT NULL
        AND c.verification_id = v.verification_id
       INNER JOIN environments e ON e.project_id = p.project_id AND e.name = 'staging'
       WHERE p.slug = ? AND p.status = 'active' AND m.role IN ('operator','admin')`
    ).bind(jobId, session.uid, session.uid, body.revision_id, claim.claim_id, slug);
    const audit = env.DB.prepare(
      `INSERT INTO audit_events (event_id, project_id, actor_id, action, resource_type, resource_id, details_json)
       SELECT ?, j.project_id, ?, 'build.requested', 'job', j.job_id, ?
       FROM jobs j WHERE j.job_id = ? AND j.requested_by = ?`
    ).bind(crypto.randomUUID(), session.uid,
      JSON.stringify({ target: "website", environment: "staging", revision_id: body.revision_id, claim_id: claim.claim_id }),
      jobId, session.uid);
    const results = await env.DB.batch([insertJob, audit]);
    const inserted = Number(results?.[0]?.meta?.changes ?? 0);
    const audited = Number(results?.[1]?.meta?.changes ?? 0);
    if (inserted !== 1 || audited !== 1) return json({ error: "project_revision_not_found" }, 404);
    return json({ job: { job_id: jobId, revision_id: body.revision_id, target: "website",
      environment: "staging", status: "queued" }, claim_id: claim.claim_id,
      dispatch: "manual_workflow_dispatch_required", workflow: "devstudio-staging.yml" }, 202);
  } catch {
    return unavailable();
  }
}


async function getSecurityPosture(request, session, env) {
  if (!env.API_RATE_LIMITER) return unavailable();
  try {
    const ip = request.headers.get("cf-connecting-ip");
    if (!ip || ip.length > 64) return unavailable();
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "security-status:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "security-status:ip:" + ip })
    ]);
    if (!uidLimit?.success || !ipLimit?.success) {
      if (uidLimit?.success === false || ipLimit?.success === false)
        return json({ error: "rate_limited" }, 429, { "retry-after": "60" });
      return unavailable();
    }
    // Live provider check uses the existing owner-managed key. The adapter validates
    // one bucket + exact prefix and exposes list/read/write only; deleteFiles, if
    // present on the credential, is never surfaced or invoked by this application.
    let vaultStatus = "not_connected";
    if (env.B2_SOURCE_APPLICATION_KEY_ID && env.B2_SOURCE_APPLICATION_KEY &&
        env.B2_SOURCE_EXPECTED_BUCKET_ID && env.B2_SOURCE_EXPECTED_BUCKET_NAME) {
      try {
        const vault = await createB2PrivateSourceVault({
          applicationKeyId: env.B2_SOURCE_APPLICATION_KEY_ID,
          applicationKey: env.B2_SOURCE_APPLICATION_KEY,
          expectedBucketId: env.B2_SOURCE_EXPECTED_BUCKET_ID,
          expectedBucketName: env.B2_SOURCE_EXPECTED_BUCKET_NAME
        });
        const probe = await vault.probe();
        vaultStatus = probe.connected === true && probe.prefixScoped === true ? "connected" : "unavailable";
      } catch {
        // Never return provider diagnostics, credentials, bucket IDs, or object names.
        vaultStatus = "unavailable";
      }
    }
    // Distinguish the legacy intake/storage credential from the dedicated inspector.
    // Presence is only a coarse readiness signal; the inspector independently validates
    // the B2 key's exact read-only capabilities, bucket, and prefix on every request.
    const inspectorInputsPresent = env.SOURCE_VAULT_INSPECTION_ENABLED === "true" &&
      Boolean(env.B2_SOURCE_INSPECTION_APPLICATION_KEY_ID) &&
      Boolean(env.B2_SOURCE_INSPECTION_APPLICATION_KEY) &&
      Boolean(env.B2_SOURCE_EXPECTED_BUCKET_ID) &&
      Boolean(env.B2_SOURCE_EXPECTED_BUCKET_NAME) &&
      typeof env.API_RATE_LIMITER?.limit === "function";
    // Report only coarse configuration readiness. Never return secret values,
    // key IDs, bucket IDs, or object names; presence does not prove credentials work.
    const artifactBucketConfigured = Boolean(env.B2_ARTIFACT_EXPECTED_BUCKET_ID &&
      env.B2_ARTIFACT_EXPECTED_BUCKET_NAME);
    const artifactWriterConfigured = Boolean(env.B2_ARTIFACT_APPLICATION_KEY_ID &&
      env.B2_ARTIFACT_APPLICATION_KEY);
    // The same exact-prefix key can perform upload plus read-back when it has
    // writeFiles, listFiles and readFiles; a separate reader remains optional.
    const artifactReaderConfigured = artifactWriterConfigured;
    const artifactUploadConfigured = env.DEVSTUDIO_BUILD_CENTER_ENABLED === "true" &&
      env.B2_ARTIFACT_UPLOAD_ENABLED === "true" && artifactBucketConfigured &&
      artifactWriterConfigured && typeof env.API_RATE_LIMITER?.limit === "function";
    const artifactDownloadConfigured = env.DEVSTUDIO_BUILD_CENTER_ENABLED === "true" &&
      artifactBucketConfigured && artifactReaderConfigured &&
      typeof env.API_RATE_LIMITER?.limit === "function";
    const websiteRunnerConfigured = env.B2_REVISION_RUNNER_ENABLED === "true" &&
      env.SOURCE_REVISION_ACCESS_TICKETS_READY === "true" &&
      env.SOURCE_VAULT_DECRYPT_CHECK_ENABLED === "true" &&
      artifactUploadConfigured;
    // Never expose environment values, secret presence details, account IDs, object keys,
    // or provider diagnostics.
    return json({ checks: [
      { id: "session", status: "authenticated" },
      { id: "firebase_auth", status: "configured" },
      { id: "api_feature_flag", status: env.DEVSTUDIO_API_ENABLED === "true" ? "enabled" : "disabled" },
      { id: "metadata_database", status: env.DB ? "configured" : "not_configured" },
      { id: "rate_limiter", status: "configured" },
      { id: "private_source_vault", status: vaultStatus === "connected" ? "connected_legacy_key" : vaultStatus },
      { id: "source_vault_inspector", status: inspectorInputsPresent ? "configured_unverified" : "disabled" },
      { id: "build_center", status: env.DEVSTUDIO_BUILD_CENTER_ENABLED === "true" ? "enabled" : "disabled" },
      { id: "artifact_bucket", status: artifactBucketConfigured ? "configured_unverified" : "not_configured" },
      { id: "artifact_upload", status: artifactUploadConfigured ? "configured_unverified" : "not_configured" },
      { id: "artifact_download", status: artifactDownloadConfigured ? "configured_unverified" : "not_configured" },
      { id: "website_staging_runner", status: websiteRunnerConfigured ? "configured_unverified" : "not_configured" },
      { id: "runner_verifier", status: "not_connected" },
      { id: "storage_cost_controls", status: "owner_confirmation_required" },
      { id: "free_tier_confirmation", status: "owner_confirmation_required" },
      { id: "production", status: "locked" }
    ] });
  } catch {
    return unavailable();
  }
}


async function listProjectReleaseCandidates(request, session, env, slug) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) return json({ error: "invalid_project" }, 400);
  if ((env.DEVSTUDIO_WORKSPACE_READ_API_ENABLED !== "true" && env.DEVSTUDIO_PROJECT_READ_API_ENABLED !== "true" && env.DEVSTUDIO_API_ENABLED !== "true") || !env.DB || !env.API_RATE_LIMITER) return unavailable();
  try {
    const ip = request.headers.get("cf-connecting-ip");
    if (!ip || ip.length > 64) return unavailable();
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "release-candidates:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "release-candidates:ip:" + ip })
    ]);
    if (!uidLimit?.success || !ipLimit?.success) {
      if (uidLimit?.success === false || ipLimit?.success === false)
        return json({ error: "rate_limited" }, 429, { "retry-after": "60" });
      return unavailable();
    }
    // A candidate must be a successful staging job with a recorded artifact
    // hash and a matching immutable revision attestation. Never expose object keys.
    const result = await env.DB.prepare(
      "SELECT j.job_id, j.revision_id, j.target, j.artifact_sha256, j.finished_at, " +
      "r.source_sha256, r.manifest_sha256, v.verified_at " +
      "FROM projects p " +
      "INNER JOIN project_memberships m ON m.project_id = p.project_id " +
      "INNER JOIN jobs j ON j.project_id = p.project_id " +
      "INNER JOIN environments e ON e.project_id = j.project_id AND e.environment_id = j.environment_id " +
      "INNER JOIN revisions r ON r.project_id = j.project_id AND r.revision_id = j.revision_id " +
      "INNER JOIN revision_verifications v ON v.project_id = r.project_id AND v.revision_id = r.revision_id " +
      "AND v.source_sha256 = r.source_sha256 AND v.manifest_sha256 = r.manifest_sha256 " +
      "WHERE p.slug = ? AND m.user_id = ? AND p.status = 'active' " +
      "AND e.name = 'staging' AND j.status = 'succeeded' AND j.artifact_sha256 IS NOT NULL " +
      "ORDER BY j.finished_at DESC, j.job_id DESC LIMIT 50"
    ).bind(slug, session.uid).all();
    if (!result || !Array.isArray(result.results)) return unavailable();
    return json({ candidates: result.results.map(row => ({
      job_id: row.job_id,
      revision_id: row.revision_id,
      target: row.target,
      environment: "staging",
      status: "verified_staging_candidate",
      source_sha256: row.source_sha256,
      manifest_sha256: row.manifest_sha256,
      artifact_sha256: row.artifact_sha256,
      verified_at: row.verified_at,
      finished_at: row.finished_at,
      publication: "locked_pending_separate_approval"
    })) });
  } catch {
    return unavailable();
  }
}


async function listProjectCodeChanges(request, session, env, slug) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) return json({ error: "invalid_project" }, 400);
  if ((env.DEVSTUDIO_WORKSPACE_READ_API_ENABLED !== "true" && env.DEVSTUDIO_PROJECT_READ_API_ENABLED !== "true" && env.DEVSTUDIO_API_ENABLED !== "true") || !env.DB || !env.API_RATE_LIMITER) return unavailable();
  try {
    const ip = request.headers.get("cf-connecting-ip");
    if (!ip || ip.length > 64) return unavailable();
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "code-changes:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "code-changes:ip:" + ip })
    ]);
    if (!uidLimit?.success || !ipLimit?.success) {
      if (uidLimit?.success === false || ipLimit?.success === false)
        return json({ error: "rate_limited" }, 429, { "retry-after": "60" });
      return unavailable();
    }
    // Metadata only: never return patch contents, object keys, reviewer comments, or file paths.
    const result = await env.DB.prepare(
      "SELECT p.slug AS project_slug, p.display_name AS project_name, c.change_id, c.base_revision_id, c.patch_sha256, c.diff_sha256, " +
      "c.status, c.requested_by, c.reviewed_by, c.created_at, c.submitted_at, c.reviewed_at, " +
      "d.revision_id AS applied_revision_id " +
      "FROM projects p INNER JOIN project_memberships m ON m.project_id = p.project_id " +
      "INNER JOIN code_change_requests c ON c.project_id = p.project_id " +
      "LEFT JOIN source_revision_deltas d ON d.change_id = c.change_id " +
      "WHERE p.slug = ? AND m.user_id = ? AND p.status = 'active' " +
      "ORDER BY c.created_at DESC, c.change_id DESC LIMIT 50"
    ).bind(slug, session.uid).all();
    if (!result || !Array.isArray(result.results)) return unavailable();
    return json({ changes: result.results.map(row => ({
      project_slug: row.project_slug, project_name: row.project_name,
      change_id: row.change_id, base_revision_id: row.base_revision_id,
      patch_sha256: row.patch_sha256, diff_sha256: row.diff_sha256, status: row.status,
      requested_by: row.requested_by, reviewed_by: row.reviewed_by || null,
      created_at: row.created_at, submitted_at: row.submitted_at || null,
      reviewed_at: row.reviewed_at || null,
      applied_revision_id: row.applied_revision_id || null
    })) });
  } catch { return unavailable(); }
}
async function listProjectAuditEvents(request, session, env, slug) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) return json({ error: "invalid_project" }, 400);
  let cursor = null;
  const encodedCursor = new URL(request.url).searchParams.get("cursor");
  if (encodedCursor !== null) {
    if (!encodedCursor || encodedCursor.length > 512) return json({ error: "invalid_cursor" }, 400);
    try {
      const value = decodeJsonPart(encodedCursor);
      if (!value || typeof value !== "object" || Array.isArray(value) ||
          Object.keys(value).sort().join(",") !== "created_at,event_id" ||
          typeof value.created_at !== "string" || value.created_at.length > 40 ||
          !Number.isFinite(Date.parse(value.created_at)) ||
          typeof value.event_id !== "string" || !value.event_id || value.event_id.length > 128)
        return json({ error: "invalid_cursor" }, 400);
      cursor = value;
    } catch {
      return json({ error: "invalid_cursor" }, 400);
    }
  }
  if ((env.DEVSTUDIO_WORKSPACE_READ_API_ENABLED !== "true" && env.DEVSTUDIO_PROJECT_READ_API_ENABLED !== "true" && env.DEVSTUDIO_API_ENABLED !== "true") || !env.DB || !env.API_RATE_LIMITER) return unavailable();
  try {
    const ip = request.headers.get("cf-connecting-ip");
    if (!ip || ip.length > 64) return unavailable();
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "project-audit:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "project-audit:ip:" + ip })
    ]);
    if (!uidLimit?.success || !ipLimit?.success) {
      if (uidLimit?.success === false || ipLimit?.success === false)
        return json({ error: "rate_limited" }, 429, { "retry-after": "60" });
      return unavailable();
    }
    // Membership is part of the query; hidden and unknown projects are indistinguishable.
    // details_json is intentionally excluded because it may contain secrets or personal data.
    const result = await env.DB.prepare(
      "SELECT a.event_id, a.actor_id, a.action, a.resource_type, a.resource_id, a.created_at\n" +
      "FROM projects p\n" +
      "INNER JOIN project_memberships m ON m.project_id = p.project_id\n" +
      "INNER JOIN audit_events a ON a.project_id = p.project_id\n" +
      "WHERE p.slug = ? AND m.user_id = ? AND p.status = 'active'\n" +
      "AND (? IS NULL OR a.created_at < ? OR (a.created_at = ? AND a.event_id < ?))\n" +
      "ORDER BY a.created_at DESC, a.event_id DESC\n" +
      "LIMIT 51"
    ).bind(slug, session.uid, cursor?.created_at ?? null, cursor?.created_at ?? null,
      cursor?.created_at ?? null, cursor?.event_id ?? null).all();
    if (!result || !Array.isArray(result.results)) return unavailable();
    const rows = result.results;
    const hasMore = rows.length > 50;
    const events = rows.slice(0, 50).map(row => ({
      event_id: row.event_id,
      actor_id: row.actor_id,
      action: row.action,
      resource_type: row.resource_type,
      resource_id: row.resource_id,
      created_at: row.created_at
    }));
    const last = events[events.length - 1];
    const nextCursor = hasMore && last
      ? base64url(encoder.encode(JSON.stringify({ created_at: last.created_at, event_id: last.event_id })))
      : null;
    return json({ events, next_cursor: nextCursor });
  } catch {
    return unavailable();
  }
}


export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const config = getConfig(env);
    if (request.method === "GET" && url.pathname === "/health")
      return json({ service: "palapa-devstudio-api", status: "locked" });
    if (!config || url.origin !== config.origin || !env.ASSETS) return unavailable();
    if (url.pathname === "/mcp") return handleReadonlyMcpRequest({ request, env });
    if (request.method === "GET" && url.pathname === "/login") return handleLogin(request, env, config);
    if (request.method === "POST" && url.pathname === "/session") {
      try { return await createSession(request, config, env); } catch { return unavailable(); }
    }
    const ownerAuthMatch = url.pathname.match(/^\/auth\/(login|resend-verification|password-reset|change-email)$/);
    if (request.method === "POST" && ownerAuthMatch) {
      try { return await handleOwnerAuthRequest({ request, env, config, action: ownerAuthMatch[1], createSession }); }
      catch { return unavailable(); }
    }
    if (url.pathname === "/logout") {
      if (request.method !== "POST") return forbidden();
      const session = await verifyAuthorizedSession(request, config, env);
      return handleLogout(request, config, session);
    }
    if (url.pathname === "/internal/vault/reconcile")
      return handleVaultReconciliationRequest({ request, env });
    if (url.pathname === "/internal/b2-revision-runner/reconcile-stale-build" ||
        url.pathname === "/internal/b2-revision-runner/next-job" ||
        url.pathname === "/internal/b2-revision-runner/android-sandbox-image-attestations" ||
        url.pathname === "/internal/b2-revision-runner/android-next-job" ||
        url.pathname === "/internal/b2-revision-runner/android-build-tickets" ||
        url.pathname === "/internal/b2-revision-runner/android-build-source-bundle" ||
        url.pathname === "/internal/b2-revision-runner/android-job-failure" ||
        url.pathname === "/internal/b2-revision-runner/android-capsule-download" ||
        url.pathname === "/internal/b2-revision-runner/android-capsule-sessions" ||
        url.pathname === "/internal/b2-revision-runner/android-capsule-parts" ||
        url.pathname === "/internal/b2-revision-runner/android-capsule-readback" ||
        url.pathname === "/internal/b2-revision-runner/android-capsule-finalize" ||
        url.pathname === "/internal/b2-revision-runner/result-tickets" ||
        url.pathname === "/internal/b2-revision-runner/android-result-tickets" ||
        url.pathname === "/internal/b2-revision-runner/artifact-upload" ||
        url.pathname === "/internal/b2-revision-runner/artifact-receipt" ||
        url.pathname === "/internal/b2-revision-runner/android-artifact-receipt" ||
        url.pathname === "/internal/b2-revision-runner/android-artifact-sessions" ||
        url.pathname === "/internal/b2-revision-runner/android-artifact-parts" ||
        url.pathname === "/internal/b2-revision-runner/android-artifact-finalize" ||
        url.pathname === "/internal/b2-revision-runner/job-failure" ||
        url.pathname === "/internal/b2-revision-runner/build-source-bundle" ||
        url.pathname === "/internal/b2-revision-runner/build-tickets" ||
        url.pathname === "/internal/b2-revision-runner/android-source-candidate" ||
        url.pathname === "/internal/b2-revision-runner/android-dependency-preflight-ticket" ||
        url.pathname === "/internal/b2-revision-runner/tickets" ||
        url.pathname === "/internal/b2-revision-runner/source-bundle" ||
        url.pathname === "/internal/b2-revision-runner/verification-report")
      return handleB2RevisionRunnerRequest({ request, env });
    if (url.pathname === "/internal/runner/tickets")
      return handleRunnerTicketRequest({ request, env });
    if (url.pathname === "/internal/runner/source-bundle")
      return handleRunnerSourceBundleRequest({ request, env });
    if (url.pathname === "/internal/runner/verification-report")
      return handleRunnerVerificationReport({ request, env });
    if (url.pathname === "/internal/runner/artifact-upload")
      return handleRunnerArtifactUpload({ request, env });
    if (url.pathname === "/internal/runner/job-failure")
      return handleRunnerJobFailure({ request, env });
    if (url.pathname === "/api/v1/ai/chat") {
      if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405, { allow: "POST" });
      const aiSession = await verifyAuthorizedSession(request, config, env);
      if (!aiSession) return unauthorized();
      return handleAiChat(request, aiSession, env, config.origin);
    }
    const session = await verifyAuthorizedSession(request, config, env);
    if (!session) {
      if (request.method === "GET" && (request.headers.get("accept") || "").includes("text/html") &&
          url.pathname !== "/whoami" && !url.pathname.startsWith("/api/"))
        return new Response(null, { status: 302, headers: { location: config.origin + "/login", "cache-control": "no-store" } });
      return unauthorized();
    }
    const capability = requiredCapability(url.pathname, request.method);
    if (capability && Array.isArray(session.permissions) && !session.permissions.includes(capability)) return forbidden();
    if (url.pathname === "/api/v1/source-intake")
      return handleSourceIntakeRequest({ request, env, session });
    if (url.pathname === "/api/v1/admin/source-vault/inspect")
      return handleSourceVaultInspection({ request, env, session });
    if (url.pathname === "/api/v1/admin/source-vault/validate-bundle")
      return handleDvb2SourceBundleValidation({ request, env, session });
    if (url.pathname === "/api/v1/admin/source-vault/register-revisions")
      return handleB2SourceRevisionRegistration({ request, env, session });
    if (url.pathname === "/api/v1/admin/source-vault/tree")
      return handleB2SourceTree({ request, env, session });
    if (url.pathname === "/api/v1/admin/source-vault/file")
      return handleB2SourceFile({ request, env, session });
    if (url.pathname === "/api/v1/admin/source-vault/download")
      return handleB2SourceBundleDownload({ request, env, session });
    if (url.pathname === "/api/v1/admin/workspace-vault/probe")
      return handleB2WorkspaceProbe({ request, env, session });
    if (request.method === "GET" && url.pathname === "/whoami")
      return json({ authenticated: true, uid: session.uid, email: session.email, role: session.role, permissions: session.permissions || [],
        csrf_token: session.csrf, expires_at: session.exp,
        is_owner: session.role === "admin" &&
          String(session.email || "").trim().toLowerCase() === String(env.DEVSTUDIO_OWNER_EMAIL || "").trim().toLowerCase() &&
          !!String(env.DEVSTUDIO_OWNER_EMAIL || "").trim() });
    if (url.pathname.startsWith("/api/v1/team/")) {
      if (request.method !== "GET" &&
          (!sameOrigin(request, config.origin) || request.headers.get("x-csrf-token") !== session.csrf))
        return forbidden();
      return handleTeamManagement({ request, env, session, pathname: url.pathname });
    }
    if (url.pathname === "/api/v1/admin/d1-readonly-audit")
      return handleD1ReadonlyAudit({ request, env, session });
    if (url.pathname === "/api/v1/admin/artifact-vault/probe") {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
      return handleArtifactVaultProbe({ request, env, session });
    }
    if (url.pathname === "/api/v1/admin/artifact-vault/canary") {
      if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405, { allow: "POST" });
      if (!sameOrigin(request, config.origin) || request.headers.get("x-csrf-token") !== session.csrf)
        return forbidden();
      return handleArtifactVaultCanary({ request, env, session });
    }
    if (url.pathname === "/api/v1/security/status") {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
      return getSecurityPosture(request, session, env);
    }
    const releaseCandidatesMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/release-candidates$/);
    if (releaseCandidatesMatch) {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
      return listProjectReleaseCandidates(request, session, env, releaseCandidatesMatch[1]);
    }
    if ((request.method === "POST" || (request.method === "GET" && url.pathname.endsWith("/patch"))) && url.pathname.startsWith("/api/v1/projects/") && url.pathname.includes("/code-changes"))
      return handleCodeChangeRequest({ request, env, session });
    if (url.pathname.startsWith("/api/v1/projects/") && url.pathname.includes("/restore-requests"))
      return handleRestoreRequest({ request, env, session });
    if (url.pathname.includes("/code-changes/") && url.pathname.endsWith("/apply"))
      return handleApprovedPatchApply({ request, env, session });
    const codeChangesMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/code-changes$/);
    if (codeChangesMatch) {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
      return listProjectCodeChanges(request, session, env, codeChangesMatch[1]);
    }
    const auditMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/audit-events$/);
    if (auditMatch) {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
      return listProjectAuditEvents(request, session, env, auditMatch[1]);
    }
    const artifactMatch = url.pathname.match(new RegExp("^/api/v1/projects/([^/]+)/jobs/([^/]+)/artifact$"));
    if (artifactMatch) {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
      return handleProjectArtifactDownload({
        request, env, session, slug: artifactMatch[1], jobId: artifactMatch[2]
      });
    }
    const jobsMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/jobs$/);
    if (jobsMatch) {
      if (request.method === "POST")
        return createProjectJob(request, session, env, config, jobsMatch[1]);
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET, POST" });
      return listProjectJobs(request, session, env, jobsMatch[1]);
    }
    const revisionsMatch = url.pathname.match(/^\/api\/v1\/projects\/([^/]+)\/revisions$/);
    if (revisionsMatch) {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
      return listProjectRevisions(request, session, env, revisionsMatch[1]);
    }
    if (url.pathname === "/api/v1/projects") {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
      return listAuthorizedProjects(request, session, env);
    }
    // Never let SPA asset fallback turn an unimplemented API or reserved auth route into a 200 HTML response.
    if (url.pathname === "/api" || url.pathname.startsWith("/api/") ||
        ["/session", "/logout", "/whoami", "/health", "/login", "/auth/login", "/auth/resend-verification", "/auth/password-reset", "/auth/change-email"].includes(url.pathname))
      return forbidden();
    if (env.ASSETS && request.method === "GET" && request.headers.get("upgrade") !== "websocket")
      return env.ASSETS.fetch(request);
    return forbidden();
  }
};
