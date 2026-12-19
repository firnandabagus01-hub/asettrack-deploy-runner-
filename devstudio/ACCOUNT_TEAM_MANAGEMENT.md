# PALAPA DevStudio — Account & Team Management

## Product policy

PALAPA DevStudio is a private engineering workspace operated by the owner's technician team. It is not a public multi-tenant SaaS product.

- The owner can create accounts, invite technicians, switch accounts, and administer the team.
- Registered technicians are operational collaborators, not read-only visitors. Their standard role is intended to cover project operations: source read/edit, revisions, patch submission and review, development/staging workflows, build requests, backup/restore requests, and activity review, subject to the existing safety gates on production and destructive actions.
- Registration does not grant access merely because a Firebase identity exists. New accounts are pending until an owner/admin approves them or the account accepts a valid owner-created invitation.
- Admin and technician roles are configurable. Permission overrides are explicit per account; they must never be trusted from browser state.
- Only the configured owner may transfer ownership or change the protected owner identity. No account may grant itself privileges.
- All account, invite, status, role, and permission changes must be audited append-only.
- Switching accounts means logging out and signing in with another Firebase identity. It must not delete project data, revisions, or B2 source.
- Existing 30-day DevStudio session policy remains. A normal account switch must revoke the current cookie and must not shorten other accounts' sessions.

## Standard technician capability set

The default technician profile is intentionally broad for collaborative engineering:
- view and manage assigned projects;
- read and edit source through revision/patch workflows;
- create revisions and submit patches;
- review and approve/reject patches;
- request development and staging builds;
- operate development/staging workflows when their gates are ready;
- inspect backup, restore, and activity information;
- request/perform permitted backup and restore operations under existing integrity checks.

Protected operations remain guarded by the existing workflow controls:
- production release approval and production deployment;
- permanent deletion or destructive source replacement;
- changing the configured owner, ownership transfer, and credential/secret administration;
- disabling or suspending the last owner/admin account.

These are protected actions, not a reason to restrict normal technician work.

## Authorization model

1. Firebase Authentication owns passwords and verified email identity.
2. D1 `devstudio_accounts` is the application account and status registry after migration.
3. D1 `devstudio_team_invites` stores only hashed invitation tokens; raw tokens are never persisted.
4. D1 `devstudio_account_audit` is append-only.
5. Role defaults are expanded server-side. Per-account overrides can add/remove named capabilities but cannot grant protected owner-only capabilities.
6. Project membership remains resource-scoped. The account/team service must provision the appropriate project memberships for active technicians without changing source revisions or B2 objects.

## Migration

Migration `0019_account_team_management.sql` adds authorization metadata only. It does not store passwords, Firebase tokens, source files, B2 object keys, or signing material. It does not modify existing project, revision, job, or source-vault records.

## Rollout requirements

- Preserve the current owner login and 30-day session behavior.
- Backfill the configured owner from the already-verified identity; do not guess a UID or create a second owner.
- New registration must create a pending account; it must never silently create an owner/admin.
- Owner/admin account management endpoints require same-origin + CSRF checks, rate limiting, server-side authorization, and append-only audit.
- Account suspension and role changes must invalidate or refresh the affected account's sessions safely.
- Add tests for owner bootstrap, pending registration, invitation acceptance, technician operational permissions, per-account overrides, self-escalation denial, owner protection, audit immutability, and account switching.
- Do not deploy or activate public registration until the complete API, UI, tests, and live acceptance are ready.
