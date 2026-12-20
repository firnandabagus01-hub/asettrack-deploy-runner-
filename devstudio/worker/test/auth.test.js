import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const ORIGIN = "https://palapa-devstudio-api.workers.dev";
const PROJECT = "palapa-devstudio-test";
const SECRET = "test-session-secret-that-is-longer-than-thirty-two-bytes";
const UID = "firebase-owner-uid-123";
const EMAIL = "owner@example.test";
const now = () => Math.floor(Date.now() / 1000);
const b64 = value => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

function env(overrides = {}) {
  return {
    APP_ORIGIN: ORIGIN,
    FIREBASE_PROJECT_ID: PROJECT,
    FIREBASE_API_KEY: "public-test-api-key",
    FIREBASE_AUTH_DOMAIN: PROJECT + ".firebaseapp.com",
    FIREBASE_APP_ID: "1:123456:web:abcdef",
    SESSION_SECRET: SECRET,
    ASSETS: { fetch: async request => new Response("PRIVATE ASSET:" + new URL(request.url).pathname) },
    ...overrides
  };
}
function req(path, options = {}) { return new Request(ORIGIN + path, options); }
function cookieFrom(response) {
  const value = response.headers.get("set-cookie");
  assert.ok(value, "session cookie must be set");
  return value.split(";", 1)[0];
}
let signingPair;
let signingJwk;
async function signedToken(overrides = {}) {
  if (!signingPair) {
    signingPair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
      publicExponent: new Uint8Array([1,0,1]), hash: "SHA-256" }, true, ["sign", "verify"]);
    signingJwk = await crypto.subtle.exportKey("jwk", signingPair.publicKey);
    Object.assign(signingJwk, { kid: "test-key-1", alg: "RS256", use: "sig" });
  }
  const header = b64({ alg: "RS256", typ: "JWT", kid: "test-key-1" });
  const payload = b64({ iss: "https://securetoken.google.com/" + PROJECT, aud: PROJECT, sub: UID,
    iat: now(), exp: now() + 3600, auth_time: now(), email: EMAIL, email_verified: true, ...overrides });
  const input = header + "." + payload;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signingPair.privateKey, new TextEncoder().encode(input));
  return { token: input + "." + Buffer.from(signature).toString("base64url"), jwk: signingJwk };
}

test("health is generic and missing Firebase configuration fails closed", async () => {
  const health = await worker.fetch(req("/health"), {});
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { service: "palapa-devstudio-api", status: "locked" });
  assert.equal((await worker.fetch(req("/"), {})).status, 503);
});

test("login page uses server-side owner authentication and restrictive same-origin CSP", async () => {
  const bindings = env({ ASSETS: { fetch: async () => new Response('<!doctype html><form id="login-form"><input id="username"><input id="password"></form><script type="module">fetch("/auth/login");</script>') } });
  const response = await worker.fetch(req("/login"), bindings);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(html.includes('id="username"'));
  assert.ok(html.includes('id="password"'));
  assert.ok(html.includes('/auth/login'));
  assert.doesNotMatch(html, /@gmail\.com|OWNER_EMAIL|signInWithEmailAndPassword|firebase-auth\.js|__FIREBASE_/);
  assert.doesNotMatch(html, /GithubAuthProvider|signInWithPopup|github/i);
  const nonce = html.match(/<script type="module" nonce="([^"]+)">/)?.[1];
  assert.ok(nonce, "Firebase module must receive a per-response CSP nonce");
  assert.match(response.headers.get("content-security-policy"), new RegExp("script-src 'nonce-" + nonce + "'"));
  assert.doesNotMatch(response.headers.get("content-security-policy"), /script-src[^;]*'unsafe-inline'/);
  assert.match(response.headers.get("content-security-policy"), /connect-src 'self'/);
  assert.doesNotMatch(response.headers.get("content-security-policy"), /identitytoolkit|securetoken|gstatic/);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("valid Firebase identity with active Firestore allow-list receives 30-day HttpOnly session", async () => {
  const { token, jwk } = await signedToken();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).includes("service_accounts/v1/jwk/")) {
      return Response.json({ keys: [jwk] }, { headers: { "cache-control": "public, max-age=3600" } });
    }
    if (String(url).includes("/documents/devstudio_users/")) {
      return Response.json({ fields: { active: { booleanValue: true }, role: { stringValue: " Admin " },
        email: { stringValue: EMAIL } } });
    }
    throw new Error("unexpected upstream " + url);
  };
  try {
    const response = await worker.fetch(req("/session", { method: "POST", headers: {
      origin: ORIGIN, "content-type": "application/json"
    }, body: JSON.stringify({ idToken: token }) }), env());
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { authenticated: true, role: "admin" });
    const cookie = cookieFrom(response);
    assert.match(cookie, /^devstudio_session=/);
    assert.match(response.headers.get("set-cookie"), /HttpOnly/);
    assert.match(response.headers.get("set-cookie"), /Secure/);
    assert.match(response.headers.get("set-cookie"), /SameSite=Lax/);
    const whoami = await worker.fetch(req("/whoami", { headers: { cookie } }), env());
    assert.equal(whoami.status, 200);
    const body = await whoami.json();
    assert.equal(body.uid, UID);
    assert.equal(body.email, EMAIL);
    assert.equal(body.role, "admin");
    assert.ok(body.expires_at - now() <= 30 * 24 * 60 * 60);
    const asset = await worker.fetch(req("/"), { ...env(), ASSETS: { fetch: async () => new Response("PRIVATE") } });
    assert.equal(asset.status, 401);
    const gated = await worker.fetch(req("/", { headers: { cookie, accept: "text/html" } }),
      { ...env(), ASSETS: { fetch: async () => new Response("PRIVATE") } });
    assert.equal(await gated.text(), "PRIVATE");
    const staticAsset = await worker.fetch(req("/app.css", { headers: { cookie } }), env());
    assert.equal(staticAsset.status, 200);
    assert.equal(await staticAsset.text(), "PRIVATE ASSET:/app.css");
    for (const path of ["/api", "/api/build", "/session", "/logout"]) {
      const denied = await worker.fetch(req(path, { headers: { cookie, accept: "text/html" } }), env());
      assert.equal(denied.status, 403, "unimplemented/reserved route must not reach SPA fallback: " + path);
    }

    const [cookieName, sessionToken] = cookie.split("=");
    const [sessionBody, sessionSignature] = sessionToken.split(".");
    const tamperedSignature = (sessionSignature[0] === "A" ? "B" : "A") + sessionSignature.slice(1);
    const tamperedCookie = cookieName + "=" + sessionBody + "." + tamperedSignature;
    assert.equal((await worker.fetch(req("/whoami", { headers: { cookie: tamperedCookie } }), env())).status, 401);
    assert.equal((await worker.fetch(req("/logout", { method: "POST", headers: {
      cookie, origin: ORIGIN, "x-csrf-token": "incorrect"
    } }), env())).status, 403);
    assert.equal((await worker.fetch(req("/logout", { method: "POST", headers: {
      cookie, origin: "https://evil.example", "x-csrf-token": body.csrf_token
    } }), env())).status, 403);
    const logout = await worker.fetch(req("/logout", { method: "POST", headers: {
      cookie, origin: ORIGIN, "x-csrf-token": body.csrf_token
    } }), env());
    assert.equal(logout.status, 200);
    assert.equal((await logout.json()).logged_out, true);
    assert.match(logout.headers.get("set-cookie"), /Max-Age=0/);
  } finally { globalThis.fetch = originalFetch; }
});

test("valid Firebase ID token is accepted when auth_time is older than 24 hours", async () => {
  const { token, jwk } = await signedToken({ auth_time: now() - 7 * 24 * 60 * 60 });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).includes("service_accounts/v1/jwk/")) return Response.json({ keys: [jwk] });
    if (String(url).includes("/documents/devstudio_users/")) {
      return Response.json({ fields: { active: { booleanValue: true },
        role: { stringValue: "admin" }, email: { stringValue: EMAIL } } });
    }
    throw new Error("unexpected upstream " + url);
  };
  try {
    const response = await worker.fetch(req("/session", { method: "POST", headers: {
      origin: ORIGIN, "content-type": "application/json"
    }, body: JSON.stringify({ idToken: token }) }), env());
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { authenticated: true, role: "admin" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("missing, inactive, or unlisted Firestore access is denied", async () => {
  const { token, jwk } = await signedToken();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).includes("service_accounts/v1/jwk/")) return Response.json({ keys: [jwk] });
    if (String(url).includes("/documents/devstudio_users/")) return new Response("{}", { status: 404 });
    throw new Error("unexpected upstream");
  };
  try {
    const response = await worker.fetch(req("/session", { method: "POST", headers: {
      origin: ORIGIN, "content-type": "application/json"
    }, body: JSON.stringify({ idToken: token }) }), env());
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("set-cookie"), null);
  } finally { globalThis.fetch = originalFetch; }
});

test("session denial emits a privacy-safe Firestore diagnostic reason", async () => {
  const { token, jwk } = await signedToken();
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const diagnostics = [];
  console.warn = (...args) => diagnostics.push(args.join(" "));
  globalThis.fetch = async url => {
    if (String(url).includes("service_accounts/v1/jwk/")) return Response.json({ keys: [jwk] });
    if (String(url).includes("/documents/devstudio_users/")) return new Response("{}", { status: 404 });
    throw new Error("unexpected upstream");
  };
  try {
    const response = await worker.fetch(req("/session", { method: "POST", headers: {
      origin: ORIGIN, "content-type": "application/json"
    }, body: JSON.stringify({ idToken: token }) }), env());
    assert.equal(response.status, 401);
    assert.ok(diagnostics.some(line => line.includes("firestore_allowlist") &&
      line.includes("allowlist_document_not_found")));
    assert.doesNotMatch(diagnostics.join(" "), /token|cookie|firebase-owner-uid-123|owner@example\.test/i);
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
  }
});

test("session endpoint rejects cross-origin and non-JSON requests", async () => {
  const cross = await worker.fetch(req("/session", { method: "POST", headers: {
    origin: "https://evil.example", "content-type": "application/json"
  }, body: "{}" }), env());
  assert.equal(cross.status, 403);
  const wrongType = await worker.fetch(req("/session", { method: "POST", headers: {
    origin: ORIGIN, "content-type": "text/plain"
  }, body: "{}" }), env());
  assert.equal(wrongType.status, 415);
});

test("anonymous requests cannot retrieve any static asset and operational routes stay denied", async () => {
  const bindings = env();
  const root = await worker.fetch(req("/", { headers: { accept: "text/html" } }), bindings);
  assert.equal(root.status, 302);
  assert.equal(root.headers.get("location"), ORIGIN + "/login");
  for (const path of ["/index.html", "/assets/app.js", "/api/build"]) {
    const response = await worker.fetch(req(path), bindings);
    assert.equal(response.status, 401, path);
  }
});


test("Firebase ID token with wrong audience, expired lifetime, or unverified email is rejected", async () => {
  const originalFetch = globalThis.fetch;
  const { jwk } = await signedToken();
  globalThis.fetch = async url => {
    if (String(url).includes("service_accounts/v1/jwk/")) return Response.json({ keys: [jwk] });
    throw new Error("Firestore must not be called for invalid token claims");
  };
  try {
    for (const overrides of [
      { aud: "another-project" },
      { exp: now() - 1 },
      { email_verified: false }
    ]) {
      const { token } = await signedToken(overrides);
      const response = await worker.fetch(req("/session", { method: "POST", headers: {
        origin: ORIGIN, "content-type": "application/json"
      }, body: JSON.stringify({ idToken: token }) }), env());
      assert.equal(response.status, 401);
      assert.equal(response.headers.get("set-cookie"), null);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test("Firestore allow-list denies inactive users, unsupported roles, and email mismatches", async () => {
  const originalFetch = globalThis.fetch;
  const { jwk } = await signedToken();
  globalThis.fetch = async url => {
    if (String(url).includes("service_accounts/v1/jwk/")) return Response.json({ keys: [jwk] });
    throw new Error("unexpected upstream " + url);
  };
  try {
    for (const mode of ["inactive", "role", "email"]) {
      const { token } = await signedToken();
      const originalUrl = globalThis.fetch;
      globalThis.fetch = async url => {
        if (String(url).includes("documents/devstudio_users/")) {
          const fields = mode === "inactive"
            ? { active: { booleanValue: false }, role: { stringValue: "admin" }, email: { stringValue: EMAIL } }
            : mode === "role"
              ? { active: { booleanValue: true }, role: { stringValue: "owner" }, email: { stringValue: EMAIL } }
              : { active: { booleanValue: true }, role: { stringValue: "admin" }, email: { stringValue: "other@example.test" } };
          return Response.json({ fields });
        }
        return originalUrl(url);
      };
      const response = await worker.fetch(req("/session", { method: "POST", headers: {
        origin: ORIGIN, "content-type": "application/json"
      }, body: JSON.stringify({ idToken: token }) }), env());
      assert.equal(response.status, 401, mode);
      assert.equal(response.headers.get("set-cookie"), null);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test("session endpoint rejects oversized payloads before token verification", async () => {
  const response = await worker.fetch(req("/session", { method: "POST", headers: {
    origin: ORIGIN, "content-type": "application/json"
  }, body: JSON.stringify({ idToken: "x".repeat(12001) }) }), env());
  assert.equal(response.status, 413);
});

async function syntheticSessionCookie(overrides = {}) {
  const issued = now();
  const payload = {
    uid: UID,
    email: EMAIL,
    role: "admin",
    iat: issued,
    exp: issued + 900,
    csrf: "synthetic-csrf-token-value-at-least-32-bytes",
    ...overrides
  };
  const body = b64(payload);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return "devstudio_session=" + body + "." + Buffer.from(signature).toString("base64url");
}

test("expired, future-issued, and overlong sessions are rejected", async () => {
  const issued = now();
  const cases = [
    { name: "expired", payload: { iat: issued - 30 * 24 * 60 * 60 - 1, exp: issued - 1 } },
    { name: "issued too far in the future", payload: { iat: issued + 120, exp: issued + 1020 } },
    { name: "lifetime exceeds 30 days", payload: { iat: issued, exp: issued + 30 * 24 * 60 * 60 + 1 } }
  ];
  for (const item of cases) {
    const cookie = await syntheticSessionCookie(item.payload);
    const response = await worker.fetch(req("/whoami", { headers: { cookie } }), env());
    assert.equal(response.status, 401, item.name);
  }
});

test("duplicate session cookies are rejected rather than choosing one", async () => {
  const cookie = await syntheticSessionCookie();
  const response = await worker.fetch(req("/whoami", {
    headers: { cookie: cookie + "; " + cookie }
  }), env());
  assert.equal(response.status, 401);
});


function ownerAuthBindings(extra = {}) {
  return env({
    DEVSTUDIO_OWNER_EMAIL: EMAIL,
    AUTH_RATE_LIMITER: { async limit({ key }) { return { success: true }; } },
    ...extra
  });
}
function ownerAuthRequest(path, body, headers = {}) {
  return req(path, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json",
    "cf-connecting-ip": "203.0.113.10", ...headers }, body: JSON.stringify(body) });
}

test("owner login proxies Firebase credentials and issues only the HttpOnly DevStudio session", async () => {
  const { token, jwk } = await signedToken();
  const originalFetch = globalThis.fetch;
  const rateKeys = [];
  globalThis.fetch = async (url, options = {}) => {
    const value = String(url);
    if (value.includes("identitytoolkit.googleapis.com") && value.includes("signInWithPassword"))
      return Response.json({ idToken: token, email: EMAIL, localId: UID });
    if (value.includes("identitytoolkit.googleapis.com") && value.includes("accounts:lookup"))
      return Response.json({ users: [{ localId: UID, email: EMAIL, emailVerified: true }] });
    if (value.includes("service_accounts/v1/jwk/"))
      return Response.json({ keys: [jwk] }, { headers: { "cache-control": "public, max-age=3600" } });
    if (value.includes("/documents/devstudio_users/"))
      return Response.json({ fields: { active: { booleanValue: true }, role: { stringValue: "admin" }, email: { stringValue: EMAIL } } });
    throw new Error("unexpected upstream");
  };
  const bindings = ownerAuthBindings({ AUTH_RATE_LIMITER: { async limit({ key }) { rateKeys.push(key); return { success: true }; } } });
  try {
    const response = await worker.fetch(ownerAuthRequest("/auth/login", { username: "palapa", password: "test-password" }), bindings);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { authenticated: true, role: "admin" });
    assert.match(response.headers.get("set-cookie"), /HttpOnly/);
    assert.ok(rateKeys.includes("owner-auth:ip:203.0.113.10"));
    assert.ok(rateKeys.includes("owner-auth:action:login"));
  } finally { globalThis.fetch = originalFetch; }
});

test("malformed login identity returns 401 for readiness probe without Firebase lookup", async () => {
  const originalFetch = globalThis.fetch;
  let providerCalled = false;
  globalThis.fetch = async () => { providerCalled = true; throw new Error("Firebase must not be called"); };
  try {
    const response = await worker.fetch(ownerAuthRequest("/auth/login", {
      username: "__devstudio_readiness_probe__", password: "not-a-real-credential"
    }), ownerAuthBindings());
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "unauthorized" });
    assert.equal(providerCalled, false);
  } finally { globalThis.fetch = originalFetch; }
});

test("tester email login is authenticated by Firebase and receives only its Firestore read-only role", async () => {
  const testerEmail = "tester@example.test";
  const { token, jwk } = await signedToken({ email: testerEmail });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const value = String(url);
    if (value.includes("identitytoolkit.googleapis.com") && value.includes("signInWithPassword")) {
      const body = JSON.parse(options.body || "{}");
      assert.equal(body.email, testerEmail);
      return Response.json({ idToken: token, email: testerEmail, localId: UID });
    }
    if (value.includes("identitytoolkit.googleapis.com") && value.includes("accounts:lookup"))
      return Response.json({ users: [{ localId: UID, email: testerEmail, emailVerified: true }] });
    if (value.includes("service_accounts/v1/jwk/"))
      return Response.json({ keys: [jwk] }, { headers: { "cache-control": "public, max-age=3600" } });
    if (value.includes("/documents/devstudio_users/"))
      return Response.json({ fields: { active: { booleanValue: true },
        role: { stringValue: "tester_readonly" }, email: { stringValue: testerEmail } } });
    throw new Error("unexpected upstream");
  };
  try {
    const response = await worker.fetch(ownerAuthRequest("/auth/login", {
      username: testerEmail, password: "tester-password"
    }), ownerAuthBindings());
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { authenticated: true, role: "tester_readonly" });
    assert.match(response.headers.get("set-cookie"), /HttpOnly/);
  } finally { globalThis.fetch = originalFetch; }
});

test("tester email cannot invoke owner password reset or email-change operations", async () => {
  const originalFetch = globalThis.fetch;
  let providerCalled = false;
  globalThis.fetch = async () => { providerCalled = true; throw new Error("must not call Firebase"); };
  try {
    for (const path of ["/auth/password-reset", "/auth/change-email"]) {
      const response = await worker.fetch(ownerAuthRequest(path, {
        username: "tester@example.test", password: "tester-password", newEmail: "other@gmail.com"
      }), ownerAuthBindings());
      assert.equal(response.status, 401);
    }
    assert.equal(providerCalled, false);
  } finally { globalThis.fetch = originalFetch; }
});

test("owner login sends verification for an unverified existing identity without returning its email", async () => {
  const { token } = await signedToken();
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const value = String(url); const body = JSON.parse(options.body || "{}"); calls.push({ value, body });
    if (value.includes("signInWithPassword")) return Response.json({ idToken: token, email: EMAIL, localId: UID });
    if (value.includes("accounts:lookup")) return Response.json({ users: [{ localId: UID, email: EMAIL, emailVerified: false }] });
    if (value.includes("sendOobCode")) return Response.json({ email: EMAIL });
    throw new Error("unexpected upstream");
  };
  try {
    const response = await worker.fetch(ownerAuthRequest("/auth/login", { username: "palapa", password: "test-password" }), ownerAuthBindings());
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "email_not_verified" });
    assert.equal(calls.filter(call => call.value.includes("sendOobCode"))[0].body.requestType, "VERIFY_EMAIL");
  } finally { globalThis.fetch = originalFetch; }
});

test("failed Firebase verification email stays locked and logs only a safe provider reason", async () => {
  const { token } = await signedToken();
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const diagnostics = [];
  console.warn = (...args) => diagnostics.push(args.join(" "));
  globalThis.fetch = async (url, options = {}) => {
    const value = String(url);
    if (value.includes("signInWithPassword")) return Response.json({ idToken: token, email: EMAIL, localId: UID });
    if (value.includes("accounts:lookup")) return Response.json({ users: [{ localId: UID, email: EMAIL, emailVerified: false }] });
    if (value.includes("sendOobCode")) return Response.json({
      error: { code: 400, message: "OPERATION_NOT_ALLOWED : Email action is disabled" }
    }, { status: 400 });
    throw new Error("unexpected upstream");
  };
  try {
    const response = await worker.fetch(ownerAuthRequest("/auth/login", {
      username: "palapa", password: "test-password"
    }), ownerAuthBindings());
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "email_not_verified", verification_sent: false });
    assert.ok(diagnostics.some(line => line.includes("firebase_verification_email_rejected_or_unavailable") &&
      line.includes("operation_not_allowed")));
    assert.doesNotMatch(diagnostics.join(" "), /Email action is disabled|owner@example|test-password|idToken/i);
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
  }
});

test("owner password reset is proxied and never returns the destination email", async () => {
  const originalFetch = globalThis.fetch; let requestBody;
  globalThis.fetch = async (url, options = {}) => { requestBody = JSON.parse(options.body); return Response.json({ email: EMAIL }); };
  try {
    const response = await worker.fetch(ownerAuthRequest("/auth/password-reset", { username: "palapa" }), ownerAuthBindings());
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { sent: true });
    assert.equal(requestBody.requestType, "PASSWORD_RESET");
    assert.equal(requestBody.email, EMAIL);
  } finally { globalThis.fetch = originalFetch; }
});

test("owner authentication fails closed without its dedicated limiter or owner secret", async () => {
  const request = ownerAuthRequest("/auth/login", { username: "palapa", password: "test-password" });
  assert.equal((await worker.fetch(request, env({ DEVSTUDIO_OWNER_EMAIL: EMAIL }))).status, 503);
  assert.equal((await worker.fetch(request, env({ AUTH_RATE_LIMITER: { async limit() { return { success: true }; } } }))).status, 503);
});

test("owner authentication rejects cross-origin requests before provider access", async () => {
  const response = await worker.fetch(ownerAuthRequest("/auth/login", { username: "palapa", password: "test-password" }, { origin: "https://evil.example" }), ownerAuthBindings());
  assert.equal(response.status, 403);
});
