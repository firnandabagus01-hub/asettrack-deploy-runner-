# DevStudio publication and no-payment authentication gate

## Decision
Use Firebase Authentication (GitHub provider) + Firestore allow-list, with a dedicated Cloudflare Worker Free as the protected UI/API gateway. Do not use Cloudflare Zero Trust Access because its onboarding asks for payment details even when Free is selected.

## No-payment rules
- Firebase project must remain on Spark. Never link Cloud Billing or upgrade to Blaze.
- Do not enable Identity Platform, phone authentication, paid extensions, paid add-ons, or paid AI.
- Cloudflare must remain on Workers Free. If the account asks for a payment method or billing activation, stop; do not proceed.
- Do not create D1 or provision any other paid resource for the initial authentication foundation.
- Firebase Authentication and Firestore must be created in a separate project named `palapa-devstudio`; never reuse `palapa-toserba`.
- No payment method, billing activation, or paid trial is authorized.

## Authentication flow
1. Browser login page uses Firebase Web SDK and GitHub provider.
2. Firebase returns a signed ID token to the browser.
3. Browser sends the ID token by HTTPS POST to the same-origin Worker `/session` endpoint.
4. Worker verifies the RS256 signature using Google's public Secure Token JWKs and validates issuer, audience, subject, expiry, issue time, auth time, and verified email.
5. Worker requests the caller's `devstudio_users/{uid}` document from Firestore using the same Firebase ID token. Firestore Rules allow only owner-read and deny client writes. Missing/inactive/invalid-role records are denied.
6. Worker mints a 15-minute HMAC session cookie. It does not retain the Firebase ID token.
7. Every static asset and API request passes through Worker-first routing. Anonymous access is limited to the login page. Unimplemented operational routes return 403.

## Required Firebase setup (owner-controlled, not performed by this PR)
1. Create a new Firebase project `palapa-devstudio`; select Spark and do not attach billing.
2. Enable Authentication > Sign-in method > GitHub. Configure a GitHub OAuth App with the exact callback URI Firebase displays; enter the OAuth client ID and secret in Firebase Console only.
3. Create Cloud Firestore in the same project.
4. Publish `devstudio/firestore.rules`.
5. Register the owner in Firebase Authentication using GitHub, then create `devstudio_users/{UID}` manually in Firestore Console:
   - `active`: boolean `true`
   - `role`: string `admin`
   - `email`: string equal to the verified Firebase account email
6. Add a Firebase Web App and copy its public API key, auth domain, project ID, and app ID to the dedicated Worker config. These values are public identifiers.
7. Set `SESSION_SECRET` as a Worker secret (at least 32 random characters). Do not create or upload a service-account private key.

## Required security verification before sharing a URL
1. Anonymous requests to root, every static asset, SPA fallback, and API paths cannot retrieve private content.
2. Login works only for an active allow-listed UID.
3. A valid GitHub login without a Firestore access document is denied.
4. Inactive records, invalid roles, unverified emails, malformed/tampered/expired ID tokens, and invalid sessions are denied.
5. Client-side Firestore create/update/delete/list is denied; a user can read only their own allow-list document.
6. Logout clears the session; CSRF and cross-origin session/logout attempts are denied.
7. Firebase ID tokens and session secrets never appear in browser storage, logs, repository, or build artifacts.
8. All operational routes remain forbidden until independently implemented and tested.
9. No AsetTrack production Firebase, Worker, B2, Dropbox, DNS, or credentials are referenced.
10. Cloudflare dashboard confirms Workers Free and no billing/payment method is requested.

## Current state
- Separate Firebase project palapa-devstudio is recorded as provisioned on Spark, GitHub Authentication enabled, Firestore rules published, and owner allow-list document created. Automated Worker tests cover signed token verification, allow-list checks, and session controls; PR #49 adds further negative-path coverage pending validation.
- A dedicated Cloudflare Worker deployment is recorded as active (2026-12-14); its `/health` response is intentionally generic and always reports `status: locked`, so it is not a readiness check. The deployment workflow must verify `/login` returns 200, anonymous `/` redirects to `/login`, and unauthenticated `/whoami` returns 401. Do not publish or share the URL as an operational console until the owner dashboard confirms Workers Free/no-payment, `SESSION_SECRET` is configured, and the GitHub OAuth + active allow-list login flow is tested.
- No billing/payment setup, AsetTrack production change, or source migration has occurred.
- PR remains draft and must not be merged or deployed without explicit approval.
