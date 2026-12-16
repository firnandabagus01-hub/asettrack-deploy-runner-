# PALAPA DevStudio — Control Plane

This repository contains DevStudio automation, policy, schemas, validation, and control-plane application code. It is **not** an application-source repository and it is not the source of truth for AsetTrack Android or Website.

## Canonical architecture

- Authoritative AsetTrack source remains on the owner's Windows PC: Android `ANDROID\04_PRODUCTION_WORK` and Website `WEBSITE\02_WORKING`.
- GitHub repository `firnandabagus01-hub/asettrack-deploy-runner-` is the private DevStudio/control plane and automation repository. It must not contain Android/Website application source, source bundles, APKs, signing keys, credentials, user data, or production exports.
- Builds, when enabled, must use temporary encrypted source transfer from the owner's PC to public GitHub-hosted runners only. No private or self-hosted runners.
- Firebase must remain Spark; Cloudflare Workers must remain Free; no payment method, billing activation, paid plan, trial, paid add-on, or paid AI. Stop if any provider requires payment.
- Production AsetTrack Firebase, Firestore, Hosting, Worker, B2 bucket, APK releases, FCM, and data are outside DevStudio change scope unless separately approved.

## Current verified state — 2026-12-16

- Local DevStudio control-repository branch: `devstudio-integrated-features-20261216`, HEAD `8c1d23ce6d5edde954566804a20d459905e3269b`; local working tree was clean and branch was three commits ahead of its remote feature branch at last audit. `origin/main` was `4531231`; the branch diverges and must be reconciled before PR. Do not push, merge, or deploy from this branch until reviewed.
- Android source currently identifies Group package `com.palapa.toserba.group`, versionName `2.1.1`, versionCode `39`. Android source is not a Git repository.
- Website authoritative working tree is dirty (52 modified/untracked entries) at HEAD `76170edf4eee61141457a2133207084329273142`. Preserve every entry; never reset or clean it.
- Paired local restore point `ANDROID\04_PRODUCTION_WORK\_BACKUP_VERIFIED\CURRENT-20261214` passed a fresh manifest comparison: 163 included files, 104 Android + 59 Website, with zero missing, added, or changed files against the current source in manifest scope. This verifies the local snapshot only; it is not an offsite backup.
- Dropbox `/DevStudio-Backups` was listed and is empty. No source archives are uploaded there.
- B2 bucket `palapa-devstudio-vault` exists and harmless upload/download/SHA-256 smoke evidence exists. No current AsetTrack source archive has been uploaded there. Spending controls, Class D exposure, and current key scope still require owner verification.
- Live DevStudio Worker `https://palapa-devstudio.firnanda-bagus01.workers.dev`: `/health` returns HTTP 200 with `status: locked`; `/login` returns 200; anonymous `/whoami` and `/api/v1/security/status` return 401. Authenticated owner login/dashboard acceptance and deployed source revision identity remain unverified.
- Wrangler source declares D1 binding `DB` and native `API_RATE_LIMITER`; this is configuration evidence only. D1 database/ledger state has owner-reported records for database `palapa-devstudio-meta` and migrations 0001–0010, but the current remote ledger was not independently re-read in the latest audit. Candidate migrations remain unapproved/unapplied.
- AI remains disabled. Staging dispatch, real Build Center dispatch, production publishing, source upload, and Worker deployment remain locked.
- Latest local DevStudio suite: 213 tests passed; `node --check devstudio/pages/app.js` and `git diff --check` passed. These are local tests, not live acceptance.

## Feature status

See [DEVSTUDIO_FEATURE_READINESS_MATRIX.md](./DEVSTUDIO_FEATURE_READINESS_MATRIX.md) for the current feature-by-feature readiness state and [EXECUTION_PLAN.md](./EXECUTION_PLAN.md) for ordered blockers. Read [CURRENT_PROJECT_STATUS.md](./CURRENT_PROJECT_STATUS.md) first when older documents disagree. Older execution logs are historical evidence, not current status.

## Safety rules

- No source upload, D1 migration, Worker deployment, Staging dispatch, AI activation, APK publication, FCM send, or production action without its own verified prerequisites and explicit approval.
- Preserve local authoritative source and verified backups. Never use GitHub as source storage.
- Keep only one current verified backup pointer; retain previous immutable restore points for rollback.
- Never print or request secrets in chat, source, commits, or logs.