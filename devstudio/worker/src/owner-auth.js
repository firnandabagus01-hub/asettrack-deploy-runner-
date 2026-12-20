import { readBoundedText } from "./bounded-request-body.js";
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" }
});
const unavailable = () => json({ error: "service_unavailable" }, 503);
const forbidden = () => json({ error: "forbidden" }, 403);
const unauthorized = () => json({ error: "unauthorized" }, 401);

// Diagnostics intentionally contain only fixed reason codes; never log email,
// passwords, Firebase tokens, request bodies, cookies, or provider response bodies.
function authServiceDiagnostic(reason, details = {}) {
  console.warn("[DevStudio owner auth diagnostic]", JSON.stringify({ reason, ...details }));
}

// Only fixed, non-sensitive Firebase error classes may enter diagnostics.
function safeFirebaseProviderReason(data) {
  const raw = String(data?.error?.message || "").split(" : ")[0].trim().toUpperCase();
  const known = new Map([
    ["EMAIL_NOT_FOUND", "email_not_found"],
    ["INVALID_ID_TOKEN", "invalid_id_token"],
    ["USER_DISABLED", "user_disabled"],
    ["OPERATION_NOT_ALLOWED", "operation_not_allowed"],
    ["QUOTA_EXCEEDED", "quota_exceeded"],
    ["TOO_MANY_ATTEMPTS_TRY_LATER", "too_many_attempts"],
    ["INVALID_EMAIL", "invalid_email"],
    ["UNAUTHORIZED_DOMAIN", "unauthorized_domain"],
    ["EMAIL_NOT_ENABLED", "email_not_enabled"],
    ["MISSING_EMAIL", "missing_email"],
    ["USER_NOT_FOUND", "user_not_found"]
  ]);
  return known.get(raw) || "unclassified";
}

async function readBody(request) {
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json"))
    return { response: json({ error: "invalid_content_type" }, 415) };
  const bounded = await readBoundedText(request, 4096);
  if (!bounded.ok) {
    const status = bounded.reason === "too_large" ? 413 : 400;
    const error = bounded.reason === "too_large" ? "request_too_large" : "invalid_request";
    return { response: json({ error }, status) };
  }
  try {
    const body = JSON.parse(bounded.text);
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some(key => !["username", "password", "newEmail", "displayName", "inviteToken"].includes(key)))
      return { response: json({ error: "invalid_request" }, 400) };
    return { body };
  } catch { return { response: json({ error: "invalid_request" }, 400) }; }
}

async function rateLimit(request, env, action) {
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) {
    authServiceDiagnostic("client_ip_unavailable");
    return false;
  }
  if (!env.AUTH_RATE_LIMITER) {
    authServiceDiagnostic("auth_rate_limiter_binding_missing");
    return false;
  }
  try {
    const [ipLimit, actionLimit] = await Promise.all([
      env.AUTH_RATE_LIMITER.limit({ key: "owner-auth:ip:" + ip }),
      env.AUTH_RATE_LIMITER.limit({ key: "owner-auth:action:" + action })
    ]);
    if (ipLimit?.success === false || actionLimit?.success === false) return "limited";
    if (ipLimit?.success === true && actionLimit?.success === true) return true;
    authServiceDiagnostic("auth_rate_limiter_invalid_response");
    return false;
  } catch {
    authServiceDiagnostic("auth_rate_limiter_request_failed");
    return false;
  }
}

async function firebaseRequest(config, action, body) {
  try {
    const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:" + action +
      "?key=" + encodeURIComponent(config.apiKey), {
      method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(8000)
    });
    let data = null;
    try { data = await response.json(); } catch { /* Provider response is never exposed. */ }
    return { ok: response.ok, data };
  } catch {
    authServiceDiagnostic("firebase_identity_provider_unreachable");
    return { ok: false, data: null };
  }
}

export async function handleOwnerAuthRequest({ request, env, config, action, createSession }) {
  if (request.headers.get("origin") !== config.origin) return forbidden();
  if (!new Set(["login", "register", "resend-verification", "password-reset", "change-email"]).has(action))
    return json({ error: "not_found" }, 404);
  const rate = await rateLimit(request, env, action);
  if (rate === "limited") return json({ error: "rate_limited" }, 429, { "retry-after": "60" });
  if (rate !== true) return unavailable();
  if (!config.apiKey) {
    authServiceDiagnostic("firebase_api_key_missing");
    return unavailable();
  }
  const parsed = await readBody(request);
  if (parsed.response) return parsed.response;
  const body = parsed.body;
  const isOwner = body.username === "palapa";
  const email = isOwner
    ? String(env.DEVSTUDIO_OWNER_EMAIL || "").trim().toLowerCase()
    : typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
  if (!/^[^\s@]{1,128}@[^\s@]{1,190}\.[A-Za-z]{2,}$/.test(email)) {
    if (isOwner) {
      authServiceDiagnostic("owner_email_secret_missing_or_invalid");
      return unavailable();
    }
    // Malformed login identities are ordinary authentication failures. Keep
    // the deployment readiness probe at 401 without contacting Firebase.
    return unauthorized();
  }
  if (action === "register") {
    if (isOwner || typeof body.username !== "string" ||
        !/^[^\s@]{1,128}@[^\s@]{1,190}\.[A-Za-z]{2,}$/.test(body.username.trim()) ||
        typeof body.password !== "string" || body.password.length < 8 || body.password.length > 256 ||
        (body.displayName !== undefined && (typeof body.displayName !== "string" || body.displayName.trim().length > 100)) ||
        (body.inviteToken !== undefined && (typeof body.inviteToken !== "string" || !/^[a-f0-9]{64}$/.test(body.inviteToken))) ||
        Object.keys(body).some(key => !["username", "password", "displayName", "inviteToken"].includes(key)))
      return json({ error: "invalid_registration" }, 400);
    if (!env.DB) return unavailable();
    const registrationEmail = body.username.trim().toLowerCase();
    let acceptedInvite = null;
    if (body.inviteToken) {
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body.inviteToken))),
        byte => byte.toString(16).padStart(2, "0")).join("");
      acceptedInvite = await env.DB.prepare(
        "SELECT invite_id,email,role,permission_overrides_json,created_by FROM devstudio_team_invites " +
        "WHERE token_sha256=? AND used_at IS NULL AND revoked_at IS NULL AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')"
      ).bind(digest).first();
      if (!acceptedInvite || acceptedInvite.email.toLowerCase() !== registrationEmail)
        return json({ error: "invite_invalid_or_expired" }, 400);
    }
    const created = await firebaseRequest(config, "signUp", {
      email: registrationEmail, password: body.password, returnSecureToken: true
    });
    if (!created.ok || typeof created.data?.localId !== "string" || !created.data.localId)
      return json({ error: "registration_rejected" }, 400);
    try {
      const accountStatus = acceptedInvite ? "active" : "pending";
      const accountRole = acceptedInvite ? acceptedInvite.role : "technician";
      const overrides = acceptedInvite ? acceptedInvite.permission_overrides_json : "{}";
      await env.DB.prepare(
        "INSERT INTO devstudio_accounts(user_id,email,display_name,status,role,permission_overrides_json,invited_by,approved_by,approved_at) " +
        "VALUES(?,?,?,?,?,?,?,?,CASE WHEN ?='active' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE NULL END)"
      ).bind(created.data.localId, registrationEmail, String(body.displayName || "").trim(),
        accountStatus, accountRole, overrides, acceptedInvite?.created_by || null,
        acceptedInvite ? acceptedInvite.created_by : null, accountStatus).run();
      if (acceptedInvite) {
        const consumed = await env.DB.prepare(
          "UPDATE devstudio_team_invites SET used_by=?,used_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
          "WHERE invite_id=? AND used_at IS NULL AND revoked_at IS NULL AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')"
        ).bind(created.data.localId, acceptedInvite.invite_id).run();
        if (Number(consumed?.meta?.changes ?? 0) !== 1) throw new Error("invite_already_used");
        await env.DB.prepare(
          "INSERT OR IGNORE INTO project_memberships(project_id,user_id,role,granted_by) " +
          "SELECT project_id,?,?,? FROM projects WHERE status='active'"
        ).bind(created.data.localId, acceptedInvite.role === "admin" ? "admin" : "reviewer",
          acceptedInvite.created_by).run();
      }
      await env.DB.prepare(
        "INSERT INTO devstudio_account_audit(event_id,actor_id,target_user_id,action,details_json) VALUES(?,?,?,?,?)"
      ).bind(crypto.randomUUID(), created.data.localId, created.data.localId,
        acceptedInvite ? "account.invitation.accepted" : "account.registration.pending",
        JSON.stringify({ email: registrationEmail, role: accountRole, invited: Boolean(acceptedInvite) })).run();
    } catch {
      // Roll back partial D1 state and the newly-created Firebase identity.
      try {
        if (acceptedInvite) await env.DB.prepare(
          "UPDATE devstudio_team_invites SET used_by=NULL,used_at=NULL WHERE invite_id=? AND used_by=?"
        ).bind(acceptedInvite.invite_id, created.data.localId).run();
        await env.DB.prepare("DELETE FROM project_memberships WHERE user_id=?").bind(created.data.localId).run();
        await env.DB.prepare("DELETE FROM devstudio_accounts WHERE user_id=?").bind(created.data.localId).run();
      } catch { /* Preserve the original safe failure response. */ }
      await firebaseRequest(config, "delete", { idToken: created.data.idToken });
      authServiceDiagnostic("registration_account_record_failed");
      return unavailable();
    }
    const verification = await firebaseRequest(config, "sendOobCode", {
      requestType: "VERIFY_EMAIL", idToken: created.data.idToken
    });
    if (!verification.ok) authServiceDiagnostic("registration_verification_email_failed", {
      providerReason: safeFirebaseProviderReason(verification.data)
    });
    return json({ registered: true, status: acceptedInvite ? "active" : "pending", verification_sent: verification.ok }, 201);
  }

  // Only the owner may use owner-specific account-management operations.
  if ((action === "password-reset" || action === "change-email") && !isOwner) return unauthorized();

  if (action === "password-reset") {
    if (Object.keys(body).some(key => key !== "username")) return json({ error: "invalid_request" }, 400);
    const sent = await firebaseRequest(config, "sendOobCode", { requestType: "PASSWORD_RESET", email });
    if (!sent.ok) {
      authServiceDiagnostic("firebase_password_reset_rejected_or_unavailable");
      return unavailable();
    }
    return json({ sent: true });
  }

  if (typeof body.password !== "string" || body.password.length < 1 || body.password.length > 256)
    return unauthorized();
  const signedIn = await firebaseRequest(config, "signInWithPassword", {
    email, password: body.password, returnSecureToken: true
  });
  if (!signedIn.ok || typeof signedIn.data?.idToken !== "string" || signedIn.data.idToken.length < 100)
    return unauthorized();

  const accountInfo = await firebaseRequest(config, "lookup", { idToken: signedIn.data.idToken });
  const firebaseUser = Array.isArray(accountInfo.data?.users) ? accountInfo.data.users[0] : null;
  if (!accountInfo.ok || !firebaseUser || typeof firebaseUser.emailVerified !== "boolean") {
    authServiceDiagnostic("firebase_account_verification_lookup_failed", {
      providerReason: safeFirebaseProviderReason(accountInfo.data)
    });
    return unavailable();
  }
  if (typeof firebaseUser.email !== "string" ||
      firebaseUser.email.trim().toLowerCase() !== email) {
    authServiceDiagnostic("firebase_login_identity_email_mismatch");
    return unauthorized();
  }

  if (action === "change-email") {
    if (typeof body.newEmail !== "string" || !/^[^\s@]+@gmail\.com$/i.test(body.newEmail))
      return json({ error: "invalid_email" }, 400);
    if (firebaseUser.emailVerified !== true) {
      await firebaseRequest(config, "sendOobCode", { requestType: "VERIFY_EMAIL", idToken: signedIn.data.idToken });
      return json({ error: "email_not_verified" }, 403);
    }
    const changed = await firebaseRequest(config, "sendOobCode", {
      requestType: "VERIFY_AND_CHANGE_EMAIL", idToken: signedIn.data.idToken, newEmail: body.newEmail.trim().toLowerCase()
    });
    if (!changed.ok) {
      authServiceDiagnostic("firebase_email_change_rejected_or_unavailable");
      return unavailable();
    }
    return json({ verification_sent: true });
  }

  if (firebaseUser.emailVerified !== true) {
    const verification = await firebaseRequest(config, "sendOobCode", {
      requestType: "VERIFY_EMAIL", idToken: signedIn.data.idToken
    });
    if (!verification.ok) {
      authServiceDiagnostic("firebase_verification_email_rejected_or_unavailable", {
        providerReason: safeFirebaseProviderReason(verification.data)
      });
      // Credentials were valid but the identity is still unverified. Keep the
      // account locked and tell the UI the email could not be sent; this is
      // an account-verification state, not a general login-service outage.
      return json({ error: "email_not_verified", verification_sent: false }, 403);
    }
    return json({ error: "email_not_verified" }, 403);
  }
  if (action === "resend-verification") return json({ sent: true });
  if (Object.keys(body).some(key => key !== "username" && key !== "password"))
    return json({ error: "invalid_request" }, 400);

  const sessionRequest = new Request(config.origin + "/session", {
    method: "POST", headers: { origin: config.origin, "content-type": "application/json" },
    body: JSON.stringify({ idToken: signedIn.data.idToken })
  });
  let sessionResponse;
  try {
    sessionResponse = await createSession(sessionRequest, config, env);
  } catch {
    // Session creation can throw when Firebase token verification or the
    // Firestore allow-list request is unreachable. Log only a fixed reason.
    authServiceDiagnostic("devstudio_session_creation_failed");
    return unavailable();
  }
  if (sessionResponse.status >= 500) authServiceDiagnostic("devstudio_session_creation_failed");
  return sessionResponse;
}
