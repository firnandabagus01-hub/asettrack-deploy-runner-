# Palapa DevStudio — Infrastructure Foundation

This branch prepares the automation-only runner boundary for Palapa DevStudio.
It deliberately contains no Android or website application source.

## Separation of responsibilities

- DevStudio UI/API: separate cloud application; not part of the live AsetTrack website.
- Source vault: private object storage (not configured yet).
- Revision ledger: database metadata (not configured yet).
- Build runner: this public repository, GitHub-hosted runners only.
- Build outputs: private object storage (not configured yet).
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

## Current setup status

- [x] Public automation repository identified.
- [x] Isolated foundation branch created.
- [x] Manual, no-secret runner preflight workflow added.
- [ ] Cloudflare account access verified for Pages, Workers, R2 and D1.
- [ ] Free/no-payment eligibility verified before creating storage/database.
- [ ] Private source vault created.
- [ ] Revision metadata database created.
- [ ] DevStudio UI and API deployed separately.
- [ ] Private source migration from the PC verified.
- [ ] Android and website build/test workflows added.
- [ ] Staging validated.
- [ ] Production cutover explicitly approved.

## Current AsetTrack safeguards

Existing production deployment workflows and the live AsetTrack service remain authoritative.
This branch does not deploy, modify, or access production source or data.
