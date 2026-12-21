# Code Studio and Build Center Policy

## Code Studio
The planned editor must support:
- Read-only browsing of immutable source revisions.
- Editing in a disposable workspace, never directly in the source-of-truth folder.
- Syntax-aware editing, file tree, search, and explicit file creation/rename/delete review.
- Unified diff, changed-file summary, and risk classification.
- Save as a new immutable revision with SHA-256 manifest.
- Restore by creating a new revision from a previously verified snapshot; never rewrite history.

## Generator
The generator may scaffold files, components, tests, and documentation from approved templates. Generated output is a draft until reviewed and tested. No arbitrary command execution is exposed to browser clients.

## Build Center
- Build targets are restricted to `website` and `android-group`; infrastructure checks are validation steps, not build targets.
Fixed build targets:
- Android: com.palapa.toserba.group only; reject debug/other flavors and wrong package IDs.
- Website: production-compatible build and the exact existing import contract (9 columns).
- Public GitHub-hosted runners only; no self-hosted runner.
- Each job pins a source revision ID and expected checksum, runs tests/compatibility checks, and records artifact checksum.
- Build outputs are separate from source vault and backup storage.
- Staging must pass before any production release; production requires separate explicit approval.
- Build cancellation, timeout, concurrency limits, and artifact retention must be configured before enabling jobs.

## Compatibility gates
- Android package, versionName/versionCode, Gradle/AGP/JDK/Kotlin compatibility, manifest permissions, Room schema/migrations, and release signing configuration.
- Website dependency lockfile, Node version, build output, Firebase config separation, import/export contract, and smoke tests.
- No secrets in build logs or generated artifacts.
- Failed tests block release; no stale revision fallback.

## Current status
Policies are prepared. The Website runner is operational; Android Group's isolated B2 capsule, image-attestation, queue, and offline-build workflow is being implemented in draft PR #531. It is not live until separately approved, merged, deployed, and validated end-to-end. No production app source is edited by this draft.