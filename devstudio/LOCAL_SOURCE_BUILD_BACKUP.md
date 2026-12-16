# Local-source build and encrypted backup

## Source-of-truth boundary
- This is a transitional intake/build workflow: source is currently staged from the PC for a controlled run, but the target is cloud-vault source revisions and PC-independent builds. The public GitHub repository stores only workflow/automation code and permitted validation metadata, never permanent application source.
- The workflow does not checkout a source repository and never uploads plaintext source as a GitHub Actions artifact.
- During the transition only, a sanitized source bundle may be AES-256-GCM encrypted at intake. The long-term workflow should issue a one-time, short-lived, checksum-bound transfer from the private cloud vault to an ephemeral public GitHub-hosted runner; do not require the owner PC to be online for routine builds.
- The runner downloads once, checks SHA-256, uploads the ciphertext to the private B2 vault, verifies the B2 read-back checksum, and only then decrypts into its ephemeral runner directory.
- Decrypted source, temporary test signing key and transfer files are removed at the end of the job.

## Build policy
- Runs only by manual workflow dispatch on the trusted main branch or the reviewed bootstrap branch named in the workflow.
- Public GitHub-hosted runner only (ubuntu-24.04); no self-hosted or paid runner.
- Website: npm ci, lint, unit/regression tests and Vite production build using existing public Firebase build variables.
- Android: tests and the Group Release variant only; package must be com.palapa.toserba.group.
- The Android artifact uses a one-run ephemeral CI test certificate. It is not signed with the production key and MUST NOT be installed as an update or published. Production signing and release remain a separate local/approved operation.
- Artifacts contain build outputs only and expire after one day. No Firebase deploy, Cloudflare deploy, GitHub Release creation, or FCM notification is performed.

## Backup limits and current state
- Existing Dropbox Basic check: 2 GB total, approximately 124.6 MB used and 1.9 GB free. Existing Android, Website and verified-snapshot ZIPs remain in /AsetTrack-Backups; they were last modified on 2026-12-14. They are retained as the prior verified restore point, not represented as a current 2026-12-15 snapshot.
- Existing B2 account check: 10 GB storage allowance, 141 MB observed usage, storage and download spending caps set to $0.00, download usage 0/1 GB. Class D usage/cap was not confirmed, so this workflow does not delete B2 versions or objects.
- B2 connectivity smoke test to palapa-devstudio-vault completed successfully on 2026-12-15. The build workflow additionally refuses backup upload unless the B2 application key is restricted to that exact bucket and has only the required list/read/write capabilities.
- Encrypted backup uses stable current-object names rather than timestamped filenames. B2 may retain hidden object versions; automatic deletion is intentionally disabled until Class D limits and lifecycle policy are verified.
- The Dropbox backup is not overwritten by this workflow. Its current restore point remains available while the new encrypted current snapshot is verified in B2.

## No production side effects
No source is committed to GitHub. No production keystore is transferred. No production APK is published. No website or Worker deployment occurs. No AsetTrack Firebase data is accessed or modified.


## Local Code Studio editor
- The editor runs only on the Windows PC at 127.0.0.1:8765; it binds to loopback and is not exposed to the LAN or Cloudflare.
- It can browse workspace copies, save a separate draft, preview a unified patch, and apply that patch only to the selected private workspace Git copy.
- Host/origin/CSRF checks, path traversal and symlink rejection, file-size limits, and secret-file exclusions protect the local service.
- The source-of-truth Android and Website folders are not writable through this editor. A patch must be reviewed and manually exported before any separately approved change to the source-of-truth folder.
