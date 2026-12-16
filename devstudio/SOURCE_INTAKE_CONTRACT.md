# Private source intake contract

Status: protected `POST /api/v1/source-intake` route is registered but independently source-code locked. The B2 private source adapter, quota-aware D1 claim schema, replay ledger, and tests are prepared. No provider is connected, no source upload is accepted, and build dispatch remains disabled.

## Accepted bundle
- One ZIP archive, maximum 50 MiB; ZIP local-file, empty-archive, or data-descriptor signatures only.
- Only registered targets: `website` and `android-group`.
- Manifest is exact UTF-8 JSON bytes, maximum 8 KiB, with exactly:
  `manifest_version`, `project_slug`, `revision_id`, `target`, `archive_size`, `source_sha256`.
- SHA-256 of exact archive and manifest bytes must match the signed request headers.
- HMAC binds method, exact path, timestamp, nonce, both digests, and content length; timestamp tolerance is five minutes.
- The authenticated operator/admin session, origin, CSRF token, per-user/IP rate limits, and owner activation lock are independent gates.
- The manifest is transported separately from the ZIP body in a bounded base64url header.
- Before a revision can be stored, the Worker parses the ZIP central directory without extracting it and rejects traversal/absolute/drive paths, backslashes, duplicate case-folded names, symlinks, encryption, unsupported compression, ZIP64/multi-disk archives, overlapping local entries, excessive entry counts, entries above 50 MiB, total expanded size above 250 MiB, and compression ratios above 100:1.
- This is intake screening, not extraction approval: any future staging extractor must repeat path/type/size checks while streaming decompression into a fresh isolated workspace, enforce actual expanded-byte limits, and reject links and special files. No extraction or build dispatch is implemented by this change.

## Private storage and quota
- Dedicated B2 source-vault key is separate from the existing read-only inventory key.
- Key scope must be exactly one bucket and `devstudio/source/` prefix. It must provide `listFiles`, `readFiles`, and `writeFiles`. The currently configured owner-managed key also reports `deleteFiles`; the adapter tolerates that known extra capability but exposes and calls no delete operation. This remains a credential-scope risk, not least privilege.
- The adapter verifies SHA-256 before upload and reads back by provider file ID, checking exact byte count and SHA-256.
- D1 migration `0011_private_source_intake_claims.sql` requires candidate migrations 0004 and 0005; migration `0012_source_intake_evidence_guards.sql` hardens initial claim state, immutable provider read-back evidence, paired verification identity/timestamp, and fresh inventory proof before quota release. Candidate migration `0013_source_access_tickets.sql` adds one-time, run-bound verification/build-download/artifact-upload tickets with immutable identity, expiry, single-use consumption, and audit events. It reserves archive + manifest bytes against a fresh complete inventory and the shared 8 GiB hard limit.
- The quota reservation is released only after a later complete inventory proves both exact B2 file-ID references and byte lengths. Incomplete or stale inventory blocks admission.
- A failed/partial upload retains its claim and quota reservation for reconciliation; it is not silently retried or overwritten.

## Immutable revision and staging
- D1 enforces unique project/revision and project/source-hash identities. Claim identity and nonce records are immutable; active nonces cannot be deleted.
- A revision row is registered only after both provider objects pass read-back verification.
- Storage status is distinct from verification status. A revision is not build-eligible until the immutable `revision_verifications` attestation matches project, revision, source SHA-256, and manifest SHA-256.
- Build requests remain limited to Development/Staging and targets `website` / `android-group`. Production remains excluded from intake and build dispatch.
- A successful staging job is still required before a separately reviewed production request.

## Activation blockers — do not bypass
1. Confirm the real B2 bucket exists, is private, and has enough remaining free allowance. Confirm current free-tier limits and any payment-method requirement in the provider account; do not infer this from prior tests.
2. Use the existing owner-managed bucket- and prefix-scoped source key. Its observed `deleteFiles` capability is a documented residual risk; do not claim least-privilege isolation. Keep credentials only in Worker secrets.
3. Reconcile the live D1 migration ledger and verified backup/rollback path. Apply 0004/0005/0011 only after their prerequisites are proven and deployment is explicitly approved.
4. Set `SOURCE_INTAKE_LEDGER_READY=true` only after migrations 0011–0013 are applied and tested. The source-code owner lock remains independently required.
5. Perform a synthetic canary upload/read-back and verify quota accounting without adding source code or enabling billing.
6. ZIP intake screening is implemented in the Worker and the offline `devstudio/scripts/verify_source_bundle.py` verifier now performs bounded safe extraction, CRC validation, path/symlink/special-file rejection, generated/secret-file exclusions, and target-specific Website/Android Group checks, including npm lockfile consistency and pinned Gradle wrapper checksum/dynamic dependency rejection. The verifier is CI-tested and the Worker has an OIDC-bound report endpoint that can create an immutable D1 attestation after a consumed verification ticket. A local Windows ZIP + manifest packer is prepared at `devstudio/scripts/New-PalapaSourceBundle.ps1`; it does not upload source. The Worker-side GitHub OIDC verifier helper, candidate one-time ticket ledger, and internal ticket/source retrieval routes are prepared. The ticket/source routes and immutable verification-report route retain a hard-coded owner activation lock and require runtime flags plus the candidate D1 migrations before they can operate. A manual source-verification workflow is prepared but disabled by default through `DEVSTUDIO_SOURCE_VERIFICATION_ENABLED`; it checks out only automation code and never executes project code. Remaining blockers are B2 bucket/key provisioning, live D1 migration reconciliation, synthetic canary, artifact write-back, isolated staging build workflow/container, and explicit owner activation.

No project source, source archives, secrets, or binaries may be committed to this GitHub repository, GitHub releases, or Actions artifacts. GitHub stores automation, schemas, and validation only.
