# AI Assistant and Code Generator Policy

## Goal
Provide an AI-assisted engineering workspace inside PALAPA DevStudio for understanding code, diagnosing errors, drafting patches, generating tests, and explaining build failures.

## Hard constraints
- No paid model, subscription, trial, billing activation, or payment method.
- Do not assume an AI provider offers a permanently free API. Verify current terms, quotas, data handling, and rate limits before any connection.
- Never send source code, secrets, signing material, personal data, Firebase exports, production data, or private backup contents to an external model by default.
- AI output is untrusted. It must be presented as a proposed patch/revision with a human-readable diff.
- No direct writes to the authoritative source, no automatic merge, no automatic build, and no deployment from an AI response.
- Every accepted patch must pass the project-specific test and compatibility gates before becoming a candidate revision.
- Keep an audit record of prompt metadata, model/provider identifier, source revision ID, generated patch checksum, reviewer decision, and validation result. Do not log secrets or full sensitive prompt payloads.

## Planned capabilities
1. Explain repository structure and selected code.
2. Diagnose compiler, lint, test, and workflow errors from sanitized logs.
3. Generate code, tests, documentation, and migration proposals.
4. Produce a unified diff and risk summary.
5. Run offline/static checks on a disposable workspace.
6. Require explicit user approval before applying a patch to a new immutable revision.
7. Require separate approval for build, staging, and production actions.

## Provider adapter
Use a provider-neutral server-side adapter with strict request/response schemas, timeouts, output-size limits, and rate limits. Provider credentials, if ever used, must be stored as server-side secrets and never shipped to browser code. The adapter remains disabled until a no-billing, privacy, and quota review passes.

## Current status
The UI slot and policy are prepared only. No model provider, API key, inference endpoint, or AI runtime is connected. Therefore AI generation is not operational yet.