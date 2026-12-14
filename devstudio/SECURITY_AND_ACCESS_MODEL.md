# PALAPA DevStudio — Security and Access Model

Status: implementation scaffold. Cloudflare Access JWT verification and server-side email allow-list enforcement are implemented in the Worker. No Access application, allow-list secret, Pages deployment, or operational API is active yet.

## Trust boundaries
- The browser UI is untrusted. It must never receive B2 credentials, GitHub tokens, Cloudflare API tokens, signing keys, or privileged Worker secrets.
- The DevStudio API is the only future entry point for metadata and controlled operations.
- Cloudflare D1 stores metadata only: project IDs, environment IDs, revision IDs, job state, approval records, and audit events.
- Private B2 stores encrypted/private source revision archives, manifests, and approved build artifacts. It is never exposed as a public bucket.
- Dropbox is an independent recovery copy, not a browser-facing object store.
- GitHub is an automation control plane only. This public repository must never contain application source, source archives, signing keys, APKs, user data, or production exports.

## Authentication gates
1. Require Cloudflare Access identity with email identity authenticated by Cloudflare Access and explicit server-side allow-list membership. The Worker verifies the RS256 signature against the Access JWKS, issuer, audience, expiry, not-before, subject, and the email claim against the server-side allow-list. It does not separately validate an `email_verified` JWT claim; identity assurance relies on Cloudflare Access issuing the signed assertion.
2. Put Cloudflare Access in front of both the Pages UI hostname and Worker API hostname. Confirm the configuration is available without a paid plan or billing activation before provisioning.
3. If the free/no-billing condition cannot be confirmed, keep the site private/unpublished; do not replace it with a homemade password form. Never publish the static Pages UI before the Access application and deny-by-default policy are verified.
4. API requests must validate the `Cf-Access-Jwt-Assertion` server-side. Configure `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, and `DEVSTUDIO_ALLOWED_EMAILS` as Worker secrets/vars; never trust a user ID, role, environment, or approval flag supplied by browser JavaScript.
5. Deny by default. No anonymous write, upload, build, restore, or deploy routes.

## Roles (future metadata policy)
- Viewer: read permitted project status and audit history.
- Operator: create development jobs and request a restore; cannot approve production.
- Reviewer: review manifests, test results, and restore requests.
- Production approver: explicitly authorize a named production deployment. Must be separate from the requester.
- Administrator: manage allow-lists and environment policy; no implicit access to source-signing secrets.

## API requirements before enabling routes
- Verify signed identity assertion, issuer, audience, expiry, and subject.
- Enforce project/environment-level authorization on every request.
- Use CSRF protection for cookie-authenticated browser writes, strict CORS allow-list, JSON content-type checks, request size limits, rate limits, and no-store responses.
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

## Implemented Worker authentication scaffold
- Cloudflare Access JWT is required for every route except the deliberately generic `GET /health`.
- The Worker verifies the RS256 signature against the team's Access JWKS, exact issuer, audience, expiry, optional not-before, subject, and the email claim against a server-side email allow-list. It does not separately validate an `email_verified` JWT claim; identity assurance relies on Cloudflare Access issuing the signed assertion.
- Required Worker configuration: `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, and `DEVSTUDIO_ALLOWED_EMAILS`. The email allow-list must be narrowly scoped; never put credentials in the static UI.
- `GET /whoami` returns only the authenticated email after verification.
- Every other route returns 403 until a route-specific authorization, CSRF, rate-limit, input-validation, and audit implementation exists.
- This does not replace the Cloudflare Access edge application. Both UI and API hostnames must be protected at the edge before any Pages deployment.
- Missing configuration fails closed: all non-health requests return 401.
