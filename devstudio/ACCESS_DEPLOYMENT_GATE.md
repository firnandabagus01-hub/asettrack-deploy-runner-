# DevStudio publication and no-payment authentication gate

Do not activate Cloudflare Zero Trust for this project. The current official Cloudflare onboarding instructions require payment details even when the Zero Trust Free plan is selected. This conflicts with the project's hard no-payment-method rule.

## Decision: replace Cloudflare Access with application-level GitHub OAuth

Use a dedicated Cloudflare Worker with Static Assets, with every request routed through Worker authentication before any HTML, JavaScript, CSS, image, or API response is served. Do not use a public Pages hostname as the private UI origin.

- Hosting: dedicated Worker `palapa-devstudio-api` with its own static asset bundle and a `workers.dev` hostname. Cloudflare documents Workers Free as the default plan and advertises Workers as available with no credit card required; still verify the actual account remains on Free before deployment.
- Identity provider: GitHub OAuth App; no paid identity provider and no Cloudflare Zero Trust organization.
- Authorization: server-side allow-list of numeric GitHub account IDs. Do not trust browser-supplied usernames, email addresses, roles, or IDs.
- Identity verification: exchange the one-time OAuth code server-side; call GitHub's authenticated `/user` and `/user/emails` endpoints; require the allow-listed numeric account ID and a primary verified email.
- Session: short-lived, HMAC-signed, HttpOnly, Secure, SameSite=Lax cookie. OAuth state must be unpredictable, tied to a short-lived HttpOnly cookie, and checked on callback. Never store GitHub access tokens in browser storage or return them to the browser.
- API: every API route repeats server-side session verification and route-specific authorization. Deny by default.
- Static UI: set Worker Static Assets to run the Worker first for every path (including SPA fallback) so assets are not served before authentication.

GitHub OAuth documentation:
- Web application flow: https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps
- Authenticated user's email addresses and verified/primary flags: https://docs.github.com/en/rest/users/emails

## Hard cost gate

- No payment method, billing activation, paid trial, paid add-on, or paid identity provider.
- Cloudflare Workers Free has a documented daily request allowance. Because every UI asset request will pass through the Worker for authentication, monitor Worker invocations and pause access before exceeding the verified free allowance. Do not upgrade if a limit is reached.
- Static asset requests are documented as free when served directly, but this design deliberately invokes the Worker first to enforce authentication. Do not assume those requests remain outside the Worker request quota.
- Cloudflare's Workers product page advertises free start with no credit card required, and Workers pricing says accounts have access to Workers Free by default. Verify the dashboard shows Workers Free and no payment/billing activation is being requested before provisioning.
- If Cloudflare requires payment details for the Worker account or the account is not eligible for the free tier, stop and evaluate a different no-card host before deployment. Do not enable billing to get around this gate.

Cloudflare references:
- Zero Trust onboarding payment requirement: https://developers.cloudflare.com/learning-paths/cybersafe/account-creation/create-zero-trust-org/
- Workers Free, no credit card required: https://www.cloudflare.com/products/workers/
- Workers Free default and quotas: https://developers.cloudflare.com/workers/platform/pricing/
- Workers Static Assets and Worker-first routing: https://developers.cloudflare.com/workers/static-assets/
- Workers Static Assets billing: https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/

## Required security verification before sharing a URL

1. Anonymous browser request to `/`, every asset path, SPA fallback, and every API path must not return private UI or data.
2. Valid allow-listed GitHub account can sign in and load the UI.
3. Non-allow-listed GitHub account is denied even if it has a verified email.
4. Missing, malformed, expired, tampered, or replayed OAuth state/session is denied.
5. Logout clears the session and subsequent requests are denied.
6. CSRF and cross-origin write attempts are denied.
7. GitHub OAuth token is never sent to the browser, logged, or persisted.
8. Every operational route remains 403 until its own authorization, input validation, rate limiting, and audit implementation is complete.
9. No AsetTrack production Worker, Firebase project, B2 bucket, Dropbox backup, DNS zone, or credentials are referenced.
10. No billing or payment method was enabled.

## Current state

- GitHub OAuth authorization-code flow, numeric account-ID allow-list, primary verified-email check, HMAC-signed session cookies, logout/CSRF checks, and Worker-first static asset routing are implemented in the review branch; automated validation is pending.
- Cloudflare Pages and Zero Trust Access are not required by this design and must not be provisioned for DevStudio.
- No DevStudio public URL is live; no deployment or production change has been made.
- The GitHub OAuth App, client secret, allowed numeric GitHub account ID, signed-session secret, and exact APP_ORIGIN are not yet configured as deployment secrets/vars.
- Do not publish until the implementation, tests, free-tier check, and anonymous/authorized security tests all pass.
