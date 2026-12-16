# PALAPA DevStudio — Product Feature Blueprint

Date: 2026-12-16 (Asia/Jakarta)
Baseline: `main` at `7cac368b8bb1f87d82d88fd418d8de0251786d9a`
Status: implementation blueprint; not an activation or deployment authorization.

## Product goal

PALAPA DevStudio is the private online development workspace for maintaining AsetTrack Android Group and AsetTrack Website from a private cloud source vault, reviewing proposed changes, validating builds, maintaining independently verified backups, and controlling releases. The owner must be able to work from any internet-connected device, including Android, without keeping the PC on after initial migration.

The application must present truthful live states. A visible menu, form, API handler, passing unit test, or configured binding does not mean the corresponding operation is ready.

## Non-negotiable system boundaries

1. The private cloud vault is the target authoritative application source after verified migration. The PC is used for initial intake and emergency recovery only. The public GitHub repository stores DevStudio control-plane code, workflows, policies, schemas, and validation only.
2. No AsetTrack application source, archives, user data, APKs, signing keys, Firebase exports, or credentials may enter the public control repository, public Actions artifacts, or public releases.
3. No paid service, payment method, billing activation, paid trial, paid AI provider, paid fallback, or upgrade. Firebase Spark and Cloudflare Workers Free are hard limits. Stop if any provider requires billing.
4. Use public GitHub-hosted runners only. Never use a private or self-hosted runner.
5. Keep DevStudio isolated from AsetTrack production Firebase, Workers, Firestore, B2 bucket, Dropbox folder, and credentials.
6. Browser Code Studio edits an isolated cloud workspace and creates reviewable patches/new immutable cloud revisions. It never silently overwrites the active revision; approved changes are registered through the audited revision workflow.
7. Build jobs accept only fixed targets and immutable verified revision IDs. No client-supplied shell commands, arbitrary scripts, or arbitrary build paths.
8. Production remains locked. Build, staging, release-candidate review, and production publication are separate operations with separate authorization.
9. No source transfer, backup payload upload, D1 migration, Worker deployment, staging dispatch, AI invocation, APK publication, FCM send, or production operation is authorized by this blueprint.
10. Preserve all source revisions and verified backups throughout migration. Never overwrite the active cloud revision or the only verified recovery copy during restore.

## User-facing modules and expected behavior

### 1. Dashboard

Purpose: one reliable status page for the complete PALAPA engineering workspace.

Required behavior:
- Show Android Group and Website project cards with last verified source revision, backup status, last validation result, latest staging result, and release state.
- Show counts only from live authenticated APIs. Never hardcode a successful or connected state.
- Distinguish `READY`, `LOCKED`, `NEEDS_REVIEW`, `RUNNING`, `FAILED`, `STALE`, and `UNKNOWN`.
- Each status links to the relevant module and its evidence.
- Surface blockers once with a stable reference so the owner is not asked to repeat a completed check.
- Keep production lock visible at all times.

Acceptance: anonymous access is denied; owner sees only authorized projects; stale/missing data is labelled; no fake success counters.

### 2. Project workspaces — Android Group and Website

Purpose: manage two independent applications under one governance system.

Android Group:
- Only accepted application package: `com.palapa.toserba.group`.
- Only Group release target; no debug, staging flavor, alternate package, or legacy package.
- Validate versionName/versionCode monotonicity, source manifest, Gradle wrapper, dependency capsule, sandbox identity, unsigned staging artifact, and SHA-256.
- Preserve the exact 9-column import contract: `Nama Aset`, `Kode Aset`, `Kategori`, `Lantai`, `Area / Ruangan`, `Merek/Tipe`, `Kondisi`, `Interval Hari`, `Catatan`.
- Include regression tests for asset status, Excel import, duplicate/conflicting code handling, notification navigation, and synchronization acceptance where applicable.

Website:
- Validate production build output from an immutable Website revision.
- Regression tests must cover asset status, the 9-column import template, Excel import, release metadata, and security-sensitive Worker behavior.
- Production publication must use the reviewed current source and the existing approved deployment path; no stale source may overwrite a newer release.

Both workspaces:
- Show source revision and manifest digest, dirty/untracked state, last snapshot, CI checks, staging jobs, and known blockers.
- No direct source editing from these project overview screens.

### 3. Code Studio

Purpose: safe browser-based code review and editing without exposing or overwriting authoritative source.

Required workflow:
1. Select an immutable source revision already registered and verified.
2. Create a disposable workspace isolated from the authoritative source.
3. Browse files, search text, inspect file metadata, and open supported text files.
4. Edit/create/rename/delete only inside the disposable workspace, with path traversal and symlink protections.
5. Show a unified diff against the selected base revision, including changed-file inventory and risk labels.
6. Run policy checks and relevant tests in a constrained environment.
7. Save an immutable candidate revision with source/manifest hashes and parent revision identity.
8. Require explicit reviewer approval before a candidate can be considered by Build Center.
9. Rollback means creating a new revision from a previously verified revision; never mutate history.

Required protections:
- Reject secrets, credentials, signing keys, production exports, and prohibited paths.
- No arbitrary terminal or shell access from the browser.
- Enforce file size/count limits, content-type policy, request rate limits, CSRF, same-origin, role and project membership.
- Preserve original line endings and encoding where possible; flag binary/unsupported files rather than corrupting them.

Acceptance: create/edit/review/deny/approve flows pass synthetic tests; authoritative source fingerprints remain unchanged throughout.

### 4. Generator

Purpose: create repeatable project files from approved templates without running arbitrary generated code.

Required workflow:
- Select a reviewed template and fixed target.
- Validate template version and allowed output paths.
- Preview all generated files and a complete diff before saving.
- Scan output for secrets, unsafe paths, disallowed dependencies, package/version violations, and prohibited configuration.
- Run template-specific validation and tests.
- Save output as a draft patch/candidate revision in the disposable workspace.
- Require review and approval before Build Center can consume it.

Acceptance: deterministic output for the same template/input; invalid paths and secrets rejected; no direct writes to authoritative source.

### 5. Build Center

Purpose: queue, execute, track, and retrieve controlled Development/Staging jobs.

Required workflow:
1. Choose project, immutable verified revision, fixed target, and allowed environment.
2. API revalidates membership, role, revision attestation, source digest, policy, quota, and environment gates.
3. Create a one-time, short-lived, run-bound ticket; never accept arbitrary commands from the browser.
4. Dispatch to a public GitHub-hosted runner using OIDC trust and a fixed workflow.
5. Runner downloads the exact private source bundle, verifies manifest and hashes, and runs in a restricted sandbox.
6. Publish only private build artifacts; record artifact SHA-256 and immutable job evidence.
7. Send signed job-state callbacks for queued/running/succeeded/failed/cancelled/timed-out.
8. Support cancellation, timeout, concurrency bounds, idempotency, and cleanup.
9. Dashboard displays logs only after secret redaction and size limits.

Website Staging:
- No-network build sandbox after dependency preparation.
- Exact source identity and lockfile validation.
- Run unit, browser, security, and import regression tests.
- Store private staging output; no production deploy.

Android Group Staging:
- Offline-only dependency capsule built from exact source revision.
- Independently verified digest-pinned sandbox image, SDK/JDK/Gradle identity.
- No online Gradle dependency resolution.
- Assert package exactly `com.palapa.toserba.group`.
- Produce unsigned staging APK only; never publish it as a production release.

Acceptance: synthetic end-to-end lifecycle, invalid-ticket rejection, replay rejection, source mismatch rejection, artifact read-back hash equality, cancellation and timeout tests. No staging dispatch until the required owner gate is separately approved.

### 6. Backup & Restore

Purpose: maintain recoverable paired Android + Website snapshots and independently verified copies.

Required workflow:
- Inventory source files and exclusions; preserve dirty/untracked Website state.
- Record Android source fingerprint and Website commit plus dirty-state manifest.
- Create one paired immutable snapshot with per-file hashes, archive hashes, file counts, and explicit exclusions.
- Store immutable revision objects in private B2 and an independent Dropbox copy only after verified free quota and provider controls.
- Download each copy and independently compare archive and manifest hashes.
- Restore only into a new empty directory; run project-specific validation and compare the paired snapshot identity.
- Simulate truncated/corrupt copy and interrupted restore; current source must remain unchanged.
- Maintain one `CURRENT-VERIFIED` pointer only after all checks pass; retain immutable rollback revisions without creating ambiguous duplicate “latest” files.

Acceptance: B2 and Dropbox copies match byte-for-byte; restore succeeds in a new empty location; failure cannot modify the current source. Unknown quota or any billing prompt means stop.

### 7. Security Center

Purpose: report security posture and blockers without exposing secrets or performing unsafe changes.

Required views:
- Session and identity state, role, expiry, and last accepted security checks.
- Worker/source identity and feature-flag states.
- D1 migration ledger and schema version, read-only.
- Storage bucket privacy, key capability scope, quota guard status, and inventory freshness.
- Runner OIDC trust, workflow identity, sandbox digest, and artifact access controls.
- Rate-limit and abuse-control status.
- Secret presence as boolean only; never reveal secret values.

Acceptance: authenticated and resource-scoped; no raw tokens, cookies, email, secret values, personal data, or provider diagnostics in client responses. Security Center must not provision, migrate, rotate, deploy, or change policy.

### 8. Activity Log

Purpose: a trustworthy, append-only history of accepted state transitions.

Events include:
- Authentication/session acceptance and revocation (minimized).
- Source intake, manifest verification, revision creation, review, approval, and rejection.
- Build request, runner dispatch, lifecycle transitions, artifact verification, cancellation, and timeout.
- Backup snapshot, provider upload/read-back, restore attempt, verification, and failure.
- Staging acceptance and release-candidate review.
- Security policy changes and production approval/denial.

Rules:
- Events are generated server-side from accepted operations, never trusted from browser-submitted event payloads.
- Database triggers or equivalent enforce append-only behavior.
- Bind event to actor UID, project, resource, revision, timestamp, and correlation ID.
- Redact secrets and personal data; minimize event details.
- Use stable cursor pagination and per-user/per-IP rate limits.
- Clearly label legacy periods with no persistent audit ingestion; never imply historical completeness.

Acceptance: event emitted for every accepted mutation and lifecycle transition; client cannot forge, update, or delete records; pagination stable and access scoped.

### 9. Release Center

Purpose: separate verified staging artifacts from production publication.

Required workflow:
- List only successful Staging jobs with current immutable source and manifest attestations.
- Verify artifact digest, target, package identity, version monotonicity, test evidence, and provenance.
- Create a release proposal bound to the exact artifact and source revision.
- Require a reviewer independent from requester and a separate final owner approval.
- Revalidate all evidence immediately before publication.
- Publish through the approved release channel only after explicit final approval.
- Record release tag, asset name, package/version, source commit or fingerprint, artifact SHA-256, and rollback reference.

Android publication must reject any package other than `com.palapa.toserba.group`, debug/staging artifact, mismatched version/tag, reused versionCode, or hash mismatch. Website publication must reject stale source identity and failed regression checks.

Acceptance: no publish path reachable from Build Center; unauthorized, stale, mismatched, or unverified artifact is denied. FCM and production deploy remain separate approval-gated actions.

### 10. AI Assistant

Purpose: optional assistant for explaining errors and proposing code changes, never an autonomous production operator.

Required behavior if ever approved:
- Disabled by default and remains `AI_ENABLED=false` until free eligibility, privacy/retention, quota, data handling, and no-billing behavior are independently verified.
- No paid provider or fallback. Fail closed when free quota is unavailable.
- Per-message consent, explicit disclosure of submitted source/log context, size limits, and data minimization.
- AI output is advice or a draft patch only. It cannot run commands, access credentials, approve changes, dispatch builds, or deploy.
- Require human review, diff, tests, and normal Code Studio approval path.
- Do not persist conversation history unless a separate retention policy is approved.

Acceptance: disabled path returns a clear locked response; over-quota path has no paid fallback; no request is sent without fresh consent.

### 11. Login, roles, and session management

- Preserve the existing Firebase UID and verified-email requirement.
- Keep Firestore UID allow-list and server-side role authorization.
- Use short-lived Secure, HttpOnly, SameSite cookies and CSRF/origin validation.
- Logout revokes the application session; expired/replayed/tampered sessions fail closed.
- Preserve password reset, verification resend, and account recovery.
- Do not expose a username-to-email mapping to the browser; do not replace it with an endpoint that simply returns the same email.
- Role matrix: viewer reads; operator requests development/staging work; reviewer approves revisions/staging evidence; production approver is independent from requester; admin manages allow-list/policy but does not gain implicit access to signing secrets.

Acceptance: authenticated live login, correct owner role, logout revocation, CSRF rejection, expiry, anonymous denial, and recovery acceptance.

## Shared engineering requirements

- Every operation has an explicit state machine, request/response contract, role matrix, audit event, rate limit, idempotency rule, timeout, error behavior, and rollback path.
- Every write is bound to project + immutable revision + manifest digest + actor + correlation ID.
- All external payloads are size-limited, path-screened, secret-screened, and checksum-verified.
- All UI states distinguish unavailable from empty and failed.
- No fake data, success simulation, silent retries, destructive cleanup, or automatic production actions.
- Preserve accessibility, responsive behavior, Indonesian labels, and accepted dashboard layout. Cosmetic icon cleanup is a separate non-blocking task.

## Implementation sequence

| Phase | Deliverable | Depends on | Exit condition |
|---|---|---|---|
| A. Identity and runtime | Session acceptance, identity-safe login, Worker/source reconciliation | Existing Firebase/Worker configuration | Live acceptance evidence; no identity reset |
| B. Feature API contracts | Resource authorization, stable states, audit event model, UI-to-API map | Phase A | Contract tests and deny-by-default tests |
| C. Revision and Code Studio | Disposable workspace, diff, review, immutable revision, rollback | Verified source manifest and storage controls | Authoritative source unchanged; review tests pass |
| D. Generator | Approved templates and safe draft output | Phase C | Deterministic output and policy tests |
| E. Backup and Restore | Paired immutable snapshot, B2 + Dropbox copies, isolated restore | Source roots, no-billing assurance, key/quota checks | Cross-provider hash match and restore acceptance |
| F. Private source intake | One-time tickets, source vault, quota ledger, verification attestation | Phase E, D1 backup/ledger reconciliation | Synthetic canary and replay/incomplete inventory rejection |
| G. Website Staging | No-network build and private artifact lifecycle | Phase F, public runner OIDC | Full synthetic lifecycle passes |
| H. Android Group Staging | Offline dependency capsule and pinned sandbox | Phase F, exact source identity | Offline Group-only build passes |
| I. Activity Log and Release Center | Append-only ingestion, release proposals and approvals | Phases C–H | Complete audit and release-denial tests |
| J. Production governance | Independent approval, revalidation, rollback | All previous phases | Explicit separate owner approval |
| K. AI (optional) | Consent-gated free-only assistant | Separate privacy/quota/no-billing review | Remains off unless all checks pass |

## Current known implementation status

Use `DEVSTUDIO_FEATURE_READINESS_MATRIX.md` as the authoritative live preparation checklist. This blueprint describes the intended complete product, not the current operational state.

Already present in source (not necessarily live-enabled): responsive dashboard and navigation, Firebase login/session foundation, read-only project/revision/job/audit/release/security APIs, guarded Build Center request path, source intake and verification helpers, B2 adapters, snapshot packer/verifier/restore helpers, Website Staging policy/workflow tests, Android Group offline-isolation tests, and consent-gated AI code.

Still not operationally accepted: online Code Studio patch workflow, connected Generator, complete Build Center runner/artifact lifecycle, paired backup and full restore, live authenticated security acceptance, persistent append-only audit ingestion, end-to-end Website Staging, Android offline Staging, release publication workflow, and production governance.

## Explicit non-authorization

This blueprint does not authorize source transfer, provider writes, D1 migrations, Worker deployment, staging dispatch, AI invocation, signing, release publication, FCM, or production deployment. Those operations require their own evidence, free-tier checks, rollback, and separate explicit approval.
