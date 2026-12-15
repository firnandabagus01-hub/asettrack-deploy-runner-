# DevStudio Vault Quota Ledger — Candidate Migration

## Status: candidate only, not deployed

Migration: `schema/0005_atomic_vault_quota_ledger.sql`

This migration adds a D1-backed accounting model for the private vault. It does not connect Backblaze B2, create provider credentials, add upload routes, apply itself to a live D1 database, or activate storage protection.

## Accounting model

- A trusted reconciler records immutable inventory generations and hashed object references.
- The quota state is usable only when the current inventory is complete, internally consistent, and not expired.
- Upload reservations are inserted only against the current inventory generation.
- Database triggers atomically increment/decrement the outstanding reservation counter with reservation lifecycle transitions.
- Admission checks observed bytes + reserved bytes + incoming bytes against the 8 GiB ceiling.
- A reservation remains charged through provider verification. It becomes committed only after a later complete inventory confirms the exact object hash and byte size.
- A reservation can be released only after a later complete inventory proves that the object is absent.
- Idempotency keys, reservation identity, inventory generations, and reservation history are retained and immutable where appropriate.
- An over-cap existing inventory can still be recorded for truthful status; it cannot admit new uploads.

## Required trusted service behavior

The future Worker must:
1. Authenticate and authorize the caller and project.
2. Validate the declared size and enforce a separately reviewed per-object limit.
3. Obtain a fresh, complete provider inventory; partial listings must never be marked complete.
4. Write the snapshot, object rows, and quota-state pointer in one D1 batch.
5. Insert a reservation before sending any bytes to the provider.
6. Stream with a strict byte counter and verify provider-side object identity and size.
7. Keep reservations charged across timeouts/crashes until inventory reconciliation proves commit or absence.
8. Fail closed on provider, database, inventory, or reconciliation uncertainty.

The migration's trigger-level guards are defense in depth, not caller authentication. Only a trusted Worker path may be allowed to write inventory and quota state.

## Validation

`scripts/test_vault_quota_ledger.py` exercises SQLite-compatible schema behavior:
- unknown, degraded, and stale inventory rejection;
- aggregate reservations and concurrent-over-cap prevention;
- idempotency and immutable reservation identity;
- exact-cap and one-byte-over boundaries;
- commit after later inventory confirms exact size;
- release only after later inventory proves absence;
- immutable inventory and retained reservation history.

The GitHub validation workflow runs this test. Passing CI proves the candidate schema behavior in SQLite, not D1 deployment, B2 integration, provider inventory completeness, or live upload enforcement.

## Activation remains separately gated

No D1 migration application, Worker deployment, B2 credential setup, bucket modification, production storage operation, or billing change is authorized by this candidate.
