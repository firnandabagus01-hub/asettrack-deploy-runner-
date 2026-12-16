## Current implementation addendum — 2026-12-16

This addendum supersedes the older â€œno D1 bindingâ€ and â€œD1 is not boundâ€ statements below.

- The production Wrangler configuration now declares a D1 binding named `DB` for `palapa-devstudio-meta` and native `API_RATE_LIMITER`. This does not prove the remote D1 database exists, that migrations have been applied, or that the deployed Worker uses the current config.
- The Worker also contains B2 provider adapters and extensive guarded API handlers, but operational endpoints remain locked by feature/owner gates. The dashboard must not display them as active merely because code and tests exist.
- No R2 binding is configured; B2 is the selected private object store. Do not describe B2 as R2.
- CI and local tests validate schemas, handlers, rate limits, OIDC/source transfer, artifact vault and backup metadata behavior. The latest relevant foundation validation run #49730478723 passed. These are automated/synthetic tests, not live account, backup/restore, or deployment acceptance.
- Current live Worker status is `locked`; anonymous requests are denied as expected. Authenticated owner login/session and dashboard acceptance remain unverified.
- Do not provision/migrate D1, enable API flags, deploy Worker, or transfer source until owner-side no-billing, remote ledger, backup/rollback, deployed-revision and account gates are verified.

---
# PALAPA DevStudio — Operational API Contract

Status: design contract; **no operational endpoint is enabled by this document**.

This contract defines the minimum server-side behavior required before the dashboard may display projects, revisions, builds, backups, code changes, or audit history as operational. It is intentionally compatible with the existing Firebase Auth + Firestore allow-list + short-lived Worker session design.

## 1. Non-negotiable boundaries

- Keep the existing login, dashboard layout, and nine navigation areas. Do not redesign the accepted UI as part of backend work.
- Target source authority is the private cloud vault after verified migration. Until migration/read-back/restore acceptance passes, the PC working folders are protected transition/recovery copies. GitHub is an automation/verification/publication control plane, not the permanent application-source repository.
- Never upload AsetTrack application source into this public automation repository.
- No source transfer or backup upload until Dropbox quota and B2 spending limits/key scope are independently verified.
- No paid plan, billing activation, payment method, trial, paid AI, paid runner, or self-hosted runner.
- No production deploy, AsetTrack production data access, production Firebase access, or production Worker binding from DevStudio.
- No endpoint may execute caller-supplied shell commands, arbitrary workflow names, arbitrary repository refs, or arbitrary object keys.
- Unavailable resources must return a truthful unavailable/locked response. Never synthesize successful build, backup, source, or audit status.

## 2. Authentication and common request rules

Every `/api/v1/*` request must:
1. Require the existing signed Worker session cookie and validate it on every request.
2. Require exact same-origin for state-changing methods; reject missing or foreign Origin.
3. Require `x-csrf-token` equal to the session CSRF value for POST, PATCH, and DELETE.
4. Apply role authorization on the server; UI visibility is not authorization.
5. Validate JSON content type, maximum body size (32 KiB default), strict schemas, string lengths, enums, and identifiers.
6. Use a bounded per-UID and per-IP rate limit. If a rate-limit backend is not provisioned, keep mutation endpoints disabled rather than silently omitting limits.
7. Return `Cache-Control: no-store` and generic error bodies. Do not log tokens, cookies, email, source, object contents, or secret values.
8. Write an append-only audit event for each accepted mutation and each denied privileged action, with minimal metadata only.

Common response envelope:
- Success: `{ "data": ..., "request_id": "..." }`
- Error: `{ "error": "stable_machine_code", "request_id": "..." }`

Use HTTP 401 for missing/invalid session, 403 for role/CSRF/origin denial, 404 for absent resources, 409 for state/approval conflicts, 413 for oversized bodies, 422 for invalid fields, 429 for rate limit, and 503 when a required binding is missing or unhealthy. Never expose raw provider errors.

## 3. Roles

- `viewer`: read projects, revisions, job status, and permitted audit summaries.
- `operator`: viewer permissions plus create a development/staging job and request a restore into a new empty destination.
- `reviewer`: inspect immutable revision manifests, test results, proposed code patches, and restore requests; record review decisions.
- `production_approver`: may approve a specifically named production request only after all gates pass; cannot approve their own request.
- `admin`: manage project metadata, allow-list policy, and environment policy. Admin does not gain access to signing secrets or arbitrary command execution.

Every operation must check both role and resource/project scope. A session role alone is not enough to authorize cross-project access.

## 4. Versioned endpoints

All endpoints below are **planned**. They must remain denied until their implementation, binding, tests, rate limiting, and audit coverage are complete.

### Read-only metadata

| Method and path | Minimum role | Behavior |
|---|---|---|
| GET `/api/v1/health` | viewer | Return binding readiness booleans only; never return secret values, account identifiers, or raw provider details. |
| GET `/api/v1/security/status` | viewer | Return coarse authenticated security posture labels only; require per-UID/per-IP rate limiting and never expose secret values. |
| GET `/api/v1/projects` | viewer | List only projects the session is authorized to see. |
| GET `/api/v1/projects/{projectId}` | viewer | Return project metadata and environment labels. |
| GET `/api/v1/projects/{projectId}/revisions` | viewer | Return immutable revision IDs, source/manifest hashes, creator, and timestamp; never return source contents. |
| GET `/api/v1/projects/{projectId}/jobs` | viewer | Return bounded, paginated job metadata and status. |
| GET `/api/v1/jobs/{jobId}` | viewer | Return status, fixed target, immutable revision, sanitized logs summary, and artifact hash if present. |
| GET `/api/v1/audit-events` | reviewer | Return cursor-paginated audit metadata, filtered by authorized project scope. |

### Mutations

| Method and path | Minimum role | Behavior |
|---|---|---|
| POST `/api/v1/projects` | admin | Create a project metadata record only; no source upload. |
| POST `/api/v1/projects/{projectId}/revisions` | operator | Register an already verified immutable snapshot descriptor (IDs and SHA-256 values); do not accept source bytes or arbitrary object paths. |
| POST `/api/v1/projects/{projectId}/jobs` | operator | Queue only a fixed allow-listed target and immutable revision ID. |
| POST `/api/v1/jobs/{jobId}/cancel` | operator | Cancel only a queued/running job owned by the authorized project, if the runner supports safe cancellation. |
| POST `/api/v1/restore-requests` | operator | Request restore to a newly created empty destination; never overwrite the current source folder. |
| POST `/api/v1/restore-requests/{requestId}/review` | reviewer | Approve/reject a named restore request with reason and immutable manifest hash. |
| POST `/api/v1/production-requests` | operator | Create a request naming exact project, environment, revision, manifest hash, and passing staging run. Does not deploy. |
| POST `/api/v1/production-requests/{requestId}/approve` | production_approver | Approve only if approver differs from requester and all required checks still match. This endpoint records approval; it does not deploy. |

No general-purpose PATCH or DELETE is provided for revisions, jobs, or audit events. Corrections are represented by new records. Audit events are append-only.

## 5. Fixed build targets and workflow dispatch

The only initial targets are:
- `website`
- `android-group`
- `infrastructure-check`

The server maps each target to a fixed, reviewed workflow file and fixed input schema. The client cannot submit a shell command, workflow filename, branch name, tag, arbitrary Git ref, artifact path, or runner label.

A build request must reference an immutable revision record and its SHA-256 manifest. The runner must independently verify the manifest before and after the job. It must use GitHub-hosted public runners only. A build is successful only when the corresponding GitHub run and required checks report success and the output artifact hash is recorded.

AsetTrack application source is not to be stored in this public repository. The source handoff/build design must use an independently verified, short-lived and least-privilege transfer mechanism from the user's PC, after the backup/cost gates are cleared. Until that design is available, Android/Website builds remain unavailable in DevStudio.

## 6. Storage contract

D1 stores metadata only: project/environment/revision/job/approval/audit records. It must not store application source, APKs, credentials, signing keys, Firebase exports, or personal operational data.

Private object storage may hold encrypted, immutable source snapshots and artifacts only after:
- the owner verifies the B2 spending cap/alerts and least-privilege key scope;
- the owner verifies Dropbox free quota and the independent-copy strategy;
- source exclusions and secret scanning pass;
- archive and manifest hashes are verified;
- restore-to-new-empty-directory and interrupted-restore isolation tests pass.

Object keys are generated by the server from validated opaque IDs. Never accept a caller-supplied bucket, prefix, or object key. Use separate development/staging namespaces; production objects and credentials are absent from DevStudio.

A restore always targets a new empty directory. It must verify archive SHA-256 and per-file manifest hashes before marking success. It must never replace the current verified local source or delete an existing backup.

## 7. Code Studio and AI

Code Studio may display source only after the authorized user explicitly selects a verified snapshot and storage gates pass. Generated edits are immutable patch proposals with:
- base revision ID and base manifest hash;
- changed-file allow-list and per-file hashes;
- test results;
- reviewer decision.

Applying an approved patch to the active cloud revision is the target workflow: create a new immutable revision through explicit review/approval, never silently overwrite an existing revision. During migration, any PC-source intake/export remains a separate owner-controlled operation.

AI remains disabled until a genuinely no-cost provider and its data-retention/privacy terms are verified. No API key is accepted in browser storage or repository. If no free provider is available, show â€œnot connectedâ€ rather than using a paid service.

## 8. Activity Log

Every accepted mutation and denied privileged operation emits one append-only `audit_events` record with:
- random event ID;
- actor UID (not email);
- action and resource type/opaque ID;
- timestamp;
- minimal allow-listed details (no request body, source path, token, cookie, or secret).

Database triggers must reject UPDATE and DELETE. The API provides cursor pagination and bounded filters. Audit reads are themselves audited only if a separate non-recursive security log is provisioned; never recursively append audit-read events to the same stream.

## 9. Binding and rollout gates

The current Worker has no D1 or R2 binding. Therefore all planned API paths remain disabled. Before enabling any endpoint:
1. Verify the existing Cloudflare account is on Workers Free and no billing/payment action is requested.
2. Verify the exact existing Worker identity and secret presence without reading secret values.
3. Provision only resources available within the verified free tier; stop if quotas or payment requirements are unclear.
4. Add a migration with foreign keys, uniqueness constraints, append-only audit triggers, and cross-project integrity tests.
5. Add endpoint tests for anonymous, invalid session, wrong role, cross-project access, CSRF, foreign Origin, malformed/oversized body, rate limit, missing binding, and valid request.
6. Run Worker bundle dry-run and actionlint on public GitHub-hosted runners.
7. Enable one read-only endpoint at a time, then mutations only after their audit and rollback tests pass.
8. Deploy only after a separate explicit user approval. A passing CI run or draft PR is not deployment approval.

## 10. Current truthful state

As of this contract:
- Firebase login/session and private dashboard access have a tested foundation.
- The dashboard's nine sections are navigation/presentation surfaces.
- Historical statement superseded: the checked-in production Wrangler configuration declares D1 binding `DB` and native `API_RATE_LIMITER`. Remote D1 ledger, live binding health, and deployed Worker revision still require verification.
- No operational project, build, code-edit, backup/restore, AI, or persistent Activity Log API is enabled.
- Build Center, Code Studio, AI, Backup & Restore, and Activity Log must not display simulated operational success.

### Code Studio review metadata (read-only)

| Method and path | Minimum role | Behavior |
|---|---|---|
| GET `/api/v1/projects/{projectSlug}/code-changes` | project member | Return at most 50 change-request metadata records scoped to the caller's project membership. Includes opaque change ID, base revision ID, patch/diff hashes, status, requester/reviewer UIDs, and lifecycle timestamps. Excludes patch contents, private object keys, reviewer notes, and file paths. Requires the API feature flag, D1 schema migrations, and per-UID/per-IP rate limiting. |

This endpoint does not create, submit, approve, reject, or apply a patch. It remains unavailable until the required metadata migrations are applied through the separately approved rollout process.
