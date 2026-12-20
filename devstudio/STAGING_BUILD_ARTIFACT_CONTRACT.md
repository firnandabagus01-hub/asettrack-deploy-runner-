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
- Android: produce only the Group release target with application ID `com.palapa.toserba.group`; no debug, staging, or alternate package. Build signing is a separate owner-controlled step and must not expose signing material to source build scripts. Android's offline dependency and sandbox design is specified in `ANDROID_GROUP_STAGING_ISOLATION.md`. No Android workflow is allowed until the exact-revision dependency capsule and independently verified sandbox image exist. If signing cannot be safely separated, return an unsigned staging APK and do not publish it as an installable release.
- The verifier's existing 9-column import-template and package-ID checks remain mandatory. Build success does not replace source verification.

## Artifact retrieval and Build Center presentation — not yet implemented

The current Worker upload path writes a successful staging artifact to the private B2 prefix, verifies its read-back SHA-256, and records the object key and digest in the job row. The current project-jobs API deliberately returns only job ID, revision, target, status, environment, and timestamps; it does not return an artifact download URL or object key. The current Build Center therefore cannot yet view or download a completed artifact.

Before this is considered complete, implement a separate owner/member-authorized artifact retrieval path with all of the following:
- A dedicated read-only B2 artifact inspection key scoped only to `devstudio/artifacts/`; do not reuse the source-vault key or the artifact writer key for user downloads.
- Worker authorization by active project membership and exact project/job association, with a separate explicit role policy for artifact retrieval.
- D1 lookup of the stored object key and expected SHA-256; never accept a caller-supplied B2 object name.
- Bounded read-back from the private artifact vault, exact size and SHA-256 verification, no-store response headers, safe content disposition, rate limits, and audit event for the retrieval.
- Build Center UI that displays artifact availability and checksum and offers a download only after the Worker confirms the artifact is present and verified.
- Tests for cross-project access denial, missing artifact, expired/invalid job, read-back mismatch, oversized artifact, rate limiting, and successful verified download.

This retrieval gap is distinct from artifact upload. A job marked `succeeded` proves the upload-side read-back and D1 transition; it does not yet mean the owner can download the artifact from the website.

## Blocking prerequisites before implementation can be safely activated

1. Confirm the exact current D1 migration ledger and reconcile candidate migrations `0004`, `0005`, and `0011`–`0013`; never apply them based only on repository files.
2. Provision and verify a private artifact-vault bucket/key on the free tier, with no billing/payment prompt, and exact `devstudio/artifacts/` prefix scope. Do not ask the owner to paste secrets into chat.
3. Select and pin independently verified build sandbox images by immutable digest for both Website and Android Group. Do not invent image digests or use floating tags.
4. Implement and test the artifact-upload Worker route, ticket admission/consumption, failure callback, immutable object naming, idempotent read-back, D1 atomic job completion, and audit events. The route and synthetic tests are merged; staging admission now atomically moves a queued job to running and binds it to the exact OIDC run.
5. Website staging workflow is implemented in `.github/workflows/devstudio-staging.yml`. Android Group's offline dependency capsule, image verification, and workflow remain blocked by the fail-closed readiness gate in `ANDROID_GROUP_STAGING_ISOLATION.md`.
6. Run synthetic end-to-end tests against isolated test resources before owner activation.
7. Keep `OWNER_ACTIVATION_REQUIRED` hard-locked and all operational flags disabled until the owner explicitly authorizes the separate activation/deployment step.

## Explicitly prohibited

- Applying live D1 migrations or deploying the Worker as part of this contract.
- Automatically dispatching a staging build from a user-facing job request before all gates are implemented.
- Uploading source or output to GitHub Actions artifacts, caches, releases, or repository files.
- Giving source build scripts access to GitHub OIDC tokens, B2 credentials, Worker secrets, signing keys, or host sockets.
- Enabling production publication or automatic deployment.
- Any paid runner, paid service, billing activation, or payment method.
