# GitHub Actions secrets setup — Palapa DevStudio

This guide configures the read-only Cloudflare preflight workflow. It does not create Cloudflare resources.

## Important
- Never paste the Cloudflare API token into chat, issues, commits, workflow files, or logs.
- Use only the dedicated Cloudflare token named `Palapa DevStudio SentinelX`.
- Do not reuse the AsetTrack production Worker token.
- Do not add secrets to the default `main` branch as part of this setup. The workflow is currently on `devstudio-foundation`.
- The GitHub connector cannot write Actions secrets. Add them through GitHub's web UI.

## Add repository secrets
1. Open the repository: https://github.com/firnandabagus01-hub/asettrack-deploy-runner-
2. Open Settings → Secrets and variables → Actions.
3. Under Repository secrets, choose New repository secret.
4. Add `DEVSTUDIO_CLOUDFLARE_API_TOKEN`. Paste the token directly from your password manager or secure source into GitHub's masked secret field. Save.
5. Add `DEVSTUDIO_CLOUDFLARE_ACCOUNT_ID`. Use the Cloudflare account ID verified in the Cloudflare dashboard. Save.
6. Confirm that both secret names appear in the list. GitHub does not reveal their values after saving.

## Run the preflight
1. Open Actions → DevStudio Cloudflare Read-only Preflight.
2. Select Run workflow.
3. Select branch `devstudio-foundation`.
4. Run the workflow.
5. Review only the status/count output. The workflow suppresses API response bodies and never prints the token.

## Expected result
The job reports whether D1 databases, R2 buckets, Workers scripts, and Pages projects can be listed for the account. A zero count is valid and means no matching resources are currently visible.

## Failure handling
- Missing secret: add the exact secret name; do not expose the value.
- HTTP 401/403: stop and review token expiry, account scope, and permissions in Cloudflare. Do not broaden to all accounts or grant Account Settings Edit.
- Billing/payment prompt: stop. Do not activate billing or add a payment method.
- Any unexpected output containing sensitive data: stop, do not share the log, and rotate the token through Cloudflare's dashboard if exposure is suspected.

## After a successful read-only preflight
Do not create resources automatically. First verify free-tier availability and that Cloudflare does not require billing/payment details. Resource creation is a separate approved step.
