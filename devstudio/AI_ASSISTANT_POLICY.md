# AI Assistant and Code Generator Policy

## Provider and no-billing boundary
- Intended provider: Cloudflare Workers AI through a server-side Worker binding.
- Intended model: @cf/google/gemma-4-26b-a4b-it.
- AI is disabled in both tracked Worker configurations. Do not enable it until the owner has verified the active Cloudflare plan, current free allocation, overage behavior, and absence of billing/payment activation, then explicitly approves activation.
- Never enable a paid plan, add a payment method, use prepaid credits, or fall back to a paid model. If free eligibility is uncertain or quota is exhausted, keep AI disabled and fail closed.
- Provider terms, quotas, and billing behavior can change; a historical quota statement is not proof of current no-cost eligibility.
- This is not GPT-6. OpenAI API usage is separate from ChatGPT plan usage and is not enabled.

## Privacy and request scope
- No repository, local folder, backup, Firebase export, or production data is scanned or uploaded automatically.
- The user must deliberately paste/select code or logs and tick the consent checkbox before sending.
- Never send secrets, signing material, personal data, Firebase exports, production data, or private backup contents.
- Prompt/code contents are not written to application storage or application audit events. Operational logs contain metadata only.
- Server enforces authenticated session, same-origin, CSRF, request-size limits, role validation, explicit per-request consent, and native plus per-isolate rate limiting.

## Safe output
- AI output is untrusted and is shown as advice or a proposed patch only.
- No direct writes to authoritative source, no automatic merge, build, or deployment.
- Accepted patches require human review, project-specific tests, and separate approval gates.
- AI cannot access tools, credentials, GitHub, B2, Firebase, or production systems through this endpoint.

## Current capability
- The AI interface is present, but the model endpoint remains unavailable while AI_ENABLED=false.
- Conversation state exists only in the current browser page and is cleared when the page is refreshed or the user clears it.
- The model is not GPT-6 and does not have general web search, persistent memory, filesystem, repository, or external-action access in this phase.
- Audit metadata is emitted to Worker logs; no prompt or code content is logged.
