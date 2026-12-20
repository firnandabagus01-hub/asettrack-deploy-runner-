# DevStudio B2-native runner integration

## Status

Design contract only. This document does not activate runtime flags, apply D1 migrations, alter B2 objects, or change existing Source Intake behavior.

## Existing invariants

- Backblaze B2 `devstudio/source/` remains the immutable source of truth.
- `source_vault_registrations` records the encrypted DVB2 container identity and the decrypted ZIP/archive identity separately.
- `revisions.source_object_key` points to the encrypted container, while `revisions.source_sha256` is the decrypted archive SHA-256.
- The existing runner ticket schema is claim-based: `source_access_tickets.claim_id` has a NOT NULL foreign key to `source_intake_claims`.
- Existing Source Intake and runner flows must remain compatible and must not be weakened.
- Build eligibility requires an immutable `revision_verifications` attestation matching both revision hashes.

## Required architecture

### 1. Separate B2-native ticket identity

Add a versioned ticket identity for a registered B2 revision without fabricating a `source_intake_claims` row. Use a new table (recommended: `source_revision_access_tickets`) rather than altering the legacy table in place.

Ticket identity must bind:
- registration_id, project_id, revision_id, target;
- container object key, container SHA-256 and byte size;
- decrypted archive SHA-256 and byte size;
- manifest object key, SHA-256 and byte size;
- GitHub repository ID, owner ID, workflow ref/SHA, run ID and attempt;
- ticket kind, expiry, consumed timestamp and one-time token hash.

Database admission triggers must re-check that the registration, revision, project, target, container identity, archive identity and manifest identity all match. Ticket identity is immutable; consumption is one-time; insert and consume are append-audited. Do not expose B2 credentials or object keys to the runner.

### 2. B2-native source delivery

A new versioned endpoint must:
1. Authenticate GitHub Actions OIDC against the exact repository, owner, workflow ref/SHA and staging environment.
2. Rate-limit by run and IP.
3. Resolve only an active, immutable `source_vault_registrations` record and matching `revisions` row.
4. Read the exact encrypted container from the source vault with the expected container SHA-256 and byte length.
5. Verify provider read-back and container SHA-256 before decrypting.
6. Decrypt using the already provisioned `B2_SOURCE_BUNDLE_DERIVED_KEY_B64`; verify HMAC before AES decryption.
7. Verify decrypted ZIP SHA-256 and byte size against the registered archive identity.
8. Verify manifest read-back and SHA-256, then validate target-specific archive safety/required paths.
9. Consume the one-time ticket only after every validation succeeds.
10. Return only the verified ZIP and manifest to the runner with no-store headers. Never return source-vault credentials.

Do not use the old source endpoint for encrypted B2 containers: it currently expects a ZIP object whose provider SHA equals the archive SHA.

### 3. Verification report and immutable attestation

The verifier report must bind registration_id, project_slug, revision_id, target, archive SHA/size, manifest SHA, container SHA, verifier version, report SHA, and OIDC run identity. The Worker must independently resolve the consumed B2-native verification ticket and compare every identity field before inserting `revision_verifications`.

A successful attestation must be immutable and unique per (project_id, revision_id). A report supplied by the workflow is evidence only after server-side ticket and revision checks; never trust report fields alone.

### 4. Build admission

Build job admission must require:
- the selected revision belongs to the selected project and target;
- a matching immutable `source_vault_registrations` record;
- a matching immutable `revision_verifications` record;
- an approved staging environment and valid owner approval policy;
- no production target from this staging route.

Build-download, artifact-upload and job-failure tickets must bind the same registration/revision/job and exact OIDC run. A queued job may transition to running only once, atomically with ticket issuance and audit insertion.

### 5. Artifacts and release

Artifact upload must validate job ownership, target, size limits, checksum, file type/signature and B2 workspace prefix. Require exact provider read-back before marking a job succeeded. Failed or incomplete uploads must leave the job failed/pending, never succeeded.

Release candidates remain read-only until Website and Android staging both have successful jobs, verified artifact read-backs, matching revision attestations, and required human approvals. Do not enable production deployment as part of this change.

## Migration strategy

- Add new tables and triggers in a new forward-only candidate migration; do not rebuild or relax legacy `source_access_tickets`.
- Verify the complete migration chain and current D1 schema before any application.
- Run migrations against a disposable D1 database first, with foreign keys enabled.
- Test legacy Source Intake ticket issuance, source delivery, report, artifact upload and failure reporting unchanged.
- Test B2-native positive and negative cases, including wrong container hash, wrong archive hash, wrong manifest, expired/replayed ticket, wrong OIDC repo/owner/workflow/ref/SHA/environment, target mismatch, registration mismatch and concurrent ticket consumption.
- Obtain and verify a D1 backup before any live migration. No production migration or flag change is authorized by this design document.

## Rollout gates

1. Worker unit tests and migration tests pass.
2. Legacy runner regression suite passes unchanged.
3. B2-native verification workflow passes using the already registered revisions.
4. Website staging produces and read-back verifies a Website artifact.
5. Android staging produces and read-back verifies an Android artifact.
6. Activity Log shows ticket, verification, job and artifact transitions.
7. Restore test confirms D1 metadata and workspace manifests can be restored.
8. Only then consider narrowly scoped runtime activation. Keep `DEVSTUDIO_API_ENABLED=false` unless a separate audited dependency requires otherwise; keep AI disabled and avoid paid services.
