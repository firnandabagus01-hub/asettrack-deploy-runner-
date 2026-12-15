import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { handleRunnerVerificationReport } from "../src/runner-verification-report-handler.js";
import { sha256Hex } from "../src/source-intake-contract.js";

globalThis.crypto ??= webcrypto;

const claimId = "11111111-1111-4111-8111-111111111111";
const sourceSha = "a".repeat(64);
const manifestSha = "b".repeat(64);
const claims = {
  repository: "firnandabagus01-hub/asettrack-deploy-runner-",
  repositoryId: "1488826638", runId: "49600000002", runAttempt: "1",
  workflowSha: "c".repeat(40)
};
const envBase = {
  DEVSTUDIO_API_ENABLED: "true", DEVSTUDIO_RUNNER_ENABLED: "true",
  SOURCE_ACCESS_TICKETS_READY: "true", SOURCE_INTAKE_LEDGER_READY: "true",
  DEVSTUDIO_OIDC_AUDIENCE: "palapa-devstudio-staging",
  DEVSTUDIO_GITHUB_REPOSITORY: claims.repository,
  DEVSTUDIO_GITHUB_REPOSITORY_ID: claims.repositoryId,
  DEVSTUDIO_GITHUB_OWNER_ID: "352497178",
  DEVSTUDIO_STAGING_WORKFLOW_REF: claims.repository + "/.github/workflows/devstudio-staging.yml@refs/heads/main",
  DEVSTUDIO_STAGING_WORKFLOW_SHA: claims.workflowSha,
  API_RATE_LIMITER: { limit: async () => ({ success: true }) }
};

function makeReport(overrides = {}) {
  return {
    archive_size: 100, entry_count: 12, expanded_bytes: 4000,
    expanded_bytes_limit: 250 * 1024 * 1024,
    manifest_sha256: manifestSha, ok: true, project_slug: "asettrack",
    report_status: "passed", revision_id: "rev-1",
    source_sha256: sourceSha, target: "website", verifier_version: "1.0.0",
    ...overrides
  };
}
function b64(bytes) { return Buffer.from(bytes).toString("base64url"); }

function makeDb({ row = null, batchResults = null } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        sql,
        bind(...params) {
          return {
            sql, params,
            first: async () => {
              calls.push({ kind: "first", sql, params });
              return row;
            }
          };
        }
      };
    },
    batch: async statements => {
      calls.push({ kind: "batch", statements });
      return batchResults || [
        { success: true, meta: { changes: 1 } },
        { success: true, meta: { changes: 1 } },
        { success: true, meta: { changes: 1 } }
      ];
    }
  };
}

function request(body, token = "x".repeat(120)) {
  return new Request("https://palapa-devstudio.firnanda-bagus01.workers.dev/internal/runner/verification-report", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
      "cf-connecting-ip": "203.0.113.30"
    },
    body: JSON.stringify(body)
  });
}

async function reportBody(report) {
  const raw = new TextEncoder().encode(JSON.stringify(report));
  return {
    claim_id: claimId, report_base64url: b64(raw),
    report_sha256: await sha256Hex(raw)
  };
}

function ticketRow(overrides = {}) {
  return {
    ticket_id: "verify-ticket", ticket_kind: "verify-download",
    run_id: claims.runId, run_attempt: 1,
    repository_id: claims.repositoryId, workflow_sha: claims.workflowSha,
    claim_id: claimId, project_id: "p1", revision_id: "rev-1",
    target: "website", source_sha256: sourceSha, manifest_sha256: manifestSha,
    archive_size: 100, verification_id: null, storage_status: "stored",
    slug: "asettrack", ...overrides
  };
}

test("verification report route is hard-locked by default", async () => {
  const DB = makeDb({ row: ticketRow() });
  const response = await handleRunnerVerificationReport({
    request: request(await reportBody(makeReport())),
    env: { ...envBase, DB },
    verifyOidc: async () => ({ ok: true, value: claims })
  });
  assert.equal(response.status, 503);
  assert.equal(DB.calls.length, 0);
});

test("records immutable attestation only for the consumed ticket and exact verified report", async () => {
  const DB = makeDb({ row: ticketRow() });
  const body = await reportBody(makeReport());
  const response = await handleRunnerVerificationReport({
    request: request(body),
    env: { ...envBase, DB }, ownerActivationRequired: false,
    verifyOidc: async ({ expected }) => {
      assert.equal(expected.workflowSha, claims.workflowSha);
      return { ok: true, value: claims };
    }
  });
  assert.equal(response.status, 201);
  const result = await response.json();
  assert.equal(result.status, "verified");
  assert.equal(result.revision_id, "rev-1");
  assert.equal(result.source_sha256, sourceSha);
  const batch = DB.calls.find(call => call.kind === "batch");
  assert.equal(batch.statements.length, 3);
  assert.match(batch.statements[0].sql, /INSERT INTO revision_verifications/);
  assert.match(batch.statements[1].sql, /UPDATE source_intake_claims/);
  assert.match(batch.statements[2].sql, /INSERT INTO audit_events/);
  assert.equal(batch.statements[0].params[5], body.report_sha256);
});

test("rejects report digest mismatch, unconsumed ticket, and mismatched source revision", async () => {
  const validBody = await reportBody(makeReport());
  const digestDb = makeDb({ row: ticketRow() });
  const badDigest = await handleRunnerVerificationReport({
    request: request({ ...validBody, report_sha256: "0".repeat(64) }),
    env: { ...envBase, DB: digestDb }, ownerActivationRequired: false,
    verifyOidc: async () => ({ ok: true, value: claims })
  });
  assert.equal(badDigest.status, 400);
  assert.equal(digestDb.calls.some(call => call.kind === "batch"), false);

  const unconsumedDb = makeDb({ row: null });
  const unconsumed = await handleRunnerVerificationReport({
    request: request(validBody), env: { ...envBase, DB: unconsumedDb },
    ownerActivationRequired: false, verifyOidc: async () => ({ ok: true, value: claims })
  });
  assert.equal(unconsumed.status, 403);

  const wrongDb = makeDb({ row: ticketRow({ source_sha256: "f".repeat(64) }) });
  const wrong = await handleRunnerVerificationReport({
    request: request(validBody), env: { ...envBase, DB: wrongDb },
    ownerActivationRequired: false, verifyOidc: async () => ({ ok: true, value: claims })
  });
  assert.equal(wrong.status, 409);
  assert.equal(wrongDb.calls.some(call => call.kind === "batch"), false);
});

test("rejects report from another OIDC workflow before reading D1", async () => {
  const DB = makeDb({ row: ticketRow() });
  const response = await handleRunnerVerificationReport({
    request: request(await reportBody(makeReport())),
    env: { ...envBase, DB }, ownerActivationRequired: false,
    verifyOidc: async () => ({ ok: false, reason: "github_oidc_claims_rejected" })
  });
  assert.equal(response.status, 401);
  assert.equal(DB.calls.length, 0);
});

test("rejects unsupported verifier version, extra report fields, and oversized expansion", async () => {
  for (const report of [
    makeReport({ verifier_version: "untrusted" }),
    makeReport({ injected: true }),
    makeReport({ expanded_bytes: 250 * 1024 * 1024 + 1 })
  ]) {
    const DB = makeDb({ row: ticketRow() });
    const response = await handleRunnerVerificationReport({
      request: request(await reportBody(report)),
      env: { ...envBase, DB }, ownerActivationRequired: false,
      verifyOidc: async () => ({ ok: true, value: claims })
    });
    assert.equal(response.status, 400);
    assert.equal(DB.calls.some(call => call.kind === "batch"), false);
  }
});
