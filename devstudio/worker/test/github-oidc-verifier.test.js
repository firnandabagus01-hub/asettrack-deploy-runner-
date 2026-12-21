import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { verifyGitHubActionsOidcToken } from "../src/github-oidc-verifier.js";

globalThis.crypto ??= webcrypto;

const expected = {
  audience: "palapa-devstudio-staging",
  repository: "firnandabagus01-hub/asettrack-deploy-runner-",
  repositoryId: "1488826638",
  ownerId: "352497178",
  ref: "refs/heads/main",
  workflowRef: "firnandabagus01-hub/asettrack-deploy-runner-/.github/workflows/devstudio-b2-source-verification.yml@refs/heads/main",
  workflowSha: "a".repeat(40),
  environment: "staging"
};

const now = Math.floor(Date.now() / 1000);
const b64 = value => Buffer.from(value).toString("base64url");

async function fixture(overrides = {}, headerOverrides = {}) {
  const pair = await crypto.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256"
  }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  Object.assign(jwk, { kid: "github-key-1", use: "sig", alg: "RS256" });
  const header = { alg: "RS256", typ: "JWT", kid: "github-key-1", ...headerOverrides };
  const claims = {
    iss: "https://token.actions.githubusercontent.com",
    aud: expected.audience,
    exp: now + 300, iat: now, nbf: now - 1,
    repository: expected.repository,
    repository_id: expected.repositoryId,
    repository_owner_id: expected.ownerId,
    ref: expected.ref,
    workflow_ref: expected.workflowRef,
    workflow_sha: expected.workflowSha,
    event_name: "workflow_dispatch",
    runner_environment: "github-hosted",
    environment: "staging",
    run_id: "49600000000",
    run_attempt: "1",
    sub: "repo:firnandabagus01-hub@352497178/asettrack-deploy-runner-@1488826638:environment:staging",
    ...overrides
  };
  const unsigned = b64(JSON.stringify(header)) + "." + b64(JSON.stringify(claims));
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(unsigned)
  );
  const token = unsigned + "." + Buffer.from(signature).toString("base64url");
  const fetchImpl = async url => {
    assert.equal(url, "https://token.actions.githubusercontent.com/.well-known/jwks");
    return new Response(JSON.stringify({ keys: [jwk] }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  return { token, fetchImpl, pair };
}

test("accepts non-critical JOSE metadata while enforcing RS256", async () => {
  const f = await fixture({}, { x5t: "trusted-key-thumbprint-metadata" });
  const result = await verifyGitHubActionsOidcToken({
    token: f.token, expected, nowSeconds: now, fetchImpl: f.fetchImpl
  });
  assert.equal(result.ok, true);
  const wrongAlgorithm = await fixture({}, { alg: "HS256" });
  const rejected = await verifyGitHubActionsOidcToken({
    token: wrongAlgorithm.token, expected, nowSeconds: now,
    fetchImpl: wrongAlgorithm.fetchImpl
  });
  assert.equal(rejected.reason, "github_oidc_algorithm_rejected");
});

test("accepts a correctly signed GitHub-hosted staging workflow token bound to exact workflow identity", async () => {
  const f = await fixture();
  const result = await verifyGitHubActionsOidcToken({
    token: f.token, expected, nowSeconds: now, fetchImpl: f.fetchImpl
  });
  assert.equal(result.ok, true);
  assert.equal(result.value.repositoryId, expected.repositoryId);
  assert.equal(result.value.workflowSha, expected.workflowSha);
  assert.equal(result.value.runId, "49600000000");
});

test("rejects wrong audience, repository, owner, ref, workflow SHA, event, runner, and environment", async () => {
  const cases = [
    { aud: "wrong-audience" },
    { repository_id: "999" },
    { repository_owner_id: "999" },
    { ref: "refs/heads/attacker" },
    { workflow_sha: "b".repeat(40) },
    { event_name: "pull_request" },
    { runner_environment: "self-hosted" },
    { environment: "production" },
    { sub: "repo:attacker/other:environment:staging" },
    { sub: "repo:attacker@352497178/asettrack-deploy-runner-@1488826638:environment:staging" }
  ];
  for (const claims of cases) {
    const f = await fixture(claims);
    const result = await verifyGitHubActionsOidcToken({
      token: f.token, expected, nowSeconds: now, fetchImpl: f.fetchImpl
    });
    assert.equal(result.ok, false, JSON.stringify(claims));
    assert.match(result.reason, /^github_oidc_claim_/);
  }
});

test("accepts a newly committed version of the exact pinned B2 workflow without a mutable SHA setting", async () => {
  const f = await fixture({ workflow_sha: "c".repeat(40) });
  const { workflowSha, ...stableExpected } = expected;
  const result = await verifyGitHubActionsOidcToken({
    token: f.token, expected: stableExpected, nowSeconds: now, fetchImpl: f.fetchImpl
  });
  assert.equal(result.ok, true);
  assert.equal(result.value.workflowSha, "c".repeat(40));
  const wrongWorkflow = await fixture({ workflow_ref: "firnandabagus01-hub/asettrack-deploy-runner-/.github/workflows/other.yml@refs/heads/main" });
  const rejected = await verifyGitHubActionsOidcToken({
    token: wrongWorkflow.token, expected: stableExpected, nowSeconds: now, fetchImpl: wrongWorkflow.fetchImpl
  });
  assert.match(rejected.reason, /^github_oidc_claim_/);
});

test("rejects expired and not-yet-valid workflow tokens", async () => {
  for (const claims of [{ exp: now }, { iat: now + 61 }, { nbf: now + 31 }]) {
    const f = await fixture(claims);
    const result = await verifyGitHubActionsOidcToken({
      token: f.token, expected, nowSeconds: now, fetchImpl: f.fetchImpl
    });
    assert.equal(result.ok, false);
  }
});

test("rejects malformed tokens, unsupported algorithms, and invalid trusted configuration", async () => {
  assert.equal((await verifyGitHubActionsOidcToken({
    token: "not-a-jwt", expected, nowSeconds: now
  })).ok, false);
  const f = await fixture();
  assert.equal((await verifyGitHubActionsOidcToken({
    token: f.token, expected: { ...expected, workflowSha: "not-a-sha" },
    nowSeconds: now, fetchImpl: f.fetchImpl
  })).reason, "github_oidc_configuration_invalid");
});

test("rejects unknown JWKS keys and invalid signatures", async () => {
  const f = await fixture();
  const noKey = await verifyGitHubActionsOidcToken({
    token: f.token, expected, nowSeconds: now,
    fetchImpl: async () => new Response(JSON.stringify({ keys: [{ kty: "RSA", kid: "rotated-key", use: "sig", alg: "RS256", n: "AQ", e: "AQAB" }] }), { status: 200 })
  });
  assert.equal(noKey.reason, "github_oidc_signing_key_unknown");
  const parts = f.token.split(".");
  const alteredSignature = (parts[2][0] === "A" ? "B" : "A") + parts[2].slice(1);
  const changed = parts[0] + "." + parts[1] + "." + alteredSignature;
  const invalidSignature = await verifyGitHubActionsOidcToken({
    token: changed, expected, nowSeconds: now, fetchImpl: f.fetchImpl
  });
  assert.equal(invalidSignature.ok, false);
});


test("accepts scheduled polling only when the exact workflow explicitly allows schedule", async () => {
  const scheduled = await fixture({ event_name: "schedule" });
  const accepted = await verifyGitHubActionsOidcToken({
    token: scheduled.token,
    expected: { ...expected, eventNames: ["workflow_dispatch", "schedule"] },
    nowSeconds: now,
    fetchImpl: scheduled.fetchImpl
  });
  assert.equal(accepted.ok, true);
  const denied = await verifyGitHubActionsOidcToken({
    token: scheduled.token, expected, nowSeconds: now, fetchImpl: scheduled.fetchImpl
  });
  assert.equal(denied.ok, false);
  assert.match(denied.reason, /^github_oidc_claim_/);
});

test("accepts main push only when the exact workflow explicitly allows push", async () => {
  const pushed = await fixture({ event_name: "push" });
  const accepted = await verifyGitHubActionsOidcToken({
    token: pushed.token,
    expected: { ...expected, eventNames: ["workflow_dispatch", "push"] },
    nowSeconds: now,
    fetchImpl: pushed.fetchImpl
  });
  assert.equal(accepted.ok, true);
  const denied = await verifyGitHubActionsOidcToken({
    token: pushed.token, expected, nowSeconds: now, fetchImpl: pushed.fetchImpl
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, "github_oidc_claim_event_name");
});

test("accepts workflow_run only when the exact workflow explicitly allows it", async () => {
  const completed = await fixture({ event_name: "workflow_run" });
  const accepted = await verifyGitHubActionsOidcToken({
    token: completed.token,
    expected: { ...expected, eventNames: ["workflow_dispatch", "workflow_run"] },
    nowSeconds: now,
    fetchImpl: completed.fetchImpl
  });
  assert.equal(accepted.ok, true);
  const denied = await verifyGitHubActionsOidcToken({
    token: completed.token, expected, nowSeconds: now, fetchImpl: completed.fetchImpl
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, "github_oidc_claim_event_name");
});

test("accepts legacy GitHub environment subject only when immutable repository ID claims match", async () => {
  const legacy = await fixture({
    sub: "repo:firnandabagus01-hub/asettrack-deploy-runner-:environment:staging"
  });
  const accepted = await verifyGitHubActionsOidcToken({
    token: legacy.token, expected, nowSeconds: now, fetchImpl: legacy.fetchImpl
  });
  assert.equal(accepted.ok, true);
  const forged = await fixture({
    repository_id: "999",
    sub: "repo:firnandabagus01-hub/asettrack-deploy-runner-:environment:staging"
  });
  const rejected = await verifyGitHubActionsOidcToken({
    token: forged.token, expected, nowSeconds: now, fetchImpl: forged.fetchImpl
  });
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /^github_oidc_claim_/);
});

test("accepts GitHub subject serialization variants only with immutable identity and environment claims pinned", async () => {
  for (const sub of [
    "repo:firnandabagus01-hub/asettrack-deploy-runner-:environment:staging",
    "repo:firnandabagus01-hub@352497178/asettrack-deploy-runner-@1488826638:environment:staging"
  ]) {
    const f = await fixture({ sub });
    const result = await verifyGitHubActionsOidcToken({ token:f.token, expected, nowSeconds:now, fetchImpl:f.fetchImpl });
    assert.equal(result.ok, true);
  }
  const wrongEnvironment = await fixture({ sub:"repo:anything:environment:production" });
  const denied = await verifyGitHubActionsOidcToken({ token:wrongEnvironment.token, expected, nowSeconds:now, fetchImpl:wrongEnvironment.fetchImpl });
  assert.equal(denied.reason, "github_oidc_claim_subject_environment");
  const wrongRepo = await fixture({ repository_id:"999" });
  const repoDenied = await verifyGitHubActionsOidcToken({ token:wrongRepo.token, expected, nowSeconds:now, fetchImpl:wrongRepo.fetchImpl });
  assert.equal(repoDenied.reason, "github_oidc_claim_repository_id");
});
