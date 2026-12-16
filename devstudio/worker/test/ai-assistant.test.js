import test from "node:test";
import assert from "node:assert/strict";
import { handleAiChat } from "../src/ai-assistant.js";
const origin = "https://palapa-devstudio.firnanda-bagus01.workers.dev";
const session = { uid: "ai-test-user", role: "admin", csrf: "csrf-test" };
function request(body, overrides = {}) {
  return new Request(origin + "/api/v1/ai/chat", {
    method: "POST", headers: { origin, "x-csrf-token": "csrf-test",
      "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", ...overrides },
    body: JSON.stringify(body)
  });
}
const payload = { task: "general", question: "Jelaskan fungsi ini", code: "const x = 1;",
  history: [], consent: true };
const edgeLimiter = { limit: async () => ({ success: true }) };
test("AI endpoint requires same-origin and CSRF", async () => {
  const response = await handleAiChat(request(payload, { origin: "https://evil.example" }),
    session, { AI_ENABLED: "true", AI: { run: async () => ({ response: "ok" }) } }, origin);
  assert.equal(response.status, 403);
});
test("AI endpoint remains unavailable when free feature is disabled", async () => {
  const response = await handleAiChat(request(payload), session, { AI_ENABLED: "false" }, origin);
  assert.equal(response.status, 503);
});
test("AI endpoint sends only user-selected content and returns model response", async () => {
  let calledModel, calledMessages;
  const response = await handleAiChat(request(payload), session, {
    AI_ENABLED: "true", API_RATE_LIMITER: edgeLimiter, AI: { run: async (model, args) => {
      calledModel = model; calledMessages = args.messages; return { response: "Penjelasan kode." };
    } }
  }, origin);
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.answer, "Penjelasan kode.");
  assert.equal(calledModel, "@cf/google/gemma-4-26b-a4b-it");
  assert.match(calledMessages.at(-1).content, /const x = 1;/);
});
test("AI endpoint requires an explicit per-request consent flag before model execution", async () => {
  let modelCalled = false;
  const { consent, ...withoutConsent } = payload;
  for (const body of [withoutConsent, { ...payload, consent: false }]) {
    const response = await handleAiChat(request(body), { ...session, uid: "consent-required-user" },
      { AI_ENABLED: "true", API_RATE_LIMITER: edgeLimiter, AI: { run: async () => {
        modelCalled = true; return { response: "must not run" };
      } } }, origin);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "invalid_request");
  }
  assert.equal(modelCalled, false);
});

test("AI endpoint rejects oversized and malformed requests", async () => {
  const oversized = await handleAiChat(request({ ...payload, code: "x".repeat(9001) }),
    { ...session, uid: "oversized-user" }, { AI_ENABLED: "true", API_RATE_LIMITER: edgeLimiter, AI: { run: async () => ({ response: "no" }) } }, origin);
  assert.equal(oversized.status, 400);
  const malformed = await handleAiChat(request({ ...payload, task: "deploy" }),
    { ...session, uid: "malformed-user" }, { AI_ENABLED: "true", API_RATE_LIMITER: edgeLimiter, AI: { run: async () => ({ response: "no" }) } }, origin);
  assert.equal(malformed.status, 400);
});
test("AI endpoint applies per-user request limits", async () => {
  const limitedSession = { ...session, uid: "rate-limited-user" };
  const env = { AI_ENABLED: "true", API_RATE_LIMITER: edgeLimiter, AI: { run: async () => ({ response: "ok" }) } };
  for (let i = 0; i < 4; i++) {
    const response = await handleAiChat(request(payload), limitedSession, env, origin);
    assert.equal(response.status, 200);
  }
  const limited = await handleAiChat(request(payload), limitedSession, env, origin);
  assert.equal(limited.status, 429);
});

test("AI endpoint fails closed when native edge rate limiting is unavailable", async () => {
  const response = await handleAiChat(request(payload), { ...session, uid: "missing-limiter-user" },
    { AI_ENABLED: "true", AI: { run: async () => ({ response: "must not run" }) } }, origin);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "ai_rate_limiter_unavailable");
});

test("AI endpoint applies native rate limits to both user and client IP", async () => {
  const keys = [];
  const env = { AI_ENABLED: "true", AI: { run: async () => ({ response: "ok" }) },
    API_RATE_LIMITER: { limit: async ({ key }) => { keys.push(key); return { success: true }; } } };
  const req = request(payload, { "cf-connecting-ip": "203.0.113.10" });
  const response = await handleAiChat(req, { ...session, uid: "edge-limit-user" }, env, origin);
  assert.equal(response.status, 200);
  assert.deepEqual(keys, ["ai-chat:uid:edge-limit-user", "ai-chat:ip:203.0.113.10"]);
});

test("AI endpoint stops before model execution when native rate limit is exceeded", async () => {
  let modelCalled = false;
  const env = { AI_ENABLED: "true", AI: { run: async () => { modelCalled = true; return { response: "no" }; } },
    API_RATE_LIMITER: { limit: async ({ key }) => ({ success: !key.startsWith("ai-chat:ip:") }) } };
  const response = await handleAiChat(request(payload, { "cf-connecting-ip": "203.0.113.11" }),
    { ...session, uid: "edge-limit-rejected-user" }, env, origin);
  assert.equal(response.status, 429);
  assert.equal(modelCalled, false);
});
