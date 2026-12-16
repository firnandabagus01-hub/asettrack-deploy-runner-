# PALAPA DevStudio — isolated staging runner trust boundary

Status: design locked; a strict Worker-compatible GitHub OIDC verifier, candidate D1 one-time ticket ledger, source-locked ticket issue/source retrieval routes, atomic staging job admission, and run-bound artifact upload/failure callbacks are implemented in candidate code. All runner routes remain OWNER_ACTIVATION_REQUIRED=true; no live Worker deployment or D1 migration has occurred. The ticket/source routes and immutable verification-report route retain OWNER_ACTIVATION_REQUIRED=true; a manual source-verification workflow is prepared but disabled by default through the repository variable DEVSTUDIO_SOURCE_VERIFICATION_ENABLED; no source has been fetched by GitHub Actions. The verification-report handler can create a D1 attestation only after a consumed verification ticket, exact OIDC run binding, exact source hashes, and a matching bounded report.

## Non-negotiable source boundary

- The private cloud vault is the intended source of truth after verified migration. Until migration and restore acceptance pass, the PC source remains the protected transition/recovery copy.
- The public GitHub repository contains automation and validation only. It must never receive source ZIPs, source manifests, source folders, or source artifacts.
- Only public GitHub-hosted ephemeral runners are allowed (ubuntu-24.04); never use self-hosted/private runners or paid runner services.
- No static B2 credential, Cloudflare API token, signing key, or reusable source-vault credential may be stored in GitHub.
- Source bundles and staging outputs stay in the private vault. GitHub Actions artifacts are not used for source or permanent build outputs.

## Intended request flow

1. An authenticated DevStudio operator creates a Development/Staging job for an existing project, immutable revision, and fixed target (website or android-group). The API rechecks project membership, target, environment, immutable source hashes, and a matching verifier attestation.
2. A manually dispatched, pinned workflow starts on a fresh public GitHub-hosted runner. It checks out only this automation repository at the exact trusted workflow revision; it does not check out AsetTrack source.
3. The manual workflow checks out only the automation repository, is skipped unless DEVSTUDIO_SOURCE_VERIFICATION_ENABLED is explicitly true, and requests a GitHub OIDC token with a dedicated audience. The Worker verifies the token signature against GitHub's published JWKS and validates iss, aud, repository and owner IDs, event_name, ref, workflow_ref (the devstudio-source-verification.yml workflow), workflow_sha, run_id, run_attempt, and the configured staging environment. Repository name alone is not sufficient identity.
4. The Worker atomically changes the matching queued staging job to running, binds `runner_run_id` to the exact OIDC run, audits the transition, and issues a single-use, five-minute source-download ticket plus a dedicated single-use, one-hour `job-failure` ticket. The source ticket is bound to one job, one project, one revision, one target, and the exact source/manifest SHA-256 pair. The runner never receives a B2 application key.
5. The runner downloads the exact bytes into the runner temporary directory, verifies hashes and manifest, runs verify_source_bundle.py, and records a deterministic report. It does not execute source files, Gradle scripts, npm scripts, or archive-supplied workflow files during this verification phase.
6. Only after static verification may the workflow enter the build phase. Build commands are fixed in the trusted workflow, not supplied by the archive. Source-controlled build scripts must execute only inside a disposable, unprivileged container with no secrets, no OIDC environment, no host Docker socket, and only explicit source/output mounts. The container must not receive the runner's host environment. The actual staging workflow is not yet implemented; dependency resolution must be compatible with this isolation before it is added.
7. After a successful build, the host requests a separate five-minute `artifact-upload` ticket for the same run-owned job, hashes the resulting staging output, and submits only artifact bytes, that ticket, exact MIME, length, and SHA-256 to the Worker. Job/revision identity is derived from D1 and OIDC. No GitHub Actions artifact, cache, release, or repository stores source or build output.
8. The Worker atomically consumes the upload ticket, records the immutable B2 object key and digest, transitions the exact run-owned staging job to succeeded, and appends audit evidence. If build or upload fails, the runner uses its separate `job-failure` ticket; failure reporting does not depend on artifact-vault credentials. The runner deletes temporary source, output, and ticket material on completion.

## Pinned website staging workflow identity

The website-only manual workflow is `.github/workflows/devstudio-staging.yml` and was added in commit `de15cd4ca9099039209aca8440685b167c95376e`. The Worker OIDC allow-list must match these exact values before any staging activation:

- `DEVSTUDIO_STAGING_WORKFLOW_REF=.github/workflows/devstudio-staging.yml@refs/heads/main`
- `DEVSTUDIO_STAGING_WORKFLOW_SHA=de15cd4ca9099039209aca8440685b167c95376e`
- `DEVSTUDIO_OIDC_AUDIENCE=palapa-devstudio-staging`
- GitHub Actions environment: `staging`
- Event: `workflow_dispatch`
- Repository variable `DEVSTUDIO_STAGING_BUILD_ENABLED`: remains unset/false.

The website sandbox uses the official `node:22.24.0-bookworm-slim` linux/amd64 image pinned as `node@sha256:7d44e1134e45410e9d513b5b0ca605e0d5b2140eee40fcf77e85f3dded87e4ce`. The workflow is manual-only and its default-off gate has not been enabled. No Worker environment variable has been changed or deployed.

Android Group remains outside this workflow. Do not point the website workflow at an Android job; a separate isolated Gradle dependency-resolution design and workflow are required.

## Required workflow controls

- Trigger: workflow_dispatch only, after a DevStudio job is queued. No push, pull_request, tag, schedule, or release trigger may start a source build.
- Permissions: contents: read, id-token: write; no repository write, packages write, deployments write, or Actions artifact upload.
- Runner: ubuntu-24.04, one job per project/revision, concurrency cap 1 per project, timeout 30 minutes.
- Actions pinned to reviewed full commit SHAs. No secrets: inherit.
- Never print tokens, signed tickets, source paths, source contents, environment variables, or provider responses to logs.
- Do not cache source trees, node_modules, Gradle user homes, signing material, or build outputs between jobs.
- Use npm ci only from a verified package-lock.json; Android uses a pinned Gradle distribution with verified SHA-256 and exact application ID com.palapa.toserba.group.
- Build-time network access must be restricted to required package registries where technically enforceable. No signing secrets are present in the staging build.
- Staging output is private and short-lived. A staging pass is not a production deployment.

## Attestation trust

- The report is accepted only from the exact allow-listed workflow identity and immutable workflow SHA configured in the Worker.
- The report binds project_id, revision_id, target, source_sha256, manifest_sha256, verifier_version, report_sha256, and the GitHub run identity.
- The Worker creates revision_verifications only after verifying the report identity and matching the immutable revisions row. A client-supplied verified: true value is never trusted.
- Build job creation stays disabled until the attestation and download-ticket APIs are deployed, tested, and explicitly activated.
- Production remains a separate approval workflow requiring successful staging for the exact same revision and hashes, an independent approver, and a final manual confirmation.

## Activation blockers

1. Verify the actual B2 source bucket is private and available within the existing free allowance; verify that no billing or payment method is required. Stop if either is uncertain.
2. Create a dedicated bucket/prefix-scoped B2 source key with list/read/write only; never reuse the inventory key.
3. Reconcile the live D1 migration history and backup/rollback plan for 0004, 0005, 0011, and 0012. Candidate migrations remain offline until separately approved.
4. The OIDC verifier, one-time source tickets, immutable attestation writer, atomic job admission, artifact upload, failure callback, and job completion are implemented in candidate code with synthetic tests; live migration and Worker deployment remain pending.
5. Add the staging workflow only after the Worker API and ticket lifecycle pass synthetic tests and an isolated dependency-resolution approach is proven. Keep workflow_dispatch disabled until owner approval.
6. Perform a synthetic canary using generated non-project bytes. Confirm exact read-back, one-time ticket use, report binding, quota accounting, cleanup, and no billing change.
7. Only then may the owner separately approve source intake and staging activation.

This design does not authorize production deployment, billing changes, source upload, or migration execution.
