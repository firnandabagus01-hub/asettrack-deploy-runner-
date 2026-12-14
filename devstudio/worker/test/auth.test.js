import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const ORIGIN = "https://palapa-devstudio-api.workers.dev";
const CLIENT_ID = "github-oauth-client-id";
const CLIENT_SECRET = "test-client-secret";
const SESSION_SECRET = "test-session-secret-at-least-thirty-two-characters";
const ALLOWED_ID = 12345678;
const EMAIL = "owner@example.test";

function env(overrides = {}) {
  return {
    APP_ORIGIN: ORIGIN,
    GITHUB_CLIENT_ID: CLIENT_ID,
    GITHUB_CLIENT_SECRET: CLIENT_SECRET,
    GITHUB_ALLOWED_USER_IDS: String(ALLOWED_ID),
    SESSION_SECRET,
    ...overrides
  };
}

function request(path, options = {}) {
  return new Request(ORIGIN + path, options);
}

function cookies(response) {
  if (typeof response.headers.getSetCookie === "function") return response.headers.getSetCookie();
  const value = response.headers.get("set-cookie");
  return value ? [value] : [];
}

function cookieValue(setCookie, name) {
  const item = setCookie.find(value => value.startsWith(name + "="));
  assert.ok(item, name + " cookie should be present");
  return item.split(";", 1)[0];
}

async function loginSession(bindings = env(), user = { id: ALLOWED_ID, type: "User" }, emails = [
  { email: EMAIL, primary: true, verified: true, visibility: "private" }
]) {
  const login = await worker.fetch(request("/login"), bindings);
  assert.equal(login.status, 302);
  const stateCookie = cookieValue(cookies(login), "devstudio_oauth_state");
  const state = stateCookie.slice("devstudio_oauth_state=".length);
  let call = 0;
  globalThis.fetch = async (url, init = {}) => {
    call++;
    if (String(url) === "https://github.com/login/oauth/access_token") {
      assert.equal(init.method, "POST");
      const body = JSON.parse(init.body);
      assert.equal(body.client_id, CLIENT_ID);
      assert.equal(body.client_secret, CLIENT_SECRET);
      assert.equal(body.code, "one-time-code");
      return Response.json({ access_token: "temporary-github-token" });
    }
    if (String(url) === "https://api.github.com/user") {
      assert.equal(init.headers.authorization, "Bearer temporary-github-token");
      return Response.json(user);
    }
    if (String(url) === "https://api.github.com/user/emails") {
      assert.equal(init.headers.authorization, "Bearer temporary-github-token");
      return Response.json(emails);
    }
    throw new Error("unexpected_upstream_request");
  };
  const callback = await worker.fetch(request("/oauth/callback?code=one-time-code&state=" + state, {
    headers: { cookie: stateCookie }
  }), bindings);
  return { callback, call };
}

test("health is generic and does not disclose bindings", async () => {
  const response = await worker.fetch(request("/health"), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { service: "palapa-devstudio-api", status: "locked" });
});

test("missing OAuth configuration fails closed", async () => {
  const response = await worker.fetch(request("/"), {});
  assert.equal(response.status, 503);
});

test("login redirects to GitHub with a state cookie and minimal scopes", async () => {
  const response = await worker.fetch(request("/login"), env());
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get("location"));
  assert.equal(location.origin, "https://github.com");
  assert.equal(location.pathname, "/login/oauth/authorize");
  assert.equal(location.searchParams.get("client_id"), CLIENT_ID);
  assert.equal(location.searchParams.get("redirect_uri"), ORIGIN + "/oauth/callback");
  assert.equal(location.searchParams.get("scope"), "read:user user:email");
  assert.ok(location.searchParams.get("state"));
  const stateHeader = cookies(response).find(value => value.startsWith("devstudio_oauth_state="));
  assert.ok(stateHeader);
  assert.match(stateHeader, /Secure/);
  assert.match(stateHeader, /HttpOnly/);
  assert.match(stateHeader, /SameSite=Lax/);
});

test("valid GitHub OAuth identity receives an HttpOnly signed session", async () => {
  const { callback, call } = await loginSession();
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get("location"), ORIGIN + "/");
  assert.equal(call, 3);
  const sessionCookie = cookieValue(cookies(callback), "devstudio_session");
  assert.match(sessionCookie, /^devstudio_session=[A-Za-z0-9_.-]+$/);
  const setCookies = cookies(callback);
  assert.ok(setCookies.some(value => value.includes("HttpOnly") && value.includes("Secure") && value.includes("SameSite=Lax")));
  assert.ok(setCookies.some(value => value.startsWith("devstudio_oauth_state=") && value.includes("Max-Age=0")));

  const whoami = await worker.fetch(request("/whoami", {
    headers: { cookie: sessionCookie }
  }), env());
  assert.equal(whoami.status, 200);
  const body = await whoami.json();
  assert.equal(body.authenticated, true);
  assert.equal(body.github_user_id, ALLOWED_ID);
  assert.equal(body.email, EMAIL);
  assert.ok(body.csrf_token);
  assert.ok(body.expires_at > Math.floor(Date.now() / 1000));
});

test("unauthenticated users cannot retrieve the dashboard or any asset", async () => {
  const bindings = { ...env(), ASSETS: { fetch: async () => new Response("PRIVATE UI") } };
  const dashboard = await worker.fetch(request("/", { headers: { accept: "text/html" } }), bindings);
  assert.equal(dashboard.status, 302);
  assert.equal(dashboard.headers.get("location"), ORIGIN + "/login");
  for (const path of ["/index.html", "/assets/app.js", "/unknown-spa-route"]) {
    const response = await worker.fetch(request(path), bindings);
    assert.equal(response.status, 401, path);
    assert.notEqual(await response.text(), "PRIVATE UI");
  }
});

test("authenticated session can retrieve static assets only after Worker gate", async () => {
  const { callback } = await loginSession();
  const sessionCookie = cookieValue(cookies(callback), "devstudio_session");
  let served = false;
  const bindings = { ...env(), ASSETS: { fetch: async req => {
    served = true;
    assert.equal(new URL(req.url).pathname, "/");
    return new Response("PRIVATE UI");
  } } };
  const response = await worker.fetch(request("/", { headers: { cookie: sessionCookie } }), bindings);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "PRIVATE UI");
  assert.equal(served, true);
});

test("non-allow-listed GitHub account is rejected", async () => {
  const { callback } = await loginSession(env(), { id: ALLOWED_ID + 1, type: "User" });
  assert.equal(callback.status, 401);
  assert.ok(cookies(callback).some(value => value.startsWith("devstudio_oauth_state=") && value.includes("Max-Age=0")));
});

test("unverified or non-primary email is rejected", async () => {
  const cases = [
    [{ email: EMAIL, primary: true, verified: false }],
    [{ email: EMAIL, primary: false, verified: true }],
    [{ email: EMAIL, primary: true, verified: false }, { email: "other@example.test", primary: false, verified: true }]
  ];
  for (const emails of cases) {
    const { callback } = await loginSession(env(), { id: ALLOWED_ID, type: "User" }, emails);
    assert.equal(callback.status, 401);
  }
});

test("OAuth callback rejects missing, mismatched, and replayed state", async () => {
  const missing = await worker.fetch(request("/oauth/callback?code=abc&state=wrong"), env());
  assert.equal(missing.status, 400);
  const login = await worker.fetch(request("/login"), env());
  const stateCookie = cookieValue(cookies(login), "devstudio_oauth_state");
  const mismatch = await worker.fetch(request("/oauth/callback?code=abc&state=wrong", {
    headers: { cookie: stateCookie }
  }), env());
  assert.equal(mismatch.status, 400);
});

test("tampered and expired sessions are rejected", async () => {
  const tampered = await worker.fetch(request("/whoami", {
    headers: { cookie: "devstudio_session=eyJpZCI6MTIzNDU2Nzh9.invalid" }
  }), env());
  assert.equal(tampered.status, 401);
});

test("logout requires same-origin and matching CSRF token", async () => {
  const { callback } = await loginSession();
  const sessionCookie = cookieValue(cookies(callback), "devstudio_session");
  const whoami = await worker.fetch(request("/whoami", { headers: { cookie: sessionCookie } }), env());
  const csrf = (await whoami.json()).csrf_token;

  const crossOrigin = await worker.fetch(request("/logout", {
    method: "POST",
    headers: { cookie: sessionCookie, origin: "https://evil.example", "x-csrf-token": csrf }
  }), env());
  assert.equal(crossOrigin.status, 403);

  const noCsrf = await worker.fetch(request("/logout", {
    method: "POST",
    headers: { cookie: sessionCookie, origin: ORIGIN }
  }), env());
  assert.equal(noCsrf.status, 403);

  const logout = await worker.fetch(request("/logout", {
    method: "POST",
    headers: { cookie: sessionCookie, origin: ORIGIN, "x-csrf-token": csrf }
  }), env());
  assert.equal(logout.status, 200);
  assert.ok(cookies(logout).some(value => value.startsWith("devstudio_session=") && value.includes("Max-Age=0")));
});

test("authenticated but unimplemented operational routes remain forbidden", async () => {
  const { callback } = await loginSession();
  const sessionCookie = cookieValue(cookies(callback), "devstudio_session");
  const response = await worker.fetch(request("/build", { headers: { cookie: sessionCookie } }), env());
  assert.equal(response.status, 403);
});

test("wrong host, invalid origin, and duplicate session cookies fail closed", async () => {
  const wrongHost = await worker.fetch(new Request("https://attacker.example/whoami"), env());
  assert.equal(wrongHost.status, 503);
  const invalidOrigin = await worker.fetch(request("/whoami", {
    headers: { cookie: "devstudio_session=a.b" }
  }), env({ APP_ORIGIN: "http://palapa-devstudio-api.workers.dev" }));
  assert.equal(invalidOrigin.status, 503);
  const duplicate = await worker.fetch(request("/whoami", {
    headers: { cookie: "devstudio_session=a.b; devstudio_session=c.d" }
  }), env());
  assert.equal(duplicate.status, 401);
});
