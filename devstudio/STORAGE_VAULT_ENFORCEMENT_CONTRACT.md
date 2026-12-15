# DevStudio Private Vault — Quota Enforcement Contract

## Status

Design contract only. This document does not connect a provider, create credentials, change B2 buckets, or activate storage operations. The Worker currently has no private-vault upload route and reports the vault as not connected.

## Fixed internal policy

All values are binary GiB (1 GiB = 1,073,741,824 bytes):

- Warning at 6 GiB.
- Critical at 7.5 GiB.
- Hard ceiling at 8 GiB.
- An upload may reach exactly 8 GiB; it must be rejected if projected usage would exceed 8 GiB.

This is an internal DevStudio capacity policy, separate from provider daily spend caps and free-tier allowances.

## Required enforcement model

The quota decision must be made before any bytes are accepted by the storage provider. A client-side check or a standalone helper is not enforcement.

1. Authenticate the caller and authorize the project, revision, and upload operation.
2. Validate the declared byte length as a positive safe integer and enforce a separate per-object maximum.
3. Require a fresh, successful inventory snapshot for the entire private vault. If inventory is missing, stale, incomplete, or inconsistent, fail closed and do not start an upload.
4. Atomically reserve the incoming byte count in the metadata database before contacting the provider. The reservation must account for all other outstanding reservations.
5. Stream the upload with a strict byte counter; abort if actual bytes differ from the reserved length or exceed it.
6. Verify the provider-side object identity and exact stored size before finalizing the reservation.
7. Keep the reservation charged until the object is confirmed in the inventory. A timeout or worker crash must never silently release reserved capacity.
8. Make retries idempotent with a unique reservation/upload ID. Repeated finalize or cancel requests must not double-count or release capacity twice.

## Concurrency and accounting invariants

- Concurrent uploads must serialize through one atomic quota ledger operation. Two requests must never both pass based on the same stale free-space calculation.
- The admission predicate is: observed bytes + outstanding reserved bytes + incoming bytes must be less than or equal to 8 GiB.
- Reservation creation, ledger increment, and audit event must be atomic.
- A failed reservation must leave the ledger unchanged.
- A reservation is released only after a provider-side check proves that no object was committed, or after a confirmed deletion/reconciliation outcome.
- A successful upload moves bytes from reserved to observed usage without a period in which the bytes are unaccounted.
- Deletes reduce observed usage only after provider confirmation. Provider versions and unfinished large-file uploads must be included if they consume billable storage.
- Inventory snapshots need a timestamp, generation/identity, completeness marker, and digest. Do not treat a partial listing as authoritative.

The implementation must use database-supported atomicity/constraints rather than an in-memory lock, because Worker instances can run concurrently and independently.

## Reconciliation

A scheduled or explicitly invoked reconciliation process must compare the provider's complete inventory with the metadata ledger. It must account for object versions, incomplete multipart/large-file uploads, and interrupted operations. On mismatch, mark accounting as degraded, stop new uploads, retain conservative reservations, and create an audit event. Never delete or overwrite provider objects automatically to repair a mismatch.

## User-visible status

The authenticated Security Center may expose only coarse values: normal, warning, critical, full, or unknown/degraded, plus a rounded usage band and last successful inventory time. Never expose bucket names, object keys, account identifiers, credentials, provider error bodies, or signed URLs.

- At 6 GiB: warning.
- At 7.5 GiB: critical.
- At 8 GiB: full; all new uploads are rejected.
- Unknown or stale inventory: unavailable/degraded; all new uploads are rejected.

## Acceptance tests required before activation

- Exact threshold boundaries and exact-8-GiB admission.
- One byte over the cap is rejected.
- Two or more concurrent reservations cannot collectively exceed the cap.
- Reservation insert/update failures are atomic and leave no partial ledger state.
- Duplicate request/finalize/cancel operations are idempotent.
- Actual streamed size smaller or larger than declared size is handled safely.
- Provider timeout, Worker crash, retry, and reconciliation preserve accounting.
- Stale, incomplete, or inconsistent inventory blocks uploads.
- Versioned objects and unfinished large-file uploads are included in usage.
- Confirmed deletion reduces usage once; unconfirmed deletion does not.
- Security Center exposes only coarse status and does not leak provider metadata.
- All tests run against a mock storage adapter first, then staging with non-production test objects.

## Activation gates

No production activation until all of the following are separately reviewed and verified:

- The owner confirms the exact provider account, bucket, region, and free-tier/cost controls in the provider dashboard.
- A private storage adapter is implemented using narrowly scoped credentials held only as Worker secrets.
- Atomic reservations, upload streaming, verification, and reconciliation pass the acceptance suite.
- Staging tests prove both successful uploads and fail-closed behavior at every threshold.
- Backup and restore behavior is verified without overwriting existing data.
- The owner explicitly approves provider connection and any production Worker configuration/deployment.

Until then, the quota policy module is only a tested calculation helper. It does not protect real storage uploads.
