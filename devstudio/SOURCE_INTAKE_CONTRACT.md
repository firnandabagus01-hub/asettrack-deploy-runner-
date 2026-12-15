# Private source intake contract

Status: intake route is registered but source-code locked. The private storage adapter and candidate D1 claims are prepared; no provider is connected, no source upload is accepted, and build dispatch remains disabled. This document does not claim that source upload is operational.

## Accepted bundle
- One ZIP archive, maximum 50 MiB at the current Worker contract boundary.
- Only registered targets: `website` and `android-group`.
- Manifest is UTF-8 JSON (maximum 8 KiB) with exactly:
  `manifest_version`, `project_slug`, `revision_id`, `target`, `archive_size`, `source_sha256`.
- SHA-256 of the exact archive bytes and exact manifest bytes must match the signed request headers.
- The request HMAC binds method, exact path, timestamp, nonce, both digests, and content length. Timestamp tolerance is five minutes.
- A nonce must be stored and consumed atomically in a persistent replay ledger before any object write. The current contract module validates signature shape and freshness but does not claim replay prevention or persist a nonce.

## Immutable revision admission
The canonical manifest bytes are hashed before parsing and must never be normalized and reserialized for digest comparison. A revision identifier is immutable: a repeated identifier with different archive or manifest hashes must be rejected, never overwritten. The verifier attestation must bind project, revision, source hash, manifest hash, report hash, verifier version, and actor. Existing candidate SQL migration `0004_verified_revision_attestations.sql` defines immutable insert-only attestations; it remains subject to the separate migration gate.

## Build admission and staging
Build requests remain limited to Development/Staging and the fixed Website / Android Group targets. The existing Build Center SQL requires an exact matching verifier attestation before inserting a queued job. Staging acceptance remains separate from production approval.

## Activation blockers — do not bypass
1. Select and verify a private storage adapter and its free quota, retention, and no-billing status. No provider is configured by this contract.
2. Implement atomic nonce consumption and immutable object creation in that adapter.
3. Register and authenticate the HTTP endpoint with the owner-controlled source-intake secret.
4. Register the source revision and immutable verification attestation in D1 only after read-back SHA-256 verification.
5. Add archive extraction safety checks and target-specific source validation before enabling any build dispatch.
6. Verify all storage and compute usage stays within confirmed free quotas. If billing or payment details are requested, stop.

Source archives must never be committed to this GitHub repository, GitHub releases, or Actions artifacts. GitHub remains automation and validation only.
