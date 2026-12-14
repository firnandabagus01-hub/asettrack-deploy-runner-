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

## Verified Cloudflare Free-plan constraints (checked 2026-12-15)
- Workers Free includes up to 100,000 Worker requests per day and 10 ms CPU time per invocation. Static asset requests are free and unlimited; Pages Functions are billed as Workers.
- D1 Workers Free includes 5 million rows read/day, 100,000 rows written/day, 5 GB total storage, and up to 10 databases per account.
- On D1 Free, exceeding daily row limits causes queries to fail until the daily reset. Reaching the storage limit blocks new data and schema changes until space is freed; the documented Free behavior is not an automatic upgrade to Paid.
- Provisioning gate: verify the account is on Workers Free before creating anything. Do not switch to Workers Paid, add a payment method, or activate billing. Keep usage below limits; if limits are reached, pause operations rather than upgrade.
- Use static Pages hosting first. Avoid Pages Functions except the minimum required Worker API, and monitor the daily Free quota.
- Official references: Cloudflare Workers pricing https://developers.cloudflare.com/workers/platform/pricing/ ; D1 pricing https://developers.cloudflare.com/d1/platform/pricing/ ; Pages Functions pricing https://developers.cloudflare.com/pages/functions/pricing/ .
## Cloudflare Access gate for Pages
- Cloudflare Access Free is currently listed at $0 for teams under 50 users. Confirm the account's actual entitlement and that no billing/payment method is requested before enabling it.
- Pages preview deployments are public by default. Enable the Pages preview Access policy before creating any preview deployment.
- The preview policy alone does NOT protect the production `*.pages.dev` hostname. Follow Cloudflare's documented steps to secure the production Pages hostname with a separate Access application: Pages > Settings > Enable access policy; in Zero Trust Access > Applications, configure the app's public hostname by removing the wildcard and saving; then re-enable the preview policy and confirm both policies exist.
- Before sharing any URL, test an unauthenticated browser session (must be denied or sent to Access login) and an authorized session (must load). Do not rely on the HTML `noindex` or CSP as authentication.
- No custom domain or DNS zone is required for the `pages.dev` hostname. Do not modify production DNS.
- Official references: Access pricing https://www.cloudflare.com/id-id/products/access/ ; Pages preview access https://developers.cloudflare.com/pages/configuration/preview-deployments/ ; securing the `pages.dev` hostname https://developers.cloudflare.com/pages/platform/known-issues/ .
## Implementation order
1. Verify Backblaze B2 spending controls, alerts, and key scope before any source or automated build data is stored. The private bucket already exists; do not recreate it.
2. Verify Dropbox plan and available space before uploading. `/DevStudio-Backups` already exists; do not recreate it.
3. Create isolated D1 database only after confirming no billing is required; apply `devstudio/schema/0001_devstudio_metadata.sql`.
4. Create the dedicated DevStudio Worker only; do not bind production resources.
5. Create a separate Pages project with no production domain or DNS changes; enable Access for preview deployments and the production `pages.dev` hostname before sharing or treating it as private.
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

## Current execution blocker (2026-12-15)
- Cloudflare integration is saved, but zone inventory returns zero zones. Pages/D1 inventory showed no projects/databases and Workers inventory showed two scripts that must not be repurposed.
- The SentinelX Windows host `SPVLT2` is enrolled but currently offline (last connected 2026-12-14 14:33 UTC). The host is required for the approved local execution path and access to local source/host-side setup. No operation can be run against an offline host.
- No supported connected action currently exposes Cloudflare Pages/Worker/D1 create operations directly. Do not substitute production Workers or use an unrelated Cloudflare zone.
- The repository now includes a CI dry-run check for the Worker bundle using pinned Wrangler. This validates code packaging only; it does not create Cloudflare resources or publish the site.

## Exact next execution sequence when the existing host is online
1. Reconnect the already-enrolled SentinelX host `SPVLT2`; verify agent status and available host capabilities. Do not create a paid VM or another runner.
2. Recheck Cloudflare account, plan, billing status, API permissions, and inventory. Confirm no payment method/billing activation is required for each resource.
3. If free provisioning is allowed, create only the dedicated names above: Pages `palapa-devstudio`, Worker `palapa-devstudio-api`, D1 `palapa-devstudio-meta`. Never modify either existing Worker or production zone.
4. Apply D1 migration and seed only non-sensitive project metadata.
5. Deploy Worker from this repository, configure private Access authentication, CORS, rate limits, and bindings. Keep all mutation endpoints disabled until auth tests pass.
6. Deploy the static dashboard to Pages and verify the HTTPS `pages.dev` URL from an external unauthenticated session and an authorized session. It must not expose private metadata.
7. Test UI-to-API authentication, health, metadata CRUD, audit append-only enforcement, unauthorized/expired token denial, rate limiting, and error handling.
8. Run a disposable B2 backup and independent Dropbox copy, download both, compare SHA-256, and verify restore into a clean temporary folder. Check B2 caps and Dropbox quota again before real payloads.
9. Only after the above passes, connect the editor and build queue to immutable test fixtures. Run website and Android Group compatibility tests. Do not upload real source until an independent local backup and restore test are verified.
10. Send the user the exact live URL only after all required checks pass. If any free-plan or security gate fails, leave the site private and report the specific blocker; do not create charges.

## Tooling limitation
Current connected Cloudflare actions do not expose account-scoped D1/Workers/Pages provisioning. The only enrolled SentinelX host is offline. B2 and Dropbox destinations have already been created; the harmless B2 connectivity test passed. Dropbox folder is present but empty, and actual Dropbox quota remains unverified. Never claim provisioning or a live website until independently verified.
