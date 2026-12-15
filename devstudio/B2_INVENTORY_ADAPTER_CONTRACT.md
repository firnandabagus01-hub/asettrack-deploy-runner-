# Backblaze B2 Inventory Adapter — Implementation Contract

## Status: design only; no provider calls or credentials

This document defines the next implementation boundary for the private DevStudio vault. It does not connect to Backblaze B2, read account data, create application keys, change bucket settings, apply D1 migrations, or deploy a Worker.

## Why ordinary file-name listing is insufficient

The quota ledger must represent bytes that remain stored and may consume capacity, not merely the latest visible name for each object.

The adapter must use the B2 Native API and treat the following as distinct inventory sources:

1. **All file versions:** enumerate with `b2_list_file_versions`, not only `b2_list_file_names`. Preserve each file ID/version and action. Include stored versions that remain retained, including versions hidden by a hide marker; a hide marker is not proof that older data bytes have been deleted. Use `contentLength` for file-version byte size. Do not count folder markers or hide markers as object bytes.
2. **Unfinished large-file uploads:** enumerate every page from `b2_list_unfinished_large_files`. For each upload with action `start`, enumerate its uploaded parts using `b2_list_parts` and account conservatively for every part that still occupies provider storage. A started upload with no measurable part inventory must make the snapshot degraded, not silently count as zero.
3. **Pagination completeness:** continue until the provider returns a null continuation token. A repeated token, malformed page, duplicate identity with conflicting metadata, unexpected action, authorization error, timeout, rate limit, or page limit reached before completion makes the entire snapshot incomplete/degraded.
4. **Stable scan:** because the two listings are separate paginated scans, do not assume they are an atomic point-in-time view. The implementation must detect mutations during the scan or perform a bounded verification pass; if it cannot establish a consistent generation, it must not publish a complete inventory.

Official API references:
- [b2_list_file_versions](https://www.backblaze.com/apidocs/b2-list-file-versions)
- [b2_list_unfinished_large_files](https://www.backblaze.com/apidocs/b2-list-unfinished-large-files)
- [b2_list_parts](https://www.backblaze.com/apidocs/b2-list-parts)
- [b2_authorize_account](https://www.backblaze.com/apidocs/b2-authorize-account)

## Required adapter output

The provider adapter must return a typed internal result, never a partial success:

- `complete: true` only after every required listing and per-upload part listing has completed and consistency checks pass.
- `observed_bytes`: sum of all retained stored file-version bytes plus provider-resident unfinished part bytes, with no double counting.
- `object_count`: count of unique stored file versions and separately tracked unfinished upload parts included in the byte total.
- Stable opaque object references: SHA-256 of a canonical identity tuple containing provider bucket identity and provider file/version or large-file/part identity. Raw names, IDs, bucket identifiers, and provider metadata must never be returned by the API or Security Center.
- `inventory_sha256`: digest over a deterministic, sorted canonical representation of all counted identities and sizes, plus scan metadata needed to prove completeness.
- `observed_at`, `completed_at`, `generation`, and a short explicit expiry. Expired snapshots cannot authorize reservations.

If the provider cannot establish whether an item consumes storage or cannot provide its exact byte count, the adapter must return degraded/unknown. It must never guess, omit, or treat unknown bytes as zero.

## Pagination and defensive limits

- Use the exact continuation fields returned by the matching endpoint: `nextFileName` plus `nextFileId` for file versions; `nextFileId` for unfinished large-file uploads.
- Enforce a maximum page count, maximum total items, maximum scan duration, and maximum response size. Hitting any limit before a null continuation token is a failed inventory.
- Detect continuation-token cycles and repeated item identities.
- Retry only transient failures with bounded backoff. A retry must not cause a partial result to be committed as complete.
- Keep provider error bodies and credentials out of logs and client responses.

## Cost and free-tier protection

B2 documents `b2_list_file_versions` as a Class C transaction and notes that requesting more than 1,000 returned file versions can count as multiple transactions. Inventory frequency and page size therefore affect operation usage. Before any live adapter is enabled, calculate a worst-case daily Class C request budget from the maximum object/version count, unfinished upload count, per-upload part enumeration, retry allowance, and reconciliation frequency.

Do not automatically increase provider caps, disable alerts, or run unbounded scans. A budget breach must stop reconciliation safely and mark inventory stale/degraded; stale inventory blocks new upload reservations under the existing ledger contract.

## Integration boundary

The trusted Worker integration must:
1. Keep B2 application key material in Worker secrets only; never in browser code, D1, source files, logs, or chat.
2. Use a narrowly scoped application key with only the capabilities required for authorization and listing. Do not grant write/delete capabilities to the inventory-only credential.
3. Verify the expected bucket identity from trusted configuration, not from request input.
4. Write inventory snapshot metadata, object references, and quota-state pointer as one atomic D1 operation only after a complete scan.
5. Preserve the previous successful snapshot on scan failure but mark current inventory unusable/stale for admission; do not replace it with a partial snapshot.
6. Never delete, hide, cancel, overwrite, or otherwise mutate provider objects during inventory or reconciliation.
7. Expose only coarse status and rounded usage bands to the UI.

## Acceptance tests before staging

Use a mock B2 API; no real provider connection is required for these tests:

- Multiple pages, empty final page, and exact null-token termination.
- More than 1,000 versions and continuation pair correctness.
- Hidden versions and hide markers; count retained stored versions, not marker bytes.
- Multiple versions of the same name remain distinct.
- Unfinished large uploads with multiple parts and pagination.
- Unfinished upload with an unmeasurable part list fails closed.
- Duplicate/cyclic continuation tokens fail closed.
- Mutation during scan or inconsistent verification pass fails closed.
- 401/403/429/5xx, timeout, malformed JSON, missing fields, unexpected action, and response-size limits fail closed.
- Deterministic digest independent of page boundaries/order.
- Class C budget calculation and bounded retries.
- No raw provider identifiers, object names, or error bodies in API/UI/log output.
- No D1 snapshot is marked complete until the full adapter result passes every check.

## Activation gates

This contract does not authorize provider connection or deployment. Live staging requires separate owner approval, verified provider caps, narrowly scoped credentials, the ledger migration reviewed and separately approved for staging, and non-production test objects. Production remains locked until staging reconciliation, upload streaming, deletion accounting, restore, and failure-recovery tests pass.
