# DevStudio storage decision — B2 primary, Dropbox independent copy

Last reconciled: 2026-12-16 (Asia/Jakarta)

## Decision and verified facts

- Primary private object-store destination: Backblaze B2 bucket `palapa-devstudio-vault` in `us-west-004`. The bucket exists; a harmless upload/download/SHA-256 smoke test and encrypted-object read-back evidence have been recorded.
- Independent secondary destination: Dropbox folder `/DevStudio-Backups`. The folder exists and was directly listed as empty during the latest audit.
- The paired local restore point `CURRENT-20261214` exists and its manifest matches 163 current in-scope source files (104 Android + 59 Website): zero missing, added, or changed files. It has been restored/tested locally. This is a verified local backup, not a verified B2+Dropbox dual copy.
- No paired Android/Website source archive has been uploaded to Dropbox. No current source archive upload to B2 is established by the harmless smoke test; do not mistake the test object or encrypted test read-back for the current paired source snapshot.

## Provider roles

### Backblaze B2
Use the existing private `palapa-devstudio-vault` bucket for immutable encrypted source snapshots, manifests, and later private build artifacts only after all gates pass. Do not create another bucket. Do not reuse the AsetTrack production B2 bucket or production Worker. The current bucket's existence and smoke test do not prove the current application-key scope, spending caps/alerts, Class D transaction exposure, or remaining free allowance.

### Dropbox
Use the existing `/DevStudio-Backups` folder only for an independently downloaded and checksum-verified backup copy. The folder is empty. Current plan and remaining free quota are not available from the connected integration and must be checked by the owner before upload. Do not recreate the folder, touch `/AsetTrack-Backups`, start a trial, or upgrade.

## Current blockers — do not bypass

1. B2 application credentials are being repaired separately. Do not inspect, overwrite, or replace the credential file while that repair is underway. After repair, verify key scope and bucket identity without exposing secret values.
2. Owner must verify B2 free allowance, spending caps/alerts, billing/payment controls, and Class D transaction exposure. If any step requires a payment method, billing activation, or paid tier, stop.
3. Owner must verify Dropbox Basic/free plan and available quota. If insufficient or payment is requested, stop.
4. Create a new paired snapshot only after the authoritative Website dirty tree has been preserved and both source identities/file manifests are frozen. Upload only after the provider gates pass.
5. Download each uploaded archive independently and compare exact SHA-256 and size; restore both into new empty directories. Do not overwrite authoritative source.

## Operating rules

- Decision: cloud-first source authority. B2 private vault is the intended primary source store for Android and Website revisions after verified migration; Dropbox is the independent backup target; DevStudio is the online workspace. The PC is needed for initial intake and emergency recovery only. Until migration/read-back/restore acceptance passes, local source remains the protected transition copy, not the permanent target architecture. GitHub is control-plane/automation only.
- Never store credentials, signing keys, user records, Firebase exports, or production database exports in B2, Dropbox, GitHub, or chat.
- GitHub Actions artifacts are temporary CI outputs only, not authoritative source storage or independent backup.
- A backup is verified only after provider read-back and checksum match; a second destination counts only after a separate successful download/hash/restore check.
- Keep the existing local `CURRENT-20261214` restore point intact. Do not replace the current verified pointer until a newer paired backup passes all checks.
- No source payload upload, billing activation, paid plan, payment method, or production resource change is authorized by this decision.

## Superseded statements

Any older paragraph in this repository claiming that the B2 bucket does not exist, that no B2 smoke test has occurred, or that `/DevStudio-Backups` must be created is historical and superseded by this decision. Conversely, bucket existence does not mean the source backup has been uploaded or that a dual-provider backup is complete.

## PC independence acceptance

The purpose of this decision is to retire routine dependence on local PC storage. After migration, B2 private source revisions and DevStudio online workspace must support browse/edit/review/build/restore from an Android device or any browser. PC is limited to initial source intake and emergency recovery. This target is not yet achieved; do not mark migration complete until independent backups, read-back/restore, authenticated online editing and PC-independent builds pass.

## Google Drive decision — not added to the source architecture

Do not add Google Drive as another source store or backup at this stage. The chosen design remains B2 as the private primary source/revision vault and Dropbox as the independent backup destination. Google Drive's free 15 GB is shared across Drive, Gmail and Google Photos, so it is not a dedicated 15 GB project allocation. Adding it now would create another credential, sync path, retention policy and restore target before the B2 workflow is proven. Reconsider only if B2's free allowance or access model proves insufficient and a separate free-tier, no-billing design is verified.

## B2 free-tier guardrail

Backblaze currently advertises the first 10 GB of B2 storage free, free egress up to 3x average monthly stored data, and free Class A/B/C transactions; Class D has a daily free allowance and then a charge. This does not mean unlimited free storage or a guaranteed zero-cost account. Before source upload, verify the account's actual plan, billing/payment state, bucket/key scope, caps/alerts and transaction exposure. If any payment method, billing activation, paid tier, or non-zero charge is required, stop. Do not treat B2 as an unconditional free service.
