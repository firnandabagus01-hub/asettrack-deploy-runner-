# DevStudio provisioning runbook — no-payment Cloudflare Worker, B2 storage, Dropbox backup

Status: a dedicated DevStudio Worker deployment is recorded as active but locked; current runtime readiness and Workers Free/no-payment status must be re-verified. B2 and Dropbox destinations exist. D1 remains unprovisioned.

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
- Dedicated Worker: `palapa-devstudio` — deployment exists (last verified record: 2026-12-14), health status `locked`; do not replace or deploy again until current revision, secret configuration, and no-payment status are checked.
- D1 database: `palapa-devstudio-meta` — planned, not created.
- Worker Static Assets bundle — configured in the deployment source; runtime access remains locked pending verified authentication readiness.
- Cloudflare Pages and Zero Trust Access — not part of the selected design.
- B2 private bucket: `palapa-devstudio-vault` — exists, private; harmless upload/download/SHA-256 smoke test passed.
- Dropbox independent backup folder: `/DevStudio-Backups` — exists and is empty; quota not verified.

## Storage roles
- Backblaze B2 is the primary private object store for immutable source archives, manifests, and build artifacts.
- Dropbox is the secondary independent backup destination and manual recovery copy.
- Existing AsetTrack production B2 bucket/Worker and existing Dropbox `/AsetTrack-Backups` are strictly off-limits.
- B2: first 10 GB free is documented, but overages may be billable. Review account spending caps/alerts and verify no payment method/billing requirement before any runner integration. Never add a payment method.
- Dropbox: Basic starts with 2 GB free, but actual plan and available space are unknown. Verify quota before uploading. Never start a trial or upgrade.

## Mandatory no-billing gate
1. Confirm exact account identity for each provider.
2. Confirm free quota, remaining capacity, and billing/spending controls.
3. If a payment method, billing activation, paid plan, or unbounded billable overage is required, STOP.
4. Check the exact proposed resource names do not already exist.
5. Use new, private, least-privilege resources only. Record resource IDs and checksum verification after successful setup.

## Why Cloudflare Zero Trust is excluded
Cloudflare's official onboarding guide says payment details are required even when choosing Zero Trust Free. That is incompatible with the no-payment-method requirement. Do not create a Zero Trust organization, Access application, or Pages deployment that relies on Access:
https://developers.cloudflare.com/learning-paths/cybersafe/account-creation/create-zero-trust-org/

This does not block Workers Free. Cloudflare's Workers product page advertises starting free with no credit card required, and its pricing documentation says users have access to Workers Free by default. The Free tier includes 100,000 Worker requests/day and 10 ms CPU time per invocation; stop/pause when limits are reached rather than upgrading:
https://www.cloudflare.com/products/workers/
https://developers.cloudflare.com/workers/platform/pricing/

Alternative-host review: Render's Free web services are explicitly not recommended for production applications and spin down after 15 minutes idle; Vercel Hobby is restricted to personal/non-commercial use. Neither is selected for this business/internal DevStudio use:
https://render.com/docs/free
https://vercel.com/docs/plans/hobby

## Selected no-payment authentication alternative
- Use a dedicated Worker with Static Assets and route every request through Worker-first authentication middleware.
- Authenticate using GitHub OAuth App web flow. Validate the returned account by calling GitHub `/user` and `/user/emails`; authorize only an exact server-side numeric GitHub account ID and require a primary verified email.
- Use short-lived HMAC-signed Secure/HttpOnly/SameSite=Lax session cookies; never expose or persist the GitHub access token in the browser.
- Worker Static Assets must configure Worker-first routing for every UI path and SPA fallback. If assets can bypass the Worker, the design is rejected.
- Use a dedicated `workers.dev` hostname unless a separately verified no-cost custom domain is already available. Do not create DNS changes.
- Monitor the documented Workers Free daily request quota. Every UI asset request will invoke the Worker because authentication must run first. Pause the service before quota exhaustion; never upgrade.
- Confirm the Cloudflare account can deploy a Worker and Static Assets without payment details. If not, stop and evaluate an alternate no-card hosting provider; do not enable billing.

Official references:
- GitHub OAuth web flow: https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps
- GitHub verified email API: https://docs.github.com/en/rest/users/emails
- Cloudflare Worker Static Assets: https://developers.cloudflare.com/workers/static-assets/
- Worker Static Assets billing: https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/
- Workers pricing/Free limits: https://developers.cloudflare.com/workers/platform/pricing/

## Implementation order
1. Verify the account dashboard shows Workers Free; Cloudflare documents this as the default plan and advertises no credit card required. Stop if the account asks for payment/billing activation.
2. GitHub OAuth callback, numeric account allow-list, primary verified email check, HMAC session cookie, logout, CSRF, and strict same-origin handling are now implemented in the review branch with positive and negative automated tests.
3. Worker-first routing for all static and API paths is configured in `wrangler.toml.example`; CI must verify the Worker bundle and tests. Confirm no unauthenticated request can fetch `index.html` or any asset.
4. Configure the owner-created GitHub OAuth App and secrets only after CI passes. Deploy only the dedicated Worker after the user explicitly approves; no Pages, Access, DNS, or existing Worker changes.
5. Create isolated D1 only after confirming no billing is required; apply `devstudio/schema/0001_devstudio_metadata.sql`.
6. Verify B2 spending controls, alerts, and key scope before any source or automated build data is stored.
7. Verify Dropbox plan and available space before uploading. `/DevStudio-Backups` already exists; do not recreate it.
8. Test a harmless sample archive: upload to B2, copy to Dropbox, download both, and verify SHA-256 before any source migration.

## Source and artifact policy
- D1 stores metadata only; never source code, credentials, APKs, user records, or Firestore exports.
- GitHub Actions artifacts are temporary CI outputs only.
- No PC source, backups, APKs, or production data are transferred during infrastructure setup.
- Source migration requires a separately verified independent local backup and explicit approval.

## Security and isolation
- No production DNS changes, routes, custom domains, Firebase changes, AsetTrack Worker changes, or production bucket changes.
- No GitHub secrets for B2 or signing until runner workflow review and a successful no-secret validation.
- Do not merge the foundation PR into `main` or deploy as part of this storage decision.

## Current execution blockers
- Cloudflare integration is saved, but zone inventory returns zero zones. Pages/D1 inventory showed no projects/databases and Workers inventory showed two scripts that must not be repurposed.
- The SentinelX Windows host `SPVLT2` is enrolled but currently offline. No operation can be run against an offline host.
- No supported connected action currently exposes Cloudflare Worker/D1 provisioning. Do not substitute production Workers or use an unrelated Cloudflare zone.
- GitHub OAuth app registration and secret configuration require owner-controlled setup; never ask the user to paste secrets into chat.
- GitHub OAuth/session middleware, automated tests, and Worker-first Static Assets configuration are now present in the review branch. They are not yet deployed; successful CI and owner-controlled OAuth configuration remain required.

## Tooling limitation
No DevStudio resources were created or deployed by this runbook. B2 connectivity test passed for a harmless test object only. Dropbox folder is present but empty, and actual Dropbox quota remains unverified. Never claim provisioning or a live website until independently verified.
