import test from "node:test";
import assert from "node:assert/strict";
import { createSign, generateKeyPairSync, webcrypto } from "node:crypto";
import worker from "../src/index.js";

globalThis.crypto = webcrypto;

const TEAM = "https://palapa-devstudio.cloudflareaccess.com";
const AUD = "devstudio-test-audience";
const EMAIL = "owner@example.test";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test-key", alg: "RS256", use: "sig" };

function b64url(value) {
  return Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
}
function token(claimOverrides = {}, signingKey = privateKey) {
  const header = b64url({ alg: "RS256", typ: "JWT", kid: "test-key" });
  const now = Math.floor(Date.now() / 1000);
  const payload = b64url({
    iss: TEAM + "/",
    aud: AUD,
    sub: "test-subject",
    email: EMAIL,
    exp: now + 300,
    nbf: now - 5,
    ...claimOverrides
  });
  const input = header + "." + payload;
  const signer = createSign("RSA-SHA256");
  signer.update(input);
  signer.end();
  return input + "." + signer.sign(signingKey).toString("base64url");
}
function env(overrides = {}) {
  return {
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
    DEVSTUDIO_ALLOWED_EMAILS: EMAIL,
    ...overrides
  };
}
async function call(jwt, bindings = env(), path = "/whoami") {
  globalThis.fetch = async () => new Response(JSON.stringify({ keys: [jwk] }), {
    status: 200, headers: { "content-type": "application/json" }
  });
  const headers = jwt ? { "Cf-Access-Jwt-Assertion": jwt } : {};
  return worker.fetch(new Request("https://devstudio-api.test" + path, { headers }), bindings);
}

test("health is deliberately generic and does not require Access", async () => {
  const response = await call(null, {}, "/health");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { service: "palapa-devstudio-api", status: "locked" });
});

test("missing Access assertion is denied", async () => {
  assert.equal((await call(null)).status, 401);
});

test("valid signed Access assertion is accepted for whoami", async () => {
  const response = await call(token());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { authenticated: true, email: EMAIL });
});

test("missing server configuration fails closed", async () => {
  assert.equal((await call(token(), { ACCESS_TEAM_DOMAIN: TEAM })).status, 401);
});

test("wrong issuer, audience, expired, and not-yet-valid claims are denied", async (t) => {
  const cases = [
    ["wrong issuer", { iss: "https://attacker.example/" }],
    ["wrong audience", { aud: "another-app" }],
    ["expired", { exp: Math.floor(Date.now() / 1000) - 10 }],
    ["not yet valid", { nbf: Math.floor(Date.now() / 1000) + 120 }],
    ["not allow-listed", { email: "intruder@example.test" }]
  ];
  for (const [name, claims] of cases) {
    await t.test(name, async () => {
      assert.equal((await call(token(claims))).status, 401);
    });
  }
});

test("invalid signature and malformed JWT are denied", async () => {
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
  assert.equal((await call(token({}, other.privateKey))).status, 401);
  assert.equal((await call("not.a.valid.jwt")).status, 401);
});

test("unimplemented operational routes remain forbidden after authentication", async () => {
  assert.equal((await call(token(), env(), "/build")).status, 403);
});
