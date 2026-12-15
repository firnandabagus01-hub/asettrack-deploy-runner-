# PALAPA DevStudio — Security Center Status

## Route
`GET /api/v1/security/status` is read-only and requires a valid signed DevStudio session, a valid client IP, and the configured per-UID/per-IP rate limiter. It does not require D1 because it reports only coarse runtime configuration states.

## Data returned
The endpoint returns fixed identifiers and coarse labels for:
- authenticated session and Firebase Auth configuration;
- API feature-flag state;
- metadata database and rate-limiter configuration;
- private source vault connection state;
- owner confirmation requirements for storage cost controls and free-tier status;
- production lock state.

It never returns secret values, environment variable values, account identifiers, object keys, cookies, tokens, or raw provider diagnostics. The endpoint uses no-store responses and generic failures.

## Truthful status boundaries
- `configured` means a Worker binding exists; it does not prove the backing service is healthy, free, or approved for source use.
- `not_connected` means the private source vault is not connected to the DevStudio Worker.
- `owner_confirmation_required` remains until the owner verifies free-tier and storage cost controls directly.
- `locked` means production actions are unavailable. This endpoint does not enable or deploy anything.

## Operational boundary
The route is read-only and rate-limited. Missing rate limiter or client IP returns a generic 503; rate limits return 429. No D1 migration, Worker deployment, storage upload, build dispatch, release publication, or production operation is performed.
