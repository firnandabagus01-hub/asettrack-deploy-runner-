# PALAPA DevStudio — Security and Access Model

Status: isolated foundation scaffold. The current Worker still contains the original Cloudflare Access JWT prototype. The approved no-payment direction is to replace it with server-side GitHub OAuth and authenticated Worker Static Assets before any deployment. No OAuth credentials, allow-list, public UI, or operational API is active.

## Trust boundaries
- The browser UI is untrusted. It must never receive GitHub OAuth client secrets, GitHub access tokens, B2 credentials, Cloudflare API tokens, signing keys, or privileged Worker secrets.
- A dedicated Cloudflare Worker is the only future entry point for both static UI and API.
- Worker Static Assets must use Worker-first routing for every path. No asset may be served by the platform before the authentication middleware runs.
- Cloudflare D1 stores metadata only: project IDs, environment IDs, revision IDs, job state, approval records, and audit events.
- Private B2 stores encrypted/private source revision archives, manifests, and approved build artifacts. It is never exposed as a public bucket.
- Dropbox is an independent recovery copy, not a browser-facing object store.
- GitHub is an automation control plane only. This public repository must never contain application source, source archives, signing keys, APKs, user data, or production exports.

## Authentication architecture — GitHub OAuth, no Cloudflare Access
1. Register a dedicated GitHub OAuth App with an exact HTTPS callback URL. Request only the minimum scopes needed to identify the account and read its email addresses (`read:user user:email`).
2. Worker handles `/login` by creating a cryptographically random OAuth state, setting a short-lived Secure/HttpOnly/SameSite=Lax state cookie, and redirecting to GitHub.
3. Worker handles the exact OAuth callback, validates and clears the state cookie, exchanges the one-time code server-side, and discards the GitHub token after identity verification.
4. Worker calls GitHub `GET /user` and `GET /user/emails`; it requires an exact allow-listed numeric GitHub account ID and at least one primary verified email. The allow-list is server-side only.
5. Worker creates a short-lived HMAC-SHA-256 signed session cookie containing only the numeric GitHub account ID, verified primary email, issued-at, and expiry. Cookie flags: Secure, HttpOnly, SameSite=Lax, Path=/; use a bounded session lifetime and rotate the session secret if exposure is suspected.
6. All routes except the minimal login/callback/health endpoints require a valid signed session. The Worker must run before every static asset request. No direct public Pages origin may contain the private dashboard.
7. Logout invalidates the browser cookie. State-changing requests require same-origin Origin validation and CSRF protection. API CORS is same-origin only.
8. Every route is deny-by-default. The current scaffold's `/whoami` and generic `/health` semantics must be adapted to the new session model and tests before deployment.

## GitHub identity and session controls
- Authorize only numeric GitHub account IDs, not a user-controlled email or login string.
- Require the GitHub email response to contain a primary email with `verified: true`; do not infer verification from a profile email field.
- Do not store the OAuth access token in a cookie, browser storage, D1, logs, or build artifacts.
- Use constant-time HMAC comparison, strict cookie parsing, expiry checks, and reject malformed or oversized values.
- OAuth state must be unpredictable and short-lived; callback must match the state cookie exactly and clear it on success or failure.
- Set exact callback URL and exact allowed application origin in server-side configuration. Reject open redirects and arbitrary return URLs.
- Apply request size limits, rate limits, and bounded upstream timeouts to OAuth endpoints.
- Keep GitHub OAuth client ID public only where the OAuth protocol requires it; client secret and session HMAC secret are Worker secrets.

## Roles (future metadata policy)
- Viewer: read permitted project status and audit history.
- Operator: create development jobs and request a restore; cannot approve production.
- Reviewer: review manifests, test results, and restore requests.
- Production approver: explicitly authorize a named production deployment. Must be separate from the requester.
- Administrator: manage allow-lists and environment policy; no implicit access to source-signing secrets.

## API requirements before enabling routes
- Verify the signed session and account allow-list on every request.
- Enforce project/environment-level authorization on every request.
- Use CSRF protection for browser writes, strict same-origin checks, JSON content-type checks, request size limits, rate limits, and no-store responses.
- Validate all identifiers against server-side D1 records. Never accept arbitrary bucket names, object keys, shell commands, workflow names, repository names, or deployment URLs from clients.
- Use fixed server-side operation maps and fixed build targets only.
- Redact credentials, tokens, source content, and personal data from logs.
- Record actor, action, resource, result, timestamp, and approval linkage in append-only audit events.
- Keep credentials in provider secret stores. Rotate narrowly scoped credentials if exposure is suspected.

## Environment separation
- Development and Staging use dedicated resource bindings, object prefixes, and GitHub environments.
- Production bindings are absent from Development and Staging configuration.
- Production deploy requires a separate approval, a passing Staging result, an immutable revision ID, and a matching SHA-256 manifest.
- No production route or secret is created as part of the current foundation work.

## Explicitly prohibited
- No public registration, shared passwords, client-side authorization, arbitrary command execution, self-hosted runners, fork secrets, `pull_request_target`, or source code in this public repository.
- No reuse of AsetTrack production Firebase, Workers, B2 bucket, Dropbox backup, DNS zone, or credentials.
- No billing activation, paid trial, or payment method.
- No operational endpoint is enabled until the controls above are implemented and tested.

## Current implementation gap
- Existing Worker code verifies Cloudflare Access JWT assertions. It is not yet the GitHub OAuth design above and cannot be published as-is under the no-payment alternative.
- Worker Static Assets and Worker-first routing are not yet configured in `wrangler.toml.example`.
- OAuth callback handling, GitHub identity lookup, session signing/verification, logout, CSRF protection, and corresponding automated tests remain to be implemented.
- No Pages deployment, OAuth app, secrets, or live URL exists.
