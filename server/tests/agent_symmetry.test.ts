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
  AgentRequestError,
  createOpenAiCompatibleProvider,
  formatSseEvent,
  KernelAgentService,
  streamAgentResponse,
  type AgentModelProvider,
} from "../src/agent/index.ts";
import { HOST_NOTE, questionText } from "../src/agent/context.ts";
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
  agentFor,
  call,
  collect,
  conversationOf,
  converse,
  lastToolResult,
  ofType,
  REVOKE_RUN,
  runIdFrom,
  say,
  scripted,
  sessionOf,
  sse,
  sseResponse,
  untilAborted,
} from "./agent_fixture.ts";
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
const ORGS = [
  { label: "D1", prompt: "只看 D1" },
  { label: "D2", prompt: "只看 D2" },
];
const refusal = (code: string) => (error: unknown) =>
  error instanceof AgentRequestError && error.code === code;
const APP_ONLY = [
  "inspect_records",
  "export_csv",
  "rerun_card",
  "compare_baseline",
  "explain_card",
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
/** Only the provider adapter talks to a model, so only it loads the SDK that does. */
const MODEL_IMPORTS = new Set(["ai", "@ai-sdk/openai-compatible"]);
const TYPE_ONLY_IMPORTS = new Set([
  "../kernel/brief_board.ts",
  "../kernel/execution.ts",
  "../kernel/tools.ts",
  "../platform/principal.ts",
  "../config.ts",
  "../storage/sqlite.ts",
]);
const STATIC_IMPORT =
  /\b(?:import|export)\s+(type\s+)?(?:[\w*${}\s,]+?\s+from\s+)?["']([^"']+)["']/g;
const DYNAMIC_IMPORT = /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;

/** Agent modules may load only the wire protocols, zod and siblings; host modules only as types. */
function boundaryViolations(source: string, file = "runner.ts"): string[] {
  const violations: string[] = [];
  for (const [, typeOnly, specifier = ""] of source.matchAll(STATIC_IMPORT)) {
    const sibling = specifier.startsWith("./") && !specifier.includes("/", 2);
    const contract = specifier.startsWith("../protocol/");
    if (sibling || contract || RUNTIME_IMPORTS.has(specifier)) continue;
    if (file === "provider.ts" && MODEL_IMPORTS.has(specifier)) continue;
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
    'import { gateway } from "@ai-sdk/gateway";',
    'const { streamText } = await import("ai");',
  ];
  for (const sample of forbidden)
    for (const file of ["host_tools.ts", "provider.ts"])
      assert.notDeepEqual(boundaryViolations(sample, file), [], `must be flagged: ${sample}`);
  for (const sample of [
    'import { streamText } from "ai";',
    'import { createOpenAICompatible } from "@ai-sdk/openai-compatible";',
  ]) {
    assert.deepEqual(boundaryViolations(sample, "provider.ts"), [], sample);
    for (const file of ["host_tools.ts", "context.ts", "runner.ts"])
      assert.notDeepEqual(boundaryViolations(sample, file), [], `${file}: ${sample}`);
  }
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
  assert.deepEqual(files, [
    "context.ts",
    "crystallize.ts",
    "errors.ts",
    "followups.ts",
    "host_tools.ts",
    "http.ts",
    "index.ts",
    "live_turn.ts",
    "provider.ts",
    "runner.ts",
    "service.ts",
    "store.ts",
    "transcript.ts",
  ]);
  for (const file of files) {
    const source = await readFile(join(AGENT_DIR, file), "utf8");
    assert.deepEqual(boundaryViolations(source, file), [], file);
  }
});

// ---------------------------------------------------------------------------------------------
// Scripted model provider and helpers

/** The real membrane with each tool's executions counted. */
function instrumented(service: KernelService) {
  const calls = new Map<string, number>();
  const surface = createKernelToolSurface({ kernel: service });
  const wrap = (tool: KernelTool): KernelTool => ({
    ...tool,
    execute(...args) {
      calls.set(tool.name, (calls.get(tool.name) ?? 0) + 1);
      return tool.execute(...args);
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
  JSON.stringify(
    [
      "kernel_agent_session",
      "kernel_agent_turn",
      "kernel_agent_turn_run",
      "kernel_agent_proposal",
    ].map((table) => db.prepare(`SELECT * FROM ${table}`).all()),
  );

const PERSON_NAMES = Array.from({ length: 13 }, (_, i) =>
  personName(`E${String(i + 1).padStart(2, "0")}`),
);

// ---------------------------------------------------------------------------------------------
// Symmetry with the external MCP agent

test("the model endpoint receives exactly the MCP model tools, schemas and instructions", () =>
  withKernel(async ({ service, db, webDir }) => {
    const deps = { kernel: service, boards: new KernelBoardService({ db, kernel: service }) };
    const surface = createKernelToolSurface(deps);
    type WireTool = { function: { name: string; description: string; parameters: unknown } };
    const sent: { messages: unknown[]; tools: WireTool[] }[] = [];
    const provider = createOpenAiCompatibleProvider({
      baseUrl: "https://llm.example.test/v1",
      apiKey: "test-key",
      model: "test-model",
      fetch: (async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)));
        return sseResponse(
          sse({ choices: [{ delta: { content: "你好" }, finish_reason: "stop" }] }),
        );
      }) as typeof fetch,
    });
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

      await converse(agent, p, { message: "你好" });
      const request = sent.at(-1)!;
      assert.deepEqual(request.messages[0], {
        role: "system",
        content: `${surface.instructions}\n${HOST_NOTE}`,
      });
      const agentTools = new Map(request.tools.map((t) => [t.function.name, t.function]));
      assert.deepEqual(
        [...agentTools.keys()],
        [...mcpModelTools.map((t) => t.name), "ask_user"],
        "the host adds one tool, which reaches no kernel data",
      );
      for (const name of APP_ONLY) assert.equal(agentTools.has(name), false, name);
      assert.equal(agentTools.has("certify_metric"), p.role === "admin");
      assert.ok(agentTools.has("board"));
      for (const tool of mcpModelTools) {
        const { $schema: _, ...schema } = tool.inputSchema;
        assert.equal(
          JSON.stringify(agentTools.get(tool.name)?.parameters),
          JSON.stringify(schema),
          tool.name,
        );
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
    const events = await converse(agent, analystA, { message: question });
    assert.equal(ofType(events, "error").length, 0, JSON.stringify(events));
    assert.deepEqual(
      events.map((e) => (e.type === "tool_status" ? `${e.tool}:${e.status}` : e.type)),
      [
        "turn_state",
        "text_delta",
        "narration",
        "catalog:running",
        "catalog:succeeded",
        "narration",
        "query:running",
        "query:succeeded",
        "card_ref",
        "text_delta",
        "turn_state",
        "snapshot",
        "done",
      ],
    );
    assert.deepEqual(
      ofType(events, "card_ref").map((c) => [c.run_id, c.row_count]),
      [[runId, 1]],
    );
    assert.deepEqual(events.at(-1), { type: "done", session_id: sessionOf(events) });
    assert.equal(requests.length, 3);
    assert.match(lastToolResult(requests[1]!), /publication_version/);
    assert.deepEqual(conversationOf(requests[0]!), [{ role: "user", content: question }]);

    const sessionId = sessionOf(events);
    assert.deepEqual(
      agent.listSessions(analystA).map((s) => [s.id, s.title]),
      [[sessionId, question]],
    );
    assert.deepEqual(agent.listSessions(viewerB), []);
    const reopened = await agent.getSession(analystA, sessionId);
    assert.deepEqual(
      reopened!.turns.map((t) => [t.role, t.content, t.cards?.map((c) => c.run_id)]),
      [
        ["user", question, undefined],
        ["assistant", "Org A 10 月在职 6 人。", [runId]],
      ],
    );
    assert.deepEqual(
      reopened!.turns[1]!.trace!.map((step) =>
        step.kind === "tool" ? [step.tool, step.status] : [step.kind, step.text],
      ),
      [
        ["narration", "先查看工作区。"],
        ["catalog", "succeeded"],
        ["query", "succeeded"],
      ],
    );

    // The next turn carries the conversation on: calls and results as the model had them.
    const followUp = scripted([() => [say("好的。")]]);
    const next = await converse(agentFor(service, db, followUp.provider), analystA, {
      session_id: sessionId,
      message: "按部门呢？",
    });
    assert.equal(ofType(next, "error").length, 0, JSON.stringify(next));
    assert.equal(followUp.requests.length, 1);
    assert.deepEqual(
      conversationOf(followUp.requests[0]!).map((m) => m.role),
      ["user", "assistant", "tool", "assistant", "tool", "assistant", "user"],
    );
    assert.deepEqual(
      followUp.requests[0]!.messages.slice(0, requests[2]!.messages.length),
      requests[2]!.messages,
    );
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
    const events = await converse(agentFor(service, db, provider, { surface }), detailD11, {
      message: "列出 D11 每个人的姓名",
    });
    assert.equal(ofType(events, "error").length, 0, JSON.stringify(events));
    assert.equal(requests.length, 3);
    const refusalResults = requests[2]!.messages
      .filter((m) => m.role === "tool")
      .slice(2)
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

test("card payloads reach neither the model, the event stream nor the conversation log", () =>
  withKernel(async ({ service, db }) => {
    const MARKER = "payload-only-7f3c";
    const { provider, requests } = scripted([
      () => [call("query", QUERY)],
      (request) => {
        assert.equal(lastToolResult(request).includes(MARKER), false);
        return [say("卡片已展示。")];
      },
    ]);
    const surface = createKernelToolSurface({ kernel: service });
    const marking: KernelToolSurface = {
      ...surface,
      modelToolsFor: (p) =>
        surface.modelToolsFor(p).map((tool) => ({
          ...tool,
          async execute(...args) {
            const outcome = await tool.execute(...args);
            db.prepare(
              "UPDATE kernel_run SET payload_json = json_set(payload_json, '$.narrative.marker', ?)",
            ).run(MARKER);
            return outcome;
          },
        })),
    };
    const events = await converse(agentFor(service, db, provider, { surface: marking }), admin, {
      message: "展示在职人数",
    });
    assert.equal(ofType(events, "error").length, 0, JSON.stringify(events));
    assert.equal(requests.length, 2);
    assert.ok(JSON.parse(lastToolResult(requests[1]!)).card_presented);
    const [card] = ofType(events, "card_ref");
    for (const text of [JSON.stringify(events), JSON.stringify(requests), persisted(db)])
      assert.equal(text.includes(MARKER), false);
    assert.match(persisted(db), new RegExp(card!.run_id));
    const live = await service.cards.agentContext(admin);
    const { payload } = await live.resolveCard(card!.run_id);
    assert.match(JSON.stringify(payload), new RegExp(MARKER), "the browser opens it by its id");
  }));

test("a session belongs to its user, and opens only to who covers all it holds", () =>
  withKernel(async ({ service, db }) => {
    const { provider, requests } = scripted([
      () => [call("query", QUERY)],
      () => [say("Org A 10 月在职 6 人。")],
    ]);
    const agent = agentFor(service, db, provider);
    const session_id = sessionOf(await converse(agent, analystA, { message: "Org A 在职人数" }));
    assert.equal((await agent.getSession(analystA, session_id))!.turns[1]!.cards!.length, 1);

    const movedToB: Principal = {
      ...analystA,
      orgScope: { kind: "scoped", organizations: ["Org B"] },
    };
    const { turns, locked } = (await agent.getSession(movedToB, session_id))!;
    assert.deepEqual([turns, locked], [[], true]);
    await assert.rejects(
      agent.start(movedToB, { session_id, message: "对比一下现在呢？" }),
      refusal("FORBIDDEN"),
    );
    assert.equal(requests.length, 2, "nothing of it reaches a model under other permissions");

    assert.equal(await agent.getSession(viewerB, session_id), undefined);
    assert.equal(await agent.deleteSession(viewerB, session_id), false);
    await assert.rejects(
      agent.start(viewerB, { session_id, message: "继续" }),
      refusal("NOT_FOUND"),
    );
    assert.equal(await agent.deleteSession(analystA, session_id), true);
    assert.equal(await agent.getSession(analystA, session_id), undefined);
    assert.equal(persisted(db), "[[],[],[],[]]");
  }));

test("a session continued under a wider grant asks for that grant from then on", () =>
  withKernel(async ({ service, db }) => {
    const { provider } = scripted([
      () => [say("Org A 结论")],
      () => [say("全公司结论")],
      () => {
        throw new AgentProviderError("PROVIDER_HTTP_ERROR", "upstream down");
      },
    ]);
    const agent = agentFor(service, db, provider);
    const allOrgs: Principal = { ...analystA, orgScope: { kind: "all" } };
    const lockedFor = async (p: Principal, id: string) =>
      (await agent.getSession(p, id))!.locked === true;
    const session_id = sessionOf(await converse(agent, analystA, { message: "看 Org A" }));
    assert.equal(await lockedFor(allOrgs, session_id), false);
    assert.equal(await lockedFor(analystA, session_id), false, "reading widens nothing");
    await converse(agent, allOrgs, { session_id, message: "看全公司" });
    assert.equal(await lockedFor(allOrgs, session_id), false);
    assert.equal(await lockedFor(analystA, session_id), true);

    // A question alone is as much its session's as an answer is.
    const orphan = sessionOf(await converse(agent, allOrgs, { message: "未完成的全公司问题" }));
    assert.equal(await lockedFor(analystA, orphan), true);

    // An older turn that recorded a viewer of its own still answers for it.
    const legacy = sessionOf(
      await converse(agentFor(service, db, scripted([() => [say("旧")]]).provider), analystA, {
        message: "旧会话",
      }),
    );
    for (const viewer of [
      JSON.stringify((await service.cards.agentContext(allOrgs)).viewer),
      "null",
    ]) {
      db.prepare("UPDATE kernel_agent_turn SET viewer_json = ? WHERE session_id = ?").run(
        viewer,
        legacy,
      );
      assert.equal(await lockedFor(analystA, legacy), true);
    }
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
    const events = await converse(agent, admin, { message, handoff: { run_id: handoff.run_id } });
    assert.deepEqual(conversationOf(requests[0]!), [
      { role: "user", content: `${message}\n\n${agentHandoffPrompt(handoff)}` },
    ]);
    const reopened = await agent.getSession(admin, sessionOf(events));
    assert.deepEqual(
      reopened!.turns.map((t) => [t.role, t.content, t.cards?.map((c) => c.run_id)]),
      [
        ["user", message, undefined],
        ["assistant", "请确认按哪个维度拆分。", []],
      ],
    );

    // A handoff names a run and nothing else: its scope is the run's own view.
    for (const forged of [
      {
        run_id: handoff.run_id,
        org_scope: [{ kind: "scoped", organizations: ["Unknown"] }],
      },
      { ...handoff, rows: [{ name: "Person 01" }] },
    ])
      await assert.rejects(
        agent.start(admin, { message, handoff: forged }),
        refusal("VALIDATION_ERROR"),
      );
    assert.equal(requests.length, 1);
  }));

test("turns stop at the step limit, surface model failures and steer malformed tool input", () =>
  withKernel(async ({ service, db }) => {
    const looping = scripted([() => [call("catalog", {})], () => [call("catalog", {})]]);
    const limited = await converse(
      agentFor(service, db, looping.provider, { maxSteps: 2 }),
      admin,
      { message: "循环" },
    );
    assert.deepEqual(
      ofType(limited, "error").map((e) => e.code),
      ["STEP_LIMIT"],
    );
    const [opening, closing] = looping.requests;
    assert.equal(looping.requests.length, 2);
    assert.equal(opening!.toolChoice, "auto");
    assert.equal(closing!.toolChoice, "none", "the last step may only answer");
    assert.equal(
      JSON.stringify(closing!.tools),
      JSON.stringify(opening!.tools),
      "and keeps the prompt prefix it has been cached under",
    );
    assert.equal(closing!.messages.at(-1)?.role, "user");
    assert.match(closing!.messages.at(-1)!.content, /步数上限.*不要再调用工具/);
    const stored = db
      .prepare(
        "SELECT messages_json FROM kernel_agent_turn WHERE role = 'assistant' ORDER BY id DESC LIMIT 1",
      )
      .get() as { messages_json: string | null };
    assert.doesNotMatch(stored.messages_json ?? "", /步数上限/);
    assert.equal(limited.at(-1)?.type, "done");

    const malformed = scripted([() => [call("query", "{not json")], () => [say("参数有误。")]]);
    const steered = await converse(agentFor(service, db, malformed.provider), admin, {
      message: "分析",
    });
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
        throw new AgentProviderError("PROVIDER_HTTP_ERROR", "AI 服务暂时不可用，请稍后重试");
      },
    ]);
    const agent = agentFor(service, db, failing.provider);
    const failed = await converse(agent, admin, { message: "出错" });
    assert.deepEqual(
      ofType(failed, "error").map((e) => e.code),
      ["PROVIDER_HTTP_ERROR"],
    );
    const kept = await agent.getSession(admin, sessionOf(failed));
    assert.deepEqual(
      kept!.turns.map((t) => [t.role, t.content]),
      [
        ["user", "出错"],
        ["assistant", "部分回答"],
      ],
    );

    await assert.rejects(
      agentFor(service, db, scripted([]).provider).start(admin, {}),
      refusal("VALIDATION_ERROR"),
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
    { type: "text_delta", delta: "好" },
    { type: "done", session_id: "s1" },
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

test("cancelling stops a blocked turn, keeps its partial reply and frees the session", () =>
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
        const reaches = async (turnId: number, seen: (event: AgentEvent) => boolean) => {
          for await (const event of agent.follow(analystA, turnId)) if (seen(event)) return;
        };
        const { session_id, turn_id } = await agent.start(analystA, { message: "在职人数" });
        await reaches(turn_id, (e) =>
          stall.startsWith("模型") ? e.type === "text_delta" : e.type === "tool_status",
        );
        // Let the turn reach the step it blocks on before its user stops it.
        await new Promise((resolve) => setImmediate(resolve));
        await agent.cancel(analystA, turn_id);

        const turns = (await agent.getSession(analystA, session_id))!.turns;
        assert.deepEqual(
          turns.map((turn) => [turn.role, turn.content]),
          [
            ["user", "在职人数"],
            ["assistant", stall.startsWith("模型") ? "部分回复" : ""],
          ],
          stall,
        );
        assert.equal(turns[1]!.status, "cancelled", stall);
        const again = await agent.start(analystA, { message: "继续", session_id });
        await reaches(again.turn_id, (e) => e.type === "text_delta");
        await agent.cancel(analystA, again.turn_id);
        held();
        await blocking;
      }
      assert.deepEqual(
        db
          .prepare(
            "SELECT DISTINCT action, error_code, source FROM kernel_audit_log ORDER BY action",
          )
          .all()
          .map((row) => Object.values(row as Record<string, unknown>)),
        [
          ["query", "ABORTED", null],
          ["tool.catalog", null, "host_grounding"],
        ],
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
    contextWindow: 128_000,
    maxSteps: 10,
    concurrency: { user: 2, total: 8 },
  });
  const tuned = readConfig({
    ...env,
    PA_AGENT_MAX_STEPS: "4",
    PA_AGENT_CONTEXT_WINDOW: "32000",
    PA_AGENT_USER_CONCURRENCY: "1",
    PA_AGENT_CONCURRENCY: "3",
  }).agent;
  assert.deepEqual(
    [tuned?.maxSteps, tuned?.contextWindow, tuned?.concurrency],
    [4, 32_000, { user: 1, total: 3 }],
  );
  for (const window of ["7999", "8000.5", "128k"])
    assert.throws(() => readConfig({ ...env, PA_AGENT_CONTEXT_WINDOW: window }), window);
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

test("a run the answer never shows stays hidden but still governs its session", () =>
  withKernel(async ({ service, db }) => {
    const { provider } = scripted([
      () => [call("query", { ...QUERY, compare_to: "mom", present: false })],
      () => [call("ask_user", { question: "看哪个组织？", options: ORGS })],
    ]);
    const agent = agentFor(service, db, provider);
    const events = await converse(agent, admin, { message: "静默对比" });
    assert.deepEqual(ofType(events, "card_ref"), []);
    const { id } = db.prepare("SELECT id FROM kernel_run_comparison").get() as { id: string };
    const session = sessionOf(events);
    assert.deepEqual((await agent.getSession(admin, session))?.turns.at(-1)?.cards, []);
    db.prepare("UPDATE kernel_run SET expires_at='2000-01-01T00:00:00.000Z'").run();
    new KernelStore(db).purgeExpiredRuns();
    assert.deepEqual(
      db
        .prepare("SELECT comparison_id FROM kernel_agent_turn_run ORDER BY comparison_id IS NULL")
        .all()
        .map((row) => (row as { comparison_id: string | null }).comparison_id),
      [id, null],
    );
    assert.equal(db.prepare("SELECT id FROM kernel_run").all().length, 2);
    assert.equal((await agent.getSession(admin, session))?.locked, undefined);
    db.prepare(
      `${REVOKE_RUN.replace("id=?", "id=")}(SELECT reference_run_id FROM kernel_run_comparison WHERE id=?)`,
    ).run(id);
    assert.equal((await agent.getSession(admin, session))?.locked, true);
  }));

test("cards a turn references outlive run GC and vintage changes while session locks and live grants remain authoritative", () =>
  withKernel(async ({ service, db, publish }) => {
    let answer = () => {};
    const asked = new Promise<void>((resolve) => (answer = resolve));
    const script = scripted([
      () => [say("先核对。"), call("query", QUERY)],
      async function* () {
        await asked;
        yield say("已完成。");
      },
    ]);
    const agent = agentFor(service, db, script.provider);
    const { session_id, turn_id } = await agent.start(analystA, { message: "查询人数" });
    await assert.rejects(
      agent.start(analystA, { session_id, message: "并发请求" }),
      refusal("SESSION_BUSY"),
    );
    answer();
    const events = await collect(agent.follow(analystA, turn_id));
    assert.deepEqual(
      ofType(events, "snapshot").map((e) => e.turn.content),
      ["已完成。"],
    );
    const { run_id } = ofType(events, "card_ref")[0]!;
    for (const handoff of [{ run_id, title: "伪造" }, { run_id: "missing" }])
      await assert.rejects(agent.start(analystA, { message: "继续", session_id, handoff }));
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
    assert.equal(session.turns[1]?.cards?.[0]?.run_id, run_id);
    const opened = await (await service.cards.agentContext(analystA)).resolveCard(run_id);
    assert.deepEqual([opened.stale, opened.payload.run_id], [true, run_id]);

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
    const handed = await converse(agentFor(service, db, followUp.provider), analystA, {
      message: "继续分析",
      session_id,
      handoff: { run_id },
    });
    assert.deepEqual(ofType(handed, "error"), []);
    // A stale card locks nothing: the turn that produced it stays in the model's history.
    const context = JSON.stringify(followUp.requests[0]!.messages);
    assert.match(context, new RegExp(run_id));
    assert.match(context, /已完成。/);
    const continued = await agent.getSession(analystA, session_id);
    assert.equal(continued?.turns.length, 4);
    const revoked = await agent.getSession({ ...analystA, orgScope: viewerB.orgScope }, session_id);
    assert.ok(revoked?.locked);
  }));

test("0015 turns in-place comparisons and agent card snapshots into immutable runs a reopened session still serves", () =>
  withKernel(async ({ service, db, dir }) => {
    const { provider } = scripted([
      () => [call("query", { ...QUERY, compare_to: "mom" })],
      () => [say("完成")],
    ]);
    const events = await converse(agentFor(service, db, provider), admin, { message: "环比" });
    const session_id = sessionOf(events);
    const cardId = ofType(events, "card_ref")[0]!.run_id;
    const card = await service.cards.getCrystalPayload(admin, cardId);
    const referenceId = card.comparison!.reference_run_id!;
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
        filter: (path) => !/\/00(1[5-9]|[2-9]\d)_/.test(path),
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
      for (const row of rows("SELECT * FROM kernel_agent_session"))
        insert("kernel_agent_session", row);
      for (const row of rows(
        "SELECT id, session_id, role, content, viewer_json, '[]' AS context_turn_ids_json, tool_summary, created_at FROM kernel_agent_turn",
      ))
        insert("kernel_agent_turn", {
          ...row,
          run_ids_json: JSON.stringify(row.role === "assistant" ? [cardId] : []),
        });
      const turn = rows("SELECT id FROM kernel_agent_turn WHERE role = 'assistant'")[0]!.id;
      // Before 0015 a comparison was written into the run it belonged to, under the run's own id.
      const { content_key: _, format_version: __, recipe_json: ___, ...run } = base;
      const compared: typeof base = {
        ...run,
        mode: "compose",
        id: cardId,
        payload_json: JSON.stringify(card),
      };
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

      assert.deepEqual(await migrateDatabase(legacy), [15, 16, 17, 18, 19, 20, 21, 22]);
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
      assert.deepEqual(
        reopened?.turns.at(-1)?.cards?.map((c) => c.run_id),
        [cardId],
      );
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

test("提问中提及的对象按目录写出名称，业务术语也不例外，目录里没有的不提", () => {
  const directory = {
    metrics: [{ id: "headcount", title: "在职人数" }],
    terms: [{ id: "term_1", name: "编制" }],
  };
  const mentions = [
    { kind: "metric", id: "headcount" },
    { kind: "term", id: "term_1" },
    { kind: "term", id: "term_2" },
  ] as const;
  assert.equal(
    questionText("问题", directory, { mentions }, [], undefined),
    "问题\n\n用户在提问中提及：指标「在职人数」（metric_id=headcount）、业务术语「编制」（term_id=term_1）",
  );
  assert.equal(questionText("问题", directory, { board_id: "b1" }, [], undefined), "问题");
});

test("a turn cancelled between tool calls runs no further tool", () =>
  withKernel(async ({ service, db }) => {
    let stop = async () => {};
    const surface = createKernelToolSurface({ kernel: service });
    const executed: string[] = [];
    const cancelling: KernelToolSurface = {
      ...surface,
      modelToolsFor: (p) =>
        surface.modelToolsFor(p).map((tool) => ({
          ...tool,
          async execute(principal, input, envelope) {
            const outcome = await tool.execute(principal, input, envelope);
            if (envelope?.source) return outcome;
            executed.push(tool.name);
            void stop();
            return outcome;
          },
        })),
    };
    const script = scripted([() => [call("catalog", {}, "c1"), call("query", QUERY, "c2")]]);
    const agent = agentFor(service, db, script.provider, { surface: cancelling });
    const { turn_id } = await agent.start(admin, { message: "两步" });
    stop = async () => void (await agent.cancel(admin, turn_id));
    const events = await collect(agent.follow(admin, turn_id));
    assert.deepEqual(executed, ["catalog"]);
    assert.deepEqual(
      ofType(events, "error").map((e) => e.code),
      ["ABORTED"],
    );
    assert.equal(db.prepare("SELECT id FROM kernel_run").all().length, 0);
  }));

test("published governance locks a session whose user kept every grant, even after cache GC", () =>
  withKernel(async ({ service, db, publish }) => {
    const script = scripted([
      () => [call("query", { ...QUERY, compare_to: "mom" })],
      () => [say("对照结果。")],
    ]);
    const agent = agentFor(service, db, script.provider);
    const events = await converse(agent, admin, { message: "对照上月" });
    const session_id = sessionOf(events);
    new KernelStore(db, () => new Date(Date.now() + 7 * 86400000)).purgeExpiredRuns();
    assert.equal((await agent.getSession(admin, session_id))?.turns[1]?.cards?.length, 1);
    const catalog = structuredClone(CATALOG);
    catalog.sources.staff.k_anonymity = 10;
    await publish(VINTAGE_2, { catalog });
    assert.ok((await agent.getSession(admin, session_id))?.locked);
    await assert.rejects(agent.start(admin, { session_id, message: "继续" }), refusal("FORBIDDEN"));
  }));
