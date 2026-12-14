const SESSION_COOKIE = "devstudio_session";
const STATE_COOKIE = "devstudio_oauth_state";
const SESSION_SECONDS = 8 * 60 * 60;
const STATE_SECONDS = 10 * 60;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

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
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  return Uint8Array.from(atob(padded), char => char.charCodeAt(0));
}

function randomToken(bytes = 32) {
  const value = new Uint8Array(bytes);
  crypto.getRandomValues(value);
  return base64url(value);
}

function readCookie(request, name) {
  const header = request.headers.get("cookie") || "";
  const matches = header.split(";").map(part => part.trim()).filter(part => part.startsWith(name + "="));
  if (matches.length > 1) return null;
  return matches.length ? matches[0].slice(name.length + 1) : null;
}

function cookie(name, value, maxAge, path = "/") {
  return `${name}=${value}; Max-Age=${maxAge}; Path=${path}; Secure; HttpOnly; SameSite=Lax`;
}

function clearCookie(name, path = "/") {
  return cookie(name, "", 0, path);
}

function getConfig(env) {
  const originValue = String(env.APP_ORIGIN || "").trim();
  let origin;
  try {
    const parsed = new URL(originValue);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password ||
        parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    origin = parsed.origin;
  } catch {
    return null;
  }
  const clientId = String(env.GITHUB_CLIENT_ID || "").trim();
  const clientSecret = String(env.GITHUB_CLIENT_SECRET || "");
  const sessionSecret = String(env.SESSION_SECRET || "");
  const allowedIds = new Set(
    String(env.GITHUB_ALLOWED_USER_IDS || "")
      .split(",").map(value => value.trim()).filter(value => /^\d{1,20}$/.test(value))
  );
  if (!clientId || !clientSecret || sessionSecret.length < 32 || allowedIds.size === 0) return null;
  return { origin, clientId, clientSecret, sessionSecret, allowedIds };
}

async function hmacKey(secret) {
  return crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]
  );
}

async function signSession(payload, secret) {
  const body = base64url(encoder.encode(JSON.stringify(payload)));
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(body)));
  return body + "." + base64url(signature);
}

async function verifySession(request, secret) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token || token.length > 4096) return null;
  try {
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const body = encoder.encode(parts[0]);
    const signature = decodeBase64url(parts[1]);
    const valid = await crypto.subtle.verify("HMAC", await hmacKey(secret), signature, body);
    if (!valid) return null;
    const payload = JSON.parse(decoder.decode(decodeBase64url(parts[0])));
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isSafeInteger(payload.id) || payload.id <= 0 ||
        typeof payload.email !== "string" || !payload.email ||
        typeof payload.csrf !== "string" || payload.csrf.length < 32 ||
        !Number.isFinite(payload.iat) || !Number.isFinite(payload.exp) ||
        payload.iat > now + 60 || payload.exp <= now ||
        payload.exp - payload.iat > SESSION_SECONDS) return null;
    return payload;
  } catch {
    return null;
  }
}

async function githubJson(url, init) {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(10000),
    headers: {
      "accept": "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "PALAPA-DevStudio",
      ...(init?.headers || {})
    }
  });
  if (!response.ok) throw new Error("github_request_failed");
  return response.json();
}

function sameOrigin(request, origin) {
  return request.headers.get("origin") === origin;
}

function redirect(location, headers = {}) {
  const responseHeaders = new Headers({ location, "cache-control": "no-store" });
  for (const [name, value] of Object.entries(headers)) {
    if (Array.isArray(value)) {
      for (const item of value) responseHeaders.append(name, item);
    } else {
      responseHeaders.set(name, value);
    }
  }
  return new Response(null, { status: 302, headers: responseHeaders });
}

async function handleLogin(request, config) {
  const state = randomToken(32);
  const callback = config.origin + "/oauth/callback";
  const authorize = new URL("https://github.com/login/oauth/authorize");
  authorize.searchParams.set("client_id", config.clientId);
  authorize.searchParams.set("redirect_uri", callback);
  authorize.searchParams.set("scope", "read:user user:email");
  authorize.searchParams.set("state", state);
  return redirect(authorize.toString(), {
    "set-cookie": cookie(STATE_COOKIE, state, STATE_SECONDS, "/oauth/callback")
  });
}

async function handleCallback(request, config) {
  const url = new URL(request.url);
  const clearState = clearCookie(STATE_COOKIE, "/oauth/callback");
  const state = readCookie(request, STATE_COOKIE);
  const suppliedState = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  if (!state || !suppliedState || state !== suppliedState || !code || code.length > 512) {
    return json({ error: "oauth_callback_rejected" }, 400, { "set-cookie": clearState });
  }

  try {
    const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "accept": "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        redirect_uri: config.origin + "/oauth/callback"
      }),
      signal: AbortSignal.timeout(10000)
    });
    if (!tokenResponse.ok) return json({ error: "unauthorized" }, 401, { "set-cookie": clearState });
    const tokenData = await tokenResponse.json();
    if (typeof tokenData.access_token !== "string" || !tokenData.access_token ||
        tokenData.error) return json({ error: "unauthorized" }, 401, { "set-cookie": clearState });

    const authHeaders = { authorization: "Bearer " + tokenData.access_token };
    const user = await githubJson("https://api.github.com/user", { headers: authHeaders });
    const userId = Number(user.id);
    if (!Number.isSafeInteger(userId) || userId <= 0 || !config.allowedIds.has(String(userId)) ||
        user.type !== "User") return json({ error: "unauthorized" }, 401, { "set-cookie": clearState });

    const emails = await githubJson("https://api.github.com/user/emails", { headers: authHeaders });
    if (!Array.isArray(emails)) return json({ error: "unauthorized" }, 401, { "set-cookie": clearState });
    const primary = emails.find(item => item && item.primary === true && item.verified === true &&
      typeof item.email === "string" && item.email.length <= 320);
    if (!primary) return json({ error: "unauthorized" }, 401, { "set-cookie": clearState });

    const now = Math.floor(Date.now() / 1000);
    const session = {
      id: userId,
      email: primary.email,
      iat: now,
      exp: now + SESSION_SECONDS,
      csrf: randomToken(32)
    };
    const signed = await signSession(session, config.sessionSecret);
    return redirect(config.origin + "/", {
      "set-cookie": [
        cookie(SESSION_COOKIE, signed, SESSION_SECONDS),
        clearState
      ]
    });
  } catch {
    return json({ error: "oauth_login_failed" }, 502, { "set-cookie": clearState });
  }
}

async function handleLogout(request, config, session) {
  if (!sameOrigin(request, config.origin)) return forbidden();
  const csrf = request.headers.get("x-csrf-token");
  if (!session || !csrf || csrf !== session.csrf) return forbidden();
  return json({ logged_out: true }, 200, { "set-cookie": clearCookie(SESSION_COOKIE) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const config = getConfig(env);

    if (request.method === "GET" && url.pathname === "/health") {
      return json({ service: "palapa-devstudio-api", status: "locked" });
    }
    if (!config || url.origin !== config.origin) return unavailable();

    if (request.method === "GET" && url.pathname === "/login") {
      return handleLogin(request, config);
    }
    if (request.method === "GET" && url.pathname === "/oauth/callback") {
      return handleCallback(request, config);
    }

    if (url.pathname === "/logout") {
      if (request.method !== "POST") return forbidden();
      const session = await verifySession(request, config.sessionSecret);
      return handleLogout(request, config, session);
    }

    const session = await verifySession(request, config.sessionSecret);
    if (!session) {
      const acceptsHtml = (request.headers.get("accept") || "").toLowerCase().includes("text/html");
      if (request.method === "GET" && acceptsHtml &&
          url.pathname !== "/whoami" && !url.pathname.startsWith("/api/")) {
        return redirect(config.origin + "/login");
      }
      return unauthorized();
    }

    if (request.method === "GET" && url.pathname === "/whoami") {
      return json({
        authenticated: true,
        github_user_id: session.id,
        email: session.email,
        csrf_token: session.csrf,
        expires_at: session.exp
      });
    }

    // All static assets are served only after session verification.
    // Wrangler must set run_worker_first for every path.
    if (env.ASSETS && request.method === "GET" && request.headers.get("upgrade") !== "websocket") {
      return env.ASSETS.fetch(request);
    }

    // Deny all operational routes until their individual controls are implemented.
    return forbidden();
  }
};
