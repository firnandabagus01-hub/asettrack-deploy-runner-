# Local-source build and encrypted backup

## Source-of-truth boundary
- This is a transitional intake/build workflow: source is currently staged from the PC for a controlled run, but the target is cloud-vault source revisions and PC-independent builds. The public GitHub repository stores only workflow/automation code and permitted validation metadata, never permanent application source.
- The workflow does not checkout a source repository and never uploads plaintext source as a GitHub Actions artifact.
- During the transition only, a sanitized source bundle is AES-256-GCM encrypted at intake. The current 2026-12-16 encrypted bundle was authenticated/decrypted locally using the DPAPI-protected passphrase without displaying it; AES-GCM tag, ZIP integrity, manifest, source tree hashes and secret-exclusion scan all passed. The long-term workflow should issue a one-time, short-lived, checksum-bound transfer from the private cloud vault to an ephemeral public GitHub-hosted runner; do not require the owner PC to be online for routine builds.
- One-time migration: the owner PC has prepared and verified the encrypted bundle for B2 intake. After B2 upload, download the object by file ID and verify full SHA-256 before marking the vault copy accepted. Future builds: an ephemeral runner downloads the accepted encrypted revision from B2, checks SHA-256, and only then decrypts into its ephemeral runner directory.
- Decrypted source, temporary test signing key and transfer files are removed at the end of the job.

## Build policy
- Runs only by manual workflow dispatch on the trusted main branch or the reviewed bootstrap branch named in the workflow.
- Public GitHub-hosted runner only (ubuntu-24.04); no self-hosted or paid runner.
- Website: npm ci, lint, unit/regression tests and Vite production build using existing public Firebase build variables.
- Android: tests and the Group Release variant only; package must be com.palapa.toserba.group.
- The Android artifact uses a one-run ephemeral CI test certificate. It is not signed with the production key and MUST NOT be installed as an update or published. Production signing and release remain a separate local/approved operation.
- Artifacts contain build outputs only and expire after one day. No Firebase deploy, Cloudflare deploy, GitHub Release creation, or FCM notification is performed.

## Backup limits and current state
- Last recorded Dropbox Basic check (2026-12-15): 2 GB total, approximately 124.6 MB used and 1.9 GB free. Treat this as historical, not a live quota guarantee; do not repeat the quota check without a concrete reason. Existing Android, Website and verified-snapshot ZIPs remain in `/AsetTrack-Backups`; they are retained as the prior AsetTrack restore point, not represented as a DevStudio source-vault copy.
- Last recorded B2 account check (2026-12-15): 10 GB storage allowance, 141 MB observed usage, storage and download spending caps set to $0.00, download usage 0/1 GB. Class D was not confirmed. The current upload/read-back path uses Native API v4 Class A/B/C operations, which Backblaze currently lists as free; no Class D calls are required.
- B2 connectivity smoke test to `palapa-devstudio-vault` completed on 2026-12-15. On 2026-12-16, the current encrypted source bundle was verified locally: 3,506,531 bytes, SHA-256 `0eb912f0d9a4a2ae5be4033bfcfca7459dd9f6e0430679f46a277c6fd8caafd3`, AES-256-GCM/scrypt authentication PASS, Android 92 files and Website 59 files. The strict B2 key check found `deleteFiles=true` and the wrong prefix. The user prohibited creating a new key, so upload remains locked; do not create or use a replacement key.
- Encrypted backup uses stable current-object names rather than timestamped filenames. B2 may retain hidden object versions; automatic deletion is intentionally disabled until Class D limits and lifecycle policy are verified.
- No current encrypted source bundle has yet been uploaded to B2 or Dropbox. The `/DevStudio-Backups` folder was empty at the last audit. The B2 upload/read-back helper is prepared for Native API v4, pins the local bundle SHA-256, refuses an existing target version, and downloads by file ID for full SHA-256 comparison. It remains unused because the existing key fails scope and the user prohibited a new key.

## No production side effects
No source is committed to GitHub. No production keystore is transferred. No production APK is published. No website or Worker deployment occurs. No AsetTrack Firebase data is accessed or modified.


## Local Code Studio editor
- The current editor at `127.0.0.1:8765` is a temporary local prototype only; it is not the target architecture and does not satisfy PC independence. The accepted target is authenticated online Code Studio operating on private cloud source revisions from any browser.
- It can browse workspace copies, save a separate draft, preview a unified patch, and apply that patch only to the selected private workspace Git copy.
- Host/origin/CSRF checks, path traversal and symlink rejection, file-size limits, and secret-file exclusions protect the local service.
- The source-of-truth Android and Website folders are not writable through this editor. A patch must be reviewed and manually exported before any separately approved change to the source-of-truth folder.

## 2026-12-16 encrypted migration-bundle verification

The current one-time source-intake bundle is `CURRENT-source-bundle.enc` in the local transfer workspace. It was verified without displaying the DPAPI-protected passphrase: `ATB1` header, scrypt key derivation, AES-256-GCM authenticated decryption, ZIP CRC/integrity, manifest equality, per-file tree hashes, current-source equality and high-confidence secret-pattern scan all PASS. The temporary plaintext ZIP was deleted after verification.

- Encrypted bytes: 3,506,531. SHA-256: `0eb912f0d9a4a2ae5be4033bfcfca7459dd9f6e0430679f46a277c6fd8caafd3`.
- Sanitized bundle contents: Android 92 files (Group package `com.palapa.toserba.group`, version 2.1.1/code 39); Website 59 files (source HEAD `76170edf4eee61141457a2133207084329273142`). Both tree hashes match the current source workspaces.
- This bundle is intentionally smaller than the 163-file paired local restore point (`CURRENT-20261214`), because the transfer staging excludes build outputs, local-only settings, secrets and backup directories. Do not treat the different counts as a source mismatch.
- The B2 application key is authenticated and restricted to the intended bucket but currently uses `source-transfer/`; the Worker vault requires `devstudio/source/`. The strict no-delete check also found `deleteFiles=true`. The user instructed not to create a new key. Do not replace or edit the current key, do not weaken the Worker scope check, and do not run the upload script. B2 source upload remains intentionally locked.
- The Worker source-vault adapter and B2 upload/read-back scripts use Native API v4, including download-by-file-ID; a regression test rejects `deleteFiles`. Upload pins the local size/SHA-256 and refuses an existing object version; read-back downloads by file ID and compares the complete remote SHA-256. These scripts have not been executed against B2.
- Last recorded B2 account state (2026-12-15): 10 GB allowance, 141 MB observed usage, storage/download caps $0.00 and download usage 0/1 GB; Class D was not confirmed. This migration uses Class A/B/C calls only. Last recorded Dropbox Basic free quota was about 1.9 GB; `/DevStudio-Backups` was empty. No external source copy has been created yet.
