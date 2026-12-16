# DevStudio staging build and artifact write-back contract

Status: implementation contract; **not activated**. This document does not authorize a D1 migration, Worker deployment, source transfer, build dispatch, or production publication.

## Objective

Build only from an immutable, previously verified source revision on a public GitHub-hosted runner. Return the resulting staging artifact to the private vault with a verified digest and an auditable job transition. GitHub Actions artifacts, repository commits, caches, logs, and releases must never contain source bundles or staging outputs.

## Fixed trust boundaries

1. The private cloud vault is the target source of truth after migration acceptance. Until then, the PC folders are preserved as the temporary intake/recovery source; source enters the vault only through a separately controlled, checksum-verified owner-authorized intake process.
2. The workflow checks out only this automation repository. It must not check out an AsetTrack source repository or copy source into Git.
3. Use only `ubuntu-24.04` GitHub-hosted runners. No self-hosted/private runner, paid runner, billing change, or payment method.
4. The runner obtains a short-lived OIDC-bound ticket. B2 credentials remain exclusively in the Worker; never send them to a runner or build process.
5. Treat the source archive and every build script as untrusted. Static verification runs before build. Build commands run in a disposable, unprivileged sandbox with no network, no host Docker socket, no OIDC environment, no B2 credentials, no GitHub token, no mounted home directory, and no persistent cache. Only the source read-only and a dedicated output directory may be mounted.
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
