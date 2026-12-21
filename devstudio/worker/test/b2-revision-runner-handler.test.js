import test from "node:test";
import assert from "node:assert/strict";
import { handleB2RevisionRunnerRequest } from "../src/b2-revision-runner-handler.js";

const OIDC_TOKEN = "e".repeat(120) + "." + "c".repeat(80) + "." + "s".repeat(120);
const claims = {
  repository: "firnandabagus01-hub/asettrack-deploy-runner-",
  repositoryId: "1488826638", ownerId: "352497178",
  ref: "refs/heads/main",
  workflowSha: "a".repeat(40), workflowRef: "firnandabagus01-hub/asettrack-deploy-runner-/.github/workflows/devstudio-b2-source-verification.yml@refs/heads/main",
  environment: "staging", runId: "10000000001", runAttempt: "1"
};
const env = {
  B2_REVISION_RUNNER_ENABLED: "true",
  B2_ARTIFACT_UPLOAD_ENABLED: "true",
  B2_ARTIFACT_APPLICATION_KEY_ID: "artifact-key-id",
  B2_ARTIFACT_APPLICATION_KEY: "artifact-key-secret",
  B2_ARTIFACT_READ_APPLICATION_KEY_ID: "artifact-reader-key-id",
  B2_ARTIFACT_READ_APPLICATION_KEY: "artifact-reader-key-secret",
  B2_ARTIFACT_EXPECTED_BUCKET_ID: "14e9650daea37a5dad2a021d",
  B2_ARTIFACT_EXPECTED_BUCKET_NAME: "palapa-devstudio-vault",
  SOURCE_REVISION_ACCESS_TICKETS_READY: "true",
  SOURCE_VAULT_DECRYPT_CHECK_ENABLED: "true",
  DEVSTUDIO_OIDC_AUDIENCE: "palapa-devstudio-staging",
  DEVSTUDIO_GITHUB_REPOSITORY: claims.repository,
  DEVSTUDIO_GITHUB_REPOSITORY_ID: claims.repositoryId,
  DEVSTUDIO_GITHUB_OWNER_ID: claims.ownerId,
  B2_SOURCE_INSPECTION_APPLICATION_KEY_ID: "source-key-id",
  B2_SOURCE_INSPECTION_APPLICATION_KEY: "source-key-secret",
  B2_WORKSPACE_KEY_ID: "workspace-key-id",
  B2_WORKSPACE_APPLICATION_KEY: "workspace-key-secret",
  B2_SOURCE_BUNDLE_DERIVED_KEY_B64: "x".repeat(88),
  B2_SOURCE_EXPECTED_BUCKET_ID: "14e9650daea37a5dad2a021d",
  B2_SOURCE_EXPECTED_BUCKET_NAME: "palapa-devstudio-vault",
  API_RATE_LIMITER: { limit: async () => ({ success: true }) }
};
const verifyOidc = async ({ token, expected }) => ({
  ok: token === OIDC_TOKEN && expected.audience === env.DEVSTUDIO_OIDC_AUDIENCE,
  value: claims
});
function request(path, { method = "POST", body, authorization = "Bearer " + OIDC_TOKEN } = {}) {
  return new Request("https://devstudio.invalid" + path, {
    method,
    headers: {
      authorization, "content-type": "application/json",
      "cf-connecting-ip": "192.0.2.10"
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}
function dbWith({ first, batch } = {}) {
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            first: async () => first ? first(sql, args) : null,
            run: async () => ({ success: true, meta: { changes: 1 } }),
            sql, args
          };
        }
      };
    },
    batch: async statements => batch ? batch(statements) :
      statements.map(() => ({ success: true, meta: { changes: 1 } }))
  };
}
test("Android capsule bounded reader rejects an oversized declared Content-Length before allocation", async () => {
  let databaseTouched = false;
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const req = new Request("https://devstudio.invalid/internal/b2-revision-runner/android-capsule-parts", {
    method: "POST",
    headers: {
      authorization: "Bearer " + OIDC_TOKEN,
      "content-type": "application/octet-stream",
      "cf-connecting-ip": "192.0.2.10",
      "x-b2-capsule-id": "11111111-1111-4111-8111-111111111111",
      "x-b2-part-number": "1",
      "x-b2-part-sha1": "0".repeat(40)
    },
    body: bytes
  });
  req.headers.set("content-length", String(100 * 1024 * 1024 + 1));
  const response = await handleB2RevisionRunnerRequest({
    request: req,
    env: { ...env, DB: dbWith({ first: async () => { databaseTouched = true; return null; } }) },
    verifyOidc
  });
  assert.equal(response.status, 413);
  assert.equal((await response.json()).error, "content_length_exceeds_limit");
  assert.equal(databaseTouched, false);
});

test("B2-native runner remains closed unless its independent gates are enabled", async () => {
  const response = await handleB2RevisionRunnerRequest({
    request: request("/internal/b2-revision-runner/tickets", { body: { revision_id: "r1", target: "website" } }),
    env: { ...env, B2_REVISION_RUNNER_ENABLED: "false" }, verifyOidc
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "service_unavailable" });
});
test("Android source candidate resolves only the latest registered unverified revision", async () => {
  let expectedEvents=[];
  const db=dbWith({first:async sql=>{
    assert.match(sql,/p\.slug='asettrack-android'/);
    assert.match(sql,/NOT EXISTS \(SELECT 1 FROM revision_verifications/);
    assert.match(sql,/archive_safety_required_paths/);
    return {revision_id:"b2-android-registered-01",source_sha256:"a".repeat(64),
      manifest_sha256:"b".repeat(64),archive_bytes:987654,registered_at:"2026-12-20T15:00:00.000Z"};
  }});
  const verifier=async({token,expected})=>{
    expectedEvents=expected.eventNames;
    return {ok:token===OIDC_TOKEN,value:{...claims,eventName:"push"}};
  };
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/android-source-candidate",{
      body:{target:"android-group"}
    }),
    env:{...env,DB:db},verifyOidc:verifier
  });
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{
    target:"android-group",revision_id:"b2-android-registered-01",
    source_sha256:"a".repeat(64),manifest_sha256:"b".repeat(64),
    archive_bytes:987654,registered_at:"2026-12-20T15:00:00.000Z"
  });
  assert.deepEqual(expectedEvents,["workflow_dispatch","push","workflow_run"]);
});

test("Android source candidate reports whether registration is missing or already verified", async () => {
  const db=dbWith({first:async sql=>{
    if(sql.includes("NOT EXISTS (SELECT 1 FROM revision_verifications")) return null;
    if(sql.includes("CASE WHEN EXISTS")) return {
      revision_id:"b2-android-registered-verified",validation_level:"archive_safety_required_paths",verified:1
    };
    return null;
  }});
  const verifier=async({token})=>({ok:token===OIDC_TOKEN,value:{...claims,eventName:"push"}});
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/android-source-candidate",{
      body:{target:"android-group"}
    }),
    env:{...env,DB:db},verifyOidc:verifier
  });
  assert.equal(response.status,409);
  assert.deepEqual(await response.json(),{
    error:"android_source_revision_already_verified",
    revision_id:"b2-android-registered-verified",verification_status:"verified"
  });
});

test("Android source candidate reports exact revision verification status without issuing a ticket", async () => {
  const db=dbWith({first:async (sql,args)=>{
    assert.match(sql,/s\.revision_id=\?/);
    assert.equal(args[0],"b2-4c597b6ecdc7-android-group");
    assert.match(sql,/revision_verifications/);
    return {revision_id:args[0],source_sha256:"a".repeat(64),
      manifest_sha256:"b".repeat(64),archive_bytes:12345,
      registered_at:"2026-12-20T15:00:00.000Z",verified:1};
  }});
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/android-source-candidate",{
      body:{target:"android-group",revision_id:"b2-4c597b6ecdc7-android-group"}
    }),
    env:{...env,DB:db},verifyOidc
  });
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{
    target:"android-group",revision_id:"b2-4c597b6ecdc7-android-group",
    source_sha256:"a".repeat(64),manifest_sha256:"b".repeat(64),
    archive_bytes:12345,registered_at:"2026-12-20T15:00:00.000Z",
    verification_status:"verified"
  });
});

test("ticket endpoint rejects malformed target/revision requests", async () => {
  const response = await handleB2RevisionRunnerRequest({
    request: request("/internal/b2-revision-runner/tickets", { body: { revision_id: "../source", target: "production" } }),
    env: { ...env, DB: dbWith() }, verifyOidc
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "invalid_b2_revision_ticket_request");
});
test("ticket endpoint binds a B2 revision to the authenticated workflow run", async () => {
  let insertedSql = "";
  let insertedArgs = [];
  const db = dbWith({
    first: async (sql, args) => sql.includes("FROM source_vault_registrations") ? ({
      registration_id: "reg-1", project_id: "project-asettrack-website",
      revision_id: "b2-revision-website", container_object_key: "devstudio/source/bundle.enc",
      container_sha256: "c".repeat(64), container_bytes: 1024,
      archive_sha256: "a".repeat(64), archive_bytes: 2048,
      manifest_object_key: "devstudio/workspace/manifests/website.json",
      manifest_sha256: "b".repeat(64), validation_level: "archive_safety_required_paths",
      source_object_key: "devstudio/source/bundle.enc", source_sha256: "a".repeat(64),
      revision_manifest_key: "devstudio/workspace/manifests/website.json",
      revision_manifest_sha: "b".repeat(64), slug: "asettrack-website"
    }) : sql.includes("SELECT ticket_id FROM source_revision_access_tickets")
      ? { ticket_id: args[0] } : null
  });
  const originalPrepare = db.prepare.bind(db);
  db.prepare = sql => {
    const statement = originalPrepare(sql);
    const originalBind = statement.bind;
    statement.bind = (...args) => {
      if (sql.includes("INSERT INTO source_revision_access_tickets")) {
        insertedSql = sql; insertedArgs = args;
      }
      return originalBind(...args);
    };
    return statement;
  };
  const response = await handleB2RevisionRunnerRequest({
    request: request("/internal/b2-revision-runner/tickets", {
      body: { revision_id: "b2-revision-website", target: "website" }
    }),
    env: { ...env, DB: db }, verifyOidc
  });
  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.match(payload.ticket, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(payload.source_sha256, "a".repeat(64));
  assert.equal(payload.target, "website");
  assert.match(insertedSql, /INSERT INTO source_revision_access_tickets/);
  assert.equal(insertedArgs[13], claims.repositoryId);
  assert.equal(insertedArgs[14], claims.ownerId);
  // D1 column workflow_ref is intentionally constrained to the trusted branch ref;
  // the full workflow path remains independently pinned by the OIDC verifier.
  assert.equal(insertedArgs[16], "refs/heads/main");
  assert.equal(claims.workflowRef, "firnandabagus01-hub/asettrack-deploy-runner-/.github/workflows/devstudio-b2-source-verification.yml@refs/heads/main");
  assert.equal(insertedArgs[17], "staging");
});
test("source bundle endpoint rejects a ticket from a different OIDC run", async () => {
  const db = dbWith({
    first: async sql => sql.includes("FROM source_revision_access_tickets") ? ({
      ticket_id: "11111111-1111-4111-8111-111111111111", project_id: "project-asettrack-website",
      revision_id: "b2-revision-website", target: "website",
      container_object_key: "devstudio/source/bundle.enc", container_sha256: "c".repeat(64),
      container_bytes: 1024, source_sha256: "a".repeat(64), archive_bytes: 2048,
      manifest_object_key: "devstudio/workspace/manifests/website.json",
      manifest_sha256: "b".repeat(64), repository_id: claims.repositoryId,
      owner_id: claims.ownerId, workflow_sha: claims.workflowSha,
      workflow_ref: claims.ref, environment: "staging",
      run_id: "different-run", run_attempt: 1, expires_at: "2099-01-01T00:00:00.000Z",
      validation_level: "archive_safety_required_paths", slug: "asettrack-website"
    }) : null
  });
  const ticket = "t".repeat(43);
  const response = await handleB2RevisionRunnerRequest({
    request: new Request("https://devstudio.invalid/internal/b2-revision-runner/source-bundle", {
      method: "GET", headers: { authorization: "Bearer " + OIDC_TOKEN,
        "x-b2-revision-ticket": ticket, "cf-connecting-ip": "192.0.2.10" }
    }),
    env: { ...env, DB: db }, verifyOidc,
    inspectorFactory: async () => { throw new Error("must_not_read_b2"); },
    workspaceFactory: async () => { throw new Error("must_not_read_workspace"); }
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "b2_revision_ticket_workflow_identity_mismatch");
});

test("source bundle verifies B2 container, decrypted ZIP, manifest, and writes one-time attestation", async () => {
  const archiveBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
  const sourceHash = await (async () => {
    const digest = await crypto.subtle.digest("SHA-256", archiveBytes);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  })();
  const manifestValue = {
    archive_size: archiveBytes.byteLength, manifest_version: 1,
    project_slug: "asettrack-website", revision_id: "b2-revision-website",
    source_sha256: sourceHash, target: "website"
  };
  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifestValue));
  const manifestHash = await (async () => {
    const digest = await crypto.subtle.digest("SHA-256", manifestBytes);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  })();
  const db = dbWith({
    first: async sql => sql.includes("FROM source_revision_access_tickets") ? ({
      ticket_id: "22222222-2222-4222-8222-222222222222", project_id: "project-asettrack-website",
      revision_id: "b2-revision-website", target: "website",
      container_object_key: "devstudio/source/bundle.enc", container_sha256: "c".repeat(64),
      container_bytes: 1024, source_sha256: sourceHash, archive_bytes: archiveBytes.byteLength,
      manifest_object_key: "devstudio/workspace/manifests/website.json",
      manifest_sha256: manifestHash, repository_id: claims.repositoryId,
      owner_id: claims.ownerId, workflow_sha: claims.workflowSha,
      workflow_ref: claims.ref, environment: "staging",
      run_id: claims.runId, run_attempt: 1, expires_at: "2099-01-01T00:00:00.000Z",
      validation_level: "archive_safety_required_paths", slug: "asettrack-website"
    }) : null
  });
  // Simulate D1 returning success without meta.changes; durable read-back
  // must still confirm the exact one-time consumption before bytes are released.
  let consumedAt = null;
  const originalPrepare = db.prepare.bind(db);
  db.prepare = sql => {
    const statement = originalPrepare(sql);
    const originalBind = statement.bind;
    statement.bind = (...args) => {
      const bound = originalBind(...args);
      if (sql.includes("UPDATE source_revision_access_tickets SET consumed_at")) {
        return { ...bound, run: async () => {
          consumedAt = args[0];
          return { success: true };
        }};
      }
      if (sql.includes("SELECT ticket_id FROM source_revision_access_tickets")) {
        return { ...bound, first: async () =>
          args[2] === consumedAt ? { ticket_id: args[0] } : null
        };
      }
      return bound;
    };
    return statement;
  };
  const ticket = "t".repeat(43);
  const response = await handleB2RevisionRunnerRequest({
    request: new Request("https://devstudio.invalid/internal/b2-revision-runner/source-bundle", {
      method: "GET", headers: { authorization: "Bearer " + OIDC_TOKEN,
        "x-b2-revision-ticket": ticket, "cf-connecting-ip": "192.0.2.10" }
    }),
    env: { ...env, DB: db }, verifyOidc,
    inspectorFactory: async () => ({
      readImmutable: async () => ({
        readbackVerified: true, storedBytes: 1024, bytes: new Uint8Array(1024)
      })
    }),
    workspaceFactory: async () => ({
      readImmutable: async () => ({ readbackVerified: true, bytes: manifestBytes })
    }),
    decrypt: async () => archiveBytes,
    inspectZip: () => ({
      ok: true, value: { entryCount: 3, entries: [
        "WEBSITE/02_WORKING/package.json",
        "WEBSITE/02_WORKING/package-lock.json",
        "WEBSITE/02_WORKING/src/App.jsx"
      ] }
    })
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-source-sha256"), sourceHash);
  assert.equal(response.headers.get("x-manifest-sha256"), manifestHash);
  assert.match(response.headers.get("x-b2-revision-ticket-id"), /^[0-9a-f-]{36}$/);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), archiveBytes);
  assert.ok(consumedAt, "ticket consumption must be confirmed from durable D1 state");
});

test("offline verification report creates the attestation only after the ticket was consumed", async () => {
  const report = {
    ok: true, report_status: "passed", verifier_version: "1.0.0",
    project_slug: "asettrack-website", revision_id: "b2-revision-website",
    target: "website", archive_size: 2048, source_sha256: "a".repeat(64),
    manifest_sha256: "b".repeat(64), entry_count: 12,
    expanded_bytes: 4096, expanded_bytes_limit: 250 * 1024 * 1024
  };
  const reportBytes = new TextEncoder().encode(JSON.stringify(report));
  const reportHash = await (async () => {
    const digest = await crypto.subtle.digest("SHA-256", reportBytes);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  })();
  const encoded = btoa(String.fromCharCode(...reportBytes))
    .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const db = dbWith({
    first: async sql => sql.includes("FROM source_revision_access_tickets") ? ({
      ticket_id: "11111111-1111-4111-8111-111111111111",
      project_id: "project-asettrack-website", revision_id: "b2-revision-website",
      target: "website", source_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
      repository_id: claims.repositoryId, owner_id: claims.ownerId,
      workflow_sha: claims.workflowSha, workflow_ref: claims.ref,
      environment: "staging", run_id: claims.runId, run_attempt: 1,
      consumed_at: "2026-12-19T10:00:00.000Z", archive_bytes: 2048,
      slug: "asettrack-website"
    }) : null
  });
  let batchCount = 0;
  db.batch = async statements => {
    batchCount = statements.length;
    return statements.map(() => ({ success: true, meta: { changes: 1 } }));
  };
  const response = await handleB2RevisionRunnerRequest({
    request: request("/internal/b2-revision-runner/verification-report", {
      body: {
        ticket_id: "11111111-1111-4111-8111-111111111111",
        report_base64url: encoded, report_sha256: reportHash
      }
    }),
    env: { ...env, DB: db }, verifyOidc
  });
  assert.equal(response.status, 201);
  assert.equal((await response.json()).status, "verified");
  assert.equal(batchCount, 2);
});

test("Android verification report accepts and audits the independently sourced Gradle checksum", async () => {
  const checksum = "b266d5ff6b90eada6dc3b20cb090e3731302e553a27c5d3e4df1f0d76beaff06";
  const report = {
    ok: true, report_status: "passed", verifier_version: "1.0.0",
    project_slug: "asettrack-android", revision_id: "b2-0bb7e2e1ff6a-android-group",
    target: "android-group", archive_size: 2048, source_sha256: "a".repeat(64),
    manifest_sha256: "b".repeat(64), entry_count: 12,
    expanded_bytes: 4096, expanded_bytes_limit: 250 * 1024 * 1024,
    gradle_distribution_sha256: checksum,
    gradle_distribution_checksum_source: "official_external_checksum"
  };
  const reportBytes = new TextEncoder().encode(JSON.stringify(report));
  const reportHash = await (async () => {
    const digest = await crypto.subtle.digest("SHA-256", reportBytes);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  })();
  const encoded = btoa(String.fromCharCode(...reportBytes))
    .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const db = dbWith({
    first: async sql => sql.includes("FROM source_revision_access_tickets") ? ({
      ticket_id: "11111111-1111-4111-8111-111111111111",
      project_id: "project-asettrack-android", revision_id: report.revision_id,
      target: "android-group", source_sha256: report.source_sha256,
      manifest_sha256: report.manifest_sha256, repository_id: claims.repositoryId,
      owner_id: claims.ownerId, workflow_sha: claims.workflowSha, workflow_ref: claims.ref,
      environment: "staging", run_id: claims.runId, run_attempt: 1,
      consumed_at: "2026-12-20T10:00:00.000Z", archive_bytes: report.archive_size,
      slug: "asettrack-android"
    }) : null
  });
  let batchStatements = [];
  db.batch = async statements => {
    batchStatements = statements;
    return statements.map(() => ({ success: true, meta: { changes: 1 } }));
  };
  const response = await handleB2RevisionRunnerRequest({
    request: request("/internal/b2-revision-runner/verification-report", {
      body: {
        ticket_id: "11111111-1111-4111-8111-111111111111",
        report_base64url: encoded, report_sha256: reportHash
      }
    }),
    env: { ...env, DB: db }, verifyOidc
  });
  assert.equal(response.status, 201);
  assert.equal((await response.json()).status, "verified");
  const auditInsert = batchStatements[1];
  assert.match(auditInsert.sql, /INSERT INTO audit_events/);
  assert.match(auditInsert.args[6], new RegExp(checksum));
  assert.match(auditInsert.args[6], /official_external_checksum/);
});

test("Android verification report rejects a missing or untrusted external checksum", async () => {
  const checksum = "b266d5ff6b90eada6dc3b20cb090e3731302e553a27c5d3e4df1f0d76beaff06";
  const base = {
    ok: true, report_status: "passed", verifier_version: "1.0.0",
    project_slug: "asettrack-android", revision_id: "b2-0bb7e2e1ff6a-android-group",
    target: "android-group", archive_size: 2048, source_sha256: "a".repeat(64),
    manifest_sha256: "b".repeat(64), entry_count: 12,
    expanded_bytes: 4096, expanded_bytes_limit: 250 * 1024 * 1024
  };
  for (const report of [
    { ...base, gradle_distribution_sha256: checksum },
    { ...base, gradle_distribution_sha256: "z".repeat(64),
      gradle_distribution_checksum_source: "user_supplied" }
  ]) {
    const bytes = new TextEncoder().encode(JSON.stringify(report));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    const encoded = btoa(String.fromCharCode(...bytes))
      .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
    const response = await handleB2RevisionRunnerRequest({
      request: request("/internal/b2-revision-runner/verification-report", {
        body: { ticket_id: "11111111-1111-4111-8111-111111111111",
          report_base64url: encoded, report_sha256: hash }
      }),
      env: { ...env, DB: dbWith() }, verifyOidc
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "report_policy_rejected");
  }
});

test("Website build admission requires verified staging job and binds exact OIDC workflow", async () => {
  let expectedWorkflow = null;
  let batchSql = [];
  const db = dbWith({
    first: async (sql, args) => sql.includes("FROM jobs j INNER JOIN environments") ? ({
      job_id: "job-website-01", project_id: "project-asettrack-website",
      revision_id: "b2-revision-website", target: "website",
      source_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64)
    }) : sql.includes("FROM b2_revision_build_tickets")
      ? { ticket_id: args[0] }
      : sql.includes("FROM jobs WHERE job_id=?")
        ? { job_id: args[0] } : null,
    batch: async statements => {
      batchSql = statements.map(statement => statement.sql);
      return statements.map(() => ({ success: true, meta: { changes: 1 } }));
    }
  });
  const verifyBuildOidc = async ({ token, expected }) => {
    expectedWorkflow = expected.workflowRef;
    return { ok: token === OIDC_TOKEN, value: claims };
  };
  const response = await handleB2RevisionRunnerRequest({
    request: request("/internal/b2-revision-runner/build-tickets", {
      body: { job_id: "job-website-01", revision_id: "b2-revision-website", target: "website" }
    }),
    env: { ...env, DB: db }, verifyOidc: verifyBuildOidc
  });
  assert.equal(response.status, 201);
  const value = await response.json();
  assert.equal(value.ticket_kind, "build-download");
  assert.equal(value.job_id, "job-website-01");
  assert.equal(value.revision_id, "b2-revision-website");
  assert.equal(value.source_sha256, "a".repeat(64));
  assert.equal(expectedWorkflow,
    "firnandabagus01-hub/asettrack-deploy-runner-/.github/workflows/devstudio-b2-website-staging.yml@refs/heads/main");
  assert.match(batchSql[0], /INSERT INTO b2_revision_build_tickets/);
  assert.match(batchSql[1], /UPDATE jobs SET status='running',runner_run_id=/);
  assert.match(batchSql[2], /INSERT INTO audit_events/);
});

test("Website build admission reports only an allow-listed existing job status", async () => {
  const db = dbWith({
    first: async sql => sql.includes("FROM jobs j INNER JOIN environments")
      ? null
      : sql.includes("LEFT JOIN projects p") ? ({
        job_status: "running", runner_run_id: "10000000001", slug: "asettrack-website",
        project_status: "active", environment_name: "staging", approval_required: 1,
        validation_level: "archive_safety_required_paths", revision_verified: 1
      }) : null
  });
  const response = await handleB2RevisionRunnerRequest({
    request: request("/internal/b2-revision-runner/build-tickets", {
      body: { job_id: "job-website-01", revision_id: "b2-revision-website", target: "website" }
    }),
    env: { ...env, DB: db }, verifyOidc
  });
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    error: "verified_website_staging_job_not_found",
    diagnostic_code: "job_status_running"
  });
});

test("Website build admission returns a safe diagnostic when an existing job is not eligible", async () => {
  const db = dbWith({
    first: async sql => sql.includes("FROM jobs j INNER JOIN environments")
      ? null
      : sql.includes("LEFT JOIN projects p") ? ({
        job_status: "queued", runner_run_id: null, slug: "asettrack-website",
        project_status: "active", environment_name: "staging", approval_required: 1,
        validation_level: "archive_safety_required_paths", revision_verified: 0
      }) : null
  });
  const response = await handleB2RevisionRunnerRequest({
    request: request("/internal/b2-revision-runner/build-tickets", {
      body: { job_id: "job-website-01", revision_id: "b2-revision-website", target: "website" }
    }),
    env: { ...env, DB: db }, verifyOidc
  });
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    error: "verified_website_staging_job_not_found",
    diagnostic_code: "revision_attestation_missing"
  });
});

test("Website build admission rejects non-Website or malformed job request", async () => {
  const response = await handleB2RevisionRunnerRequest({
    request: request("/internal/b2-revision-runner/build-tickets", {
      body: { job_id: "job-website-01", revision_id: "b2-revision-website", target: "android-group" }
    }),
    env: { ...env, DB: dbWith() }, verifyOidc
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "invalid_b2_build_ticket_request");
});


test("Website build source delivery rejects tickets bound to a different workflow run", async () => {
  const db = dbWith({
    first: async sql => sql.includes("FROM b2_revision_build_tickets") ? ({
      ticket_id:"33333333-3333-4333-8333-333333333333",project_id:"project-asettrack-website",
      revision_id:"b2-revision-website",job_id:"job-website-01",target:"website",
      source_sha256:"a".repeat(64),manifest_sha256:"b".repeat(64),
      repository_id:claims.repositoryId,owner_id:claims.ownerId,workflow_sha:claims.workflowSha,
      workflow_ref:claims.ref,environment:"staging",run_id:"different-run",run_attempt:1,
      expires_at:"2099-01-01T00:00:00.000Z",container_object_key:"devstudio/source/bundle.enc",
      container_sha256:"c".repeat(64),container_bytes:100,archive_bytes:50,
      manifest_object_key:"devstudio/workspace/manifests/website.json",
      validation_level:"archive_safety_required_paths",slug:"asettrack-website",
      job_status:"running",runner_run_id:"different-run"
    }) : null
  });
  const ticket="t".repeat(43);
  const response=await handleB2RevisionRunnerRequest({
    request:new Request("https://devstudio.invalid/internal/b2-revision-runner/build-source-bundle",{
      method:"GET",headers:{authorization:"Bearer "+OIDC_TOKEN,
        "x-b2-revision-ticket":ticket,"cf-connecting-ip":"192.0.2.10"}
    }),
    env:{...env,DB:db},verifyOidc,
    inspectorFactory:async()=>{throw new Error("must_not_read_source");}
  });
  assert.equal(response.status,403);
  assert.equal((await response.json()).error,"b2_build_ticket_workflow_identity_mismatch");
});

test("Website build source delivery verifies B2 container, manifest, archive, and consumes ticket once", async () => {
  const archive=new Uint8Array([1,2,3,4,5,6]);
  const hash=async bytes=>{
    const value=await crypto.subtle.digest("SHA-256",bytes);
    return Array.from(new Uint8Array(value),b=>b.toString(16).padStart(2,"0")).join("");
  };
  const sourceSha=await hash(archive);
  const manifestBytes=new TextEncoder().encode(JSON.stringify({
    archive_size:archive.byteLength,manifest_version:1,project_slug:"asettrack-website",
    revision_id:"b2-revision-website",source_sha256:sourceSha,target:"website"
  }));
  const manifestSha=await hash(manifestBytes);
  const container=new Uint8Array([9,8,7]);
  let consumedSql="";
  let consumedAt=null;
  const db=dbWith({
    first:async sql=>sql.includes("FROM b2_revision_build_tickets")?({
      ticket_id:"44444444-4444-4444-8444-444444444444",project_id:"project-asettrack-website",
      revision_id:"b2-revision-website",job_id:"job-website-01",target:"website",
      source_sha256:sourceSha,manifest_sha256:manifestSha,
      repository_id:claims.repositoryId,owner_id:claims.ownerId,workflow_sha:claims.workflowSha,
      workflow_ref:claims.ref,environment:"staging",run_id:claims.runId,run_attempt:1,
      expires_at:"2099-01-01T00:00:00.000Z",container_object_key:"devstudio/source/bundle.enc",
      container_sha256:"c".repeat(64),container_bytes:container.byteLength,archive_bytes:archive.byteLength,
      manifest_object_key:"devstudio/workspace/manifests/website.json",
      validation_level:"archive_safety_required_paths",slug:"asettrack-website",
      job_status:"running",runner_run_id:claims.runId
    }):null
  });
  const originalPrepare=db.prepare.bind(db);
  db.prepare=sql=>{
    const statement=originalPrepare(sql);
    const originalBind=statement.bind;
    statement.bind=(...args)=>{
      if(sql.includes("UPDATE b2_revision_build_tickets SET consumed_at")) {
        consumedSql=sql;
        return { ...originalBind(...args), run: async () => { consumedAt=args[0]; return { success:true }; } };
      }
      if(sql.includes("SELECT ticket_id FROM b2_revision_build_tickets")) {
        return { ...originalBind(...args), first: async () => args[2]===consumedAt ? { ticket_id:args[0] } : null };
      }
      return originalBind(...args);
    };
    return statement;
  };
  const response=await handleB2RevisionRunnerRequest({
    request:new Request("https://devstudio.invalid/internal/b2-revision-runner/build-source-bundle",{
      method:"GET",headers:{authorization:"Bearer "+OIDC_TOKEN,
        "x-b2-revision-ticket":"t".repeat(43),"cf-connecting-ip":"192.0.2.10"}
    }),
    env:{...env,DB:db},verifyOidc,
    inspectorFactory:async()=>({readImmutable:async()=>({
      bytes:container.slice(),storedBytes:container.byteLength,readbackVerified:true
    })}),
    workspaceFactory:async()=>({readImmutable:async()=>({
      bytes:manifestBytes.slice(),readbackVerified:true
    })}),
    decrypt:async()=>archive.slice(),
    inspectZip:()=>({ok:true,value:{entries:[
      "WEBSITE/02_WORKING/package.json","WEBSITE/02_WORKING/package-lock.json",
      "WEBSITE/02_WORKING/src/App.jsx"
    ]}})
  });
  assert.equal(response.status,200);
  assert.equal(response.headers.get("x-source-sha256"),sourceSha);
  assert.equal(response.headers.get("x-manifest-sha256"),manifestSha);
  assert.equal(await hash(new Uint8Array(await response.arrayBuffer())),sourceSha);
  assert.match(consumedSql,/consumed_at IS NULL/);
});


test("Website staging artifact upload accepts combined B2 key without duplicate reader secrets", async () => {
  const artifact=new Uint8Array([80,75,3,4,1,2,3]);
  const digest=async bytes=>{
    const value=await crypto.subtle.digest("SHA-256",bytes);
    return Array.from(new Uint8Array(value),b=>b.toString(16).padStart(2,"0")).join("");
  };
  const artifactSha=await digest(artifact);
  const manifestSha="b".repeat(64);
  const db=dbWith({first:async (sql,args)=>{
    if(sql.includes("FROM b2_revision_build_tickets")) return {
      ticket_id:"55555555-5555-4555-8555-555555555555",project_id:"project-asettrack-website",
      revision_id:"b2-revision-website",job_id:"job-website-01",target:"website",
      source_sha256:"a".repeat(64),manifest_sha256:manifestSha,repository_id:claims.repositoryId,
      owner_id:claims.ownerId,workflow_sha:claims.workflowSha,workflow_ref:claims.ref,
      environment:"staging",run_id:claims.runId,run_attempt:1,job_status:"running",
      runner_run_id:claims.runId,verified_source_sha256:"a".repeat(64),
      verified_manifest_sha256:manifestSha,expires_at:"2099-01-01T00:00:00.000Z"
    };
    if(sql.includes("FROM b2_build_artifacts")) return {artifact_id:args[0]};
    return null;
  }});
  // D1 may report a successful UPDATE without meta.changes; durable read-back is authoritative.
  const originalPrepare=db.prepare.bind(db);
  db.prepare=sql=>{
    const statement=originalPrepare(sql);
    const originalBind=statement.bind;
    statement.bind=(...args)=>{
      const bound=originalBind(...args);
      if(sql.startsWith("UPDATE b2_revision_build_tickets SET consumed_at="))
        return {...bound,run:async()=>({success:true})};
      return bound;
    };
    return statement;
  };
  const combinedEnv={...env,DB:db};
  delete combinedEnv.B2_ARTIFACT_READ_APPLICATION_KEY_ID;
  delete combinedEnv.B2_ARTIFACT_READ_APPLICATION_KEY;
  let vaultCalled=false;
  const response=await handleB2RevisionRunnerRequest({
    request:new Request("https://devstudio.invalid/internal/b2-revision-runner/artifact-upload",{
      method:"POST",headers:{authorization:"Bearer "+OIDC_TOKEN,
        "x-b2-build-ticket":"t".repeat(43),"x-artifact-sha256":artifactSha,
        "x-manifest-sha256":manifestSha,"content-type":"application/zip",
        "cf-connecting-ip":"192.0.2.10"},body:artifact
    }),
    env:combinedEnv,verifyOidc,
    artifactVaultFactory:async options=>{
      vaultCalled=true;
      assert.equal(options.applicationKeyId,env.B2_ARTIFACT_APPLICATION_KEY_ID);
      assert.equal(options.readerApplicationKeyId,undefined);
      return {putImmutable:async input=>({
        objectName:"devstudio/artifacts/project-asettrack-website/job-website-01/"+claims.runId+"-attempt-1-"+artifactSha+".zip",
        storedBytes:artifact.byteLength,sha256:artifactSha,readbackVerified:true,immutable:true
      })};
    }
  });
  assert.equal(response.status,201);
  assert.equal(vaultCalled,true);
  assert.equal((await response.json()).readback_verified,true);
});

test("Website staging artifact endpoint requires scoped ticket and verified B2 read-back receipt", async () => {
  const artifact=new Uint8Array([80,75,3,4,9,8,7]);
  const hash=async bytes=>{
    const value=await crypto.subtle.digest("SHA-256",bytes);
    return Array.from(new Uint8Array(value),b=>b.toString(16).padStart(2,"0")).join("");
  };
  const artifactSha=await hash(artifact);
  const manifestSha="b".repeat(64);
  let uploaded=false, insertedSql="";
  const db=dbWith({
    first:async (sql,args)=>{
      if(sql.includes("FROM b2_revision_build_tickets")) return {
        ticket_id:"55555555-5555-4555-8555-555555555555",project_id:"project-asettrack-website",
        revision_id:"b2-revision-website",job_id:"job-website-01",target:"website",
        source_sha256:"a".repeat(64),manifest_sha256:manifestSha,
        repository_id:claims.repositoryId,owner_id:claims.ownerId,workflow_sha:claims.workflowSha,
        workflow_ref:claims.ref,environment:"staging",run_id:claims.runId,run_attempt:1,
        job_status:"running",runner_run_id:claims.runId,
        verified_source_sha256:"a".repeat(64),verified_manifest_sha256:manifestSha
      };
      if(sql.includes("FROM b2_build_artifacts")) return {artifact_id:args[0]};
      return null;
    }
  });
  const originalPrepare=db.prepare.bind(db);
  db.prepare=sql=>{
    const statement=originalPrepare(sql);
    const originalBind=statement.bind;
    statement.bind=(...args)=>{
      if(sql.includes("INSERT INTO b2_build_artifacts")) {
        insertedSql=sql;
        return {...originalBind(...args),run:async()=>({success:true})};
      }
      return originalBind(...args);
    };
    return statement;
  };
  const response=await handleB2RevisionRunnerRequest({
    request:new Request("https://devstudio.invalid/internal/b2-revision-runner/artifact-upload",{
      method:"POST",headers:{authorization:"Bearer "+OIDC_TOKEN,
        "x-b2-build-ticket":"t".repeat(43),"x-artifact-sha256":artifactSha,
        "x-manifest-sha256":manifestSha,"content-type":"application/zip",
        "cf-connecting-ip":"192.0.2.10"},body:artifact
    }),
    env:{...env,DB:db},verifyOidc,
    artifactVaultFactory:async()=>({putImmutable:async input=>{
      uploaded=true;
      assert.equal(input.projectId,"project-asettrack-website");
      assert.equal(input.jobId,"job-website-01");
      assert.equal(input.runId,claims.runId);
      assert.equal(input.runAttempt,1);
      assert.equal(input.expectedSha256,artifactSha);
      return {objectName:"devstudio/artifacts/project-asettrack-website/job-website-01/"+claims.runId+"-attempt-1-"+artifactSha+".zip",
        storedBytes:artifact.byteLength,sha256:artifactSha,readbackVerified:true,immutable:true};
    }})
  });
  assert.equal(response.status,201);
  assert.equal(uploaded,true);
  assert.match(insertedSql,/INSERT INTO b2_build_artifacts/);
  const result=await response.json();
  assert.equal(result.status,"succeeded");
  assert.equal(result.readback_verified,true);
  assert.equal(result.sha256,artifactSha);
});

test("Website staging artifact upload measures streamed bytes when Content-Length is malformed", async () => {
  const artifact=new Uint8Array([80,75,3,4,1,2,3]);
  const hash=async bytes=>{
    const value=await crypto.subtle.digest("SHA-256",bytes);
    return Array.from(new Uint8Array(value),b=>b.toString(16).padStart(2,"0")).join("");
  };
  const artifactSha=await hash(artifact);
  const manifestSha="b".repeat(64);
  const db=dbWith({first:async (sql,args)=>{
    if(sql.includes("FROM b2_revision_build_tickets")) return {
      ticket_id:"55555555-5555-4555-8555-555555555555",project_id:"project-asettrack-website",
      revision_id:"b2-revision-website",job_id:"job-website-01",target:"website",
      source_sha256:"a".repeat(64),manifest_sha256:manifestSha,repository_id:claims.repositoryId,
      owner_id:claims.ownerId,workflow_sha:claims.workflowSha,workflow_ref:claims.ref,
      environment:"staging",run_id:claims.runId,run_attempt:1,job_status:"running",
      runner_run_id:claims.runId,verified_source_sha256:"a".repeat(64),
      verified_manifest_sha256:manifestSha
    };
    if(sql.includes("FROM b2_build_artifacts")) return {artifact_id:args[0]};
    return null;
  }});
  const request=new Request("https://devstudio.invalid/internal/b2-revision-runner/artifact-upload",{
    method:"POST",headers:{authorization:"Bearer "+OIDC_TOKEN,
      "x-b2-build-ticket":"t".repeat(43),"x-artifact-sha256":artifactSha,
      "x-manifest-sha256":manifestSha,"content-type":"application/zip",
      "cf-connecting-ip":"192.0.2.10"},body:artifact
  });
  request.headers.set("content-length","invalid-length");
  const response=await handleB2RevisionRunnerRequest({
    request,env:{...env,DB:db},verifyOidc,
    artifactVaultFactory:async()=>({putImmutable:async()=>({
      objectName:"devstudio/artifacts/project-asettrack-website/job-website-01/"+claims.runId+"-attempt-1-"+artifactSha+".zip",
      storedBytes:artifact.byteLength,sha256:artifactSha,readbackVerified:true,immutable:true
    })})
  });
  assert.equal(response.status,201);
  assert.equal((await response.json()).readback_verified,true);
});

test("Website staging artifact endpoint reports a bounded diagnostic when the request body is unavailable", async () => {
  const response=await handleB2RevisionRunnerRequest({
    request:new Request("https://devstudio.invalid/internal/b2-revision-runner/artifact-upload",{
      method:"POST",headers:{authorization:"Bearer "+OIDC_TOKEN,
        "x-b2-build-ticket":"t".repeat(43),"x-artifact-sha256":"a".repeat(64),
        "x-manifest-sha256":"b".repeat(64),"content-type":"application/zip",
        "cf-connecting-ip":"192.0.2.10"}
    }),
    env:{...env,DB:dbWith()},verifyOidc
  });
  assert.equal(response.status,413);
  assert.deepEqual(await response.json(),{
    error:"b2_artifact_body_invalid_or_too_large",
    diagnostic_code:"body_stream_unavailable"
  });
});

test("artifact receipt endpoint verifies the exact immutable B2 receipt and succeeded job", async () => {
  let expectedEvents=[];
  const jobId="f7e69d05-a365-4f27-a12e-d59d3150bba5";
  const revisionId="b2-4c597b6ecdc7-website";
  const db=dbWith({first:async (sql,args)=>{
    assert.match(sql,/build\.artifact\.readback_verified/);
    assert.match(sql,/j\.status='succeeded'/);
    assert.match(sql,/a\.run_id=\?/);
    assert.equal(args[0],jobId);
    assert.equal(args[1],revisionId);
    assert.equal(args[2],"50643351746");
    assert.equal(args[3],1);
    return {artifact_id:"artifact-verified",object_key:"devstudio/artifacts/project-asettrack-website/"+jobId+"/50643351746-attempt-1-"+ "a".repeat(64)+".zip",
      sha256:"a".repeat(64),manifest_sha256:"b".repeat(64),byte_length:12345,
      content_type:"application/zip",file_name:"website-staging.zip",run_id:"50643351746",
      run_attempt:1,readback_verified_at:"2026-12-20T15:23:00.000Z"};
  }});
  const verifier=async({token,expected})=>{
    expectedEvents=expected.eventNames;
    return {ok:token===OIDC_TOKEN,value:{...claims,eventName:"push"}};
  };
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/artifact-receipt",{
      body:{job_id:jobId,revision_id:revisionId,artifact_run_id:"50643351746",artifact_run_attempt:"1"}
    }),
    env:{...env,DB:db},verifyOidc:verifier
  });
  assert.equal(response.status,200);
  const value=await response.json();
  assert.equal(value.status,"succeeded");
  assert.equal(value.readback_verified,true);
  assert.equal(value.immutable,true);
  assert.equal(value.run_id,"50643351746");
  assert.deepEqual(expectedEvents,["push","workflow_dispatch"]);
});

test("Website staging artifact endpoint rejects artifact digest mismatch before consuming ticket", async () => {
  const artifact=new Uint8Array([1,2,3]);
  const response=await handleB2RevisionRunnerRequest({
    request:new Request("https://devstudio.invalid/internal/b2-revision-runner/artifact-upload",{
      method:"POST",headers:{authorization:"Bearer "+OIDC_TOKEN,
        "x-b2-build-ticket":"t".repeat(43),"x-artifact-sha256":"a".repeat(64),
        "x-manifest-sha256":"b".repeat(64),"content-type":"application/zip",
        "cf-connecting-ip":"192.0.2.10"},body:artifact
    }),
    env:{...env,DB:dbWith()},verifyOidc
  });
  assert.equal(response.status,422);
  assert.equal((await response.json()).error,"b2_artifact_sha256_mismatch");
});


test("result tickets are minted only for the active verified Website job and exact run", async () => {
  let insertSql="", readbackSql="";
  const db=dbWith({first:async (sql,args)=>{
    if(sql.includes("FROM jobs j")) return {
      job_id:"job-website-01",project_id:"project-asettrack-website",
      revision_id:"b2-revision-website",target:"website",status:"running",
      runner_run_id:claims.runId,source_sha256:"a".repeat(64),manifest_sha256:"b".repeat(64)
    };
    if(sql.includes("SELECT ticket_id FROM b2_revision_build_tickets")) {
      readbackSql=sql;
      return {ticket_id:args[0]};
    }
    return null;
  }});
  const originalPrepare=db.prepare.bind(db);
  db.prepare=sql=>{
    const statement=originalPrepare(sql);
    const originalBind=statement.bind;
    statement.bind=(...args)=>{
      const bound=originalBind(...args);
      if(sql.includes("INSERT INTO b2_revision_build_tickets")) {
        insertSql=sql;
        return {...bound,run:async()=>({success:true})};
      }
      return bound;
    };
    return statement;
  };
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/result-tickets",{
      body:{job_id:"job-website-01",revision_id:"b2-revision-website",ticket_kind:"artifact-upload"}
    }),
    env:{...env,DB:db},verifyOidc
  });
  assert.equal(response.status,201);
  const value=await response.json();
  assert.equal(value.ticket_kind,"artifact-upload");
  assert.match(value.ticket,/^[A-Za-z0-9_-]{43}$/);
  assert.match(insertSql,/ticket_kind/);
  assert.match(readbackSql,/consumed_at IS NULL/);
});
test("result ticket endpoint rejects unsupported ticket kind", async () => {
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/result-tickets",{
      body:{job_id:"job-website-01",revision_id:"b2-revision-website",ticket_kind:"build-download"}
    }),
    env:{...env,DB:dbWith()},verifyOidc
  });
  assert.equal(response.status,400);
  assert.equal((await response.json()).error,"invalid_b2_result_ticket_request");
});


test("scheduled B2 Website runner polls only a verified queued staging job", async () => {
  let expectedEvents=[];
  let querySql="";
  const db=dbWith({
    first:async sql=>{
      querySql=sql;
      return sql.includes("FROM jobs j")?{
        job_id:"job-website-queue-01",revision_id:"b2-revision-website",target:"website"
      }:null;
    }
  });
  const scheduleVerifier=async({token,expected})=>{
    expectedEvents=expected.eventNames;
    return {ok:token===OIDC_TOKEN,value:{...claims,eventName:"schedule"}};
  };
  const response=await handleB2RevisionRunnerRequest({
    request:new Request("https://devstudio.invalid/internal/b2-revision-runner/next-job",{
      method:"GET",headers:{authorization:"Bearer "+OIDC_TOKEN,"cf-connecting-ip":"192.0.2.10"}
    }),
    env:{...env,DB:db},verifyOidc:scheduleVerifier
  });
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{
    job_id:"job-website-queue-01",revision_id:"b2-revision-website",target:"website"
  });
  assert.deepEqual(expectedEvents,["workflow_dispatch","schedule","push"]);
  assert.match(querySql,/j.status='queued'/);
  assert.match(querySql,/source_vault_registrations/);
  assert.match(querySql,/revision_verifications/);
});

test("scheduled B2 Website runner returns an audited failed job for atomic reconciliation", async () => {
  const jobId="f7e69d05-a365-4f27-a12e-d59d3150bba5";
  const revisionId="b2-4c597b6ecdc7-website";
  const previousRunId="50641860530";
  const sql=[];
  const db=dbWith({first:async query=>{
    sql.push(query);
    if(sql.length<3) return null;
    return {job_id:jobId,revision_id:revisionId,target:"website",previous_run_id:previousRunId};
  }});
  const scheduleVerifier=async({token})=>({
    ok:token===OIDC_TOKEN,value:{...claims,eventName:"schedule"}
  });
  const response=await handleB2RevisionRunnerRequest({
    request:new Request("https://devstudio.invalid/internal/b2-revision-runner/next-job",{
      method:"GET",headers:{authorization:"Bearer "+OIDC_TOKEN,"cf-connecting-ip":"192.0.2.10"}
    }),
    env:{...env,DB:db},verifyOidc:scheduleVerifier
  });
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{
    job_id:jobId,revision_id:revisionId,target:"website",previous_run_id:previousRunId
  });
  assert.equal(sql.length,3);
  assert.match(sql[2],/j\.status='failed'/);
  assert.match(sql[2],/build\.b2_revision_job\.failed/);
  assert.match(sql[2],/json_extract\(a\.details_json,'\$\.run_id'\)=j\.runner_run_id/);
  assert.match(sql[2],/NOT EXISTS \(SELECT 1 FROM b2_build_artifacts/);
  assert.match(sql[2],/revision_verifications/);
  assert.match(sql[2],/e\.approval_required=1/);
});

test("main-branch push may poll only the authenticated Website staging queue", async () => {
  let expectedEvents=[];
  const db=dbWith({first:async sql=>sql.includes("FROM jobs j")?{
    job_id:"job-website-push-01",revision_id:"b2-revision-website",target:"website"
  }:null});
  const pushVerifier=async({token,expected})=>{
    expectedEvents=expected.eventNames;
    return {ok:token===OIDC_TOKEN,value:{...claims,eventName:"push"}};
  };
  const response=await handleB2RevisionRunnerRequest({
    request:new Request("https://devstudio.invalid/internal/b2-revision-runner/next-job",{
      method:"GET",headers:{authorization:"Bearer "+OIDC_TOKEN,"cf-connecting-ip":"192.0.2.10"}
    }),
    env:{...env,DB:db},verifyOidc:pushVerifier
  });
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{
    job_id:"job-website-push-01",revision_id:"b2-revision-website",target:"website"
  });
  assert.deepEqual(expectedEvents,["workflow_dispatch","schedule","push"]);
});

test("scheduled B2 Website runner returns no content when no eligible job is queued", async () => {
  const db=dbWith({first:async()=>null});
  const response=await handleB2RevisionRunnerRequest({
    request:new Request("https://devstudio.invalid/internal/b2-revision-runner/next-job",{
      method:"GET",headers:{authorization:"Bearer "+OIDC_TOKEN,"cf-connecting-ip":"192.0.2.10"}
    }),
    env:{...env,DB:db},verifyOidc
  });
  assert.equal(response.status,204);
});


test("scheduled B2 Website runner discovers an orphan admission after its exact ticket expires", async () => {
  const jobId="f7e69d05-a365-4f27-a12e-d59d3150bba5";
  const revisionId="b2-4c597b6ecdc7-website";
  const previousRunId="50619817659";
  const sql=[];
  const db=dbWith({first:async query=>{
    sql.push(query);
    if(sql.length===1) return null;
    return {job_id:jobId,revision_id:revisionId,target:"website",previous_run_id:previousRunId};
  }});
  const scheduleVerifier=async({token,expected})=>({
    ok:token===OIDC_TOKEN,value:{...claims,eventName:"schedule"}
  });
  const response=await handleB2RevisionRunnerRequest({
    request:new Request("https://devstudio.invalid/internal/b2-revision-runner/next-job",{
      method:"GET",headers:{authorization:"Bearer "+OIDC_TOKEN,"cf-connecting-ip":"192.0.2.10"}
    }),
    env:{...env,DB:db},verifyOidc:scheduleVerifier
  });
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{
    job_id:jobId,revision_id:revisionId,target:"website",previous_run_id:previousRunId
  });
  assert.equal(sql.length,2);
  assert.match(sql[1],/t\.ticket_kind='build-download'/);
  assert.match(sql[1],/t\.run_id=j\.runner_run_id/);
  assert.match(sql[1],/t\.expires_at <= strftime/);
  assert.match(sql[1],/NOT EXISTS \(SELECT 1 FROM b2_build_artifacts/);
  assert.match(sql[1],/j\.status='running'/);
});

test("build ticket admission trusts durable D1 read-back, not batch changes metadata", async () => {
  const jobId = "f7e69d05-a365-4f27-a12e-d59d3150bba5";
  const revisionId = "b2-4c597b6ecdc7-website";
  let batchCalled = false;
  const db = dbWith({
    first: async sql => {
      if (sql.includes("FROM jobs j INNER JOIN environments")) return {
        job_id: jobId, project_id: "project-asettrack-website",
        revision_id: revisionId, target: "website",
        source_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64)
      };
      if (sql.includes("FROM b2_revision_build_tickets")) return { ticket_id: issuedTicketId };
      if (sql.includes("FROM jobs WHERE job_id=?")) return { job_id: jobId };
      return null;
    },
    batch: async statements => {
      batchCalled = statements.length === 3;
      // Some D1 responses omit or normalize meta.changes despite successful writes.
      return statements.map(() => ({ success: true }));
    }
  });
  let issuedTicketId = null;
  const originalPrepare = db.prepare.bind(db);
  db.prepare = sql => {
    const statement = originalPrepare(sql);
    const originalBind = statement.bind;
    statement.bind = (...args) => {
      if (sql.includes("INSERT INTO b2_revision_build_tickets")) issuedTicketId = args[0];
      return originalBind(...args);
    };
    return statement;
  };
  const response = await handleB2RevisionRunnerRequest({
    request: request("/internal/b2-revision-runner/build-tickets", {
      body: { job_id: jobId, revision_id: revisionId, target: "website" }
    }),
    env: { ...env, DB: db }, verifyOidc
  });
  assert.equal(batchCalled, true);
  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.equal(payload.job_id, jobId);
  assert.equal(payload.revision_id, revisionId);
  assert.equal(payload.target, "website");
  assert.match(payload.ticket, /^[A-Za-z0-9_-]{43}$/);
});


test("Website staging reconciles only an orphaned expired admission from the exact prior run", async () => {
  const jobId="f7e69d05-a365-4f27-a12e-d59d3150bba5";
  const revisionId="b2-4c597b6ecdc7-website";
  const previousRunId="50619817659";
  let batchCount=0, readback=false;
  const db=dbWith({
    first:async sql=>{
      if(sql.includes("FROM jobs j INNER JOIN revisions")) return {
        job_id:jobId,project_id:"project-asettrack-website",revision_id:revisionId,
        runner_run_id:previousRunId,job_status:"running",source_sha256:"a".repeat(64),manifest_sha256:"b".repeat(64)
      };
      if(sql.includes("SELECT job_id FROM jobs WHERE job_id=?")) {
        readback=true; return {job_id:jobId};
      }
      return null;
    },
    batch:async statements=>{batchCount=statements.length;return statements.map(()=>({success:true}));}
  });
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/reconcile-stale-build",{
      body:{job_id:jobId,revision_id:revisionId,previous_run_id:previousRunId,target:"website"}
    }),
    env:{...env,DB:db},verifyOidc
  });
  assert.equal(response.status,200);
  assert.equal(batchCount,2);
  assert.equal(readback,true);
  assert.deepEqual(await response.json(),{status:"reconciled",job_id:jobId,revision_id:revisionId,target:"website"});
});

test("Website staging reconciliation can requeue a failed job only with its failure audit and no artifact", async () => {
  const jobId="f7e69d05-a365-4f27-a12e-d59d3150bba5";
  const revisionId="b2-4c597b6ecdc7-website";
  const previousRunId="50619817659";
  let batchCount=0, readback=false, lookupSql="";
  const db=dbWith({
    first:async sql=>{
      if(sql.includes("FROM jobs j INNER JOIN revisions")) {
        lookupSql=sql;
        return {job_id:jobId,project_id:"project-asettrack-website",revision_id:revisionId,
          runner_run_id:previousRunId,job_status:"failed",
          source_sha256:"a".repeat(64),manifest_sha256:"b".repeat(64)};
      }
      if(sql.includes("SELECT job_id FROM jobs WHERE job_id=?")) {
        readback=true; return {job_id:jobId};
      }
      return null;
    },
    batch:async statements=>{batchCount=statements.length;return statements.map(()=>({success:true}));}
  });
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/reconcile-stale-build",{
      body:{job_id:jobId,revision_id:revisionId,previous_run_id:previousRunId,target:"website"}
    }),
    env:{...env,DB:db},verifyOidc
  });
  assert.equal(response.status,200);
  assert.ok(lookupSql.includes("j.status IN ('running','failed')"));
  assert.ok(lookupSql.includes("build.b2_revision_job.failed"));
  assert.ok(lookupSql.includes("NOT EXISTS (SELECT 1 FROM b2_build_artifacts"));
  assert.equal(batchCount,2);
  assert.equal(readback,true);
  assert.deepEqual(await response.json(),{status:"reconciled",job_id:jobId,revision_id:revisionId,target:"website"});
});

test("Website staging reconciliation rejects an unrelated or malformed prior run", async () => {
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/reconcile-stale-build",{
      body:{job_id:"f7e69d05-a365-4f27-a12e-d59d3150bba5",
        revision_id:"b2-4c597b6ecdc7-website",previous_run_id:claims.runId,target:"website"}
    }),
    env:{...env,DB:dbWith()},verifyOidc
  });
  assert.equal(response.status,400);
  assert.equal((await response.json()).error,"invalid_stale_build_reconciliation_request");
});

test("Website staging reconciliation reports safe D1 lookup stage on exception", async () => {
  const db = dbWith({ first: async () => { throw new Error("sensitive D1 diagnostic"); } });
  const response = await handleB2RevisionRunnerRequest({
    request: request("/internal/b2-revision-runner/reconcile-stale-build", {
      body: { job_id: "f7e69d05-a365-4f27-a12e-d59d3150bba5", revision_id: "b2-4c597b6ecdc7-website", previous_run_id: "50619817659", target: "website" }
    }), env: { ...env, DB: db }, verifyOidc
  });
  assert.equal(response.status,503);
  assert.deepEqual(await response.json(),{error:"b2_build_job_reconciliation_failed",diagnostic_code:"d1_reconcile_lookup_stale_job"});
});


test("verified Android revision can issue only a run-bound read-only dependency-preflight ticket",async()=>{
  let insertedSql="",insertedArgs=[],expected=null;
  const db=dbWith({first:async(sql,args)=>{
    if(sql.includes("FROM source_vault_registrations")) return {
      registration_id:"reg-android",project_id:"project-asettrack-android",
      revision_id:"b2-4c597b6ecdc7-android-group",
      container_object_key:"devstudio/source/android.enc",container_sha256:"c".repeat(64),
      container_bytes:4096,archive_sha256:"a".repeat(64),archive_bytes:8192,
      manifest_object_key:"devstudio/workspace/manifests/android.json",manifest_sha256:"b".repeat(64),
      validation_level:"archive_safety_required_paths",source_object_key:"devstudio/source/android.enc",
      source_sha256:"a".repeat(64),revision_manifest_key:"devstudio/workspace/manifests/android.json",
      revision_manifest_sha:"b".repeat(64),slug:"asettrack-android"
    };
    if(sql.includes("SELECT ticket_id FROM android_dependency_preflight_tickets"))return {ticket_id:args[0]};
    return null;
  }});
  const original=db.prepare.bind(db);
  db.prepare=sql=>{const st=original(sql),bind=st.bind;st.bind=(...args)=>{if(sql.includes("INSERT INTO android_dependency_preflight_tickets")){insertedSql=sql;insertedArgs=args;}return bind(...args);};return st;};
  const verifier=async({token,expected:policy})=>{expected=policy;return {ok:token===OIDC_TOKEN,value:claims};};
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/android-dependency-preflight-ticket",{
      body:{revision_id:"b2-4c597b6ecdc7-android-group"}
    }),
    env:{...env,DB:db},verifyOidc:verifier
  });
  assert.equal(response.status,201);
  const payload=await response.json();
  assert.equal(payload.ticket_kind,"android-dependency-preflight-download");
  assert.equal(payload.target,"android-group");
  assert.equal(payload.source_sha256,"a".repeat(64));
  assert.match(payload.ticket,/^[A-Za-z0-9_-]{43}$/);
  assert.match(insertedSql,/android_dependency_preflight_tickets/);
  assert.equal(insertedArgs[5],"android-group");
  assert.equal(expected.workflowRef,"firnandabagus01-hub/asettrack-deploy-runner-/.github/workflows/devstudio-b2-source-verification.yml@refs/heads/main");
});


test("read-only Android preflight bundle consumes its isolated ticket and returns only attested source bytes",async()=>{
  const archiveBytes=new Uint8Array([0x50,0x4b,0x03,0x04,1,2,3,4]);
  const hash=async bytes=>{
    const digest=await crypto.subtle.digest("SHA-256",bytes);
    return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
  };
  const sourceHash=await hash(archiveBytes);
  const manifestBytes=new TextEncoder().encode(JSON.stringify({
    archive_size:archiveBytes.byteLength,manifest_version:1,project_slug:"asettrack-android",
    revision_id:"b2-4c597b6ecdc7-android-group",source_sha256:sourceHash,target:"android-group"
  }));
  const manifestHash=await hash(manifestBytes);
  const ticket="p".repeat(43);
  let consumedAt=null;
  const db=dbWith({first:async(sql,args)=>{
    if(sql.includes("FROM android_dependency_preflight_tickets"))return {
      ticket_id:"33333333-3333-4333-8333-333333333333",
      ticket_kind:"android-dependency-preflight-download",project_id:"project-asettrack-android",
      revision_id:"b2-4c597b6ecdc7-android-group",target:"android-group",
      container_object_key:"devstudio/source/android.enc",container_sha256:"c".repeat(64),
      container_bytes:1024,source_sha256:sourceHash,archive_bytes:archiveBytes.byteLength,
      manifest_object_key:"devstudio/workspace/manifests/android.json",manifest_sha256:manifestHash,
      repository_id:claims.repositoryId,owner_id:claims.ownerId,workflow_sha:claims.workflowSha,
      workflow_ref:claims.ref,environment:"staging",run_id:claims.runId,run_attempt:1,
      expires_at:"2099-01-01T00:00:00.000Z",validation_level:"archive_safety_required_paths",
      slug:"asettrack-android"
    };
    if(sql.includes("SELECT ticket_id FROM android_dependency_preflight_tickets"))return args[2]===consumedAt?{ticket_id:args[0]}:null;
    return null;
  }});
  const prepare=db.prepare.bind(db);
  db.prepare=sql=>{
    const statement=prepare(sql),bind=statement.bind;
    statement.bind=(...args)=>{
      const bound=bind(...args);
      if(sql.includes("UPDATE android_dependency_preflight_tickets SET consumed_at"))return {...bound,run:async()=>{consumedAt=args[0];return {success:true};}};
      if(sql.includes("SELECT ticket_id FROM android_dependency_preflight_tickets"))return {...bound,first:async()=>args[2]===consumedAt?{ticket_id:args[0]}:null};
      return bound;
    };
    return statement;
  };
  const response=await handleB2RevisionRunnerRequest({
    request:new Request("https://devstudio.invalid/internal/b2-revision-runner/source-bundle",{
      method:"GET",headers:{authorization:"Bearer "+OIDC_TOKEN,"x-b2-revision-ticket":ticket,"cf-connecting-ip":"192.0.2.10"}
    }),
    env:{...env,DB:db},verifyOidc,
    inspectorFactory:async()=>({readImmutable:async()=>({readbackVerified:true,storedBytes:1024,bytes:new Uint8Array(1024)})}),
    workspaceFactory:async()=>({readImmutable:async()=>({readbackVerified:true,bytes:manifestBytes})}),
    decrypt:async()=>archiveBytes,
    inspectZip:()=>({ok:true,value:{entryCount:3,entries:[
      "ANDROID/04_PRODUCTION_WORK/gradle/wrapper/gradle-wrapper.properties",
      "ANDROID/04_PRODUCTION_WORK/gradle/wrapper/gradle-wrapper.jar",
      "ANDROID/04_PRODUCTION_WORK/gradlew",
      "ANDROID/04_PRODUCTION_WORK/settings.gradle",
      "ANDROID/04_PRODUCTION_WORK/app/build.gradle"
    ]}})
  });
  assert.equal(response.status,200);
  assert.equal(response.headers.get("x-source-sha256"),sourceHash);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()),archiveBytes);
  assert.ok(consumedAt);
});


test("Android result ticket is isolated to Android OIDC and exact verified staging job", async () => {
  let expectedOidc;
  let insertedSql = "";
  let insertedArgs = [];
  const db = dbWith({
    first: async (sql,args) => {
      if (sql.includes("FROM jobs j")) {
        assert.match(sql,/j\.target='android-group'/);
        assert.match(sql,/p\.slug='asettrack-android'/);
        assert.match(sql,/revision_verifications/);
        assert.deepEqual(args,["android-job-12345678","b2-android-revision",claims.runId]);
        return {
          job_id:args[0],project_id:"project-asettrack-android",
          revision_id:args[1],target:"android-group",status:"running",
          runner_run_id:claims.runId,source_sha256:"a".repeat(64),
          manifest_sha256:"b".repeat(64)
        };
      }
      if (sql.includes("SELECT ticket_id FROM b2_revision_build_tickets"))
        return {ticket_id:args[0]};
      return null;
    }
  });
  const originalPrepare=db.prepare.bind(db);
  db.prepare=sql=>{
    const statement=originalPrepare(sql);
    const originalBind=statement.bind;
    statement.bind=(...args)=>{
      if(sql.includes("INSERT INTO b2_revision_build_tickets")){
        insertedSql=sql;
        insertedArgs=args;
      }
      return originalBind(...args);
    };
    return statement;
  };
  const verifier=async({token,expected})=>{
    expectedOidc=expected;
    return {ok:token===OIDC_TOKEN,value:{
      ...claims,
      workflowRef:"firnandabagus01-hub/asettrack-deploy-runner-/.github/workflows/devstudio-b2-android-staging.yml@refs/heads/main"
    }};
  };
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/android-result-tickets",{
      body:{job_id:"android-job-12345678",revision_id:"b2-android-revision",ticket_kind:"artifact-upload"}
    }),
    env:{...env,DB:db},verifyOidc:verifier
  });
  assert.equal(response.status,201);
  const payload=await response.json();
  assert.equal(payload.target,"android-group");
  assert.equal(payload.ticket_kind,"artifact-upload");
  assert.match(payload.ticket,/^[A-Za-z0-9_-]{43}$/);
  assert.equal(expectedOidc.workflowRef,
    "firnandabagus01-hub/asettrack-deploy-runner-/.github/workflows/devstudio-b2-android-staging.yml@refs/heads/main");
  assert.deepEqual(expectedOidc.eventNames,["workflow_dispatch","push"]);
  assert.match(insertedSql,/INSERT INTO b2_revision_build_tickets/);
  assert.equal(insertedArgs[6],"android-group");
  assert.equal(insertedArgs[9],claims.repositoryId);
  assert.equal(insertedArgs[10],claims.ownerId);
  assert.equal(insertedArgs[12],"refs/heads/main");
  assert.equal(insertedArgs[13],claims.runId);
  assert.equal(insertedArgs[14],Number(claims.runAttempt));
});

test("Android multipart session binds the consumed ticket to the exact staging run", async () => {
  const ticket="t".repeat(43);
  const uploadId="upload-android-123";
  let startedArgs;
  let batchSql=[];
  const db=dbWith({
    first:async(sql,args)=>{
      if(sql.includes("FROM b2_revision_build_tickets t INNER JOIN jobs j")) {
        assert.match(sql,/t\.ticket_kind='artifact-upload'/);
        return {
          ticket_id:"ticket-android-123",project_id:"project-asettrack-android",
          revision_id:"b2-android-revision",job_id:"android-job-12345678",
          target:"android-group",source_sha256:"a".repeat(64),manifest_sha256:"b".repeat(64),
          repository_id:claims.repositoryId,owner_id:claims.ownerId,workflow_sha:claims.workflowSha,
          workflow_ref:claims.ref,environment:"staging",run_id:claims.runId,run_attempt:1,
          job_status:"running",runner_run_id:claims.runId,
          revision_source_sha256:"a".repeat(64),revision_manifest_sha256:"b".repeat(64),
          verified_source_sha256:"a".repeat(64),verified_manifest_sha256:"b".repeat(64)
        };
      }
      if(sql.includes("SELECT upload_id FROM android_b2_artifact_uploads"))
        return {upload_id:args[0]};
      return null;
    },
    batch:async statements=>{
      batchSql=statements.map(s=>s.sql);
      return statements.map(()=>({success:true,meta:{changes:1}}));
    }
  });
  const req=new Request("https://devstudio.invalid/internal/b2-revision-runner/android-artifact-sessions",{
    method:"POST",
    headers:{authorization:"Bearer "+OIDC_TOKEN,"content-type":"application/json",
      "cf-connecting-ip":"192.0.2.10","x-b2-build-ticket":ticket},
    body:JSON.stringify({
      job_id:"android-job-12345678",revision_id:"b2-android-revision",
      content_type:"application/vnd.android.package-archive",file_name:"release.apk",
      expected_sha256:"c".repeat(64),expected_bytes:1024*1024,part_count:1
    })
  });
  const response=await handleB2RevisionRunnerRequest({
    request:req,env:{...env,DB:db},verifyOidc,
    artifactVaultFactory:async()=>({
      startLargeFile:async args=>{
        startedArgs=args;
        return {fileId:"4_z-android-large-file",objectName:args.objectName};
      }
    })
  });
  const payload=await response.json();
  assert.equal(response.status,201,`Android multipart session rejected: ${JSON.stringify(payload)}`);
  assert.equal(payload.status,"uploading");
  assert.equal(payload.part_count,1);
  assert.equal(startedArgs.contentType,"application/vnd.android.package-archive");
  assert.equal(startedArgs.expectedBytes,1024*1024);
  assert.match(startedArgs.objectName,/\.apk$/);
  assert.equal(batchSql.length,2);
  assert.match(batchSql[0],/UPDATE b2_revision_build_tickets SET consumed_at/);
  assert.match(batchSql[1],/INSERT INTO android_b2_artifact_uploads/);
});

test("Android result ticket rejects non-artifact ticket kinds", async () => {
  let verifierCalled=false;
  const verifier=async()=>{verifierCalled=true;return {ok:true,value:claims};};
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/android-result-tickets",{
      body:{job_id:"android-job-12345678",revision_id:"b2-android-revision",ticket_kind:"job-failure"}
    }),
    env:{...env,DB:dbWith()},verifyOidc:verifier
  });
  assert.equal(response.status,400);
  assert.equal((await response.json()).error,"invalid_android_result_ticket_request");
  assert.equal(verifierCalled,true);
});

test("Android multipart part endpoint reserves a unique part before B2 upload and persists its receipt", async () => {
  const bytes=new Uint8Array([7,8,9,10]);
  const digest=await crypto.subtle.digest("SHA-1",bytes);
  const sha1=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
  const uploadId="11111111-1111-4111-8111-111111111111";
  let persistedReservationId;
  const seen=[];
  const db=dbWith({
    first:async(sql,args)=>{
      seen.push({kind:"first",sql,args});
      if(sql.includes("SELECT p.part_number,content_length,sha1")) return null;
      if(sql.includes("SELECT reservation_id,expected_bytes")) return {
        reservation_id:persistedReservationId,expected_bytes:bytes.byteLength,expected_sha1:sha1,status:"uploading"
      };
      if(sql.includes("SELECT p.part_number,p.content_length,p.sha1")) return {
        part_number:1,content_length:bytes.byteLength,sha1
      };
      if(sql.includes("SELECT u.upload_id,u.job_id")) return {
        upload_id:uploadId,job_id:"android-job-12345678",project_id:"project-asettrack-android",
        revision_id:"b2-android-revision",b2_file_id:"4_z-android-large-file",expected_bytes:4,
        part_count:1,run_id:claims.runId,run_attempt:1,status:"uploading",
        job_status:"running",runner_run_id:claims.runId,
        repository_id:claims.repositoryId,owner_id:claims.ownerId,
        workflow_sha:claims.workflowSha,workflow_ref:claims.ref,environment:claims.environment
      };
      return null;
    }
  });
  const originalPrepare=db.prepare.bind(db);
  db.prepare=sql=>{
    const st=originalPrepare(sql),bind=st.bind;
    st.bind=(...args)=>{seen.push({kind:"bind",sql,args});if(sql.includes("INSERT INTO android_b2_artifact_part_reservations"))persistedReservationId=args[2];return bind(...args);};
    return st;
  };
  const req=new Request("https://devstudio.invalid/internal/b2-revision-runner/android-artifact-parts",{
    method:"POST",headers:{
      authorization:"Bearer "+OIDC_TOKEN,"content-type":"application/octet-stream",
      "content-length":String(bytes.byteLength),"cf-connecting-ip":"192.0.2.10",
      "x-b2-upload-id":uploadId,"x-b2-part-number":"1","x-b2-part-sha1":sha1
    },body:bytes
  });
  let b2Args;
  const response=await handleB2RevisionRunnerRequest({
    request:req,env:{...env,DB:db},verifyOidc,
    artifactVaultFactory:async()=>({uploadLargeFilePart:async args=>{
      b2Args={...args,bytes:undefined};
      return {fileId:"4_z-android-large-file",partNumber:1,contentLength:4,contentSha1:sha1};
    }})
  });
  const payload=await response.json();
  assert.equal(response.status,201,JSON.stringify(payload));
  assert.equal(payload.status,"verified");
  assert.equal(payload.sha1,sha1);
  assert.equal(b2Args.fileId,"4_z-android-large-file");
  assert.equal(b2Args.partNumber,1);
  assert.ok(seen.find(x=>x.sql?.includes("INSERT INTO android_b2_artifact_part_reservations")));
  assert.ok(seen.find(x=>x.sql?.includes("INSERT INTO android_b2_artifact_upload_parts")));
  assert.ok(seen.find(x=>x.sql?.includes("SET status='verified',completed_at")));
});

test("Android multipart finalize requires every verified part and independent B2 SHA-256 read-back", async () => {
  const uploadId="22222222-2222-4222-8222-222222222222";
  const expectedSha="c".repeat(64);
  const upload={
    upload_id:uploadId,job_id:"android-job-12345678",project_id:"project-asettrack-android",
    revision_id:"b2-android-revision",target:"android-group",ticket_id:"ticket-android-1",
    b2_file_id:"4_z-android-large-file",object_key:"devstudio/artifacts/project-asettrack-android/job-android/release.apk",
    file_name:"release.apk",content_type:"application/vnd.android.package-archive",
    expected_sha256:expectedSha,expected_bytes:4,part_count:1,run_id:claims.runId,run_attempt:1,
    status:"uploading",job_status:"running",runner_run_id:claims.runId,
    repository_id:claims.repositoryId,owner_id:claims.ownerId,workflow_sha:claims.workflowSha,
    workflow_ref:claims.ref,environment:claims.environment
  };
  const seen=[];
  const db={
    prepare(sql){
      return {bind(...args){
        return {
          sql,args,
          first:async()=>{
            seen.push(sql);
            if(sql.includes("SELECT u.*,j.status"))return upload;
            if(sql.includes("SELECT status FROM android_b2_artifact_uploads"))return {status:"finishing"};
            if(sql.includes("SELECT COUNT(*) AS count"))return {count:1,verified_count:1};
            if(sql.includes("SELECT u.status,u.readback_verified_at"))return {status:"verified",readback_verified_at:"2026-12-21T15:00:00.000Z",job_status:"succeeded",artifact_object_key:"devstudio/artifacts/project-asettrack-android/job-android/release.apk",artifact_sha256:expectedSha};
            return null;
          },
          all:async()=>({results:[{part_number:1,content_length:4,sha1:"d".repeat(40),b2_file_id:upload.b2_file_id}]}),
          run:async()=>{seen.push(sql);return {success:true,meta:{changes:1}};}
        };
      }};
    },
    batch:async statements=>{for(const statement of statements)seen.push(statement.sql);return statements.map(()=>({success:true,meta:{changes:1}}));}
  };
  let readbackArgs,finishCalled=false;
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/android-artifact-finalize",{
      body:{upload_id:uploadId}
    }),
    env:{...env,DB:db},verifyOidc,
    artifactVaultFactory:async()=>({
      readbackLargeFileParts:async args=>{
        readbackArgs=args;
        return {readbackVerified:true,verifiedBytes:4,sha256:expectedSha};
      },
      finishLargeFile:async()=>{finishCalled=true;throw new Error("should_not_finish_if_already_readable");}
    })
  });
  const payload=await response.json();
  assert.equal(response.status,201,JSON.stringify(payload));
  assert.equal(payload.status,"verified");
  assert.equal(payload.readback_verified,true);
  assert.equal(payload.sha256,expectedSha);
  assert.equal(readbackArgs.fileId,upload.b2_file_id);
  assert.equal(readbackArgs.parts[0].partNumber,1);
  assert.equal(readbackArgs.expectedBytes,4);
  assert.equal(readbackArgs.expectedSha256,expectedSha);
  assert.equal(finishCalled,false);
  assert.ok(seen.some(sql=>sql.includes("SET status='finishing'")));
  assert.ok(seen.some(sql=>sql.includes("SET status='verified'")));
});

test("Android Build Center receipt is returned only for a succeeded read-back-verified staging artifact", async () => {
  const expectedSha="c".repeat(64);
  const db=dbWith({first:async(sql,args)=>{
    assert.match(sql,/android_b2_artifact_uploads/);
    assert.match(sql,/u\.status='verified'/);
    assert.match(sql,/j\.status='succeeded'/);
    assert.match(sql,/build\.android_b2_artifact\.readback_verified/);
    assert.deepEqual(args,["android-job-12345678","b2-android-revision",claims.runId,1]);
    return {
      upload_id:"33333333-3333-4333-8333-333333333333",
      object_key:"devstudio/artifacts/project-asettrack-android/android-job/release.apk",
      expected_sha256:expectedSha,expected_bytes:123456,content_type:"application/vnd.android.package-archive",
      file_name:"release.apk",run_id:claims.runId,run_attempt:1,
      readback_verified_at:"2026-12-21T15:30:00.000Z"
    };
  }});
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/android-artifact-receipt",{
      body:{job_id:"android-job-12345678",revision_id:"b2-android-revision",
        artifact_run_id:claims.runId,artifact_run_attempt:"1"}
    }),
    env:{...env,DB:db},verifyOidc
  });
  const payload=await response.json();
  assert.equal(response.status,200,JSON.stringify(payload));
  assert.equal(payload.status,"succeeded");
  assert.equal(payload.readback_verified,true);
  assert.equal(payload.immutable,true);
  assert.equal(payload.sha256,expectedSha);
  assert.equal(payload.byte_length,123456);
});

test("Android dependency capsule session is bound to the exact attested B2 revision and source-verification run", async () => {
  const events=[];
  const capsuleId="44444444-4444-4444-8444-444444444444";
  const db=dbWith({first:async(sql,args)=>{
    events.push({sql,args});
    if(sql.includes("FROM source_vault_registrations s")) return {
      project_id:"project-asettrack-android",revision_id:"b2-android-revision",
      source_sha256:"a".repeat(64),manifest_sha256:"b".repeat(64),
      revision_source_sha256:"a".repeat(64),revision_manifest_sha256:"b".repeat(64)
    };
    if(sql.includes("SELECT capsule_id FROM android_dependency_capsules")) return {capsule_id:args[0]};
    return null;
  }});
  let startArgs;
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/android-capsule-sessions",{
      body:{revision_id:"b2-android-revision",expected_sha256:"c".repeat(64),
        expected_bytes:10*1024*1024,part_count:1}
    }),
    env:{...env,DB:db},verifyOidc,
    artifactVaultFactory:async()=>({
      startLargeFile:async args=>{
        startArgs=args;
        return {fileId:"4_z-capsule-file",objectName:args.objectName,expectedBytes:args.expectedBytes};
      }
    })
  });
  const payload=await response.json();
  assert.equal(response.status,201,JSON.stringify(payload));
  assert.equal(payload.status,"uploading");
  assert.match(payload.capsule_id,/^[0-9a-f-]{36}$/);
  assert.equal(payload.capsule_sha256,"c".repeat(64));
  assert.equal(startArgs.contentType,"application/zip");
  assert.equal(startArgs.expectedBytes,10*1024*1024);
  assert.match(startArgs.objectName,/dependency-capsules/);
  assert.match(startArgs.objectName,/b2-android-revision/);
  assert.ok(events.some(x=>x.sql.includes("revision_verifications")));
});

const androidClaims={
  ...claims,
  workflowRef:"firnandabagus01-hub/asettrack-deploy-runner-/.github/workflows/devstudio-b2-android-staging.yml@refs/heads/main"
};
const androidVerifyOidc=async({token,expected})=>({
  ok:token===OIDC_TOKEN && expected.audience===env.DEVSTUDIO_OIDC_AUDIENCE,
  value:androidClaims
});

test("Android capsule read-back streams the exact finishing B2 object to its OIDC-bound source-verification run", async () => {
  const bytes=new Uint8Array([1,2,3,4,5]);
  const capsule={
    capsule_id:"44444444-4444-4444-8444-444444444444",
    project_id:"project-asettrack-android",revision_id:"b2-android-revision",
    source_sha256:"a".repeat(64),manifest_sha256:"b".repeat(64),
    b2_file_id:"4_z-capsule-file",capsule_sha256:"c".repeat(64),
    expected_bytes:5,part_count:1,status:"uploading",
    repository_id:claims.repositoryId,owner_id:claims.ownerId,
    workflow_sha:claims.workflowSha,workflow_ref:claims.ref,environment:claims.environment
  };
  let finishedArgs=null,downloadArgs=null,transitioned=false;
  const db={
    prepare(sql) {
      return {bind(...args) {
        return {
          first:async()=>{
            if(sql.includes("SELECT * FROM android_dependency_capsules")) return capsule;
            if(sql.includes("SELECT status FROM android_dependency_capsules")) return {status:"finishing"};
            if(sql.includes("FROM android_dependency_capsule_part_reservations")) return {count:1,verified_count:1};
            return null;
          },
          all:async()=>({results:[{part_number:1,content_length:5,sha1:"d".repeat(40),b2_file_id:capsule.b2_file_id}]}),
          run:async()=>{transitioned=true;return {success:true,meta:{changes:1}};}
        };
      }};
    },
    batch:async statements=>statements.map(()=>({success:true,meta:{changes:1}})),
  };
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/android-capsule-readback",{
      body:{capsule_id:capsule.capsule_id}
    }),
    env:{...env,DB:db},verifyOidc,
    artifactVaultFactory:async()=>({
      finishLargeFile:async args=>{finishedArgs=args;},
      downloadLargeFile:async args=>{
        downloadArgs=args;
        return {body:new ReadableStream({start(controller){controller.enqueue(bytes);controller.close();}}),contentLength:5};
      }
    })
  });
  const readbackError=response.status===200 ? null : await response.clone().json();
  assert.equal(response.status,200,JSON.stringify(readbackError));
  assert.equal(response.headers.get("x-capsule-id"),capsule.capsule_id);
  assert.equal(response.headers.get("x-capsule-sha256"),capsule.capsule_sha256);
  assert.equal(response.headers.get("content-length"),"5");
  assert.equal(transitioned,true);
  assert.equal(finishedArgs.fileId,capsule.b2_file_id);
  assert.equal(downloadArgs.fileId,capsule.b2_file_id);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()),bytes);
});

test("Android capsule finalization only records the runner-computed exact SHA-256 and byte length", async () => {
  const capsule={
    capsule_id:"44444444-4444-4444-8444-444444444444",
    run_id:claims.runId,run_attempt:1,repository_id:claims.repositoryId,
    owner_id:claims.ownerId,workflow_sha:claims.workflowSha,
    workflow_ref:claims.ref,environment:claims.environment,
    status:"finishing",revision_id:"b2-android-revision",
    object_key:"devstudio/artifacts/android/capsule.zip",
    capsule_sha256:"c".repeat(64),expected_bytes:5,part_count:1,
    b2_file_id:"4_z-capsule-file"
  };
  const db={
    prepare(sql) {
      return {bind(...args) {
        return {
          first:async()=>{
            if(sql.includes("SELECT * FROM android_dependency_capsules")) return capsule;
            if(sql.includes("FROM android_dependency_capsule_part_reservations")) return {count:1,verified_count:1};
            if(sql.includes("SELECT status,readback_verified_at")) return {status:"verified",readback_verified_at:args[1]};
            return null;
          },
          all:async()=>({results:[{part_number:1,content_length:5,sha1:"d".repeat(40),b2_file_id:capsule.b2_file_id}]}),
          run:async()=>({success:true,meta:{changes:1}})
        };
      }};
    },
    batch:async statements=>statements.map(()=>({success:true,meta:{changes:1}})),
  };
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/android-capsule-finalize",{
      body:{capsule_id:capsule.capsule_id,readback_sha256:"c".repeat(64),readback_bytes:5}
    }),
    env:{...env,DB:db},verifyOidc
  });
  const value=await response.json();
  assert.equal(response.status,201,JSON.stringify(value));
  assert.equal(value.status,"verified");
  assert.equal(value.readback_verified,true);
  assert.equal(value.sha256,capsule.capsule_sha256);
  assert.equal(value.byte_length,capsule.expected_bytes);
});

test("Android queue exposes only jobs with exact attested source and read-back-verified B2 capsule", async () => {
  let sqlSeen="";
  const db=dbWith({first:async sql=>{
    sqlSeen=sql;
    return {job_id:"android-job-12345678",revision_id:"b2-android-revision",target:"android-group"};
  }});
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/android-next-job",{method:"GET"}),
    env:{...env,DB:db},verifyOidc:androidVerifyOidc
  });
  const payload=await response.json();
  assert.equal(response.status,200);
  assert.equal(payload.target,"android-group");
  assert.match(sqlSeen,/INNER JOIN android_dependency_capsules c/);
  assert.match(sqlSeen,/c\.status='verified'/);
  assert.match(sqlSeen,/android_sandbox_image_attestations/);
  assert.match(sqlSeen,/s\.archive_sha256=r\.source_sha256/);
});

test("Android build admission atomically issues one-time source and failure tickets only with verified capsule", async () => {
  let admissionSql="",persistedArgs=[];
  const db=dbWith({first:async(sql,args)=>{
    if(sql.includes("SELECT j.job_id,j.project_id,j.revision_id")) { admissionSql=sql; return {
      job_id:"android-job-12345678",project_id:"project-asettrack-android",
      revision_id:"b2-android-revision",target:"android-group",
      source_sha256:"a".repeat(64),manifest_sha256:"b".repeat(64),
      capsule_sha256:"c".repeat(64),capsule_bytes:123456,
      capsule_object_key:"devstudio/artifacts/project-asettrack-android/dependency-capsules/capsule.zip"
    }; }
    if(sql.includes("SELECT t.ticket_id,f.ticket_id AS failure_ticket_id")) {
      persistedArgs=args;
      return {ticket_id:args[0],failure_ticket_id:args[2],status:"running",runner_run_id:androidClaims.runId};
    }
    return null;
  }});
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/android-build-tickets",{
      body:{job_id:"android-job-12345678",revision_id:"b2-android-revision"}
    }),
    env:{...env,DB:db},verifyOidc:androidVerifyOidc
  });
  const payload=await response.json();
  assert.equal(response.status,201,JSON.stringify(payload));
  assert.equal(payload.target,"android-group");
  assert.equal(payload.ticket_kind,"build-download");
  assert.match(payload.ticket,/^[A-Za-z0-9_-]{43}$/);
  assert.match(payload.failure_ticket,/^[A-Za-z0-9_-]{43}$/);
  assert.equal(payload.capsule_sha256,"c".repeat(64));
  assert.equal(payload.capsule_bytes,123456);
  assert.match(admissionSql,/INNER JOIN android_dependency_capsules c/);
  assert.match(admissionSql,/c\.status='verified'/);
  assert.match(admissionSql,/android_sandbox_image_attestations/);
  assert.equal(persistedArgs.length,12);
});

const imageClaims={
  ...claims,
  workflowRef:"firnandabagus01-hub/asettrack-deploy-runner-/.github/workflows/devstudio-android-sandbox-image-validation.yml@refs/heads/main"
};
const imageVerifyOidc=async({token,expected})=>({
  ok:token===OIDC_TOKEN && expected.audience===env.DEVSTUDIO_OIDC_AUDIENCE,
  value:imageClaims
});
test("Android sandbox image attestation accepts only the immutable published digest and exact toolchain", async () => {
  const db=dbWith({first:async(sql,args)=>{
    if(sql.includes("SELECT project_id FROM projects")) return {project_id:"project-asettrack-android"};
    assert.match(sql,/android_sandbox_image_attestations/);
    assert.equal(args[1],"sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea");
    return {attestation_id:"55555555-5555-4555-8555-555555555555",
      project_id:"project-asettrack-android",image_digest:args[1],
      status:"verified",verified_at:"2026-12-21T16:00:00.000Z"};
  }});
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/android-sandbox-image-attestations",{
      body:{image_ref:"ghcr.io/cirruslabs/android-sdk:36@sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea",
        image_digest:"sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea",
        platform:"linux/amd64",jdk_major:21,android_platform:36,build_tools_version:"36.0.0"}
    }),
    env:{...env,DB:db},verifyOidc:imageVerifyOidc
  });
  const payload=await response.json();
  assert.equal(response.status,201,JSON.stringify(payload));
  assert.equal(payload.status,"verified");
  assert.equal(payload.platform,"linux/amd64");
  assert.equal(payload.jdk_major,21);
  assert.equal(payload.android_platform,36);
  assert.equal(payload.build_tools_version,"36.0.0");
});

test("Android artifact finalize returns the verified receipt idempotently after job success", async () => {
  const uploadId="66666666-6666-4666-8666-666666666666";
  const db=dbWith({first:async(sql,args)=>{
    assert.match(sql,/android_b2_artifact_uploads/);
    assert.deepEqual(args,[uploadId,claims.runId,1]);
    return {
      upload_id:uploadId,job_id:"android-job-12345678",project_id:"project-asettrack-android",
      revision_id:"b2-android-revision",object_key:"devstudio/artifacts/project-asettrack-android/android-job/release.apk",
      expected_sha256:"d".repeat(64),expected_bytes:123456,part_count:1,
      status:"verified",job_status:"succeeded",runner_run_id:claims.runId,
      repository_id:claims.repositoryId,owner_id:claims.ownerId,workflow_sha:claims.workflowSha,
      workflow_ref:claims.ref,environment:claims.environment,readback_verified_at:"2026-12-21T16:45:00.000Z"
    };
  }});
  let batchCalled=false;
  db.batch=async()=>{batchCalled=true;throw new Error("verified Android finalization must not repeat B2 writes");};
  const response=await handleB2RevisionRunnerRequest({
    request:request("/internal/b2-revision-runner/android-artifact-finalize",{
      body:{upload_id:uploadId}
    }),
    env:{...env,DB:db},verifyOidc
  });
  const payload=await response.json();
  assert.equal(response.status,200,JSON.stringify(payload));
  assert.equal(payload.status,"verified");
  assert.equal(payload.idempotent,true);
  assert.equal(payload.readback_verified,true);
  assert.equal(batchCalled,false);
});
