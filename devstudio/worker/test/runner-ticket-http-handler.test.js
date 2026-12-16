import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  handleRunnerTicketRequest, handleRunnerSourceBundleRequest
} from "../src/runner-ticket-http-handler.js";
import { sha256Hex } from "../src/source-intake-contract.js";

globalThis.crypto ??= webcrypto;

const claimId = "11111111-1111-4111-8111-111111111111";
const sourceBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
const manifestBytes = new TextEncoder().encode('{"manifest_version":1,"project_slug":"asettrack"}');
const sourceSha = await sha256Hex(sourceBytes);
const manifestSha = await sha256Hex(manifestBytes);

const claims = {
  repository: "firnandabagus01-hub/asettrack-deploy-runner-",
  repositoryId: "1488826638",
  ownerId: "352497178",
  workflowSha: "a".repeat(40),
  runId: "49600000001",
  runAttempt: "1"
};

const envBase = {
  DEVSTUDIO_API_ENABLED: "true",
  DEVSTUDIO_RUNNER_ENABLED: "true",
  SOURCE_ACCESS_TICKETS_READY: "true",
  SOURCE_INTAKE_LEDGER_READY: "true",
  DEVSTUDIO_OIDC_AUDIENCE: "palapa-devstudio-staging",
  DEVSTUDIO_GITHUB_REPOSITORY: claims.repository,
  DEVSTUDIO_GITHUB_REPOSITORY_ID: claims.repositoryId,
  DEVSTUDIO_GITHUB_OWNER_ID: claims.ownerId,
  DEVSTUDIO_STAGING_WORKFLOW_REF: claims.repository + "/.github/workflows/devstudio-staging.yml@refs/heads/main",
  DEVSTUDIO_STAGING_WORKFLOW_SHA: claims.workflowSha,
  B2_SOURCE_APPLICATION_KEY_ID: "synthetic-key-id",
  B2_SOURCE_APPLICATION_KEY: "synthetic-key-secret",
  B2_SOURCE_EXPECTED_BUCKET_ID: "0123456789abcdef01234567",
  B2_SOURCE_EXPECTED_BUCKET_NAME: "private-source-vault",
  API_RATE_LIMITER: { limit: async () => ({ success: true }) }
};

function mockDb({ claim, ticketRow, jobRow } = {}) {
  const calls = [];
  const db = {
    calls,
    prepare(sql) {
      return {
        bind(...params) {
          return {
            sql, params,
            first: async () => {
              calls.push({ kind: "first", sql, params });
              if (sql.includes("FROM source_intake_claims c INNER JOIN revisions r")) return claim || null;
              if (sql.includes("FROM jobs j INNER JOIN environments e")) return jobRow || null;
              if (sql.includes("FROM source_access_tickets t INNER JOIN source_intake_claims c")) return ticketRow || null;
              return null;
            },
            run: async () => {
              calls.push({ kind: "run", sql, params });
              return { success: true, meta: { changes: 1 } };
            }
          };
        }
      };
    },
    batch: async statements => { calls.push({kind:"batch",statements}); return statements.map(() => ({success:true,meta:{changes:1}})); }
  };
  return db;
}

function ticketRequest(body, token = "x".repeat(120)) {
  return new Request("https://palapa-devstudio.firnanda-bagus01.workers.dev" +
    "/internal/runner/tickets", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
      "cf-connecting-ip": "203.0.113.20"
    },
    body: JSON.stringify(body)
  });
}

function bundleRequest(token = "A".repeat(43)) {
  return new Request("https://palapa-devstudio.firnanda-bagus01.workers.dev" +
    "/internal/runner/source-bundle", {
    method: "GET",
    headers: {
      authorization: "Bearer " + token,
      "cf-connecting-ip": "203.0.113.21"
    }
  });
}

test("source ticket endpoint is locked by default before OIDC, rate limit, D1, or B2 access", async () => {
  let oidcCalls = 0;
  const response = await handleRunnerTicketRequest({
    request: ticketRequest({ claim_id: claimId, job_id: null, ticket_kind: "verify-download" }),
    env: envBase,
    verifyOidc: async () => { oidcCalls++; return { ok: true, value: claims }; }
  });
  assert.equal(response.status, 503);
  assert.equal(oidcCalls, 0);
});

test("issues a short-lived one-time verification ticket bound to the exact OIDC workflow run", async () => {
  const claim = {
    claim_id: claimId, project_id: "p1", revision_id: "rev-1", target: "website",
    source_sha256: sourceSha, manifest_sha256: manifestSha,
    storage_status: "stored", verification_id: null,
    source_object_key: "devstudio/source/asettrack/source.zip",
    manifest_object_key: "devstudio/source/asettrack/manifest.json"
  };
  const DB = mockDb({ claim });
  const response = await handleRunnerTicketRequest({
    request: ticketRequest({ claim_id: claimId, job_id: null, ticket_kind: "verify-download" }),
    env: { ...envBase, DB }, ownerActivationRequired: false,
    verifyOidc: async ({ token, expected }) => {
      assert.equal(token, "x".repeat(120));
      assert.equal(expected.repositoryId, claims.repositoryId);
      assert.equal(expected.workflowSha, claims.workflowSha);
      return { ok: true, value: claims };
    }
  });
  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.equal(payload.ticket.length, 43);
  assert.equal(payload.ticket_kind, "verify-download");
  assert.equal(payload.run_id, claims.runId);
  assert.ok(Date.parse(payload.expires_at) > Date.now());
  const insert = DB.calls.find(call => call.kind === "run");
  assert.match(insert.sql, /INSERT INTO source_access_tickets/);
  assert.equal(insert.params[1].length, 64);
  assert.notEqual(insert.params[1], payload.ticket);
  assert.equal(insert.params[11], claims.workflowSha);
  assert.equal(insert.params[12], claims.runId);
});

test("rejects an invalid OIDC identity before reading a claim or inserting a ticket", async () => {
  const DB = mockDb({ claim: {} });
  const response = await handleRunnerTicketRequest({
    request: ticketRequest({ claim_id: claimId, job_id: null, ticket_kind: "verify-download" }),
    env: { ...envBase, DB }, ownerActivationRequired: false,
    verifyOidc: async () => ({ ok: false, reason: "github_oidc_claims_rejected" })
  });
  assert.equal(response.status, 401);
  assert.equal(DB.calls.length, 0);
});

test("rejects invalid ticket body shape and content type before D1 writes", async () => {
  const DB = mockDb({ claim: {} });
  const bad = await handleRunnerTicketRequest({
    request: ticketRequest({ claim_id: claimId, job_id: null, ticket_kind: "production" }),
    env: { ...envBase, DB }, ownerActivationRequired: false,
    verifyOidc: async () => ({ ok: true, value: claims })
  });
  assert.equal(bad.status, 400);
  const wrongType = new Request("https://palapa-devstudio.firnanda-bagus01.workers.dev/internal/runner/tickets", {
    method: "POST", headers: { authorization: "Bearer " + "x".repeat(120), "content-type": "text/plain", "cf-connecting-ip": "203.0.113.22" },
    body: "not-json"
  });
  const rejected = await handleRunnerTicketRequest({
    request: wrongType, env: { ...envBase, DB }, ownerActivationRequired: false,
    verifyOidc: async () => ({ ok: true, value: claims })
  });
  assert.equal(rejected.status, 415);
  assert.equal(DB.calls.filter(call => call.kind === "run").length, 0);
});

test("returns exact B2 source bytes and consumes a ticket only after both objects pass read-back", async () => {
  const ticketToken = "B".repeat(43);
  const ticketRow = {
    ticket_id: "ticket-1", ticket_sha256: await sha256Hex(new TextEncoder().encode(ticketToken)),
    ticket_kind: "verify-download", claim_id: claimId,
    source_sha256: sourceSha, manifest_sha256: manifestSha,
    source_object_key: "devstudio/source/asettrack/source.zip",
    manifest_object_key: "devstudio/source/asettrack/manifest.json",
    archive_size: sourceBytes.byteLength, manifest_size: manifestBytes.byteLength
  };
  const DB = mockDb({ ticketRow });
  const calls = [];
  const response = await handleRunnerSourceBundleRequest({
    request: bundleRequest(ticketToken),
    env: { ...envBase, DB }, ownerActivationRequired: false,
    vaultFactory: async () => ({
      getImmutable: async ({ objectName, expectedSha256 }) => {
        calls.push(objectName);
        if (objectName.endsWith("source.zip")) return {
          bytes: sourceBytes, storedBytes: sourceBytes.byteLength,
          readbackVerified: true, sha256: expectedSha256
        };
        return {
          bytes: manifestBytes, storedBytes: manifestBytes.byteLength,
          readbackVerified: true, sha256: expectedSha256
        };
      }
    })
  });
  assert.equal(response.status, 200);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), sourceBytes);
  assert.equal(response.headers.get("x-source-sha256"), sourceSha);
  assert.equal(response.headers.get("x-manifest-sha256"), manifestSha);
  assert.equal(calls.length, 2);
  const update = DB.calls.find(call => call.kind === "run");
  assert.match(update.sql, /UPDATE source_access_tickets SET consumed_at/);
});

test("does not consume a source ticket when provider read-back fails", async () => {
  const ticketToken = "C".repeat(43);
  const ticketRow = {
    ticket_id: "ticket-2", ticket_sha256: await sha256Hex(new TextEncoder().encode(ticketToken)),
    ticket_kind: "verify-download", claim_id: claimId,
    source_sha256: sourceSha, manifest_sha256: manifestSha,
    source_object_key: "devstudio/source/asettrack/source.zip",
    manifest_object_key: "devstudio/source/asettrack/manifest.json",
    archive_size: sourceBytes.byteLength, manifest_size: manifestBytes.byteLength
  };
  const DB = mockDb({ ticketRow });
  const response = await handleRunnerSourceBundleRequest({
    request: bundleRequest(ticketToken),
    env: { ...envBase, DB }, ownerActivationRequired: false,
    vaultFactory: async () => ({
      getImmutable: async () => { throw new Error("synthetic provider failure"); }
    })
  });
  assert.equal(response.status, 503);
  assert.equal(DB.calls.filter(call => call.kind === "run").length, 0);
});

test("source ticket endpoint rejects malformed opaque ticket length", async () => {
  const response = await handleRunnerSourceBundleRequest({
    request: bundleRequest("too-short"), env: { ...envBase, DB: mockDb() }, ownerActivationRequired: false
  });
  assert.equal(response.status, 401);
});

test("build-download atomically starts only the matching queued staging job and issues its ticket", async () => {
  const claim = {
    claim_id: claimId, project_id: "p1", revision_id: "rev-1", target: "android-group",
    source_sha256: sourceSha, manifest_sha256: manifestSha,
    storage_status: "stored", verification_id: "verification-1",
    source_object_key: "devstudio/source/asettrack/source.zip",
    manifest_object_key: "devstudio/source/asettrack/manifest.json"
  };
  const jobRow = {job_id:"22222222-2222-4222-8222-222222222222",project_id:"p1",
    revision_id:"rev-1",target:"android-group",status:"queued",runner_run_id:null,
    environment_name:"staging"};
  const DB = mockDb({claim,jobRow});
  const response = await handleRunnerTicketRequest({
    request: ticketRequest({claim_id:claimId,job_id:jobRow.job_id,ticket_kind:"build-download"}),
    env:{...envBase,DB},ownerActivationRequired:false,
    verifyOidc:async()=>({ok:true,value:claims})
  });
  assert.equal(response.status,201);
  const payload=await response.json();
  assert.equal(payload.ticket_kind,"build-download");
  assert.equal(payload.ticket.length,43);
  assert.equal(payload.failure_ticket.length,43);
  const batch=DB.calls.find(call=>call.kind==="batch");
  assert.equal(batch.statements.length,4);
  assert.match(batch.statements[0].sql,/UPDATE jobs SET status='running',runner_run_id=/);
  assert.match(batch.statements[1].sql,/INSERT INTO source_access_tickets/);
  assert.match(batch.statements[2].sql,/INSERT INTO source_access_tickets/);
  assert.match(batch.statements[2].sql,/job-failure/);
  assert.equal(batch.statements[3].params[2],"job.runner.started");
});

test("artifact-upload ticket is refused unless the job is already owned by this exact run", async () => {
  const claim = {
    claim_id: claimId, project_id: "p1", revision_id: "rev-1", target: "website",
    source_sha256: sourceSha, manifest_sha256: manifestSha,
    storage_status: "stored", verification_id: "verification-1",
    source_object_key: "devstudio/source/asettrack/source.zip",
    manifest_object_key: "devstudio/source/asettrack/manifest.json"
  };
  const jobRow = {job_id:"33333333-3333-4333-8333-333333333333",project_id:"p1",
    revision_id:"rev-1",target:"website",status:"running",runner_run_id:"49600000002",
    environment_name:"staging"};
  const DB=mockDb({claim,jobRow});
  const response=await handleRunnerTicketRequest({
    request:ticketRequest({claim_id:claimId,job_id:jobRow.job_id,ticket_kind:"artifact-upload"}),
    env:{...envBase,DB},ownerActivationRequired:false,
    verifyOidc:async()=>({ok:true,value:claims})
  });
  assert.equal(response.status,409);
  assert.equal(DB.calls.filter(call=>call.kind==="run").length,0);
});
