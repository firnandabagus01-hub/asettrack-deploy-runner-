const JWKS_URL = "https://token.actions.githubusercontent.com/.well-known/jwks";
const MAX_TOKEN_CHARS = 8192;
const MAX_JWKS_BYTES = 32768;

function decodeBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("github_oidc_encoding_invalid");
  }
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

function decodeJsonPart(value) {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decodeBase64Url(value)));
}

function reject(reason) {
  return { ok: false, reason };
}

async function readBoundedText(response, maximum) {
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > maximum) throw new Error("jwks_too_large");
  if (!response.body?.getReader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maximum) throw new Error("jwks_too_large");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximum) {
        await reader.cancel();
        throw new Error("jwks_too_large");
      }
      chunks.push(value);
    }
  } finally { try { reader.releaseLock(); } catch {} }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function validClaims(claims, expected, nowSeconds) {
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) return false;
  if (claims.iss !== "https://token.actions.githubusercontent.com") return false;
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(expected.audience)) return false;
  if (!Number.isSafeInteger(claims.exp) || claims.exp <= nowSeconds) return false;
  if (!Number.isSafeInteger(claims.iat) || claims.iat > nowSeconds + 60 || claims.iat < nowSeconds - 600) return false;
  if (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > nowSeconds + 30)) return false;

  const exact = [
    ["repository", expected.repository],
    ["repository_id", expected.repositoryId],
    ["repository_owner_id", expected.ownerId],
    ["ref", expected.ref],
    ["workflow_ref", expected.workflowRef],
    ["runner_environment", "github-hosted"],
    ["environment", expected.environment]
  ];
  for (const [key, value] of exact) {
    if (typeof value !== "string" || !value || claims[key] !== value) return false;
  }
  const allowedEvents = Array.isArray(expected.eventNames) ? expected.eventNames : [expected.eventName || "workflow_dispatch"];
  if (!allowedEvents.length || allowedEvents.some(value => typeof value !== "string" || !value) ||
      !allowedEvents.includes(claims.event_name)) return false;
  // The workflow path is pinned; the commit SHA is dynamic across trusted main updates.
  // Require a well-formed signed SHA and optionally enforce a pin when one is configured.
  if (typeof claims.workflow_sha !== "string" || !/^[a-f0-9]{40}$/.test(claims.workflow_sha)) return false;
  if (expected.workflowSha != null && claims.workflow_sha !== expected.workflowSha) return false;
  if (!/^[0-9]+$/.test(String(claims.run_id || "")) ||
      !/^[0-9]+$/.test(String(claims.run_attempt || ""))) return false;
  const [repositoryOwner, repositoryName] = expected.repository.split("/");
  if (!repositoryOwner || !repositoryName) return false;
  // GitHub now emits immutable subject claims that bind owner and repository IDs.
  const immutableSubject = "repo:" + repositoryOwner + "@" + expected.ownerId + "/" +
    repositoryName + "@" + expected.repositoryId + ":environment:" + expected.environment;
  // GitHub's immutable subject rollout is not yet uniform across every
  // Actions issuer. Accept the legacy subject only because repository,
  // repository_id, and repository_owner_id have already been pinned above.
  const legacySubject = "repo:" + expected.repository + ":environment:" + expected.environment;
  if (claims.sub !== immutableSubject && claims.sub !== legacySubject) return false;
  return true;
}

/**
 * Verify a GitHub Actions OIDC JWT using GitHub's fixed JWKS origin.
 * Expected values must come from trusted Worker configuration, never request data.
 */
export async function verifyGitHubActionsOidcToken({
  token, expected, nowSeconds = Math.floor(Date.now() / 1000),
  fetchImpl = fetch, timeoutMs = 5000
}) {
  if (typeof token !== "string" || token.length < 100 || token.length > MAX_TOKEN_CHARS ||
      typeof expected !== "object" || !expected ||
      typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1000 || timeoutMs > 10000) return reject("github_oidc_configuration_invalid");

  const requiredExpected = ["audience", "repository", "repositoryId", "ownerId",
    "ref", "workflowRef", "environment"];
  if (requiredExpected.some(key => typeof expected[key] !== "string" || !expected[key]) ||
      !/^[0-9]+$/.test(expected.repositoryId) || !/^[0-9]+$/.test(expected.ownerId) ||
      (expected.workflowSha != null && (typeof expected.workflowSha !== "string" ||
        !/^[a-f0-9]{40}$/.test(expected.workflowSha)))) return reject("github_oidc_configuration_invalid");

  const parts = token.split(".");
  if (parts.length !== 3) return reject("github_oidc_token_malformed");
  let header, claims, signature;
  try {
    header = decodeJsonPart(parts[0]);
    claims = decodeJsonPart(parts[1]);
    signature = decodeBase64Url(parts[2]);
  } catch { return reject("github_oidc_token_malformed"); }
  // GitHub may add non-critical JOSE metadata (for example x5t) to the
  // protected header. Accept extensions, but never accept a different
  // signing algorithm or unsupported critical-header semantics.
  if (!header || typeof header !== "object" || Array.isArray(header) ||
      header.alg !== "RS256" || typeof header.kid !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(header.kid) ||
      (header.typ !== undefined && header.typ !== "JWT") ||
      header.crit !== undefined || header.b64 === false)
    return reject("github_oidc_algorithm_rejected");
  if (!validClaims(claims, expected, nowSeconds))
    return reject("github_oidc_claims_rejected");

  try {
    const response = await fetchImpl(JWKS_URL, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response?.ok) return reject("github_oidc_jwks_unavailable");
    const body = await readBoundedText(response, MAX_JWKS_BYTES);
    const jwks = JSON.parse(body);
    if (!Array.isArray(jwks?.keys) || jwks.keys.length < 1 || jwks.keys.length > 16)
      return reject("github_oidc_jwks_invalid");
    const matches = jwks.keys.filter(key => key?.kid === header.kid && key.kty === "RSA" &&
      key.use === "sig" && key.alg === "RS256");
    if (matches.length !== 1) return reject("github_oidc_signing_key_unknown");
    const publicKey = await crypto.subtle.importKey(
      "jwk", matches[0], { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]
    );
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5", publicKey, signature,
      new TextEncoder().encode(parts[0] + "." + parts[1])
    );
    if (!valid) return reject("github_oidc_signature_invalid");
    return {
      ok: true,
      value: Object.freeze({
        repository: claims.repository,
        repositoryId: claims.repository_id,
        ownerId: claims.repository_owner_id,
        ref: claims.ref,
        workflowRef: claims.workflow_ref,
        workflowSha: claims.workflow_sha,
        runId: claims.run_id,
        runAttempt: claims.run_attempt,
        environment: claims.environment
      })
    };
  } catch {
    return reject("github_oidc_verification_unavailable");
  }
}
