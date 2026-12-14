# DevStudio UI publication and Access gate

Do not deploy the static Pages UI until every check below passes.

## Non-negotiable cost and payment gate
- DevStudio must remain on a verified $0 path: no billing activation, payment method, paid trial, paid add-on, or usage-based charge exposure.
- Cloudflare's official Zero Trust onboarding guide currently instructs users to enter payment details even when selecting the Zero Trust Free plan: https://developers.cloudflare.com/learning-paths/clientless-access/initial-setup/create-zero-trust-org/
- Therefore, do not create/activate a Zero Trust organization or Access application under the current no-payment-method requirement unless the Cloudflare dashboard explicitly offers a complete Free onboarding path without payment details and the user has approved proceeding.
- A $0 advertised plan is not sufficient proof that the onboarding path requires no payment method.
- If payment details are required, stop. Do not enter a card, activate billing, start a trial, or switch plans. Keep Pages unpublished.

## Before Pages exists
- Confirm Cloudflare account entitlement and the entire configuration path remain $0 with no billing activation, payment method, paid trial, or paid add-on.
- Create a Cloudflare Access application for the exact Pages hostname only after the payment gate above is satisfied.
- Add a deny-by-default policy that permits only the explicitly approved user identities.
- Protect the production `*.pages.dev` hostname separately from preview deployments; verify preview and production hostnames independently.
- Keep the Pages project unpublished until the Access application is active.

## Worker authentication configuration
Configure only dedicated DevStudio Worker values:
- `ACCESS_TEAM_DOMAIN`: exact Cloudflare Access team issuer origin, for example `https://<team-name>.cloudflareaccess.com`.
- `ACCESS_AUD`: audience tag from the DevStudio Access application.
- `DEVSTUDIO_ALLOWED_EMAILS`: comma-separated, exact email allow-list (Cloudflare Access is responsible for identity verification). Keep this server-side; never place it in the Pages bundle.

The Worker must reject requests when any value is missing, invalid, expired, not yet valid, signed by an unknown key, issued by another team, intended for another audience, or not in the email allow-list.

## Required verification before sharing a URL
1. Open the Pages hostname in a clean signed-out browser session: it must redirect to Access or deny access.
2. Repeat for the preview hostname and API hostname.
3. Sign in as an allow-listed identity: UI should load and authenticated `GET /whoami` should return the same verified email.
4. Sign in as a non-allow-listed identity: deny access.
5. Call `GET /whoami` without the Access assertion: expect HTTP 401.
6. Call an unimplemented operational route with a valid assertion: expect HTTP 403.
7. Confirm no production AsetTrack Worker, Firebase project, B2 bucket, Dropbox backup, DNS zone, or credentials are referenced.
8. Confirm no billing/payment method was enabled.

## Current state
- UI and Worker source are prepared in the review branch.
- Cloudflare Pages project and Access applications do not yet exist.
- No DevStudio public URL is live.
- No deployment or production change has been made.
- Publication is blocked until a genuinely no-payment-method Access setup is verified; do not bypass this gate by publishing an unprotected Pages hostname.
