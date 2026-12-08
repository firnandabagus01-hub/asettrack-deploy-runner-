# AsetTrack Deploy Runner

This public repository is the automation entry point for deploying the private AsetTrack website repository. It must contain automation only: never copy application source, Firebase credentials, user data, Firestore exports, APK signing keys, or production backups here.

## Security and cost rules

- Keep `firnandabagus01-hub/AsetTrack-Web` private.
- Use GitHub-hosted runners only; do not provision paid or self-hosted compute.
- Do not enable billing or add a payment method for this project.
- Deploy only source checked out from the protected `main` branch of AsetTrack-Web.
- Never deploy code from `pull_request`, fork branches, or unmerged commits.
- Keep Firebase credentials in Actions Secrets, never in files or logs.
- Use least-privilege GitHub tokens and restrict them to the required repository.
- Keep the existing production workflow in AsetTrack-Web unchanged until this runner has passed validation and a controlled cutover is approved.
- Do not run repeated retries when a job fails before its first step; inspect runner allocation and quota first.

## Required repository configuration

The runner workflow will require these Actions Secrets:

- `ASETTRACK_WEB_READ_TOKEN`: fine-grained token with Contents: Read on `AsetTrack-Web` only. Never paste the token into an issue, PR, chat, or commit.
- `FIREBASE_SERVICE_ACCOUNT_PALAPA_TOSERBA`: existing Firebase deploy service-account JSON for project `palapa-toserba`. Add it only after confirming the runner workflow is protected and trusted.

The following Actions Variables must also be configured (copy the existing production values from the private website repository; do not put them in this README):

- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_APP_ID`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_MESSAGING_SENDER_ID`
- `VITE_FIREBASE_PROJECT_ID`
- `VITE_FIREBASE_STORAGE_BUCKET`
- `VITE_FIREBASE_APPCHECK_SITE_KEY`

Expected production identity:
- Firebase project: `palapa-toserba`
- Firebase Web App ID: `1:852507681620:web:f2dbcba4183984b4651ec1`
- Hosting URL: https://palapa-toserba.web.app/

## Safe migration sequence

1. Add and review the runner workflow on a feature branch.
2. Validate that it checks out the exact current `AsetTrack-Web/main` commit and runs all existing tests before any deployment.
3. Confirm the Group release manifest, package identity, App Check bundle checks, and Firebase project identity.
4. Test a non-production validation run without exposing deploy credentials.
5. Add the Firebase deploy secret only after the workflow is reviewed.
6. Run one controlled production deployment and verify the live website.
7. Only then disable the old scheduled deploy trigger. Keep the old workflow available for rollback until the new path is proven.

## Required regression gates

- Asset status behavior.
- Exact nine-column Excel import template: `Nama Aset`, `Kode Aset`, `Kategori`, `Lantai`, `Area / Ruangan`, `Merek/Tipe`, `Kondisi`, `Interval Hari`, `Catatan`.
- Excel import.
- Firestore emulator rules and browser end-to-end tests.
- Group Android release manifest: package `com.palapa.toserba.group`, valid version code, APK URL, and SHA-256.
- App Check site key and SDK endpoint embedded in the production bundle.

## Current status

Bootstrap documentation only. No production workflow has been moved, no secrets have been copied, and no deployment has been triggered. The existing production deployment workflow remains authoritative until the migration gates above are completed.
