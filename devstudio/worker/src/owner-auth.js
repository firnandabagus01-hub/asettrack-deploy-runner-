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
        Object.keys(body).some(key => !["username", "password", "newEmail"].includes(key)))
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
  if (!new Set(["login", "resend-verification", "password-reset", "change-email"]).has(action))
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
    sessionResponse = await createSession(sessionRequest, config);
  } catch {
    // Session creation can throw when Firebase token verification or the
    // Firestore allow-list request is unreachable. Log only a fixed reason.
    authServiceDiagnostic("devstudio_session_creation_failed");
    return unavailable();
  }
  if (sessionResponse.status >= 500) authServiceDiagnostic("devstudio_session_creation_failed");
  return sessionResponse;
}
