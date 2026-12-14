# PALAPA DevStudio — Security and Access Model

Status: design only. No login provider, user directory, or production integration is active.

## Trust boundaries
- The browser UI is untrusted. It must never receive B2 credentials, GitHub tokens, Cloudflare API tokens, signing keys, or privileged Worker secrets.
- The DevStudio API is the only future entry point for metadata and controlled operations.
- Cloudflare D1 stores metadata only: project IDs, environment IDs, revision IDs, job state, approval records, and audit events.
- Private B2 stores encrypted/private source revision archives, manifests, and approved build artifacts. It is never exposed as a public bucket.
- Dropbox is an independent recovery copy, not a browser-facing object store.
- GitHub is an automation control plane only. This public repository must never contain application source, source archives, signing keys, APKs, user data, or production exports.

## Authentication gates
1. Require an identity provider with verified email identity and explicit allow-list membership before any operational API route is enabled.
2. Prefer Cloudflare Access in front of the DevStudio UI and API only after confirming the chosen configuration is available without a paid plan or billing activation.
3. If the free/no-billing condition cannot be confirmed, keep the site private/unpublished; do not replace it with a homemade password form.
4. API requests must validate the identity assertion server-side. Never trust a user ID, role, environment, or approval flag supplied by browser JavaScript.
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
