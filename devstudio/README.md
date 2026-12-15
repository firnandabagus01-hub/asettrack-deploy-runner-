# Palapa DevStudio — Infrastructure Foundation

This repository is an automation-only control plane. It contains no Android or website application source.

## Separation of responsibilities
- DevStudio UI/API: dedicated Cloudflare Worker with Worker-first Static Assets. A Worker deployment is recorded as active, but its health endpoint reports `status: locked`; deployment existence does not mean login/dashboard access is ready.
- Identity: Firebase Authentication email/password; the login page exposes the `Palapa` username and maps it to the dedicated `firnanda.bagus01@gmail.com` identity.
- Authorization: Firestore `devstudio_users/{uid}` allow-list and role record; the Worker verifies Firebase ID tokens and reads the record under Firestore Security Rules.
- Hosting: Cloudflare Workers Free only; no Cloudflare Zero Trust Access.
- Firebase: separate `palapa-devstudio` project on Spark only. Never reuse AsetTrack production project `palapa-toserba`.
- Metadata: D1 remains deferred; no D1 resource is required for initial login/access control.
- Primary private object storage: private Backblaze B2 bucket `palapa-devstudio-vault` exists; harmless upload/download/SHA-256 smoke test passed. Review spending controls before source use.
- Independent backup copy: Dropbox folder `/DevStudio-Backups` exists and is empty; free quota is not verified.
- Build runner: this public repository, GitHub-hosted runners only.
- Staging and production: separate; production remains untouched.

## No-payment guardrails
- Firebase Spark only; do not link Cloud Billing or upgrade to Blaze.
- No Identity Platform, phone authentication, paid extensions, paid AI, paid trials, or add-ons.
- Cloudflare Workers Free only. Stop if the dashboard asks for payment details or billing activation.
- No Cloudflare Zero Trust Access, no service-account private key, no Firebase Admin SDK credentials.
- No paid resource is permitted as a workaround if a quota or feature is unavailable.

## Security invariants
- Never commit application source, source archives, user data, Firebase exports, credentials, signing keys, APKs, or production exports here.
- Firebase ID token is verified server-side and checked against Firestore allow-list before the Worker issues a short-lived HttpOnly session.
- Firestore rules permit a user to read only their own allow-list document; client writes and all other client access are denied.
- No arbitrary shell commands supplied by a client.
- A future runner accepts only an immutable revision ID and fixed build target.
- Verify SHA-256 manifest before building and after backup/restore.
- No `pull_request_target`, no fork secrets, no self-hosted runners.
- No production deployment from this foundation branch.
- Production requires explicit separate approval.

## Authentication setup status
- [x] Firebase username/password sign-in page and Worker ID-token verification scaffold added.
- [x] Firestore owner-read / client-write-deny rules added.
- [x] Worker checks active UID, role, and optional email in Firestore before creating a 15-minute session.
- [x] Worker-first static asset gate and deny-by-default routes retained.
- [x] Dedicated Firebase project `palapa-devstudio` created and kept on Spark; no billing linked.
- [x] Dedicated Firebase Authentication account uses the existing admin UID; username `Palapa` maps to its email identity. Email/Password provider must be enabled in Firebase Console.
- [x] `devstudio/firestore.rules` published and owner admin allow-list record created (`active: true`, `role: admin`).
- [ ] Confirm Cloudflare Workers Free/no-payment status before any Worker configuration or deployment.
- [ ] Configure the dedicated Worker and set `SESSION_SECRET` as a Worker secret; never commit or share it.
- [ ] Deploy only after tests, security review, Workers Free/no-payment verification, and separate explicit approval.

## Current setup status
- [x] Public automation repository identified.
- [x] Isolated foundation branch created.
- [x] Manual no-secret preflight workflow added.
- [x] Cloudflare inventory completed.
- [x] B2 primary + Dropbox secondary storage architecture documented.
- [x] Create separate private B2 bucket and pass harmless connectivity smoke test.
- [ ] Verify B2 spending controls before source use.
- [x] Create separate Dropbox folder `/DevStudio-Backups`.
- [ ] Verify Dropbox plan/free quota before source upload.
- [x] Replace Cloudflare Access/custom session design with Firebase Auth + Firestore allow-list.
- [x] Provision separate Firebase project, GitHub Authentication, Web App, Firestore rules, and owner allow-list on Spark.
- [ ] Verify Cloudflare Workers Free/no-payment status and re-check the existing locked Worker deployment.
- [ ] Verify `SESSION_SECRET` is configured without reading its value; run the full login/allow-list runtime acceptance tests before treating DevStudio as ready.
- [ ] Private source migration from PC verified against independent backup.
- [ ] Android and website build/test workflows added.
- [ ] Staging validated.
- [ ] Production cutover explicitly approved.

Existing production workflows and live AsetTrack services remain authoritative. This branch does not deploy, modify, or access production source or data.

## Code Studio, Build Center, and AI
The responsive private dashboard includes project workspaces, Build Center, Code Studio, AI Assistant, Backup & Restore, Security, and Activity Log. Login uses the existing DevStudio Firebase Auth identity; the server session is checked through `/whoami` and logout is CSRF-protected. The dashboard surfaces are currently an authenticated preparation UI only: no source editor, build runner, backup API, audit API, or AI provider is active. No public UI deployment is authorized until the free-tier and deployment gates pass.

No paid AI provider or billing is permitted. Code generation must produce reviewable patches and never apply directly to authoritative source. Build targets are fixed and compatibility checks must block invalid releases.
