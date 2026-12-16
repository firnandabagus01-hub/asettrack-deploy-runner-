import test from "node:test";
import assert from "node:assert/strict";
import { readBoundedText } from "../src/bounded-request-body.js";

test("accepts a request body exactly at the byte limit", async () => {
  const request = new Request("https://example.test", {
    method: "POST",
    body: JSON.stringify({ ok: true })
  });
  const raw = JSON.stringify({ ok: true });
  const result = await readBoundedText(request, new TextEncoder().encode(raw).byteLength);
  assert.deepEqual(result, { ok: true, text: raw });
});

test("rejects a request body when declared content length exceeds the limit", async () => {
  const request = new Request("https://example.test", {
    method: "POST",
    headers: { "content-length": "20" },
    body: "small"
  });
  const result = await readBoundedText(request, 10);
  assert.deepEqual(result, { ok: false, reason: "too_large" });
});

test("rejects a streamed request body when actual bytes exceed the limit", async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("1234"));
      controller.enqueue(new TextEncoder().encode("5678"));
      controller.close();
    }
  });
  const request = new Request("https://example.test", { method: "POST", body, duplex: "half" });
  const result = await readBoundedText(request, 7);
  assert.deepEqual(result, { ok: false, reason: "too_large" });
});

test("rejects invalid UTF-8 instead of silently replacing bytes", async () => {
  const body = new Uint8Array([0xc3, 0x28]);
  const request = new Request("https://example.test", { method: "POST", body });
  const result = await readBoundedText(request, 8);
  assert.deepEqual(result, { ok: false, reason: "invalid_encoding" });
});
