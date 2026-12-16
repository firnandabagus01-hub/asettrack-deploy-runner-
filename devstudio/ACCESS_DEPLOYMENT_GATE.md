## Current verified addendum — 2026-12-16

This addendum supersedes conflicting statements in the historical sections below.

- The dedicated Worker is reachable at `https://palapa-devstudio.firnanda-bagus01.workers.dev`; its health endpoint reports `status: locked`. Browser navigation to `/` redirects to `/login`, `/login` responds 200, and anonymous `/whoami` plus `/api/v1/security/status` return 401. A fresh authenticated sign-in, session issuance, authenticated dashboard and logout/CSRF acceptance have not been completed in this audit.
- The production Wrangler config declares D1 binding `DB` and native `API_RATE_LIMITER`. This supersedes the historical statement that D1 is deferred/unbound in config. Remote D1 existence and applied migration ledger remain unverified; do not run provisioning or migrations until account Free/no-billing status, backup/rollback, and exact ledger are confirmed.
- The checked-in production Worker name is `palapa-devstudio`; the example still says `palapa-devstudio-api`. The latter hostname is not a verified second Worker. Do not create or deploy another Worker to resolve the mismatch.
- `login.html` currently embeds the owner email mapping in browser JavaScript. It is not a password/token, but exposes the account identifier. Move this mapping server-side in a separately tested patch before broader public exposure; preserve the existing Firebase UID and account recovery behavior.
- DevStudio Worker unit suite passed 203/203 locally on the refreshed workspace; PR validation runs #49729060674, #49730279944 and #49730478723 completed successfully. CI success is not deployment approval.
- Cloudflare Workers Free/no-payment status, deployed revision, secret presence (without reading values), remote D1 ledger, B2 spending/key controls, Dropbox quota and authenticated login remain owner-side verification items.
- AI remains disabled. No deployment, D1 migration, source transfer, storage upload, billing change or AsetTrack production change is authorized by this addendum.

---
# DevStudio publication and no-payment authentication gate

## Decision
Use the dedicated Firebase Authentication email/password identity plus Firestore allow-list, with a dedicated Cloudflare Worker Free as the protected UI/API gateway. The login page accepts the PALAPA username and maps it to the already-provisioned DevStudio owner identity. Do not switch providers or recreate the owner identity as part of the UI redesign.

## No-payment rules
- Firebase project must remain on Spark. Never link Cloud Billing or upgrade to Blaze.
- Do not enable Identity Platform, phone authentication, paid extensions, paid add-ons, paid AI, or trials.
- Cloudflare must remain on Workers Free. If the account asks for a payment method or billing activation, stop.
- No payment method, billing activation, or paid trial is authorized.
- DevStudio uses only its separate Firebase project palapa-devstudio; never reuse AsetTrack production project palapa-toserba.
- D1 is deferred; initial login/session does not require D1.

## Authentication flow
1. User enters the PALAPA DevStudio username and password on the private login page.
2. Firebase Authentication email/password sign-in returns a Firebase ID token after the configured email-verification check.
3. Browser sends the ID token by HTTPS POST to same-origin Worker /session.
4. Worker verifies the RS256 signature using Google's public Secure Token JWKs and validates issuer, audience, subject, expiry, issue time, auth time, and verified email.
5. Worker reads devstudio_users/{uid} using the same Firebase ID token. The Firestore allow-list requires active=true, a permitted role, and optional email match. Missing/inactive/invalid-role records are denied.
6. Worker mints a 15-minute HMAC session cookie with Secure, HttpOnly, and SameSite=Lax attributes. Firebase ID token is not retained in the browser session.
7. Dashboard requests /whoami to verify the session and retrieve the minimum account/role/CSRF metadata. Logout sends the CSRF token to same-origin /logout.
8. Worker-first Static Assets routing protects every dashboard page, CSS, JS, and API path. Anonymous visitors may retrieve only the login page.

## Required owner-controlled setup
- Dedicated Firebase project palapa-devstudio remains on Spark.
- Email/Password provider is enabled for the existing owner account.
- The existing owner Firebase UID has a Firestore devstudio_users/{uid} document with active=true and role=admin.
- The Worker has the public Firebase Web App identifiers and SESSION_SECRET configured as a Worker secret. Never read, print, or commit SESSION_SECRET.
- Do not create a replacement Firebase identity or change the owner UID while redesigning the UI.

## Required security verification before sharing the URL
1. Anonymous requests to root, every static asset, SPA fallback, and API paths cannot retrieve private content.
2. Login succeeds only for the existing active allow-listed UID.
3. A valid Firebase login without an active Firestore allow-list entry is denied.
4. Inactive records, invalid roles, unverified email, malformed/tampered/expired ID tokens, and invalid sessions are denied.
5. Client-side Firestore writes and unrelated reads remain denied.
6. Logout clears the session; CSRF and cross-origin session/logout attempts are denied.
7. Firebase ID tokens and session secrets never appear in browser storage, logs, repository, or build artifacts.
8. Operational routes remain forbidden until individually implemented and tested.
9. No AsetTrack production Firebase, Worker, B2, Dropbox, DNS, or credentials are referenced.
10. Cloudflare dashboard confirms Workers Free and no payment/billing prompt before deployment.

## Current state
- [x] Dedicated Firebase project palapa-devstudio is recorded as provisioned on Spark.
- [x] Firebase email/password login, owner allow-list, and server-side token/session verification are implemented.
- [x] Worker-first static asset gate and deny-by-default operational routes are implemented.
- [x] Synthetic tests cover session signatures, expiry boundaries, duplicate cookies, CSRF, cross-origin denial, and allow-list decisions.
- [x] PR #66 modernized the private login and dashboard UI and merged to main as e9aff806bca82d01cffe0ca9146a308838839e05. CI run #49493801476 passed.
- [ ] Confirm Workers Free/no-payment status and verify current deployment configuration/secret presence without revealing secret values.
- [ ] Deploy the new UI only after the no-billing gate and separate explicit deployment authorization.
- [ ] Test actual owner login against the deployed Worker after deployment.
- [ ] Build Center, Code Studio, AI, backup, and audit backends remain locked and are not represented as operational.
- [ ] No billing/payment setup or AsetTrack production change is authorized.
