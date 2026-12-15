# PALAPA DevStudio — Project Audit Events API

## Route

GET /api/v1/projects/{slug}/audit-events

This endpoint is read-only and is disabled unless all of the following are present:
- a valid signed DevStudio session;
- DEVSTUDIO_API_ENABLED=true;
- a Cloudflare D1 binding named DB;
- a Cloudflare rate-limit binding named API_RATE_LIMITER;
- a valid cf-connecting-ip request header.

The endpoint applies both per-user and per-IP rate limits. It returns at most 50 newest events for an active project where the authenticated UID has an active project membership. When another page exists, the response includes an opaque `next_cursor`; pass it as the `cursor` query parameter to fetch the next page. The cursor is validated and applied to the `(created_at, event_id)` descending keyset order, avoiding offset scans. The membership check is part of the SQL query; unknown and unauthorized projects both return an empty list.

## Data minimization

The response contains only event_id, actor_id, action, resource_type, resource_id, and created_at, plus `next_cursor` (a bounded opaque pagination token or `null`). It deliberately excludes details_json, storage object keys, request bodies, tokens, email addresses, and other arbitrary metadata because audit details may contain secrets or personal information.

Responses are Cache-Control: no-store. Invalid slugs return 400, non-GET methods return 405, rate limits return 429 with Retry-After, and missing infrastructure or database failures return a generic 503. No database error detail is returned to clients.

## Authorization and operational boundary

All active project members may read the project's minimized audit event list; project membership is required regardless of role. The endpoint does not create, update, or delete audit records. Database-level append-only triggers remain the enforcement layer for audit immutability.

This is an isolated code candidate only. Do not enable the API flag, provision bindings, apply migrations, merge, or deploy without separate verification and approval.
