# DevStudio private storage decision

Status: no provider selected and no source uploaded.

## Requirements
- Private by default; no public bucket or anonymous download.
- Free plan/quota is sufficient for the expected workflow.
- No billing activation, payment method, paid plan, or surprise charge.
- Supports immutable revision objects and SHA-256 verification.
- Supports short-lived, narrowly scoped access for public GitHub-hosted runners.
- Separate from all AsetTrack production storage and data.

## Current findings
- Cloudflare R2 is unavailable in the connected account's read-only preflight (HTTP 403, error 10042). Do not unlock it by enabling billing.
- The existing production storage Worker uses Backblaze B2 for AsetTrack production; its bucket is not a DevStudio vault and must not be reused.
- GitHub Actions artifacts are suitable only for temporary CI outputs, not authoritative source storage or independent backups.
- Dropbox may be evaluated as a separate private vault, but quota, API access, runner access pattern, and no-billing eligibility must be verified before use.

## Decision gate
Do not create a vault or transfer PC source until the user has confirmed the exact destination and filename/path, the provider's free/no-billing terms are verified, and the independent local backup is verified.
