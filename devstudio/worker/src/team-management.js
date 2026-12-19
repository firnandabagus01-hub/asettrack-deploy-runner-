import { readBoundedText } from "./bounded-request-body.js";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" }
});
const forbidden = () => json({ error: "forbidden" }, 403);
const unavailable = () => json({ error: "service_unavailable" }, 503);
const CAPABILITIES = new Set([
  "projects.read", "projects.manage", "source.read", "source.edit", "revisions.manage",
  "patches.submit", "patches.review", "builds.request", "staging.manage",
  "backup.read", "backup.request_restore", "backup.review_restore", "activity.read",
  "team.read", "team.invite", "team.manage", "security.read"
]);
const TECHNICIAN_DEFAULTS = [
  "projects.read", "projects.manage", "source.read", "source.edit", "revisions.manage",
  "patches.submit", "patches.review", "builds.request", "staging.manage",
  "backup.read", "backup.request_restore", "backup.review_restore", "activity.read",
  "team.read", "security.read"
];
const ADMIN_DEFAULTS = [...TECHNICIAN_DEFAULTS, "team.invite", "team.manage"];

function configuredOwner(session, env) {
  const ownerEmail = String(env.DEVSTUDIO_OWNER_EMAIL || "").trim().toLowerCase();
  return !!ownerEmail && session.role === "admin" &&
    String(session.email || "").trim().toLowerCase() === ownerEmail;
}
function canReadTeam(session, env) {
  return configuredOwner(session, env) || session.role === "admin" ||
    session.permissions?.includes("team.read") === true;
}
function canManageTeam(session, env) {
  return configuredOwner(session, env) || session.role === "admin" ||
    session.permissions?.includes("team.manage") === true;
}
function canInvite(session, env) {
  return configuredOwner(session, env) || session.role === "admin" ||
    session.permissions?.includes("team.invite") === true;
}
function effectivePermissions(account) {
  const defaults = account.role === "owner" ? [...CAPABILITIES] :
    account.role === "admin" ? ADMIN_DEFAULTS : TECHNICIAN_DEFAULTS;
  let overrides = {};
  try { overrides = JSON.parse(account.permission_overrides_json || "{}"); } catch {}
  const permissions = new Set(defaults);
  for (const [name, enabled] of Object.entries(overrides)) {
    if (!CAPABILITIES.has(name) || typeof enabled !== "boolean") continue;
    if (enabled) permissions.add(name); else permissions.delete(name);
  }
  // Protected owner-only capabilities are intentionally not assignable.
  return [...permissions].filter(name => name !== "ownership.transfer" && name !== "secrets.manage");
}
async function bodyJson(request, maxBytes = 8192) {
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json"))
    return { error: json({ error: "invalid_content_type" }, 415) };
  const bounded = await readBoundedText(request, maxBytes);
  if (!bounded.ok) return { error: json({ error: bounded.reason === "too_large" ? "request_too_large" : "invalid_request" },
    bounded.reason === "too_large" ? 413 : 400) };
  try {
    const value = JSON.parse(bounded.text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid");
    return { value };
  } catch { return { error: json({ error: "invalid_request" }, 400) }; }
}
async function audit(env, actor, target, action, details = {}) {
  await env.DB.prepare(
    "INSERT INTO devstudio_account_audit(event_id,actor_id,target_user_id,action,details_json) VALUES(?,?,?,?,?)"
  ).bind(crypto.randomUUID(), actor, target || null, action, JSON.stringify(details)).run();
}
function validOverrides(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([key, enabled]) => CAPABILITIES.has(key) &&
    typeof enabled === "boolean" && key !== "ownership.transfer" && key !== "secrets.manage");
}

export async function handleTeamManagement({ request, env, session, pathname }) {
  if (!env.DB) return unavailable();
  if (!new Set(["GET", "POST", "PATCH"]).has(request.method))
    return json({ error: "method_not_allowed" }, 405);
  const accountsPath = "/api/v1/team/accounts";
  const invitePath = "/api/v1/team/invites";
  if (pathname === accountsPath && request.method === "GET") {
    if (!canReadTeam(session, env)) return forbidden();
    try {
      const rows = await env.DB.prepare(
        "SELECT user_id,email,display_name,status,role,permission_overrides_json,created_at,approved_at,last_login_at " +
        "FROM devstudio_accounts ORDER BY created_at ASC LIMIT 250"
      ).all();
      return json({ accounts: (rows.results || []).map(row => ({
        user_id: row.user_id, email: row.email, display_name: row.display_name,
        status: row.status, role: row.role,
        permissions: effectivePermissions(row),
        permission_overrides: JSON.parse(row.permission_overrides_json || "{}"),
        created_at: row.created_at, approved_at: row.approved_at,
        last_login_at: row.last_login_at
      })) });
    } catch { return unavailable(); }
  }
  if (pathname === invitePath && request.method === "POST") {
    if (!canInvite(session, env)) return forbidden();
    const parsed = await bodyJson(request);
    if (parsed.error) return parsed.error;
    const body = parsed.value;
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const role = body.role || "technician";
    const overrides = body.permission_overrides || {};
    if (!/^[^\s@]{1,128}@[^\s@]{1,190}\.[A-Za-z]{2,}$/.test(email) ||
        !["admin", "technician"].includes(role) || !validOverrides(overrides) ||
        Object.keys(body).some(key => !["email", "role", "permission_overrides"].includes(key)))
      return json({ error: "invalid_invite" }, 400);
    if (role === "admin" && !configuredOwner(session, env)) return forbidden();
    try {
      const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))),
        byte => byte.toString(16).padStart(2, "0")).join("");
      const inviteId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      await env.DB.prepare(
        "INSERT INTO devstudio_team_invites(invite_id,email,token_sha256,role,permission_overrides_json,created_by,expires_at) VALUES(?,?,?,?,?,?,?)"
      ).bind(inviteId, email, digest, role, JSON.stringify(overrides), session.uid, expiresAt).run();
      await audit(env, session.uid, null, "team.invite.created", { invite_id: inviteId, email, role, expires_at: expiresAt });
      return json({ invite: { invite_id: inviteId, email, role, expires_at: expiresAt, token } }, 201);
    } catch { return unavailable(); }
  }
  const accountMatch = pathname.match(/^\/api\/v1\/team\/accounts\/([A-Za-z0-9_-]{1,128})$/);
  if (accountMatch && request.method === "PATCH") {
    if (!canManageTeam(session, env)) return forbidden();
    const targetUid = accountMatch[1];
    const parsed = await bodyJson(request);
    if (parsed.error) return parsed.error;
    const body = parsed.value;
    const allowed = ["status", "role", "display_name", "permission_overrides"];
    if (Object.keys(body).length === 0 || Object.keys(body).some(key => !allowed.includes(key)))
      return json({ error: "invalid_account_update" }, 400);
    try {
      const target = await env.DB.prepare(
        "SELECT user_id,email,status,role FROM devstudio_accounts WHERE user_id=?"
      ).bind(targetUid).first();
      if (!target) return json({ error: "account_not_found" }, 404);
      const targetIsOwner = target.role === "owner";
      if (targetIsOwner && !configuredOwner(session, env)) return forbidden();
      if (targetIsOwner && body.role !== undefined) return json({ error: "owner_role_immutable" }, 409);
      if (targetUid === session.uid && (body.role !== undefined || body.permission_overrides !== undefined))
        return json({ error: "self_privilege_change_denied" }, 409);
      if (body.role !== undefined && !["admin", "technician"].includes(body.role)) return json({ error: "invalid_role" }, 400);
      if (body.role === "admin" && !configuredOwner(session, env)) return forbidden();
      if (body.status !== undefined && !["active", "suspended", "pending"].includes(body.status)) return json({ error: "invalid_status" }, 400);
      if (body.display_name !== undefined && (typeof body.display_name !== "string" || body.display_name.length > 100))
        return json({ error: "invalid_display_name" }, 400);
      if (body.permission_overrides !== undefined && !validOverrides(body.permission_overrides))
        return json({ error: "invalid_permissions" }, 400);
      if (targetIsOwner && body.status && body.status !== "active") return json({ error: "owner_must_remain_active" }, 409);
      if (targetUid === session.uid && body.status && body.status !== "active") return json({ error: "cannot_suspend_self" }, 409);
      const nextRole = body.role ?? target.role;
      const nextStatus = body.status ?? target.status;
      const nextName = body.display_name;
      const nextOverrides = body.permission_overrides;
      await env.DB.prepare(
        "UPDATE devstudio_accounts SET role=?,status=?,display_name=COALESCE(?,display_name)," +
        "permission_overrides_json=COALESCE(?,permission_overrides_json),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')," +
        "approved_by=CASE WHEN ?='active' AND status<>'active' THEN ? ELSE approved_by END," +
        "approved_at=CASE WHEN ?='active' AND status<>'active' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE approved_at END " +
        "WHERE user_id=?"
      ).bind(nextRole, nextStatus, nextName ?? null, nextOverrides ? JSON.stringify(nextOverrides) : null,
        nextStatus, session.uid, nextStatus, session.uid, targetUid).run();
      if (nextStatus === "active" && (target.status !== "active" || nextRole !== target.role)) {
        const projectRole = nextRole === "admin" ? "admin" : "reviewer";
        await env.DB.prepare(
          "INSERT OR IGNORE INTO project_memberships(project_id,user_id,role,granted_by) " +
          "SELECT project_id,?,?,? FROM projects WHERE status='active'"
        ).bind(targetUid, projectRole, session.uid).run();
        await env.DB.prepare(
          "UPDATE project_memberships SET role=? WHERE user_id=?"
        ).bind(projectRole, targetUid).run();
      }
      await audit(env, session.uid, targetUid, "team.account.updated", {
        fields: Object.keys(body), role: nextRole, status: nextStatus
      });
      return json({ updated: true, user_id: targetUid, role: nextRole, status: nextStatus });
    } catch { return unavailable(); }
  }
  return json({ error: "not_found" }, 404);
}
