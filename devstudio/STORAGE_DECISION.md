# DevStudio storage decision: Backblaze B2 + Dropbox

Status: storage destinations provisioned; no project source or backup payload uploaded.

## Selected roles

### Primary object storage — Backblaze B2
- Private bucket `palapa-devstudio-vault` exists in `us-west-004`; bucket ID is recorded in the provider account, not committed here.
- Use for immutable source revision archives, SHA-256 manifests, and build artifacts when the build pipeline is ready.
- This must be a NEW bucket, separate from the existing AsetTrack production B2 bucket and its production Worker.
- Backblaze's official help currently says the first 10 GB of B2 storage is free and no billing method is required to start exploring. Usage beyond free allowances can incur charges, so no production runner may use B2 until spending caps/alerts and the account's billing controls have been reviewed and verified. No payment method may be added without explicit authorization.
- Keep the bucket private; use dedicated least-privilege application keys. Never place B2 keys in public source or browser code.

### Secondary independent copy — Dropbox
- Connected Dropbox account is available to ChatGPT.
- Dropbox folder `/DevStudio-Backups` exists and is currently empty.
- Use for manually verified backup copies and selected release manifests, not as a public build artifact endpoint.
- Dropbox Basic starts with 2 GB free. Current plan and remaining free quota have not been verified. Do not upload until free space is checked; never upgrade or start a trial.
- Existing `/AsetTrack-Backups` folder is separate and must not be moved, renamed, modified, or used as the DevStudio destination.

## Operating rules
- B2 is the primary object-storage adapter; Dropbox is the secondary independent backup destination.
- A source revision is immutable and identified by SHA-256. A backup is not considered verified until the downloaded copy's checksum matches.
- Never store secrets, signing keys, user records, Firebase exports, or production database exports in either location.
- GitHub Actions artifacts remain temporary CI outputs only, not authoritative source storage or independent backup.
- Do not mirror automatically until storage quotas, B2 spending caps, API access, and restore verification are tested.

## Current blockers
- No Backblaze B2 provisioning/API connector is available in the current connected tools; no B2 bucket or application key has been created.
- Dropbox identity and destination folder are confirmed; actual plan/quota and remaining free space are still unknown.
- User PC source migration has not been approved or performed.

## Safety gate
No project source upload, billing activation, paid plan, payment method, or production resource change is authorized by this document. The separate B2 bucket and Dropbox folder already exist; do not recreate them. Verify no-billing controls and exact free quota before provisioning.
