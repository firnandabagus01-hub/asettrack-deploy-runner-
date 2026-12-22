# DevStudio staging build and artifact write-back contract

Status: implementation contract; **not activated**. This document does not authorize a D1 migration, Worker deployment, source transfer, build dispatch, or production publication.

## Objective

Build only from an immutable, previously verified source revision on a public GitHub-hosted runner. Return the resulting staging artifact to the private vault with a verified digest and an auditable job transition. GitHub Actions artifacts, repository commits, caches, logs, and releases must never contain source bundles or staging outputs.

## Fixed trust boundaries

1. The private Backblaze B2 vault (`devstudio/source/`) is the accepted source of truth for this project. Local PC folders are independent backup/recovery copies only and are not an intake prerequisite. GitHub remains control-plane/automation only; it must never become a source repository or artifact store.
2. The workflow checks out only this automation repository. It must not check out an AsetTrack source repository or copy source into Git.
3. Use only `ubuntu-24.04` GitHub-hosted runners. No self-hosted/private runner, paid runner, billing change, or payment method.
4. The runner obtains a short-lived OIDC-bound ticket. B2 credentials remain exclusively in the Worker; never send them to a runner or build process.
5. Treat the source archive and every build script as untrusted. Static verification runs before build. The verified extraction under the runner's private temporary directory is kept separate and is not modified by dependency installation or build. A disposable copy is created; locked dependencies are acquired into that copy with lifecycle scripts disabled, then build commands run against that copy in a pinned, unprivileged sandbox with no network, no host Docker socket, no OIDC environment, no B2 credentials, no GitHub token, no mounted home directory, and no persistent cache. Only the disposable build copy is mounted writable; the original verified extraction remains outside the sandbox and untouched.
6. The runner sends only the finished artifact and a small metadata envelope to a Worker endpoint. It never writes the artifact to a GitHub Actions artifact, cache, release, or repository.
7. Worker-side B2 upload uses a dedicated application key scoped to the exact private artifact prefix, with list/read/write only and no delete capability. It must not reuse the source-vault key if that key is restricted to `devstudio/source/`.
8. The Worker verifies the uploaded object's exact file name, size, SHA-256 read-back, job identity, source revision, target, and GitHub OIDC run identity before marking a job successful.

## Required job lifecycle

`queued -> running -> succeeded` or `queued -> running -> failed`.

- Admission is allowed only for a staging job whose revision has a matching immutable `revision_verifications` attestation.
- The source-download ticket is `build-download`, bound to claim, job, project, revision, target, source and manifest digests, repository ID, workflow SHA, run ID, run attempt, and a five-minute expiry.
- The source-download ticket is consumed once after exact B2 read-back.
- A separate `job-failure` ticket is issued atomically at job start for the same run-owned job. It is single-use and expires after one hour so the runner can report build failures even when no artifact bucket is configured.
- An `artifact-upload` ticket is requested only after a successful sandbox build, for the same running job and OIDC run identity. It is single-use and expires after five minutes.
- Artifact object names are deterministic and immutable, scoped under `devstudio/artifacts/<project_id>/<job_id>/run-<run_id>-attempt-<run_attempt>-<sha256>.<ext>`. A retry may reuse an existing object only after a complete digest/size read-back proves it is byte-identical. A different object at the same logical identity is a hard conflict, never an overwrite.
- The Worker atomically consumes the upload ticket, records the artifact object key and digest, transitions the job to `succeeded`, sets `finished_at`, and appends the audit event. Any failure before that transaction leaves the job non-successful.
- A failure callback must consume the dedicated `job-failure` ticket, be OIDC-bound, and may transition only the same running job for the same run attempt to `failed`; it cannot overwrite a successful job.
- A successful staging artifact is a candidate only. Publication remains a separate, explicit approval and manual deploy process.

## Required artifact metadata

The upload request carries no caller-controlled identity envelope. It sends the one-time ticket in `x-runner-ticket`, exact target MIME in `Content-Type`, byte count in `Content-Length`, and SHA-256 in `x-artifact-sha256`. The Worker derives job, claim, project, revision, target, source/manifest hashes, and run identity from D1 plus the verified OIDC claims. It computes the artifact digest itself and verifies B2 read-back before job completion.

## Build target policy

- Website: produce a staging build only; no Firebase deploy, Hosting upload, secrets, or production config.
- Android: produce only the Group release target with application ID `com.palapa.toserba.group`; no debug, staging, or alternate package. Build signing is a separate owner-controlled step and must not expose signing material to source build scripts. Android's online Gradle and isolated sandbox design is specified in `ANDROID_GROUP_STAGING_ISOLATION.md`. The exact B2 source attestation and independently verified sandbox image remain mandatory; an offline dependency capsule is not required. If signing cannot be safely separated, return an unsigned staging APK and do not publish it as an installable release.
- The verifier's existing 9-column import-template and package-ID checks remain mandatory. Build success does not replace source verification.

## Artifact retrieval and Build Center presentation

The Worker route `GET /api/v1/projects/:slug/jobs/:jobId/artifact` and Build Center download UI are implemented. The endpoint authorizes active project membership, permits only operator/admin roles, derives the object key and SHA-256 from D1, reads from the private artifact prefix using a dedicated read-only B2 key, verifies the bounded read-back bytes, and appends a permanent `build.artifact_downloaded` audit event before returning the file. The Build Center displays the verified checksum and downloads only after the Worker response checksum matches the job metadata.

Implementation is fail-closed and is not considered operationally ready until:
- The dedicated read-only B2 key is provisioned with exactly `listFiles` and `readFiles`, one expected bucket, and the exact `devstudio/artifacts/` prefix. It must not reuse the source-vault key or artifact writer key.
- The Worker has the separate read-only key ID/secret configured as `B2_ARTIFACT_READ_APPLICATION_KEY_ID` and `B2_ARTIFACT_READ_APPLICATION_KEY`; no key values are placed in GitHub or chat.
- Synthetic tests prove cross-project denial, role denial, missing/unfinished job rejection, object-key mismatch, read-back mismatch, oversized response rejection, rate limiting, audit-write failure, and successful verified download.
- A deployed Worker is tested with a synthetic artifact in the private vault before any owner-facing build activation.

A job marked `succeeded` proves the upload-side read-back and D1 transition. A user download additionally requires the separate read-only credential, authorization, integrity check, and audit write.

## Blocking prerequisites before implementation can be safely activated

1. Confirm the exact current D1 migration ledger and reconcile candidate migrations `0004`, `0005`, and `0011`–`0013`; never apply them based only on repository files.
2. Provision and verify the private artifact-vault writer key and a separate read-only inspection key on the free tier, with no billing/payment prompt. The writer key must have exact list/read/write capabilities; the download key must have exact list/read capabilities. Both must be scoped to the exact `devstudio/artifacts/` prefix. Do not ask the owner to paste secrets into chat.
3. Select and pin independently verified build sandbox images by immutable digest for both Website and Android Group. Do not invent image digests or use floating tags.
4. The artifact-upload Worker route, ticket admission/consumption, failure callback, immutable object naming, idempotent read-back, D1 atomic job completion, and audit events are implemented and covered by synthetic tests. Before activation, deploy the exact tested Worker revision and run the synthetic end-to-end lifecycle against isolated resources, including upload/read-back, failure callback, download/read-back, and audit verification. A merged implementation is not evidence that live Worker secrets, B2 keys, or runtime bindings are configured.
5. Website staging workflow is implemented in `.github/workflows/devstudio-staging.yml`. Android Group uses online Gradle resolution inside the digest-pinned isolated sandbox; source attestation, image verification, OIDC tickets, and private B2 artifact read-back remain mandatory.
6. Run synthetic end-to-end tests against isolated test resources before owner activation.
7. Keep `OWNER_ACTIVATION_REQUIRED` hard-locked and all operational flags disabled until the owner explicitly authorizes the separate activation/deployment step.

## Explicitly prohibited

- Applying live D1 migrations or deploying the Worker as part of this contract.
- Automatically dispatching a staging build from a user-facing job request before all gates are implemented.
- Uploading source or output to GitHub Actions artifacts, caches, releases, or repository files.
- Giving source build scripts access to GitHub OIDC tokens, B2 credentials, Worker secrets, signing keys, or host sockets.
- Enabling production publication or automatic deployment.
- Any paid runner, paid service, billing activation, or payment method.
