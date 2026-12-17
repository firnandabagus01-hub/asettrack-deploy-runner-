import test from "node:test";
import assert from "node:assert/strict";
import { handleReadonlyMcpRequest } from "./readonly-mcp-handler.js";

const TOKEN = "test-only-mcp-token-that-is-long-enough-123456";
const env = { DEVSTUDIO_MCP_READONLY_TOKEN: TOKEN };

function post(message, authorization = "Bearer " + TOKEN) {
  return new Request("https://devstudio.example/mcp", {
    method: "POST",
    headers: {
      authorization,
      "content-type": "application/json",
      "cf-connecting-ip": "192.0.2.10"
    },
    body: JSON.stringify(message)
  });
}

test("MCP endpoint rejects missing or invalid bearer credentials", async () => {
  const result = await handleReadonlyMcpRequest({
    request: post({ jsonrpc: "2.0", id: 1, method: "initialize" }, "Bearer wrong"),
    env
  });
  assert.equal(result.status, 401);
});

test("MCP initialize negotiates the supported protocol and advertises tools", async () => {
  const result = await handleReadonlyMcpRequest({
    request: post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }),
    env
  });
  assert.equal(result.status, 200);
  const body = await result.json();
  assert.equal(body.result.protocolVersion, "2025-03-26");
  assert.deepEqual(body.result.capabilities, { tools: { listChanged: false } });
});

test("MCP exposes only the two read-only source tools", async () => {
  const result = await handleReadonlyMcpRequest({
    request: post({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    env
  });
  const body = await result.json();
  assert.deepEqual(body.result.tools.map(tool => tool.name), [
    "devstudio_source_tree",
    "devstudio_read_source_file"
  ]);
  assert.ok(body.result.tools.every(tool => tool.annotations.readOnlyHint === true));
  assert.ok(body.result.tools.every(tool => tool.annotations.destructiveHint === false));
});

test("MCP does not expose write, patch, build, restore, or release operations", async () => {
  const result = await handleReadonlyMcpRequest({
    request: post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: {
      name: "devstudio_apply_patch", arguments: { patch: "not allowed" }
    } }),
    env
  });
  const body = await result.json();
  assert.equal(body.result.isError, true);
});

test("MCP rejects oversized requests before parsing", async () => {
  const request = new Request("https://devstudio.example/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer " + TOKEN,
      "content-type": "application/json",
      "cf-connecting-ip": "192.0.2.10"
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "x", arguments: { padding: "x".repeat(9000) } } })
  });
  const result = await handleReadonlyMcpRequest({ request, env });
  assert.equal(result.status, 413);
});
