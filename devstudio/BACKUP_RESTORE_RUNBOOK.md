# PALAPA DevStudio — Backup and Restore Runbook

Status: operational design. B2 connectivity smoke test passed for a harmless test object; end-to-end source backup and restore have NOT been tested. Dropbox free quota has NOT been verified and no backup payload has been uploaded.

## Storage roles
- Primary: private Backblaze B2 bucket `palapa-devstudio-vault`.
- Secondary: Dropbox folder `/DevStudio-Backups`, independent from B2.
- Never use the AsetTrack production B2 bucket or Dropbox `/AsetTrack-Backups`.
- GitHub Actions artifacts are temporary CI outputs, not authoritative backups.

## Snapshot contents
A source snapshot is a single immutable revision package plus a manifest. The manifest records:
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
After a source migration is approved, maintain one clearly identified `CURRENT-VERIFIED` pointer/manifest per project, updated only after a new immutable revision has passed verification. Retain the immutable revision objects needed for rollback; do not create a pile of ambiguous timestamp-named “latest backup” files. Review B2 lifecycle/version settings before any repeated writes because the bucket currently keeps all versions.

## Restore protocol
1. Select an immutable revision ID and verify its manifest signature/hash before extraction.
2. Download to an isolated temporary directory, never directly over the working source.
3. Verify archive SHA-256, manifest SHA-256, every file hash, and expected file count.
4. Reject path traversal, unexpected files, and missing required files.
5. Restore into a new empty directory; do not overwrite the current verified source in place.
6. Run project-specific validation and compare Android + website commit identity and checksum as a single snapshot.
7. Record who requested, who approved, source revision, hashes, destination, test result, and time.
8. Promote the restored directory only after review. Production restoration always requires separate explicit approval.

## Recovery acceptance tests
- B2 upload/download round trip with matching SHA-256.
- Dropbox upload/download round trip with matching SHA-256.
- Cross-provider comparison proves both copies contain identical bytes.
- Corrupted or truncated copy is rejected.
- Wrong project/revision manifest is rejected.
- Restore to a new directory succeeds without modifying the previous verified directory.
- A failed restore leaves the current source untouched.

## Cost and quota guardrails
- Do not add a payment method, activate billing, start a trial, or exceed verified free allowances.
- B2 caps and alerts are guardrails, not a guarantee against charges. Stop before any configured cap is reached and review Class D transaction exposure.
- Dropbox account quota and remaining free space must be checked before any upload. If unknown or insufficient, stop; do not upgrade.
- Do not enable event notifications or unnecessary polling that may create billable transactions.
- Do not delete test objects or historical versions without a reviewed cleanup plan and explicit authorization.

## Current status
- B2 connectivity test: upload, download, and SHA-256 verification passed for a harmless text object only.
- B2 bucket: private `palapa-devstudio-vault`; version policy reported as “Keep all versions”; Object Lock disabled.
- Dropbox: `/DevStudio-Backups` folder exists, but remaining free quota is not confirmed; no payload upload.
- Source snapshot: not created.
- End-to-end restore: not tested.
