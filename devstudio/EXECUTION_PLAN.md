> **Current status authority (2026-12-16):** See [CURRENT_PROJECT_STATUS.md](./CURRENT_PROJECT_STATUS.md). This file contains historical checkpoints and/or a feature plan; older statements that conflict with the current status are superseded. Do not treat historical inventory or test claims as live acceptance.

# PALAPA DevStudio + AsetTrack — Execution Plan and Running Log

## EXECUTION UPDATE — 2026-12-16 (reference-document reconciliation)

- PR #187 merged after foundation validation run #49730732350 completed SUCCESS. Merge commit: `266a3b45d3839dd39fa88b075e4d22e0969cf8ea`.
- Current runtime/security addenda were added to `ACCESS_DEPLOYMENT_GATE.md`, `CLOUDFLARE_PROVISIONING_RUNBOOK.md`, `API_CONTRACT.md`, and `SECURITY_AND_ACCESS_MODEL.md` to mark old D1/Worker inventory statements as historical and align current checked-in configuration with live probes.
- Private DevStudio workspace branch `devstudio-sync-main-20261216` was fast-forwarded and verified clean at the same `266a3b45d3839dd39fa88b075e4d22e0969cf8ea` commit as `origin/main`. No Android/Website authoritative source files were changed.
- Current verified docs PRs #184, #185, #186 and #187 are merged. No deployment, D1 migration, storage upload, billing activation, AI activation, Staging dispatch, AsetTrack source/data change, APK publication, or FCM send occurred.
- The username-to-Firebase-email mapping has been removed from the local login page source. A Worker-side Firebase Identity Toolkit proxy now handles login and recovery using `DEVSTUDIO_OWNER_EMAIL` plus a dedicated 10/minute `AUTH_RATE_LIMITER`; local suite passes 218/218. Live deployment and Worker-secret setup remain outstanding, so do not claim the live login flow is remediated yet.

---

## EXECUTION UPDATE — 2026-12-16 (after baseline audit)

- PR #184 (authoritative baseline and blockers) merged after its final validation run #49729060674 completed SUCCESS. Merge commit: `f3094a280c324b3316a71173349fa330ebfe3e4c`.
- PR #185 (README correction) merged after validation run #49730279944 completed SUCCESS. Merge commit: `c97cfa35c99a250ea33d2e479d202e6e693ec8c1`. The README distinguishes configured D1 binding from unverified remote D1 state and records the locked Worker. The client-side owner-email mapping remediation is now implemented locally as a server-side proxy; deployment remains gated.
- Private DevStudio repository workspace on SPVLT2 was refreshed from canonical `origin/main` onto branch `devstudio-sync-main-20261216`. Final local HEAD and `origin/main` both equal `c97cfa35c99a250ea33d2e479d202e6e693ec8c1`; working tree is clean. This refresh changed only the isolated DevStudio control-repository workspace. Authoritative Android and Website source folders were not changed.
- Re-ran the DevStudio Worker unit suite from the refreshed workspace: 203 tests passed, 0 failed.
- SHA-256 fingerprints of the refreshed production and example Wrangler files were recorded locally: production config `E1C4943FEA94B8003B6B88C16B33B80097A0A447CC44009F4B361AA21C76CDA8`; example config `744E521B576F1504734B972FED2AA8FD9AB7E71ADCB28162217486E1D2614B17`.
- No Worker deployment, D1 provisioning/migration, storage upload/deletion, billing change, AI activation, Staging dispatch, AsetTrack source/data change, APK publication, or FCM send occurred.
- Next safe implementation item: design and test a server-side username-to-Firebase-identity mapping so the owner email is no longer embedded in `devstudio/pages/login.html`. Preserve existing Firebase UID and recovery behavior; do not deploy until runtime and no-billing gates are verified.
- Owner-side evidence still needed before infrastructure operations: Cloudflare Workers Free/no-payment and deployed revision; remote D1 existence/migration ledger; B2 spending cap/Class D/key scope; Dropbox plan/quota; authenticated Firebase login/session acceptance.

---

## CURRENT AUTHORITATIVE BASELINE — audited 2026-12-16 (Asia/Jakarta)

This section supersedes older status statements below wherever they conflict. Older checkpoints are retained as historical evidence; do not use them as the current state without re-verification.

### Repository and branch authority
- Canonical control repository: `firnandabagus01-hub/asettrack-deploy-runner-`; canonical branch: `main`.
- Audited main baseline: `3c445d5da5c13c8405831264de2fab605696a5c9` (merge of PR #183).
- Main validation run #49727026676 completed SUCCESS. All four jobs passed: workflow/actionlint validation, Website + Worker + Firestore emulator/browser checks, Android Group release-source compile/unit/lint checks, and exact-source-commit consistency verification. This is CI validation, not a production deployment or APK publication.
- PR #183 is merged. It removed the broad `push: branches: [main]` trigger from AsetTrack APK FCM notifications. Manual dispatch, 15-minute scheduled polling, and successful AsetTrack Website workflow completion remain. The merge push did not start the FCM workflow.
- `devstudio-review-mainline-v2` is divergent from main: it has 83 commits not in main and is 143 commits behind main. Do not merge it into main or treat it as the source of truth. Review its unique commits only if a specific missing change is identified.
- Legacy PRs #36, #44, and #45 remain open on older foundation branches. They are not evidence of missing functionality and must not be merged without comparing against current main; close or retain only after an explicit stale-PR review.

### Actual capability status
- Dashboard/login/navigation and the responsive PALAPA UI exist in the DevStudio source. Firebase project `palapa-devstudio`, Email/Password identity, Firestore UID allow-list and owner role were previously configured and the owner previously reached the authenticated dashboard. Current live login/session acceptance has not been re-run in this audit. Live anonymous probes on 2026-12-16: `/` with browser `Accept: text/html` returns 302 to `/login`; `/login` returns 200; `/whoami` and `/api/v1/security/status` return 401 without a session. This matches the intended anonymous gate; it does not prove a fresh authenticated login.
- Worker-first static routing, signed short-lived session, same-origin/CSRF checks, deny-by-default routes, authenticated read-only metadata/security endpoints, and regression tests exist in source. Operational APIs remain feature-gated; dashboard UI presence does not mean online editor/build/backup actions are active.
- Online Code Studio source editor, patch write/review API and authoritative-source write-back are NOT active. A separate private local Code Studio workspace on the Windows host exists; its draft/preview/apply workflow passed earlier tests against a workspace copy without changing authoritative source hashes. The local editor server is currently stopped: no listener was found on port 8765 and no Node process was running during this audit.
- Read-only project/revision/job/audit metadata surfaces are implemented behind API, D1 and rate-limit gates. Persistent append-only audit ingestion is NOT active.
- Release Center is read-only for verified successful Staging candidates. No release-publish endpoint, APK publication, GitHub Release creation, FCM send, or Production deploy is enabled by this feature.
- Security Center is a read-only coarse configuration view. It does not provision, migrate, upload, build, or deploy.

### Worker identity and infrastructure reconciliation
- Production `devstudio/worker/wrangler.toml` names the Worker `palapa-devstudio`; `wrangler.toml.example` still names `palapa-devstudio-api`. Live GET to `https://palapa-devstudio.firnanda-bagus01.workers.dev/health` returns `{service: palapa-devstudio-api, status: locked}`; the `palapa-devstudio-api.firnanda-bagus01.workers.dev` hostname itself returned Cloudflare error 1042. Therefore the reachable hostname is `palapa-devstudio`; `palapa-devstudio-api` is the current internal health label/example name, not a confirmed second active endpoint. Do not create or deploy a second Worker. Reconcile the name/example and exact deployment revision in the owner dashboard before any deployment.
- The production Wrangler file currently contains a D1 binding named `DB` for `palapa-devstudio-meta` and a native `API_RATE_LIMITER` binding. This supersedes older statements that these bindings were absent from the checked-in config. However, current remote D1 existence, live migration ledger, rate-limiter binding health and current Worker deployment revision were NOT verified through the available read-only Cloudflare connection.
- Migrations 0004, 0005 and 0011–0013 still require reconciliation against the actual remote D1 ledger and a recoverable backup. Do not apply migrations or run the D1 provisioning workflow until the exact Free/no-billing status, remote ledger, rollback and owner approval are independently confirmed.
- Existing Cloudflare integration tokens currently report no zones visible; that is not evidence that Workers are absent. The current connection does not expose a usable Worker/D1 account inventory or billing-plan verification.
- Current live Worker is reachable and reports `status: locked`; `/login` returns 200, which also shows the required public Firebase config and a `SESSION_SECRET` satisfying the code's minimum-length configuration check are present (the secret value was not read). This does not verify the current Worker code revision equals main, successful Firebase sign-in, session issuance, or authenticated dashboard/API behavior. Do not call DevStudio fully operational or deploy based on health alone.

### Cloud-first source architecture and migration status
- Target architecture: Android and Website source become authoritative in the private cloud vault after verified migration. PC is used for initial intake/recovery only. GitHub remains automation/control-plane only; never commit application source, signing keys, user data or production exports to a public repository.
- Windows host SPVLT2 was online and operational during this audit (SentinelX Free host slot). The isolated DevStudio repository workspace is clean on branch `docs/devstudio-progress-checkpoint-20261215`, commit `6e53367d0abd`; it is a historical workspace branch, not canonical main.
- A fresh read-only comparison on 2026-12-16 confirms that the local `devstudio-repo-work` snapshot is stale relative to the audited GitHub baseline: its `devstudio/worker/wrangler.toml` lacks the D1 `DB`, AI, and native `API_RATE_LIMITER` bindings present in the PR #184 source. Do not deploy from that local snapshot or treat it as the current configuration; reconcile it only through a reviewed, checksum-verified workspace refresh. This does not establish that the remote D1 database exists or that the live Worker uses this configuration.
- The private workspace contains separate Android and Website working copies plus encrypted source-transfer tooling. Its source manifest dated 2026-12-15 records Android 92 files / 3,287,479 bytes / tree SHA-256 `0d8a112174e5b4bc8207a9f6390d14dcb62b8c47832b50a3bdccc9870e840840`; Website 59 files / 1,681,134 bytes / tree SHA-256 `da3ee605524ce1b5f63abffcfc7be4adb5813151655b9e59feb987c73afa4f56`. These are historical snapshot fingerprints, not proof that current source has not changed.
- The authoritative Website working tree is dirty: branch main at HEAD `76170edf4eee61141457a2133207084329273142`, with 11 modified tracked files and many untracked backup/audit files. Preserve it exactly; do not reset, clean, overwrite, or transfer it until the owner reviews and approves a new immutable snapshot.
- The authoritative Android source directory is not a Git repository. Its identity must be represented by a verified file-tree manifest/checksum, not an invented Git commit.
- Existing local verified backup directory `CURRENT-20261214` contains Android and Website ZIPs plus manifest and restore-verification metadata. Its aggregate verification record is dated 2026-12-15 and records source ID SHA-256 `68AA98B43197578EBF7328A918829B513E7BC0F7E7AF6910744A8CB6455BE6F1`, Android 104 files and Website 59 files; both archive restore tests, Android Group compile/unit tests, Website 53 unit tests/lint/build and Firestore/Auth emulator tests are marked PASS. Website had 52 dirty entries at snapshot time. Treat it as the last locally verified paired snapshot (not a 2026-12-16 refresh), and do not assume it exactly matches today's dirty working tree without comparing file hashes. The aggregate record marks browser E2E PASS, but the Website-local `current_verified/manifest.json` separately records browser E2E BLOCKED because Playwright was unavailable; retain this discrepancy and rely on the fresh main CI browser E2E pass for current automated coverage. This local snapshot has no verified Dropbox copy; the aggregate manifest says no B2 upload was performed for that snapshot.
- The private Code Studio workspace is separate from the authoritative source folders. Changes in it must remain drafts until reviewed and explicitly exported; no source-of-truth files were modified by this audit. At audit time, port 8765 had no listening process and no Node process was present, so the local editor server is currently stopped even though its prior draft/preview/apply tests passed.

### Build and Staging evidence
- Encrypted local-source workflow is present and uses GitHub-hosted public runners. Combined run #49546943936 successfully downloaded and hash-verified the encrypted source bundle, verified B2 bucket-scoped credentials, uploaded the encrypted current backup and verified B2 read-back, decrypted only on the ephemeral runner, and completed Website install/lint/tests/build. The overall run failed at the Android Gradle task; no build artifact was uploaded from that run.
- Android-only run #49552550737 subsequently succeeded: `:app:testGroupDebugUnitTest` and `:app:assembleGroupRelease` passed. The inspected APK was package `com.palapa.toserba.group`, versionName `2.1.1`, versionCode `39`, signed with a one-run NONPRODUCTION ephemeral test certificate. It is TEST-ONLY and cannot update a production-installed app; do not distribute, publish or send FCM for it.
- The latest main CI run #49727026676 validates current Android Group source compilation/unit/lint, but does not create or publish an APK.
- Website Staging workflow exists but is manual-only and default-off, with owner activation lock and OIDC/offline sandbox/private artifact write-back controls. No staging dispatch has been approved or run.
- Android Group Staging remains blocked by reproducible dependency-capsule and independently verified sandbox-image prerequisites. Do not allow online Gradle resolution as a workaround.
- Build Center dashboard does not yet dispatch and track real jobs end-to-end. The manual encrypted-source workflow is a separate automation path, not proof that the dashboard Build Center is operational.

### Backup and storage evidence
- Private B2 bucket `palapa-devstudio-vault` exists; harmless upload/download/SHA-256 smoke test passed. The combined run above also verified an encrypted backup upload/read-back. This is not an end-to-end dual-provider backup/restore acceptance test.
- Historical local notes record B2 storage/download spending caps at $0, but Class D transaction exposure and current key scope/spending controls have not been re-verified in this audit. Never delete objects or versions as part of a test.
- Dropbox account identity was confirmed; `/DevStudio-Backups` was listed directly and is empty. The connected Dropbox tools do not expose current plan/quota usage, so remaining free quota is not verified now. No Dropbox backup payload has been uploaded.
- Therefore, a complete current dual-copy backup is NOT verified. Existing local `CURRENT-20261214` restore point and B2 smoke/ciphertext read-back evidence must not be overstated as a current B2+Dropbox verified snapshot.
- Full restore through the DevStudio dashboard is not implemented. Restore scripts and manifest/archive verification tests exist, but end-to-end current dual-provider restore and interrupted-restore acceptance remain incomplete.

### AI status
- AI is deliberately locked: `AI_ENABLED=false` in both tracked Worker configurations; PR #182 merged this default-off gate and regression test.
- Frontend per-message consent, explicit disclosure of context sent, clear-history behavior, Worker-side `consent: true` enforcement, and native UID/IP rate limiting have been implemented and regression-tested.
- Intended provider is Cloudflare Workers AI (Gemma model), not GPT-6. Current no-billing allocation/overage behavior and account eligibility have not been verified. Do not enable AI, connect a paid provider, add payment details, or fall back to a paid model.

### Current blockers and next execution order
1. Reconcile Worker identity/name (`palapa-devstudio` vs example `palapa-devstudio-api`), live deployment revision, endpoint, secret-presence (without reading values), and Workers Free/no-payment status in the owner Cloudflare dashboard. No deployment yet.
2. Reconcile remote D1 database existence and exact applied migration ledger against migrations 0001–0013; verify backup/rollback and Free/no-billing status. No D1 provisioning/migration yet.
3. Review the dirty Website working tree and establish a new immutable paired Android+Website snapshot without changing either source folder. Android requires file-tree identity; Website requires explicit review of tracked/untracked changes.
4. Verify B2 spending controls, Class D exposure and dedicated least-privilege key; verify Dropbox plan/quota through owner-visible account controls. Keep Dropbox folder empty until verified.
5. Complete an independent B2 + Dropbox upload/download/hash comparison and restore-to-new-empty-directory test before marking a snapshot VERIFIED.
6. Finish Code Studio online read/diff/revision workflow and secure review API; keep authoritative writes approval-gated.
7. Finish real Build Center dashboard dispatch/status/artifact integration. Website Staging remains default-off until D1, artifact-vault, OIDC and synthetic end-to-end gates pass; Android Staging remains blocked by its offline dependency capsule/sandbox image.
8. Activate persistent append-only audit ingestion and wire dashboard Activity Log to real events.
9. Keep Release Center read-only until separately approved publication workflow and signing/release identity gates exist.
10. Keep AI disabled until current provider no-billing eligibility, privacy/retention, quota and fallback behavior are verified and the owner separately approves activation.
11. Production deployment, source migration, signing-key use, release publication, FCM send, billing activation and all AsetTrack production changes remain separate explicit-approval actions.

### Hard constraints (unchanged)
- Free services only; no billing activation, payment method, paid trial, paid model, paid runner or self-hosted runner.
- Firebase project `palapa-devstudio` only for DevStudio; never reuse AsetTrack production Firebase `palapa-toserba`.
- Never change AsetTrack production source, data, Worker, B2 bucket, Dropbox `/AsetTrack-Backups`, DNS, APK release or FCM configuration beyond the already merged trigger isolation.
- Cloud vault is the intended source of truth after migration acceptance; until then PC source is the temporary migration/recovery copy. GitHub stores automation, validation and release metadata only.
- No Production deployment, source migration, D1 migration, source upload, APK publication or AI activation without its own verified gates and explicit owner approval.

---


Updated: 2026-12-16 (Asia/Jakarta)
Control repository: `firnandabagus01-hub/asettrack-deploy-runner-`
Historical baseline main commit at the 2026-12-15 checkpoint: `a1c39b458c3cd8163e9e84dde79d98a975e5ab1e` (superseded by the authoritative 2026-12-16 baseline above).

Plan documentation PR #47 was merged on 2026-12-14; resulting commit: `70812795daf73d472bc31978b033ecbf597e5ae6`.

## Operating protocol
- Inspect current state before every action.
- If a task is already successful with current evidence, mark VERIFIED and skip it.
- If a task is in progress, monitor the existing run; never create a duplicate.
- If a task fails, preserve its run ID, exact error, and evidence; do not repeat the same failed operation blindly. Continue independent work.
- A task blocked by missing permissions, credentials, online host, quota evidence, or a required owner action is marked BLOCKED and does not stop independent tasks.
- Never add billing, payment methods, paid trials, paid AI, paid runners, or self-hosted runners.
- Never expose secrets in chat, repository, logs, or artifacts.
- Do not modify AsetTrack production data/services during DevStudio work.
- Production deployment, source migration, and release publication remain behind their own explicit approval and security gates.

## Latest consolidated progress — 2026-12-16

- [x] PR #163 merged: atomic staging job admission, OIDC run binding, and private artifact upload identity.
- [x] PR #164 merged: runner failure reporting no longer depends on artifact-vault configuration.
- [x] PR #165 merged: dedicated one-hour job-failure ticket; source and artifact tickets remain short-lived.
- [x] PR #166 merged: manual-only, default-off Website staging workflow with digest-pinned, no-network build sandbox and private Worker artifact write-back.
- [x] PR #167 merged: exact Website staging OIDC workflow identity documented.
- [x] PR #168 merged as `4340b05dc59d29c1e7b23a93f33c5d4824197ca9`; CI run #49690295132 passed. Android Group offline isolation contract and fail-closed CI gate are now in main. No Android workflow is created until an exact-revision dependency capsule and independently verified Android sandbox image exist.
- [x] PR #169 merged as `b3e29d465699f703c0d64937bf3bc0985255cce7`; CI run #49691230509 passed. Workers AI now requires native edge rate limiting by both authenticated UID and client IP, in addition to the existing per-isolate user limit; missing/failed limiter denies inference. AI login documentation was reconciled to Email/Password.
- [x] Latest main commit verified: `b3e29d465699f703c0d64937bf3bc0985255cce7`.
- [ ] Do not describe DevStudio as fully operational: Worker deployment of latest main has not been authorized or performed; current live deployment identity, Workers Free/no-payment state, and live session/AI behavior still need owner-dashboard/runtime verification.
- [x] PR #171 merged as `072c044267b93571fd6e23143712eab3ee4887fc`; CI run #49691955829 passed. The guarded D1 provisioning workflow now derives the complete migration set from the checked-out schema, checks the remote migration ledger is a valid prefix before applying anything, and requires an exact post-apply ledger match. It also requires separate explicit confirmation that the live ledger and recoverable backup were reconciled. No live D1 migration was run.
- [x] PR #173 merged as `07a18118428aae12418bae63620b77b340dcaa1b`; CI run #49692521346 passed. D1 provisioning now has read-only GitHub repository permission and reports the database ID in the workflow summary; it cannot write configuration directly to `main`. Any Worker config update must use a separate reviewed PR. No provisioning or live migration was run.
- [x] PR #175 merged as `7ac53f1cbf9b09e18b3b5e08dfa8fad4e0bd1f68`; CI run #49694255652 passed. AI Assistant now requires fresh explicit consent for every message, accurately discloses that relevant conversation history may be sent with the current prompt, and its Clear action erases in-memory history, both text inputs, and consent state. No AI request was dispatched as part of this change; no Worker deployment occurred.
- [x] PR #177 merged as `03f3446db35f1fca44e89278333c15f16aff8010`; CI run #49695069108 passed. The AI Worker now requires `consent: true` in every request and rejects missing/false consent before calling Workers AI; frontend and regression tests follow the same strict payload contract. No Worker deployment or AI invocation occurred.
- [x] PR #178 merged as `ffae267e7677163d5919cf330e529b4e7154d54c`; CI run #49695185399 passed. Website staging regression tests now enforce the order of identifier validation, OIDC admission/ticket issuance, immutable source verification, lifecycle-disabled dependency acquisition, offline sandbox build, private artifact upload, and cleanup; they also guard token masking and private temporary files.
- [x] PR #180 merged as `a1c39b458c3cd8163e9e84dde79d98a975e5ab1e`; CI run #49695588750 passed. Frontend regression tests now require the explicit per-message AI consent payload, verify the checkbox gate, and ensure AI conversation history is not persisted in localStorage or sessionStorage.
- [ ] D1 migrations 0004, 0005, and 0011–0013 remain unreconciled against live D1; do not apply them automatically.
- [ ] Private artifact-vault bucket/key remains unprovisioned and unverified. Existing `palapa-devstudio-vault` is the source vault; do not reuse its credentials for the artifact prefix.
- [ ] Website staging workflow remains manual-only and default-off. Do not set `DEVSTUDIO_STAGING_BUILD_ENABLED` or dispatch a job before D1, artifact-vault, OIDC, and synthetic end-to-end gates pass.
- [ ] Android Group staging remains blocked by the dependency-capsule and sandbox-image prerequisites. Do not enable online Gradle resolution.
- [ ] Migrate Android and Website source to private cloud vault with inventory, SHA-256 verification, read-back and clean restore. Keep public GitHub free of application source, source ZIPs, signing keys and user data.
- [ ] No billing/payment method, paid service, production deployment, D1 migration, source transfer, or AsetTrack production change was performed in this work.

## Phase 0 — Verify completed work
- [x] PR #46 merged into `main`; merge commit `2bc07918fe0fb8138550417aea306c22f1d26988`.
- [x] Post-merge run #49410063806: website/Worker emulator + browser E2E passed.
- [x] Post-merge run #49410063806: Android Group compile/release identity checks passed.
- [x] Post-merge run #49410063806: workflow syntax/actionlint passed.
- [x] APK FCM run #49410063610 passed its `check-release` job.
- [x] Confirmed runs #49410063806 and #49410063610 produced no artifacts. The FCM run validates APK manifest/notification behavior; it is not an APK build or release.
- [x] Public-runner migration workflow parser issue was fixed in PR #50; validation run #49416407630 passed actionlint. Migration itself was not triggered and no source was transferred.
- [ ] Reconcile historical failed runs #49410060279 and #49411118914 only if the migration workflow is resumed. No step-level job evidence was available; do not rerun blindly.

## Phase 1 — Reconcile documentation and live infrastructure
- [x] PR #46 foundation merged; subsequent dashboard copy and auth hardening PRs #48–#59 merged.
- [x] Dedicated Worker deployment verified through GitHub Actions workflow run #49476223290 (run #12), conclusion SUCCESS, deployed from main commit `ddc5a1b1cb9c6805e08f87b8609277809cd60999`.
- [x] Firebase Email/Password sign-in, Firestore UID allow-list, and authenticated dashboard access were exercised successfully by the owner. The existing UID was preserved.
- [x] Runtime session issuance is operational: the owner reached the authenticated dashboard after the Worker accepted the Firebase session. No secret value was read or logged.
- [ ] Verify current Cloudflare Worker deployment ID/revision and Workers Free/no-payment status in the owner dashboard. Saved SentinelX Cloudflare tokens still report no zones visible; this does not prove the Worker is absent.
- [ ] Confirm billing/payment status directly in Cloudflare owner dashboard. Stop if payment or billing activation is requested.
- [x] Dropbox `/DevStudio-Backups` exists and is currently empty (fresh listing on 2026-12-15).
- [ ] Verify Dropbox plan and remaining free quota before any upload. Current Dropbox connector exposes no quota-inspection action.
- [x] B2 bucket `palapa-devstudio-vault` exists privately; a harmless upload/download/SHA-256 smoke test passed.
- [ ] Verify B2 spending caps/alerts and key scope before any source or build data is stored; current connector exposes no account/bucket spending-control inspection.

## Phase 2 — DevStudio authentication and security
- [x] Dedicated Firebase project `palapa-devstudio` is documented as Spark; Email/Password is enabled and existing admin UID retained.
- [x] Worker authentication scaffold, short-lived HMAC session, same-origin checks, deny-by-default routes, and automated auth tests exist in source.
- [x] PR #46 validation passed schema/dashboard/Worker boundary, Firebase auth + Firestore allow-list, pinned Wrangler bundle, and actionlint checks.
- [x] PR #49 added regression coverage for tampered session cookies, CSRF/logout, invalid Firebase claims, inactive/unsupported/mismatched allow-list entries, and oversized session payloads; CI run #49415734174 passed.
- [x] PR #58 added privacy-safe Firebase token and Firestore allow-list diagnostics; PR #59 normalized role strings and distinguished missing/non-string/unsupported role fields. Both PRs merged.
- [x] Owner successfully logged in after adding the exact lowercase Firestore field `role: "admin"` (String) to `devstudio_users/{uid}`; `active: true` (Boolean) retained. No email field is required for the UID-based allow-list.
- [x] Live anonymous route/static-asset probes: `/login` 200; browser navigation `/` 302 to login; `/whoami`, private assets, and build API 401; untrusted-origin `/session` 403; forged-cookie `/whoami` 401; forged-cookie `/logout` without CSRF 403.
- [ ] Complete live authenticated CSRF/logout and session-expiry checks with a controlled synthetic session fixture. PR #62 now covers expired, future-issued, over-15-minute, and duplicate-cookie sessions in automated tests; CI passed. Do not collect or log the owner's live browser cookie.
- [ ] Confirm no Firebase ID token, session cookie, OAuth secret, or session secret appears in logs, browser storage, repository, or artifacts.
- [ ] Keep operational APIs disabled until each endpoint has resource-level authorization, input validation, rate limits, audit logs, and immutable revision checks.

## Phase 3 — Build Center, Code Studio, backup, and source pipeline
- [ ] Connect dashboard status panels to verified read-only project/build metadata; do not display simulated success.
- [ ] Define fixed build targets for Android Group and website; reject arbitrary shell commands and mutable/unverified revisions.
- [ ] Implement reviewable cloud-workspace patch workflow; approved changes create immutable cloud revisions with audit evidence and never overwrite an active revision in place.
- [x] Define immutable source snapshot format with Android source fingerprint (Git unavailable), Website Git HEAD + dirty-state record, per-file SHA-256, archive SHA-256, and explicit secret/generated-file exclusions.
- [ ] Verify B2 and Dropbox quotas/cost controls; run harmless cross-provider upload/download/hash comparison before source use. Dropbox quota and B2 spending controls are not exposed by connected tools.
- [x] Verify restore to a new empty directory; both project archives extracted successfully and their restored copies passed build/test gates.
- [ ] Simulate an interrupted/failed restore and prove it cannot overwrite the current verified source.
- [ ] Complete one-time PC-to-private-vault source migration only after clean backup, free-tier/cost gates, exact inventory and SHA-256 checks, and explicit approval of the exact transfer; then prove independent read-back/restore and PC-independent workflows.

## Phase 4 — Staging and release verification
- [x] Website candidate snapshot: 53 unit tests PASS; lint 0 errors / 35 warnings; Vite build PASS with non-secret test placeholders; Firestore/Auth emulator 18 tests PASS; browser E2E 1 test PASS; release metadata validator PASS. Production App Check/live credentials were not used.
- [x] Android candidate snapshot: `:app:compileGroupReleaseKotlin` PASS and `:app:testGroupDebugUnitTest` PASS; applicationId verified as `com.palapa.toserba.group`, versionName `2.1.1`, versionCode `39`. No APK was built or published.
- [ ] Build and sign an Android Group release APK; verify signing identity, APK SHA-256, and install/update behavior only after signing-key backup and source gates are satisfied.
- [ ] Verify the exact same source revision and manifest before and after build; retain reproducible logs and artifact hashes.
- [ ] Run staging end-to-end tests for import, asset status, sync, notifications, offline behavior, and release update flow.
- [ ] If any gate fails, record the failure and continue independent work; do not publish the affected artifact.

## Phase 5 — Production gates
- [ ] Confirm all staging/security/cost gates pass.
- [ ] Obtain separate explicit approval for DevStudio production deployment or AsetTrack production deployment.
- [ ] Deploy only the named immutable revision through the approved GitHub-hosted workflow.
- [ ] Verify live health, login, authorization, static asset protection, and audit record after deployment.
- [ ] Keep rollback target and verified backup ready; never roll back to a mismatched Android/website snapshot.

## Latest continuation checkpoint — 2026-12-15 13:22 WIB
- [x] SentinelX host `SPVLT2` reconnected and is operational. Agent version `0.23.64`, Windows 11, host status operational; Windows service `SentinelX` is Running with Automatic start. No PC source files were modified by this check.
- [x] Confirmed the authenticated PALAPA DevStudio dashboard is reachable after the owner corrected the Firestore allow-list field name to lowercase `role`.
- [x] Verified GitHub deployment workflow run #49476223290: run #12, `workflow_dispatch`, SUCCESS, main commit `ddc5a1b1cb9c6805e08f87b8609277809cd60999`.
- [x] Rechecked Dropbox `/DevStudio-Backups`; it remains empty and listing is complete. No upload performed.
- [x] Inspected local source/backup metadata read-only. Android source folder is present and `_BACKUP_VERIFIED/CURRENT-20261214` exists; Dropbox staging folder contains only the two small verified-snapshot descriptor files. This is not yet proof of a complete cross-provider restore.
- [!] Website local working tree is dirty: multiple tracked files are modified and numerous untracked backup/audit files exist. Its `_backups/current_verified/manifest.json` records `workingTreeDirty: true`, browser E2E BLOCKED because Playwright was not installed, while its listed build, unit/emulator tests and production deploy checks were previously marked PASS. Preserve the working tree; do not clean, reset, overwrite, or transfer it.
- [!] Android production source directory is not a Git repository; do not assume it has a Git commit identity. Its current verified backup exists, but a paired Android+Website immutable snapshot is still outstanding.
- [!] SentinelX runs the Windows agent as SYSTEM. Git reported dubious ownership for the Website repository. A one-command `safe.directory` override was used only for read-only status; no global Git trust setting was changed. Android path is not a Git repository.
- [ ] Dropbox free quota remains unverified; no quota-inspection action is exposed by the current connector.
- [ ] Cloudflare integrations still report no zones visible to their tokens; Worker owner-dashboard billing/plan and deployment inventory require owner-side confirmation.
- [ ] B2 spending caps/alerts and key scope remain unverified; no corresponding management action is available.
- [ ] Dashboard currently labels the workspace as preparation mode; source connections, build queue, Code Studio, AI, backup/restore, and operational APIs remain inactive. Successful login is not equivalent to operational readiness.
- [ ] No source transfer, backup upload, AsetTrack production change, billing activation, or production deployment was performed during this checkpoint.

## Live Worker anonymous-route verification — 2026-12-15 13:26 WIB
- [x] Read-only live check from SPVLT2: `/login` returns HTTP 200.
- [x] Read-only live check with the required `Accept: text/html` header: anonymous `/` returns HTTP 302 with Location `/login`.
- [x] Read-only live check: anonymous `/whoami` returns HTTP 401.
- [x] The first root probe used curl's default `Accept: */*` and returned 401; this was not a Worker defect. Source and workflow both require `Accept: text/html` for browser navigation redirect. Re-tested with the correct header and confirmed expected 302. No application patch or deployment needed.
- [ ] Full live session tampering, expiry, CSRF/logout, cross-origin, and static asset test matrix remains outstanding.

## Additional live Worker access-control probes — 2026-12-15 13:27 WIB
- [x] Anonymous GET `/index.html`, `/assets/app.js`, `/api/build`, and `/favicon.ico` each returned HTTP 401; no private dashboard/static content or operational API was exposed.
- [x] Cross-origin POST `/session` with an untrusted Origin returned HTTP 403 before any token processing.
- [ ] Cookie tampering/expiry and authenticated CSRF/logout still require dedicated synthetic/session-aware tests; do not collect or log the owner's live browser cookie.

## Latest continuation checkpoint — 2026-12-15 13:55 WIB
- [x] SentinelX host `SPVLT2` online and used for read-only local inspection plus isolated restore/build/test operations. Windows source folders were not edited by test commands.
- [x] Verified current local source capture from the PC into a clean candidate snapshot; source ID SHA-256 `68AA98B43197578EBF7328A918829B513E7BC0F7E7AF6910744A8CB6455BE6F1`.
- [x] Candidate contains 104 Android source files and 59 Website source files (163 total). Android Git identity is unavailable; manifest records that fact and a deterministic source fingerprint. Website HEAD `76170edf4eee61141457a2133207084329273142`; working tree dirty with 52 Git status entries, of which all 17 non-generated/non-backup changed paths were included. Generated/cache/backup/secret files were excluded.
- [x] Candidate archives restored to a separate empty directory. Source file hashes and archive hashes were checked; zero secret-like files were found in the two source trees.
- [x] Android Group release compile passed; Android Group unit tests passed. Application ID is `com.palapa.toserba.group`, versionName `2.1.1`, versionCode `39`. No APK artifact was built or published.
- [x] Website unit tests: 53 passed, 0 failed. Lint: 0 errors, 35 warnings. Production build passed using non-secret test placeholders only. Release metadata validator passed (status states, nine-column Group template, XLSX and CSV/TSV support).
- [x] Firebase Auth + Firestore emulator tests: 18 passed, 0 failed. Browser E2E: 1 passed, 0 failed, including offline asset/photo reload and reservation-backed sync.
- [x] Replaced the previous generated-heavy local `CURRENT-20261214` snapshot with the new clean, tested source-only archives after staging and verifying both final SHA-256 values. New Android archive: 2,566,192 bytes, SHA-256 `89BED3BE4B3FDAE4E9511498443FEB8D59833B3A38AA1B929ECCA6F2E9992251`. New Website archive: 975,744 bytes, SHA-256 `1DC00DAD5B05EA192ECDD03D852047690246E2F54BF5941B4773048FE1F99E2F`. Manifest and restore-verification record are stored alongside them.
- [x] Confirmed GitHub deployment workflow uses `ubuntu-latest` public hosted runner; no self-hosted runner configured in that workflow.
- [x] Dropbox historical Android and Website archives were downloaded to PC, hashed against their historical snapshot records, extracted, and tested. They are not the same revision as the new local current snapshot and must not be treated as the current backup.
- [x] Dropbox `AsetTrack-Backups` and its signing-key files have no direct shared links in the connected account's link listing. However, a signing keystore and a small plaintext `Katasandi.txt` file exist in Dropbox. Contents were not read and files were not changed. Their removal/migration requires a safe owner-approved handling plan; preserve the signing key to avoid breaking future app updates.
- [ ] Dropbox free quota is not available through the connected Dropbox tools; no current source upload performed.
- [ ] B2 spending caps/alerts and key scope cannot be inspected through available tools; no source upload performed.
- [ ] Cloudflare saved integrations still report no zones visible. Owner dashboard confirmation of Worker plan/billing and deployment inventory remains required.
- [ ] Live authenticated session-expiry/CSRF tests remain pending; synthetic session boundary tests were added and passed in PR #62. Live owner cookies were not collected.
- [ ] Dashboard remains in preparation mode. Source connection, Build Center, Code Studio, AI, operational APIs, and production gates remain inactive.
- [x] Temporary restore/test folders were removed after the final canonical backup and records were verified; the canonical `CURRENT-20261214` backup remains in place.
- [ ] No source transfer to GitHub/Cloudflare/B2/Dropbox, no AsetTrack production changes, no billing activation, and no production deployment were performed.

## Current blockers and next independent work
1. Keep source uploads blocked until Dropbox free quota and B2 spending controls/key scope are confirmed.
2. Resolve the plaintext Dropbox password-file exposure safely; do not delete or rotate the signing keystore without a migration/rollback plan.
3. Verify Cloudflare Workers Free/no-payment status and current deployment details in the owner dashboard because saved tokens expose no zones.
4. Complete authenticated session expiry, CSRF/logout, and signed-cookie tests with synthetic test fixtures.
5. Complete staging tests for release signing/install/update and broader AsetTrack sync/notification workflows before enabling Build Center or Code Studio.


## Security continuation — 2026-12-15 (after 13:55 WIB)
- [x] Added synthetic HMAC-signed session tests in PR #62 for expired sessions, sessions issued more than 60 seconds in the future, sessions exceeding the 15-minute maximum, and duplicate session-cookie values.
- [x] PR #62 merged to `main` as `43027292b84fc3bfda9cb6356a138722587e9791`. GitHub Actions run #49486450453 completed SUCCESS; the workflow's `npm test`, schema/source-boundary validation, pinned Wrangler dry-run, and actionlint all passed.
- [x] Additional bounded live unauthenticated probes from SPVLT2: HEAD `/login` = 401; OPTIONS `/session` with untrusted Origin = 401; encoded path traversal to `/whoami` = 401; double-slash private route = 401. These requests exposed no private content and caused no state changes.
- [ ] Live authenticated logout/CSRF and session-expiry behavior still needs a controlled synthetic live session. The owner's live cookie/token was not accessed or logged.
- [x] No Worker runtime code or production configuration changed; no deployment, Firebase data change, AsetTrack source change, or billing action occurred.

- [x] Failed-restore isolation simulation on both canonical archives: intentionally truncated copies of the Android and Website ZIPs were rejected by extraction in separate scratch targets; each target's protected sentinel file remained unchanged, zero partial files were written, and both canonical archive SHA-256 values remained unchanged. Scratch folders were removed after verification.


## AsetTrack reservation investigation — 2026-12-15
- [x] Read-only review found that Android's `validateAndReserveAssetCode` and `syncAsset` reject a reservation whenever its referenced owner document exists and is not marked deleted, without checking whether that owner document still has the same `branchCloudId` and normalized `assetCode`.
- [x] Website `reserveAndroidAssetCode` similarly treats any different `assetDocumentId` as a conflict without checking whether the previous document still owns the same branch/code.
- [x] Firestore `firestore.rules` currently allows reservation-owner reassignment only when the previous asset document is missing or has `deleted == true`; this matches the conservative current behavior.
- [x] A temporary emulator-only regression test seeded a reservation whose previous owner document still existed but belonged to a different branch and had a different asset code. The current Website helper rejected it with `AssetCodeConflictError`; 19 of 20 emulator tests passed, and the single new test failed as expected. The temporary test file was removed. No production data was touched.
- [ ] This is a plausible explanation for an asset remaining pending if its reservation points to an existing document that no longer owns that code. It is not yet confirmed against the live reservation-owner document; that document was not read.
- [ ] A safe fix must align Android transaction checks, Website reservation helper, Firestore rules, and emulator regression tests. Preserve the hard block when the previous document is active and still owns the same branch/code. Do not deploy or alter live rules until the exact patch passes tests and receives explicit production approval.


## Reset-to-reservation path analysis — 2026-12-15
- [x] Confirmed `AppDatabase.clearOperationalData()` clears assets, maintenance logs, local conflict notifications, and `cloud_id_mappings`. It is called by both the reset cleanup in `AssetViewModel` and the Worker reset path.
- [x] Confirmed `CloudIdManager` creates a random UUID for an asset when no local mapping exists. After a local reset, re-imported assets can therefore receive new Firestore document IDs while old `branches/{branchCloudId}/assetCodes` reservations remain on the server.
- [x] Confirmed full manual sync calls `retryPendingAssets()` and then `uploadInitialSnapshot()`. The latter includes every local asset with `codeStatus == CONFIRMED`; when a reservation exists it requires `reservation.assetDocumentId == pending.document.id` and throws on mismatch. This initial-snapshot path does not inspect or reclaim a missing/deleted previous owner.
- [x] The regular `validateAndReserveAssetCode` and `syncAsset` paths have orphan-reclaim logic, but currently treat any existing, non-deleted previous owner as a conflict without checking whether that document still has the same branch and normalized code.
- [!] This creates a concrete reset/re-import mismatch path that can abort full manual sync when the local Cloud ID was regenerated and the reservation still points to an older Cloud ID. It is a strong candidate for the reported stuck asset, but live Firestore owner-document fields have not been inspected, so it is not yet confirmed as the exact live cause.
- [x] Website helper and Android reservation paths share the same nested reservation location `branches/{branchCloudId}/assetCodes/{reservationId}`; website emulator regression reproduced the stale-owner/different-identity rejection.
- [x] Read-only local search found no signing keystore file in the active Android or Website working folders. Preserve Dropbox `palapa-production.jks`; safe encrypted transfer of `Katasandi.txt` remains blocked by SentinelX's trusted-host policy.
- [ ] Required fix scope before release: align Android `uploadInitialSnapshot`, `validateAndReserveAssetCode`, and `syncAsset`; Website `reserveAndroidAssetCode`; Firestore reservation update rules; add tests for missing, deleted, stale-different-identity, and active-same-identity owners. Keep active same-branch/same-code ownership protected. No source or live rules were changed in this investigation.


## PALAPA DevStudio — modern private workspace UI — 2026-12-15
- [x] Replaced the former static preparation dashboard with a responsive PALAPA-branded workspace layout: sidebar navigation, topbar/account identity, environment badge, dashboard overview, project workspaces, activation milestones, and governance summary.
- [x] Added dedicated views for AsetTrack Android, AsetTrack Website, Build Center, Code Studio, AI Assistant, Backup & Restore, Security Center, and Activity Log. Each view clearly states which capabilities are not yet connected; no fake build counts, backup success, source connection, or audit events are shown.
- [x] Redesigned the private login screen with responsive brand presentation, accessible form/status layout, and retained Firebase Email/Password sign-in, email verification resend/change flow, and existing Palapa username mapping.
- [x] Added same-origin dashboard assets, responsive mobile navigation, server session verification via /whoami, role/email display, automatic redirect on missing/expired session, and CSRF-protected /logout.
- [x] Updated static asset CSP to allow only same-origin dashboard JS/CSS and same-origin API calls; login continues to receive a per-response nonce and Firebase identity endpoints from the Worker login handler.
- [x] Added UI regression tests and updated offline foundation validation to verify dashboard modules, private environment labels, session/logout controls, and restrictive headers.
- [ ] CI must pass before merge. No Worker runtime, Firebase configuration, allow-list, Cloudflare resource, DNS, or production deployment was changed.
- [ ] Cloudflare deployment remains blocked until the owner confirms Workers Free/no-payment status and deployment secrets/configuration can be verified without exposing secret values.
- [ ] Build Center, Code Studio editor, AI provider, backup API, and audit API remain preparation surfaces; backend workflows must be implemented and independently tested before activation.
- [ ] The DevStudio site URL remains a private/locked endpoint; this UI branch has not been deployed.


## UI merge and deployment gate — 2026-12-15
- [x] PR #66 "Redesign PALAPA DevStudio login and private workspace" merged to main as e9aff806bca82d01cffe0ca9146a308838839e05.
- [x] PR #66 DevStudio Foundation Validation run #49493801476 passed: foundation validator, Worker authentication/UI tests, pinned Wrangler dry-run, and actionlint.
- [x] New files on main: devstudio/pages/app.css, devstudio/pages/app.js, devstudio/worker/test/ui.test.js; updated login.html, index.html, and static security headers.
- [x] Dashboard includes all nine workspace areas and explicitly labels Build Center, Code Studio, AI, backup API, and audit API as not yet connected.
- [x] UI uses same-origin JS/CSS, Worker /whoami session verification, CSRF-protected /logout, 15-minute session expiry handling, and responsive mobile navigation.
- [x] Confirmed the dedicated Cloudflare integration palapa-devstudio-cloudflare-20261215 returns zero DNS zones. This does not prove Workers account deployment access or Workers Free status.
- [ ] Do not deploy until Workers Free/no-payment status and Worker secret/configuration readiness are verified without exposing secrets.
- [ ] Actual deployed login and responsive browser acceptance remain pending because the UI has not been deployed.
- [ ] Backend workflows for Build Center, Code Studio, AI Assistant, Backup & Restore, and Activity Log require their own implementation, no-cost resource validation, tests, and explicit activation gates.
- [ ] AsetTrack is only a managed project area inside DevStudio; AsetTrack source/sync investigation is not the active website redesign task.


## DevStudio routing and deployment acceptance hardening — 2026-12-15
- [x] PR #67 merged Firebase Email/Password and Firestore allow-list documentation; merge commit 4c32d059cc1004edd00fe64f068762dac1a378c6.
- [x] PR #68 merged authenticated API deny-by-default routing; merge commit a7e952eee0b2c055a8bb9d714534098163a48ff1. Authenticated requests to unimplemented /api paths and reserved auth routes with the wrong method now return 403 instead of reaching the SPA asset fallback.
- [x] PR #68 CI run #49494630296 passed foundation validation, authentication/session tests including authenticated static-asset and unimplemented API route checks, pinned Wrangler dry-run, and actionlint.
- [x] PR #69 merged stronger post-deployment acceptance checks; merge commit 23180e461a3e6ff28558c30b89fb9b1c8c61b8e5. The manual deployment workflow now verifies Firebase config placeholder injection, CSP nonce matching, absence of unsafe-inline scripts, anonymous root redirect, private static/API 401 responses, and generic locked health response.
- [x] PR #69 CI run #49495201343 passed foundation validation, Worker tests, Wrangler dry-run, and actionlint.
- [ ] No deployment has been performed. Cloudflare integration palapa-devstudio-cloudflare-20261215 currently exposes zero DNS zones; this alone does not prove Worker account access or Workers Free status.
- [ ] Confirm Workers Free/no-payment and existing SESSION_SECRET readiness using owner-controlled account settings without disclosing secret values.
- [ ] Actual deployed visual/browser acceptance and owner login remain pending until a separately authorized deployment can safely occur.


## PALAPA DevStudio login finishing pass — 2026-12-15
- [x] PR #71 merged to main as 7f7f29e0a44fd4d76588972768224082b420972d.
- [x] Login now includes accessible show/hide password and Firebase password-reset email request using the existing PALAPA owner identity mapping.
- [x] Password-reset feedback is generic and does not reveal whether a submitted identity exists.
- [x] PR #71 CI run #49495748419 passed dashboard/login UI regression tests, foundation validation, Worker authentication tests, pinned Wrangler dry-run, and actionlint.
- [ ] New login UI remains not deployed. Live login/password-reset acceptance cannot be completed until Workers Free/no-payment status and Worker deployment readiness are confirmed.
- [ ] The dashboard is a tested authenticated UI foundation. Build Center, Code Studio source editor, AI provider, backup operations, and persistent Activity Log still need backend resources and implementation before being called complete.


## Batched dashboard metadata integration — 2026-12-15
- [x] Dashboard now requests authenticated read-only project, revision, job, and audit metadata through the versioned Worker APIs.
- [x] Android/Website project views, Build Center job history, Code Studio revision list, and Activity Log render API-backed metadata using text-only DOM nodes.
- [x] API 503/429/401 conditions are surfaced as locked/error states; no simulated success, build execution, source edit, backup upload, or restore action is offered.
- [x] API fan-out is bounded to five projects per refresh to protect free-tier rate limits; project inventory remains complete.
- [x] Backup panel continues to state B2 spending controls and Dropbox quota blockers; AI remains disabled pending a verified no-cost provider and privacy review.
- [x] Local Worker/UI suite: 40 tests passed; foundation validation and SQLite migration acceptance passed.
- [ ] CI and review pending. No merge, deploy, D1 provisioning/migration, feature-flag activation, source transfer, or AsetTrack production change.


## Consolidated continuation checkpoint — 2026-12-15 20:30 WIB

This section supersedes earlier pending labels where newer evidence below is available. Historical entries remain for audit.

### Verified since the prior checkpoint
- [x] PR #82 is merged to `main`. It adds the encrypted local-source transfer/build workflow, private B2 upload/read-back verification for the combined target, isolated private local Code Studio workspace, and read-only dashboard metadata integration. The PR's recorded local checks include Website lint, 53 tests, Vite build, Android Group release compile and Group Debug unit tests, emulator tests, browser E2E, patch workflow tests, and B2 smoke test. These are historical checks on the PR snapshot, not proof that the current workflow run succeeded.
- [x] The private local Code Studio workspace on SPVLT2 has already passed its draft/preview/apply security test on a workspace copy; authoritative PC source hashes were unchanged. This is a local private editor, not yet the online Code Studio UI.
- [x] Combined workflow run #49546943936: encrypted source transfer, checksum verification, ephemeral decryption, B2 upload/read-back, and Website lint/test/build succeeded; Android failed at a nonexistent Gradle task.
- [x] Android-only workflow run #49547913198 failed at the same nonexistent task. Website and B2 were correctly skipped for this Android-only target.
- [x] Read-only Gradle task discovery against the official local Android source produced exit code 0 before the SentinelX wrapper timed out. It confirms `:app:testGroupDebugUnitTest` and `:app:assembleGroupRelease` exist, while `:app:testGroupReleaseUnitTest` does not. No APK was produced by the failed workflow.
- [x] PR #89 opened to change only the workflow command to run `:app:testGroupDebugUnitTest` before `:app:assembleGroupRelease`. PR #89 is open and not merged. It must be reviewed/approved before the corrected workflow can run.
- [x] Mainline execution plan is this file; do not create a second competing plan.

### Current PR queue (verified by GitHub PR metadata)
- [ ] PR #73 — deployment workflow hardening; draft/open. No deployment authorization is implied.
- [ ] PR #74 — operational API contract; draft/open; documentation only.
- [ ] PR #89 — Android Gradle task correction; open, mergeable, not merged.
- [x] PR #82 — merged; its implementation is the baseline for the encrypted source build and local isolated Code Studio workflow.

### Corrected capability map
- Dashboard/login/security UI: implemented in source; actual deployment of the latest UI remains separately gated.
- Dashboard metadata: authenticated read-only project/revision/job/audit views are implemented; operational write APIs and persistent event creation remain inactive.
- Code Studio: private local editor and patch workflow exist on SPVLT2; the web dashboard editor and secure online source/revision API are not yet connected. Do not claim online IDE readiness or treat the local PC editor as the target workflow.
- Build Center: manual encrypted-source workflow exists. Website build passed on the combined run; Android workflow needs PR #89 and a successful Android-only rerun. Website/Android builds are not yet launched from the dashboard.
- Backup: B2 smoke test and combined-run encrypted upload/read-back passed. This does not clear the independent B2 spending-controls and Dropbox quota gates; Dropbox restore through the dashboard is not implemented.
- Activity Log: read-only audit metadata view exists; operational append-only event ingestion is not active.
- Staging/Release: no production release, Cloudflare deployment, AsetTrack Firebase change, APK publication, or FCM notification is authorized by these checks.

### Next batched execution sequence
1. Review/merge approved PRs #89, #73, and #74 in dependency order; never merge a draft or bypass owner approval.
2. Generate a fresh one-time encrypted source link and dispatch Android-only workflow after PR #89 reaches main; verify test task, APK existence, package `com.palapa.toserba.group`, version, and ephemeral test certificate. The CI artifact is TEST-ONLY and cannot update a production-installed app.
3. In parallel, complete the online DevStudio implementation plan: Worker runtime routes and D1 schema only after free-tier checks; editor read/patch/revision APIs; real Build Center dispatch/status/artifact APIs; append-only audit events; and backup/restore orchestration. Each feature remains disabled until implementation tests and resource/cost checks pass.
4. Reconcile PR #73/#74 with current main before merge; their base SHA predates PR #82 and may require update/revalidation.
5. Verify Cloudflare Workers Free/no-payment, Worker identity/endpoint, SESSION_SECRET presence without reading its value, B2 key scope/spending controls, and Dropbox quota using owner-visible account controls. If any requires billing/payment or cannot be verified, keep that integration blocked and continue independent work.
6. Keep AsetTrack production services/data, source migration, signing key, Production deployment, APK publication, and FCM release outside this workflow until their separate gates and explicit approval pass.

### Guardrails
- GitHub repository remains public automation-only. Never commit plaintext AsetTrack Android/Website source, credentials, APKs, user data, or signing material.
- Use GitHub-hosted public runners only; no paid plans, billing, card, trial, self-hosted runner, or paid AI.
- Do not treat CI test-signed APK as a production update.
- Do not deploy DevStudio or AsetTrack production, change Firebase production, publish releases, send FCM notifications, or overwrite canonical source/backups without the relevant explicit approval.
- Continue from verified current state; do not rerun successful Website/B2 checks just to retry Android.


## Automated continuation checkpoint — 2026-12-15 20:40 WIB

### Merges completed under the owner's standing merge authorization
- [x] PR #89 merged as `a969ca68a0d1c880dcbcea0eb85fbf62cf40dbc7`: Android ephemeral workflow now runs the verified existing `:app:testGroupDebugUnitTest` task before `:app:assembleGroupRelease`.
- [x] PR #90 merged as `dbead28bbe0ae3376f2ab055c0cecb2f98d8f9ce`: consolidated execution checkpoint added to this canonical plan.
- [x] PR #73 merged as `120b68be000aee1238e263f136febed71dcf3cef`: deployment workflow checks out the immutable dispatch SHA, pins checkout/setup-node actions, disables persisted checkout credentials, and verifies checked-out HEAD. Existing exact deployment confirmation gate remains; no deployment was run.
- [x] PR #74 merged as `afcaa75ed4149820a938a8bf746be499015559c7`: versioned operational API contract and security/storage/role requirements documented. This is documentation only; it does not activate any API or resource.

### Current Android-only build
- [x] Run #49552550737 downloaded the encrypted bundle and verified SHA-256 `b4140e5e6dcdc360b1572f6fe5dae0d22b7d8c2a0c551777fe7e2e872650338d`.
- [x] Ephemeral decryption and archive path validation passed.
- [x] Java, Android SDK platform/build tools, and one-run non-production signing key setup passed.
- [ ] Gradle Group Debug unit tests + Group Release APK assembly are still running at the time of this checkpoint.
- [ ] Artifact upload, APK package/version/signature verification, and cleanup have not yet completed. Do not claim an APK exists until the workflow concludes and artifact is inspected.
- [x] Android-only mode correctly skipped Website and B2; no duplicate Website/B2 checks were launched.

### Online DevStudio capability truth
- [x] Existing Worker has authenticated read-only project/revision/job/audit metadata routes and a deny-by-default API router.
- [x] Dashboard renders read-only API metadata and truthful locked states.
- [ ] No D1 or rate-limiter binding is present in the Worker config; `DEVSTUDIO_API_ENABLED` remains off. No source editor, patch write/review API, job dispatch/status integration, persistent append-only audit ingestion, or dashboard restore operation is active.
- [ ] Online Code Studio requires a private cloud source/revision storage backend and verified resource/cost limits. The current private local PC editor is only a prototype and does not satisfy the cloud-first requirement.
- [ ] Build Center dashboard still has no operational dispatch button/API; the encrypted manual workflow is a separate tested automation path.
- [ ] Do not enable D1/API routes or deploy Worker until Cloudflare Free/no-payment status, exact Worker/account access, secret readiness, and all endpoint tests are independently verified.
- [ ] Source backup uploads remain blocked until B2 spending controls/key scope and Dropbox free quota are verified.

### Next execution
1. Finish and inspect Android run #49552550737; record exact outcome and retain the CI APK only as a one-day TEST-ONLY artifact if all package/version/signature checks pass.
2. Continue implementation of Code Studio, Build Center, audit ingestion, and isolated restore APIs in a separate PR series, keeping all operational endpoints feature-gated and unavailable until required private storage/rate-limit bindings exist.
3. Continue read-only Cloudflare resource/account inspection and identify whether the existing account provides the required Workers Free resources without billing. No resource creation, DNS mutation, or deployment without verified free-tier status and the relevant separate approval.
4. Keep production source, production signing key, AsetTrack Firebase/data, production Worker, APK release publication, FCM, and all transition/recovery copies unchanged.


## Android-only ephemeral build verified — 2026-12-15

- [x] Android-only workflow run #49552550737 completed SUCCESS on the public GitHub-hosted runner. Encrypted source bundle SHA-256 was verified before decryption; archive path validation, Java/Android SDK setup, one-run ephemeral test signing, Gradle tasks, artifact upload, and cleanup all passed.
- [x] `:app:testGroupDebugUnitTest` and `:app:assembleGroupRelease` both completed successfully; Gradle reported BUILD SUCCESSFUL.
- [x] Artifact `asettrack-local-source-build-49552550737` (artifact ID `16885818388`) was inspected. ZIP SHA-256: `fc0d40ccdfab74892617ef5d481c6c1a4614cf8ff69ffe73ef883d3e87b5a786`.
- [x] APK identity verified: package `com.palapa.toserba.group`, versionName `2.1.1`, versionCode `39`; APK SHA-256 `3d5c51f27045b074e3a89c5af5e06cc9edb43ab3c57f100b1888887e6547c474`.
- [x] APK certificate SHA-256 `5144adb4969c7dd846b34480e7a7a2e43c5dca42424bbc03d71aee8deeb2f5b4` is the one-run NONPRODUCTION-EPHEMERAL test certificate. This artifact is TEST-ONLY and cannot update a production-installed app. Do not publish it, distribute it to the team, or send FCM.
- [x] Android-only mode correctly skipped Website and B2; no duplicate Website/B2 run was started. Temporary source and test-signing material cleanup passed.
- [ ] Production-signed APK remains blocked pending a safe owner-controlled signing-key access/backup verification and a separate release approval. Production key stays on the PC.

## Next safe DevStudio work — 2026-12-15

- [x] Reconciled the open/closed PR inventory: PRs #75–#81 were closed as drafts and not merged; their API/schema/dashboard work must not be assumed present merely because the PRs exist. Current main includes the gated read-only API routes and dashboard metadata integration delivered through the merged implementation series and PR #82.
- [x] Re-read current Worker source and tests. Project, revision, job, and audit reads require a valid signed session, explicit `DEVSTUDIO_API_ENABLED`, D1 binding, and API rate-limiter binding; handlers fail closed with 503 if infrastructure is missing. Membership scoping, UID/IP rate limits, safe response projection, no-store headers, method restrictions, and database-error concealment have regression coverage.
- [ ] Online Code Studio write/review APIs, real Build Center dispatch/status, persistent append-only audit ingestion, and dashboard backup/restore remain unimplemented or inactive. Do not expose write endpoints until private source storage, revision immutability, resource-level authorization, audit durability, rate limiting, and restore isolation are implemented and tested.
- [ ] D1 and rate-limiter bindings are not present in the checked-in Worker configuration. Keep operational API flag off. No resource provisioning, migration execution, Worker deployment, DNS change, or billing action was performed.
- [ ] Dropbox quota and B2 spending controls/key scope remain unverified; source backup uploads remain blocked.
- [ ] Continue with isolated, testable non-production code and documentation changes only. Production deployment, AsetTrack production changes, source migration, backup uploads, APK publication, FCM, and production signing remain behind their separate approval gates.

## 2026-12-16 migration execution checkpoint

The encrypted source bundle is already prepared and verified against the current Android and Website working trees. Do not regenerate it unless either source tree changes. The B2 native API v4 uploader is prepared with pinned size/SHA-256, exact bucket/prefix checks, duplicate-version refusal and full downloaded SHA-256 verification. The current B2 key is restricted to `source-transfer/` while the Worker requires `devstudio/source/`, and it includes `deleteFiles`; do not create or replace a key because the user explicitly prohibited new keys. Keep the B2 source-vault upload locked; do not bypass the scope check. The last recorded B2 free-tier check showed 10 GB allowance, 141 MB observed usage, $0 storage/download caps and 0/1 GB download usage; the planned calls use Class A/B/C. The Worker source-vault download-by-ID path now uses Native API v4 and the regression suite rejects deleteFiles. Dropbox `/DevStudio-Backups` is still empty. No external source upload has occurred yet.
