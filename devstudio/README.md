# Palapa DevStudio — Infrastructure Foundation

This branch prepares the automation-only runner boundary for Palapa DevStudio.
It deliberately contains no Android or website application source.

## Separation of responsibilities

- DevStudio UI/API: separate cloud application; never embedded into the live AsetTrack website.
- Metadata: isolated Cloudflare D1 database, pending explicit free/no-billing provisioning.
- API: isolated Cloudflare Worker, pending a dedicated resource; existing Workers are inventory only.
- Source vault: storage provider is deliberately unselected because Cloudflare R2 is unavailable to this account without further entitlement/billing steps.
- Build runner: this public repository, GitHub-hosted runners only.
- CI artifacts: GitHub Actions artifacts may be used only as temporary test outputs, never as the authoritative source vault or long-term backup.
- Staging and production: separate environments; production remains untouched.

## Security invariants

- Never commit application source, source archives, user data, Firebase exports,
  credentials, signing keys, APKs, or production backups here.
- No arbitrary shell commands supplied by a client.
- A future runner may accept only an immutable revision ID and a fixed build target.
- It must verify a SHA-256 manifest before building.
- Secrets are added only after workflow review and a successful no-secret validation.
- No pull_request_target, no fork secrets, no self-hosted runners.
- No production deployment from this foundation branch.
- No billing or payment method may be enabled. Stop if a provider requires it.
- Never reuse the existing AsetTrack production Worker, B2 bucket, Firebase project, or production data.

## Cloudflare read-only preflight (2026-12-14)

The manual read-only preflight completed successfully at run #3. The detailed job log confirms:
- D1 API: readable; 0 databases visible.
- Workers Scripts API: readable; 2 scripts visible. Their identities were not used or changed.
- Pages API: readable; 0 projects visible.
- R2 API: HTTP 403, Cloudflare error code 10042. R2 is treated as unavailable.
- No resource was created, changed, or deleted by the preflight.

A successful workflow means the inventory completed, not that every service is provisioned.

## Current setup status

- [x] Public automation repository identified.
- [x] Isolated foundation branch created.
- [x] Manual, no-secret runner preflight workflow added.
- [x] Cloudflare account-scoped API inventory completed.
- [x] D1, Workers, Pages API access confirmed; R2 unavailable.
- [ ] Select and verify a private source-vault provider that stays free and requires no billing.
- [ ] Verify exact free/no-payment eligibility before creating any resource.
- [ ] Create isolated DevStudio metadata database only after the no-billing gate passes.
- [ ] Create/deploy a dedicated DevStudio Worker only after resource identity and isolation checks.
- [ ] Create a separate Pages project; no production domain or DNS.
- [ ] Private source migration from the PC verified against an independent backup.
- [ ] Android and website build/test workflows added.
- [ ] Staging validated.
- [ ] Production cutover explicitly approved.

## Current AsetTrack safeguards

Existing production deployment workflows and the live AsetTrack service remain authoritative.
This branch does not deploy, modify, or access production source or data.
