## Current verified addendum — 2026-12-16

This addendum supersedes conflicting statements in the historical sections below.

- The dedicated Worker is reachable at `https://palapa-devstudio.firnanda-bagus01.workers.dev`; `/health` reports `status: locked`, `/` redirects to `/login`, `/login` responds 200, and anonymous `/whoami` plus `/api/v1/security/status` return 401. Fresh authenticated sign-in, session issuance, dashboard access and logout/CSRF acceptance remain unverified.
- The owner confirmed Cloudflare Workers Free is Active. The Paid tier shown in the dashboard is only an upgrade offer; do not subscribe, add billing, or add a payment method.
- The owner confirmed D1 `palapa-devstudio-meta` exists and its ledger contains migrations `0001`-`0010`. Candidate migrations `0011`-`0013` are intentionally unapplied. Do not provision another database or run migrations without backup, rollback, a fresh no-billing check and separate explicit approval.
- The latest owner-observed Ready deployment version is `b81a7767`, but the deployment record does not identify its source commit. Do not claim it matches `main`, and do not redeploy merely to reconcile the identity. The checked-in Worker name is `palapa-devstudio`; the example name `palapa-devstudio-api` is not a verified second Worker.
- `login.html` has been refactored locally to remove the browser-visible owner email and Firebase Auth SDK. A new Worker-side owner-auth proxy handles sign-in, password reset, verification resend and email-change verification using the `DEVSTUDIO_OWNER_EMAIL` Worker secret and a dedicated `AUTH_RATE_LIMITER` (10 requests/minute per IP/action). The proxy preserves the existing Firebase UID and delegates ID-token verification plus Firestore allow-list checks to the existing session path. Local tests pass; this change is NOT deployed. The live Worker continues to run its previous login page until a separately reviewed deployment and secret setup are completed.
- Local DevStudio Worker tests passed 203/203 and `git diff --check` passed for the documentation-only change. Public-runner validation run #49733963972 completed successfully across workflow lint, Worker/website/emulator/browser checks, and Android Group release compile/unit/lint checks.
- Fresh authenticated owner login, deployed source identity, B2 spending/key controls, Dropbox quota and end-to-end backup/restore acceptance remain unverified. AI remains disabled.
- No Worker deployment, D1 migration, Firebase change, source upload, storage upload, billing action, or AsetTrack production change is authorized by this addendum.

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
- Historical design note: initial login/session does not require D1. The current Wrangler source declares D1 binding `DB`; remote D1 ledger and live binding health are tracked in [CURRENT_PROJECT_STATUS.md](./CURRENT_PROJECT_STATUS.md).

## Authentication flow
1. User enters the PALAPA DevStudio username and password on the private login page.
2. Browser sends the PALAPA username and password by HTTPS POST to same-origin Worker `/auth/login`; the email mapping remains only in the `DEVSTUDIO_OWNER_EMAIL` Worker secret.
3. Worker applies the dedicated authentication rate limiter and calls Firebase Identity Toolkit server-side. The Firebase ID token is never returned to the browser.
4. Worker checks the verified-email state, then passes the ID token into the existing session verifier.
5. Worker verifies the RS256 signature and claims, then reads `devstudio_users/{uid}` using the ID token. The Firestore allow-list requires active=true, a permitted role, and optional email match. Missing/inactive/invalid-role records are denied.
6. Worker mints a 15-minute HMAC session cookie with Secure, HttpOnly, and SameSite=Lax attributes.
7. Dashboard requests /whoami to verify the session and retrieve the minimum account/role/CSRF metadata. Logout sends the CSRF token to same-origin /logout.
8. Worker-first Static Assets routing protects every dashboard page, CSS, JS, and API path. Anonymous visitors may retrieve only the login page.

## Required owner-controlled setup
- Dedicated Firebase project palapa-devstudio remains on Spark.
- Email/Password provider is enabled for the existing owner account.
- The existing owner Firebase UID has a Firestore devstudio_users/{uid} document with active=true and role=admin.
- The Worker has the public Firebase Web App identifiers, `SESSION_SECRET`, and `DEVSTUDIO_OWNER_EMAIL` configured. The latter two are Worker secrets; never read, print, or commit their values.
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
- [x] Local owner-auth proxy removes the email mapping from the browser and covers login, password reset, verification resend, and change-email verification with a dedicated limiter.
- [ ] Set `DEVSTUDIO_OWNER_EMAIL` as a Worker secret and deploy the reviewed code before claiming the live login page is remediated.
- [x] Worker-first static asset gate and deny-by-default operational routes are implemented.
- [x] Synthetic tests cover session signatures, expiry boundaries, duplicate cookies, CSRF, cross-origin denial, and allow-list decisions.
- [x] PR #66 modernized the private login and dashboard UI and merged to main as e9aff806bca82d01cffe0ca9146a308838839e05. CI run #49493801476 passed.
- [ ] Confirm Workers Free/no-payment status and verify current deployment configuration/secret presence without revealing secret values.
- [ ] Deploy the new UI only after the no-billing gate and separate explicit deployment authorization.
- [ ] Test actual owner login against the deployed Worker after deployment.
- [ ] Build Center, Code Studio, AI, backup, and audit backends remain locked and are not represented as operational.
- [ ] No billing/payment setup or AsetTrack production change is authorized.
