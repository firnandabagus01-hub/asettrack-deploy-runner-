# Cloudflare provisioning runbook — Palapa DevStudio

Status: prepared, not executed. This document is a controlled checklist, not an authorization to create billable resources.

## Account and integration
- SentinelX integration: `palapa-devstudio-cloudflare-20261215`
- Confirm the connected account is the intended Palapa account before every operation.
- The integration currently reports no DNS zones. A DNS zone is not required for account-scoped Workers, D1, R2, or Pages resources.
- Never print, log, commit, or request the API token.

## Required isolated resources
Use new DevStudio-only names. Do not reuse or modify AsetTrack production resources:
- Worker: `palapa-devstudio-api`
- D1 database: `palapa-devstudio-meta`
- R2 bucket: `palapa-devstudio-vault`
- Pages project: `palapa-devstudio`

## Mandatory preflight before creating anything
1. Confirm account ID and account name using an account-scoped API read.
2. Read current plan, R2 availability, free-tier limits, and whether Cloudflare requires a payment method or billing activation.
3. If billing activation, payment method, or paid plan is required, STOP. Do not create the resource.
4. Check for existing resources with the exact DevStudio names. Never overwrite or delete an existing resource.
5. Record the resource name, region/location if applicable, creation time, and free-tier/quota constraints.

## Creation order
1. D1 metadata database. Apply `devstudio/schema/0001_devstudio_metadata.sql`.
2. Private R2 bucket. Keep public access disabled. Do not connect the existing AsetTrack photo bucket.
3. Worker API. Deploy only the health-only scaffold in `devstudio/worker/src/index.js`; no operational endpoints or secrets.
4. Pages project. Deploy the placeholder in `devstudio/pages/index.html`; do not connect a production domain.
5. Verify each resource with read-only API calls and record its identifier.

## Security and isolation
- D1 stores metadata only; no source code, credentials, APKs, user records, or Firestore exports.
- R2 is private. Source archives and build outputs are not uploaded until the source-transfer phase is separately approved.
- No production DNS changes, routes, custom domains, Firebase changes, or AsetTrack Worker changes.
- No GitHub secrets until the runner workflow has been reviewed.
- Do not merge `devstudio-foundation` into `main` as part of provisioning.

## Current blocker
The available SentinelX Cloudflare actions currently expose DNS, zone security, Access, and ruleset operations, but not account-scoped R2/D1/Workers/Pages provisioning. The saved integration alone therefore does not authorize or enable resource creation through those actions. Use a supported Cloudflare account API provisioning path or dashboard. Do not claim resources are created until independently verified.
