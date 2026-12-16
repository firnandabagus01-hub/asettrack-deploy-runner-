> **Current source-authority rule (2026-12-16):** The user's local Android and Website working folders remain the sole canonical source of truth. B2 is a verified encrypted backend mirror/revision store and Dropbox is an independent backup; neither may automatically overwrite local source. This rule supersedes any older cloud-first wording below. Worker-side B2 intake/read integration remains code-prepared but activation-locked pending live D1/schema and canary acceptance.

# DevStudio storage decision — B2 primary, Dropbox independent copy

Last reconciled: 2026-12-16 (Asia/Jakarta)

## Decision and verified facts

- Primary private object-store destination: Backblaze B2 bucket `palapa-devstudio-vault` in `us-west-004`. The bucket exists; a harmless upload/download/SHA-256 smoke test and encrypted-object read-back evidence have been recorded.
- Independent secondary destination: Dropbox folder `/DevStudio-Backups`. The folder exists and was directly listed as empty during the latest audit.
- The paired local restore point `CURRENT-20261214` exists and its manifest matches 163 current in-scope source files (104 Android + 59 Website): zero missing, added, or changed files. It has been restored/tested locally. This is a verified local backup, not a verified B2+Dropbox dual copy.
- The current encrypted migration bundle was locally authenticated/decrypted and fully verified on 2026-12-16: AES-256-GCM/scrypt authentication tag PASS; 3,506,531 bytes; SHA-256 `0eb912f0d9a4a2ae5be4033bfcfca7459dd9f6e0430679f46a277c6fd8caafd3`; sanitized source manifest matches current Android (92 files) and Website (59 files) trees. Android identity is `com.palapa.toserba.group` 2.1.1/code 39; Website HEAD is `76170edf4eee61141457a2133207084329273142`. No plaintext archive remains. This encrypted bundle has NOT been uploaded to B2 or Dropbox.

## Provider roles

### Backblaze B2
Use the existing private `palapa-devstudio-vault` bucket for immutable encrypted source snapshots, manifests, and later private build artifacts only after all gates pass. Do not create another bucket. Do not reuse the AsetTrack production B2 bucket or production Worker. The bucket's existence and smoke test do not prove current account caps. The owner-controlled credential session validated authentication, bucket ID/name, prefix `source-transfer/`, and list/read/write. The Worker vault requires `devstudio/source/`, so the current key also fails prefix alignment. A stricter least-privilege check found `deleteFiles=true`; the key fails both the prefix and no-delete requirements. The user prohibits creating a new key; do not upload, replace, or bypass this mismatch. Keep the source-vault transfer locked.

### Dropbox
Use the existing `/DevStudio-Backups` folder only for an independently downloaded and checksum-verified backup copy. The folder is empty. Current plan and remaining free quota are not available from the connected integration and must be checked by the owner before upload. Do not recreate the folder, touch `/AsetTrack-Backups`, start a trial, or upgrade.

## Current blockers — do not bypass

1. The current B2 key authenticates but uses `source-transfer/` instead of the Worker-required `devstudio/source/` prefix and includes `deleteFiles`; it fails both gates. The user has explicitly instructed not to create a new key. Honor that instruction: do not create, replace, or overwrite any key. The existing key cannot be edited in place, so the B2 source-vault upload remains locked until the user changes this constraint. Do not expose key values or store them in this repository.
2. Last recorded B2 account check (2026-12-15): 10 GB storage allowance, 141 MB observed usage, storage/download spending caps at $0.00, download usage 0/1 GB; Class D was not confirmed. The current migration calls use Class A/B/C operations (published free); retain the zero caps and stop if any payment/billing is requested.
3. Dropbox `/DevStudio-Backups` was empty at last audit; last recorded Basic quota was approximately 1.9 GB free. Do not recheck unless the upload fails or the plan changes.
4. The current encrypted source bundle is already frozen and verified against both current source trees; do not regenerate it unless a source tree changes.
5. Do not run the B2 uploader while the no-new-key instruction is in force. Preserve the encrypted bundle and paired local restore point. B2 migration can resume only if the user later changes that instruction; Dropbox remains a separate pending copy.

## Operating rules

- Decision: cloud-first source authority. B2 private vault is the intended primary source store for Android and Website revisions after verified migration; Dropbox is the independent backup target; DevStudio is the online workspace. The PC is needed for initial intake and emergency recovery only. Until migration/read-back/restore acceptance passes, local source remains the protected transition copy, not the permanent target architecture. GitHub is control-plane/automation only.
- Never store credentials, signing keys, user records, Firebase exports, or production database exports in B2, Dropbox, GitHub, or chat.
- GitHub Actions artifacts are temporary CI outputs only, not authoritative source storage or independent backup.
- A backup is verified only after provider read-back and checksum match; a second destination counts only after a separate successful download/hash/restore check.
- Keep the existing local `CURRENT-20261214` restore point intact. Do not replace the current verified pointer until a newer paired backup passes all checks.
- The user authorized the source-migration sequence on 2026-12-16. This authorizes the verified encrypted source transfer after the stated gates pass; it does NOT authorize billing activation, a payment method, a paid plan, or production resource changes.

## Superseded statements

Any older paragraph in this repository claiming that the B2 bucket does not exist, that no B2 smoke test has occurred, or that `/DevStudio-Backups` must be created is historical and superseded by this decision. Conversely, bucket existence does not mean the source backup has been uploaded or that a dual-provider backup is complete.

## PC independence acceptance

The purpose of this decision is to retire routine dependence on local PC storage. After migration, B2 private source revisions and DevStudio online workspace must support browse/edit/review/build/restore from an Android device or any browser. PC is limited to initial source intake and emergency recovery. This target is not yet achieved; do not mark migration complete until independent backups, read-back/restore, authenticated online editing and PC-independent builds pass.

## Google Drive decision — not added to the source architecture

Do not add Google Drive as another source store or backup at this stage. The chosen design remains B2 as the private primary source/revision vault and Dropbox as the independent backup destination. Google Drive's free 15 GB is shared across Drive, Gmail and Google Photos, so it is not a dedicated 15 GB project allocation. Adding it now would create another credential, sync path, retention policy and restore target before the B2 workflow is proven. Reconsider only if B2's free allowance or access model proves insufficient and a separate free-tier, no-billing design is verified.

## B2 free-tier guardrail

Backblaze currently advertises the first 10 GB of B2 storage free, free egress up to 3x average monthly stored data, and free Class A/B/C transactions; Class D has a daily free allowance and then a charge. This does not mean unlimited free storage or a guaranteed zero-cost account. Before source upload, use the last recorded free-tier/account-cap evidence and re-check only if the account plan or usage has changed; enforce the exact bucket/prefix and no-delete key scope. If any payment method, billing activation, paid tier, or non-zero charge is required, stop. Do not treat B2 as an unconditional free service.

## 2026-12-16 execution update — current authority

This addendum supersedes earlier statements that the source-transfer decision was not authorized. The user authorized the staged source-migration sequence on 2026-12-16. That authorization does not permit billing activation, a payment method, paid services, production changes, or bypassing integrity/security gates.

- The current encrypted migration bundle is locally authenticated and verified: AES-256-GCM with scrypt; authenticated tag PASS; 3,506,531 bytes; SHA-256 `0eb912f0d9a4a2ae5be4033bfcfca7459dd9f6e0430679f46a277c6fd8caafd3`. The decrypted ZIP, manifest and per-file hashes match the current source trees. Android: 92 sanitized files, package `com.palapa.toserba.group`, version 2.1.1/code 39. Website: 59 sanitized files, HEAD `76170edf4eee61141457a2133207084329273142`. No plaintext archive remains.
- The separate paired local restore point `CURRENT-20261214` remains 163 files (104 Android + 59 Website). Its count differs intentionally because the encrypted migration bundle excludes generated and sensitive/local-only files.
- The current B2 key authenticates and is restricted to the intended bucket and `source-transfer/` prefix with list/read/write, but the Worker requires `devstudio/source/` and strict scope inspection found `deleteFiles=true`. It fails both prefix alignment and the no-delete least-privilege gate. The user explicitly prohibited creating a new key. Do not upload, replace the key, or weaken the Worker scope check. No credential values belong in this repository.
- The Worker source-vault adapter and local B2 helper scripts now use Native API v4, including download-by-file-ID; the Worker regression suite explicitly rejects `deleteFiles`. The local uploader pins the encrypted bundle size/SHA-256, refuses an existing target object version, and verifies a downloaded read-back by full SHA-256. They are local transfer helpers and have not been run against B2. The previous S3-compatible `AccessDenied/not entitled` attempt is not treated as a successful upload.
- Last recorded B2 account check (2026-12-15): 10 GB storage allowance, 141 MB observed usage, storage/download spending caps $0.00, download usage 0/1 GB; Class D was not confirmed. The planned upload/read-back uses Native API Class A/B/C operations only. Treat these figures as last-known, not a live guarantee; stop if billing/payment is required.
- Dropbox `/DevStudio-Backups` was last listed empty. Last recorded Dropbox Basic quota (2026-12-15) was about 1.9 GB free; do not repeat quota checks without a concrete reason. No encrypted bundle has been uploaded to Dropbox.
- Current state: source bundle verified locally; B2 upload intentionally blocked because the existing key has `deleteFiles` and the `source-transfer/` prefix, while the Worker requires `devstudio/source/` and exact list/read/write scope. The no-new-key instruction is honored; no bypass is permitted. Dropbox independent copy still pending. Preserve the local paired restore point until B2 and Dropbox copies are independently downloaded, hash-verified and restored to clean destinations.

The B2 GitHub preflight workflow is removed from the current change set. Do not create or store a new inventory key in GitHub. The inventory adapter remains design-only; GitHub does not receive any B2 source-vault credential.
