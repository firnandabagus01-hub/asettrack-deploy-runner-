# PALAPA DevStudio — Private Cloud Development Platform

PALAPA DevStudio is intended to become the online home for AsetTrack Android Group and Website development. Its purpose is to remove routine dependence on the owner's PC: after a controlled initial migration, the private cloud vault is the authoritative working source, and the owner can inspect, edit, review, build, test, and manage releases from any internet-connected device, including Android.

## Target architecture (cloud-first)

- **Private source vault:** Backblaze B2 bucket `palapa-devstudio-vault` is the planned primary private storage for versioned Android and Website source snapshots/revisions and verified build inputs. It becomes authoritative only after a complete, checksum-verified migration and restore/read-back acceptance. Until that gate passes, the PC source and verified local snapshot remain the temporary migration source; this is a transition state, not the intended permanent architecture.
- **Independent backup:** Dropbox is the planned independent backup destination, subject to free-tier capacity and a successful read-back/restore test. It is not currently populated with the source archives.
- **DevStudio:** Cloudflare Worker/API, D1 metadata/audit, and the browser UI provide authenticated online access, project/source browsing, editing, diff/review/approval, revision history, build orchestration, backup/restore, and controlled release workflows. Features remain marked unavailable until their real end-to-end acceptance is complete.
- **GitHub:** `firnandabagus01-hub/asettrack-deploy-runner-` is the private DevStudio control-plane and automation repository, not the permanent AsetTrack source vault. Do not put application source, source bundles, signing keys, credentials, user data, or production exports in a public repository. Use public GitHub-hosted runners only where required and only with a verified secure source-transfer design.
- **PC role:** PC is needed for the initial source intake/migration and emergency recovery only. Once cloud source, independent backup, and cloud build/edit workflows pass acceptance, routine work must not require the PC to be on or its local disk to be mounted.
- **Build and release:** Android Group must remain `com.palapa.toserba.group`; Website and Android builds must consume an explicitly identified immutable cloud revision, with checksums, tests, provenance, and approval gates. Production publishing remains separately locked.
- **Cost and safety:** Free tiers only. No billing, payment method, paid plan, trial, paid add-on, or paid AI. Stop if a provider requires payment or a free-tier limit cannot support the workflow safely.

## Current migration state — 2026-12-16

- The intended cloud-first architecture is **not yet fully achieved**. The current AsetTrack source is still available on the owner's PC and has not been verified as fully migrated to B2. Do not describe the PC as the permanent source of truth.
- Android source currently identifies Group package `com.palapa.toserba.group`, versionName `2.1.1`, versionCode `39`.
- Website working tree has 52 modified/untracked entries at HEAD `76170edf4eee61141457a2133207084329273142`; preserve all entries during intake.
- Paired local restore point `ANDROID\\04_PRODUCTION_WORK\\_BACKUP_VERIFIED\\CURRENT-20261214` passed manifest comparison: 163 files (104 Android + 59 Website), zero missing/added/changed in manifest scope. It is a verified transition/recovery copy, not the desired permanent operating location.
- B2 bucket `palapa-devstudio-vault` exists and harmless upload/download smoke evidence exists, but no current paired AsetTrack source archive upload/read-back/restore has been verified. Credential repair, key scope and spending controls remain gates.
- Dropbox `/DevStudio-Backups` was empty at last check; no paired source archive is verified there.
- Live DevStudio Worker `/health` returned HTTP 200 with `status: locked`; anonymous protected endpoints returned 401. Authenticated owner acceptance and deployed source identity remain unverified.
- The local DevStudio feature branch has unpushed commits and diverges from `main`; reconcile and review before PR. No push/merge is implied by this documentation.
- Latest local DevStudio suite: 213 tests passed; syntax and diff checks passed. Local tests do not establish cloud operational acceptance.

## Migration exit criteria

The PC may be retired from routine development only after all of the following are proven:

1. Both Android and Website source are uploaded to the private vault from a preserved, identified snapshot; file inventory, revision identity and SHA-256 checksums match.
2. Both source projects can be independently read back and restored from B2 into a clean environment; no missing, added, or changed in-scope files.
3. An independent Dropbox backup is complete and also passes read-back/restore, within free-tier limits.
4. DevStudio owner authentication, secure sessions, online source browsing/edit/review, immutable revision registration and audit trail pass end-to-end tests from a device other than the source PC.
5. Android Group and Website build/test workflows run from exact cloud revisions on supported free public infrastructure without relying on the PC, and preserve provenance and approval gates.
6. Recovery/rollback has been demonstrated. Only then designate the cloud vault as the active source of truth and mark PC dependence retired.

## Safety rules

- Preserve the current PC source and verified local restore point until all cloud migration and recovery gates pass. Never delete or overwrite the only known-good copy during migration.
- No source upload, D1 migration, Worker deployment, staging dispatch, AI activation, APK publication, FCM send, or production action without its own verified prerequisites and explicit approval.
- Never print or request secrets in chat, source, commits, or logs.
- Read [devstudio/CURRENT_PROJECT_STATUS.md](./devstudio/CURRENT_PROJECT_STATUS.md) first for detailed evidence and blockers. Historical execution logs are not current state.
