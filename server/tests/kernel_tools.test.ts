import { strict as assert } from "node:assert";
import { test } from "bun:test";
import {
  alignComparison,
  projectResultTable,
  BaselineComparisonSchema,
  MetricDefinitionDocSchema,
  metricSqlText,
  columnDefinition,
  CrystalBoxPayloadSchema,
  CsvExportResultSchema,
  HybridUnitSchema,
  type CrystalBoxPayload,
  type KernelRow,
} from "@pa/kernel";
import type { Principal } from "../src/platform/principal.ts";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { crystalCsv, csvFilename } from "../src/kernel/card_actions.ts";
import { KernelRequestError } from "../src/kernel/errors.ts";
import { serveKernelMcp, signWidgetToken } from "../src/kernel/mcp.ts";
import type { KernelService } from "../src/kernel/service.ts";
import type { CardResult } from "../src/kernel/inputs.ts";
import { createKernelToolSurface, KERNEL_AGENT_INSTRUCTIONS } from "../src/kernel/tools.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import {
  defineAndQuery,
  filteredHeadcount,
  PACK_IDS,
  PRINCIPALS,
  withKernel,
} from "./kernel_fixture.ts";

const { admin, analystA } = PRINCIPALS;
const APP_ONLY = [
  "compare_baseline",
  "explain_card",
  "export_csv",
  "list_dimension_values",
  "metric_recipe",
  "rerun_card",
];

function card(result: CardResult): CrystalBoxPayload {
  assert.ok(result.ok, JSON.stringify(!result.ok && result.diagnostics));
  return result.payload;
}
const plain = (rows: KernelRow[]) =>
  rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, c]) => [k, c.value])));

async function rejectsWith(promise: Promise<unknown>, status: number, code: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof KernelRequestError, String(error));
    assert.equal(error.code, code, error.message);
    assert.equal(error.status, status);
    return true;
  });
}

const audits = (db: SqliteDatabase, action: string) =>
  (
    db
      .prepare(
        "SELECT outcome, error_code, run_id FROM kernel_audit_log WHERE action = ? ORDER BY id",
      )
      .all(action) as Record<string, unknown>[]
  ).map((r) => [r.outcome, r.error_code, r.run_id]);

const certified = (service: KernelService, p: Principal, clock: unknown = "2026-10") =>
  service.queries.runAlgebraicQuery(p, { metrics: ["headcount_by_org"], clock });

const levelDraft = {
  title: "职级在职人数",
  params: [{ name: "level", type: "string", title: "职级", default: "P5" }],
  steps: [
    { id: "base", op: "scan", source: "staff", time: "at(clock)" },
    { id: "level", op: "filter", from: "base", where: "job_level = param(level)" },
    {
      id: "agg",
      op: "aggregate",
      from: "level",
      by: ["org_name"],
      measures: { headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" } },
    },
  ],
};

const byDepartment = {
  title: "部门在职人数",
  steps: [
    { id: "base", op: "scan", source: "staff", time: "at(clock)" },
    {
      id: "by_dept",
      op: "aggregate",
      from: "base",
      by: ["department_id"],
      measures: { headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" } },
    },
  ],
};

// Org A keeps 3 people in D11; Org B keeps only E12 in D21, below k-anonymity 3.
const forkD11D21 = (service: KernelService, p: Principal) =>
  defineAndQuery(
    service,
    p,
    filteredHeadcount(
      "sub_depts",
      "department_id = 'D11' OR department_id = 'D21'",
      "D11 与 D21 在职人数",
      "仅 D11 与 D21",
    ),
    "2026-10",
  );

test("the tool surface keeps app-only card tools out of every model-visible list", () =>
  withKernel(async ({ service }) => {
    const surface = createKernelToolSurface({ kernel: service });
    const names = (tools: readonly { name: string }[]) => tools.map((t) => t.name).toSorted();
    const allTools = [...surface.modelToolsFor(admin), ...surface.appTools];
    assert.deepEqual(names(surface.modelToolsFor(analystA)), [
      "catalog",
      "define_metric",
      "explain",
      "lookup",
      "query",
      "save_view",
    ]);
    assert.deepEqual(names(surface.modelToolsFor(admin)), [
      "catalog",
      "certify_metric",
      "define_metric",
      "explain",
      "lookup",
      "query",
      "save_view",
    ]);
    assert.deepEqual(names(surface.appTools), APP_ONLY);
    assert.equal(allTools.length, 13);
    assert.equal(
      allTools.some((t) => t.name === "inspect_records"),
      false,
    );
    assert.ok(surface.modelToolsFor(admin).every((t) => t.visibility === "model"));
    assert.ok(surface.appTools.every((t) => t.visibility === "app"));
    assert.equal(surface.instructions, KERNEL_AGENT_INSTRUCTIONS);
    for (const rule of [
      "绝不编数",
      "disposition=retry_with_fix",
      "disposition=stop_and_explain",
      "禁止调用工具或主动展示已授权组织数据“作为参考”",
      "present: {records:true}",
      "按 `record_actions` 区分",
    ])
      assert.ok(KERNEL_AGENT_INSTRUCTIONS.includes(rule), rule);

    const tool = (name: string) => allTools.find((t) => t.name === name)!;
    const missing = await tool("query").execute(admin, { from: "missing" });
    assert.ok(!missing.ok);
    assert.deepEqual(Object.keys(missing.error).toSorted(), [
      "code",
      "disposition",
      "message",
      "next_action",
    ]);
    assert.equal(missing.error.code, "NOT_FOUND");
    const blocked = await tool("define_metric").execute(analystA, {
      ...byDepartment,
      steps: [byDepartment.steps[0], { ...byDepartment.steps[1], by: ["perf_rating"] }],
    });
    assert.ok(!blocked.ok && blocked.error.disposition === "stop_and_explain");
  }));

test("a tool's effects classify each of its calls and give MCP its annotations", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ kernel: service, db });
    const surface = createKernelToolSurface({ kernel: service, boards });
    const tools = [...surface.modelToolsFor(admin), ...surface.appTools];
    const read = ["read"];
    assert.deepEqual(Object.fromEntries(tools.map((t) => [t.name, t.effects])), {
      catalog: read,
      lookup: read,
      query: read,
      define_metric: ["read", "mutate"],
      certify_metric: ["read", "mutate"],
      save_view: ["read", "mutate", "destructive"],
      board: ["read", "mutate", "destructive"],
      rerun_card: read,
      compare_baseline: read,
      metric_recipe: read,
      explain: read,
      explain_card: read,
      list_dimension_values: read,
      export_csv: read,
    });
    for (const { name, effects, annotations, classifyEffect } of tools) {
      const readOnly = !effects.includes("mutate");
      assert.deepEqual(
        annotations,
        {
          readOnlyHint: readOnly,
          idempotentHint: readOnly,
          destructiveHint: effects.includes("destructive"),
          openWorldHint: false,
        },
        name,
      );
      // An input no schema admits counts as the gravest thing the tool can do.
      assert.equal(classifyEffect(null), effects.at(-1), name);
    }
    const classify = (name: string, input: unknown) =>
      tools.find((t) => t.name === name)!.classifyEffect(input);
    assert.equal(classify("save_view", { run_id: "r" }), "mutate");
    assert.equal(classify("save_view", { action: "archive", view_id: "v" }), "destructive");
    assert.equal(classify("board", { action: "create", title: "看板" }), "mutate");
    assert.equal(classify("board", { action: "freeze_report", board_id: "b" }), "mutate");
    assert.equal(classify("board", { action: "archive", board_id: "b" }), "destructive");
    assert.equal(classify("board", { action: "add_tile", board_id: "b" }), "destructive");
    // A dry run reads what a write would do and leaves everything as it was.
    assert.equal(classify("save_view", { run_id: "r", dry_run: true }), "read");
  }));

test("rerunCard edits params and expands a point into a range under live governance", () =>
  withKernel(async ({ service, db }) => {
    const draft = card(await defineAndQuery(service, admin, levelDraft, "2026-10"));
    assert.deepEqual(plain(draft.rows), [
      { org_name: "Org A", headcount: 4 },
      { org_name: "Org B", headcount: 3 },
    ]);
    const p6 = card(
      await service.queries.rerunCard(admin, { run_id: draft.run_id, params: { level: "P6" } }),
    );
    assert.notEqual(p6.run_id, draft.run_id);
    assert.equal(p6.trust_badge, "draft");
    assert.equal(columnDefinition(p6, "headcount")?.bound_args.level?.value, "P6");
    assert.deepEqual(p6.clock, { kind: "point", at: "2026-10" });
    assert.deepEqual(
      p6.rows.map((r) => [r.org_name?.value, r.headcount?.suppressed ?? r.headcount?.value]),
      [
        ["Org A", true],
        ["Org B", true],
      ],
    );
    assert.equal(CrystalBoxPayloadSchema.parse(p6).run_id, p6.run_id);
    assert.deepEqual(
      await service.cards.getCrystalPayload(admin, p6.run_id),
      JSON.parse(JSON.stringify(p6)),
    );

    const point = card(await certified(service, admin));
    const trend = card(
      await service.queries.rerunCard(admin, {
        run_id: point.run_id,
        clock: '{"kind":"range","from":"2026-09","to":"2026-11","grain":"month"}',
      }),
    );
    assert.equal(trend.trust_badge, "certified");
    assert.deepEqual(trend.meta.clock_points, ["2026-09", "2026-10", "2026-11"]);
    assert.equal(trend.rows.length, 6);
    assert.ok(trend.columns.some((c) => c.role === "clock"));
    const back = card(
      await service.queries.rerunCard(admin, { run_id: trend.run_id, clock: "2026-11" }),
    );
    assert.deepEqual(back.meta.clock_points, ["2026-11"]);

    const badClock = await service.queries.rerunCard(admin, {
      run_id: point.run_id,
      clock: { kind: "range", from: "2026-09" },
    });
    assert.ok(!badClock.ok && badClock.diagnostics[0]?.code === "CLOCK_INVALID");
    const badParam = await service.queries.rerunCard(admin, {
      run_id: point.run_id,
      params: { level: "P6" },
    });
    assert.ok(!badParam.ok && badParam.diagnostics[0]?.code === "REFERENCE_UNKNOWN");
    const badType = await service.queries.rerunCard(admin, {
      run_id: draft.run_id,
      params: { level: 6 },
    });
    assert.ok(!badType.ok && badType.diagnostics[0]?.code === "PARAM_INVALID");

    await rejectsWith(
      service.queries.rerunCard(analystA, { run_id: draft.run_id }),
      404,
      "NOT_FOUND",
    );
    assert.deepEqual(
      audits(db, "card_rerun").map(([outcome, code]) => [outcome, code]),
      [
        ["ok", null],
        ["ok", null],
        ["ok", null],
        ["error", "CLOCK_INVALID"],
        ["error", "REFERENCE_UNKNOWN"],
        ["error", "PARAM_INVALID"],
        ["error", "NOT_FOUND"],
      ],
    );
  }));

test("rerunCard re-applies the caller's live scope and access packs instead of the recorded ones", () =>
  withKernel(async ({ service }) => {
    const scoped = card(await certified(service, analystA));
    assert.deepEqual(plain(scoped.rows), [{ org_name: "Org A", headcount: 6 }]);
    const narrowed: Principal = {
      ...analystA,
      orgScope: { kind: "scoped", department_ids: ["D11"] },
    };
    const rerun = card(
      await service.queries.rerunCard(narrowed, { run_id: scoped.run_id, clock: "2026-11" }),
    );
    assert.deepEqual(plain(rerun.rows), [{ org_name: "Org A", headcount: 3 }]);

    const perf = card(
      await defineAndQuery(
        service,
        admin,
        {
          title: "绩效分布",
          steps: [
            byDepartment.steps[0],
            {
              id: "by_perf",
              op: "aggregate",
              from: "base",
              by: ["perf_rating"],
              measures: { headcount: { op: "count_distinct", column: "employee_id" } },
            },
          ],
        },
        "2026-10",
      ),
    );
    const demoted: Principal = {
      ...admin,
      role: "user",
      orgScope: { kind: "all" },
      packIds: [PACK_IDS.standard],
    };
    const denied = await service.queries.rerunCard(demoted, {
      run_id: perf.run_id,
      clock: "2026-11",
    });
    assert.ok(!denied.ok);
    assert.ok(denied.diagnostics.some((d) => d.code === "ACCESS_UNAUTHORIZED"));
  }));

test("compareBaseline re-runs the certified parent and never derives a delta from a suppressed cell", () =>
  withKernel(async ({ service, db }) => {
    const derived = card(await forkD11D21(service, admin));
    assert.equal(derived.trust_badge, "derived");
    assert.deepEqual(
      derived.rows.map((r) => [r.org_name?.value, r.headcount?.suppressed ?? r.headcount?.value]),
      [
        ["Org A", 3],
        ["Org B", true],
      ],
    );
    const comparison = BaselineComparisonSchema.parse(
      await service.queries.compareBaseline(admin, { run_id: derived.run_id }),
    );
    assert.equal(comparison.derived_run_id, derived.run_id);
    assert.equal(comparison.comparison.kind, "baseline");
    assert.equal(comparison.comparison.reference_run_id, comparison.baseline_run_id);
    assert.equal(comparison.comparison.reference_label, "官方指标「在职人数（按组织）」");
    assert.equal(comparison.comparison.current_label, "当前结果");
    assert.notEqual(comparison.baseline_run_id, derived.run_id);
    assert.deepEqual(comparison.parent, {
      id: "headcount_by_org",
      version: "1",
      title: "在职人数（按组织）",
    });
    assert.equal(comparison.baseline.trust_badge, "certified");
    assert.deepEqual(comparison.baseline.clock, { kind: "point", at: "2026-10" });
    assert.deepEqual(plain(comparison.baseline.rows), [
      { org_name: "Org A", headcount: 6 },
      { org_name: "Org B", headcount: 4 },
    ]);
    assert.deepEqual(comparison.comparison.deltas, [
      {
        key_values: { org_name: "Org A" },
        measure_key: "headcount",
        measure_title: "在职人数",
        reference_value: 6,
        current_value: 3,
        diff: -3,
        pct_change: -0.5,
      },
    ]);
    assert.equal(comparison.comparison.suppressed_delta_count, 1);
    assert.ok(!JSON.stringify(comparison.comparison.deltas).includes("Org B"));
    assert.deepEqual(
      (await service.cards.getCrystalPayload(admin, comparison.baseline_run_id)).rows,
      comparison.baseline.rows,
    );

    const official = card(await certified(service, admin));
    await rejectsWith(
      service.queries.compareBaseline(admin, { run_id: official.run_id }),
      400,
      "VALIDATION_ERROR",
    );
    await rejectsWith(
      service.queries.compareBaseline(analystA, { run_id: derived.run_id }),
      404,
      "NOT_FOUND",
    );
    const demoted: Principal = {
      ...admin,
      role: "user",
      orgScope: { kind: "scoped", organizations: ["Org A"] },
    };
    await rejectsWith(
      service.queries.compareBaseline(demoted, { run_id: derived.run_id }),
      403,
      "FORBIDDEN",
    );
    assert.deepEqual(audits(db, "compare_baseline"), [
      ["ok", null, derived.run_id],
      ["error", "VALIDATION_ERROR", official.run_id],
      ["error", "NOT_FOUND", derived.run_id],
      ["error", "FORBIDDEN", derived.run_id],
    ]);
  }));

test("alignComparison aligns identical key sets only and reports pct_change against |baseline|", () => {
  const column = (key: string, role: "clock" | "dimension" | "measure", quantity?: "rate") => ({
    key,
    title: key,
    scalar: role === "measure" ? ("number" as const) : ("string" as const),
    role,
    ...(quantity && { quantity }),
    suppressible: role === "measure",
  });
  const payload = (
    rows: KernelRow[],
    columns = [column("org", "dimension"), column("rate", "measure", "rate")],
  ) =>
    ({
      columns,
      rows,
      meta: { clock_points: [] },
      view_spec: {},
      run_facts: { gates: [] },
    }) as unknown as CrystalBoxPayload;
  const derived = payload([
    { org: { value: "A" }, rate: { value: 0.1 } },
    { org: { value: "B" }, rate: { value: 0.2 } },
    { org: { value: "C" }, rate: { value: null, suppressed: true } },
    { org: { value: "D" }, rate: { value: null } },
  ]);
  const baseline = payload([
    { org: { value: "A" }, rate: { value: -0.2 } },
    { org: { value: "B" }, rate: { value: 0 } },
    { org: { value: "C" }, rate: { value: 0.3 } },
    { org: { value: "D" }, rate: { value: 0.4 } },
  ]);
  const options = { kind: "baseline" as const, current_label: "当前结果", reference_label: "官方" };
  const { deltas, suppressed_delta_count } = alignComparison(derived, baseline, options);
  assert.equal(suppressed_delta_count, 1);
  assert.deepEqual(
    deltas.map((d) => [
      d.key_values.org,
      d.quantity,
      d.diff.toFixed(2),
      d.pct_change?.toFixed(2) ?? null,
    ]),
    [
      ["A", "rate", "0.30", "1.50"],
      ["B", "rate", "0.20", null],
    ],
  );
  const regrouped = payload(derived.rows, [
    column("org", "dimension"),
    column("dept", "dimension"),
    column("rate", "measure", "rate"),
  ]);
  const mismatch = alignComparison(regrouped, baseline, options);
  assert.equal(mismatch.comparable, false);
  assert.match(mismatch.note!, /分组维度不同/);
  assert.deepEqual(mismatch.deltas, []);
  assert.equal(mismatch.suppressed_delta_count, 0);
});

test("exportCsv re-verifies the card, writes a BOM and never exports a suppressed value", () =>
  withKernel(async ({ service, db }) => {
    const depts = card(await defineAndQuery(service, admin, byDepartment, "2026-10"));
    const exported = CsvExportResultSchema.parse(
      await service.queries.exportCsv(admin, { run_id: depts.run_id }),
    );
    assert.equal(exported.mime_type, "text/csv; charset=utf-8");
    assert.equal(exported.row_count, 4);
    assert.match(exported.filename, /^部门在职人数_2026-10_[A-Za-z0-9]{8}\.csv$/);
    assert.ok(exported.content.startsWith("﻿"));
    assert.deepEqual(exported.content.slice(1).split("\r\n"), [
      "部门,在职人数",
      "D10,3",
      "D11,3",
      "D20,3",
      "D21,—",
      "",
    ]);

    await rejectsWith(
      service.queries.exportCsv(analystA, { run_id: depts.run_id }),
      404,
      "NOT_FOUND",
    );
    const demoted: Principal = {
      ...admin,
      role: "user",
      orgScope: { kind: "scoped", organizations: ["Org A"] },
    };
    await rejectsWith(
      service.queries.exportCsv(demoted, { run_id: depts.run_id }),
      403,
      "FORBIDDEN",
    );
    assert.deepEqual(audits(db, "export_csv"), [
      ["ok", null, depts.run_id],
      ["error", "NOT_FOUND", depts.run_id],
      ["error", "FORBIDDEN", depts.run_id],
    ]);
  }));

test("crystalCsv quotes RFC 4180 fields and neutralizes spreadsheet formulas", () => {
  const payload = {
    view_spec: {},
    reading: { uses: {} },
    clock: { kind: "latest" },
    meta: { clock_points: [] },
    run_facts: { view_filters: [] },
    columns: [
      { key: "name", title: "=HEADER()", scalar: "string", role: "dimension", suppressible: false },
      { key: "flag", title: "标记", scalar: "boolean", role: "dimension", suppressible: false },
      { key: "value", title: "数值, 单位", scalar: "number", role: "measure", suppressible: true },
    ],
    rows: [
      { name: { value: "=CMD()" }, flag: { value: true }, value: { value: -1.5 } },
      {
        name: { value: '+1 "quoted"' },
        flag: { value: false },
        value: { value: 42, suppressed: true },
      },
      { name: { value: "@SUM(A1)\nnext" }, flag: { value: null }, value: { value: null } },
      { name: { value: "\tTAB" }, flag: { value: true }, value: { value: 0 } },
    ],
  } as unknown as CrystalBoxPayload;
  assert.equal(
    crystalCsv(projectResultTable(payload)),
    `﻿'=HEADER(),标记,"数值, 单位"\r\n'=CMD(),是,-1.5\r\n"'+1 ""quoted""",否,—\r\n"'@SUM(A1)\nnext",,\r\n'\tTAB,是,0\r\n`,
  );
  assert.ok(!crystalCsv(projectResultTable(payload)).includes("42"));
  assert.equal(csvFilename('Q4 报表/汇总:"终"‮', "ab-cd_1234-5678"), "Q4_报表_汇总_终_abcd1234.csv");
  assert.equal(csvFilename("...", "r1"), "pa_export_r1.csv");
});

const SECRET = "test-widget-secret";

async function rpcEnvelope(
  service: KernelService,
  p: Principal,
  webDir: string,
  method: string,
  params: unknown,
  widgetSecret?: string,
) {
  const response = await serveKernelMcp(
    new Request("http://127.0.0.1/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    p,
    { kernel: service },
    false,
    webDir,
    widgetSecret,
  );
  const body = await response.text();
  assert.equal(response.status, 200, body);
  return JSON.parse(
    body.startsWith("{")
      ? body
      : (body
          .split("\n")
          .find((l) => l.startsWith("data:"))
          ?.slice(5) ?? "{}"),
  );
}

async function rpc(
  service: KernelService,
  p: Principal,
  webDir: string,
  method: string,
  params: unknown,
  widgetSecret?: string,
) {
  const data = await rpcEnvelope(service, p, webDir, method, params, widgetSecret);
  assert.ok(!data.error, JSON.stringify(data.error));
  return data.result;
}

test("a tool's outcome says what it carries, and every channel reads that instead of the tool's name", () =>
  withKernel(async ({ service, db, webDir }) => {
    const surface = createKernelToolSurface({ kernel: service });
    const tools = [...surface.modelToolsFor(admin), ...surface.appTools];
    const run = async (name: string, input: unknown) => {
      const outcome = await tools.find((t) => t.name === name)!.execute(admin, input);
      assert.ok(outcome.ok, `${name}: ${JSON.stringify(outcome)}`);
      assert.equal("payload" in outcome, false, name);
      return outcome;
    };
    const query = { metrics: ["headcount_by_org"], clock: "2026-10" };
    const shown = await run("query", query);
    const payload = CrystalBoxPayloadSchema.parse(shown.card?.payload);
    assert.equal(payload.run_id, shown.structured.run_id);
    assert.deepEqual(shown.card?.context?.org_directory.organizations, ["Org A", "Org B"]);
    assert.equal(shown.data, undefined);
    // The same query kept off screen carries no card; the rows still reach the model.
    const silent = await run("query", { ...query, present: false });
    assert.deepEqual([silent.card, silent.data], [undefined, undefined]);
    assert.equal(silent.structured.run_id, payload.run_id);
    const browsed = await run("catalog", {});
    assert.deepEqual([browsed.card, browsed.data], [undefined, undefined]);

    const derived = await forkD11D21(service, admin);
    assert.ok(derived.ok);
    const rerun = await run("rerun_card", { run_id: payload.run_id, clock: "2026-11" });
    assert.deepEqual((rerun.card!.payload as CrystalBoxPayload).meta.clock_points, ["2026-11"]);
    assert.equal(rerun.data, undefined);
    const carried = {
      list_dimension_values: await run("list_dimension_values", {
        run_id: payload.run_id,
        column: "org_name",
      }),
      compare_baseline: await run("compare_baseline", { run_id: derived.payload.run_id }),
      metric_recipe: await run("metric_recipe", { run_id: payload.run_id, measure: "headcount" }),
      export_csv: await run("export_csv", { run_id: payload.run_id }),
    };
    for (const [name, outcome] of Object.entries(carried)) {
      assert.equal(outcome.card, undefined, name);
      assert.ok(outcome.data, name);
    }
    assert.deepEqual(carried.list_dimension_values.data, {
      truncated: false,
      column: "org_name",
      values: ["Org A", "Org B"],
    });
    BaselineComparisonSchema.parse(carried.compare_baseline.data);
    CsvExportResultSchema.parse(carried.export_csv.data);
    // The recipe is the card's alone; what may reach a model only says which metric it is of.
    const { recipe, sql } = MetricDefinitionDocSchema.parse(carried.metric_recipe.data);
    assert.match(metricSqlText(sql), /SELECT/);
    assert.doesNotMatch(metricSqlText(sql), /employee_name|dept_path|parquet|sha256/);
    assert.ok(!("params" in recipe));
    assert.deepEqual(HybridUnitSchema.parse(recipe), { ...recipe, params: [] });
    assert.equal(recipe.id, "headcount_by_org");
    assert.equal("assertions" in recipe, false);
    assert.deepEqual(carried.metric_recipe.structured, {
      run_id: payload.run_id,
      measure: "headcount",
      unit_id: recipe.id,
      version: recipe.version,
    });

    // /mcp maps the carrier, whichever tool produced it: a card with its token and context, data
    // as the widget payload, and a card tool that showed nothing as a suppressed card.
    const call = (name: string, args: unknown) =>
      rpc(service, admin, webDir, "tools/call", { name, arguments: args });
    const overMcp = await call("query", query);
    assert.deepEqual(overMcp._meta.payload, JSON.parse(JSON.stringify(payload)));
    assert.equal(typeof overMcp._meta.widget_token, "string");
    assert.deepEqual(
      overMcp._meta.widget_context.org_directory,
      shown.card?.context?.org_directory,
    );
    const widget_token = overMcp._meta.widget_token;
    const values = await call("list_dimension_values", {
      run_id: payload.run_id,
      column: "org_name",
      widget_token,
    });
    assert.deepEqual(values._meta, { payload: carried.list_dimension_values.data });
    const asked = { run_id: payload.run_id, measure: "headcount", widget_token };
    assert.deepEqual((await call("metric_recipe", asked))._meta, { payload: { recipe, sql } });
    const unknown = await call("metric_recipe", { ...asked, measure: "levels" });
    assert.equal(unknown.isError, true);
    assert.match(unknown.content[0].text, /measure 可填：headcount/);
    assert.deepEqual((await call("query", { ...query, present: false }))._meta, {
      suppressed_card: true,
    });
    assert.equal((await call("catalog", {}))._meta, undefined);

    // One entry per call, under the action it performed; none is filed under the tool's name.
    assert.deepEqual(audits(db, "tool.query"), []);
    assert.deepEqual(audits(db, "tool.rerun_card"), []);
    assert.equal(audits(db, "tool.catalog").length, 2);
  }));

test("/mcp serves only aggregate app tools gated by cryptographic widget_token and never exposes inspect_records", () =>
  withKernel(async ({ service, webDir }) => {
    const call = (p: Principal, name: string, args: unknown) =>
      rpc(service, p, webDir, "tools/call", { name, arguments: args });
    const listed = await rpc(service, admin, webDir, "tools/list", {});
    const meta = new Map<string, { ui?: { visibility?: string[] } }>(
      listed.tools.map((t: { name: string; _meta: never }) => [t.name, t._meta]),
    );
    assert.equal(listed.tools.length, 13);
    assert.equal(meta.has("inspect_records"), false);
    for (const name of APP_ONLY) assert.deepEqual(meta.get(name)?.ui?.visibility, ["app"], name);
    for (const name of ["catalog", "define_metric", "lookup", "certify_metric", "save_view"])
      assert.equal(meta.get(name)?.ui, undefined, name);
    for (const name of ["query", "explain"])
      assert.deepEqual(meta.get(name)?.ui?.visibility, ["model"], name);

    const point = card(await certified(service, admin));
    // Calling inspect_records on /mcp is rejected because the tool is physically absent.
    const drillAttempt = await rpcEnvelope(service, admin, webDir, "tools/call", {
      name: "inspect_records",
      arguments: { run_id: point.run_id, measure: "headcount", row: 0 },
    });
    assert.ok(drillAttempt.error ?? drillAttempt.result?.isError);

    // Without a widget_token or with a forged token, every aggregate app tool fails with FORBIDDEN.
    for (const [toolName, args] of [
      ["rerun_card", { run_id: point.run_id }],
      ["compare_baseline", { run_id: point.run_id }],
      ["metric_recipe", { run_id: point.run_id, measure: "headcount" }],
      ["explain_card", { run_id: point.run_id }],
      ["export_csv", { run_id: point.run_id }],
      ["list_dimension_values", { run_id: point.run_id, column: "org_name" }],
    ] as const) {
      const missing = await call(admin, toolName, args);
      assert.equal(missing.isError, true, toolName);
      assert.equal(JSON.parse(missing.content[0].text).code, "FORBIDDEN", toolName);
      const forged = await call(admin, toolName, { ...args, widget_token: "forged-token" });
      assert.equal(forged.isError, true, toolName);
      assert.equal(JSON.parse(forged.content[0].text).code, "FORBIDDEN", toolName);
    }
    // Each refused attempt is on record, and none of them reached the card.
    assert.deepEqual(
      service.audit
        .getAuditOverview(admin, { user_id: admin.userId })
        .recent.filter((a) => a.outcome === "error")
        .map((a) => [a.action, a.channel, a.error_code])
        .sort(),
      APP_ONLY.flatMap((name) =>
        Array.from({ length: 2 }, () => [`tool.${name}`, "mcp", "FORBIDDEN"]),
      ),
    );

    // query delivers _meta.widget_token strictly outside content and structuredContent.
    const shown = await call(admin, "query", { from: point.run_id });
    const silent = await call(admin, "query", { from: point.run_id, present: false });
    assert.deepEqual(silent._meta, { suppressed_card: true });
    assert.equal(silent.structuredContent.card_presented, false);
    assert.equal(silent.structuredContent.run_id, point.run_id);
    assert.deepEqual(silent.structuredContent.rows[0], { org_name: "Org A", headcount: 6 });
    const pointToken = shown._meta.widget_token as string;
    assert.equal(typeof pointToken, "string");
    assert.ok(pointToken.length >= 32);
    assert.equal(
      JSON.stringify([shown.content, shown.structuredContent]).includes(pointToken),
      false,
    );

    // Another user cannot reuse admin's widget_token.
    const wrongUser = await call(analystA, "export_csv", {
      run_id: point.run_id,
      widget_token: pointToken,
    });
    assert.equal(wrongUser.isError, true);
    assert.equal(JSON.parse(wrongUser.content[0].text).code, "FORBIDDEN");

    // Genuine widget_token unlocks rerun_card and mints a fresh token for the new run_id.
    const rerun = await call(admin, "rerun_card", {
      run_id: point.run_id,
      widget_token: pointToken,
      clock: { kind: "range", from: "2026-09", to: "2026-10", grain: "month" },
    });
    assert.equal(rerun.isError, undefined, JSON.stringify(rerun));
    const payload = CrystalBoxPayloadSchema.parse(rerun._meta.payload);
    const rerunToken = rerun._meta.widget_token as string;
    assert.equal(typeof rerunToken, "string");
    assert.notEqual(rerunToken, pointToken);
    assert.deepEqual(payload.meta.clock_points, ["2026-09", "2026-10"]);
    assert.deepEqual(rerun.structuredContent, {
      run_id: payload.run_id,
      title: "在职人数（按组织）",
      trust_badge: "certified",
      group_by: ["org_name"],
    });
    assert.equal(rerun.content[0].text, "已按新条件重算卡片。");
    assert.deepEqual(
      service.audit
        .getAuditOverview(admin, { action: "card_rerun" })
        .recent.map((a) => [a.channel, a.outcome, a.run_id]),
      [["mcp", "ok", payload.run_id]],
    );
    assert.deepEqual(
      service.audit
        .getAuditOverview(admin, { action: "tool.rerun_card" })
        .recent.filter((a) => a.outcome === "ok"),
      [],
    );

    // Old token cannot operate on the new run_id; the fresh rerun token succeeds.
    const staleToken = await call(admin, "export_csv", {
      run_id: payload.run_id,
      widget_token: pointToken,
    });
    assert.equal(staleToken.isError, true);
    assert.equal(JSON.parse(staleToken.content[0].text).code, "FORBIDDEN");
    const chainedExport = await call(admin, "export_csv", {
      run_id: payload.run_id,
      widget_token: rerunToken,
    });
    assert.equal(chainedExport.isError, undefined, JSON.stringify(chainedExport));
    assert.equal(CsvExportResultSchema.parse(chainedExport._meta.payload).run_id, payload.run_id);

    const badRerun = await call(admin, "rerun_card", {
      run_id: point.run_id,
      widget_token: pointToken,
      clock: { kind: "point", at: "soon" },
    });
    assert.equal(badRerun.isError, true);
    const steering = JSON.parse(badRerun.content[0].text);
    assert.equal(steering.code, "KERNEL_DIAGNOSTICS");
    assert.equal(steering.disposition, "retry_with_fix");
    assert.equal(steering.diagnostics[0].code, "CLOCK_INVALID");

    const derived = card(await forkD11D21(service, admin));
    // Token from point.run_id is rejected for derived.run_id.
    const wrongRun = await call(admin, "compare_baseline", {
      run_id: derived.run_id,
      widget_token: pointToken,
    });
    assert.equal(wrongRun.isError, true);
    assert.equal(JSON.parse(wrongRun.content[0].text).code, "FORBIDDEN");

    const shownDerived = await call(admin, "query", { from: derived.run_id });
    const derivedToken = shownDerived._meta.widget_token as string;
    const compared = await call(admin, "compare_baseline", {
      run_id: derived.run_id,
      widget_token: derivedToken,
    });
    const comparison = BaselineComparisonSchema.parse(compared._meta.payload);
    assert.deepEqual(compared.structuredContent, {
      derived_run_id: derived.run_id,
      baseline_run_id: comparison.baseline_run_id,
      parent: comparison.parent,
      delta_count: 1,
      suppressed_delta_count: 1,
    });

    const exported = await call(admin, "export_csv", {
      run_id: derived.run_id,
      widget_token: derivedToken,
    });
    const csv = CsvExportResultSchema.parse(exported._meta.payload);
    assert.ok(csv.content.includes("Org B,—"));
    assert.deepEqual(Object.keys(exported.structuredContent).toSorted(), [
      "filename",
      "row_count",
      "run_id",
    ]);
    const visible = JSON.stringify([exported.content, exported.structuredContent]);
    assert.ok(!visible.includes("Org A"));
    const denied = await call(analystA, "export_csv", {
      run_id: derived.run_id,
      widget_token: derivedToken,
    });
    assert.equal(JSON.parse(denied.content[0].text).code, "FORBIDDEN");
  }));

test("/mcp steers and audits arguments a tool rejects, beside the schema it advertises", () =>
  withKernel(async ({ service, webDir }) => {
    const surface = createKernelToolSurface({ kernel: service });
    const { tools } = await rpc(service, admin, webDir, "tools/list", {});
    for (const { name, inputSchema } of tools as {
      name: string;
      inputSchema: { type: string; properties: Record<string, unknown> };
    }[]) {
      const tool = [...surface.modelToolsFor(admin), ...surface.appTools].find(
        (t) => t.name === name,
      )!;
      assert.equal(inputSchema.type, "object", name);
      const token = tool.visibility === "app" ? ["widget_token"] : [];
      assert.deepEqual(
        Object.keys(inputSchema.properties).sort(),
        [...Object.keys(tool.inputSchema.shape), ...token].sort(),
        name,
      );
    }

    const point = card(await certified(service, admin));
    const widget_token = signWidgetToken(SECRET, admin.userId, point.run_id);
    for (const [name, args] of [
      ["query", { mode: "certified" }],
      ["query", undefined],
      ["save_view", { run_id: 7 }],
      ["rerun_card", { run_id: point.run_id, widget_token, clock: 7 }],
    ] as const) {
      const invalid = await rpc(
        service,
        admin,
        webDir,
        "tools/call",
        { name, ...(args && { arguments: args }) },
        SECRET,
      );
      assert.equal(invalid.isError, true, name);
      const error = JSON.parse(invalid.content[0].text);
      assert.equal(error.disposition, "retry_with_fix", name);
      assert.ok(error.code && error.next_action, invalid.content[0].text);
    }
    assert.deepEqual(
      service.audit
        .getAuditOverview(admin, { outcome: "error" })
        .recent.map((a) => [a.action, a.channel])
        .reverse(),
      [
        ["tool.query", "mcp"],
        ["query", "mcp"],
        ["tool.save_view", "mcp"],
        ["tool.rerun_card", "mcp"],
      ],
    );
  }));

test("/mcp interrupts a call when its client drops the response or the request ends", () =>
  withKernel(
    async ({ service, webDir }) => {
      const upstream = new AbortController();
      const send = (signal?: AbortSignal) =>
        serveKernelMcp(
          new Request("http://127.0.0.1/mcp", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name: "query", arguments: { metrics: ["headcount_by_org"] } },
            }),
            signal,
          }),
          admin,
          { kernel: service },
          false,
          webDir,
        );
      let release = () => {};
      const blocking = service.gate.run(
        {},
        () => new Promise<void>((resolve) => (release = resolve)),
      );
      const aborted = () =>
        service.audit.getAuditOverview(admin).recent.filter((a) => a.error_code === "ABORTED")
          .length;
      const recorded = async (total: number) => {
        for (let i = 0; i < 200 && aborted() < total; i++)
          await new Promise((resolve) => setTimeout(resolve, 5));
        assert.equal(aborted(), total);
      };
      const dropped = await send();
      await new Promise((resolve) => setTimeout(resolve, 50));
      await dropped.body!.cancel();
      await recorded(1);

      const ended = send(upstream.signal).then((response) => response.text());
      await new Promise((resolve) => setTimeout(resolve, 50));
      upstream.abort();
      await recorded(2);
      await ended.catch(() => {});
      release();
      await blocking;
    },
    { maxConcurrentQueries: 1 },
  ));

test("a widget token lives as long as the run it opens", () =>
  withKernel(
    async ({ service, webDir }) => {
      const before = Date.now();
      const result = await rpc(service, admin, webDir, "tools/call", {
        name: "query",
        arguments: { metrics: ["headcount_by_org"], clock: "2026-10" },
      });
      const [claims] = String(result._meta.widget_token).split(".");
      const { expires_at } = JSON.parse(Buffer.from(claims!, "base64url").toString());
      assert.ok(expires_at >= before + 60_000 && expires_at <= Date.now() + 60_000);
    },
    { runTtlMs: 60_000 },
  ));
