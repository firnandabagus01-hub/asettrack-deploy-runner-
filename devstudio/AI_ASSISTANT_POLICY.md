# AI Assistant and Code Generator Policy

## Provider and free-tier boundary
- Provider: Cloudflare Workers AI through a server-side Worker binding.
- Model: @cf/google/gemma-4-26b-a4b-it.
- Workers Free allocation: 10,000 Neurons per day. Requests beyond the free allocation fail; the application must not enable a paid plan, add a payment method, use prepaid credits, or fall back to a paid model.
- Model/provider terms and quotas can change. Recheck before changing the model or enabling any paid capability.
- This is not GPT-6. OpenAI API usage is separate from ChatGPT plan usage and is not enabled.

## Privacy and request scope
- No repository, local folder, backup, Firebase export, or production data is scanned or uploaded automatically.
- The user must deliberately paste/select code or logs and tick the consent checkbox before sending.
- Never send secrets, signing material, personal data, Firebase exports, production data, or private backup contents.
- Prompt/code contents are not written to application storage or application audit events. Operational logs contain metadata only.
- Server enforces authenticated session, same-origin, CSRF, request-size limits, role validation, and per-isolate rate limiting.

## Safe output
- AI output is untrusted and is shown as advice or a proposed patch only.
- No direct writes to authoritative source, no automatic merge, build, or deployment.
- Accepted patches require human review, project-specific tests, and separate approval gates.
- AI cannot access tools, credentials, GitHub, B2, Firebase, or production systems through this endpoint.

## Current capability
- General conversation: discussion, Q&A, brainstorming, explanations, reasoned opinions, planning, writing, translation, productivity, and software engineering.
- Code and engineering support remain available as one capability among many.
- Conversation state exists only in the current browser page and is cleared when the page is refreshed or the user clears it.
- The model is not GPT-6 and does not have general web search, persistent memory, filesystem, repository, or external-action access in this phase.
- Audit metadata is emitted to Worker logs; no prompt or code content is logged.
