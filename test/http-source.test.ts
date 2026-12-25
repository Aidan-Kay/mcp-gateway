/**
 * What an HTTP upstream is sent besides the call: the gateway's own token, and which
 * client is calling. A stub upstream keeps every request it gets.
 */

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, test } from "node:test";

import { withSourceTokens } from "../src/config.js";
import { callTool, CLIENT_META_KEY, fetchTools, shutdownHttp } from "../src/sources/http-source.js";
import type { SourceConfig } from "../src/types.js";

interface Seen {
  method: string;
  authorization: string | undefined;
  params: Record<string, unknown>;
}

describe("an http source", () => {
  let upstream: Server;
  let base: SourceConfig;
  let seen: Seen[] = [];

  before(async () => {
    upstream = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        const { id, method, params } = JSON.parse(raw);
        seen.push({ method, authorization: req.headers.authorization, params: params ?? {} });
        const result = method === "initialize" ? { protocolVersion: "2025-11-05", serverInfo: { name: "stub", version: "1" }, capabilities: {} } : method === "tools/list" ? { tools: [] } : { content: [{ type: "text", text: "ok" }] };
        res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "s1" });
        res.end(id === undefined ? "" : JSON.stringify({ jsonrpc: "2.0", id, result }));
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    base = { id: "stub-app", name: "Stub", description: "", transport: "http", url: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/mcp` };
  });
  beforeEach(() => {
    shutdownHttp();
    seen = [];
  });
  after(() => {
    shutdownHttp();
    upstream.close();
  });

  test("gets its token with every message, the session's own included", async () => {
    const [source] = withSourceTokens([base], { MCP_GATEWAY_SOURCE_TOKEN_STUB_APP: "secret" });
    await fetchTools(source!);
    await callTool(source!, "t", {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(new Set(seen.map(({ method }) => method)), new Set(["initialize", "notifications/initialized", "tools/list", "tools/call"]));
    for (const { method, authorization } of seen) assert.equal(authorization, "Bearer secret", method);
  });

  test("without a token is sent none", async () => {
    await callTool(base, "t", {});
    assert.ok(seen.every(({ authorization }) => authorization === undefined));
  });

  test("is told which client is calling only when it asks to be", async () => {
    await callTool({ ...base, passClient: true }, "t", { a: 1 }, "lyra");
    await callTool(base, "t", { a: 1 }, "lyra");
    const calls = seen.filter(({ method }) => method === "tools/call").map(({ params }) => params);
    assert.deepEqual(calls, [{ name: "t", arguments: { a: 1 }, _meta: { [CLIENT_META_KEY]: "lyra" } }, { name: "t", arguments: { a: 1 } }]);
  });

  test("a token that matches no http source stops the gateway from starting", () => {
    assert.throws(() => withSourceTokens([base], { MCP_GATEWAY_SOURCE_TOKEN_OTHER: "x" }), /matches no source/);
    assert.throws(() => withSourceTokens([base], { MCP_GATEWAY_SOURCE_TOKEN_STUB_APP: "" }), /set but empty/);
    assert.throws(() => withSourceTokens([{ ...base, transport: "stdio", command: "x" }], { MCP_GATEWAY_SOURCE_TOKEN_STUB_APP: "x" }), /not an http source/);
  });
});
