# PALAPA DevStudio Cross-Tab Integration Boundaries

Status: normative integration contract for parallel DevStudio work.
Scope: documentation-only. This file does not enable infrastructure, transfer source, dispatch builds, deploy a Worker, migrate D1, or touch AsetTrack production.

## 1. Product boundary

PALAPA DevStudio is the online development environment for AsetTrack Android Group and AsetTrack Website. Its intended steady state must not require the owner's PC to be online and must not depend on GitHub to build AsetTrack.

GitHub has one deliberately narrow role: develop, validate, synchronize, and publish the PALAPA DevStudio website/control plane itself. GitHub is not the canonical AsetTrack source repository, AsetTrack build engine, AsetTrack artifact vault, or AsetTrack release authority.

## 2. Canonical source and storage boundary

- Backblaze B2 private storage is the canonical online source vault for the two AsetTrack projects, once the migration and restore acceptance gates pass.
- Android and Website are separate logical projects with separate namespaces, immutable revision IDs, manifests, per-file hashes, and project metadata. A combined encrypted transport bundle may be used for transfer, but it is not the long-term browsable project layout.
- The original PC folders remain recovery copies only during migration. They cease to be runtime build dependencies only after online read-back, decryption, extraction, and full manifest verification have passed for both projects.
- Dropbox is an independent backup destination, not a competing source of truth. Use it only after free quota, access scope, and restore verification are confirmed.
- B2 is object storage, not an execution environment. Never describe a successful B2 upload as proof that online editing or building works.

## 3. Immutable revision contract shared by all modules

Every operation that reads or changes project source must carry:
- `project_id` (Android Group or Website; never an inferred project);
- immutable `revision_id`;
- canonical `manifest_sha256`;
- `environment` (development, staging, or production);
- operation/job ID and actor identity.

A revision is immutable after registration. An edit creates a draft/patch based on one exact revision. Approval creates a new revision; it does not mutate the base revision. Builds and staging consume one immutable revision and its exact manifest. A job must fail closed if the revision, manifest, project, or environment does not match.

The same revision and manifest identifiers must be reused by Code Studio, Build Center, Backup/Restore, Staging, Activity Log, Security Center evidence, and Release Center. Modules must not create their own independent source-version numbering.

## 4. Code Studio boundary

- The editor reads files from the B2-backed revision selected by the user.
- Edits are stored as isolated drafts/patches, never written directly into the current verified revision.
- Diff, validation, reviewer decision, and approval are recorded against the base revision and patch hash.
- An approved patch produces a new immutable revision and manifest.
- No editor operation may invoke production deployment, signing, FCM, or release publication.

## 5. Build Engine boundary

- The Build Engine is an independent online execution service. It must work while the owner's PC is off and without dispatching AsetTrack builds through GitHub Actions.
- It fetches only the exact authorized immutable revision from B2, verifies the manifest before use, runs in an isolated ephemeral workspace, and records the resulting artifact hash and build provenance.
- The executor must support the required Android SDK/JDK/Gradle toolchain and Website Node toolchain. B2 and Cloudflare Workers are not assumed to be capable of running these builds.
- Do not select or activate a paid runner, private/self-hosted runner, billing plan, payment method, or trial. If no verified free execution option can meet the Android requirements, report the blocker instead of silently routing the build to GitHub or the PC.
- Build completion is not production publication. Staging, release review, signing, and production deployment remain separate gates.

## 6. Permanent product identity guards

Android:
- Only the production Group application identity is valid: `com.palapa.toserba.group`.
- Build validation must inspect the actual Gradle variant, merged manifest, application ID, versionName/versionCode, and artifact metadata.
- A staging artifact is not a production release. Production signing material must remain in a dedicated secret store and never enter source bundles, editor drafts, logs, or public artifacts.
- A production update must preserve signing identity and use a monotonically increasing versionCode. Reject alternate packages, debug/staging variants, stale versions, or mismatched provenance.

Website:
- The existing AsetTrack production target remains Firebase project `palapa-toserba` and its existing Hosting site `palapa-toserba.web.app`.
- Build validation must inspect the effective Firebase project, Hosting target, public directory, and build configuration.
- A new Firebase project, Hosting site, or alternate application is not an acceptable substitute for updating the existing website.

## 7. Backup, staging, audit, security, and release boundaries

- Backup records the exact paired Android + Website revision identities and hashes. Restore always targets a new empty location and verifies the complete tree before acceptance.
- Staging consumes the same immutable revision that Code Studio approved. Staging cannot deploy to production or send FCM.
- Activity Log records server-verified actor, project, revision, operation, lifecycle state, and artifact hash. Clients cannot invent successful events.
- Security Center reports actual configured/effective controls; it must not imply a disabled or unverified control is active.
- Release Center lists only verified staging candidates with matching source, manifest, target identity, and artifact hash. Production publication remains separately authorized and locked by default.

## 8. Parallel work ownership and no-duplication rule

The parallel infrastructure/migration workstream owns:
1. Worker/D1/free-tier/access verification;
2. source migration, B2 primary storage, Dropbox independent backup, and restore acceptance;
3. operational Code Studio source integration;
4. Build Center implementation and online executor;
5. Website then Android Staging;
6. Activity Log and Security Center;
7. Release Center gates;
8. AI last and disabled unless zero-cost operation is proven.

This contract workstream owns only cross-module invariants, naming/identity consistency, integration boundaries, and regression checks for accidental coupling. It must not re-implement the modules above or perform their provider mutations.

## 9. Acceptance checks before declaring the platform independent

- Turn off the owner's PC: source browsing, approved edits, and build jobs remain available online.
- Disable GitHub Actions access for AsetTrack build paths: AsetTrack build and staging still function; GitHub remains usable for DevStudio website/control-plane development and publication.
- Corrupt or substitute a manifest: source intake and build fail closed.
- Attempt to build Android with any package other than `com.palapa.toserba.group`: job is rejected.
- Attempt to target any Firebase project/Hosting site other than the existing AsetTrack production identity: production-target validation rejects it.
- Attempt to publish from a draft, stale revision, failed staging job, or mismatched artifact: Release Center denies it.
- Verify no paid service, billing, payment method, private runner, or self-hosted runner is introduced.

Passing documentation or unit tests alone does not prove these operational acceptance checks. Each check requires recorded evidence from the live implementation before the corresponding feature is marked operational.


## 10. Known legacy references requiring reconciliation

The current mainline documentation still contains older implementation language that conflicts with the product boundary above:
- `devstudio/API_CONTRACT.md` currently describes AsetTrack build requests as GitHub-hosted runner jobs.
- `devstudio/DEVSTUDIO_PRODUCT_FEATURE_BLUEPRINT.md` currently describes Build Center dispatch to a public GitHub-hosted runner.
- `devstudio/DEVSTUDIO_FEATURE_READINESS_MATRIX.md` and `devstudio/EXECUTION_PLAN.md` still state public GitHub-hosted runners as the build path/source policy.

These are recorded as known documentation drift, not as authorization to implement that older path. The Build Center workstream must reconcile these references when it finalizes the independent online Build Engine. Until then, the stricter product boundary in this contract governs new design decisions: GitHub Actions is for PALAPA DevStudio itself, not AsetTrack build execution. Do not edit the other workstream's implementation files in parallel merely to make the wording appear consistent.
