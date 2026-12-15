# Vault Reconciliation Activation Contract

Status: design contract only. This document does not activate reconciliation, connect B2, apply D1 migrations, or deploy a Worker.

## Purpose

Define the fail-closed sequence and separate activation gates for private-vault reconciliation. The service-only route is registered in the Worker and delegates to a tested handler. It has a source-level `OWNER_ACTIVATION_REQUIRED = true` lock, plus tracked Wrangler setting `VAULT_RECONCILIATION_ENABLED = "false"`. It also requires `DEVSTUDIO_API_ENABLED = "true"`, server-side secrets and bindings, and replay-protected HMAC authentication. Runtime variables alone cannot activate it; the source lock must be changed only after separate owner approval.

## Required execution sequence

1. Authenticate a dedicated reconciliation principal using a server-side trust boundary. A browser session, project membership, user-supplied `recordedBy`, or a public request parameter is not sufficient authority.
2. Acquire a single active reconciliation lease in D1 and allocate its monotonically increasing generation **before** scanning the provider. The lease must bind a unique run ID, generation, start time, expiry, and trusted principal. Concurrent runs must not both own the active lease.
3. In the same D1 transaction that acquires the lease, change quota inventory status to `degraded` (or `unknown`). This immediately blocks new upload reservations while the scan is running. A failed, timed-out, or abandoned scan must never leave a prior inventory marked fresh and admissible.
4. Use a narrowly scoped B2 application key with `listFiles` only. Do not request `writeFiles`, `deleteFiles`, or call `b2_list_parts`.
5. Enumerate all retained file versions and unfinished large uploads using bounded pagination. Any unfinished large upload, malformed response, duplicate identity, pagination cycle, limit breach, provider error, or mismatch between verification scans makes the run degraded/unknown.
6. Because B2 version listings and unfinished-upload listings are separate non-atomic operations, repeated scans only narrow race windows. They do not establish a provider-atomic snapshot. The UI and API must not claim atomic consistency.
7. Stage the complete inventory into D1 using the allocated lease generation. The snapshot remains incomplete while object rows are inserted in bounded batches.
8. Finalize and publish quota state only if the lease is still current, unexpired, and owned by the same run; the staged object count, byte sum, and digest match; and no newer generation has superseded it. Finalization and quota publication must be one D1 batch/transaction.
9. Release the lease after success. On failure, retain an auditable failed-run record and leave quota inventory status degraded/unknown. Expired leases must be safely recoverable without making partial inventory authoritative.

## Concurrency and stale-run rules

- Allocate generation at lease acquisition, not after provider scanning. Otherwise an older scan that finishes later could receive a higher generation and overwrite a newer scan.
- Every staging/finalization write must include the exact lease run ID and generation.
- A run that loses its lease must stop; it must not finalize, publish quota state, or clear another run's lease.
- A stale lease may be replaced only through a compare-and-swap transition that records why it expired. Never clear a lease based only on an application-side clock check.
- Reservations are admitted only against a complete, unexpired inventory generation that is the current published generation and whose digest/count/byte total match immutable D1 rows.

## HTTP and operational boundary

Before any route is considered:
- Require a dedicated service-to-service authentication mechanism and explicit server-side allow-list. The current candidate helper uses HMAC-SHA256 over the exact method/path/timestamp/nonce/body hash, a five-minute D1-clock timestamp window, a fixed service principal, and a one-time SHA-256 nonce claim with immutable audit history.
- Enforce method, origin where applicable, content type, strict body size/schema, per-principal and per-IP rate limits, and replay protection.
- Do not accept bucket IDs, provider URLs, credentials, generation IDs, expiry values, or recorder identity from the caller.
- Never return bucket names, file names, file IDs, object keys, provider response bodies, credential metadata, or raw exception messages.
- Return only coarse states such as `complete`, `degraded`, `unknown`, and a non-sensitive run reference.
- Record start, success, failure, lease recovery, and publication events in immutable audit history.

## Activation gates

All gates below require separate review before any live activation:
- Candidate D1 migrations 0005, 0006, and 0007 have been applied only in isolated test environments and pass the full trigger/ledger acceptance suite.
- A candidate lease migration and concurrency tests prove single-owner acquisition, expiry recovery, stale-run rejection, and generation ordering.
- A D1-backed integration test exercises the actual writer SQL and all migration triggers, not only a fake D1 adapter.
- B2 adapter tests cover pagination, retained versions, unfinished uploads, late-arriving unfinished uploads, scan drift, and provider failures.
- A dedicated least-privilege B2 key and exact bucket binding are reviewed without exposing secrets.
- Security review confirms that only the trusted reconciler can invoke the workflow.
- Owner explicitly approves live D1 migration, B2 credential configuration, Worker deployment, and any provider calls.

## Current state

- The inventory algorithm is tested with injected clients. The native B2 client performs only authorization and read-only listing requests when called; it has not been invoked against the user's bucket.
- The D1 writer, lease helpers, HMAC request authenticator, nonce ledger, orchestrator, and service-only `/internal/vault/reconcile` handler are implemented and covered by isolated tests. The route is registered but hard-disabled by `OWNER_ACTIVATION_REQUIRED = true` in source and `VAULT_RECONCILIATION_ENABLED="false"` in both tracked Worker configs; it additionally requires the global API flag, HMAC secret, B2 key, exact bucket ID, D1, and rate limiter. CI asserts the source lock and tracked defaults. This source lock is specifically necessary because the deployment workflow uses `--keep-vars`, which can preserve dashboard variables.
- The writer now requires the preallocated run ID/generation/owner from the lease and conditions snapshot creation, every object insert, finalization, and quota publication on that exact unexpired lease. Inventory completion and expiry timestamps are calculated from the D1 clock inside the atomic finalization/publication batch and read back from D1; Worker wall-clock skew cannot extend freshness.
- Lease expiry is checked against the D1 clock for each write; inventory freshness begins at finalization.
- A SQLite acceptance test executes the writer's lease-guarded SQL against candidate migrations and triggers. A production D1 integration test is still required before staging activation.
- No live D1 migration, B2 credential configuration, provider call, upload route, or Worker deployment is authorized by this contract. The Cloudflare dashboard/runtime overrides have not been inspected, so the tracked `false` setting is not a verified reading of the deployed environment.
