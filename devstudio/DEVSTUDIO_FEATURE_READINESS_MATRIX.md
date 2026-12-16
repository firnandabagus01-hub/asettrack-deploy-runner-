> **Current status authority (2026-12-16):** See [CURRENT_PROJECT_STATUS.md](./CURRENT_PROJECT_STATUS.md). This file contains historical checkpoints and/or a feature plan; older statements that conflict with the current status are superseded. Do not treat historical inventory or test claims as live acceptance.

# PALAPA DevStudio — Complete Feature Readiness Matrix

Audit date: 2026-12-16 (Asia/Jakarta)
Planning baseline recorded in this matrix is historical; current local control-repository branch/HEAD and main divergence are recorded in `CURRENT_PROJECT_STATUS.md`.
Purpose: one authoritative preparation checklist for every visible DevStudio feature. This document is a planning and verification artifact; it does not authorize deployment, source transfer, billing, migration, or production changes.

## Operating boundary

- Target architecture is cloud-first: private vault holds authoritative Android and Website revisions after verified migration; PC is temporary intake/recovery only. Migration is not yet complete.
- This public repository remains automation, policy, schema, and validation only. Never commit application source, source bundles, APKs, signing keys, credentials, user data, or production exports.
- Use public GitHub-hosted runners only. No self-hosted/private runners.
- Firebase remains Spark; Cloudflare remains Workers Free; no payment method, billing activation, paid plan, paid trial, paid add-on, or paid fallback.
- Do not alter AsetTrack production Worker, Firebase, Firestore, Hosting, APK releases, FCM, or production data.
- Do not deploy the DevStudio Worker, apply D1 migrations, upload source/backup payloads, enable AI, or dispatch Staging until the relevant gates below are satisfied. The user authorized the source-migration sequence in principle; B2 upload remains blocked by the no-delete key requirement and Dropbox copy is pending.
- Keep production locked. Every change to authoritative source must remain reviewable and must not be applied directly from the browser.

## Feature readiness matrix

| Feature | Present in source | Verified today | Remaining work before operational use | Current safe state |
|---|---|---|---|---|
| Login, identity, session | Worker-side Firebase Identity Toolkit proxy, UID allow-list, short-lived HttpOnly session, CSRF/origin controls, dedicated auth rate limiter | Local source removes the owner email from browser code; 218 Worker tests and foundation validation pass. Live Worker is not yet updated and still needs the owner-email Worker secret. | Set `DEVSTUDIO_OWNER_EMAIL` as a Worker secret; deploy only after review; then verify login, password reset, verification resend, email-change flow, logout/CSRF, expiry and deployed source identity. | Keep current live login until the new secret and Worker revision are verified; do not rotate UID or credentials. |
| Dashboard and navigation | Responsive dashboard, project views, status panels, menus | Live dashboard opens normally. Owner deferred minor damaged symbols for later UI cleanup. | Connect only to verified metadata; distinguish unavailable, locked, empty, and failed states; repair symbols later as a separate UI-only task. | Display truthful locked/empty states; no simulated success. |
| Project registry | Read-only project and membership API; Android/Website views | Code and tests exist; live API depends on API flag, D1 and rate limiter. | Confirm project rows/memberships and resource-level authorization in a controlled authenticated test after API gates. | Read-only and feature-gated. |
| Code Studio | Revision metadata and read-only source listing; local isolated editor prototype exists outside authoritative source | A read-only, membership-scoped change-request metadata API now exists and is covered by tests; patch write/review endpoints are not active; local editor server is stopped. | Implement disposable workspace, file tree/search, safe create/rename/delete, syntax-aware edit, unified diff, risk labels, patch submission/review endpoints, immutable revision + manifest, tests, and rollback-by-new-revision. Connect the metadata list to the UI only after the schema migrations are approved and applied. Never write directly to source folders. | Read-only; no source connection or write-back. |
| Generator | Approved document templates and deterministic local preview | Three fixed v1 templates (README, change plan, acceptance checklist) render bounded text previews in the browser; no file writes, shell, upload, or commit. | Template registry governance, generated-file inventory and secret/path checks, diff review, approval, and immutable revision save remain unimplemented. | Preview-only; no arbitrary commands. |
| Build Center — request and queue | Fixed targets and API job request/metadata path; UI can submit a request when API is enabled | Request admission is implemented, but response explicitly reports dispatch disabled pending private source vault. No real runner job is dispatched end-to-end. | Complete private source intake, immutable verification attestation, one-time ticket flow, runner OIDC trust, artifact-vault write-back, status callbacks, cancellation/timeouts/concurrency and synthetic full lifecycle. | Job dispatch disabled. |
| Website Staging | Manual-only/default-off workflow; immutable source verification and no-network build sandbox contract/tests | Workflow and regression tests exist; no synthetic end-to-end staging acceptance has been run. | Verify live D1 prerequisites, private artifact vault/key, OIDC identities, exact source bundle and a synthetic canary; run staging only after a separate approval. | Manual-only/default-off. Production unaffected. |
| Android Group Staging | Offline-only isolation contract and source verifier | Blocked: exact-revision offline dependency capsule and independently verified digest-pinned Android sandbox image are missing. | Prepare capsule from the exact local source revision; verify every artifact hash; verify sandbox publisher/digest/SDK/JDK; run offline Group-only build; assert package `com.palapa.toserba.group`; unsigned artifact only. | No Android staging workflow dispatch; no online Gradle resolution. |
| Backup & Restore | Paired local snapshot, encrypted source bundle, manifest verifier, B2 v4 uploader/read-back and restore runbook | `CURRENT-20261214` local restore point PASS (163 files: 104 Android + 59 Website). A separate sanitized migration bundle PASS (151 files: 92 Android + 59 Website), AES-256-GCM auth tag, ZIP integrity, manifest, current source hashes and secret scan verified. Bundle SHA-256 is pinned in the local transfer script. No source upload to B2 or Dropbox yet. | Replace B2 key because it has `deleteFiles=true` and the wrong `source-transfer/` prefix; require exactly list/read/write on the Worker prefix `devstudio/source/`, with no listAll. Then upload ciphertext, download by file ID, verify full SHA-256 and restore to an empty directory. Create Dropbox independent copy after a supported transfer route is available. | Local source and encrypted bundle verified; external dual-copy backup incomplete; no source overwrite or billing.
| Storage and quota | Private B2 bucket, dedicated prefix and Dropbox destination exist; native API v4 transfer scripts prepared | B2 auth, bucket ID/name, `source-transfer/` prefix and list/read/write were validated in the owner-controlled session; Worker vault requires `devstudio/source/`, and strict preflight found `deleteFiles=true`. The current key fails both prefix alignment and least privilege, so upload is blocked. Last recorded B2 account check (2026-12-15): 10 GB allowance, 141 MB used, $0 storage/download caps, download usage 0/1 GB; Class D not confirmed. Dropbox `/DevStudio-Backups` last listed empty; last recorded free quota ~1.9 GB. | Create a new B2 key restricted to `devstudio/source/` with only listFiles/readFiles/writeFiles, no deleteFiles/listAllBucketNames; retain no-billing caps. Upload and verify only after strict preflight passes. Dropbox encrypted copy remains pending. | No source payload uploaded yet. Stop if payment/billing is requested.
| Security Center | Read-only coarse security posture endpoint and UI | Anonymous access is denied; authenticated live endpoint acceptance is not recorded. | Verify live endpoint with authenticated session; verify no secrets/UID/email/raw diagnostics exposed; confirm rate-limit behavior and current config without changing it. | Read-only; no provisioning or activation. |
| Activity Log | Read-only audit-event query and UI | Query/API and pagination exist; persistent append-only ingestion is not active. | Implement server-side audit ingestion for every accepted mutation and lifecycle transition; bind actor/project/resource/revision; redact secrets; prevent client-supplied false events; test ordering, pagination and immutability. | Read-only; do not imply complete audit history. |
| Release Center | Read-only query for verified successful Staging candidates | Query and tests exist; no verified staging artifact is currently available. No publish endpoint exists. | After staging is proven, add separate release metadata, independent approval, exact artifact/signing/version/package/hash validation, and controlled publish workflow. | Read-only; no GitHub Release, APK publication, FCM send or production deploy. |
| AI Assistant | Consent-gated UI and Worker handler; per-UID/per-IP rate limiting | AI intentionally disabled; no AI request has been dispatched in current activation cycle. | Verify Cloudflare Workers AI model availability and free quota, data privacy/retention, prompt-history disclosure, per-message consent, daily limit and fail-closed overage behavior; obtain separate owner approval. | `AI_ENABLED=false`; no paid provider/fallback. |
| Production governance | Role model and approval policy | Production paths are not enabled. | Add independent approver distinct from requester, immediate final confirmation, immutable revision/artifact binding, rollback reference and complete audit trail; test denial cases. | Permanently locked until explicit approval. |

## Dependency order â€” execute in this sequence

### Gate 1 â€” Runtime and access acceptance
1. Confirm the authenticated owner session resolves to the existing authorized UID and admin role without exposing cookies or tokens.
2. Test logout revocation, CSRF rejection, session expiry, and anonymous static/API denial.
3. Reconcile the deployed Worker revision against the reviewed source without deploying merely to force a match.
4. Configure the server-side owner-auth secret and dedicated limiter, deploy the reviewed proxy, then verify login and recovery against the existing Firebase UID without exposing the email to the browser.

### Gate 2 â€” Free-tier and storage assurance
1. Confirm Workers Free and Firebase Spark remain active with no payment method or billing activation.
2. Replace the B2 key: the current key includes `deleteFiles`; the upload gate requires only list/read/write, exact bucket/prefix, and no `listAllBucketNames`.
3. Use the last recorded B2 zero-cap/free-tier and Dropbox free-quota evidence; re-check only if the account or plan has changed.
4. If any check requires billing, a payment method, a paid tier, or an upgrade, stop and leave the feature locked.

### Gate 3 â€” Paired source backup and restore
1. Inspect the Website working tree and preserve every dirty/untracked file.
2. Freeze exact Android and Website revisions; record Android source fingerprint and Website commit plus dirty-state record.
3. Create one paired immutable snapshot with per-file hashes, archive hash, and exclusions.
4. Test upload/download/hash equality in both independent providers only after Gate 2; restore into new empty directories and test rollback/failure isolation.
5. Update the single `CURRENT-VERIFIED` pointer only after every check passes. Keep immutable prior revisions for rollback.

### Gate 4 â€” Private source intake and verified revision
1. Reconcile live D1 ledger and backup/rollback before considering candidate migrations 0011â€“0013.
2. Verify the separate source-vault key has only the required bucket/prefix capabilities and no delete permission.
3. Run a harmless synthetic canary, verify provider read-back hashes and quota ledger, then prove replay and incomplete inventory are rejected.
4. Keep the source owner lock and all operational flags disabled until this evidence is complete.

### Gate 5 â€” Staging pipelines
1. Website: validate immutable source, OIDC job admission, no-network sandbox, artifact upload/read-back and cleanup with a synthetic fixture.
2. Android: produce exact-revision dependency capsule and independently verified sandbox image; prove offline Group-only build and package identity.
3. Require all tests and artifact hashes to pass. Staging artifacts remain private and unsigned where specified.

### Gate 6 â€” Code Studio, audit and Release Center
1. Implement patch review and immutable revision creation in a disposable workspace.
2. Add append-only server-generated audit events for each accepted state transition.
3. Show only verified Staging artifacts in Release Center.
4. Keep publishing separate from build and require independent approval.

### Gate 7 â€” AI and production approval
1. Keep AI off until the free-tier, privacy, retention, quota and consent checks are complete and approved.
2. Keep Production locked until same-revision Staging acceptance, independent approver, rollback and immediate final approval are implemented and tested.

## Acceptance evidence required before declaring the platform ready

- Authenticated dashboard: correct owner role; session remains valid; logout invalidates it; CSRF/cross-origin attempts fail.
- No secret, password, ID token, cookie, signing key, source file or personal data appears in browser storage, logs, GitHub, or public artifacts.
- Paired Android+Website snapshot: source identities and all file/archive hashes match in B2 and Dropbox; restore succeeds in a new empty directory; failed restore leaves current source unchanged.
- Source intake: exact manifest/archive hashes, safe ZIP screening, one-time tickets, OIDC identity, quota accounting and provider read-back evidence all pass.
- Website Staging: synthetic build, tests, sandbox, private artifact upload/read-back and cleanup pass without production side effects.
- Android Staging: offline-only build, package exactly `com.palapa.toserba.group`, unsigned artifact, exact source/capsule identity and checksum pass.
- Code Studio: patch diff/review, tests, immutable revision save and rollback-by-new-revision pass without writing to authoritative source.
- Activity Log: every mutation is server-recorded, immutable, minimized and paginated.
- Release Center: only same-revision verified Staging candidates appear; no publish action without separate approval.
- AI: remains disabled unless every consent, privacy and no-billing gate passes.
- Production: denied by default and cannot be reached through a staging or build action.

## Explicitly not completed by this preparation document

This matrix does not perform a Worker deployment, D1 migration, source transfer, storage upload, staging dispatch, build, release publication, FCM notification, Firebase change, AI invocation, production deployment, or AsetTrack source/data change. Each remains behind its own evidence and approval gate.

### 2026-12-16 source-vault execution addendum

- **Backup & Restore:** local paired restore point PASS (163 files). Separate encrypted migration bundle PASS: AES-256-GCM authentication, ZIP/manifest integrity, Android 92-file and Website 59-file tree hashes, current source match, and high-confidence secret scan. Bundle SHA-256 is pinned in local transfer scripts. Worker and local B2 read-back paths use Native API v4; a regression test rejects `deleteFiles`. B2/Dropbox uploads and external restore tests remain incomplete.
- **B2 storage gate:** authentication, target bucket/prefix, and list/read/write were validated in the owner-controlled session. Strict preflight found `deleteFiles=true`, and the current prefix `source-transfer/` differs from Worker-required `devstudio/source/`; this is a hard FAIL. Require a replacement key with exactly `listFiles`, `readFiles`, `writeFiles`, no `deleteFiles`, no `listAllBucketNames`, and the Worker prefix. Native API v4 upload/read-back helpers are prepared but not run.
- **Free-only gate:** last recorded B2 check (2026-12-15) showed 10 GB allowance, 141 MB observed use, $0 storage/download caps and 0/1 GB download usage; Class D was not confirmed, but planned calls use Class A/B/C. Last recorded Dropbox Basic free quota was approximately 1.9 GB; `/DevStudio-Backups` was empty. No billing/payment action is authorized.
- **Execution authority:** user authorized the source-migration sequence in principle on 2026-12-16. This does not waive the no-delete key, no-billing, checksum/read-back or clean-restore gates.

The GitHub Actions B2 preflight is now manual-only and read-only, using Native API v4 with a separate bucket-restricted `listFiles`-only inventory key (no filename prefix). It does not upload, download, hide, overwrite or delete objects; it does not receive the source-vault read/write key.
