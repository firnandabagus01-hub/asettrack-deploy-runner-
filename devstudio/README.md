# Palapa DevStudio — Infrastructure Foundation

This branch prepares an automation-only runner boundary for Palapa DevStudio.
It deliberately contains no Android or website application source.

## Separation of responsibilities
- DevStudio UI/API: dedicated Cloudflare Worker with authenticated Static Assets; not deployed yet.
- Identity: GitHub OAuth with a server-side numeric account-ID allow-list; no Cloudflare Zero Trust Access.
- Hosting plan: Cloudflare Workers Free, documented as the default and advertised with no credit card required; actual account status must still be checked before deployment.
- Metadata: isolated Cloudflare D1, pending explicit free/no-billing provisioning.
- Primary private object storage: private Backblaze B2 bucket `palapa-devstudio-vault` exists; harmless upload/download/SHA-256 smoke test passed. Spending-control review is still required before real source data is stored.
- Independent backup copy: Dropbox folder `/DevStudio-Backups` exists and is empty; actual free quota is not verified.
- Build runner: this public repository, GitHub-hosted runners only.
- CI artifacts: temporary test outputs only, never authoritative source vault or long-term backup.
- Staging and production: separate; production remains untouched.

## Security invariants
- Never commit application source, source archives, user data, Firebase exports, credentials, signing keys, APKs, or production backups here.
- No arbitrary shell commands supplied by a client.
- A future runner accepts only an immutable revision ID and fixed build target.
- Verify SHA-256 manifest before building and after backup/restore.
- Secrets only after workflow review and successful no-secret validation.
- No pull_request_target, no fork secrets, no self-hosted runners.
- No production deployment from this foundation branch.
- No billing/payment method may be enabled. Stop if a provider requires it.
- Never reuse AsetTrack production Worker, B2 bucket, Dropbox backup folder, Firebase project, or production data.

## Verified Cloudflare read-only preflight (2026-12-14)
- D1 API readable; 0 databases visible.
- Workers Scripts API readable; 2 scripts visible; none changed.
- Pages API readable; 0 projects visible.
- R2 API returned HTTP 403, error 10042; R2 excluded.
- Preflight created, changed, and deleted nothing.

## Storage decision
- B2 private bucket `palapa-devstudio-vault` exists; only a harmless test object has been used and its upload/download checksum test passed. Review spending caps, alerts, and billing controls before storing source or enabling automation.
- Dropbox `/DevStudio-Backups` exists but is empty. Actual plan and remaining quota are unknown; verify before uploading.
- Existing production B2 and Dropbox `/AsetTrack-Backups` remain off-limits.
- See `devstudio/STORAGE_DECISION.md`, `devstudio/BACKUP_RESTORE_RUNBOOK.md`, `devstudio/SECURITY_AND_ACCESS_MODEL.md`, `devstudio/BUILD_CENTER_POLICY.md`, and `devstudio/CLOUDFLARE_PROVISIONING_RUNBOOK.md`.

## Current setup status
- [x] Public automation repository identified.
- [x] Isolated foundation branch created.
- [x] Manual no-secret preflight workflow added.
- [x] Cloudflare inventory completed.
- [x] B2 primary + Dropbox secondary storage architecture documented.
- [x] Create separate private B2 bucket and pass harmless connectivity smoke test.
- [ ] Verify B2 spending controls before source use.
- [x] Create separate Dropbox folder `/DevStudio-Backups`.
- [ ] Verify Dropbox plan/free quota before source upload.
- [x] Document no-payment GitHub OAuth alternative to Cloudflare Access.
- [x] Implement GitHub OAuth/session middleware and security tests in the review branch; CI validation pending.
- [x] Configure Worker-first routing for every Static Asset and API path in the example Worker config.
- [ ] Confirm Cloudflare Workers Free is active and no payment/billing activation is requested before deployment.
- [ ] Create isolated D1/Worker only after no-billing gates pass and authentication tests pass.
- [ ] Private source migration from PC verified against independent backup.
- [ ] Android and website build/test workflows added.
- [ ] Staging validated.
- [ ] Production cutover explicitly approved.

Existing production workflows and live AsetTrack services remain authoritative. This branch does not deploy, modify, or access production source or data.

## Code Studio, Build Center, and AI

The responsive dashboard includes dedicated project, Build Center, Code Studio, AI Assistant, Backup & Restore, Security, and Activity Log areas. These remain preparation-only UI surfaces; they are not connected to source files, a code editor runtime, a build runner, or an AI model yet. No public UI is deployed. See the operating boundaries in:
- `devstudio/CODE_STUDIO_BUILD_CENTER_POLICY.md`
- `devstudio/AI_ASSISTANT_POLICY.md`
- `devstudio/ACCESS_DEPLOYMENT_GATE.md`

No paid AI provider or billing is permitted. Code generation must produce reviewable patches and never apply directly to authoritative source. Build targets are fixed and compatibility checks must block invalid releases.
