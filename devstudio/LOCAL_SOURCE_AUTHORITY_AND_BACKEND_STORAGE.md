# B2 primary source authority and DevStudio backend contract

Status: architecture decision confirmed by owner on 2026-12-16. Backblaze B2 is the authoritative source store; PC folders are backup copies only. Operational Worker integration remains gated and must not be represented as live until canary acceptance passes.

## 1. Authority boundary

- Backblaze B2 bucket `palapa-devstudio-vault`, prefix `devstudio/source/`, is the intended authoritative repository for approved Android and Website source revisions.
- The PC's Android and Website working folders are local backup/working copies, not the authority. They must be kept recoverable, but a local edit is not canonical until submitted to DevStudio and committed as a verified B2 revision.
- Dropbox `/DevStudio-Backups` is an independent encrypted backup destination.
- GitHub stores DevStudio control-plane code, schemas, tests, workflows, and verification evidence only. It must never receive AsetTrack source archives or plaintext source.
- B2 revisions are immutable. An approved change creates a new revision; it never silently overwrites an earlier revision.
- A restore from B2 to PC is staged into a new isolated folder, checked against manifest and hashes, then promoted to the local backup folder only after explicit approval. Never auto-overwrite a working folder.

## 2. Backend connection boundary

The Cloudflare Worker is the only component allowed to communicate with B2. Browser clients and GitHub-hosted runners never receive B2 application credentials, B2 authorization tokens, upload URLs, or provider object IDs as authority.

The Worker B2 adapter is `worker/src/b2-private-source-vault.js`. It must:
- authenticate server-side using Worker secrets;
- validate exact bucket ID/name and `devstudio/source/` prefix;
- require `listFiles`, `readFiles`, and `writeFiles`; tolerate only the existing key's known `deleteFiles` capability for compatibility, but never expose or call delete. This remains a residual credential risk, not least privilege.
- generate object names server-side and reject traversal/unsafe names;
- enforce the 50 MiB archive and 8 KiB manifest limits;
- verify SHA-256 before write and after provider read-back by exact B2 file ID;
- refuse ambiguous or conflicting immutable object names;
- never expose provider credentials or raw provider errors to clients.

## 3. Safe source-send flow (PC backup/approved intake -> B2 authority)

1. DevStudio reads an explicitly selected local backup snapshot or an approved online workspace revision.
2. Build a deterministic manifest containing project, revision identity, target, file paths, sizes, and per-file hashes. Exclude credentials, signing material, user data, local caches, and generated output unless separately approved.
3. Create the encrypted source bundle. Verify authenticated decryption, manifest, archive safety, file hashes, and package/project identity before transfer.
4. Send the encrypted bundle through the authenticated DevStudio Worker intake endpoint. The browser session must be owner/operator authorized, same-origin, CSRF protected, rate limited, and the request must carry a timestamped single-use HMAC nonce bound to method, path, content length, and both digests.
5. The Worker reserves the revision and quota claim in D1 before provider writes. It uploads immutable objects to B2 and verifies exact file-ID read-back and SHA-256 before marking storage evidence.
6. The Worker returns only an opaque revision receipt and digest metadata. It never returns B2 credentials or upload URLs.
7. Only after durable D1 evidence and B2 read-back verification is the revision canonical. A failed or partial transfer remains uncommitted and does not replace the current canonical revision.

## 4. Safe source-read flow (B2 authority -> online workspace or PC backup)

1. An authorized workflow requests a short-lived, single-use source-access ticket. GitHub Actions authenticates with GitHub OIDC pinned to repository ID, owner ID, main ref, workflow ref/SHA, run ID, and staging environment.
2. D1 stores only the ticket hash and binds the ticket to project, revision, target, source digest, manifest digest, workflow identity, run, and expiry.
3. The runner presents the opaque ticket to the Worker. It never receives B2 credentials or object keys.
4. The Worker revalidates the ticket, expiry, run binding, revision evidence, bucket scope, exact object names, expected sizes, and SHA-256. The ticket is consumed only after successful provider read-back.
5. The Worker streams the archive and exact manifest bytes to an ephemeral staging runner. The runner verifies the digest again before safe extraction into an isolated temporary directory.
6. The runner removes plaintext source and temporary artifacts at job completion. It cannot publish production or overwrite the PC backup automatically.

## 5. Required activation gates

The existing source-intake and runner-ticket handlers contain independent source-code activation locks. Keep them locked until all of these are evidenced:
- the live D1 migration ledger and rollback/backup state are reconciled; migrations 0011, 0012, and 0013 are confirmed present and consistent with the deployed schema;
- live Worker secrets are present without reading or printing their values;
- the B2 key passes exact bucket/prefix checks and contains only the known capabilities accepted by the adapter; if `deleteFiles` remains on the existing key, record it as a residual credential risk and do not claim least-privilege isolation;
- a non-production synthetic canary completes upload, exact file-ID read-back, and digest verification;
- D1 claim, nonce, ticket, quota, and reconciliation behavior passes integration tests against the live schema;
- free-tier/account limits and zero-spend guardrails remain valid;
- owner explicitly approves operational activation separately.

No production deployment, D1 migration, billing change, paid service, AI activation, build dispatch, or production feature unlock is implied by this document.

## 6. Current evidence and honest status (2026-12-16)

The owner reports that the encrypted source archive is stored in B2, downloaded again with identical bytes, SHA-256 and HMAC match, authenticated decryption passed, and restore test passed (Android 125 files; Website 178 files). This establishes an independently verified encrypted B2 archive and restore test.

It does NOT establish that the DevStudio Worker intake/read endpoints are deployed, activated, or integrated with live D1. The source adapter and protected handlers exist in code but remain activation-locked. Keep these facts distinct.

## 7. Acceptance criteria

- B2 is the authoritative store for approved source revisions.
- A revision becomes canonical only after B2 exact read-back digest verification and durable D1 evidence.
- A source download is available only through a bound, short-lived, single-use ticket and is digest-verified before extraction.
- No browser or runner receives B2 credentials.
- No delete operation or delete endpoint is exposed or used. The existing key's `deleteFiles` capability remains a documented residual risk until the key scope is changed;
- PC copies are refreshed from verified B2 revisions and are never silently promoted over B2.
- No automatic cloud-to-PC overwrite is possible.
- Online editing/building can continue without the PC once the authenticated read/write path and independent backup/restore are operational.
