import assert from "node:assert/strict";
import { test } from "node:test";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { z } from "zod";
import { localAdmin } from "../src/core/auth.ts";
import { createKernelMcpServer } from "../src/kernel/mcp.ts";
import { createKernelToolSurface } from "../src/kernel/tools.ts";
import { withKernel } from "./kernel_fixture.ts";

type Reply = { result: Record<string, unknown> };

/** An external host reduced to its wire: numbered requests over a transport linked to the server. */
async function connect(server: ReturnType<typeof createKernelMcpServer>) {
  const [client, remote] = InMemoryTransport.createLinkedPair();
  const waiting = new Map<unknown, (reply: Reply) => void>();
  client.onmessage = (message) => {
    if ("id" in message) waiting.get(message.id)?.(message as unknown as Reply);
  };
  await server.connect(remote);
  await client.start();
  let id = 0;
  return {
    request: async (method: string, params: Record<string, unknown> = {}) => {
      const reply = new Promise<Reply>((done) => waiting.set(++id, done));
      await client.send({ jsonrpc: "2.0", id, method, params });
      return (await reply).result;
    },
    notify: (method: string) => client.send({ jsonrpc: "2.0", method }),
  };
}

test("an external MCP host gets the built-in agent's instructions, tools, schemas and results", () =>
  withKernel(async ({ service, webDir }) => {
    const deps = { kernel: service };
    const principal = localAdmin;
    const surface = createKernelToolSurface(deps);
    const server = createKernelMcpServer(principal, deps, { authenticated: false, webDir });
    const { request, notify } = await connect(server);
    try {
      const { instructions } = await request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "parity", version: "1" },
      });
      assert.equal(instructions, surface.instructions);
      await notify("notifications/initialized");

      const { tools } = (await request("tools/list")) as {
        tools: { name: string; description: string; inputSchema: object }[];
      };
      const listed = new Map(tools.map((tool) => [tool.name, tool]));
      const own = surface.modelToolsFor(principal);
      assert.deepEqual(
        [...listed.keys()].sort(),
        [...own, ...surface.appTools].map(({ name }) => name).sort(),
      );
      for (const { name, description, inputSchema } of own) {
        const offered = listed.get(name)!;
        assert.equal(offered.description, description, name);
        const { $schema: _, ...expected } = z.toJSONSchema(inputSchema, { io: "input" });
        const { $schema: __, ...schema } = offered.inputSchema as Record<string, unknown>;
        assert.deepEqual(schema, expected, name);
      }

      const input = { metrics: ["headcount_by_org"], clock: "2026-10" };
      for (const present of [true, false]) {
        const args = { ...input, present };
        const outcome = await own
          .find(({ name }) => name === "query")!
          .execute(principal, args, { channel: "agent" });
        assert.ok(outcome.ok);
        const reply = (await request("tools/call", { name: "query", arguments: args })) as {
          isError?: boolean;
          content: { type: string; text: string }[];
        };
        assert.notEqual(reply.isError, true);
        // Each execution is a run of its own; everything else a model reads is the same.
        const read = (text: string) => text.replace(/run_[0-9a-zA-Z_-]+/g, "run");
        assert.equal(read(reply.content[0]!.text), read(outcome.text));
      }
    } finally {
      await server.close();
    }
  }));
