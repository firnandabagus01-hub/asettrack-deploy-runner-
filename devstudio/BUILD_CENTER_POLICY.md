# PALAPA DevStudio — Build Center Policy

Status: policy plus draft implementation in PR #531. No Worker deployment, live D1 migration, Android source transfer, or APK build has been activated by this document. Production remains locked.

## Approved build targets
- `website`: AsetTrack Website.
- `android-group`: Android Group only, application ID/package exactly `com.palapa.toserba.group`.
- `infrastructure-check`: harmless, no-source infrastructure verification only.

Reject every other target, flavor, package, branch, workflow, or caller-supplied command.

## Source integrity
- The public GitHub repository is automation-only and must not contain Android or website source.
- The build must retrieve one immutable source revision from the private source vault through a narrowly scoped, short-lived credential.
- Verify the revision manifest and SHA-256 before extraction and again before the build starts.
- Use a fresh GitHub-hosted runner (`ubuntu-latest` or a specifically validated public runner image); never self-hosted.
- Do not run arbitrary shell commands or workflow files supplied by the source archive.
- Pin third-party actions to reviewed full commit SHAs. Grant minimum workflow permissions and set job timeouts.
- Never expose B2 keys, signing secrets, or Cloudflare credentials in command-line arguments, artifacts, logs, or browser code.

## Android Group release gates
- Package/application ID must equal `com.palapa.toserba.group`.
- Reject legacy packages and all non-Group flavors.
- Version name, version code, tag, and artifact filename must agree.
- Expected APK filename pattern: `PALAPA_TOSERBA_GROUP_v<version>.apk`.
- Run package inspection, signing verification, checksum generation, and release metadata consistency checks.
- Never publish a debug APK as a production Group release.
- No release is valid if the source revision identity or checksum is missing.

## Website release gates
- Build from the immutable approved website revision.
- Run automated checks for the asset status workflow and the exact 9-column import template:
  `Nama Aset`, `Kode Aset`, `Kategori`, `Lantai`, `Area / Ruangan`, `Merek/Tipe`, `Kondisi`, `Interval Hari`, `Catatan`.
- Validate Excel import and required production-facing routes before a staging candidate can pass.
- Deployment output must be traceable to the exact source revision and build run.

## Job lifecycle
1. Requester chooses only a registered project, immutable revision ID, fixed target, and Development/Staging environment.
2. API checks identity, role, snapshot verification state, and environment policy.
3. Workflow validates inputs again server-side; it does not accept arbitrary workflow names or command strings.
4. Build and tests run on a clean public GitHub-hosted runner.
5. Output receives SHA-256 and metadata; it is stored privately, not as a permanent public artifact.
6. Failed checks block promotion and preserve logs with secrets redacted.
7. Staging must pass before any production request can be created.

## Production deployment gate
Production is disabled by default. A production deployment requires:
- explicit request referencing an immutable verified revision;
- successful build and Staging tests for the same revision;
- independent approver distinct from requester;
- final confirmation immediately before deployment;
- complete audit event and rollback reference.

No scheduled workflow may deploy to production merely because a new commit or tag appears. No existing production workflow is changed by this policy.

## Cost and abuse prevention
- GitHub-hosted public runners only; no paid runner, self-hosted machine, or usage-expanding service.
- Add concurrency limits, job timeouts, path/size limits, and a small fixed number of build jobs.
- Do not trigger builds on every push or every pull request by default.
- Keep artifacts short-lived; long-term private storage is handled by B2/Dropbox after quota verification.
- If a provider requests billing activation or a payment method, stop and keep Build Center disabled.
## Android Staging implementation gate

The draft Android Group runner is separate from Website Staging. Build Center may create an `android-group` job only when all of the following match the same immutable Android revision:

- B2 source registration and immutable revision attestation match the exact source and manifest SHA-256.
- The Android dependency capsule is stored under the private B2 artifact prefix and has a verified D1 ledger receipt after independent B2 part read-back and full-object SHA-256 verification.
- The source-free synthetic sandbox validation workflow has persisted an immutable Worker/D1 attestation for the exact `linux/amd64` Android SDK 36 / JDK 21 / Build Tools 36.0.0 image digest documented in `ANDROID_STAGING_SANDBOX_IMAGE.md`.
- The Android queue and build-ticket routes independently enforce both the capsule and image attestation. A missing prerequisite returns a conflict and creates no job.
- The build runner downloads source and capsule through run-bound OIDC, verifies both digests, executes only Group release lint/unit/assemble tasks inside the digest-pinned `--network=none` container, and admits the APK only after independent B2 read-back.
- The admitted staging APK is deliberately **unsigned**. Production signing keys never enter the runner; signing and installation readiness require a separate explicit approval gate.
- A separate one-time failure ticket records failed/cancelled Android staging jobs. No signing keys or production deployment credentials enter the runner.

These controls are present only in draft PR #531. Android remains unavailable in the live Build Center until the PR is approved, merged, deployed with migrations 0027–0029, the capsule and image attestations are live, and a synthetic offline Group build passes.

## Verified revision admission gate

A revision is not buildable merely because a metadata row exists. Before a job can be inserted, the same project/revision must have an immutable `revision_verifications` attestation whose source and manifest SHA-256 values exactly match the immutable `revisions` row. The attestation also records the verifier version and SHA-256 of its verification report. Missing, mismatched, or mutable attestations must fail closed.

Migration `0004_verified_revision_attestations.sql` is a candidate migration. It is tested offline only and must not be applied to live D1 until free-tier availability, rollback, and separate deployment approval are verified. The offline verifier at `devstudio/scripts/verify_source_bundle.py` checks exact manifest and archive digests, ZIP CRCs, traversal, symlinks/special files, duplicate/colliding paths, common secrets and generated folders, expanded-size and compression-ratio limits, and target-specific Website/Android Group requirements, npm package-lock consistency, and pinned Gradle wrapper distribution checksum/dynamic dependency rejection. It extracts only into a fresh temporary or explicitly supplied empty workspace and never executes source-supplied commands.

The local Windows packer at `devstudio/scripts/New-PalapaSourceBundle.ps1` prepares ZIP + UTF-8 manifest pairs from the approved local source folders while excluding VCS/build/dependency folders and common signing/environment secret files. It does not upload or move source.

These are offline preparation tools only. No trusted API currently records a report as a D1 attestation, and no one-time private-vault download ticket or isolated staging dispatch is connected. Build Center remains disabled until those paths are implemented and verified.
