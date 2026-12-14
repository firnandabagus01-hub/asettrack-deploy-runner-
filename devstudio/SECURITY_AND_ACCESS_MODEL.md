# PALAPA DevStudio — Security and Access Model

Status: Firebase Authentication + Cloud Firestore access-control scaffold implemented in the review branch. No Firebase project, OAuth provider, Worker, or public URL has been provisioned. AsetTrack production Firebase remains untouched.

## Selected no-payment architecture
1. Dedicated Firebase project named `palapa-devstudio`, kept on the Spark (no-cost) plan. Never link Cloud Billing, upgrade to Blaze, enable Identity Platform, phone authentication, paid extensions, or paid add-ons.
2. Firebase Authentication uses the GitHub provider. The browser uses the Firebase Web SDK; the GitHub OAuth client secret is entered only in Firebase Console and the GitHub OAuth callback is configured exactly as Firebase specifies. No GitHub client secret is stored in this repository or Cloudflare Worker.
3. Firestore collection `devstudio_users/{uid}` is the server-checked allow-list and role registry. A document must contain `active: true`, a permitted `role`, and optionally the verified account `email`. Only an administrator using Firebase Console may create or change these documents.
4. Firestore Security Rules permit a signed-in user to read only their own access document. Client create/update/delete/list and all other client data access are denied. The Worker reads the document using the Firebase ID token, so Firestore Security Rules are evaluated; no service-account key or Admin SDK credential is needed.
5. The dedicated Cloudflare Worker verifies Firebase ID tokens using Google's published signing JWKs, checks issuer, audience, signature, expiry, auth time, subject, and verified email, then checks the Firestore allow-list. It issues a short-lived HMAC-signed Secure/HttpOnly/SameSite=Lax session cookie.
6. The Worker runs before every static asset request. Anonymous visitors may retrieve only the dedicated login page. All other static assets and APIs require a valid session. All operational APIs remain deny-by-default.
7. Cloudflare Workers Free is the only planned hosting tier. Confirm the account remains Free and no payment method or billing activation is requested before any deployment. If the dashboard asks for payment, stop.

## Firebase allow-list document
Path: `devstudio_users/{Firebase Authentication UID}`

Example fields:
- `active`: boolean, must be `true`
- `role`: one of `viewer`, `operator`, `reviewer`, `production_approver`, `admin`
- `email`: optional string matching the Firebase verified email

Do not create a public registration flow. A successful GitHub sign-in alone is not authorization; absence of an active allow-list document means access is denied. Never permit users to write their own role or active flag.

## Session and request controls
- Firebase ID token is sent only to the same-origin Worker session endpoint over HTTPS and is never persisted in a cookie or logged.
- Worker validates the JWT signature against Google's public signing keys and checks `iss`, `aud`, `sub`, `iat`, `exp`, `auth_time`, `email_verified`, and email.
- The Worker checks the Firestore allow-list before minting a session. Session lifetime is 15 minutes; missing, malformed, expired, tampered, or duplicate session cookies fail closed.
- Login/session creation and logout require exact same-origin checks. Logout requires a CSRF token. Cookies are Secure, HttpOnly, SameSite=Lax, Path=/.
- Static asset routing must remain Worker-first for every path. Never expose a public Pages origin containing private dashboard assets.
- Health endpoint returns only a generic locked status. No open redirects, public registration, client-side role trust, or arbitrary command execution.
- Do not log ID tokens, session cookies, OAuth codes, secrets, source code, or personal data.

## Roles (authorization map for future API work)
- Viewer: read permitted project status and audit history.
- Operator: create development jobs and request a restore; cannot approve production.
- Reviewer: review manifests, test results, and restore requests.
- Production approver: explicitly authorize a named production deployment; must be separate from the requester.
- Administrator: manage allow-list and environment policy; no implicit access to signing secrets.

The current scaffold only establishes identity, role retrieval, and protected static assets. It does not enable operational endpoints. Every future API must implement resource-level authorization, input validation, rate limits, audit logging, immutable revision checks, and approval separation before it is enabled.

## Environment separation
- DevStudio uses a dedicated Firebase project and dedicated Cloudflare Worker.
- Never reuse AsetTrack production Firebase project `palapa-toserba`, production Workers, B2 bucket, Dropbox backup, DNS zone, or credentials.
- Development and Staging use dedicated resources and object prefixes.
- Production deploy requires a separate approval, passing Staging result, immutable revision ID, and matching SHA-256 manifest.
- Production bindings are absent from the current Worker configuration.

## Explicitly prohibited
- No billing activation, payment method, paid trial, Identity Platform upgrade, paid AI provider, or paid add-on.
- No service-account private key or Firebase Admin SDK credential in browser, Worker config, or this repository.
- No public registration, shared passwords, client-side authorization, arbitrary command execution, self-hosted runners, fork secrets, or `pull_request_target`.
- No application source, source archives, APKs, signing keys, Firebase exports, or production data in this public repository.
- No operational endpoint is enabled until its controls and tests are complete.

## Remaining owner-controlled setup
- Create the separate Firebase project on Spark and confirm no billing account is linked.
- Enable Authentication > GitHub; configure the GitHub OAuth app using the exact callback URI shown by Firebase.
- Create Firestore in the same project and publish `devstudio/firestore.rules`.
- Register the owner account once, then create its `devstudio_users/{uid}` document manually in Firebase Console with `active: true`, `role: admin`, and the verified email.
- Add the Firebase web app and copy its public API key, auth domain, project ID, and app ID into the dedicated Worker configuration. These are public client identifiers, not secrets.
- Set only `SESSION_SECRET` as a Cloudflare Worker secret. No Firebase service-account key is needed.
- Verify Cloudflare Workers Free and no-payment status before deployment. No deployment or provisioning is part of this PR.
