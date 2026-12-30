import { consoleRunUrl } from "@pa/kernel/protocol";
import assert from "node:assert/strict";
import { test } from "bun:test";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { z } from "zod";
import { localAdmin } from "../src/core/auth.ts";
import { ANSWER_HINT } from "../src/kernel/agent_format.ts";
import { ExportTicketStore } from "../src/kernel/export_tickets.ts";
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
    const exports = { baseUrl: "https://pa.example", tickets: new ExportTicketStore() };
    const deps = { kernel: service, exports };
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
      const offeredQuerySchema = listed.get("query")!.inputSchema as Record<string, unknown>;
      assert.ok(JSON.stringify(offeredQuerySchema).length < 10500);
      assert.ok(
        "$defs" in offeredQuerySchema &&
          "MetricItem" in (offeredQuerySchema.$defs as Record<string, unknown>),
      );

      // Each execution is a run and a ticket of its own; everything else a model reads is the same.
      const read = (text: string) =>
        text
          .replace(/(?:run|attr)_[0-9a-zA-Z_-]+/g, "run")
          .replace(/exports\/[\w-]+/g, "exports/ticket")
          .replace(/"expires_at":"[^"]+"/g, "expires_at");
      const both = async (name: string, args: Record<string, unknown>) => {
        const outcome = await own
          .find((tool) => tool.name === name)!
          .execute(principal, args, { channel: "agent" });
        assert.ok(outcome.ok, JSON.stringify(outcome));
        const reply = (await request("tools/call", { name, arguments: args })) as {
          isError?: boolean;
          content: { type: string; text: string }[];
          structuredContent: Record<string, unknown>;
        };
        assert.notEqual(reply.isError, true);
        assert.equal(read(reply.content[0]!.text), read(outcome.text));
        assert.equal(read(JSON.stringify(reply.structuredContent)), read(outcome.text));
        return outcome.structured;
      };
      const input = { metrics: ["headcount_by_org"], clock: "2026-10" };
      const shown = await both("query", { ...input, present: true });
      assert.equal(shown.answer_hint, ANSWER_HINT);
      const silent = await both("query", { ...input, present: false });
      assert.equal("answer_hint" in silent, false);
      const singleRow = await both("query", {
        ...input,
        filters: [{ column: "org_name", op: "eq", value: "Org A" }],
      });
      assert.equal("answer_hint" in singleRow, false);
      const roster = { ...input, present: { records: true } };
      const query = (args: object) => request("tools/call", { name: "query", arguments: args });
      const ambiguous = await query(roster);
      assert.equal(ambiguous.isError, true);
      assert.match(JSON.stringify(ambiguous.content), /共有 2 行.*overall_row.*限定到 1 行/);
      const empty = await both("query", {
        ...roster,
        filters: [{ column: "org_name", op: "eq", value: "Org X" }],
      });
      assert.deepEqual(empty.record_actions, [{ measure: "headcount", unavailable: "empty" }]);
      const hidden = await query({ ...roster, present: false });
      assert.deepEqual(hidden._meta, { suppressed_card: true });
      const reply = await query({
        ...roster,
        filters: [{ column: "org_name", op: "eq", value: "Org A" }],
      });
      assert.notEqual(reply.isError, true, JSON.stringify(reply.content));
      const result = reply.structuredContent as Record<string, unknown>;
      assert.notEqual((result.presentation as { mode: string }).mode, "records");
      const cells = [{ measure: "headcount", row: 0, kind: "people" as const }];
      const answerUrl = consoleRunUrl("https://pa.example", String(result.run_id), cells);
      assert.deepEqual(result.record_actions, [
        {
          measure: "headcount",
          kind: "people",
          url: answerUrl,
        },
      ]);
      assert.doesNotMatch(JSON.stringify(reply), /Person [0-9]+|drillable_measures|can_drilldown/);

      assert.deepEqual((reply._meta as { records: unknown }).records, cells);
      assert.deepEqual(result.requested_records, cells);
      assert.equal(result.console_url, answerUrl);
      assert.equal(empty.requested_records, undefined);
      const summary = await query({ from: singleRow.run_id, present: true });
      assert.equal("records" in (summary._meta as object), false);
      const named = await query({
        from: singleRow.run_id,
        present: { records: true, kind: "people" },
      });
      assert.deepEqual((named._meta as { records: unknown }).records, [
        { measure: "headcount", row: 0, kind: "people" },
      ]);
      assert.equal((named.structuredContent as { run_id: string }).run_id, singleRow.run_id);
      const all = { op: "count_distinct", column: "employee_id" };
      const high = { ...all, where: "perf_rating = 'A'" };
      const ratio = { op: "safe_ratio", numerator: high, denominator: all };
      const share = {
        metrics: [
          {
            aggregate: {
              title: "高绩效占比",
              source: "staff",
              time: "at(clock)",
              measures: { ratio },
            },
          },
        ],
        clock: "2026-10",
      };
      for (const kind of [undefined, "people"]) {
        const mismatch = await query({ ...share, present: { records: true, kind } });
        assert.equal(mismatch.isError, true);
        assert.match(JSON.stringify(mismatch.content), /分母记录.*人数指标/);
      }
      const people = await both("query", {
        clock: "2026-10",
        metrics: [
          {
            aggregate: {
              title: "高绩效与全员",
              source: "staff",
              time: "at(clock)",
              measures: { high, all },
            },
          },
        ],
        present: { records: ["high", "all", "high"], kind: "people" },
      });
      const pair = [
        { measure: "high", row: 0, kind: "people" },
        { measure: "all", row: 0, kind: "people" },
      ];
      assert.deepEqual(people.rows, [{ high: 3, all: 10 }]);
      assert.deepEqual(people.requested_records, pair);
      assert.deepEqual(
        JSON.parse(new URL(String(people.console_url)).searchParams.get("records")!),
        pair,
      );
      assert.doesNotMatch(JSON.stringify(people), /Person [0-9]+/);
      const denominator = await both("query", {
        ...share,
        present: { records: true, kind: "denominator" },
      });
      assert.match(JSON.stringify(denominator.record_actions), /denominator/);
      const grouped = await both("query", {
        clock: "2026-10",
        metrics: [
          {
            aggregate: {
              title: "离职人数",
              source: "leavers",
              time: "during(clock - 2 month, clock)",
              measures: { departures: { op: "count_distinct", column: "employee_id" } },
            },
          },
        ],
        group_by: ["org_name"],
        sort: "-departures",
        limit: 2,
      });
      assert.equal(grouped.total_rows, 2);
      assert.ok(grouped.overall_row);
      assert.deepEqual(grouped.record_actions, [{ measure: "departures", kind: "records" }]);
      const url = `https://pa.example/explore?run=${grouped.run_id}`;
      assert.equal(grouped.console_url, url);
      const total = await both("query", {
        from: grouped.run_id,
        present: { records: true, row: "overall" },
      });
      assert.equal("answer_hint" in total, false);
      assert.deepEqual(total.record_actions, [
        {
          measure: "departures",
          kind: "records",
          url: consoleRunUrl("https://pa.example", String(grouped.run_id), [
            { measure: "departures", row: "overall", kind: "records" },
          ]),
        },
      ]);
      const compared = await both("query", { ...input, compare_to: "mom" });
      const { columns } = await both("create_export", { run_id: compared.run_id });
      assert.deepEqual(
        (columns as { key: string }[]).map(({ key }) => key),
        (compared.columns as { key: string }[]).map(({ key }) => key),
      );
      const overallStaff = await both("query", {
        clock: "2026-10",
        compare_to: "mom",
        metrics: [
          {
            aggregate: {
              title: "在职人数",
              source: "staff",
              time: "at(clock)",
              measures: { headcount: { op: "count_distinct", column: "employee_id" } },
            },
          },
        ],
      });
      const explained = await both("explain", {
        run_id: overallStaff.run_id,
        dimensions: ["org_name"],
      });
      assert.equal(explained.answer_hint, ANSWER_HINT);
      assert.equal(explained.console_url, `https://pa.example/explore?run=${explained.run_id}`);
      const silentExplain = await both("explain", {
        run_id: overallStaff.run_id,
        dimensions: ["org_name"],
        present: false,
      });
      assert.equal("answer_hint" in silentExplain, false);
    } finally {
      await server.close();
    }
  }));
