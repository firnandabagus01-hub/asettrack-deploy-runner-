# PALAPA DevStudio — Release Center

## Current scope
The Release Center is a read-only view embedded in Build Center. It lists only staging jobs that:
- belong to an active project membership of the authenticated user;
- completed with `succeeded` status in the `staging` environment;
- reference a revision with an immutable attestation whose source and manifest hashes still match the revision;
- have a recorded artifact SHA-256.

The API is `GET /api/v1/projects/{slug}/release-candidates`. It is disabled unless the explicit API feature flag, D1 binding, and per-user/per-IP rate limiter are available. The SQL query enforces project membership and the verified staging conditions.

## Data minimization
The response contains job/revision IDs, fixed target and environment labels, source/manifest/artifact hashes, verification time, and staging completion time. It never returns object keys, artifact contents, source files, signing secrets, or arbitrary job logs.

## Publication boundary
A staging candidate is not a published release. The UI always labels publication as `locked_pending_separate_approval`. There is no release-publish endpoint, no GitHub release creation, no APK upload, no FCM notification, and no production deployment in this feature.

A future publication workflow requires separate immutable release metadata, independent approval, exact artifact/signing identity checks, staging acceptance, and explicit owner approval. Production remains unavailable until those gates are implemented and approved.

## Verification
Automated tests cover signed-session enforcement, disabled infrastructure, project membership, exact staging/verification/artifact filters, response minimization, invalid slugs/methods, per-user/per-IP rate limits, and generic database failures.
