# PALAPA DevStudio — Backup and Restore Runbook

Status: implementation in progress. The local paired-source snapshot and its extracted archives have passed byte-for-byte verification. The encrypted Dropbox bundle has passed an independent download/read-back SHA-256 comparison. End-to-end decryption/restore of that encrypted bundle and live B2 vault access remain blocked and are not claimed as complete.

## Storage roles
- Primary: private Backblaze B2 bucket `palapa-devstudio-vault`.
- Secondary: Dropbox folder `/DevStudio-Backups`, independent from B2.
- Never use the AsetTrack production B2 bucket or Dropbox `/AsetTrack-Backups`.
- GitHub Actions artifacts are temporary CI outputs, not authoritative backups.
- GitHub control repository stores automation and verification records only; never commit AsetTrack application source.

## Snapshot contents
A source snapshot is a paired Android + website revision package plus a manifest. The manifest records:
- project identifier and source revision ID;
- Android and website commit identities, where applicable;
- relative file paths, byte sizes, and SHA-256 per file;
- archive SHA-256, creation time, and snapshot format version;
- explicit exclusions (secrets, signing keys, credentials, user data, Firebase exports, generated caches, build outputs unless explicitly approved).

Never include secret files or production data. Reject symlinks that escape the source root, unexpected executable payloads, or archive paths that traverse outside the extraction directory.

## Backup write protocol
1. Freeze the approved source revision; never snapshot a moving working tree.
2. Build a deterministic file list and reject prohibited paths before archiving.
3. Generate the manifest and calculate SHA-256 for each file and the archive.
4. Upload to a new immutable revision key under a project-specific prefix. Do not overwrite a prior immutable revision.
5. Download the object from B2 into a clean temporary directory; compare the archive hash and manifest hash.
6. Upload the verified archive and manifest to Dropbox only after the actual free quota is confirmed.
7. Download the Dropbox copy and independently compare both hashes.
8. Mark the snapshot `VERIFIED` only when both independent copies match. Otherwise mark it `FAILED` and block source migration/builds that depend on it.

## Current verified backup policy
After a source migration is approved, maintain one clearly identified `CURRENT-VERIFIED` pointer/manifest per project, updated only after a new immutable revision has passed verification. Retain the immutable revision objects needed for rollback; do not create a pile of ambiguous timestamp-named "latest backup" files. Review B2 lifecycle/version settings before any repeated writes because the bucket currently keeps all versions.

## Restore protocol
1. Select an immutable revision ID and verify its manifest signature/hash before extraction.
2. Download to an isolated temporary directory, never directly over the working source.
3. Verify archive SHA-256, manifest SHA-256, every file hash, and expected file count.
4. Reject path traversal, unexpected files, and missing required files.
5. Restore into a new empty directory; do not overwrite the current verified source in place.
6. Run project-specific validation and compare Android + website source identity and checksum as a single snapshot.
7. Record who requested, who approved, source revision, hashes, destination, test result, and time.
8. Promote the restored directory only after review. Production restoration always requires separate explicit approval.

## Recovery acceptance tests
- Local paired snapshot manifest verification: PASS (163 source files; zero missing or changed files against the recorded manifest).
- Local archive restore: PASS (Android 104 files and website 59 files extracted to separate empty temporary directories; archive SHA-256, file counts, every extracted file size/hash, and ZIP path safety all matched).
- Dropbox encrypted-bundle read-back: PASS (3,506,531 bytes downloaded from Dropbox; raw SHA-256 matched the pre-upload local bundle exactly).
- Encrypted-bundle decryption and restore: NOT YET TESTED; pending completion of the separately managed decryption credential repair. Do not access or modify that credential file from this workflow.
- B2 source-object upload/download round trip through the DevStudio Worker: BLOCKED. The currently available application key does not meet the Worker's exact least-privilege prefix/capability contract. Do not bypass validation or create/replace a B2 application key without explicit authorization.
- Cross-provider B2/Dropbox byte comparison: NOT YET TESTED.
- Corrupted or truncated copy rejection: covered by automated verifier tests; live provider corruption drill not performed.
- Wrong project/revision manifest rejection: covered by automated verifier tests; live provider rejection drill not performed.
- Restore to a new directory without modifying the previous source: PASS for the local archive restore test.
- A failed restore leaves the current source untouched: isolated restore design and automated tests; no production restore attempted.

## Cost and quota guardrails
- Do not add a payment method, activate billing, start a trial, or exceed verified free allowances.
- B2 caps and alerts are guardrails, not a guarantee against charges. Stop before any configured cap is reached and review Class D transaction exposure.
- Dropbox account quota and remaining free space must be checked before any additional upload. Do not upgrade.
- Do not enable event notifications or unnecessary polling that may create billable transactions.
- Do not delete test objects or historical versions without a reviewed cleanup plan and explicit authorization.
- Never create a new B2 application key or weaken the Worker's scope validation unless the user explicitly authorizes the change.

## Current status (verified 2026-12-16)
- Local source roots exist on the user's PC. The current paired snapshot is `ANDROID/04_PRODUCTION_WORK/_BACKUP_VERIFIED/CURRENT-20261214`.
- Snapshot manifest contains 163 files: Android 104 and website 59. Current local source was rechecked against all 163 manifest entries: 0 missing, 0 changed.
- Android source has no Git metadata; its identity is the manifest file-hash fingerprint. Website snapshot records HEAD `76170edf4eee61141457a2133207084329273142` and a dirty working tree with 52 status entries. Preserve that dirty source; do not reset or overwrite it.
- Local extracted archive verification passed for both projects as recorded above.
- Dropbox `/DevStudio-Backups/CURRENT-source-bundle.enc`: 3,506,531 bytes. Independent download/read-back SHA-256: `0eb912f0d9a4a2ae5be4033bfcfca7459dd9f6e0430679f46a277c6fd8caafd3`; exact match with the pre-upload local file. This proves stored-byte integrity only, not decryption or source restore.
- B2 bucket `palapa-devstudio-vault` is private. Worker health reports locked. The available key's prefix/capabilities do not satisfy the Worker's exact source-prefix and least-privilege contract. No B2 source-vault operation was attempted with that unauthorized key.
- Worker automated test suite: 219 passed, 0 failed. GitHub public-runner validation workflow #201 completed successfully for commit `c11a2ff0dcfe1b4a6465b85af4ca0bbd84a8a1b1`.
- No production deployment, D1 migration, production AsetTrack change, or production restore was performed.
- Python-based verifier suite was not run on the PC because no Python runtime is installed. Do not report those Python tests as passed.

## 2026-12-16 B2 encrypted source restore acceptance — PASS

Owner-provided execution results for the encrypted Android + Website source archive:
- Source Android and Website were archived; the encrypted archive was uploaded to the private B2 vault.
- B2 download/read-back produced bytes identical to the local encrypted archive.
- SHA-256 verification: MATCH.
- HMAC verification: MATCH.
- Authenticated archive decryption: PASS.
- Clean restore extraction: Android 125 files; Website 178 files.
- Overall restore test: PASS (reported at approximately 2026-12-16 21:21 Asia/Jakarta).
- Restore-test output was isolated at the owner's local `Downloads/DevStudio-RESTORE-TEST-20261216-212123` directory. This local path is intentionally not published in this public control-plane repository.
- The original local source folders remain intact; no in-place restore or overwrite was performed.

Acceptance interpretation: the owner reports successful B2 encrypted-object read-back integrity and a successful authenticated decrypt/extraction test. The SHA-256/HMAC digest values and a machine-generated restore log were not included in the evidence supplied for this record, so this entry records the reported MATCH/PASS outcomes without inventing digest values. This does not by itself prove the online DevStudio restore UI, cloud-authoritative migration, or PC-independent build workflow is operational.

No AsetTrack source, archive, credential, secret, signing key, or private local path is stored in this control-plane repository. No production deployment, D1 migration, AI activation, billing action, or source overwrite was performed.
