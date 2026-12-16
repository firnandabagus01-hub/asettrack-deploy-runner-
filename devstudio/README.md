# Palapa DevStudio — Infrastructure Foundation

This repository is an automation-only control plane. It contains no Android or Website application source. The owner's local PC remains the sole source of truth for those projects.

## Separation of responsibilities
- DevStudio UI/API: a dedicated Cloudflare Worker is reachable at `https://palapa-devstudio.firnanda-bagus01.workers.dev`. Its live health endpoint reports `status: locked`; the login page responds, but a fresh authenticated login/session acceptance has not yet been verified. Do not treat Worker reachability as operational readiness.
- Worker identity: the checked-in production Wrangler config names the Worker `palapa-devstudio`; the example config still uses `palapa-devstudio-api`. Do not create a second Worker. Reconcile this naming difference and the deployed revision in the owner dashboard before any deployment.
- Identity: Firebase Authentication Email/Password in the dedicated `palapa-devstudio` project. The login UI uses the `Palapa` username alias. Current `login.html` still embeds the owner email mapping in client-side JavaScript; this is not a password or token, but it exposes the account identifier. Move that mapping server-side before broader public exposure; do not repeat the address in documentation.
- Authorization: Firestore `devstudio_users/{uid}` allow-list and role record; the Worker verifies Firebase ID tokens and checks the allow-list before issuing a short-lived HttpOnly session.
- Hosting: Cloudflare Workers Free only. Current account plan/no-payment status still requires owner-side verification. No Cloudflare Zero Trust Access.
- Firebase: dedicated `palapa-devstudio` project on Spark only. Never reuse AsetTrack production project `palapa-toserba`; never link Cloud Billing or upgrade to Blaze.
- Metadata: production Wrangler config declares a D1 binding `DB` for `palapa-devstudio-meta` and a migrations directory. This is configuration evidence only: remote database existence and applied migration ledger are not yet verified. Do not provision or migrate until Free/no-billing, backup, rollback and owner approval are verified.
- Primary private object storage: private Backblaze B2 bucket `palapa-devstudio-vault` exists; harmless upload/download/SHA-256 smoke test and encrypted object read-back have passed. Current spending caps, Class D exposure and least-privilege key scope still require owner verification before production source use.
- Independent backup copy: Dropbox folder `/DevStudio-Backups` exists and is empty. Current plan/quota is not exposed by the connected integration and must be checked by the owner before upload.
- Build runner: public GitHub-hosted runners only. No private or self-hosted runners.
- Staging and production: separate. Website Staging remains manual/default-off; Android Group Staging is blocked on verified offline dependency capsule and sandbox-image prerequisites. Production remains untouched.

## No-payment guardrails
- Firebase Spark only; do not link Cloud Billing or upgrade to Blaze.
- No Identity Platform, phone authentication, paid extensions, paid AI, paid trials, or add-ons.
- Cloudflare Workers Free only. Stop if the dashboard asks for payment details or billing activation.
- No Cloudflare Zero Trust Access, no service-account private key, no Firebase Admin SDK credentials.
- No paid resource is permitted as a workaround if a quota or feature is unavailable.
- AI remains disabled (`AI_ENABLED=false`) until provider eligibility, privacy/retention, quota, overage behavior and no-billing guarantees are verified and the owner separately approves activation.

## Security invariants
- Never commit application source, source archives, user data, Firebase exports, credentials, signing keys, APKs, or production exports here.
- Firebase ID token is verified server-side and checked against the Firestore allow-list before the Worker issues a short-lived HttpOnly session.
- Firestore rules permit a user to read only their own allow-list document; client writes and all other client access are denied.
- No arbitrary shell commands supplied by a client.
- A future runner accepts only an immutable revision ID and fixed build target.
- Verify SHA-256 manifest before building and after backup/restore.
- No `pull_request_target`, no fork secrets, no self-hosted runners.
- No production deployment from this foundation repository without a separate explicit approval.
- Keep Code Studio edits as reviewable patches; never apply directly to authoritative Android/Website source.

## Authentication and runtime status
- [x] Firebase Email/Password sign-in UI and Worker ID-token verification path exist.
- [x] Firestore owner-read / client-write-deny rules exist.
- [x] Worker checks active UID, role, and optional email allow-list data before creating a 15-minute session.
- [x] Worker-first static asset gate and deny-by-default routes are present.
- [x] Dedicated Firebase project and owner allow-list were previously configured on Spark.
- [x] Live anonymous routing probe: browser request to `/` redirects to `/login`; `/login` responds 200; unauthenticated `/whoami` and `/api/v1/security/status` respond 401.
- [ ] Owner to verify current Cloudflare Workers Free/no-payment status and deployed Worker revision.
- [ ] Owner to complete a fresh Firebase sign-in, session issuance, authenticated dashboard/API and logout/CSRF acceptance test.
- [ ] Verify `SESSION_SECRET` presence without reading its value and confirm deployed Worker configuration matches the reviewed source.
- [ ] Verify remote D1 existence and exact migration ledger; do not apply migrations until backup/rollback and no-billing gates pass.

## Source, backup and build status
- [x] Public automation/control repository identified; canonical branch is `main`.
- [x] Private B2 bucket created and harmless connectivity/read-back smoke test passed.
- [x] Dropbox folder `/DevStudio-Backups` created; it remains empty.
- [ ] Verify B2 spending controls, Class D exposure and least-privilege key scope before source use.
- [ ] Verify Dropbox plan/free quota before source upload.
- [ ] Create a new immutable paired Android+Website source snapshot after reviewing the dirty Website working tree; preserve the authoritative source folders.
- [ ] Complete independent B2 + Dropbox upload/download/hash comparison and restore-to-new-empty-directory acceptance.
- [ ] Complete Website Staging synthetic end-to-end acceptance while all production targets remain disabled.
- [ ] Complete Android Group offline dependency capsule and sandbox-image gates before Android Staging.
- [ ] Complete real Build Center dashboard dispatch/status/artifact integration.
- [ ] Complete persistent append-only Activity Log ingestion and wire dashboard events to it.
- [ ] Keep Release Center read-only until publication, package/version/signing and release-identity gates are separately validated.
- [ ] Production cutover explicitly approved (separate from all staging and documentation work).

## Code Studio, Build Center, Backup & Restore, and AI
The responsive dashboard includes project workspaces, Build Center, Code Studio, AI Assistant, Backup & Restore, Security, and Activity Log surfaces. These are not all operational merely because the UI exists. Current Code Studio authoritative-source editing/write-back is not active; Build Center does not yet dispatch and track complete jobs end-to-end; persistent audit ingestion is not active; dashboard-driven dual-provider Backup & Restore is incomplete; Release Center is read-only. AI is deliberately locked off.

No paid AI provider or billing is permitted. Code generation must produce reviewable patches and never apply directly to authoritative source. Build targets are fixed and compatibility checks must block invalid releases.

## Canonical execution record
See [EXECUTION_PLAN.md](./EXECUTION_PLAN.md) for the current audited baseline, verified evidence, blockers, and ordered next steps. Older status notes are historical unless re-verified.
