import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const ORIGIN = "https://palapa-devstudio-api.workers.dev";
const SECRET = "test-session-secret-for-api-route-that-is-long";
const UID = "build-operator-uid";
const b64 = value => Buffer.from(JSON.stringify(value)).toString("base64url");

function env(overrides = {}) {
  return {
    APP_ORIGIN: ORIGIN,
    FIREBASE_PROJECT_ID: "palapa-devstudio-test",
    FIREBASE_API_KEY: "public-test-api-key",
    FIREBASE_AUTH_DOMAIN: "palapa-devstudio-test.firebaseapp.com",
    FIREBASE_APP_ID: "1:123456:web:abcdef",
    SESSION_SECRET: SECRET,
    ASSETS: { fetch: async () => new Response("private") },
    ...overrides
  };
}
async function cookie(role = "operator") {
  const now = Math.floor(Date.now() / 1000);
  const payload = { uid: UID, email: "operator@example.test", role, iat: now,
    exp: now + 600, csrf: "csrf-value-that-is-long-enough-for-session" };
  const body = b64(payload);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return "devstudio_session=" + body + "." + Buffer.from(signature).toString("base64url");
}
function request(body, options = {}, slug = "asettrack-dev") {
  return new Request(ORIGIN + "/api/v1/projects/" + slug + "/jobs", {
    method: "POST",
    headers: { cookie: options.cookie, origin: options.origin ?? ORIGIN,
      "x-csrf-token": options.csrf ?? "csrf-value-that-is-long-enough-for-session",
      "content-type": "application/json", "cf-connecting-ip": "192.0.2.80" },
    body: JSON.stringify(body)
  });
}
const body = { revision_id: "revision-immutable-01", target: "website", environment: "staging" };
function enabled(DB) {
  return env({ DEVSTUDIO_BUILD_CENTER_ENABLED: "true", DB,
    API_RATE_LIMITER: { async limit() { return { success: true }; } } });
}

test("Build Center creates a queued job only for a member, fixed target and non-production environment", async () => {
  const calls = [];
  const DB = {
    prepare(sql) {
      calls.push({ sql, values: [] });
      const call = calls[calls.length - 1];
      return { bind(...values) {
        call.values = values;
        return { sql, values, async first() {
          if (sql.includes("source_intake_claims"))
            return { claim_id: "claim-immutable-01" };
          return null;
        } };
      } };
    },
    async batch(statements) {
      assert.equal(statements.length, 2);
      return [{ meta: { changes: 1 } }, { meta: { changes: 1 } }];
    }
  };
  const session = await cookie();
  const response = await worker.fetch(request(body, { cookie: session }), enabled(DB));
  assert.equal(response.status, 202);
  const result = await response.json();
  assert.equal(result.job.status, "queued");
  assert.equal(result.job.revision_id, body.revision_id);
  assert.equal(result.job.target, "website");
  assert.equal(result.job.environment, "staging");
  assert.equal(result.claim_id, "claim-immutable-01");
  assert.equal(result.dispatch, "manual_workflow_dispatch_required");
  assert.equal(result.workflow, "devstudio-staging.yml");
  assert.match(calls[0].sql, /source_vault_registrations/);
  assert.deepEqual(calls[0].values, [UID, body.revision_id, "asettrack-dev"]);
  assert.match(calls[1].sql, /INNER JOIN source_intake_claims c/);
  assert.match(calls[1].sql, /c\.storage_status IN \('stored','accounted'\)/);
  assert.match(calls[1].sql, /c\.source_readback_verified_at IS NOT NULL/);
  assert.match(calls[1].sql, /c\.manifest_readback_verified_at IS NOT NULL/);
  assert.match(calls[1].sql, /c\.verification_id = v\.verification_id/);
  assert.match(calls[2].sql, /INSERT INTO jobs/);
  assert.match(calls[2].sql, /INNER JOIN source_intake_claims c/);
  assert.match(calls[2].sql, /INNER JOIN environments e/);
  assert.match(calls[3].sql, /build\.requested/);
  assert.match(calls[3].values[2], /claim-immutable-01/);
  assert.deepEqual(calls[1].values, [UID, body.revision_id, "asettrack-dev"]);
  assert.equal(calls[2].values[1], UID);
  assert.deepEqual(calls[2].values.slice(2), [UID, body.revision_id, "claim-immutable-01", "asettrack-dev"]);
});

test("Build Center fails closed when a verified B2 source claim is missing", async () => {
  let batchCalled = false;
  const DB = {
    prepare(sql) { return { bind(...values) { return { sql, values, async first() { return null; } }; } }; },
    async batch() { batchCalled = true; throw new Error("must not insert a job"); }
  };
  const response = await worker.fetch(request(body, { cookie: await cookie() }), enabled(DB));
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "verified_b2_source_claim_required" });
  assert.equal(batchCalled, false);
});

test("Build Center keeps Development unavailable", async () => {
  const session = await cookie();
  const noDb = enabled({ batch() { throw new Error("must not execute"); } });
  const response = await worker.fetch(request({ ...body, environment: "development" }, { cookie: session }), noDb);
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "build_target_not_available" });
});

test("Build Center rejects viewers, missing CSRF, cross-origin and production requests", async () => {
  const noDb = enabled({ batch() { throw new Error("should not execute"); } });
  const viewer = await worker.fetch(request(body, { cookie: await cookie("viewer") }), noDb);
  assert.equal(viewer.status, 403);
  const missingCsrf = await worker.fetch(request(body, { cookie: await cookie(), csrf: "wrong" }), noDb);
  assert.equal(missingCsrf.status, 403);
  const crossOrigin = await worker.fetch(request(body, { cookie: await cookie(), origin: "https://evil.example" }), noDb);
  assert.equal(crossOrigin.status, 403);
  const production = await worker.fetch(request({ ...body, environment: "production" }, { cookie: await cookie() }), noDb);
  assert.equal(production.status, 409);
});

test("Build Center rejects arbitrary targets, extra fields, malformed JSON and overlarge requests", async () => {
  const DB = { batch() { throw new Error("must not write invalid request"); } };
  const e = enabled(DB);
  for (const invalid of [
    { ...body, workflow: "user-supplied.yml" },
    { ...body, revision_id: "" }
  ]) {
    const response = await worker.fetch(request(invalid, { cookie: await cookie() }), e);
    assert.equal(response.status, 400);
  }
  const unsupportedEnvironment = await worker.fetch(request({ ...body, environment: "production" }, { cookie: await cookie() }), e);
  assert.equal(unsupportedEnvironment.status, 409);
  for (const target of ["arbitrary-shell", "infrastructure-check"]) {
    const response = await worker.fetch(request({ ...body, target }, { cookie: await cookie() }), e);
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "build_target_not_available" });
  }
});

test("Build Center rate limits and fails closed if atomic audit/job batch fails", async () => {
  const session = await cookie();
  const rateLimited = await worker.fetch(request(body, { cookie: session }), env({
    DEVSTUDIO_API_ENABLED: "false",
    DEVSTUDIO_BUILD_CENTER_ENABLED: "true",
    API_RATE_LIMITER: { async limit({ key }) { return { success: !key.startsWith("build-request:ip:") }; } },
    DB: { batch() { throw new Error("must not write after rate limit"); } }
  }));
  assert.equal(rateLimited.status, 429);
  const failed = await worker.fetch(request(body, { cookie: session }), enabled({
    prepare(sql) { return { bind(...values) { return { sql, values, async first() {
      return { claim_id: "claim-immutable-01" };
    } }; } }; },
    async batch() { throw new Error("private database failure"); }
  }));
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: "service_unavailable" });
});

test("Build Center uses its isolated flag while the global API remains disabled", async () => {
  const session = await cookie();
  const globallyEnabledButBuildCenterLocked = await worker.fetch(request(body, { cookie: session }), env({
    DEVSTUDIO_API_ENABLED: "true", DB: {},
    API_RATE_LIMITER: { async limit() { return { success: true }; } }
  }));
  assert.equal(globallyEnabledButBuildCenterLocked.status, 503);

  const buildCenterEnabledButGlobalApiDisabled = await worker.fetch(request(body, { cookie: session }), enabled({
    prepare(sql) { return { bind(...values) { return { sql, values, async first() {
      return { claim_id: "claim-immutable-01" };
    } }; } }; },
    async batch() { return [{ meta: { changes: 1 } }, { meta: { changes: 1 } }]; }
  }));
  assert.equal(buildCenterEnabledButGlobalApiDisabled.status, 202);

  const missingBatch = await worker.fetch(request(body, { cookie: session }), env({
    DEVSTUDIO_BUILD_CENTER_ENABLED: "true", DB: {},
    API_RATE_LIMITER: { async limit() { return { success: true }; } }
  }));
  assert.equal(missingBatch.status, 503);
});


test("Build Center queues a verified B2-native Website revision without a legacy intake claim", async () => {
  const calls=[];
  const DB={
    prepare(sql){
      const call={sql,values:[]};calls.push(call);
      return {bind(...values){call.values=values;return {sql,values,async first(){
        if(sql.includes("source_vault_registrations")) return {
          registration_id:"b2-registration-01",project_id:"project-website",
          revision_id:body.revision_id,source_sha256:"a".repeat(64),
          manifest_sha256:"b".repeat(64)
        };
        if(sql.includes("SELECT job_id,revision_id,target,status FROM jobs"))
          return {job_id:values[0],revision_id:body.revision_id,target:"website",status:"queued"};
        if(sql.includes("SELECT event_id FROM audit_events")) return {event_id:"audit-website-01"};
        return null;
      }};}};
    },
    async batch(statements){
      assert.equal(statements.length,2);
      return [{success:true},{success:true}];
    }
  };
  const e=enabled(DB);
  e.B2_REVISION_RUNNER_ENABLED="true";
  e.SOURCE_REVISION_ACCESS_TICKETS_READY="true";
  e.SOURCE_VAULT_DECRYPT_CHECK_ENABLED="true";
  e.B2_ARTIFACT_UPLOAD_ENABLED="true";
  e.B2_ARTIFACT_APPLICATION_KEY_ID="artifact-key-id";
  e.B2_ARTIFACT_APPLICATION_KEY="artifact-key-secret";
  e.B2_ARTIFACT_READ_APPLICATION_KEY_ID="artifact-reader-key-id";
  e.B2_ARTIFACT_READ_APPLICATION_KEY="artifact-reader-key-secret";
  e.B2_ARTIFACT_EXPECTED_BUCKET_ID="14e9650daea37a5dad2a021d";
  e.B2_ARTIFACT_EXPECTED_BUCKET_NAME="palapa-devstudio-vault";
  const response=await worker.fetch(request(body,{cookie:await cookie()},"asettrack-website"),e);
  assert.equal(response.status,202,JSON.stringify(await response.clone().json()));
  const value=await response.json();
  assert.equal(value.source,"b2");
  assert.equal(value.dispatch,"queued_for_runner_poll");
  assert.equal(value.workflow,"devstudio-b2-website-staging.yml");
  assert.equal(value.job.status,"queued");
  assert.equal(value.job.target,"website");
  assert.equal(value.job.revision_id,body.revision_id);
  assert.equal(value.claim_id,undefined);
  assert.match(calls[0].sql,/source_vault_registrations/);
  assert.match(calls[1].sql,/INSERT INTO jobs/);
  assert.match(calls[1].sql,/source_vault_registrations/);
  assert.match(calls[2].sql,/build\.b2_website_staging\.requested/);
  assert.equal(calls[2].values[2],"build.b2_website_staging.requested");
  assert.match(calls[2].values[3],/b2-registration-01/);
});


test("Build Center queues Android Group only with the exact verified B2 capsule and sandbox image attestation", async () => {
  const calls=[];
  const DB={
    prepare(sql){
      const call={sql,values:[]};calls.push(call);
      return {bind(...values){call.values=values;return {sql,values,async first(){
        if(sql.includes("source_vault_registrations")) return {
          registration_id:"b2-android-registration",project_id:"project-android",
          revision_id:body.revision_id,source_sha256:"a".repeat(64),manifest_sha256:"b".repeat(64)
        };
        if(sql.includes("FROM android_dependency_capsules c")) return {
          capsule_id:"android-capsule-verified",capsule_sha256:"c".repeat(64),
          attestation_id:"android-image-attestation"
        };
        if(sql.includes("SELECT job_id,revision_id,target,status FROM jobs"))
          return {job_id:values[0],revision_id:body.revision_id,target:"android-group",status:"queued"};
        if(sql.includes("SELECT event_id FROM audit_events")) return {event_id:"android-build-audit"};
        return null;
      }};}};
    },
    async batch(statements){
      assert.equal(statements.length,2);
      return [{success:true},{success:true}];
    }
  };
  const e=enabled(DB);
  Object.assign(e,{
    B2_REVISION_RUNNER_ENABLED:"true",SOURCE_REVISION_ACCESS_TICKETS_READY:"true",
    SOURCE_VAULT_DECRYPT_CHECK_ENABLED:"true",B2_ARTIFACT_UPLOAD_ENABLED:"true",
    B2_ARTIFACT_APPLICATION_KEY_ID:"artifact-key-id",B2_ARTIFACT_APPLICATION_KEY:"artifact-key-secret",
    B2_ARTIFACT_READ_APPLICATION_KEY_ID:"artifact-reader-key-id",
    B2_ARTIFACT_READ_APPLICATION_KEY:"artifact-reader-key-secret",
    B2_ARTIFACT_EXPECTED_BUCKET_ID:"14e9650daea37a5dad2a021d",
    B2_ARTIFACT_EXPECTED_BUCKET_NAME:"palapa-devstudio-vault"
  });
  const response=await worker.fetch(
    request({...body,target:"android-group"},{cookie:await cookie()},"asettrack-android"),e
  );
  assert.equal(response.status,202,JSON.stringify(await response.clone().json()));
  const value=await response.json();
  assert.equal(value.job.target,"android-group");
  assert.equal(value.workflow,"devstudio-b2-android-staging.yml");
  assert.equal(value.dispatch,"queued_for_runner_poll");
  assert.match(calls[2].sql,/android_dependency_capsules/);
  assert.match(calls[2].sql,/android_sandbox_image_attestations/);
  assert.equal(calls[3].values[2],"build.b2_android_staging.requested");
});

test("Build Center keeps Android locked if either verified capsule or sandbox image attestation is missing", async () => {
  let batchCalled=false;
  const DB={
    prepare(sql){return {bind(...values){return {sql,values,async first(){
      if(sql.includes("source_vault_registrations")) return {
        registration_id:"b2-android-registration",project_id:"project-android",
        revision_id:body.revision_id,source_sha256:"a".repeat(64),manifest_sha256:"b".repeat(64)
      };
      return null;
    }};}};},
    async batch(){batchCalled=true;throw new Error("must not queue Android job without both prerequisites");}
  };
  const e=enabled(DB);
  Object.assign(e,{
    B2_REVISION_RUNNER_ENABLED:"true",SOURCE_REVISION_ACCESS_TICKETS_READY:"true",
    SOURCE_VAULT_DECRYPT_CHECK_ENABLED:"true",B2_ARTIFACT_UPLOAD_ENABLED:"true",
    B2_ARTIFACT_APPLICATION_KEY_ID:"artifact-key-id",B2_ARTIFACT_APPLICATION_KEY:"artifact-key-secret",
    B2_ARTIFACT_READ_APPLICATION_KEY_ID:"artifact-reader-key-id",
    B2_ARTIFACT_READ_APPLICATION_KEY:"artifact-reader-key-secret",
    B2_ARTIFACT_EXPECTED_BUCKET_ID:"14e9650daea37a5dad2a021d",
    B2_ARTIFACT_EXPECTED_BUCKET_NAME:"palapa-devstudio-vault"
  });
  const response=await worker.fetch(
    request({...body,target:"android-group"},{cookie:await cookie()},"asettrack-android"),e
  );
  assert.equal(response.status,409);
  assert.deepEqual(await response.json(),{error:"android_staging_prerequisites_not_verified"});
  assert.equal(batchCalled,false);
});

test("Build Center rejects B2 Website runner admission on a non-Website project slug", async () => {
  let batchCalled = false;
  const DB = {
    prepare(sql) {
      return { bind(...values) { return { sql, values, async first() {
        return sql.includes("source_vault_registrations") ? {
          registration_id: "b2-registration-android",
          project_id: "project-android",
          revision_id: body.revision_id,
          source_sha256: "a".repeat(64),
          manifest_sha256: "b".repeat(64)
        } : null;
      } }; } };
    },
    async batch() { batchCalled = true; return []; }
  };
  const e = enabled(DB);
  e.B2_REVISION_RUNNER_ENABLED = "true";
  e.SOURCE_REVISION_ACCESS_TICKETS_READY = "true";
  e.SOURCE_VAULT_DECRYPT_CHECK_ENABLED = "true";
  e.B2_ARTIFACT_UPLOAD_ENABLED = "true";
  e.B2_ARTIFACT_APPLICATION_KEY_ID = "artifact-key-id";
  e.B2_ARTIFACT_APPLICATION_KEY = "artifact-key-secret";
  e.B2_ARTIFACT_READ_APPLICATION_KEY_ID = "artifact-reader-key-id";
  e.B2_ARTIFACT_READ_APPLICATION_KEY = "artifact-reader-key-secret";
  e.B2_ARTIFACT_EXPECTED_BUCKET_ID = "14e9650daea37a5dad2a021d";
  e.B2_ARTIFACT_EXPECTED_BUCKET_NAME = "palapa-devstudio-vault";
  const response = await worker.fetch(
    request(body, { cookie: await cookie() }, "asettrack-android"), e
  );
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "b2_staging_target_project_mismatch" });
  assert.equal(batchCalled, false);
});

test("Build Center does not queue B2-native jobs until runner and artifact gates are ready", async () => {
  let batchCalled=false;
  const DB={
    prepare(sql){return {bind(...values){return {sql,values,async first(){
      return sql.includes("source_vault_registrations")?{
        registration_id:"b2-registration-01",project_id:"project-website",
        revision_id:body.revision_id,source_sha256:"a".repeat(64),manifest_sha256:"b".repeat(64)
      }:null;
    }};}}},
    async batch(){batchCalled=true;return [];}
  };
  const response=await worker.fetch(request(body,{cookie:await cookie()},"asettrack-website"),enabled(DB));
  assert.equal(response.status,503);
  assert.equal(batchCalled,false);
});
