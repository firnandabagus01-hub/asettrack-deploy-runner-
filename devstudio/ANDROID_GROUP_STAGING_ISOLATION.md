# Android Group staging isolation contract

Status: **security implementation is in draft PR #531; live Android staging remains locked.** The PR adds a revision-bound B2 capsule ledger, multipart upload/read-back routes, Android job admission/source delivery, and a pinned sandbox-image validation workflow. The new D1 migration and Worker routes are not deployed, and no live capsule B2 receipt or APK build has yet been verified. This document does not authorize merging, Worker deployment, signing, or production release.

## Non-negotiable target

- Build exactly the Group application: `com.palapa.toserba.group`.
- Reject debug/staging/alternate flavors, legacy application IDs, dynamic dependency versions, unpinned Gradle distributions, and missing dependency integrity metadata.
- Produce an **unsigned staging APK only**. Signing and release publication are separate owner-approved processes.
- Run only on public `ubuntu-24.04` GitHub-hosted runners. No self-hosted/private runner, paid runner, billing, or payment method.
- The private Backblaze B2 vault (`devstudio/source/`) is the accepted source of truth for this project. Local PC folders are independent backup/recovery copies only and must never be required for editing or building. GitHub remains control-plane/automation only and must not become a public application-source store.

## Required two-stage trust boundary

### A. Dependency capsule preparation (must happen before a runner build)

Gradle cannot safely resolve dependencies from an untrusted project while it has network access: settings scripts, plugins, build scripts, and dependency substitution hooks are executable code. Therefore **do not run Gradle online on the public runner**, even with OIDC temporarily unset.

The owner-controlled source intake process must provide a separate, immutable dependency capsule alongside the exact source revision. The capsule must be created from the same Gradle wrapper, Gradle version, Android Gradle Plugin, Kotlin plugin, dependency lock state, and repository policy as the source revision. It must include all plugin marker artifacts, plugin implementations, buildscript dependencies, module dependencies, Android Gradle Plugin artifacts, Kotlin compiler artifacts, and transitive metadata required for a fully offline build.

The capsule manifest must bind:
- project/revision ID and exact source SHA-256;
- Gradle wrapper distribution URL, version, and verified distribution SHA-256;
- Android Gradle Plugin and Kotlin plugin versions;
- dependency lockfile digest(s);
- Gradle dependency verification metadata digest;
- repository allow-list used during trusted preparation;
- sorted artifact path, byte length, and SHA-256 for every cached artifact;
- capsule format version and total byte count.

Reject a capsule if any artifact is missing, duplicated, path-unsafe, mutable/unversioned, checksum-mismatched, or outside the manifest. Never accept a generic pre-existing Gradle home, user home, build cache, or cache copied from an unrelated revision. No credentials, signing keys, local properties, Gradle init scripts, or executable init hooks may be included.

The dependency capsule is a reproducible, content-addressed input, not an Actions cache. It is uploaded only through the private source-intake/vault path and is never stored in GitHub artifacts, cache, release, or repository.

### B. Offline build sandbox

Only after source and capsule verification pass:
1. Admit the exact staging job using the one-time OIDC-bound ticket lifecycle already implemented.
2. Download source and capsule into runner temporary storage; verify both manifests and every SHA-256 before extraction.
3. Start a digest-pinned Android SDK/JDK sandbox image only after its publisher, platform, SDK/build-tools, JDK version, and immutable digest have been independently verified. Do not use the unverified candidate image digest in the previous design notes.
4. Run Gradle with `--offline --no-daemon --no-build-cache`, isolated `GRADLE_USER_HOME`, and no network. The sandbox receives no OIDC token, GitHub token, Worker credentials, B2 credentials, signing material, host home, Docker socket, or host Gradle cache.
5. Mount source read-only; mount only a dedicated output directory writable. Drop Linux capabilities, disable privilege escalation, use an unprivileged UID, read-only root filesystem, bounded CPU/memory/PIDs/time, and `--network=none`.
6. Assert the selected Gradle task is the Group release variant only. Assert the produced APK package ID is exactly `com.palapa.toserba.group`; reject any debug, staging, or alternate APK output.
7. Verify the APK structure and package identity using Android SDK tooling in the sandbox. Produce a small attestation binding source digest, capsule digest, workflow SHA, run ID/attempt, APK SHA-256, byte length, and application ID.
8. Request a separate short-lived artifact-upload ticket only after successful build. Upload the unsigned APK to the private artifact vault. Worker verifies exact bytes, read-back digest, job/run identity, and atomically records success.
9. On failure use the separate job-failure ticket. Delete source, capsule, caches, APK, and ticket material on every exit path.

## Fail-closed readiness gate

No Android workflow is permitted until all are true:
- exact current Android source revision has passed the existing source-bundle verifier;
- source includes dependency locking and Gradle dependency verification metadata covering plugin and module artifacts;
- a complete dependency capsule has been produced for that exact source digest and independently verified;
- an Android sandbox image has a reviewed immutable digest and documented SDK/JDK/build-tools versions;
- offline Group release task and APK package-ID verification have passed against a synthetic non-production fixture;
- Worker OIDC workflow identity, artifact ticket, B2 artifact bucket/key, D1 schema state, and synthetic write/read-back lifecycle have been reconciled;
- CI security tests prove the workflow cannot run online Gradle, use a cache, mount credentials, sign APKs, or publish a release.

A missing dependency capsule is a hard stop, not a reason to relax network isolation or allow source-controlled Gradle scripts to access the internet.

## Explicitly prohibited

- Online Gradle dependency resolution on the runner.
- Gradle execution on the host runner.
- GitHub Actions cache or artifacts for source, dependency capsule, Gradle home, or APK.
- Floating container tags or unverified image digests.
- Any signing key or release credential in the build job.
- Debug, staging, legacy, or non-Group package variants.
- Production APK publication or automatic deployment.
- Any paid runner, billing activation, or payment method.

## Implemented capsule verification contract

The automation repository now contains `devstudio/scripts/verify_android_dependency_capsule.py`. It verifies a ZIP capsule without extracting it or executing Gradle. The required `capsule-manifest.json` binds the exact Android Group revision/source SHA-256, pinned Gradle distribution identity, Android Gradle Plugin and Kotlin versions, source lockfile digests, dependency-verification metadata digest, HTTPS repository allow-list, and a complete per-artifact path/size/SHA-256 inventory.

The verifier rejects path traversal, duplicate or unlisted members, special files, encrypted/unsupported ZIP entries, non-HTTPS repositories, artifacts outside the Gradle module cache, revision mismatch, missing integrity metadata, and any artifact byte or inventory mismatch. Its synthetic adversarial tests run in Foundation Validation.

**Current implementation boundary:** the trusted source-verification workflow now generates a revision-bound capsule using the static dependency plan and trusted resolver. Draft PR #531 adds a separate D1 capsule ledger and Worker multipart endpoints that require independent B2 range-readback SHA-256 before the capsule becomes eligible for Android job admission. The source-verification workflow is wired to upload that capsule only after the immutable source attestation exists. These changes have not been merged or deployed, so they do not yet prove a live B2 capsule receipt. A Cirrus Labs Android SDK image has also been pinned by its linux/amd64 digest in `devstudio/ANDROID_STAGING_SANDBOX_IMAGE.md`; a synthetic validation workflow must pass before it is treated as an approved build input. The isolated Android build workflow is now present, but its queue and build-ticket gates require both a verified B2 dependency capsule and a persisted Worker attestation for the exact sandbox image. The source-free image-validation workflow must pass and record that attestation after Worker deployment; an actual synthetic offline Group build against the verified capsule is still outstanding. Do not infer readiness from source-verifier CI or image-pull CI alone.


The Android Staging APK is intentionally unsigned. Production signing keys never enter the runner; signing and installation readiness require a separate explicit approval gate.
