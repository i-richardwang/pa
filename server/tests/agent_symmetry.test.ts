import { KernelBoardService } from "../src/kernel/boards.ts";
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { agentHandoff, agentHandoffPrompt } from "@pa/kernel/protocol";
import {
  AgentProviderError,
  createOpenAiCompatibleProvider,
  formatSseEvent,
  KernelAgentService,
  streamAgentResponse,
  type AgentModelProvider,
  type ProviderEvent,
  type ProviderRequest,
} from "../src/agent/index.ts";
import { conversation } from "../src/agent/runner.ts";
import { readConfig } from "../src/config.ts";
import { serveKernelMcp } from "../src/kernel/mcp.ts";
import { KernelService } from "../src/kernel/service.ts";
import {
  createKernelToolSurface,
  type KernelTool,
  type KernelToolSurface,
} from "../src/kernel/tools.ts";
import type { Principal } from "../src/platform/principal.ts";
import type { AgentEvent } from "../src/protocol/index.ts";
import { openRuntime } from "../src/runtime.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import { openSqlite, type SqliteDatabase } from "../src/storage/sqlite.ts";
import { KernelStore } from "../src/kernel/store.ts";
import {
  CATALOG,
  personName,
  PRINCIPALS,
  withKernel,
  VINTAGE_1,
  VINTAGE_2,
} from "./kernel_fixture.ts";

const { admin, analystA, detailD11, viewerB } = PRINCIPALS;
const QUERY = { metrics: ["headcount_by_org"], clock: "2026-10" };
const APP_ONLY = [
  "inspect_records",
  "export_csv",
  "rerun_card",
  "compare_baseline",
  "list_dimension_values",
];

// ---------------------------------------------------------------------------------------------
// Static dependency boundary of server/src/agent/

const AGENT_DIR = fileURLToPath(new URL("../src/agent/", import.meta.url));
const RUNTIME_IMPORTS = new Set([
  "@pa/kernel/protocol",
  "zod",
  "node:crypto",
  "node:timers/promises",
  "../storage/sqlite.ts",
]);
const TYPE_ONLY_IMPORTS = new Set([
  "../kernel/tools.ts",
  "../platform/principal.ts",
  "../config.ts",
  "../storage/sqlite.ts",
]);
const STATIC_IMPORT =
  /\b(?:import|export)\s+(type\s+)?(?:[\w*${}\s,]+?\s+from\s+)?["']([^"']+)["']/g;
const DYNAMIC_IMPORT = /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;

/** Agent modules may load only the wire protocols, zod and siblings; host modules only as types. */
function boundaryViolations(source: string): string[] {
  const violations: string[] = [];
  for (const [, typeOnly, specifier = ""] of source.matchAll(STATIC_IMPORT)) {
    const sibling = specifier.startsWith("./") && !specifier.includes("/", 2);
    const contract = specifier.startsWith("../protocol/");
    if (sibling || contract || RUNTIME_IMPORTS.has(specifier)) continue;
    if (typeOnly && TYPE_ONLY_IMPORTS.has(specifier)) continue;
    violations.push(`${typeOnly ? "type " : ""}${specifier}`);
  }
  for (const [, specifier] of source.matchAll(DYNAMIC_IMPORT))
    violations.push(`dynamic ${specifier}`);
  return violations;
}

test("the agent boundary check flags every privileged import and accepts the allowed ones", () => {
  const forbidden = [
    'import { KernelService } from "../kernel/service.ts";',
    'import type { KernelStore } from "../kernel/store.ts";',
    'import { DuckDBInstance } from "@duckdb/node-api";',
    'import { compileHybridUnit } from "@pa/kernel";',
    'import { createKernelToolSurface } from "../kernel/tools.ts";',
    'import {\n  type KernelTool,\n} from "../kernel/tools.ts";',
    'export { ValidationError } from "../platform/errors.ts";',
    'import "../kernel/catalog_loader.ts";',
    'const store = await import("../kernel/store.ts");',
    'import { helper } from "./nested/helper.ts";',
  ];
  for (const sample of forbidden)
    assert.notDeepEqual(boundaryViolations(sample), [], `must be flagged: ${sample}`);
  const allowed = [
    'import type { KernelToolSurface } from "../kernel/tools.ts";',
    'import type { Principal } from "../platform/principal.ts";',
    'import type { SqliteDatabase } from "../storage/sqlite.ts";',
    'import type { Config } from "../config.ts";',
    'import { agentHandoffPrompt, type CrystalBoxPayload } from "@pa/kernel/protocol";',
    'import type { AgentEvent } from "../protocol/agent.ts";',
    'import { z } from "zod";',
    'import { randomUUID } from "node:crypto";',
    'export {\n  KernelAgentService,\n  type AgentEvent,\n} from "./runner.ts";',
  ];
  for (const sample of allowed)
    assert.deepEqual(boundaryViolations(sample), [], `must be accepted: ${sample}`);
});

test("server/src/agent depends only on the tool membrane, principal, config, SQLite and protocol", async () => {
  const files = (await readdir(AGENT_DIR)).filter((f) => f.endsWith(".ts")).sort();
  assert.deepEqual(files, ["http.ts", "index.ts", "provider.ts", "runner.ts", "store.ts"]);
  for (const file of files) {
    const source = await readFile(join(AGENT_DIR, file), "utf8");
    assert.deepEqual(boundaryViolations(source), [], file);
  }
});

// ---------------------------------------------------------------------------------------------
// Scripted model provider and helpers

type Step = (request: ProviderRequest) => Iterable<ProviderEvent>;

function scripted(steps: Step[]) {
  const requests: ProviderRequest[] = [];
  const provider: AgentModelProvider = {
    async *streamTurn(request) {
      requests.push(structuredClone({ messages: request.messages, tools: request.tools }));
      const step = steps[requests.length - 1];
      if (!step) throw new Error(`unscripted model step ${requests.length}`);
      yield* step(request);
    },
  };
  return { provider, requests };
}

const say = (delta: string): ProviderEvent => ({ type: "text_delta", delta });
const call = (name: string, args: unknown, id = `call_${name}`): ProviderEvent => ({
  type: "tool_call",
  call: { id, name, arguments: typeof args === "string" ? args : JSON.stringify(args) },
});

function lastToolResult(request: ProviderRequest): string {
  const message = request.messages.at(-1);
  assert.ok(message?.role === "tool", JSON.stringify(message));
  return message.content;
}
const runIdFrom = (request: ProviderRequest) =>
  (JSON.parse(lastToolResult(request)) as { run_id: string }).run_id;

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}
const ofType = <T extends AgentEvent["type"]>(events: AgentEvent[], type: T) =>
  events.filter((e): e is Extract<AgentEvent, { type: T }> => e.type === type);
const sessionOf = (events: AgentEvent[]) => ofType(events, "session")[0]!.session_id;

function agentFor(
  service: KernelService,
  db: SqliteDatabase,
  provider: AgentModelProvider,
  options: { surface?: KernelToolSurface; maxSteps?: number } = {},
) {
  return new KernelAgentService({
    surface: options.surface ?? createKernelToolSurface(service),
    provider,
    db,
    agentContext: (p) => service.cards.agentContext(p),
    ...(options.maxSteps !== undefined && { maxSteps: options.maxSteps }),
  });
}

/** The real membrane with each tool's executions counted and its payload optionally rewritten. */
function instrumented(service: KernelService, payload?: (payload: unknown) => unknown) {
  const calls = new Map<string, number>();
  const surface = createKernelToolSurface(service);
  const wrap = (tool: KernelTool): KernelTool => ({
    ...tool,
    async execute(principal, input) {
      calls.set(tool.name, (calls.get(tool.name) ?? 0) + 1);
      const outcome = await tool.execute(principal, input);
      return outcome.ok && payload && outcome.payload !== undefined
        ? { ...outcome, payload: payload(outcome.payload) }
        : outcome;
    },
  });

  return {
    calls,
    surface: {
      instructions: surface.instructions,
      modelToolsFor: (p: Principal) => surface.modelToolsFor(p).map(wrap),
      appTools: surface.appTools.map(wrap),
    },
  };
}

const persisted = (db: SqliteDatabase) =>
  JSON.stringify([
    db.prepare("SELECT * FROM kernel_agent_session").all(),
    db.prepare("SELECT * FROM kernel_agent_turn").all(),
  ]);

const PERSON_NAMES = Array.from({ length: 13 }, (_, i) =>
  personName(`E${String(i + 1).padStart(2, "0")}`),
);

// ---------------------------------------------------------------------------------------------
// Symmetry with the external MCP agent

test("the built-in agent sees exactly the MCP model tools, schemas and instructions", () =>
  withKernel(async ({ service, db, webDir }) => {
    const deps = { kernel: service, boards: new KernelBoardService({ db, kernel: service }) };
    const surface = createKernelToolSurface(deps);
    const { provider, requests } = scripted([() => [say("你好")], () => [say("你好")]]);
    const agent = agentFor(service, db, provider, { surface });
    for (const p of [admin, analystA]) {
      const response = await serveKernelMcp(
        new Request("http://127.0.0.1/mcp", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
        }),
        p,
        deps,
        false,
        webDir,
      );
      const body = await response.text();
      const listed = JSON.parse(
        body.startsWith("{")
          ? body
          : (body
              .split("\n")
              .find((l) => l.startsWith("data:"))
              ?.slice(5) ?? "{}"),
      ) as {
        result: {
          tools: {
            name: string;
            description: string;
            inputSchema: Record<string, unknown>;
            _meta?: { ui?: { visibility?: string[] } };
          }[];
        };
      };
      const mcpModelTools = listed.result.tools.filter(
        (t) => !t._meta?.ui?.visibility?.every((v) => v === "app"),
      );

      await collect(agent.respond(p, { message: "你好" }));
      const request = requests.at(-1);
      assert.deepEqual(request!.messages[0], { role: "system", content: surface.instructions });
      const agentTools = new Map(request!.tools.map((t) => [t.name, t]));
      assert.deepEqual([...agentTools.keys()].sort(), mcpModelTools.map((t) => t.name).sort());
      for (const name of APP_ONLY) assert.equal(agentTools.has(name), false, name);
      assert.equal(agentTools.has("certify_metric"), p.role === "admin");
      assert.ok(agentTools.has("board"));
      for (const tool of mcpModelTools) {
        const { $schema: _, ...schema } = tool.inputSchema;
        assert.deepEqual(agentTools.get(tool.name)?.parameters, schema, tool.name);
        assert.equal(agentTools.get(tool.name)?.description, tool.description, tool.name);
      }
    }
  }));

test("a multi-step turn runs real kernel tools under the caller's principal and shows the last run", () =>
  withKernel(async ({ service, db }) => {
    let runId = "";
    const { provider, requests } = scripted([
      () => [say("先查看工作区。"), call("catalog", {})],
      () => [call("query", QUERY)],
      (request) => {
        runId = runIdFrom(request);
        return [say("Org A 10 月在职 6 人。")];
      },
    ]);
    const agent = agentFor(service, db, provider);
    const question = "Org A 10 月在职多少人？";
    const events = await collect(agent.respond(analystA, { message: question }));
    assert.equal(ofType(events, "error").length, 0, JSON.stringify(events));
    assert.deepEqual(
      events.map((e) => (e.type === "tool_status" ? `${e.tool}:${e.status}` : e.type)),
      [
        "session",
        "text_delta",
        "catalog:running",
        "catalog:succeeded",
        "query:running",
        "query:succeeded",
        "card",
        "text_delta",
        "text_delta",
        "done",
      ],
    );
    const [card] = ofType(events, "card");
    assert.equal(card!.run_id, runId);
    assert.deepEqual(
      card!.payload.rows.map((r) => [r.org_name?.value, r.headcount?.value]),
      [["Org A", 6]],
    );
    assert.deepEqual(ofType(events, "done")[0], {
      type: "done",
      session_id: sessionOf(events),
      run_ids: [runId],
    });
    assert.equal(requests.length, 3);
    assert.match(lastToolResult(requests[1]!), /publication_version/);
    assert.deepEqual(requests[0]!.messages[1], { role: "user", content: question });

    const sessionId = sessionOf(events);
    assert.deepEqual(
      agent.listSessions(analystA).map((s) => [s.id, s.title]),
      [[sessionId, question]],
    );
    assert.deepEqual(agent.listSessions(viewerB), []);
    const reopened = await agent.getSession(analystA, sessionId);
    assert.deepEqual(
      reopened!.turns.map((t) => [t.role, t.content, t.cards.map((c) => c.run_id)]),
      [
        ["user", question, []],
        ["assistant", "先查看工作区。\n\nOrg A 10 月在职 6 人。", [runId]],
      ],
    );

    // The next turn carries prior text and the referenced run ids, never tool payloads.
    const followUp = scripted([() => [say("好的。")]]);
    const next = await collect(
      agentFor(service, db, followUp.provider).respond(analystA, {
        session_id: sessionId,
        message: "按部门呢？",
      }),
    );
    assert.equal(ofType(next, "error").length, 0, JSON.stringify(next));
    assert.equal(followUp.requests.length, 1);
    assert.deepEqual(
      followUp.requests[0]!.messages.slice(1).map((m) => m.role),
      ["user", "assistant", "user"],
    );
    assert.match(followUp.requests[0]!.messages[2]!.content, new RegExp(runId));
    assert.equal(sessionOf(next), sessionId);
  }));

test("app-only and unknown tools are rejected by name and never executed", () =>
  withKernel(async ({ service, db }) => {
    const { calls, surface } = instrumented(service);
    const refused = [...APP_ONLY, "drop_tables"];
    const { provider, requests } = scripted([
      () => [call("query", QUERY)],
      (request) => {
        const run_id = runIdFrom(request);
        return refused.map((name) => call(name, { run_id, limit: 50 }));
      },
      () => [say("逐人记录只能在授权卡片内查看。")],
    ]);
    const events = await collect(
      agentFor(service, db, provider, { surface }).respond(detailD11, {
        message: "列出 D11 每个人的姓名",
      }),
    );
    assert.equal(ofType(events, "error").length, 0, JSON.stringify(events));
    assert.equal(requests.length, 3);
    const refusalResults = requests[2]!.messages
      .filter((m) => m.role === "tool")
      .slice(1)
      .map((m) => JSON.parse(m.content) as { code: string; disposition: string });
    assert.deepEqual(
      refusalResults.map((r) => [r.code, r.disposition]),
      refused.map(() => ["TOOL_UNAVAILABLE", "stop_and_explain"]),
    );
    assert.deepEqual(
      ofType(events, "tool_status")
        .filter((e) => e.status !== "running")
        .map((e) => [e.tool, e.status]),
      [["query", "succeeded"], ...refused.map((name) => [name, "failed"])],
    );
    for (const name of APP_ONLY) assert.equal(calls.get(name) ?? 0, 0, name);
    assert.equal(calls.get("query"), 1);
    const transcript = JSON.stringify(requests) + persisted(db);
    for (const name of PERSON_NAMES) assert.equal(transcript.includes(name), false, name);
  }));

test("card payloads reach the browser but never the model context or the conversation log", () =>
  withKernel(async ({ service, db }) => {
    const MARKER = "payload-only-7f3c";
    const { surface } = instrumented(service, (payload) => ({
      ...(payload as object),
      private_marker: MARKER,
    }));
    const { provider, requests } = scripted([
      () => [call("query", QUERY)],

      () => [say("卡片已展示。")],
    ]);
    const events = await collect(
      agentFor(service, db, provider, { surface }).respond(admin, { message: "展示在职人数" }),
    );
    assert.equal(ofType(events, "error").length, 0, JSON.stringify(events));
    assert.equal(requests.length, 2);
    assert.ok(JSON.parse(lastToolResult(requests[1]!)).card_presented);
    const cards = ofType(events, "card");
    assert.equal(cards.length, 1, "a shown card is not resolved a second time");
    assert.match(JSON.stringify(cards[0]!.payload), new RegExp(MARKER));
    assert.equal(JSON.stringify(requests).includes(MARKER), false);
    assert.equal(persisted(db).includes(MARKER), false);
    assert.match(persisted(db), new RegExp(cards[0]!.run_id));
  }));

test("reopened sessions re-render cards only under the caller's live permissions", () =>
  withKernel(async ({ service, db }) => {
    const { provider } = scripted([() => [call("query", QUERY)], () => [say("完成。")]]);
    const agent = agentFor(service, db, provider);
    const events = await collect(agent.respond(analystA, { message: "Org A 在职人数" }));
    const sessionId = sessionOf(events);
    const [runId] = ofType(events, "done")[0]!.run_ids;

    const live = await agent.getSession(analystA, sessionId);
    const [card] = live!.turns.flatMap((t) => t.cards);
    assert.equal(card?.unavailable, false);

    const tightened: Principal = {
      ...analystA,
      orgScope: { kind: "scoped", organizations: ["Org B"] },
    };
    const revoked = await agent.getSession(tightened, sessionId);
    assert.deepEqual(
      revoked!.turns.flatMap((t) => t.cards),
      [
        {
          run_id: runId,
          unavailable: true,
          reason: "无法在当前权限与治理策略下验证该卡片，请重新运行分析",
        },
      ],
    );
    assert.equal(revoked!.turns[1]?.redacted, true);
    assert.equal(
      revoked!.turns[1]?.content,
      "无法在当前权限与治理策略下验证该历史回复，内容已隐藏",
    );

    assert.equal(await agent.getSession(viewerB, sessionId), undefined);
    assert.equal(agent.deleteSession(viewerB, sessionId), false);
    const intruder = await collect(
      agent.respond(viewerB, { session_id: sessionId, message: "继续" }),
    );
    assert.deepEqual(
      intruder.map((e) => (e.type === "error" ? e.code : e.type)),
      ["NOT_FOUND", "done"],
    );
    assert.equal(agent.deleteSession(analystA, sessionId), true);
    assert.equal(await agent.getSession(analystA, sessionId), undefined);
    assert.equal(persisted(db), "[[],[]]");
  }));

test("moving a user across orgs redacts prior answers and omits them from LLM history", () =>
  withKernel(async ({ service, db }) => {
    const first = scripted([() => [call("query", QUERY)], () => [say("Org A 10 月在职 6 人。")]]);
    const events = await collect(
      agentFor(service, db, first.provider).respond(analystA, {
        message: "Org A 10 月在职人数是多少？",
      }),
    );
    const sessionId = sessionOf(events);
    const [orgARunId] = ofType(events, "done")[0]!.run_ids;

    // Move the same user account from Org A to Org B.
    const movedToB: Principal = {
      ...analystA,
      orgScope: { kind: "scoped", organizations: ["Org B"] },
    };

    const reopened = await agentFor(service, db, first.provider).getSession(movedToB, sessionId);
    assert.ok(reopened);
    assert.equal(reopened.turns[1]?.redacted, true);
    assert.equal(
      reopened.turns[1]?.content,
      "无法在当前权限与治理策略下验证该历史回复，内容已隐藏",
    );
    assert.equal(reopened.turns[1]?.content.includes("Org A"), false);
    assert.equal(reopened.turns[1]?.content.includes("6"), false);
    assert.deepEqual(reopened.turns[1]?.cards, [
      {
        run_id: orgARunId,
        unavailable: true,
        reason: "无法在当前权限与治理策略下验证该卡片，请重新运行分析",
      },
    ]);

    // Continuing the session under Org B never passes the prior Org A answer or run_id to the LLM.
    const followUp = scripted([() => [say("请告诉我需要查询的当前可见组织指标。")]]);
    const resumed = await collect(
      agentFor(service, db, followUp.provider).respond(movedToB, {
        session_id: sessionId,
        message: "对比一下现在呢？",
      }),
    );
    assert.equal(ofType(resumed, "error").length, 0, JSON.stringify(resumed));
    assert.equal(followUp.requests.length, 1);
    assert.deepEqual(
      followUp.requests[0]!.messages.map((m) => m.role),
      ["system", "user"],
    );
    const resumedSent = JSON.stringify(followUp.requests[0]!.messages);
    assert.equal(resumedSent.includes("Org A"), false, resumedSent);
    assert.equal(resumedSent.includes("在职 6 人"), false, resumedSent);
    assert.equal(resumedSent.includes(orgARunId!), false, resumedSent);

    // Reopening under Org B keeps the prior Org A turn redacted while showing the fresh Org B answer.
    const afterResume = await agentFor(service, db, followUp.provider).getSession(
      movedToB,
      sessionId,
    );
    assert.equal(afterResume?.turns[1]?.redacted, true);
    assert.equal(afterResume?.turns[3]?.redacted, undefined);
    assert.equal(afterResume?.turns[3]?.content, "请告诉我需要查询的当前可见组织指标。");

    // Pre-0010 sessions without viewer_json fail closed on both UI and LLM history.
    const legacy = scripted([() => [say("旧版敏感结论")]]);
    const legacyEvents = await collect(
      agentFor(service, db, legacy.provider).respond(analystA, { message: "旧会话" }),
    );
    const legacyId = sessionOf(legacyEvents);
    db.prepare("UPDATE kernel_agent_session SET viewer_json = NULL WHERE id = ?").run(legacyId);
    db.prepare("UPDATE kernel_agent_turn SET viewer_json = NULL WHERE session_id = ?").run(
      legacyId,
    );
    const legacyView = await agentFor(service, db, legacy.provider).getSession(analystA, legacyId);
    assert.equal(legacyView?.turns[1]?.redacted, true);
    assert.equal(legacyView?.turns[1]?.content.includes("旧版敏感结论"), false);

    // When a mid-session card becomes unavailable under live governance, that exchange and later turns taint.
    const multi = scripted([
      () => [call("query", QUERY)],
      () => [say("第一轮安全回答。")],
      () => [call("query", { ...QUERY, clock: "2026-11" })],
      () => [say("第二轮基于即将失效卡片的回答。")],
      () => [say("第三轮延续结论。")],
    ]);
    const multiAgent = agentFor(service, db, multi.provider);
    const t1 = await collect(multiAgent.respond(analystA, { message: "第一轮" }));
    const multiId = sessionOf(t1);
    const t2 = await collect(
      multiAgent.respond(analystA, { session_id: multiId, message: "第二轮" }),
    );
    const [run2] = ofType(t2, "done")[0]!.run_ids;
    await collect(multiAgent.respond(analystA, { session_id: multiId, message: "第三轮" }));
    // Invalidate run2 (simulating governance tightening or run expiry).
    db.prepare("UPDATE kernel_run SET viewer_json=NULL WHERE id=?").run(run2);
    const partial = await multiAgent.getSession(analystA, multiId);
    assert.equal(partial?.turns[1]?.redacted, undefined);
    assert.equal(partial?.turns[1]?.content, "第一轮安全回答。");
    assert.equal(partial?.turns[3]?.redacted, true);
    assert.equal(partial?.turns[5]?.redacted, true);
    const nextCheck = scripted([() => [say("好的。")]]);
    const t4 = await collect(
      agentFor(service, db, nextCheck.provider).respond(analystA, {
        session_id: multiId,
        message: "第四轮",
      }),
    );
    assert.equal(ofType(t4, "error").length, 0, JSON.stringify(t4));
    assert.equal(nextCheck.requests.length, 1);
    // Only turn 1 exchange remains in history; turn 2's user+assistant pair and turn 3 are omitted.
    assert.deepEqual(
      nextCheck.requests[0]!.messages.slice(1).map((m) => m.role),
      ["user", "assistant", "user"],
    );
    const nextSent = JSON.stringify(nextCheck.requests[0]!.messages);
    assert.ok(nextSent.includes("第一轮安全回答"));
    assert.equal(nextSent.includes("第二轮"), false, nextSent);
    assert.equal(nextSent.includes("第三轮"), false, nextSent);
    assert.equal(nextSent.includes(run2!), false, nextSent);

    // Widen (Org A -> All) then narrow back to Org A: turn 2 (All) is redacted while turn 1 stays
    // visible, and a new turn 3 branching from turn 1 stays visible under Org A yet taints if
    // the user later moves to Org B.
    const allOrgs: Principal = { ...analystA, orgScope: { kind: "all" } };
    const scopeShift = scripted([
      () => [say("Org A 结论")],
      () => [say("全公司机密结论")],
      () => [say("基于 Org A 的后续结论")],
    ]);
    const shiftAgent = agentFor(service, db, scopeShift.provider);
    const s1 = await collect(shiftAgent.respond(analystA, { message: "看 Org A" }));
    const shiftId = sessionOf(s1);
    await collect(shiftAgent.respond(allOrgs, { session_id: shiftId, message: "看全公司" }));
    const narrowed = await shiftAgent.getSession(analystA, shiftId);
    assert.equal(narrowed?.turns[1]?.redacted, undefined);
    assert.equal(narrowed?.turns[1]?.content, "Org A 结论");
    assert.equal(narrowed?.turns[3]?.redacted, true);
    assert.equal(narrowed?.turns[3]?.content.includes("全公司"), false);

    const s3 = await collect(
      shiftAgent.respond(analystA, { session_id: shiftId, message: "继续看 Org A" }),
    );
    assert.equal(ofType(s3, "error").length, 0, JSON.stringify(s3));
    const shiftReq3 = JSON.stringify(scopeShift.requests[2]!.messages);
    assert.ok(shiftReq3.includes("Org A 结论"));
    assert.equal(shiftReq3.includes("全公司机密结论"), false, shiftReq3);

    const afterBranch = await shiftAgent.getSession(analystA, shiftId);
    assert.equal(afterBranch?.turns[1]?.redacted, undefined);
    assert.equal(afterBranch?.turns[3]?.redacted, true);
    assert.equal(afterBranch?.turns[5]?.redacted, undefined);
    assert.equal(afterBranch?.turns[5]?.content, "基于 Org A 的后续结论");

    const movedAllOut = await shiftAgent.getSession(movedToB, shiftId);
    assert.equal(movedAllOut?.turns[1]?.redacted, true);
    assert.equal(movedAllOut?.turns[3]?.redacted, true);
    assert.equal(movedAllOut?.turns[5]?.redacted, true);

    // P0-A (branch rejoin): Org A (runA) -> Org B (independent) -> widen to All (rejoin summary
    // quoting A) -> invalidate runA. Both A and the rejoined summary must be redacted in UI and
    // excluded from LLM history, while B's independent turn remains visible.
    const rejoin = scripted([
      () => [call("query", QUERY)],
      () => [say("Org A 结果：copied_A_result")],
      () => [say("Org B 独立结果")],
      () => [say("汇总：已引用 copied_A_result 与 Org B 独立结果")],
    ]);
    const rejoinAgent = agentFor(service, db, rejoin.provider);
    const r1 = await collect(rejoinAgent.respond(analystA, { message: "查 A" }));
    assert.equal(ofType(r1, "error").length, 0, JSON.stringify(r1));
    const rejoinId = sessionOf(r1);
    const [rejoinRunA] = ofType(r1, "done")[0]!.run_ids;
    const r2 = await collect(
      rejoinAgent.respond(movedToB, { session_id: rejoinId, message: "查 B" }),
    );
    assert.equal(ofType(r2, "error").length, 0, JSON.stringify(r2));
    const r3 = await collect(
      rejoinAgent.respond(allOrgs, { session_id: rejoinId, message: "汇总 A 和 B" }),
    );
    assert.equal(ofType(r3, "error").length, 0, JSON.stringify(r3));
    const rejoinReq3 = JSON.stringify(rejoin.requests[3]!.messages);
    assert.ok(rejoinReq3.includes("copied_A_result"));
    assert.ok(rejoinReq3.includes("Org B 独立结果"));

    // Invalidate Org A's run while still holding All scope.
    db.prepare("UPDATE kernel_run SET viewer_json=NULL WHERE id=?").run(rejoinRunA);
    const afterExpire = await rejoinAgent.getSession(allOrgs, rejoinId);
    assert.equal(afterExpire?.turns[1]?.redacted, true);
    assert.equal(afterExpire?.turns[3]?.redacted, undefined);
    assert.equal(afterExpire?.turns[3]?.content, "Org B 独立结果");
    assert.equal(afterExpire?.turns[5]?.redacted, true);
    assert.equal(afterExpire?.turns[5]?.content.includes("copied_A_result"), false);

    const afterRejoinExpire = scripted([() => [say("只参考了 Org B")]]);
    const r4 = await collect(
      agentFor(service, db, afterRejoinExpire.provider).respond(allOrgs, {
        session_id: rejoinId,
        message: "继续",
      }),
    );
    assert.equal(ofType(r4, "error").length, 0, JSON.stringify(r4));
    assert.equal(afterRejoinExpire.requests.length, 1);
    const afterRejoinSent = JSON.stringify(afterRejoinExpire.requests[0]!.messages);
    assert.equal(afterRejoinSent.includes("copied_A_result"), false, afterRejoinSent);
    assert.equal(afterRejoinSent.includes(rejoinRunA!), false, afterRejoinSent);
    assert.ok(afterRejoinSent.includes("Org B 独立结果"));

    // Rows written under 0010 (context_turn_ids_json = NULL, with context_turn_id = 0 on the
    // Org B turn and NULL on the All rejoin turn) MUST fail closed
    // conservatively once Org A's run fails so unproven rejoin summaries never reach UI or LLM.
    const migrated = scripted([
      () => [call("query", QUERY)],
      () => [say("旧版 Org A：legacy_copied_A")],
      () => [say("旧版 Org B 独立结果")],
      () => [say("旧版汇总：引用 legacy_copied_A")],
    ]);
    const migratedAgent = agentFor(service, db, migrated.provider);
    const m1 = await collect(migratedAgent.respond(analystA, { message: "旧查 A" }));
    const migratedId = sessionOf(m1);
    const [migratedRunA] = ofType(m1, "done")[0]!.run_ids;
    await collect(migratedAgent.respond(movedToB, { session_id: migratedId, message: "旧查 B" }));
    await collect(
      migratedAgent.respond(allOrgs, { session_id: migratedId, message: "旧汇总 A 和 B" }),
    );
    // Rewrite rows to exact 0010 on-disk shape: context_turn_ids_json = NULL, context_turn_id = 0
    // on the Org B user turn (row index 2), and NULL on all other turns.
    const migratedTurnRows = db
      .prepare("SELECT id FROM kernel_agent_turn WHERE session_id = ? ORDER BY id")
      .all(migratedId) as { id: number }[];
    assert.equal(migratedTurnRows.length, 6);
    db.prepare(
      "UPDATE kernel_agent_turn SET context_turn_ids_json = NULL, context_turn_id = CASE WHEN id = ? THEN 0 ELSE NULL END WHERE session_id = ?",
    ).run(migratedTurnRows[2]!.id, migratedId);
    db.prepare("UPDATE kernel_run SET viewer_json=NULL WHERE id=?").run(migratedRunA);

    const migratedView = await migratedAgent.getSession(allOrgs, migratedId);
    assert.equal(migratedView?.turns[1]?.redacted, true);
    assert.equal(migratedView?.turns[3]?.redacted, true);
    assert.equal(migratedView?.turns[5]?.redacted, true);
    assert.equal(migratedView?.turns[5]?.content.includes("legacy_copied_A"), false);

    const afterMigrated = scripted([() => [say("已按安全边界重新回答")]]);
    const m4 = await collect(
      agentFor(service, db, afterMigrated.provider).respond(allOrgs, {
        session_id: migratedId,
        message: "旧会话续问",
      }),
    );
    assert.equal(ofType(m4, "error").length, 0, JSON.stringify(m4));
    assert.equal(afterMigrated.requests.length, 1);
    const migratedSent = JSON.stringify(afterMigrated.requests[0]!.messages);
    assert.equal(migratedSent.includes("legacy_copied_A"), false, migratedSent);
    assert.equal(migratedSent.includes(migratedRunA!), false, migratedSent);
    assert.deepEqual(
      afterMigrated.requests[0]!.messages.map((m) => m.role),
      ["system", "user"],
    );

    // P0-A (orphaned user turn): an unanswered user message under Org A (provider failure) never
    // enters LLM history after moving to Org B.
    const crashThenResume = scripted([
      () => {
        throw new AgentProviderError("PROVIDER_HTTP_ERROR", "upstream down");
      },
    ]);
    const orphanEvents = await collect(
      agentFor(service, db, crashThenResume.provider).respond(analystA, {
        message: "Org A 机密未完成问题",
      }),
    );
    assert.equal(ofType(orphanEvents, "error")[0]?.code, "PROVIDER_HTTP_ERROR");
    const orphanSessionId = sessionOf(orphanEvents);
    const verifyOrphan = scripted([() => [say("已按 Org B 权限处理")]]);
    const orphanFollow = await collect(
      agentFor(service, db, verifyOrphan.provider).respond(movedToB, {
        session_id: orphanSessionId,
        message: "Org B 新问题",
      }),
    );
    assert.equal(ofType(orphanFollow, "error").length, 0, JSON.stringify(orphanFollow));
    assert.equal(verifyOrphan.requests.length, 1);
    const orphanSent = JSON.stringify(verifyOrphan.requests[0]!.messages);
    assert.equal(orphanSent.includes("Org A 机密未完成问题"), false, orphanSent);
    assert.deepEqual(
      verifyOrphan.requests[0]!.messages.map((m) => m.role),
      ["system", "user"],
    );
  }));

test("a card handoff reaches the model as its identifiers only", () =>
  withKernel(async ({ service, db }) => {
    const run = await service.queries.runAlgebraicQuery(admin, {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
    });
    assert.ok(run.ok);
    const handoff = agentHandoff(await service.cards.getCrystalPayload(admin, run.payload.run_id));
    assert.deepEqual(Object.keys(handoff).sort(), [
      "clock",
      "params",
      "run_id",
      "title",
      "trust_badge",
      "unit_id",
      "unit_version",
    ]);
    const { provider, requests } = scripted([() => [say("请确认按哪个维度拆分。")]]);
    const agent = agentFor(service, db, provider);
    const message = "按职级拆开看";
    const events = await collect(
      agent.respond(admin, { message, handoff: { run_id: handoff.run_id } }),
    );
    assert.deepEqual(requests[0]!.messages.at(-1), {
      role: "user",
      content: `${message}\n\n${agentHandoffPrompt(handoff)}`,
    });
    const reopened = await agent.getSession(admin, sessionOf(events));
    assert.deepEqual(
      reopened!.turns.map((t) => [t.role, t.content, t.cards.map((c) => c.run_id)]),
      [
        ["user", message, []],
        ["assistant", "请确认按哪个维度拆分。", []],
      ],
    );

    const forgedScope = await collect(
      agent.respond(admin, {
        message,
        handoff: {
          run_id: handoff.run_id,
          org_override: { kind: "scoped", organizations: ["Unknown"] },
        },
      }),
    );
    assert.equal(ofType(forgedScope, "error")[0]?.code, "HANDOFF_UNAVAILABLE");
    assert.equal(requests.length, 1);
    const smuggled = await collect(
      agent.respond(admin, { message, handoff: { ...handoff, rows: [{ name: "Person 01" }] } }),
    );
    assert.deepEqual(
      smuggled.map((e) => (e.type === "error" ? e.code : e.type)),
      ["VALIDATION_ERROR", "done"],
    );
    assert.equal(requests.length, 1);
  }));

test("turns stop at the step limit, surface model failures and steer malformed tool input", () =>
  withKernel(async ({ service, db }) => {
    const looping = scripted([() => [call("catalog", {})], () => [call("catalog", {})]]);
    const limited = await collect(
      agentFor(service, db, looping.provider, { maxSteps: 2 }).respond(admin, { message: "循环" }),
    );
    assert.deepEqual(
      ofType(limited, "error").map((e) => e.code),
      ["STEP_LIMIT"],
    );
    assert.equal(looping.requests.length, 2);
    assert.equal(limited.at(-1)?.type, "done");

    const malformed = scripted([() => [call("query", "{not json")], () => [say("参数有误。")]]);
    const steered = await collect(
      agentFor(service, db, malformed.provider).respond(admin, { message: "分析" }),
    );
    assert.equal(ofType(steered, "error").length, 0, JSON.stringify(steered));
    assert.equal(malformed.requests.length, 2);
    const malformedError = JSON.parse(lastToolResult(malformed.requests[1]!)) as {
      code: string;
      disposition: string;
    };
    assert.deepEqual(
      [malformedError.code, malformedError.disposition],
      ["VALIDATION_ERROR", "retry_with_fix"],
    );

    const failing = scripted([
      function* () {
        yield say("部分回答");
        throw new AgentProviderError("PROVIDER_HTTP_ERROR", "模型服务暂时不可用（HTTP 503）");
      },
    ]);
    const agent = agentFor(service, db, failing.provider);
    const failed = await collect(agent.respond(admin, { message: "出错" }));
    assert.deepEqual(
      failed.map((e) => (e.type === "error" ? e.code : e.type)),
      ["session", "text_delta", "PROVIDER_HTTP_ERROR", "done"],
    );
    const kept = await agent.getSession(admin, sessionOf(failed));
    assert.deepEqual(
      kept!.turns.map((t) => [t.role, t.content]),
      [
        ["user", "出错"],
        ["assistant", "部分回答"],
      ],
    );

    const aborted = new AbortController();
    aborted.abort();
    const stopped = await collect(
      agentFor(service, db, scripted([]).provider).respond(
        admin,
        { message: "停止" },
        aborted.signal,
      ),
    );
    assert.deepEqual(
      stopped.map((e) => (e.type === "error" ? e.code : e.type)),
      ["session", "ABORTED", "done"],
    );
    const invalid = await collect(agentFor(service, db, scripted([]).provider).respond(admin, {}));
    assert.deepEqual(
      invalid.map((e) => (e.type === "error" ? e.code : e.type)),
      ["VALIDATION_ERROR", "done"],
    );
  }));

// ---------------------------------------------------------------------------------------------
// Transport

test("agent events stream as single-line SSE frames and cancellation closes the turn", async () => {
  assert.equal(
    formatSseEvent({ type: "text_delta", delta: "第一行\n第二行" }),
    'event: text_delta\ndata: {"type":"text_delta","delta":"第一行\\n第二行"}\n\n',
  );
  const events: AgentEvent[] = [
    { type: "session", session_id: "s1", title: "问题" },
    { type: "done", session_id: "s1", run_ids: [] },
  ];
  const response = streamAgentResponse(async function* () {
    yield* events;
  });
  assert.equal(response.headers.get("content-type"), "text/event-stream; charset=utf-8");
  assert.equal(await response.text(), events.map(formatSseEvent).join(""));

  let closed = false;
  const endless = streamAgentResponse(async function* () {
    try {
      for (;;) yield { type: "text_delta", delta: "…" } as const;
    } finally {
      closed = true;
    }
  });
  const reader = endless.body!.getReader();
  await reader.read();
  await reader.cancel();
  assert.equal(closed, true);
});

const untilAborted = (signal: AbortSignal | undefined) =>
  new Promise<never>((_, reject) => {
    const abort = () => reject(signal!.reason);
    if (signal!.aborted) abort();
    else signal!.addEventListener("abort", abort, { once: true });
  });

test("dropping the response stops a blocked turn, keeps its partial reply and frees the session", () =>
  withKernel(
    async ({ service, db }) => {
      let held = () => {};
      const holdGate = () =>
        service.gate.run({}, () => new Promise<void>((resolve) => (held = resolve)));
      const stalls: Record<string, AgentModelProvider["streamTurn"]> = {
        模型停在生成中: async function* (_request, signal) {
          yield say("部分回复");
          await untilAborted(signal);
        },
        "查询排在 DuckDB 队列中": async function* () {
          yield say("部分回复");
          yield call("query", QUERY);
        },
      };
      for (const [stall, streamTurn] of Object.entries(stalls)) {
        const blocking = holdGate();
        const agent = agentFor(service, db, { streamTurn });
        const respond = (message: string, session_id?: string) =>
          streamAgentResponse((signal) =>
            agent.respond(analystA, { message, ...(session_id && { session_id }) }, signal),
          );
        const reader = respond("在职人数").body!.getReader();
        const decoder = new TextDecoder();
        const last = stall.startsWith("模型") ? "部分回复" : '"status":"running"';
        let seen = "";
        while (!seen.includes(last)) seen += decoder.decode((await reader.read()).value);
        const session_id = /"session_id":"([^"]+)"/.exec(seen)![1]!;
        // Let the turn reach the step it blocks on before the client goes away.
        await new Promise((resolve) => setImmediate(resolve));
        await reader.cancel();

        const turns = (await agent.getSession(analystA, session_id))!.turns;
        assert.deepEqual(
          turns.map((turn) => [turn.role, turn.content]),
          [
            ["user", "在职人数"],
            ["assistant", "部分回复"],
          ],
          stall,
        );
        const again = respond("继续", session_id).body!.getReader();
        let next = "";
        while (!next.includes("部分回复")) next += decoder.decode((await again.read()).value);
        assert.ok(!next.includes("SESSION_BUSY"), stall);
        await again.cancel();
        held();
        await blocking;
      }
      assert.deepEqual(
        db
          .prepare("SELECT DISTINCT action, error_code FROM kernel_audit_log")
          .all()
          .map((row) => Object.values(row as Record<string, unknown>)),
        [["query", "ABORTED"]],
      );
      assert.equal(db.prepare("SELECT id FROM kernel_run").all().length, 0);
    },
    { maxConcurrentQueries: 1 },
  ));

test("a stream also ends with the request it answers", async () => {
  const upstream = new AbortController();
  let reason: unknown;
  const response = streamAgentResponse(async function* (signal) {
    yield { type: "text_delta", delta: "…" } as const;
    await untilAborted(signal).catch((error) => (reason = error));
  }, upstream.signal);
  const text = response.text();
  upstream.abort(new Error("连接已关闭"));
  assert.match(await text, /text_delta/);
  assert.equal((reason as Error).message, "连接已关闭");
});

function sseResponse(text: string, chunkBytes = 7): Response {
  const bytes = new TextEncoder().encode(text);
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += chunkBytes)
          controller.enqueue(bytes.slice(i, i + chunkBytes));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

async function drain(stream: AsyncIterable<ProviderEvent>) {
  const out: ProviderEvent[] = [];
  for await (const event of stream) out.push(event);
  return out;
}

test("the OpenAI-compatible provider streams text, assembles tool calls and maps failures", async () => {
  const chunk = (delta: unknown) => `data: ${JSON.stringify({ choices: [{ delta }] })}`;
  const stream = [
    ": keep-alive",
    "",
    chunk({ content: "你" }),
    "",
    `${chunk({ content: "好" })}\r\n\r`,
    chunk({
      tool_calls: [{ index: 0, id: "call_a", function: { name: "query", arguments: '{"mode":' } }],
    }),
    "",
    chunk({
      tool_calls: [{ index: 1, id: "call_b", function: { name: "catalog", arguments: "" } }],
    }),
    "",
    chunk({ tool_calls: [{ index: 0, function: { arguments: '"certified"}' } }] }),
    "",
    "data: [DONE]",
    "",
    "",
  ].join("\n");
  const sent: { url: string; init: RequestInit }[] = [];
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://llm.example.test/v1",
    apiKey: "test-key",
    model: "test-model",
    reasoningEffort: "low",
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      return sseResponse(stream);
    }) as typeof fetch,
  });
  const request: ProviderRequest = {
    messages: [
      { role: "system", content: "规则" },
      { role: "user", content: "问题" },
      {
        role: "assistant",
        content: "",
        tool_calls: [{ id: "c0", name: "catalog", arguments: "{}" }],
      },
      { role: "tool", tool_call_id: "c0", content: "{}" },
    ],
    tools: [{ name: "query", description: "运行分析", parameters: { type: "object" } }],
  };
  assert.deepEqual(await drain(provider.streamTurn(request)), [
    { type: "text_delta", delta: "你" },
    { type: "text_delta", delta: "好" },
    {
      type: "tool_call",
      call: { id: "call_a", name: "query", arguments: '{"mode":"certified"}' },
    },
    { type: "tool_call", call: { id: "call_b", name: "catalog", arguments: "" } },
  ]);
  const [{ url, init }] = sent as [{ url: string; init: RequestInit }];
  assert.equal(url, "https://llm.example.test/v1/chat/completions");
  assert.equal((init.headers as Record<string, string>).authorization, "Bearer test-key");
  assert.deepEqual(JSON.parse(String(init.body)), {
    model: "test-model",
    stream: true,
    messages: [
      { role: "system", content: "规则" },
      { role: "user", content: "问题" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "c0",
            type: "function",
            function: { name: "catalog", arguments: "{}" },
          },
        ],
      },
      { role: "tool", tool_call_id: "c0", content: "{}" },
    ],
    tools: [
      {
        type: "function",
        function: { name: "query", description: "运行分析", parameters: { type: "object" } },
      },
    ],
    reasoning_effort: "low",
  });

  const failing = (respond: (init: RequestInit) => Promise<Response>, timeoutMs?: number) =>
    createOpenAiCompatibleProvider({
      baseUrl: "https://llm.example.test/v1",
      apiKey: "test-key",
      model: "test-model",
      ...(timeoutMs !== undefined && { timeoutMs }),
      fetch: ((_url: string, init: RequestInit) => respond(init)) as typeof fetch,
    });
  let attempts = 0;
  const retried = await drain(
    failing(async () =>
      ++attempts === 1
        ? new Response(null, { status: 429 })
        : sseResponse(
            'data: {"choices":[{"delta":{"content":"摘要"},"finish_reason":"length"}]}\n\ndata: {"choices":[],"usage":{"total_tokens":12}}\n\ndata: [DONE]\n\n',
          ),
    ).streamTurn(request),
  );
  assert.equal(attempts, 2);
  assert.ok(retried.some((e) => e.type === "text_delta" && e.delta.includes("截断")));
  const providerError = (code: string) => (error: unknown) => {
    assert.ok(error instanceof AgentProviderError, String(error));
    assert.equal(error.code, code);
    return true;
  };
  await assert.rejects(
    drain(failing(async () => new Response("x".repeat(2000), { status: 502 })).streamTurn(request)),
    (error: unknown) => {
      providerError("PROVIDER_HTTP_ERROR")(error);
      const { message, detail } = error as AgentProviderError;
      assert.equal(message.includes("xxx"), false);
      assert.equal(detail?.length, 500);
      return true;
    },
  );
  await assert.rejects(
    drain(
      failing(async () => sseResponse('data: {"error":{"message":"overloaded"}}\n\n')).streamTurn(
        request,
      ),
    ),
    providerError("PROVIDER_HTTP_ERROR"),
  );
  await assert.rejects(
    drain(failing(async () => sseResponse("data: {oops\n\n")).streamTurn(request)),
    providerError("PROVIDER_PROTOCOL_ERROR"),
  );
  // P2-A: malformed field types inside valid JSON chunks fail loudly with PROVIDER_PROTOCOL_ERROR.
  await assert.rejects(
    drain(
      failing(async () =>
        sseResponse('data: {"choices":[{"delta":{"content":123}}]}\n\ndata: [DONE]\n\n'),
      ).streamTurn(request),
    ),
    providerError("PROVIDER_PROTOCOL_ERROR"),
  );
  await assert.rejects(
    drain(
      failing(async () =>
        sseResponse(
          'data: {"choices":[{"delta":{"tool_calls":[{"index":"bad","function":{"name":1}}]}}]}\n\n',
        ),
      ).streamTurn(request),
    ),
    providerError("PROVIDER_PROTOCOL_ERROR"),
  );
  // Upstream SSE EOF without [DONE] or finish_reason fails loudly instead of silently truncating.
  await assert.rejects(
    drain(
      failing(async () =>
        sseResponse('data: {"choices":[{"delta":{"content":"半截"}}]}\n\n'),
      ).streamTurn(request),
    ),
    providerError("STREAM_TRUNCATED"),
  );
  // A stream ending with an explicit finish_reason (without [DONE]) still completes cleanly.
  assert.deepEqual(
    await drain(
      failing(async () =>
        sseResponse(
          'data: {"choices":[{"delta":{"content":"完整"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
        ),
      ).streamTurn(request),
    ),
    [{ type: "text_delta", delta: "完整" }],
  );
  const hanging = (init: RequestInit) =>
    new Promise<Response>((_, reject) =>
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
    );
  await assert.rejects(
    drain(failing(hanging, 20).streamTurn(request)),
    providerError("PROVIDER_TIMEOUT"),
  );
  const cancelled = new AbortController();
  const pending = drain(failing(hanging).streamTurn(request, cancelled.signal));
  cancelled.abort();
  await assert.rejects(pending, (error: unknown) => !(error instanceof AgentProviderError));
});

// ---------------------------------------------------------------------------------------------
// Configuration and graceful degradation

test("the agent is configured only by a complete model endpoint", () => {
  assert.equal(readConfig({ PA_ALLOW_OPEN: "1" }).agent, undefined);
  assert.throws(
    () => readConfig({ PA_ALLOW_OPEN: "1", PA_AGENT_BASE_URL: "https://llm.example.test/v1" }),
    /together/,
  );
  const env = {
    PA_ALLOW_OPEN: "1",
    PA_AGENT_BASE_URL: "https://llm.example.test/v1/",
    PA_AGENT_API_KEY: "test-key",
    PA_AGENT_MODEL: "test-model",
  };
  assert.deepEqual(readConfig(env).agent, {
    baseUrl: "https://llm.example.test/v1",
    apiKey: "test-key",
    model: "test-model",
    reasoningEffort: undefined,
    maxSteps: 10,
  });
  assert.equal(
    readConfig({ ...env, PA_AGENT_REASONING_EFFORT: "high", PA_AGENT_MAX_STEPS: "4" }).agent
      ?.maxSteps,
    4,
  );
  assert.throws(() => readConfig({ ...env, PA_AGENT_MAX_STEPS: "51" }));
  assert.throws(() => readConfig({ ...env, PA_AGENT_BASE_URL: "ftp://llm.example.test" }));
});

const DEMO_PACKAGE_DIR = fileURLToPath(new URL("../../demo", import.meta.url));
const DEMO_DATA_DIR = fileURLToPath(new URL("../../data/demo_semantic_data", import.meta.url));
const HAS_DEMO_DATA = existsSync(join(DEMO_DATA_DIR, "current", "manifest.json"));

test("the runtime starts boards without a model and adds the agent only when one is configured", {
  skip: !HAS_DEMO_DATA,
}, async () => {
  const state = await mkdtemp(join(tmpdir(), "pa-agent-runtime-"));
  const base = {
    PA_ALLOW_OPEN: "1",
    PA_SERVER_DATA_DIR: state,
    PA_SEMANTIC_PACKAGE_DIR: DEMO_PACKAGE_DIR,
    PA_SEMANTIC_DATA_DIR: DEMO_DATA_DIR,
  };
  try {
    const plain = await openRuntime(readConfig(base));
    try {
      assert.ok(plain.kernel);
      assert.ok(plain.boards);
      assert.equal(plain.agent, undefined);
    } finally {
      await plain.close();
    }
    const withAgent = await openRuntime(
      readConfig({
        ...base,
        PA_AGENT_BASE_URL: "https://llm.example.test/v1",
        PA_AGENT_API_KEY: "test-key",
        PA_AGENT_MODEL: "test-model",
      }),
    );
    try {
      assert.ok(withAgent.agent instanceof KernelAgentService);
    } finally {
      await withAgent.close();
    }
  } finally {
    await rm(state, { recursive: true, force: true });
  }
});

test("silent runs stay hidden on session reopen but still govern history redaction", () =>
  withKernel(async ({ service, db }) => {
    const { provider } = scripted([
      () => [call("query", { ...QUERY, present: false, compare_to: "mom" })],
      () => [say("完成")],
    ]);
    const agent = agentFor(service, db, provider);
    const events = await collect(agent.respond(admin, { message: "静默对比" }));
    assert.deepEqual(ofType(events, "card"), []);
    const ids = ofType(events, "done")[0]!.run_ids;
    assert.equal(ids.length, 1);
    const session = sessionOf(events);
    assert.deepEqual((await agent.getSession(admin, session))?.turns.at(-1)?.cards, []);
    db.prepare("UPDATE kernel_run SET expires_at='2000-01-01T00:00:00.000Z'").run();
    new KernelStore(db).purgeExpiredRuns();
    assert.deepEqual(
      db
        .prepare("SELECT comparison_id FROM kernel_agent_turn_run ORDER BY comparison_id IS NULL")
        .all()
        .map((row) => (row as { comparison_id: string | null }).comparison_id),
      [ids[0], null],
    );
    assert.equal(db.prepare("SELECT id FROM kernel_run").all().length, 2);
    assert.equal((await agent.getSession(admin, session))?.turns.at(-1)?.redacted, undefined);
    db.prepare(
      "UPDATE kernel_run SET viewer_json=NULL WHERE id=(SELECT reference_run_id FROM kernel_run_comparison WHERE id=?)",
    ).run(ids[0]);
    assert.equal((await agent.getSession(admin, session))?.turns.at(-1)?.redacted, true);
  }));

test("cards a turn references outlive run GC and vintage changes while session locks and live grants remain authoritative", () =>
  withKernel(async ({ service, db, publish }) => {
    const script = scripted([
      () => [say("先核对。"), call("query", QUERY)],
      () => [say("已完成。")],
    ]);
    const agent = agentFor(service, db, script.provider);
    const active = agent.respond(analystA, { message: "查询人数" });
    const start = await active.next();
    assert.ok(start.value?.type === "session");
    const session_id = start.value.session_id;
    const busy = await collect(agent.respond(analystA, { session_id, message: "并发请求" }));
    assert.equal(ofType(busy, "error")[0]?.code, "SESSION_BUSY");
    const events = await collect(active);
    assert.equal(
      ofType(events, "text_delta")
        .map((e) => e.delta)
        .join(""),
      "先核对。\n\n已完成。",
    );
    const run_id = ofType(events, "done")[0]!.run_ids[0]!;
    for (const handoff of [{ run_id, title: "伪造" }, { run_id: "missing" }]) {
      const failed = await collect(
        agent.respond(analystA, { message: "继续", session_id, handoff }),
      );
      assert.ok(ofType(failed, "error").length);
    }
    const stray = await service.queries.runAlgebraicQuery(analystA, { ...QUERY, clock: "2026-11" });
    assert.ok(stray.ok);
    db.prepare("UPDATE kernel_run SET expires_at='2000-01-01T00:00:00.000Z'").run();
    new KernelStore(db).purgeExpiredRuns();
    assert.deepEqual(
      db
        .prepare("SELECT id FROM kernel_run")
        .all()
        .map((row) => (row as { id: string }).id),
      [run_id],
    );
    await publish(VINTAGE_2);
    const session = await agent.getSession(analystA, session_id);
    assert.equal(session?.turns.length, 2);
    assert.deepEqual(session.turns[0]?.cards, []);
    const card = session.turns[1]?.cards[0];
    assert.ok(card && !card.unavailable);
    assert.equal(card.stale_publication, true);
    assert.equal(card.payload.run_id, run_id);

    // Past its TTL and on an earlier publication, the referenced card still serves every action.
    assert.equal((await service.queries.exportCsv(analystA, { run_id })).row_count, 1);
    assert.equal(
      (await service.views.saveViewByIntent(analystA, { run_id, intent: "snapshot" })).vintage_pin
        .publication_version,
      VINTAGE_1,
    );
    const replayed = await service.queries.rerunCard(analystA, { run_id });
    assert.ok(replayed.ok);
    assert.equal(replayed.payload.publication_version, VINTAGE_1);
    const latest = await service.queries.rerunCard(analystA, { run_id, pin_mode: "latest" });
    assert.ok(latest.ok);
    assert.equal(latest.payload.publication_version, VINTAGE_2);
    const followUp = scripted([() => [say("已接手。")]]);
    const handed = await collect(
      agentFor(service, db, followUp.provider).respond(analystA, {
        message: "继续分析",
        session_id,
        handoff: { run_id },
      }),
    );
    assert.deepEqual(ofType(handed, "error"), []);
    // A stale card taints nothing: the turn that produced it stays in the model's history.
    const context = JSON.stringify(followUp.requests[0]!.messages);
    assert.match(context, new RegExp(run_id));
    assert.match(context, /已完成。/);
    const continued = await agent.getSession(analystA, session_id);
    assert.equal(continued?.turns.length, 4);
    assert.ok(continued.turns.every((turn) => !turn.redacted));
    const revoked = await agent.getSession({ ...analystA, orgScope: viewerB.orgScope }, session_id);
    assert.ok(revoked?.turns[1]?.redacted);
  }));

test("0015 turns in-place comparisons and agent card snapshots into immutable runs a reopened session still serves", () =>
  withKernel(async ({ service, db, dir }) => {
    const { provider } = scripted([
      () => [call("query", { ...QUERY, compare_to: "mom" })],
      () => [say("完成")],
    ]);
    const events = await collect(
      agentFor(service, db, provider).respond(admin, { message: "环比" }),
    );
    const session_id = sessionOf(events);
    const [cardId] = ofType(events, "done")[0]!.run_ids as [string];
    const card = await service.cards.getCrystalPayload(admin, cardId);
    const referenceId = card.comparison!.reference_run_id;
    type Stored = Record<string, string | number | null>;
    const read = (from: SqliteDatabase, sql: string, ...args: string[]) =>
      (from.prepare(sql).all(...args) as Stored[]).map((row) => ({ ...row }));
    const rows = (sql: string, ...args: string[]) => read(db, sql, ...args);
    const [base] = rows(
      "SELECT r.* FROM kernel_run r JOIN kernel_run_comparison c ON c.base_run_id = r.id WHERE c.id = ?",
      cardId,
    );
    const [reference] = rows("SELECT * FROM kernel_run WHERE id = ?", referenceId);
    assert.ok(base && reference);

    const legacyMigrations = join(dir, "migrations_0014");
    await cp(
      fileURLToPath(new URL("../src/storage/migrations/", import.meta.url)),
      legacyMigrations,
      {
        recursive: true,
        filter: (path) => !path.includes("0015_content"),
      },
    );
    const legacy = await openSqlite(":memory:");
    let upgraded: KernelService | undefined;
    try {
      await migrateDatabase(legacy, legacyMigrations);
      const insert = (table: string, row: Stored) =>
        legacy
          .prepare(
            `INSERT INTO ${table}(${Object.keys(row).join(",")}) VALUES (${Object.keys(row)
              .map(() => "?")
              .join(",")})`,
          )
          .run(...Object.values(row));
      for (const table of ["kernel_agent_session", "kernel_agent_turn"])
        for (const row of rows(`SELECT * FROM ${table}`)) insert(table, row);
      const turn = rows("SELECT id FROM kernel_agent_turn WHERE role = 'assistant'")[0]!.id;
      // Before 0015 a comparison was written into the run it belonged to, under the run's own id.
      const { content_key: _, ...run } = base;
      const compared: typeof base = { ...run, id: cardId, payload_json: JSON.stringify(card) };
      insert("kernel_run", compared);
      const snapshot = (run: typeof compared, position: number) =>
        insert("kernel_agent_card", {
          turn_id: turn,
          run_id: run.id,
          position,
          presented: 1 - position,
          unit_json: run.unit_json,
          view_spec_json: run.view_spec_json,
          clock_json: run.clock_json,
          params_json: run.params_json,
          payload_json: run.payload_json,
          viewer_json: run.viewer_json,
          governance_json: run.governance_json,
          created_at: run.created_at,
        });
      snapshot(compared, 0);
      // The reference run was already reclaimed: only its card snapshot survives.
      snapshot(reference, 1);

      assert.deepEqual(await migrateDatabase(legacy), [15]);
      const migrated = (sql: string) => read(legacy, sql);
      const [comparison] = migrated("SELECT * FROM kernel_run_comparison");
      assert.equal(comparison?.id, cardId);
      assert.equal(comparison.reference_run_id, referenceId);
      assert.deepEqual(
        migrated(
          "SELECT id, json_type(payload_json, '$.comparison') AS compared, json_extract(payload_json, '$.run_id') AS run_id FROM kernel_run",
        ).toSorted((a, b) => Number(a.id === referenceId) - Number(b.id === referenceId)),
        [
          { id: comparison.base_run_id, compared: null, run_id: comparison.base_run_id },
          { id: referenceId, compared: null, run_id: referenceId },
        ],
      );
      assert.deepEqual(
        migrated(
          "SELECT run_id, comparison_id FROM kernel_agent_turn_run ORDER BY comparison_id IS NULL",
        ),
        [
          { run_id: comparison.base_run_id, comparison_id: cardId },
          { run_id: referenceId, comparison_id: null },
        ],
      );
      assert.equal(
        migrated("SELECT name FROM sqlite_master WHERE name = 'kernel_agent_card'").length,
        0,
      );

      legacy.prepare("UPDATE kernel_run SET expires_at = '2000-01-01T00:00:00.000Z'").run();
      new KernelStore(legacy).purgeExpiredRuns();
      upgraded = await KernelService.open({
        db: legacy,
        packageDir: join(dir, "package"),
        dataDir: join(dir, "data"),
      });
      const restored = await upgraded.cards.getCrystalPayload(admin, cardId);
      assert.deepEqual(restored, card);
      const reopened = await agentFor(upgraded, legacy, provider).getSession(admin, session_id);
      const shown = reopened?.turns.at(-1)?.cards;
      assert.equal(shown?.length, 1);
      assert.ok(shown[0] && !shown[0].unavailable);
      assert.deepEqual(shown[0].payload, card);
      assert.equal(
        (await upgraded.queries.exportCsv(admin, { run_id: cardId })).row_count,
        card.rows.length,
      );
      const rerun = await upgraded.queries.rerunCard(admin, { run_id: cardId, compare_to: "mom" });
      assert.ok(rerun.ok);
      assert.deepEqual(rerun.payload.comparison?.deltas, card.comparison?.deltas);
    } finally {
      upgraded?.close();
      legacy.close();
    }
  }));

test("a budgeted conversation keeps the goal, previous tool identifiers and complete recent exchanges", () =>
  withKernel(async ({ service, db }) => {
    const script = scripted([
      () => [call("query", QUERY)],
      () => [say("长".repeat(48000))],
      () => [say("最近回答")],
      () => [say("完成")],
    ]);
    const agent = agentFor(service, db, script.provider);
    const first = await collect(agent.respond(analystA, { message: "原始目标" }));
    const session_id = sessionOf(first);
    for (const message of ["最近问题", "继续"])
      await collect(agent.respond(analystA, { message, session_id }));
    const history = script.requests.at(-1)!.messages.slice(1);
    assert.deepEqual(
      history.map((m) => m.role),
      ["user", "assistant", "user"],
    );
    const [background, question] = history[0]!.content.split("\n</earlier_conversation>\n\n");
    assert.ok(background?.startsWith("<earlier_conversation>\n"));
    assert.ok(background.includes("最初的问题：原始目标"));
    assert.ok(
      background.includes(`- （相关分析 run_id：${ofType(first, "done")[0]!.run_ids[0]}）`),
    );
    assert.equal(question, "最近问题");
    assert.deepEqual(
      history.slice(1).map((m) => m.content),
      ["最近回答", "继续"],
    );
    assert.ok(!history.some((m) => m.content.includes("长长")));
  }));

const entry = (id: number, role: "user" | "assistant", content: string, summary = "") => ({
  id,
  message: { role, content },
  summary,
});
const alternates = (messages: readonly { role: string }[]) =>
  messages.every((m, i) => m.role === (i % 2 === 0 ? "user" : "assistant")) &&
  messages.at(-1)?.role === "user";

test("the model conversation alternates strictly, trims whole exchanges and folds the rest once", () => {
  assert.deepEqual(conversation([], "问题"), {
    messages: [{ role: "user", content: "问题" }],
    ids: [],
  });

  const whole = conversation(
    [entry(1, "user", "目标"), entry(2, "assistant", "回答一"), entry(3, "user", "没有回复的提问")],
    "重试",
  );
  assert.deepEqual(whole.messages, [
    { role: "user", content: "目标" },
    { role: "assistant", content: "回答一" },
    { role: "user", content: "没有回复的提问\n\n重试" },
  ]);
  assert.deepEqual(whole.ids, [1, 2, 3]);

  const stacked = conversation(
    [
      entry(1, "user", "第一次失败"),
      entry(2, "user", "第二次失败"),
      entry(3, "assistant", "回答"),
      entry(4, "assistant", "补充"),
    ],
    "继续",
  );
  assert.deepEqual(stacked.messages, [
    { role: "user", content: "第一次失败\n\n第二次失败" },
    { role: "assistant", content: "回答\n\n补充" },
    { role: "user", content: "继续" },
  ]);

  const entries = [
    entry(1, "user", "目标"),
    entry(2, "assistant", "甲".repeat(60), "define_metric metric_id=m1"),
    entry(3, "user", "乙".repeat(30)),
    entry(4, "assistant", "丙".repeat(30), "query\n\n（相关分析 run_id：r1）"),
    entry(5, "user", "近问"),
    entry(6, "assistant", "近答"),
    entry(7, "user", "悬空"),
  ];
  const folded = conversation(entries, "新问题", 60);
  assert.ok(alternates(folded.messages));
  assert.deepEqual(folded.messages, [
    {
      role: "user",
      content: [
        "<earlier_conversation>",
        "本会话较早的轮次已折叠，仅保留最初的问题与已验证的工具结果标识。",
        "最初的问题：目标",
        "已验证的工具结果：",
        "- define_metric metric_id=m1",
        "- query （相关分析 run_id：r1）",
        "</earlier_conversation>",
        "",
        "近问",
      ].join("\n"),
    },
    { role: "assistant", content: "近答" },
    { role: "user", content: "悬空\n\n新问题" },
  ]);
  assert.deepEqual(folded.ids, [1, 2, 4, 5, 6, 7]);

  for (let budget = 0; budget <= 200; budget += 5) {
    const result = conversation(entries, "新问题", budget);
    assert.ok(alternates(result.messages), `budget ${budget}`);
    assert.ok(result.messages.at(-1)!.content.endsWith("新问题"));
    assert.ok(result.messages[0]!.content.includes("目标"));
    assert.equal(result.messages.filter((m) => m.content.includes("earlier")).length <= 1, true);
  }
});

test("a turn that failed before any answer rejoins the next question instead of orphaning it", () =>
  withKernel(async ({ service, db }) => {
    const script = scripted([
      () => {
        throw new AgentProviderError("PROVIDER_HTTP_ERROR", "模型服务暂时不可用（HTTP 503）");
      },
      () => [say("第一次回答")],
      () => [say("第二次回答")],
    ]);
    const agent = agentFor(service, db, script.provider);
    const failed = await collect(agent.respond(admin, { message: "离职率怎么样" }));
    assert.deepEqual(
      failed.map((e) => (e.type === "error" ? e.code : e.type)),
      ["session", "PROVIDER_HTTP_ERROR", "done"],
    );
    const session_id = sessionOf(failed);
    await collect(agent.respond(admin, { message: "重试", session_id }));
    await collect(agent.respond(admin, { message: "继续", session_id }));
    assert.deepEqual(
      script.requests.map((r) => r.messages.slice(1)),
      [
        [{ role: "user", content: "离职率怎么样" }],
        [{ role: "user", content: "离职率怎么样\n\n重试" }],
        [
          { role: "user", content: "离职率怎么样\n\n重试" },
          { role: "assistant", content: "第一次回答" },
          { role: "user", content: "继续" },
        ],
      ],
    );
    const view = await agent.getSession(admin, session_id);
    assert.deepEqual(
      view!.turns.map((t) => t.role),
      ["user", "user", "assistant", "user", "assistant"],
    );
  }));

test("a turn cancelled between tool calls runs no further tool", () =>
  withKernel(async ({ service, db }) => {
    const controller = new AbortController();
    const surface = createKernelToolSurface(service);
    const executed: string[] = [];
    const cancelling: KernelToolSurface = {
      ...surface,
      modelToolsFor: (p) =>
        surface.modelToolsFor(p).map((tool) => ({
          ...tool,
          async execute(principal, input, signal) {
            executed.push(tool.name);
            const outcome = await tool.execute(principal, input, signal);
            controller.abort();
            return outcome;
          },
        })),
    };
    const script = scripted([() => [call("catalog", {}, "c1"), call("query", QUERY, "c2")]]);
    const events = await collect(
      agentFor(service, db, script.provider, { surface: cancelling }).respond(
        admin,
        { message: "两步" },
        controller.signal,
      ),
    );
    assert.deepEqual(executed, ["catalog"]);
    assert.deepEqual(
      events.map((e) => (e.type === "error" ? e.code : e.type)),
      ["session", "tool_status", "tool_status", "ABORTED", "done"],
    );
    assert.equal(db.prepare("SELECT id FROM kernel_run").all().length, 0);
  }));

test("published governance can redact durable comparisons even after cache GC", () =>
  withKernel(async ({ service, db, publish }) => {
    const script = scripted([
      () => [call("query", { ...QUERY, compare_to: "mom" })],
      () => [say("对照结果。")],
      () => [say("重新分析。")],
    ]);
    const agent = agentFor(service, db, script.provider);
    const events = await collect(agent.respond(admin, { message: "对照上月" }));
    const session_id = sessionOf(events);
    new KernelStore(db, () => new Date(Date.now() + 7 * 86400000)).purgeExpiredRuns();
    const card = (await agent.getSession(admin, session_id))?.turns[1]?.cards[0];
    assert.ok(card && !card.unavailable && card.payload.comparison);
    const catalog = structuredClone(CATALOG);
    catalog.sources.staff.k_anonymity = 10;
    await publish(VINTAGE_2, { catalog });
    assert.ok((await agent.getSession(admin, session_id))?.turns[1]?.redacted);
    await collect(agent.respond(admin, { session_id, message: "继续" }));
    assert.deepEqual(
      script.requests.at(-1)?.messages.map((m) => m.role),
      ["system", "user"],
    );
  }));
