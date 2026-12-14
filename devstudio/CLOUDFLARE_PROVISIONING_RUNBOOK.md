# Cloudflare provisioning runbook — Palapa DevStudio

Status: read-only preflight completed; no DevStudio resource has been provisioned. This is a controlled checklist, not authorization to create billable resources.

## Account and integration
- SentinelX integration: `palapa-devstudio-cloudflare-20261215`
- Cloudflare account ID: `06b28e45713177090053640cf34f8219`
- Confirm the connected account is the intended Palapa account before every operation.
- The integration reports no DNS zones. A DNS zone is not required for account-scoped Workers, D1, or Pages.
- Never print, log, commit, or request the API token.

## Verified read-only inventory (2026-12-14)
The manual GitHub Actions run #3 completed its inventory:
- D1 databases: API read succeeded; 0 visible databases.
- Workers scripts: API read succeeded; 2 visible scripts. Do not assume they are DevStudio resources; do not modify them.
- Pages projects: API read succeeded; 0 visible projects.
- R2 buckets: API returned HTTP 403 with Cloudflare error code 10042. Treat R2 as unavailable; do not enable billing or add a payment method to unlock it.
- The preflight created, changed, and deleted nothing.

## Isolated resource names (proposed only)
- Worker: `palapa-devstudio-api`
- D1 database: `palapa-devstudio-meta`
- Pages project: `palapa-devstudio`
- R2: not part of the current plan.

## Mandatory no-billing gate
1. Confirm account ID and account name using an account-scoped API read.
2. Check plan eligibility and whether the specific operation requires billing activation or a payment method.
3. If billing activation, payment method, or a paid plan is required, STOP. Do not create the resource.
4. Check for existing resources with the exact DevStudio names. Never overwrite or delete an existing resource.
5. Record resource name, ID, creation time, and free-tier/quota constraints only after successful creation.

## Revised implementation order
1. Choose a private source-vault provider that meets the user's free/no-billing requirement. Cloudflare R2 is excluded until availability changes without billing.
2. Create the isolated D1 metadata database only after confirming no billing is required. Apply `devstudio/schema/0001_devstudio_metadata.sql`.
3. Create a dedicated Worker named `palapa-devstudio-api`; deploy only the health-only scaffold. Do not bind production resources.
4. Create a separate Pages project named `palapa-devstudio`; deploy the placeholder only, without a production domain or DNS changes.
5. Verify every created resource with read-only calls and record its identifier.

## Source and artifact storage policy
- D1 stores metadata only; never source code, credentials, APKs, user records, or Firestore exports.
- GitHub Actions artifacts are temporary CI outputs only; they are not the authoritative source vault or independent backup.
- Do not upload PC source, backups, APKs, or production data during infrastructure setup.
- A candidate alternative vault must be private, support integrity checks (SHA-256), and have a documented free quota with no billing activation. Confirm the exact destination before uploading anything.

## Security and isolation
- No production DNS changes, routes, custom domains, Firebase changes, or AsetTrack Worker changes.
- No GitHub secrets for source access or signing until the runner workflow has been reviewed.
- Do not merge `devstudio-foundation` into `main` as part of this preflight.
- No source migration until the independent local backup is verified and the user separately approves the transfer.

## Tooling limitation
The currently connected Cloudflare actions expose DNS, zone security, Access, and ruleset operations, but not account-scoped D1/Workers/Pages provisioning. The saved integration alone therefore does not create resources. Use a supported Cloudflare dashboard/API path only after the no-billing gate passes. Do not claim resources are created until independently verified.
