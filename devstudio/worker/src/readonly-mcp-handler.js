import { readBoundedText } from "./bounded-request-body.js";
import { handleB2SourceTree } from "./b2-source-tree-handler.js";
import { handleB2SourceFile } from "./b2-source-file-handler.js";

const ENDPOINT = "/mcp";
const PROTOCOL_VERSION = "2025-03-26";
const MAX_BODY_BYTES = 8192;
const MCP_SESSION = Object.freeze({ uid: "mcp-readonly-gateway", email: "mcp-readonly@devstudio.invalid", role: "tester_readonly" });

function response(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer"
    }
  });
}

function rpcError(id, code, message) {
  return response({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
}

function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let mismatch = 0;
  for (let i = 0; i < left.length; i++) mismatch |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return mismatch === 0;
}

function authorized(request, env) {
  const expected = env.DEVSTUDIO_MCP_READONLY_TOKEN;
  const header = request.headers.get("authorization") || "";
  if (typeof expected !== "string" || expected.length < 32 || expected.length > 512) return false;
  if (!header.startsWith("Bearer ") || header.length > 520) return false;
  return constantTimeEqual(header.slice(7), expected);
}

function toolDefinitions() {
  return [
    {
      name: "devstudio_source_tree",
      title: "List DevStudio B2 source files",
      description: "Read-only list of paths in the pinned, sanitized Backblaze B2 source snapshot. Does not return file contents.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    {
      name: "devstudio_read_source_file",
      title: "Read a DevStudio source file",
      description: "Read one allowed text file from the pinned, sanitized Backblaze B2 source snapshot. Sensitive, generated, local, backup, and binary files are blocked. Read-only.",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string", minLength: 1, maxLength: 512 } },
        required: ["path"],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    }
  ];
}

async function invokeReadTool(name, args, request, env) {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return { isError: true, content: [{ type: "text", text: "Invalid tool arguments." }] };
  }
  let internal;
  if (name === "devstudio_source_tree") {
    if (Object.keys(args).length !== 0) {
      return { isError: true, content: [{ type: "text", text: "This tool accepts no arguments." }] };
    }
    internal = new Request("https://devstudio-internal.invalid/api/v1/admin/source-vault/tree", {
      method: "GET",
      headers: { "cf-connecting-ip": request.headers.get("cf-connecting-ip") || "" }
    });
    const result = await handleB2SourceTree({ request: internal, env, session: MCP_SESSION });
    const payload = await result.json();
    return {
      isError: !result.ok,
      content: [{ type: "text", text: JSON.stringify(payload) }]
    };
  }
  if (name === "devstudio_read_source_file") {
    if (Object.keys(args).length !== 1 || typeof args.path !== "string") {
      return { isError: true, content: [{ type: "text", text: "Expected exactly one string argument: path." }] };
    }
    const target = new URL("https://devstudio-internal.invalid/api/v1/admin/source-vault/file");
    target.searchParams.set("path", args.path);
    internal = new Request(target, {
      method: "GET",
      headers: { "cf-connecting-ip": request.headers.get("cf-connecting-ip") || "" }
    });
    const result = await handleB2SourceFile({ request: internal, env, session: MCP_SESSION });
    const payload = await result.json();
    return {
      isError: !result.ok,
      content: [{ type: "text", text: JSON.stringify(payload) }]
    };
  }
  return { isError: true, content: [{ type: "text", text: "Unknown read-only tool." }] };
}

/**
 * Stateless Streamable HTTP MCP endpoint. Authentication is a dedicated
 * bearer secret; the only exposed tools call existing tester_readonly B2
 * handlers. No write, delete, patch, build, restore, or release tool exists.
 */
export async function handleReadonlyMcpRequest({ request, env }) {
  if (!request || !env || new URL(request.url).pathname !== ENDPOINT)
    return response({ error: "not_found" }, 404);
  if (request.method !== "POST") return response({ error: "method_not_allowed" }, 405);
  if (!authorized(request, env)) return response({ error: "unauthorized" }, 401);
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json"))
    return response({ error: "invalid_content_type" }, 415);

  const bounded = await readBoundedText(request, MAX_BODY_BYTES);
  if (!bounded.ok) return response({ error: bounded.reason === "too_large" ? "request_too_large" : "invalid_request" },
    bounded.reason === "too_large" ? 413 : 400);
  let message;
  try { message = JSON.parse(bounded.text); } catch { return response({ error: "invalid_json" }, 400); }
  if (!message || typeof message !== "object" || Array.isArray(message) ||
      message.jsonrpc !== "2.0" || typeof message.method !== "string" ||
      (message.id !== undefined && !["string", "number"].includes(typeof message.id)))
    return rpcError(null, -32600, "Invalid JSON-RPC request.");

  const id = message.id;
  if (message.method === "notifications/initialized" && id === undefined)
    return new Response(null, { status: 202, headers: { "cache-control": "no-store" } });
  if (id === undefined) return new Response(null, { status: 202, headers: { "cache-control": "no-store" } });

  if (message.method === "initialize") {
    const requested = message.params?.protocolVersion;
    return response({
      jsonrpc: "2.0", id,
      result: {
        protocolVersion: requested === PROTOCOL_VERSION ? requested : PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "palapa-devstudio-readonly", version: "1.0.0" },
        instructions: "Read-only access to the pinned sanitized B2 source snapshot. Only source tree listing and safe text-file reading are available."
      }
    });
  }
  if (message.method === "ping") return response({ jsonrpc: "2.0", id, result: {} });
  if (message.method === "tools/list") {
    return response({ jsonrpc: "2.0", id, result: { tools: toolDefinitions() } });
  }
  if (message.method === "tools/call") {
    const name = message.params?.name;
    if (typeof name !== "string") return rpcError(id, -32602, "Invalid tool name.");
    try {
      const result = await invokeReadTool(name, message.params?.arguments || {}, request, env);
      return response({ jsonrpc: "2.0", id, result });
    } catch {
      return response({
        jsonrpc: "2.0", id,
        result: { isError: true, content: [{ type: "text", text: "Source read failed safely." }] }
      });
    }
  }
  return rpcError(id, -32601, "Method not found.");
}
