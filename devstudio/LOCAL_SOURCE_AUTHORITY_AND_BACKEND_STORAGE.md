# Local source authority and DevStudio backend storage contract

Status: implementation contract prepared; live backend activation remains gated. This document is authoritative for the current transition and supersedes any older cloud-first wording that would make B2 or GitHub the source of truth.

## 1. Authority boundary

- The owner's local Android and Website working folders are the sole canonical source of truth.
- The Android and Website source folders remain authoritative for edits, approvals, and release decisions. A cloud copy is a verified mirror/recovery copy, not an independent authority and never overwrites local source automatically.
- Backblaze B2 bucket `palapa-devstudio-vault`, prefix `devstudio/source/`, stores immutable encrypted source snapshots and verified revisions as backend-managed storage.
- Dropbox `/DevStudio-Backups` is an independent encrypted backup destination.
- GitHub stores DevStudio control-plane code, schemas, tests, workflows, and verification evidence only. It must never receive AsetTrack source archives or plaintext source.
- A restore is staged into a new isolated folder. It is compared against the recorded manifest and hashes; it never replaces canonical local folders without a separate explicit approval.

## 2. Backend connection boundary

The Cloudflare Worker is the only component allowed to communicate with B2. Browser clients and GitHub-hosted runners never receive B2 application credentials, B2 authorization tokens, upload URLs, or provider object IDs as authority.

The Worker B2 adapter is `worker/src/b2-private-source-vault.js`. It must:
- authenticate server-side using Worker secrets;
- validate the exact bucket ID/name and `devstudio/source/` prefix;
- accept exactly `listFiles`, `readFiles`, and `writeFiles`; reject delete and every extra capability;
- generate object names server-side and reject traversal/unsafe names;
- enforce the 50 MiB archive and 8 KiB manifest limits;
- verify SHA-256 before write and after provider read-back by exact B2 file ID;
- refuse ambiguous or conflicting immutable object names;
- never expose provider credentials or raw provider errors to clients.

## 3. Safe source-send flow (local canonical source -> backend mirror)

1. Read only the approved local Android and Website working folders.
2. Build a deterministic manifest containing project, revision identity, target, file paths, sizes, and per-file hashes. Exclude credentials, signing material, user data, local caches, and generated output unless a separately approved contract includes them.
3. Create the encrypted source bundle locally. Verify authenticated decryption, manifest, archive safety, file hashes, and package/project identity before transfer.
4. Send the encrypted bundle through the authenticated DevStudio Worker intake endpoint. The browser session must be owner/operator authorized, same-origin, CSRF protected, rate limited, and the request must carry a timestamped single-use HMAC nonce bound to method, path, content length, and both digests.
5. The Worker reserves the revision and quota claim in D1 before provider writes. It uploads immutable objects to B2 and verifies exact file-ID read-back and SHA-256 before marking storage evidence.
6. The Worker returns only an opaque revision receipt and digest metadata. It never returns B2 credentials or upload URLs.
7. The local canonical source remains unchanged. A failed or partial transfer is recorded for reconciliation; it does not trigger delete, overwrite, or source replacement.

## 4. Safe source-read flow (backend mirror -> isolated consumer)

1. An authorized workflow requests a short-lived, single-use source-access ticket. GitHub Actions authenticates with GitHub OIDC pinned to repository ID, owner ID, main ref, workflow ref/SHA, run ID, and staging environment.
2. D1 stores only the ticket hash and binds the ticket to project, revision, target, source digest, manifest digest, workflow identity, run, and expiry.
3. The runner presents the opaque ticket to the Worker. It never receives B2 credentials or object keys.
4. The Worker revalidates the ticket, expiry, run binding, revision evidence, bucket scope, exact object names, expected sizes, and SHA-256. The ticket is consumed only after successful provider read-back.
5. The Worker streams the archive and exact manifest bytes to an ephemeral staging runner. The runner verifies the digest again before safe extraction into an isolated temporary directory.
6. The runner removes plaintext source and temporary artifacts at job completion. It cannot publish production or overwrite canonical local source.

## 5. Required activation gates

The existing source-intake and runner-ticket handlers contain independent source-code activation locks. Keep them locked until all of these are evidenced:
- the live D1 migration ledger and rollback/backup state are reconciled; migrations 0011, 0012, and 0013 are confirmed present and consistent with the deployed schema;
- live Worker secrets are present without reading or printing their values;
- the B2 key passes exact bucket/prefix/capability checks with no delete permission;
- a non-production synthetic canary completes upload, exact file-ID read-back, and digest verification;
- D1 claim, nonce, ticket, quota, and reconciliation behavior passes integration tests against the live schema;
- free-tier/account limits and zero-spend guardrails remain valid;
- owner explicitly approves the operational activation separately.

No production deployment, D1 migration, billing change, paid service, AI activation, build dispatch, or production feature unlock is implied by this contract.

## 6. Current verified restore evidence (2026-12-16)

The owner reports:
- encrypted source archive stored in B2 and downloaded again with identical bytes;
- SHA-256 MATCH and HMAC MATCH;
- authenticated decryption PASS;
- restore test PASS with Android 125 files and Website 178 files;
- local canonical source folders remain intact.

This proves encrypted archive storage/read-back and restore integrity. It does not, by itself, prove that the DevStudio Worker intake/read endpoints are deployed, activated, or integrated with the live D1 ledger. Keep those claims separate.

## 7. Acceptance criteria

- Local Android and Website folders remain canonical and unchanged by cloud operations.
- A backend upload is accepted only after B2 exact read-back digest verification and durable D1 evidence.
- A backend download is available only through a bound, short-lived, single-use ticket and is digest-verified before extraction.
- No browser or runner receives B2 credentials.
- No delete capability or delete endpoint is used.
- No automatic cloud-to-local overwrite is possible.
- All source changes continue to originate from the local canonical source and approved change workflow.
