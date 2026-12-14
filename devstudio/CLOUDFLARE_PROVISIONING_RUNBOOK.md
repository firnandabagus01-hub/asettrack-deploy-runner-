# DevStudio provisioning runbook — Cloudflare compute, B2 storage, Dropbox backup

Status: read-only Cloudflare preflight completed; B2 and Dropbox destinations provisioned; Cloudflare Pages, Worker, and D1 resources remain unprovisioned.

## Account and integration
- Cloudflare SentinelX integration: `palapa-devstudio-cloudflare-20261215`
- Cloudflare account ID: `06b28e45713177090053640cf34f8219`
- Never print, log, commit, or request API tokens.

## Verified Cloudflare inventory (2026-12-14)
- D1 API: read succeeded; 0 databases visible.
- Workers Scripts API: read succeeded; 2 scripts visible. Do not assume they are DevStudio resources; do not modify them.
- Pages API: read succeeded; 0 projects visible.
- R2 API: HTTP 403, error 10042. R2 excluded.
- Preflight created, changed, and deleted nothing.

## DevStudio resource names and verified status
- Dedicated Worker: `palapa-devstudio-api`
- D1 database: `palapa-devstudio-meta`
- Pages project: `palapa-devstudio`
- B2 private bucket: `palapa-devstudio-vault` — exists, private; harmless upload/download/SHA-256 smoke test passed.
- Dropbox independent backup folder: `/DevStudio-Backups` — exists and is empty; quota not verified.

## Storage roles
- Backblaze B2 is the primary private object store for immutable source archives, manifests, and build artifacts.
- Dropbox is the secondary independent backup destination and manual recovery copy.
- Existing AsetTrack production B2 bucket/Worker and existing Dropbox `/AsetTrack-Backups` are strictly off-limits.
- B2: Backblaze's official help currently says first 10 GB is free and no billing method is required to start. Beyond free allowances may be billable. Review account spending caps/alerts and verify no payment method/billing requirement before any runner integration. Never add a payment method.
- Dropbox: `/DevStudio-Backups` already exists. Basic starts with 2 GB free, but actual plan and available space are unknown. Verify quota before uploading. Never start a trial or upgrade.

## Mandatory no-billing gate
1. Confirm exact account identity for each provider.
2. Confirm free quota, remaining capacity, and billing/spending controls.
3. If a payment method, billing activation, paid plan, or unbounded billable overage is required, STOP.
4. Check the exact proposed resource names do not already exist.
5. Use new, private, least-privilege resources only. Record resource IDs and checksum verification after successful setup.

## Implementation order
1. Verify Backblaze B2 spending controls, alerts, and key scope before any source or automated build data is stored. The private bucket already exists; do not recreate it.
2. Verify Dropbox plan and available space before uploading. `/DevStudio-Backups` already exists; do not recreate it.
3. Create isolated D1 database only after confirming no billing is required; apply `devstudio/schema/0001_devstudio_metadata.sql`.
4. Create the dedicated DevStudio Worker only; do not bind production resources.
5. Create a separate Pages project with no production domain or DNS changes.
6. Test a harmless sample archive: upload to B2, copy to Dropbox, download both, and verify SHA-256 before any source migration.

## Source and artifact policy
- D1 stores metadata only; never source code, credentials, APKs, user records, or Firestore exports.
- GitHub Actions artifacts are temporary CI outputs only.
- No PC source, backups, APKs, or production data are transferred during infrastructure setup.
- Source migration requires a separately verified independent local backup and explicit approval.

## Security and isolation
- No production DNS changes, routes, custom domains, Firebase changes, AsetTrack Worker changes, or production bucket changes.
- No GitHub secrets for B2 or signing until runner workflow review and a successful no-secret validation.
- Do not merge `devstudio-foundation` into `main` or deploy as part of this storage decision.

## Tooling limitation
Current connected Cloudflare actions do not expose account-scoped D1/Workers/Pages provisioning. B2 and Dropbox destinations have already been created; the harmless B2 connectivity test passed. Dropbox folder is present but empty, and actual Dropbox quota remains unverified. Use supported provider dashboards/APIs only after the no-billing gate passes. Never claim provisioning until independently verified.
