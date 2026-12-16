# PALAPA DevStudio Cross-Module Integration Traceability

Status: integration QA companion to `DEVSTUDIO_CROSS_TAB_INTEGRATION_BOUNDARIES.md`.
Owner: cross-module integration workstream.
Non-goal: this document does not implement or duplicate Worker/D1, source migration, Code Studio, Build Center, Staging, Activity Log, Security Center, Release Center, or AI.

## Purpose

Prevent each module from appearing complete while using incompatible project identities, source revisions, manifests, job identifiers, or lifecycle states. Every row is a contract between modules. The owning implementation workstream supplies operational evidence; this document defines what integration QA must verify.

## Canonical envelope

Every source-bearing operation and its persisted event must resolve to the same immutable envelope:

| Field | Required invariant | Reject when |
|---|---|---|
| `project_id` | Explicitly identifies Android Group or Website | Missing, inferred, or cross-project |
| `revision_id` | Immutable registered source revision | Draft, mutable alias, unknown, or stale |
| `manifest_sha256` | SHA-256 of the complete canonical project manifest | Missing, malformed, or mismatch |
| `environment` | Explicit development, staging, or production | Missing or silently escalated |
| `operation_id` | Stable ID for the logical operation/job | Regenerated between modules |
| `actor_id` | Server-verified identity and role | Client-asserted or unauthenticated |
| `artifact_sha256` | Required after an artifact exists | Missing or differs from stored artifact |

A module may add fields, but must not rename, reinterpret, or replace these canonical fields. Never use a display label as an identifier.

## Cross-module traceability matrix

| Producer → Consumer | Shared identity | Required evidence at handoff | Fail-closed condition |
|---|---|---|---|
| Source Vault → Code Studio | project, revision, manifest | Read authorization, manifest verification, file tree hash | Any missing file, extra file, hash mismatch, or wrong project |
| Code Studio → Revision Registry | project, base revision, patch hash, actor | Reviewable diff and approval record; new immutable revision + manifest | Direct overwrite, unapproved patch, or changed base revision |
| Revision Registry → Build Center | project, revision, manifest, environment, operation | Build request references exact approved revision | Alias/latest pointer used instead of immutable revision |
| Build Center → Staging | operation, revision, manifest, artifact hash, target identity | Build provenance and artifact metadata | Build failure, provenance gap, artifact hash mismatch |
| Staging → Activity Log | operation, revision, artifact hash, actor | Server-side lifecycle events and terminal result | Client-supplied success or missing terminal state |
| Staging → Security Center | actor, role, environment, target, policy result | Evaluated authorization and policy evidence | Policy state unknown or authorization bypass |
| Staging → Release Center | revision, manifest, artifact hash, target, staging result | Successful staging evidence bound to exact artifact | Draft/stale source, failed staging, target mismatch |
| Backup → Restore | paired Android/Website revision IDs and manifests | Download, decrypt, extract to new empty destination, complete tree verification | Partial restore, destination collision, pair mismatch |
| Release Center → Production boundary | approved candidate identity and separate authorization | Explicit release authorization and immutable release record | Any staging action implicitly deploys, signs, or sends FCM |

## Fixed target assertions

### Android Group
- Required application ID: `com.palapa.toserba.group`.
- Verify the built artifact itself, not only Gradle source declarations.
- Record actual variant, merged manifest identity, versionName, versionCode, signing-certificate identity (fingerprint only), source revision, manifest hash, artifact hash.
- Reject debug/staging/alternate package IDs and any versionCode not greater than the currently accepted production release.
- Never expose signing secrets in manifests, logs, source bundles, or CI output.

### AsetTrack Website
- Required Firebase project: `palapa-toserba`.
- Required Hosting site: `palapa-toserba.web.app`.
- Record effective project, Hosting target, public directory, source revision, manifest hash, and artifact hash.
- Staging must use an isolated non-production target. Production identity validation is a guard, not permission to deploy.

## Lifecycle vocabulary

Use one normalized lifecycle vocabulary in UI, API, event storage, and tests:

`draft → submitted → validated → approved → queued → running → succeeded | failed | cancelled`

Rules:
- A transition must be authorized by the server and recorded once against the same `operation_id`.
- Terminal states are immutable. A retry creates a new operation ID linked to the prior attempt.
- `succeeded` is valid only when all required output hashes and provenance are present.
- `approved` does not mean `deployed`; `built` does not mean `staged`; `staged` does not mean `released`.
- UI may display friendly localized labels, but stored/API values remain stable.

## Integration regression scenarios

Run these against a non-production environment once the relevant modules exist. Record request IDs, revision IDs, manifest hashes, artifact hashes, timestamps, and outcomes; redact credentials and personal data.

1. **Cross-project substitution:** submit an Android revision to a Website build target and vice versa. Both must be rejected before execution.
2. **Revision substitution:** change the revision ID after approval while retaining the old manifest. The operation must fail before reading/building source.
3. **Manifest tampering:** alter one file, omit a file, and add an unlisted file. Each case must fail verification.
4. **Stale approval:** create a patch against revision A, register revision B, then attempt to approve/apply the old patch without rebasing. The operation must be rejected or require a new review.
5. **Operation continuity:** trace one operation from request through build, staging, audit, security evidence, and release candidate. Every record must retain the same operation ID and immutable source identity.
6. **Artifact substitution:** replace the artifact after staging verification. Release eligibility must be revoked by hash mismatch.
7. **Identity spoofing:** use a wrong Android application ID and wrong Firebase project/Hosting target. Both must be rejected from effective artifact/config inspection.
8. **Lifecycle spoofing:** attempt client-side insertion of a successful Activity Log event or a terminal-state rewrite. The server must reject it.
9. **Retry isolation:** retry a failed operation. The retry gets a new operation ID and retains a link to the failed attempt; it must not overwrite its history.
10. **Restore integrity:** restore each project into a new empty location and compare the complete file tree and manifest, not only the encrypted archive checksum.
11. **Production isolation:** attempt deployment, signing, FCM, or production publication from Code Studio, Build Center, or Staging. All must be denied unless the distinct production authorization path is invoked.
12. **No-cost enforcement:** verify no paid service, billing, trial, payment method, private runner, or self-hosted runner is invoked. A quota/eligibility failure must stop safely, not fall back to a paid path.

## Evidence record template

For each scenario, store a machine-readable or exportable record containing:

- scenario ID and test version;
- environment and test timestamp;
- actor/role (non-secret identifier);
- project ID, revision ID, manifest SHA-256;
- operation ID and related operation ID, if retry;
- expected result and observed result;
- artifact SHA-256 and target identity, when applicable;
- evidence reference (log/event/test report);
- pass/fail/blocked status and blocker owner.

Never mark a scenario passed from documentation, a mocked response, or a UI screenshot alone. A blocked scenario remains blocked until the live non-production path supplies verifiable evidence.

## Ownership and activation gate

The infrastructure/module workstream owns implementation and operational evidence for its modules. This integration workstream owns only checking the shared contract and cross-module regression outcomes. Do not edit or dispatch the other workstream's module implementation to satisfy this matrix.

Production remains locked. This matrix grants no permission to deploy, publish APKs, sign production artifacts, send FCM, alter Firebase/Cloudflare production resources, or enable billing.
