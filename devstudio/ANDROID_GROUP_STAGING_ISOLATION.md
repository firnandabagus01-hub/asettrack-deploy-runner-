# Android Group staging isolation contract

Status: online Android staging implementation under review in PR #566. This contract permits online Gradle dependency resolution only inside the isolated staging container. It does not authorize signing, production publication, or deployment.

## Fixed target and source authority

- Build exactly Group application ID `com.palapa.toserba.group`.
- The private Backblaze B2 vault (`devstudio/source/`) is the accepted source of truth for this project. Source is fetched only from B2 using the immutable admitted revision.
- Local PC folders are independent backup/recovery copies only and must never be required for editing or building. GitHub remains control-plane/automation only.
- Verify the source SHA-256, manifest SHA-256, and required Android paths before running any project build logic.
- GitHub remains the runner/control plane; it is not the source-of-truth store.
- Produce an unsigned staging APK only. Production signing keys and release credentials never enter the runner.

## Online build boundary

**online Gradle resolution** is enabled inside the digest-pinned Android SDK container. This replaces the offline dependency-capsule requirement. The build uses `--no-daemon --no-build-cache --dependency-verification=strict`. Gradle 9.3.1 is pinned to `https://services.gradle.org/distributions/gradle-9.3.1-bin.zip` with SHA-256 `b266d5ff6b90eada6dc3b20cb090e3731302e553a27c5d3e4df1f0d76beaff06`; the verifier checks the immutable source wrapper URL and checksum, and the disposable build copy receives the checksum property so the wrapper verifies the downloaded distribution.

The runner must:
1. Admit only an active, queued Android Group staging job whose exact B2 revision has a matching immutable source-verification attestation.
2. Use GitHub OIDC and short-lived one-time Worker tickets for admission, source download, artifact upload, and failure reporting.
3. Verify the downloaded B2 source archive against the Worker-provided immutable source and manifest digests before extraction.
4. Run the build in the pinned Android SDK image with `--network=bridge`, read-only container root, no-new-privileges, dropped capabilities, unprivileged UID, bounded CPU/memory/PIDs, and a disposable source copy.
5. Give the container no OIDC token, GitHub token, Worker credentials, B2 credentials, signing keys, host home, Docker socket, or persistent cache. Network access is available to project build logic as well as Gradle. Therefore the disposable container receives no credentials or secrets; outbound access is not claimed to be repository-restricted. If the immutable source has no lock/verification files, an initial online pass records SHA-256 verification metadata and dependency locks in the disposable job, then a clean second pass rebuilds with strict dependency verification and those locks. This is trust-on-first-use for that staging run, not a pre-existing independent artifact attestation; the resulting APK remains a non-production candidate.
6. Use the source's pinned Gradle wrapper and fixed Group release tasks. Reject ambiguous variants, debug/staging outputs, and any APK whose package ID is not exactly `com.palapa.toserba.group`.
7. Verify the APK structure and unsigned status, then request a separate short-lived artifact ticket.
8. Upload only the APK to the private B2 artifact prefix. Worker must independently read back the exact bytes, verify SHA-256 and size, bind the receipt to the source revision and OIDC run, and atomically complete the staging job.
9. Clean the temporary source copy, Gradle home/cache, APK, and tickets on every exit path.

## Security constraints

- Online Gradle runs only inside the isolated disposable container; never on the host runner.
- Container network mode is bridge, never host. No secrets or credentials are mounted or passed into the build container. Project build logic can make outbound requests, so treat it as untrusted.
- Keep Gradle dependency locking and `--dependency-verification=strict`; reject dynamic/unpinned dependency versions and missing integrity metadata.
- No GitHub Actions cache or artifact handoff for source, Gradle home, dependency data, or APK.
- No self-hosted or paid runner, billing activation, or payment method.
- No signing keys, production credentials, release publication, or automatic deployment.
- A successful staging APK remains an unsigned candidate. Production remains locked pending separate owner approval.

## Readiness requirements

- Exact source revision is registered in B2 and has a passing immutable source-verification attestation.
- The pinned Android sandbox image has a passing source-free image validation attestation.
- Worker OIDC identity, one-time ticket lifecycle, private artifact bucket/key, D1 ledger, multipart upload, independent B2 read-back, and audit writes are deployed and synthetically verified.
- Foundation acceptance tests prove network-enabled isolation, strict dependency verification, Group-only task selection, unsigned output, no secrets in the container, private B2 upload, and production lock.

An offline dependency capsule may remain as a historical or optional verified input, but it is not a prerequisite for Android staging and is not downloaded or consumed by this workflow.
