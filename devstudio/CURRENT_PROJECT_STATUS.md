# Current project status — single source of truth

Last reconciled: 2026-12-16 16:47 Asia/Jakarta. This document supersedes older status claims in README, execution logs, storage notes, runbooks, API notes, and feature matrices wherever they conflict. Historical records remain for audit but must not be used as current state.

## 1. Source authority and repository

- **Target:** cloud-first. B2 private vault is intended to hold authoritative Android and Website source revisions after migration acceptance. DevStudio is the online workspace to browse, edit, diff, review/approve, build, test, back up and manage releases from any internet-connected device, including Android. PC is intended only for initial source intake/migration and emergency recovery, not routine ongoing work.
- **Transition status:** migration is NOT complete. Until B2 inventory/checksum/read-back/restore, independent Dropbox backup, authenticated DevStudio online editing, and PC-independent build acceptance all pass, preserve the PC source and local restore point as transition/recovery copies. Do not call the PC the permanent architecture or claim the cloud is already authoritative.
- **GitHub:** `firnandabagus01-hub/asettrack-deploy-runner-` is the DevStudio control-plane/automation repository (GitHub currently reports it as public), not the permanent AsetTrack source vault. Never place AsetTrack Android/Website source, bundles, secrets, signing keys, or user data here. Public GitHub-hosted runners only; no self-hosted/private runner.
- Android source remains in the owner-controlled local intake location (exact local path intentionally omitted from this public control-plane repository). Verified Group identity: `com.palapa.toserba.group`, versionName `2.1.1`, versionCode `39`. Android source is not a Git repository.
- Website source remains in the owner-controlled local intake location (exact local path intentionally omitted from this public control-plane repository). HEAD `76170edf4eee61141457a2133207084329273142`; 52 modified/untracked entries at the last verified snapshot. Preserve the entire dirty tree; no reset/clean/overwrite.
- DevStudio control repo local branch `devstudio-integrated-features-20261216` has locally merged `origin/main` at `4531231`; current local merge commit is tracked in Git history. The branch is ahead of its remote. Local privacy scan found no AsetTrack source, local source paths, owner email literal, or Cloudflare account identifier in the current working tree. Worker tests (218), foundation validation, rate-limit config validation, syntax checks, and diff check pass. The GitHub repository is public, so only reviewed DevStudio control-plane material may be pushed; AsetTrack source and local identifying paths are excluded.

## 2. Backup and external storage

- Local paired restore point `ANDROID\04_PRODUCTION_WORK\_BACKUP_VERIFIED\CURRENT-20261214` exists. Fresh manifest comparison: 163 files total (104 Android + 59 Website), missing 0, added 0, changed 0. The local restore verification record is PASS. This is the current verified local backup.
- Owner reports current encrypted bundle visible at `palapa-devstudio-vault/source-transfer/CURRENT-source-bundle.enc`, displayed as 3.5 MB at 2026-12-16 14:52. B2 read-back SHA-256 and restore remain unverified. Worker prefix/scope mismatch remains; do not weaken its gate or create a new key.
- Dropbox upload completed to `/DevStudio-Backups/CURRENT-source-bundle.enc` (3,506,531 bytes). A fresh Dropbox download-back produced the exact expected size and SHA-256 `0eb912f0d9a4a2ae5be4033bfcfca7459dd9f6e0430679f46a277c6fd8caafd3`. The downloaded copy passed AES-256-GCM authenticated decryption, ZIP CRC, manifest, all 92 Android + 59 Website file hashes/tree hashes, current-source comparison, Group identity (2.1.1/code 39), and Website commit identity. Temporary plaintext was deleted. Dropbox read-back and authenticated bundle/content validation: PASS. Clean-directory extraction/restore test and Dropbox free quota remain unverified.
- B2 spending controls, Class D exposure, current application-key scope and repaired credential acceptance remain outstanding. Do not access/modify the credential file during the separate repair in progress.
- Therefore local backup is verified; independent B2+Dropbox paired backup is NOT complete.

## 3. DevStudio runtime and backend

- Live Worker URL: `https://palapa-devstudio.firnanda-bagus01.workers.dev`. Latest probe: `/health` HTTP 200, body status `locked`; `/login` HTTP 200; anonymous `/whoami` and `/api/v1/security/status` HTTP 401. These are expected anonymous-gate results, not proof of authenticated owner acceptance.
- Fresh authenticated live login, dashboard, logout/CSRF acceptance, and deployed Worker source-commit identity remain unverified. Local owner-auth proxy is implemented and tested, but live Worker still requires the `DEVSTUDIO_OWNER_EMAIL` secret and reviewed deployment. Do not claim DevStudio fully operational.
- Production Wrangler source declares D1 binding `DB` for `palapa-devstudio-meta` and native `API_RATE_LIMITER`. These declarations do not prove remote binding health or deployed revision.
- Owner-reported D1 state: database `palapa-devstudio-meta` exists and migration ledger contains 0001–0010. Latest remote ledger was not independently re-read. Candidate migrations 0011–0015 must not be applied without fresh ledger reconciliation, backup/rollback, no-billing verification, and separate explicit approval.
- AI remains disabled (`AI_ENABLED=false`). Do not invoke or enable it.

## 4. Feature readiness

- Code Studio: read-only revision/change metadata is implemented and UI consumes the metadata endpoint. No patch write, approval, apply, or authoritative-source write-back API exists. Local isolated editor server is stopped.
- Generator: three fixed v1 document templates (README, change plan, acceptance checklist) render bounded local browser previews only. No arbitrary code/shell, file write, upload, commit, or immutable revision save.
- Build Center: request/UI scaffolding exists; no real runner dispatch/status lifecycle is operational.
- Website staging: workflow is manual-only/default-off; no synthetic end-to-end acceptance.
- Android Group staging: blocked on exact-revision offline dependency capsule and independently verified digest-pinned Android sandbox image. No online Gradle workaround.
- Backup/Restore: local paired restore point is verified; Dropbox external copy read-back and authenticated bundle/content validation pass. A clean-directory extraction/restore test remains pending. B2 read-back/restore remains blocked by the existing key-scope gate; dashboard restore workflow is not operational.
- Activity Log: read-only query/UI and partial audit event coverage exist; persistent complete append-only ingestion is not active.
- Release Center: read-only; no verified staging candidate, publish endpoint, APK release, FCM send, or production deploy.
- Security Center: read-only; authenticated live acceptance not verified.
- Production governance remains locked.

## 5. Tests and safety

- Latest local DevStudio Worker suite: 218 passed, 0 failed. `node --check` passed for Worker entry, owner-auth module and dashboard JS; foundation validation and rate-limiter configuration validation passed; `git diff --check` passed.
- Prior source audit verified Android Group release compile/unit tests, Website tests/lint/build, Firestore/Auth emulator tests, and restore test; those are recorded in the paired backup manifest and are not a substitute for current production acceptance.
- No changes to AsetTrack source/data, Firebase/Firestore, production Worker, Hosting, APK release, FCM, or production were made by this documentation reconciliation.
- No Worker deployment, D1 migration, source upload, B2/Dropbox source backup upload, billing action, AI activation, Staging dispatch, or PR push/merge is performed by this status record.

## 6. Fixed next actions

1. Finish B2 credential repair in its existing workflow; verify only non-secret success, bucket/key scope, spending controls and no-billing state.
2. Verify Dropbox free plan/quota without upgrade or trial.
3. If both providers pass free-only gates, create and independently read-back/restore a new paired source snapshot; otherwise retain the existing local verified restore point and do not upload.
4. Feature branch has locally merged latest `main`; complete public-repository privacy review, full validation and CI before creating a PR. Do not publish AsetTrack source, local source paths or secrets.
5. Set the `DEVSTUDIO_OWNER_EMAIL` Worker secret through the owner-controlled Cloudflare dashboard, then deploy the reviewed Worker only after the no-billing gate and live source identity check.
6. Continue feature implementation in dependency order; keep all production actions locked.

## 7. Non-negotiable constraints

Free tiers only; no billing/payment method/paid trials. Public GitHub-hosted runners only. Cloud-first is the target; PC is a temporary migration/recovery source until cloud migration and acceptance gates pass. No secrets in chat/repository/logs. Preserve dirty Website files and all verified backups. Never apply candidate D1 migrations, deploy Worker, upload source, dispatch Staging, enable AI, publish APK/FCM, or change production without verified prerequisites and explicit approval.

## 2026-12-16 source migration checkpoint

- Current encrypted source bundle is verified locally: AES-256-GCM/scrypt authenticated decryption PASS; ZIP CRC and manifest PASS; source tree hashes match both current source workspaces; temporary plaintext archive deleted. Bundle size 3,506,531 bytes; SHA-256 `0eb912f0d9a4a2ae5be4033bfcfca7459dd9f6e0430679f46a277c6fd8caafd3`. Contents: Android 92 sanitized files (Group 2.1.1/code 39) and Website 59 sanitized files (HEAD `76170edf4eee61141457a2133207084329273142`).
- The separate local paired restore point remains `CURRENT-20261214` (163 files). It must remain untouched until external restores pass.
- B2 authentication and bucket/prefix/read/write were validated in the owner-controlled session, but strict least-privilege preflight found `deleteFiles=true`; the current key also uses `source-transfer/` while the Worker vault requires `devstudio/source/`. No upload was made. The user explicitly instructed not to create a new key. Do not replace or edit the current key, and do not weaken the Worker scope check; B2 upload remains locked. The Worker source-vault adapter and local upload/read-back scripts use Native API v4, including download-by-file-ID; a regression test rejects `deleteFiles`.
- Last recorded B2 free-tier check (2026-12-15): 10 GB allowance, 141 MB observed use, $0 storage/download caps, 0/1 GB download usage; Class D was not confirmed. Planned calls use Class A/B/C. Last recorded Dropbox Basic quota was about 1.9 GB free; `/DevStudio-Backups` remains empty. No source payload is currently in B2 or Dropbox.
- Next safe actions: preserve the verified local bundle and paired restore point; continue non-B2 DevStudio work without accessing credentials. B2 migration can resume only if the user later changes the no-new-key instruction. Dropbox independent copy remains pending; do not activate billing or paid features.

The GitHub Actions B2 preflight is now manual-only and read-only, using Native API v4 with a separate bucket-restricted `listFiles`-only inventory key (no filename prefix). It does not upload, download, hide, overwrite or delete objects; it does not receive the source-vault read/write key.


## 2026-12-16 Dropbox independent read-back and content-validation checkpoint

- Downloaded `/DevStudio-Backups/CURRENT-source-bundle.enc` from Dropbox into a temporary validation file; exact size 3,506,531 bytes and raw SHA-256 `0eb912f0d9a4a2ae5be4033bfcfca7459dd9f6e0430679f46a277c6fd8caafd3` matched the local verified bundle.
- Ran the existing authenticated bundle verifier against the Dropbox-downloaded bytes. AES-256-GCM authentication, ZIP CRC, embedded manifest, Android 92-file tree and Website 59-file tree all passed; both tree hashes matched the current local source. Android Group package/version/code and Website HEAD identity passed. The verifier checked archive contents without performing a clean-directory extraction.
- Temporary download, decrypted archive and verifier copy were removed. No source directory was changed. Dropbox free quota is not yet independently confirmed; no upgrade/billing action was taken.
- B2 object read-back and restore remain pending because the existing key scope does not satisfy the Worker contract. No new key was created and no gate was weakened.

## 2026-12-16 B2 backup and restore acceptance update

- Owner reports the encrypted Android + Website archive was successfully stored in `palapa-devstudio-vault` and downloaded again; downloaded encrypted bytes exactly match the local encrypted archive.
- SHA-256: MATCH. HMAC: MATCH. Authenticated decryption: PASS.
- Clean restore extraction: Android 125 files; Website 178 files. Overall `RESTORE TEST PASS`.
- Original local source folders remain intact. The isolated restore-test output remains separate from active source; its owner-local path is intentionally omitted from this public repository.
- This supersedes earlier statements in this document that B2 read-back/decryption/restore were pending. The reported archive-level backup and restore acceptance is now PASS. It does not mean cloud-first migration, authenticated online editing, DevStudio restore UI, or PC-independent builds are complete.
- No AsetTrack source/archive or credentials were committed. No production deployment, D1 migration, AI activation, billing action, or active-source overwrite was performed.


## 2026-12-18 verified continuation checkpoint

This section supersedes older feature and source-vault statements above where they conflict. It records the latest verified continuation state; historical records are retained for audit.

### Source authority and vault
- User's current architecture decision: private Backblaze B2 bucket `palapa-devstudio-vault`, prefix `devstudio/source/`, is the intended primary source of truth. Local PC copies are recovery/backup only. GitHub is DevStudio control-plane/automation, not the AsetTrack source repository.
- Latest sanitized B2 source object: `devstudio/source/CURRENT-source-bundle-sanitized-20261217T080614Z-50006674928.enc`, 7,731,064 bytes, SHA-256 `0bb7e2e1ff6a70092967e45c3a0392abc6071befec6e334990a17355e3de9772`, 205 entries, 12,036,507 uncompressed bytes. Previous owner-controlled restore test passed SHA/HMAC/decrypt; Android 125 files and Website 178 files extracted to a separate restore-test directory. Do not treat the old 3.5 MB `source-transfer/` object as the current authoritative bundle.
- B2 read-only source tree/file/download endpoints and read-only MCP bridge are implemented and deployed; MCP bridge is strictly read-only. Dedicated workspace patch objects use `devstudio/workspace/patches/` and do not overwrite the baseline. Preserve B2 source as immutable.
- Do not request or expose passwords, cookies, CSRF values, MCP tokens, B2 keys, or any other secret in chat.

### Runtime and safety
- Live DevStudio URL: `https://palapa-devstudio.firnanda-bagus01.workers.dev`; owner login using username `palapa` was reported working. Android source loading in the UI was previously reported incomplete; verify against the live authenticated UI only when a safe owner-controlled session path is available.
- Cloudflare Workers Free; Firebase Spark; no billing/payment/paid trials. `AI_ENABLED=false`; AI remains off. No AsetTrack production Worker/Firebase/Hosting/Firestore/FCM/APK release changes are authorized by this checkpoint.
- No deployment, D1 migration, staging dispatch, release publication, or production source apply was performed by the continuation work recorded here.

### Latest Code Studio / Generator work
- PR #291: https://github.com/firnandabagus01-hub/asettrack-deploy-runner-/pull/291
- Branch: `devstudio-code-studio-explicit-draft-20261218`
- Latest head at checkpoint: `1bcf0be3c6875978cdb362c612a10cbe92c544a7`
- Code Studio save now creates an immutable B2-backed draft first; a separate explicit action submits it for independent review. It does not apply the patch or mutate the baseline.
- Generator has three fixed templates (README, change plan, acceptance checklist), bounded preview, explicit project selection requiring a verified revision, save-as-new-file using the `create` operation and `before_sha256:null`, B2 immutable patch storage/read-back verification, and a separate submit-for-review action. No arbitrary shell/code execution and no direct source overwrite.
- Backend handler inspection confirms `create` is supported and returns `201` with draft status only after B2 immutable read-back verification. A focused backend regression test covers generated documentation draft creation.
- Latest GitHub checks for head `1bcf0be3c6875978cdb362c612a10cbe92c544a7`: `syntax`, `test`, and `Validate isolated foundation` all completed SUCCESS. This is CI validation, not authenticated browser E2E acceptance.
- PR #291 remains OPEN and DRAFT, mergeable, not merged, not deployed. Do not claim the changes are live.

### Remaining module gates
- Build Center has a UI/API metadata queue and a manual Website Staging workflow, but no verified full live runner lifecycle. Runner ticket, verification report and artifact upload handlers still have owner activation guards; keep dispatch locked until OIDC identity, D1 state, private artifact vault/key, ticket consume, artifact read-back, and synthetic lifecycle all pass.
- Website Staging workflow is manual/default-off; no synthetic E2E acceptance recorded.
- Android Group Staging remains blocked on exact-revision dependency capsule and independently verified digest-pinned Android SDK/JDK sandbox image. No online Gradle resolution.
- Backup/Restore: B2 sanitized source object and local restore test are verified; independent current Dropbox copy/read-back/clean-directory restore and B2 external restore acceptance remain outstanding. Do not overwrite the older backup or weaken B2 key/prefix scope.
- Activity Log query/pagination and selected server audit writes exist; complete append-only coverage for every mutation/lifecycle transition is not yet proven. Audit API intentionally returns minimized metadata.
- Security Center remains mostly read-only; authenticated live acceptance and complete control coverage are outstanding.
- Release Center remains read-only; no verified staging artifact, publication, APK signing, FCM, or production deploy.
- Continue in dependency order. Never enable a gate merely to make the UI appear functional. Record each check by commit SHA and exact workflow result; do not rerun successful checks without a code change.
