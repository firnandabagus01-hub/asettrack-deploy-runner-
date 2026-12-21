# Android Staging sandbox image pin

Status: **source-free synthetic image validation passes in PR CI; Worker/D1 attestation pending**. The exact digest, architecture, JDK, Android platform, and Build Tools checks have passed on recent PR commits. The OIDC attestation job is skipped for pull-request and push events; after the PR is approved, merged, and the Worker is deployed, dispatch this workflow manually from main to persist the live D1 attestation. This pin does not authorize source transfer, a live Android build, signing, or production release.

## Exact image

- Image: `ghcr.io/cirruslabs/android-sdk:36`
- Platform: `linux/amd64`
- Immutable platform digest: `sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea`
- Full reference: `ghcr.io/cirruslabs/android-sdk:36@sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea`
- Publisher: Cirrus Labs; public source repository: `cirruslabs/docker-images-android`; package is published under the same GitHub organization.
- License shown by the package registry: MIT.

## Image contents bound by the published source

The publisher's `sdk/tools/Dockerfile` starts from Ubuntu 24.04, installs OpenJDK 21, Android command-line tools version 13114758, and platform-tools. The publisher's `sdk/36/Dockerfile` derives from its `tools` image and installs Android platform 36 and Build Tools 36.0.0.

The GitHub Container Registry package page publishes the exact linux/amd64 digest above for the `36` tag. The workflow must pull the full digest reference, never the floating tag alone, and assert architecture, JDK major version, SDK platform directory, and Build Tools directory before using the image.

## Required sandbox invocation

The actual project build must use the image only after the exact revision's dependency capsule has passed its B2 read-back gate. The container must use:

- `--platform linux/amd64`
- `--network=none`
- `--read-only`
- `--cap-drop=ALL`
- `--security-opt no-new-privileges:true`
- `--user=1000:1000`
- bounded memory, CPU, and PID count
- a small dedicated writable tmpfs and only the dedicated build-output mount
- read-only source and Android SDK mounts
- a dedicated Gradle home populated only from the exact revision-bound capsule

No host Docker socket, OIDC token, GitHub token, B2 credentials, host home, host Gradle cache, signing keys, or other credentials may enter the container.

## Readiness condition

This image pin becomes an approved build input only after the dedicated synthetic validation workflow passes all checks on main and the OIDC-protected Worker route persists its immutable D1 attestation. That workflow must not receive project source, must not run Gradle against project source, and must not create or publish an APK. The Android queue and build-ticket endpoints require that persisted attestation. The Android Build Center gate remains closed until the B2 capsule ledger, this image validation, the Worker/D1 deployment and synthetic multipart lifecycle, and the offline Group build acceptance all pass.
