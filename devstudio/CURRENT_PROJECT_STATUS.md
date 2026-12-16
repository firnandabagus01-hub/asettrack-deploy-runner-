# Current project status — single source of truth

Last reconciled: 2026-12-16 16:47 Asia/Jakarta. This document supersedes older status claims in README, execution logs, storage notes, runbooks, API notes, and feature matrices wherever they conflict. Historical records remain for audit but must not be used as current state.

## 1. Source authority and repository

- **Target:** cloud-first. B2 private vault is intended to hold authoritative Android and Website source revisions after migration acceptance. DevStudio is the online workspace to browse, edit, diff, review/approve, build, test, back up and manage releases from any internet-connected device, including Android. PC is intended only for initial source intake/migration and emergency recovery, not routine ongoing work.
- **Transition status:** migration is NOT complete. Until B2 inventory/checksum/read-back/restore, independent Dropbox backup, authenticated DevStudio online editing, and PC-independent build acceptance all pass, preserve the PC source and local restore point as transition/recovery copies. Do not call the PC the permanent architecture or claim the cloud is already authoritative.
- **GitHub:** `firnandabagus01-hub/asettrack-deploy-runner-` is the private DevStudio control-plane/automation repository, not the permanent source vault. No application source in public GitHub. Public GitHub-hosted runners only; no self-hosted/private runner.
- Android source path: `C:\Users\Palapa\Documents\01. FIRNANDA\ASETTRACK_BARU\ANDROID\04_PRODUCTION_WORK`. Verified Group identity: `com.palapa.toserba.group`, versionName `2.1.1`, versionCode `39`. Android source is not a Git repository.
- Website source path: `C:\Users\Palapa\Documents\01. FIRNANDA\ASETTRACK_BARU\WEBSITE\02_WORKING`. HEAD `76170edf4eee61141457a2133207084329273142`; 52 modified/untracked entries. Preserve the entire dirty tree; no reset/clean/overwrite.
- DevStudio control repo local branch `devstudio-integrated-features-20261216`, HEAD includes the local cloud-first documentation reconciliation; the working tree is being validated. The feature branch remains ahead of its remote and diverges from `main`. `origin/main` was `4531231`; branch divergence remains. Do not push/merge until reconciled and reviewed.

## 2. Backup and external storage

- Local paired restore point `ANDROID\04_PRODUCTION_WORK\_BACKUP_VERIFIED\CURRENT-20261214` exists. Fresh manifest comparison: 163 files total (104 Android + 59 Website), missing 0, added 0, changed 0. The local restore verification record is PASS. This is the current verified local backup.
- B2 `palapa-devstudio-vault` exists and harmless smoke upload/download/SHA-256 plus encrypted-object read-back evidence exists. This is not proof that the current paired AsetTrack source archives are present. No current source archive upload has been verified.
- Dropbox `/DevStudio-Backups` exists and is empty. No source payload uploaded. Plan/quota remains unknown.
- B2 spending controls, Class D exposure, current application-key scope and repaired credential acceptance remain outstanding. Do not access/modify the credential file during the separate repair in progress.
- Therefore local backup is verified; independent B2+Dropbox paired backup is NOT complete.

## 3. DevStudio runtime and backend

- Live Worker URL: `https://palapa-devstudio.firnanda-bagus01.workers.dev`. Latest probe: `/health` HTTP 200, body status `locked`; `/login` HTTP 200; anonymous `/whoami` and `/api/v1/security/status` HTTP 401. These are expected anonymous-gate results, not proof of authenticated owner acceptance.
- Fresh authenticated login, session issuance, dashboard, logout/CSRF acceptance, and deployed Worker source-commit identity remain unverified. Do not claim DevStudio fully operational.
- Production Wrangler source declares D1 binding `DB` for `palapa-devstudio-meta` and native `API_RATE_LIMITER`. These declarations do not prove remote binding health or deployed revision.
- Owner-reported D1 state: database `palapa-devstudio-meta` exists and migration ledger contains 0001–0010. Latest remote ledger was not independently re-read. Candidate migrations 0011–0015 must not be applied without fresh ledger reconciliation, backup/rollback, no-billing verification, and separate explicit approval.
- AI remains disabled (`AI_ENABLED=false`). Do not invoke or enable it.

## 4. Feature readiness

- Code Studio: read-only revision/change metadata is implemented and UI consumes the metadata endpoint. No patch write, approval, apply, or authoritative-source write-back API exists. Local isolated editor server is stopped.
- Generator: three fixed v1 document templates (README, change plan, acceptance checklist) render bounded local browser previews only. No arbitrary code/shell, file write, upload, commit, or immutable revision save.
- Build Center: request/UI scaffolding exists; no real runner dispatch/status lifecycle is operational.
- Website staging: workflow is manual-only/default-off; no synthetic end-to-end acceptance.
- Android Group staging: blocked on exact-revision offline dependency capsule and independently verified digest-pinned Android sandbox image. No online Gradle workaround.
- Backup/Restore: local paired restore point is verified; external source backup and dashboard restore workflow are not operational.
- Activity Log: read-only query/UI and partial audit event coverage exist; persistent complete append-only ingestion is not active.
- Release Center: read-only; no verified staging candidate, publish endpoint, APK release, FCM send, or production deploy.
- Security Center: read-only; authenticated live acceptance not verified.
- Production governance remains locked.

## 5. Tests and safety

- Latest local DevStudio suite: 213 passed, 0 failed. `node --check devstudio/pages/app.js` and `git diff --check` passed.
- Prior source audit verified Android Group release compile/unit tests, Website tests/lint/build, Firestore/Auth emulator tests, and restore test; those are recorded in the paired backup manifest and are not a substitute for current production acceptance.
- No changes to AsetTrack source/data, Firebase/Firestore, production Worker, Hosting, APK release, FCM, or production were made by this documentation reconciliation.
- No Worker deployment, D1 migration, source upload, B2/Dropbox source backup upload, billing action, AI activation, Staging dispatch, or PR push/merge is performed by this status record.

## 6. Fixed next actions

1. Finish B2 credential repair in its existing workflow; verify only non-secret success, bucket/key scope, spending controls and no-billing state.
2. Verify Dropbox free plan/quota without upgrade or trial.
3. If both providers pass free-only gates, create and independently read-back/restore a new paired source snapshot; otherwise retain the existing local verified restore point and do not upload.
4. Reconcile the feature branch against latest `main` without touching Android/Website source or dirty working tree; run all tests; only then prepare a reviewable PR (no push/merge without approval).
5. Resolve authenticated DevStudio login acceptance and source-commit identity before any Worker deploy or operational API activation.
6. Continue feature implementation in dependency order; keep all production actions locked.

## 7. Non-negotiable constraints

Free tiers only; no billing/payment method/paid trials. Public GitHub-hosted runners only. Cloud-first is the target; PC is a temporary migration/recovery source until cloud migration and acceptance gates pass. No secrets in chat/repository/logs. Preserve dirty Website files and all verified backups. Never apply candidate D1 migrations, deploy Worker, upload source, dispatch Staging, enable AI, publish APK/FCM, or change production without verified prerequisites and explicit approval.
