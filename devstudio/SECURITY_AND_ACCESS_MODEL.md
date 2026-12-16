## Current verified security addendum — 2026-12-16

This addendum supersedes older statements below where they conflict.

- The live Worker is reachable at `palapa-devstudio.firnanda-bagus01.workers.dev` and reports `status: locked`. The owner observed latest deployment version `b81a7767` in Ready state; its source commit identity is not exposed in that record. Anonymous routing checks passed, but fresh authenticated owner login, session issuance, dashboard/API access and logout/CSRF acceptance remain unverified.
- Production Wrangler config declares D1 `DB` and native `API_RATE_LIMITER`. Owner-provided evidence confirms D1 `palapa-devstudio-meta` exists and migrations `0001`-`0010` are applied. Candidate migrations `0011`-`0013` remain unapplied by design. No D1 migration or Worker deployment is authorized.
- AI is intentionally disabled with `AI_ENABLED=false`. No AI provider call or paid fallback is allowed until separately verified and approved.
- The local login implementation now removes the owner email mapping from browser JavaScript. A Worker-side proxy reads the address from `DEVSTUDIO_OWNER_EMAIL`, calls Firebase Identity Toolkit server-side, and returns only the HttpOnly DevStudio session after the existing ID-token and Firestore allow-list checks pass. Password reset, verification resend, and email-change verification are proxied as well. A dedicated `AUTH_RATE_LIMITER` caps login/recovery actions at 10 requests per minute per key. This source change is tested locally but is not deployed; live login remains on the previously deployed implementation until the secret is configured and a reviewed deployment is performed.
- Cloudflare Workers Free is confirmed Active by the owner; the Paid plan is only an upgrade offer. No payment action is required. Current CI validation run #49730478723 and local Worker suite (203/203) passed; rerun the suite for every code change. These do not replace live authenticated runtime acceptance.
- Do not connect AsetTrack production Firebase, Workers, B2, Dropbox, DNS, source or operational data. Do not activate billing, upload source, or deploy as part of documentation work.

---
# PALAPA DevStudio — Security and Access Model

Status: The separate Firebase project `palapa-devstudio` is provisioned on Spark; GitHub Authentication is enabled, the Firebase Web App is registered, Firestore rules are published, and the owner allow-list document exists with `active: true` and `role: admin`. A dedicated Cloudflare Worker deployment is recorded as active, but its health endpoint reports `status: locked`. This is not proof that login or the dashboard is ready; current deployment identity, `SESSION_SECRET`, login, allow-list, and private-asset runtime tests remain to be verified before the URL is treated as operational. AsetTrack production Firebase remains untouched.

## Selected no-payment architecture
1. Dedicated Firebase project named `palapa-devstudio`, kept on the Spark (no-cost) plan. Never link Cloud Billing, upgrade to Blaze, enable Identity Platform, phone authentication, paid extensions, or paid add-ons.
2. Firebase Authentication uses the Email/Password provider for the existing owner identity. The browser uses the Firebase Web SDK and sends the resulting ID token only to the same-origin Worker session endpoint. No GitHub OAuth provider or GitHub OAuth client secret is part of this login flow.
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
- [x] Create the separate Firebase project on Spark; owner confirms no billing account is linked.
- [x] Enable Authentication > Email/Password for the existing owner identity.
- [x] Register the Firebase Web App and publish Firestore rules.
- [x] Create the owner's `devstudio_users/{uid}` allow-list document with `active: true` and `role: admin`.
- [ ] Verify Cloudflare Workers Free/no-payment status before any further Worker deployment; stop if billing or payment details are requested.
- [ ] Copy the Firebase public API key, auth domain, project ID, and app ID into the dedicated Worker configuration. These are public client identifiers, not secrets.
- [ ] Generate a random `SESSION_SECRET` locally and set it only as a Cloudflare Worker secret. Never commit or send it in chat. No Firebase service-account key is needed.
- [ ] Run final CI/security checks and obtain separate explicit approval before any deployment.
