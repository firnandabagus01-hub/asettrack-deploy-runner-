# PALAPA DevStudio — Feature Readiness Matrix

Updated: 2026-12-16 (Asia/Jakarta)
Authority: local PC Android/Website source remains the only application source of truth. This public repository is control-plane automation, contracts, validation, and release metadata only.

## Purpose and definition of ready

This matrix is the single preparation checklist for every DevStudio feature. A feature is **prepared** only when its scope, data contract, permissions, failure behavior, cost boundary, tests, acceptance evidence, rollback path, and activation gate are documented. A dashboard tile or passing unit test alone does not make a feature operational.

Status vocabulary:
- **READY_FOR_IMPLEMENTATION** — contracts and acceptance gates are defined; implementation may proceed in an isolated branch/workspace.
- **IMPLEMENTED_NOT_ACCEPTED** — code/UI exists, but required live or end-to-end evidence is missing.
- **BLOCKED_OWNER_EVIDENCE** — requires account, quota, billing-plan, key-scope, or source-owner evidence that cannot be safely inferred.
- **LOCKED_APPROVAL** — technically prepared but activation requires a separate explicit approval.
- **VERIFIED** — all listed acceptance checks passed against the exact immutable revision and the result is recorded.
- **OUT_OF_SCOPE** — explicitly excluded from this preparation/release.

## Global invariants

1. Free services only: no billing activation, payment method, paid trial, paid model, paid runner, or self-hosted runner.
2. Public GitHub-hosted runners only. GitHub stores no plaintext Android/Website source, APK signing keys, Firebase secrets, user data, or production backups.
3. Local PC Android and Website folders remain authoritative. Never clean, reset, overwrite, or replace a dirty authoritative working tree as part of preparation.
4. DevStudio uses Firebase project `palapa-devstudio`; never reuse AsetTrack production project `palapa-toserba`.
5. No arbitrary shell execution from browser/API inputs. Build targets, source revisions, artifact paths, and workflow identities are fixed and allow-listed.
6. Every mutation is authenticated, role-authorized, CSRF-protected, rate-limited, validated, audited, idempotent where appropriate, and tied to an immutable revision.
7. No source transfer, D1 migration, B2/Dropbox payload upload, staging run, APK publication, FCM send, production deployment, or AI activation without its own prerequisites and explicit approval.
8. Every destructive or irreversible operation has a dry-run, independent backup, recovery/rollback plan, and post-operation verification.

## Feature matrix

| Feature | Current truthful state | Preparation/implementation scope | Acceptance evidence required | Activation gate |
|---|---|---|---|---|
| Login, identity and session | Live owner reports login works again and dashboard loads normally on 2026-12-16. Minor symbol rendering is deferred. Authenticated logout/CSRF/expiry live acceptance is still pending. | Preserve Firebase UID, verified-email requirement, password reset, verification resend, account recovery, allow-list and role checks. Design username privacy without returning the owner email to browser. | Correct UID/role in authenticated whoami; no token/cookie/secret in logs or browser storage; logout revokes session; CSRF rejects cross-origin/missing-token mutations; expiry and tampering reject; account recovery remains functional. | No identity migration or Worker deploy until reviewed implementation, no-billing check, backup/rollback and owner approval. |
| Dashboard and project workspace | Responsive UI exists; live owner confirms dashboard normal. Read-only metadata endpoints are guarded. | Bind every panel to verified project/revision/job state; clear loading/empty/error/stale states; distinguish UI presence from operational capability. | No fabricated metrics; each displayed state traces to API/D1 evidence; role-based visibility; mobile/desktop smoke tests. | Read-only access only until authenticated API acceptance is complete. |
| Source connection / intake | Contract and candidate migration files exist; source transfer is not active. | Short-lived source access ticket, one-time nonce/claim, exact project/revision binding, allow-listed file manifest, secret exclusion, malware/archive/path traversal checks, immutable intake record. | Replayed/expired ticket rejected; wrong project/revision rejected; traversal/symlink/oversized/archive-bomb and secret files rejected; manifest and per-file hashes verified; no source persists in public GitHub. | Keep migrations 0011–0013 unapplied and source upload disabled until remote D1 ledger, backup/rollback, B2/Dropbox cost and key controls pass. |
| Code Studio | Local isolated draft/preview/apply workspace exists; online editor and authoritative write-back are not active. | Read-only immutable snapshot browser; diff; patch proposal; syntax/test preview; reviewer approval; owner apply action only to a separately verified local working copy; never mutate authoritative source silently. | Patch binds to base revision/hash; stale patch rejected; changed-file allowlist; diff review; tests run in isolated workspace; approval/audit record; source hashes unchanged until explicit apply. | No direct browser-to-PC shell or unreviewed write-back. Source storage gates and explicit apply approval required. |
| Build Center — Website | Dashboard does not dispatch/track complete real jobs end-to-end. Website workflow is manual/default-off. | Fixed website target; exact immutable source snapshot; no-network/digest-pinned build sandbox; OIDC job identity; progress, cancellation, timeout, logs redaction, artifact digest and provenance. | Synthetic end-to-end dispatch/status/failure/cancel; exact revision before/after; artifact hash; no secrets in logs; no network escape; no production deploy side effect. | D1, artifact vault, OIDC and synthetic E2E gates; staging remains disabled until all pass. |
| Build Center — Android Group | Offline isolation contract and fail-closed CI gate exist. Android staging blocked by missing independently verified dependency capsule and sandbox image. | Fixed package `com.palapa.toserba.group`; pinned offline Gradle/dependency capsule; verified sandbox image; fixed build command; signing identity and artifact provenance. | No online Gradle fallback; exact package/version; reproducible source manifest; signing key never exposed to runner; APK hash and install/update test. | Do not enable Android staging or build/sign release APK until capsule, sandbox, source and signing-key backup gates pass. |
| Backup & Restore | Local paired snapshot `CURRENT-20261214` is last verified baseline; Website tree was dirty. Dashboard dual-provider backup/restore is incomplete. | Snapshot manifest binds Android fingerprint + Website Git HEAD/dirty state + per-file and archive SHA-256 + source identity; encrypted immutable object; two-provider redundancy; restore to new empty path only. | Fresh reviewed paired snapshot; independent B2 and Dropbox round-trip hashes; restore to empty directory; interrupted restore leaves existing source untouched; manifest provenance matches both projects. | BLOCKED until Dropbox free quota and B2 spending caps/Class D exposure/key scope are verified. Never overwrite authoritative source. |
| Storage Vault / reconciliation | D1 ledger migrations 0001–0010 are owner-reported applied; candidates 0011–0013 held. B2 smoke test passed historically; current spend controls/key scope not reverified; Dropbox folder empty. | Reservation/claim lifecycle, quota ledger, immutable object inventory, reconciliation lease/nonces, orphan handling, idempotency, retention and deletion protection. | Remote ledger matches expected migrations; backup/rollback tested; B2 and Dropbox free quota/cost/key scope independently confirmed; harmless upload/download/hash and restore test; no destructive tests. | No D1 migration, source upload, object deletion, or reconciliation activation until owner evidence and approval. |
| Activity Log / audit | Read-only metadata surfaces exist; persistent append-only audit ingestion is not active. | Server-generated events for auth, source intake, patch, build, backup, restore, release and security actions; immutable event ID, actor/role, request ID, target revision, outcome; redact secrets and sensitive payloads. | Every successful and rejected mutation emits one attributable event; append-only controls; replay/idempotency behavior; no token, cookie, password, source body or secret values in records. | Mutation APIs remain disabled until audit persistence is proven. |
| Security Center | Read-only coarse configuration view. It does not provision or mutate infrastructure. | Show verified plan/bindings/flags/migration/deployment evidence with timestamp and provenance; distinguish unknown from disabled; never display secret values. | Stale/unknown evidence visibly labeled; role restrictions; no secrets; no unsafe one-click provisioning. | Read-only until owner confirms exact account, plan, deployment and rollback facts. |
| Release Center | Read-only for verified successful staging candidates; no publish endpoint, GitHub release creation, APK upload, FCM send or production deploy. | Immutable release manifest; package/version/tag/channel identity; signing cert fingerprint; APK SHA-256; website commit; independent approval and rollback target. | Exact candidate matches approved revision; signature and hash verified; install/update and website smoke tests pass; notification dry-run; audit trail. | Publication, FCM and production deployment each require separate explicit approval. |
| AI Assistant | Locked off; `AI_ENABLED=false`. | Provider-free/offline fallback, explicit per-message consent, prompt/data minimization, no chat-history persistence, rate limits, per-user/IP limits, quotas, privacy/retention disclosure and kill switch. | Prove no paid provider or billing dependency; consent enforced; no source/secrets/user data sent by default; quota exhaustion fails closed; no persistent history; security tests pass. | Remain disabled until current free eligibility, provider terms, privacy/retention and quota are independently verified and owner explicitly approves. |
| Notifications | No operational production FCM send is enabled by DevStudio. | In-app job/status events first; optional email/push adapter with opt-in, deduplication, retry bounds, delivery state and secret isolation. | Duplicate/retry tests; user preference respected; no message content leaks; dry-run and provider failure handling. | No FCM or external send until separate approval and credential/cost review. |
| Operations / settings | Operational APIs are feature-gated. | Read-only diagnostics; explicit change proposals; maintenance windows; rate limits; no arbitrary commands; staged config validation and rollback. | Permission matrix; CSRF; idempotency; audit; dry-run; rollback and recovery tests. | Keep mutations locked until each endpoint's resource-level authorization and acceptance suite passes. |

## Cross-feature dependency order

1. Authentication/session acceptance and exact Worker revision evidence.
2. Dashboard read-only data provenance and role boundaries.
3. D1 migration-ledger/backup reconciliation; B2 and Dropbox free-plan/quota/key-scope evidence.
4. Immutable source snapshot and cross-provider restore acceptance.
5. Source intake and Code Studio read/diff/review workflow.
6. Website Build Center synthetic E2E; Android offline capsule/sandbox prerequisites independently.
7. Persistent audit ingestion before enabling any mutation.
8. Backup/restore dashboard acceptance and interrupted-restore recovery.
9. Release Center candidate verification; publication remains separately locked.
10. AI, notifications and operations only after their individual privacy/cost/security gates.

## Current owner-confirmed live UI acceptance — 2026-12-16

- [x] Owner reports sign-in succeeds again.
- [x] Owner reports dashboard loads and appears normal.
- [ ] Authenticated logout revocation, CSRF, and session-expiry live acceptance remains outstanding; do not collect live cookies or tokens.
- [ ] Minor symbol/glyph rendering issue is deferred and must not block feature preparation.
- No deployment, migration, source upload, backup payload upload, staging dispatch, release publication, AI activation, or AsetTrack production change was performed as part of this acceptance.

## Completion rule

Preparation is complete only when every feature above has a named owner, immutable contract, dependency list, threat/cost model, negative and positive tests, observable acceptance criteria, rollback/recovery plan, and an explicit activation gate. A feature blocked by owner-only evidence remains clearly marked BLOCKED; it is not silently treated as ready or activated.
