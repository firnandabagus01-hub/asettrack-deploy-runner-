# Palapa DevStudio — Infrastructure Foundation

This branch prepares an automation-only runner boundary for Palapa DevStudio.
It deliberately contains no Android or website application source.

## Separation of responsibilities
- DevStudio UI/API: separate cloud application; never embedded into live AsetTrack.
- Metadata: isolated Cloudflare D1, pending explicit free/no-billing provisioning.
- API: dedicated Cloudflare Worker, pending resource creation; existing Workers are inventory only.
- Primary private object storage: a new Backblaze B2 bucket, `palapa-devstudio-vault`, pending account/billing-control verification.
- Independent backup copy: Dropbox folder `/DevStudio-Backups`, pending plan/quota verification.
- Build runner: this public repository, GitHub-hosted runners only.
- CI artifacts: temporary test outputs only, never authoritative source vault or long-term backup.
- Staging and production: separate; production remains untouched.

## Security invariants
- Never commit application source, source archives, user data, Firebase exports,
  credentials, signing keys, APKs, or production backups here.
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
- B2 is primary object storage; first 10 GB free and no billing method needed to start per Backblaze help. Verify account spending caps and no-billing conditions before using beyond free limits.
- Dropbox is the independent backup destination; Basic starts at 2 GB free. Verify actual account quota before use.
- Existing production B2 and Dropbox `/AsetTrack-Backups` remain off-limits.
- See `devstudio/STORAGE_DECISION.md`, `devstudio/BACKUP_RESTORE_RUNBOOK.md`, `devstudio/SECURITY_AND_ACCESS_MODEL.md`, `devstudio/BUILD_CENTER_POLICY.md`, and `devstudio/CLOUDFLARE_PROVISIONING_RUNBOOK.md`.

## Current setup status
- [x] Public automation repository identified.
- [x] Isolated foundation branch created.
- [x] Manual no-secret preflight workflow added.
- [x] Cloudflare inventory completed.
- [x] B2 primary + Dropbox secondary storage architecture documented.
- [x] Separate private B2 bucket `palapa-devstudio-vault` created; harmless upload/download/SHA-256 smoke test passed.
- [x] Dropbox folder `/DevStudio-Backups` created; actual remaining free quota still unverified.
- [x] Responsive PALAPA-branded UI preview and operational guardrail documents drafted on isolated branches.
- [ ] Confirm B2 spending caps and Class D transaction exposure before real source payloads.
- [ ] Confirm Dropbox free quota; perform independent upload/download/hash test.
- [ ] Create isolated D1, Worker, and Pages only after no-billing gates pass and provisioning access is available.
- [ ] Implement and test identity/access controls before enabling operational API routes.
- [ ] Private source migration from PC only after both independent backup copies verify.
- [ ] Add Android Group and website build/test workflows after source vault is ready.
- [ ] Staging validated.
- [ ] Production cutover explicitly approved.

Existing production workflows and live AsetTrack services remain authoritative. This branch does not deploy, modify, or access production source or data.
