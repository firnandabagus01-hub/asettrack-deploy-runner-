import test from "node:test";
import assert from "node:assert/strict";
import { handleAiChat } from "../src/ai-assistant.js";
const origin = "https://palapa-devstudio.firnanda-bagus01.workers.dev";
const session = { uid: "ai-test-user", role: "admin", csrf: "csrf-test" };
function request(body, overrides = {}) {
  return new Request(origin + "/api/v1/ai/chat", {
    method: "POST", headers: { origin, "x-csrf-token": "csrf-test",
      "content-type": "application/json", ...overrides },
    body: JSON.stringify(body)
  });
}
const payload = { task: "explain", question: "Jelaskan fungsi ini", code: "const x = 1;",
  history: [] };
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
    AI_ENABLED: "true", AI: { run: async (model, args) => {
      calledModel = model; calledMessages = args.messages; return { response: "Penjelasan kode." };
    } }
  }, origin);
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.answer, "Penjelasan kode.");
  assert.equal(calledModel, "@cf/google/gemma-4-26b-a4b-it");
  assert.match(calledMessages.at(-1).content, /const x = 1;/);
});
test("AI endpoint rejects oversized and malformed requests", async () => {
  const oversized = await handleAiChat(request({ ...payload, code: "x".repeat(9001) }),
    { ...session, uid: "oversized-user" }, { AI_ENABLED: "true", AI: { run: async () => ({ response: "no" }) } }, origin);
  assert.equal(oversized.status, 400);
  const malformed = await handleAiChat(request({ ...payload, task: "deploy" }),
    { ...session, uid: "malformed-user" }, { AI_ENABLED: "true", AI: { run: async () => ({ response: "no" }) } }, origin);
  assert.equal(malformed.status, 400);
});
test("AI endpoint applies per-user request limits", async () => {
  const limitedSession = { ...session, uid: "rate-limited-user" };
  const env = { AI_ENABLED: "true", AI: { run: async () => ({ response: "ok" }) } };
  for (let i = 0; i < 4; i++) {
    const response = await handleAiChat(request(payload), limitedSession, env, origin);
    assert.equal(response.status, 200);
  }
  const limited = await handleAiChat(request(payload), limitedSession, env, origin);
  assert.equal(limited.status, 429);
});
