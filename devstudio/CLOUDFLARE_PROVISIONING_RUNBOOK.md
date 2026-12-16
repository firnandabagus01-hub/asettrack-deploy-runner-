## Current verified addendum — 2026-12-16 (reconciled)

This addendum and `CURRENT_PROJECT_STATUS.md` supersede older inventory and status statements below where they conflict. The 2026-12-14 API inventory and the later paragraphs explicitly labelled historical are not current account inventories.

- Live Worker hostname: `palapa-devstudio.firnanda-bagus01.workers.dev`. `/health` returns service label `palapa-devstudio-api` with status `locked`; browser root redirects to `/login`; login returns 200. The alternate `palapa-devstudio-api.firnanda-bagus01.workers.dev` hostname returned Cloudflare error 1042. Do not create a second Worker.
- Production `devstudio/worker/wrangler.toml` declares Worker name `palapa-devstudio`, D1 binding `DB` for `palapa-devstudio-meta`, AI binding with `AI_ENABLED=false`, and native `API_RATE_LIMITER`. Owner-reported D1 state is that `palapa-devstudio-meta` exists with migrations 0001–0010 applied; the current remote ledger has not been independently re-read. Current deployed revision and live binding health remain unverified.
- Historical inventory result of zero D1 databases on 2026-12-14 must not be treated as the current remote D1 ledger. Do not provision another D1 database. Do not apply candidate migrations 0011–0015 until the exact remote ledger, recoverable backup/rollback, Workers Free/no-billing, and separate approval are verified.
- Latest audited DevStudio workspace is branch `devstudio-integrated-features-20261216`, local HEAD `66f02cb` after documentation reconciliation; it is four commits ahead of its remote feature branch and diverges from `origin/main` (`4531231`). Reconcile before PR; do not push/merge/deploy.
- B2 `palapa-devstudio-vault` exists and harmless smoke/encrypted-object read-back evidence exists; current spending caps, Class D exposure, key scope and credential repair remain outstanding. Dropbox `/DevStudio-Backups` exists and is empty; quota is not exposed by the connector. Local paired backup `CURRENT-20261214` passes 163-file source comparison and local restore, but no verified paired source payload exists in B2/Dropbox.
- No Worker deployment, D1 provisioning/migration, B2/Dropbox source upload, billing activation, AI activation, Staging dispatch or production action occurred.

---
# DevStudio provisioning runbook — no-payment Cloudflare Worker, B2 storage, Dropbox backup

Status: dedicated DevStudio Worker is deployed and currently locked. The checked-in Wrangler config declares D1 and rate-limiter bindings. Owner reports D1 `palapa-devstudio-meta` exists with ledger 0001–0010; exact remote ledger and deployed revision are not freshly verified. B2 and Dropbox destinations exist. No current paired AsetTrack source payload has been uploaded.

## Account and integration
- Cloudflare SentinelX integration: `palapa-devstudio-cloudflare-20261215`
- Cloudflare account ID: stored only in the owner-controlled secret/configuration; intentionally omitted from this public repository.
- Never print, log, commit, or request API tokens.

## Historical Cloudflare inventory (2026-12-14) — superseded where noted above
- D1 API: read succeeded; 0 databases visible.
- Workers Scripts API: read succeeded; 2 scripts visible. Do not assume they are DevStudio resources; do not modify them.
- Pages API: read succeeded; 0 projects visible.
- R2 API: HTTP 403, error 10042. R2 excluded.
- Preflight created, changed, and deleted nothing.

## DevStudio resource names and verified status
- Dedicated Worker: `palapa-devstudio` — deployment exists (last verified record: 2026-12-14), health status `locked`; do not replace or deploy again until current revision, secret configuration, and no-payment status are checked.
- D1 database: `palapa-devstudio-meta` — owner-reported as existing; latest owner-reported ledger contains 0001–0010. Do not provision a duplicate. Re-read exact remote ledger before any migration.
- D1 migrations: `devstudio/schema/0001` through `0015` (current local repository state); CI validates the ordered SQLite-compatible chain, and the guarded provisioning workflow derives the expected migration names from the immutable checked-out schema and requires an exact match with the remote `d1_migrations` ledger. Future migrations are included automatically; no fixed count is assumed.
- Rate limiter: native Workers Rate Limiting binding `API_RATE_LIMITER`, namespace `20261216011601`, 60 calls per 60 seconds per key; no Durable Object or separately provisioned server.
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

## Selected no-payment authentication
- Use the dedicated Firebase project palapa-devstudio on Spark with Email/Password authentication.
- The PALAPA DevStudio login page accepts the existing owner username mapping and authenticates the already-provisioned Firebase identity; do not create a second identity or change its UID.
- The browser sends the Firebase ID token only to the same-origin Worker /session endpoint over HTTPS.
- The Worker validates Google's signed token claims and checks the caller's devstudio_users/{uid} Firestore allow-list document. Only active=true and a supported role are accepted.
- The Worker issues a short-lived HMAC-signed Secure/HttpOnly/SameSite=Lax session cookie. Dashboard /whoami and CSRF-protected /logout endpoints are implemented.
- Worker Static Assets must configure Worker-first routing for every UI path and SPA fallback. If assets can bypass the Worker, the design is rejected.
- Use the dedicated workers.dev hostname; do not create DNS changes or Cloudflare Access.
- Monitor the documented Workers Free daily request quota. Pause the service before quota exhaustion; never upgrade.
- Confirm the Cloudflare account can deploy a Worker and Static Assets without payment details. If not, stop; do not enable billing.

Official references:
- Firebase Authentication email/password: https://firebase.google.com/docs/auth/web/password-auth
- Firebase ID token verification: https://firebase.google.com/docs/auth/admin/verify-id-tokens
- Cloudflare Worker Static Assets: https://developers.cloudflare.com/workers/static-assets/
- Workers pricing/Free limits: https://developers.cloudflare.com/workers/platform/pricing/

## Implementation order
1. Verify the account dashboard shows Workers Free; Cloudflare documents this as the default plan and advertises no credit card required. Stop if the account asks for payment/billing activation.
2. Firebase email/password sign-in is proxied server-side through the Worker; the owner email is supplied only as the `DEVSTUDIO_OWNER_EMAIL` Worker secret. `AUTH_RATE_LIMITER` is a dedicated native binding capped at 10 requests/minute per IP/action. Firestore UID allow-list, HMAC session cookie, logout, CSRF, and strict same-origin handling remain in place and are covered by automated tests.
3. Worker-first routing for all static and API paths is configured in `wrangler.toml.example`; CI must verify the Worker bundle and tests. Confirm no unauthenticated request can fetch `index.html` or any asset.
4. Configure the owner-created GitHub OAuth App and secrets only after CI passes. Deploy only the dedicated Worker after the user explicitly approves; no Pages, Access, DNS, or existing Worker changes.
5. Confirm the Cloudflare dashboard shows Workers Free and does not request billing/payment. Then run `.github/workflows/devstudio-provision-d1.yml` on `main` only after a recoverable backup and live migration ledger have been independently reconciled. It requires three separate exact confirmations: `PROVISION_DEVSTUDIO_D1_FREE_ONLY`, `WORKERS_FREE_NO_BILLING_CONFIRMED`, and `D1_LEDGER_RECONCILED_BACKUP_VERIFIED`. The workflow preflights that the remote ledger is an exact prefix of the immutable schema before applying anything, then requires an exact post-apply name match. It creates/reuses only `palapa-devstudio-meta` and reports the non-secret database ID in the workflow summary. It never writes repository files directly; updating `wrangler.toml` requires a separate reviewed pull request. It does not deploy the Worker or enable the API.
6. The native `API_RATE_LIMITER` binding is configured in both Wrangler configs at 60 calls/60 seconds per key. It becomes active only on a separately approved Worker deployment. Cloudflare documents this binding as approximate per location, not a strict global counter.
7. Verify B2 spending controls, alerts, and key scope before any source or automated build data is stored.
8. Verify Dropbox plan and available space before uploading. `/DevStudio-Backups` already exists; do not recreate it.
9. Test a harmless sample archive: upload to B2, copy to Dropbox, download both, and verify SHA-256 before any source migration.

## Source and artifact policy
- D1 stores metadata only; never source code, credentials, APKs, user records, or Firestore exports.
- GitHub Actions artifacts are temporary CI outputs only.
- No PC source, backups, APKs, or production data are transferred during infrastructure setup.
- Source migration requires a separately verified independent local backup and explicit approval.

## Security and isolation
- No production DNS changes, routes, custom domains, Firebase changes, AsetTrack Worker changes, or production bucket changes.
- No GitHub secrets for B2 or signing until runner workflow review and a successful no-secret validation.
- Do not merge the foundation PR into `main` or deploy as part of this storage decision.

## Historical execution blockers snapshot — re-evaluate against the current addendum
- Historical 2026-12-14 integration inventory: zone inventory returned zero zones, Pages/D1 inventory showed no projects/databases, and Workers inventory showed two scripts. This is superseded for D1 existence by the owner-reported database/ledger above; do not treat it as current.
- Historical host-offline note is superseded: SentinelX host is currently connected for the documentation reconciliation session.
- The connected Cloudflare dashboard integration does not expose account-level D1 create/write operations. D1 provisioning is therefore exposed only through a guarded GitHub Actions workflow using the existing `DEVSTUDIO_CLOUDFLARE_API_TOKEN` and `DEVSTUDIO_CLOUDFLARE_ACCOUNT_ID` secrets. The token must have D1 Read and D1 Write permissions; if it does not, the workflow stops without creating a database. Do not paste tokens into chat.
- Rate limiting uses the native Workers binding and does not require a separate Durable Object namespace.
- The existing Firebase owner account and Worker SESSION_SECRET require owner-controlled configuration; never ask the user to paste secrets into chat.
- Firebase Auth/session middleware, automated tests, Worker-first Static Assets configuration, and the modern login/dashboard UI are present in the reviewed source. A live Worker is deployed but locked; authenticated owner acceptance and deployed source-commit identity remain unverified. Do not redeploy without the no-billing gate and separate approval.

## Tooling limitation
No DevStudio resources were created or deployed by this runbook. B2 connectivity test passed for a harmless test object only. Dropbox folder is present but empty, and actual Dropbox quota remains unverified. Never claim provisioning or a live website until independently verified.
