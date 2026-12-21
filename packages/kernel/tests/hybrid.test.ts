import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildExploreGuide,
  buildWorkspaceInstructions,
  compileHybridPatches,
  compileHybridSteps,
  compileHybridUnit,
  crystallize,
  CrystalBoxPayloadSchema,
  diffUnits,
  executeUnit,
  fork,
  formatExpr,
  formatHybridUnit,
  formatTimeBinding,
  formatTimeExpr,
  INSTRUCTION_LAYER_HEADINGS,
  KernelError,
  parseExpr,
  parseTimeBinding,
  parseTimeExpr,
  parseUnit,
  summarizeDiff,
  unwrapJsonInput,
  UnitRegistry,
  type AnalysisUnit,
  type ClockSpec,
  type CrystalBoxPayload,
  type ExecutionResult,
  type Expr,
  type GraphPatch,
  type KernelDiagnostic,
  type PluginFn,
  type TimeExpr,
  type ViewerContext,
} from "../src/index.ts";
import * as protocol from "../src/protocol.ts";
import {
  buildFixture,
  cohortSplitUnit,
  col,
  lit,
  offerFunnelUnit,
  orgHealthUnit,
  plain,
  promotedRetentionDraft,
  retention18mUnit,
  unit,
  VIEWERS,
  yearEndFulfillmentUnit,
  ytdTurnoverUnit,
} from "./fixture.ts";

const fx = await buildFixture();
after(() => fx.cleanup());

const bin = (op: Extract<Expr, { kind: "binary" }>["op"], left: Expr, right: Expr): Expr => ({
  kind: "binary",
  op,
  left,
  right,
});
const clock: TimeExpr = { kind: "clock" };

function syntaxError(fn: () => unknown, nodeId: string): KernelDiagnostic {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof KernelError, String(error));
    const d = error.diagnostics.find((x) => x.code === "SYNTAX_ERROR");
    assert.ok(d, JSON.stringify(error.diagnostics));
    assert.equal(d.node_id, nodeId);
    assert.ok(/[一-鿿]/.test(d.message), "message must be actionable Chinese");
    assert.ok(d.suggestion.length > 0);
    return d;
  }
  assert.fail("expected a SYNTAX_ERROR");
}

describe("leaf SQL expressions", () => {
  test("precedence runs OR < AND < NOT < comparison < additive < multiplicative < unary", () => {
    assert.deepEqual(
      parseExpr("a OR b AND NOT c = 1"),
      bin(
        "or",
        col("a"),
        bin("and", col("b"), { kind: "unary", op: "not", arg: bin("eq", col("c"), lit(1)) }),
      ),
    );
    assert.deepEqual(
      parseExpr("a + b * c - d"),
      bin("-", bin("+", col("a"), bin("*", col("b"), col("c"))), col("d")),
    );
    assert.deepEqual(parseExpr("(a + b) * c"), bin("*", bin("+", col("a"), col("b")), col("c")));
    assert.deepEqual(parseExpr("a / b"), bin("safe_div", col("a"), col("b")));
    assert.deepEqual(parseExpr("-5 * a"), bin("*", lit(-5), col("a")));
    assert.deepEqual(parseExpr("-a"), bin("-", lit(0), col("a")));
    assert.deepEqual(parseExpr("+a"), col("a"));
    assert.deepEqual(parseExpr("a == 1"), parseExpr("a = 1"));
    assert.deepEqual(parseExpr("a <> 1"), bin("neq", col("a"), lit(1)));
  });

  test("literals cover SQL and backslash escapes, dates, booleans and null", () => {
    assert.deepEqual(parseExpr("x = 'it''s'"), bin("eq", col("x"), lit("it's")));
    assert.deepEqual(parseExpr("x = 'it\\'s'"), bin("eq", col("x"), lit("it's")));
    assert.deepEqual(parseExpr("x = 'C:\\path'"), bin("eq", col("x"), lit("C:\\path")));
    const date: Expr = { kind: "lit", value: "2025-01-01", scalar: "date" };
    assert.deepEqual(parseExpr("d >= DATE '2025-01-01'"), bin("gte", col("d"), date));
    assert.deepEqual(parseExpr("d >= '2025-01-01'"), bin("gte", col("d"), date));
    assert.deepEqual(parseExpr("TRUE"), lit(true));
    assert.deepEqual(parseExpr("false"), lit(false));
    assert.deepEqual(parseExpr("x IS NULL"), { kind: "unary", op: "is_null", arg: col("x") });
    assert.deepEqual(parseExpr("x IS NOT NULL"), {
      kind: "unary",
      op: "is_not_null",
      arg: col("x"),
    });
    assert.deepEqual(parseExpr("1.5e3"), lit(1500));
    assert.deepEqual(parseExpr('"end" = 1'), bin("eq", col("end"), lit(1)));
    assert.deepEqual(parseExpr("CAST('7' AS number)"), {
      kind: "lit",
      value: "7",
      scalar: "number",
    });
  });

  test("IN, NOT IN and BETWEEN desugar to the IR set and range predicates", () => {
    const set: Expr = { kind: "in_set", arg: col("t"), values: [lit("a"), lit("b")] };
    assert.deepEqual(parseExpr("t IN ('a', 'b')"), set);
    assert.deepEqual(parseExpr("t IN ['a', 'b']"), set);
    assert.deepEqual(parseExpr("t NOT IN ('a', 'b')"), { kind: "unary", op: "not", arg: set });
    const range = bin("and", bin("gte", col("x"), lit(1)), bin("lte", col("x"), lit(9)));
    assert.deepEqual(parseExpr("x BETWEEN 1 AND 9"), range);
    assert.deepEqual(parseExpr("x NOT BETWEEN 1 AND 9"), { kind: "unary", op: "not", arg: range });
    assert.deepEqual(parseExpr("x BETWEEN 1 AND 9 AND y"), bin("and", range, col("y")));
  });

  test("interval shifts become event or clock time projections", () => {
    assert.deepEqual(parseExpr("promotion_date + 18 month"), {
      kind: "time_eval",
      time: {
        kind: "shift_event",
        of: { kind: "event_col", column: "promotion_date" },
        amount: 18,
        unit: "month",
      },
    });
    assert.deepEqual(parseExpr("clock - INTERVAL 1 year"), {
      kind: "time_eval",
      time: { kind: "shift", of: clock, amount: -1, unit: "year" },
    });
    assert.deepEqual(parseExpr("clock - INTERVAL '2 years'"), parseExpr("clock - 2 year"));
    assert.deepEqual(parseExpr("hire_date - 2 days"), {
      kind: "time_eval",
      time: {
        kind: "shift_event",
        of: { kind: "event_col", column: "hire_date" },
        amount: -2,
        unit: "day",
      },
    });
    assert.deepEqual(parseExpr("DATE '2025-01-01' + 1 month"), {
      kind: "time_eval",
      time: {
        kind: "shift",
        of: { kind: "literal_date", value: "2025-01-01" },
        amount: 1,
        unit: "month",
      },
    });
  });

  test("functions map to their IR nodes", () => {
    assert.deepEqual(parseExpr("safe_div(a, b)"), bin("safe_div", col("a"), col("b")));
    assert.deepEqual(parseExpr("coalesce(a, 0)"), { kind: "coalesce", args: [col("a"), lit(0)] });
    assert.deepEqual(parseExpr("contains(name, 'x')"), {
      kind: "contains",
      arg: col("name"),
      value: lit("x"),
    });
    assert.deepEqual(parseExpr("date_diff('day', a, b)"), {
      kind: "date_diff",
      unit: "day",
      from: col("a"),
      to: col("b"),
    });
    assert.deepEqual(parseExpr("date_diff(months, a, b)"), {
      kind: "date_diff",
      unit: "month",
      from: col("a"),
      to: col("b"),
    });
    assert.deepEqual(parseExpr("date_trunc('year', a)"), {
      kind: "date_trunc",
      unit: "year",
      arg: col("a"),
    });
    const year: Expr = { kind: "extract", part: "year", arg: col("a") };
    assert.deepEqual(parseExpr("extract('year', a)"), year);
    assert.deepEqual(parseExpr("EXTRACT(year FROM a)"), year);
    assert.deepEqual(parseExpr("year(a)"), year);
    assert.deepEqual(parseExpr("month(a)"), { kind: "extract", part: "month", arg: col("a") });
    assert.deepEqual(parseExpr("param(cutoff)"), { kind: "param", name: "cutoff" });
    assert.deepEqual(parseExpr("param('cutoff')"), { kind: "param", name: "cutoff" });
    assert.deepEqual(parseExpr("start_of_year(clock - 1 year)"), {
      kind: "time_eval",
      time: { kind: "start_of_year", of: { kind: "shift", of: clock, amount: -1, unit: "year" } },
    });
    assert.deepEqual(parseExpr("time(param(y))"), {
      kind: "time_eval",
      time: { kind: "param_ref", param: "y" },
    });
    assert.deepEqual(parseExpr("CASE WHEN a > 1 THEN 'big' ELSE 'small' END"), {
      kind: "case_when",
      branches: [{ when: bin("gt", col("a"), lit(1)), result: lit("big") }],
      else: lit("small"),
    });
  });

  test("formatting round-trips every supported construct exactly", () => {
    const sources = [
      "a OR b AND NOT c = 1",
      "(a OR b) AND c",
      "a AND (b AND c)",
      "NOT (a OR b)",
      "a - (b - c)",
      "a * (b + c)",
      "a - -5",
      "-a * b",
      "(a = b) IS NULL",
      "x = 'it''s \\\\ \\'q\\' end\\\\'",
      "d BETWEEN DATE '2025-01-01' AND '2025-12-31'",
      "x NOT IN (1, 2) OR x IN ('a')",
      "NOT x NOT IN (1)",
      "promotion_date + 18 month - 2 day",
      "date_trunc('month', promotion_date + 18 month)",
      "shift(hire_date, 3, 'month')",
      "clock - 1 year",
      "start_of_month(end_of_year(clock) - 2 month)",
      "time(hire_date)",
      "time(2025) + 1 month",
      "time('2025-03')",
      "time(param(y)) - 1 day",
      "unsafe_div(a, b)",
      "CASE WHEN a IS NULL THEN NULL WHEN a > 1 THEN 'x' END",
      'coalesce(param(p), "case", 0)',
      "CAST(5 AS string)",
      "year(a) = 2025 AND month(a) <= 6",
      "date_diff('year', a, clock) >= 1",
    ];
    for (const src of sources) {
      const ast = parseExpr(src);
      assert.deepEqual(parseExpr(formatExpr(ast)), ast, `${src} => ${formatExpr(ast)}`);
    }
    assert.equal(formatExpr(parseExpr("x BETWEEN 1 AND 9")), "x BETWEEN 1 AND 9");
    assert.equal(formatExpr(parseExpr("a/b")), "a / b");
  });

  test("time expressions and unified bindings parse and format losslessly", () => {
    assert.deepEqual(parseTimeExpr(2025), { kind: "literal_year", value: 2025 });
    assert.deepEqual(parseTimeExpr("2025-03"), { kind: "literal_month", value: "2025-03" });
    assert.deepEqual(parseTimeExpr("'2025-03-31'"), { kind: "literal_date", value: "2025-03-31" });
    assert.deepEqual(parseTimeExpr("param(promo_year)"), {
      kind: "param_ref",
      param: "promo_year",
    });
    assert.deepEqual(parseTimeExpr("shift_event(hire_date, 18, 'month')"), {
      kind: "shift_event",
      of: { kind: "event_col", column: "hire_date" },
      amount: 18,
      unit: "month",
    });
    const bindings = [
      "at(clock)",
      "at(end_of_year(clock))",
      "during(start_of_year(clock), clock)",
      "during(start_of_year(clock - 1 year), end_of_year(clock - 1 year))",
      "during(2025, 2025)",
      "during('2025-01', '2025-12-31')",
      "latest_on_or_before(clock)",
      "at(param(as_of))",
      "all_history",
    ];
    for (const text of bindings) {
      const b = parseTimeBinding(text);
      assert.equal(formatTimeBinding(b), text);
    }
    assert.deepEqual(parseTimeBinding("during(2025-01, 2025-12)"), {
      mode: "during",
      from: { kind: "literal_month", value: "2025-01" },
      to: { kind: "literal_month", value: "2025-12" },
    });
    assert.deepEqual(parseTimeBinding({ mode: "at", point: "end_of_year(clock)" }), {
      mode: "at",
      point: { kind: "end_of_year", of: clock },
    });
    assert.equal(
      formatTimeExpr({
        kind: "shift",
        of: { kind: "event_col", column: "d" },
        amount: 1,
        unit: "day",
      }),
      "shift(d, 1, 'day')",
    );
  });

  test("malformed input raises SYNTAX_ERROR with the node id, offset and a fix", () => {
    assert.match(syntaxError(() => parseExpr("a = ", "f1"), "f1").message, /表达式结尾/);
    assert.match(syntaxError(() => parseExpr("a b", "f1"), "f1").message, /第 3 个字符/);
    const agg = syntaxError(() => parseExpr("sum(x) > 1", "d1"), "d1");
    assert.match(agg.message, /聚合函数 sum/);
    assert.match(agg.suggestion, /aggregate/);
    const win = syntaxError(() => parseExpr("lag(x)", "d1"), "d1");
    assert.match(win.message, /窗口函数 lag/);
    assert.match(win.suggestion, /window/);
    assert.match(syntaxError(() => parseExpr("foo(1)", "d1"), "d1").suggestion, /safe_div/);
    syntaxError(() => parseExpr("x = 'open", "f"), "f");
    syntaxError(() => parseExpr("Status = 1", "f"), "f");
    syntaxError(() => parseExpr("x IN ()", "f"), "f");
    syntaxError(() => parseExpr("(a + b) + 1 month", "f"), "f");
    syntaxError(() => parseExpr("x = 1 AND", "f"), "f");
    syntaxError(() => parseExpr("CASE x WHEN 1 THEN 2 END", "f"), "f");
    syntaxError(() => parseExpr("  ", "f"), "f");
    syntaxError(() => parseExpr("18month", "f"), "f");
    syntaxError(() => parseTimeExpr("shift_event(clock, 1, 'month')", "s"), "s");
    syntaxError(() => parseTimeExpr("clock - 1 week", "s"), "s");
    syntaxError(() => parseTimeExpr("shift(clock, 5000, 'month')", "s"), "s");
    syntaxError(() => parseTimeBinding("during(clock)", "s"), "s");
    syntaxError(() => parseTimeBinding("between(clock)", "s"), "s");
    syntaxError(() => parseTimeBinding({ mode: "around" }, "s"), "s");
    syntaxError(() => parseTimeBinding(5, "s"), "s");
  });
});

const PLUGIN_SCHEMA = {
  org_name: { scalar: "string", title: "组织" },
  promotions: { scalar: "number", title: "晋升次数" },
  repeat_promotions: { scalar: "number", title: "重复晋升" },
  mean_gap_months: { scalar: "number", title: "平均晋升间隔" },
  promotion_rate: { scalar: "number", title: "晋升率", quantity: "rate" },
  still_active: { scalar: "number", title: "仍在职" },
  respondents: { scalar: "number", title: "答卷数" },
  size_band: { scalar: "string", title: "规模档" },
} as const;

/**
 * Exercises scan, filter, union, dedupe, window, derive, attach_survival, aggregate,
 * survey_summarize, join, select, sort_limit and plugin.
 */
const allOpsHybrid = {
  id: "all_ops",
  title: "晋升节奏",
  steps: [
    { id: "promo", op: "scan", source: "promotions", time: "all_history", label: "晋升记录" },
    { id: "recent", op: "filter", from: "promo", where: "promotion_date >= DATE '2025-01-01'" },
    { id: "older", op: "filter", input: "promo", predicate: "promotion_date < DATE '2025-01-01'" },
    { id: "rejoined", op: "union", inputs: ["recent", "older"] },
    {
      id: "latest",
      op: "dedupe",
      from: "rejoined",
      by: ["employee_id", "promotion_date"],
      order: ["to_level desc"],
    },
    {
      id: "seq",
      op: "window",
      from: "latest",
      by: ["employee_id"],
      order: ["promotion_date"],
      functions: {
        prev_date: { fn: "lag", column: "promotion_date" },
        promo_seq: { fn: "row_number" },
      },
    },
    {
      id: "gaps",
      op: "derive",
      from: "seq",
      cols: {
        gap_months: "date_diff('month', prev_date, promotion_date)",
        is_repeat: { expr: "CASE WHEN promo_seq >= 2 THEN 1 ELSE 0 END", title: "重复晋升" },
      },
    },
    {
      id: "with_status",
      op: "attach_survival",
      from: "gaps",
      source: "employment_survival",
      at: "clock",
      entity_col: "employee_id",
      prefix: "surv_",
    },
    {
      id: "by_org",
      op: "aggregate",
      from: "with_status",
      by: ["org_name"],
      measures: {
        promotions: { op: "count" },
        repeat_promotions: { op: "sum", column: "is_repeat" },
        avg_gap: { op: "avg", column: "gap_months", where: "gap_months IS NOT NULL" },
        still_active: { op: "count", where: "surv_employment_status = 'active'" },
      },
    },
    { id: "hc", op: "scan", source: "staff_snapshot", at: "clock" },
    {
      id: "hc_by_org",
      op: "aggregate",
      from: "hc",
      group_by: ["org_name"],
      measures: { headcount: { op: "count_distinct", column: "employee_id", quantity: "stock" } },
    },
    {
      id: "joined",
      op: "inner_join",
      left: "by_org",
      right: "hc_by_org",
      on: ["org_name"],
      prefix: "hc_",
      org_attribution: "left",
    },
    {
      id: "pulse",
      op: "survey_summarize",
      source: "enps_survey",
      latest_on_or_before: "clock",
      by: ["org_name"],
      measures: { respondents: { op: "count", title: "答卷数" } },
    },
    {
      id: "with_pulse",
      op: "left_join",
      left: "joined",
      right: "pulse",
      on: ["org_name"],
      prefix: "pulse_",
      org_attribution: "left",
    },
    {
      id: "rates",
      op: "derive",
      from: "with_pulse",
      cols: { promotion_rate: { expr: "promotions / hc_headcount", quantity: "rate" } },
    },
    {
      id: "trimmed",
      op: "select",
      from: "rates",
      cols: [
        "org_name",
        "promotions",
        "repeat_promotions",
        "avg_gap AS mean_gap_months",
        "promotion_rate",
        "still_active",
        "pulse_respondents AS respondents",
      ],
    },
    {
      id: "ranked",
      op: "sort_limit",
      from: "trimmed",
      order: ["promotions desc", "org_name asc"],
      limit: 3,
    },
    {
      id: "banded",
      op: "transform_plugin",
      from: "ranked",
      plugin_id: "size_band",
      config: { threshold: 20 },
      output_schema: PLUGIN_SCHEMA,
    },
  ],
};

const sizeBand: PluginFn = (rows, config) =>
  rows.map((r) => ({
    ...r,
    size_band: Number(r.promotions) >= Number(config.threshold) ? "large" : "small",
  }));

function callerHybrid() {
  return {
    id: "retention_by_cohort",
    title: "分年度晋升保留率",
    steps: [
      { id: "c24", op: "call", unit_id: "promoted_retention", args: { promo_year: 2024 } },
      {
        id: "y24",
        op: "derive",
        from: "c24",
        cols: { cohort_year: { expr: "2024", title: "晋升年份" } },
      },
      { id: "c25", op: "call", unit_id: "promoted_retention", args: {} },
      {
        id: "y25",
        op: "derive",
        from: "c25",
        cols: { cohort_year: { expr: "2025", title: "晋升年份" } },
      },
      { id: "both", op: "union", inputs: ["y24", "y25"], mode: "all" },
    ],
  };
}

function sealedRegistry(): UnitRegistry {
  const registry = new UnitRegistry();
  const sealed = crystallize(promotedRetentionDraft(), {
    version: "1",
    lift_params: [{ name: "promo_year", type: "year", title: "晋升年份", value: 2025 }],
    validation: {
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: { kind: "point", at: "2026-11" },
      manifest: fx.manifest,
    },
  });
  if (!sealed.ok) assert.fail(JSON.stringify(sealed.diagnostics));
  registry.register(sealed.unit);
  registry.register(ytdTurnoverUnit());
  return registry;
}

describe("Strict-Op Hybrid compilation", () => {
  test("shorthand steps compile to the canonical IR for every operator", () => {
    const u = compileHybridUnit(allOpsHybrid);
    assert.equal(u.status, "draft");
    assert.equal(u.space, "personal");
    assert.equal(u.version, "1");
    assert.equal(u.output, "banded");
    const byId = new Map(u.nodes.map((n) => [n.id, n]));
    assert.deepEqual(byId.get("promo"), {
      id: "promo",
      op: "scan",
      source: "promotions",
      time: { mode: "all_history" },
      label: "晋升记录",
    });
    assert.deepEqual(byId.get("hc"), {
      id: "hc",
      op: "scan",
      source: "staff_snapshot",
      time: { mode: "at", point: clock },
    });
    assert.deepEqual(byId.get("older"), {
      id: "older",
      op: "filter",
      input: "promo",
      predicate: bin("lt", col("promotion_date"), {
        kind: "lit",
        value: "2025-01-01",
        scalar: "date",
      }),
    });
    assert.deepEqual(byId.get("rejoined"), {
      id: "rejoined",
      op: "union",
      inputs: ["recent", "older"],
      mode: "all",
    });
    assert.deepEqual(byId.get("latest"), {
      id: "latest",
      op: "dedupe",
      input: "rejoined",
      partition_by: ["employee_id", "promotion_date"],
      order_by: [{ column: "to_level", direction: "desc" }],
      keep: "first",
    });
    assert.deepEqual(byId.get("seq"), {
      id: "seq",
      op: "window",
      input: "latest",
      partition_by: ["employee_id"],
      order_by: [{ column: "promotion_date", direction: "asc" }],
      functions: {
        prev_date: { fn: "lag", column: "promotion_date" },
        promo_seq: { fn: "row_number" },
      },
    });
    assert.deepEqual(byId.get("joined"), {
      id: "joined",
      op: "join",
      left: "by_org",
      right: "hc_by_org",
      join_type: "inner",
      on: [{ left: "org_name", right: "org_name" }],
      right_prefix: "hc_",
      org_attribution: { mode: "left" },
    });
    assert.deepEqual(byId.get("with_status"), {
      id: "with_status",
      op: "attach_survival",
      input: "gaps",
      source: "employment_survival",
      time: { mode: "at", point: clock },
      entity_col: "employee_id",
      right_prefix: "surv_",
    });
    assert.deepEqual(byId.get("pulse"), {
      id: "pulse",
      op: "survey_summarize",
      source: "enps_survey",
      time: { mode: "latest_on_or_before", point: clock },
      group_by: ["org_name"],
      measures: { respondents: { op: "count", title: "答卷数" } },
    });
    assert.deepEqual(byId.get("trimmed"), {
      id: "trimmed",
      op: "select",
      input: "rates",
      columns: [
        { column: "org_name" },
        { column: "promotions" },
        { column: "repeat_promotions" },
        { column: "avg_gap", as: "mean_gap_months" },
        { column: "promotion_rate" },
        { column: "still_active" },
        { column: "pulse_respondents", as: "respondents" },
      ],
    });
    assert.deepEqual(byId.get("ranked"), {
      id: "ranked",
      op: "sort_limit",
      input: "trimmed",
      order_by: [
        { column: "promotions", direction: "desc" },
        { column: "org_name", direction: "asc" },
      ],
      limit: 3,
    });
    const caller = compileHybridUnit(callerHybrid());
    assert.deepEqual(caller.nodes[0], {
      id: "c24",
      op: "call",
      unit_id: "promoted_retention",
      args: { promo_year: lit(2024) },
    });
  });

  test("scan time accepts the unified string, a binding object and shorthand aliases", () => {
    const scanOf = (step: Record<string, unknown>) =>
      compileHybridUnit({ steps: [{ id: "s", op: "scan", source: "promotions", ...step }] })
        .nodes[0];
    const during = {
      mode: "during",
      from: { kind: "start_of_year", of: clock },
      to: clock,
    };
    assert.deepEqual(scanOf({ time: "during(start_of_year(clock), clock)" }), {
      id: "s",
      op: "scan",
      source: "promotions",
      time: during,
    });
    assert.deepEqual(
      scanOf({ during: ["start_of_year(clock)", "clock"] }),
      scanOf({ time: during }),
    );
    assert.deepEqual(scanOf({ during: "start_of_year(clock), clock" }), scanOf({ time: during }));
    assert.deepEqual(
      scanOf({ latest_on_or_before: "clock" }),
      scanOf({ time: "latest_on_or_before(clock)" }),
    );
    assert.deepEqual(scanOf({ at: 2025 }), scanOf({ time: "at(2025)" }));
  });

  test("raw AnalysisUnit nodes and JSON-string payloads are accepted", () => {
    const raw = yearEndFulfillmentUnit();
    assert.deepEqual(compileHybridUnit(raw), parseUnit(raw));
    assert.deepEqual(compileHybridUnit(JSON.stringify(raw)), parseUnit(raw));
    assert.deepEqual(
      compileHybridUnit(JSON.stringify(JSON.stringify(allOpsHybrid))),
      compileHybridUnit(allOpsHybrid),
    );
    const { id: _, title: __, ...anonymous } = allOpsHybrid;
    const drafted = compileHybridUnit(anonymous);
    assert.equal(drafted.id, "draft_query");
    assert.equal(drafted.title, "探索分析");
    assert.deepEqual(unwrapJsonInput('{"a":1}', "x"), { a: 1 });
    assert.deepEqual(unwrapJsonInput({ a: 1 }, "x"), { a: 1 });
    assert.match(syntaxError(() => unwrapJsonInput("{oops", "query"), "").message, /query/);
  });

  test("structural problems report SYNTAX_ERROR on the offending step", () => {
    const withStep = (step: Record<string, unknown>) => () =>
      compileHybridUnit({
        steps: [{ id: "base", op: "scan", source: "promotions", time: "all_history" }, step],
      });
    const measure = syntaxError(
      withStep({ id: "agg", op: "aggregate", from: "base", measures: { n: "count(*) / 2" } }),
      "agg",
    );
    assert.match(measure.message, /结构化对象/);
    assert.match(measure.suggestion, /derive/);
    const win = syntaxError(
      withStep({ id: "w", op: "window", from: "base", functions: { p: "lag(promotion_date)" } }),
      "w",
    );
    assert.match(win.suggestion, /"fn": "lag"/);
    syntaxError(withStep({ id: "x", op: "pivot", from: "base" }), "x");
    syntaxError(withStep({ id: "x", op: "filter", from: "base", where: "a = 1", sql: "" }), "x");
    syntaxError(withStep({ id: "x", op: "filter", from: "base", input: "base", where: "a" }), "x");
    syntaxError(withStep({ id: "x", op: "filter", from: "base" }), "x");
    syntaxError(withStep({ id: "x", op: "filter", from: "base", where: "sum(a) > 1" }), "x");
    syntaxError(
      withStep({ id: "x", op: "derive", from: "base", cols: { y: { title: "?" } } }),
      "x",
    );
    syntaxError(withStep({ id: "x", op: "select", from: "base", cols: ["a as"] }), "x");
    syntaxError(
      withStep({ id: "x", op: "dedupe", from: "base", by: ["a"], order: ["a sideways"] }),
      "x",
    );
    syntaxError(
      withStep({
        id: "x",
        op: "left_join",
        left: "base",
        right: "base",
        on: ["a"],
        join_type: "inner",
      }),
      "x",
    );
    syntaxError(
      withStep({
        id: "x",
        op: "left_join",
        left: "base",
        right: "base",
        on: ["a"],
        horizon_guard: { anchor_col: "a", window: "18 weeks" },
      }),
      "x",
    );
    syntaxError(withStep({ id: "x", op: "scan", source: "promotions" }), "x");
    syntaxError(
      withStep({ id: "x", op: "scan", source: "promotions", at: "clock", time: "all_history" }),
      "x",
    );
    syntaxError(withStep({ op: "scan", source: "promotions", time: "all_history" }), "");
    syntaxError(() => compileHybridUnit({ steps: [], nodes: [] }), "");
    syntaxError(() => compileHybridUnit({ steps: [{ id: "a", op: "scan" }], query: 1 }), "");
    syntaxError(() => compileHybridSteps("not json"), "");
  });

  test("every broken step is reported in one pass", () => {
    try {
      compileHybridSteps([
        { id: "a", op: "filter", from: "x", where: "a =" },
        { id: "b", op: "aggregate", from: "a", measures: { n: "count" } },
      ]);
      assert.fail("expected KernelError");
    } catch (error) {
      assert.ok(error instanceof KernelError);
      assert.deepEqual(
        error.diagnostics.map((d) => d.node_id),
        ["a", "b"],
      );
    }
  });

  test("schema violations surface as graph diagnostics after compilation", () => {
    assert.throws(
      () =>
        compileHybridUnit({
          steps: [{ id: "a", op: "filter", from: "missing", where: "x = 1" }],
        }),
      (e: unknown) => e instanceof KernelError && e.diagnostics[0]!.code === "GRAPH_INVALID",
    );
  });
});

describe("fork patches", () => {
  test("all seven patch kinds compile from hybrid shorthand", () => {
    const patches = compileHybridPatches(
      JSON.stringify([
        { kind: "insert_filter", after: "leaves", id: "only_x", where: "leave_type = 'x'" },
        {
          kind: "insert_semi_join",
          after: "population",
          id: "promoted_population",
          right_steps: [{ id: "promoted", op: "scan", source: "promotions", time: "all_history" }],
          on: ["employee_id"],
          label: "仅晋升人员",
        },
        {
          kind: "insert_derive",
          after: "rate",
          id: "pct",
          cols: { turnover_pct: "turnover_rate * 100" },
        },
        { kind: "replace_param", param: "cutoff", default: 3 },
        { kind: "set_group_by", node: "hc_month", by: ["snapshot_month", "org_name"] },
        { kind: "set_org_attribution", node: "combined", org_attribution: "right" },
        {
          kind: "add_measure",
          node: "leavers",
          name: "leaver_events",
          measure: { op: "count", where: "leave_type IS NOT NULL" },
        },
      ]),
    );
    const expected: GraphPatch[] = [
      {
        kind: "insert_filter",
        after: "leaves",
        id: "only_x",
        predicate: bin("eq", col("leave_type"), lit("x")),
      },
      {
        kind: "insert_semi_join",
        after: "population",
        id: "promoted_population",
        right_nodes: [
          { id: "promoted", op: "scan", source: "promotions", time: { mode: "all_history" } },
        ],
        right: "promoted",
        on: [{ left: "employee_id", right: "employee_id" }],
        label: "仅晋升人员",
      },
      {
        kind: "insert_derive",
        after: "rate",
        id: "pct",
        columns: { turnover_pct: { expr: bin("*", col("turnover_rate"), lit(100)) } },
      },
      { kind: "replace_param", param: "cutoff", default: 3 },
      { kind: "set_group_by", node: "hc_month", group_by: ["snapshot_month", "org_name"] },
      { kind: "set_org_attribution", node: "combined", org_attribution: { mode: "right" } },
      {
        kind: "add_measure",
        node: "leavers",
        name: "leaver_events",
        measure: {
          op: "count",
          where: { kind: "unary", op: "is_not_null", arg: col("leave_type") },
        },
      },
    ];
    assert.deepEqual(patches, expected);
    const viaNodes = compileHybridPatches([
      {
        kind: "insert_semi_join",
        after: "population",
        id: "promoted_population",
        right_nodes: [
          { id: "promoted", op: "scan", source: "promotions", time: { mode: "all_history" } },
        ],
        right: "promoted",
        on: [{ left: "employee_id", right: "employee_id" }],
        label: "仅晋升人员",
      },
    ]);
    assert.deepEqual(viaNodes, [expected[1]]);
  });

  test("malformed patches fail with SYNTAX_ERROR", () => {
    syntaxError(() => compileHybridPatches({ kind: "insert_filter" }), "");
    syntaxError(() => compileHybridPatches([{ kind: "drop_node", node: "a" }]), "");
    syntaxError(() => compileHybridPatches([{ kind: "replace_param", param: "p" }]), "");
    syntaxError(
      () => compileHybridPatches([{ kind: "insert_filter", after: "a", id: "f", where: "x >" }]),
      "f",
    );
    syntaxError(
      () =>
        compileHybridPatches([{ kind: "add_measure", node: "agg", name: "m", measure: "sum(x)" }]),
      "agg",
    );
  });
});

async function execute(
  u: AnalysisUnit,
  viewer: ViewerContext,
  clockSpec: ClockSpec,
  registry: UnitRegistry = new UnitRegistry(),
  plugins: Record<string, PluginFn> = {},
): Promise<ExecutionResult> {
  const r = await executeUnit({
    instance: fx.instance,
    unit: u,
    catalog: fx.catalog,
    registry,
    viewer,
    clock: clockSpec,
    manifest: fx.manifest,
    plugins,
  });
  if (!r.ok) assert.fail(JSON.stringify(r.diagnostics, null, 2));
  return r.result;
}

const sortedRows = (r: ExecutionResult) =>
  plain(r.rows)
    .map((row) => JSON.stringify(row))
    .toSorted();

async function assertRoundTripParity(
  u: AnalysisUnit,
  viewer: ViewerContext,
  clockSpec: ClockSpec,
  registry?: UnitRegistry,
  plugins?: Record<string, PluginFn>,
): Promise<ExecutionResult> {
  const hybrid = JSON.parse(JSON.stringify(formatHybridUnit(u)));
  for (const step of hybrid.steps) {
    if (step.op === "scan") assert.equal(typeof step.time, "string", step.id);
    if (step.op === "filter") assert.equal(typeof step.where, "string", step.id);
    assert.notEqual(step.op, "join", "joins use the typed join shorthand");
  }
  const back = compileHybridUnit(hybrid);
  assert.deepEqual(JSON.parse(JSON.stringify(back)), JSON.parse(JSON.stringify(parseUnit(u))));
  const original = await execute(u, viewer, clockSpec, registry, plugins);
  const restored = await execute(back, viewer, clockSpec, registry, plugins);
  assert.equal(restored.sql, original.sql);
  assert.deepEqual(sortedRows(restored), sortedRows(original));
  assert.deepEqual(restored.meta.censored_counts, original.meta.censored_counts);
  assert.ok(original.rows.length > 0, `${u.id} returned rows`);
  return original;
}

const YEAR_RANGE: ClockSpec = { kind: "range", from: "2026-01", to: "2026-12", grain: "month" };
const NOV: ClockSpec = { kind: "point", at: "2026-11" };

describe("lossless round-trip with DuckDB parity", () => {
  test("scenario 1: year-end headcount fulfillment", async () => {
    await assertRoundTripParity(yearEndFulfillmentUnit(), VIEWERS.all, YEAR_RANGE);
  });

  test("scenario 2: promoted cohort split and 18-month retention", async () => {
    await assertRoundTripParity(cohortSplitUnit(), VIEWERS.deptA, NOV);
    const r = await assertRoundTripParity(retention18mUnit(), VIEWERS.deptA, {
      kind: "point",
      at: "2026-12",
    });
    assert.ok(r.meta.censored_counts.length > 0);
  });

  test("scenario 3: org structure health joined with department eNPS", async () => {
    await assertRoundTripParity(orgHealthUnit(), VIEWERS.all, { kind: "point", at: "2026-09" });
  });

  test("scenario 4: offer funnel", async () => {
    await assertRoundTripParity(offerFunnelUnit(), VIEWERS.all, YEAR_RANGE);
  });

  test("scenario 5: certified, forked, crystallized and called units", async () => {
    const registry = sealedRegistry();
    const certified = registry.resolve("ytd_voluntary_turnover_rate")!;
    await assertRoundTripParity(certified, VIEWERS.all, NOV, registry);
    const patches = compileHybridPatches([
      {
        kind: "insert_semi_join",
        after: "population",
        id: "promoted_population",
        right_steps: [
          {
            id: "promoted",
            op: "scan",
            source: "promotions",
            time: "all_history",
            label: "晋升记录",
          },
        ],
        on: ["employee_id"],
        label: "仅晋升人员",
      },
    ]);
    const derived = fork(certified.id, patches, registry, {
      id: "ytd_turnover_promoted",
      title: "晋升人员 YTD 主动离职率",
    });
    const result = await assertRoundTripParity(derived, VIEWERS.all, NOV, registry);
    assert.equal(result.narrative.trust_badge, "derived");
    assert.match(diffUnits(certified, derived, registry).summary, /仅变更 1 处/);
    await assertRoundTripParity(
      registry.resolve("promoted_retention")!,
      VIEWERS.all,
      NOV,
      registry,
    );
    await assertRoundTripParity(compileHybridUnit(callerHybrid()), VIEWERS.all, NOV, registry);
  });

  test("all fourteen operators survive the round trip", async () => {
    const u = compileHybridUnit(allOpsHybrid);
    const caller = compileHybridUnit(callerHybrid());
    const ops = new Set([...u.nodes, ...caller.nodes].map((n) => n.op));
    assert.equal(ops.size, 14);
    const r = await assertRoundTripParity(u, VIEWERS.all, NOV, new UnitRegistry(), {
      size_band: sizeBand,
    });
    assert.ok(r.rows.length > 0 && r.rows.length <= 3);
    assert.deepEqual(
      r.columns.map((c) => c.key),
      Object.keys(PLUGIN_SCHEMA),
    );
  });

  test("formatted units use the canonical concise shape", () => {
    const h = formatHybridUnit(retention18mUnit());
    const byId = new Map(h.steps.map((s) => [s.id, s]));
    assert.deepEqual(byId.get("promo"), {
      id: "promo",
      op: "scan",
      source: "promotions",
      time: "during(start_of_year(clock - 1 year), end_of_year(clock - 1 year))",
    });
    assert.deepEqual(byId.get("cohort"), {
      id: "cohort",
      op: "dedupe",
      from: "promo",
      by: ["employee_id"],
      order: ["promotion_date desc"],
      keep: "first",
    });
    assert.deepEqual(byId.get("checkpoint"), {
      id: "checkpoint",
      op: "derive",
      from: "cohort",
      cols: {
        check_month: { expr: "date_trunc('month', promotion_date + 18 month)", title: "观测月份" },
      },
    });
    assert.deepEqual(byId.get("joined"), {
      id: "joined",
      op: "attach_survival",
      from: "checkpoint",
      source: "employment_survival",
      time: "all_history",
      entity_col: "employee_id",
      extra_on: ["check_month = status_month"],
      right_prefix: "s_",
      horizon_guard: {
        anchor_col: "promotion_date",
        window: "18 month",
        policy: "exclude_immature",
      },
    });
    const ytd = formatHybridUnit(ytdTurnoverUnit());
    assert.deepEqual(
      ytd.steps.find((s) => s.id === "voluntary"),
      { id: "voluntary", op: "filter", from: "leaves", where: "leave_type IN ('voluntary')" },
    );
  });

  test("ASTs without an exact text form are kept as objects", () => {
    const untypedDate: Expr = bin("eq", col("d"), lit("2025-01-01"));
    const u = unit(
      "edge",
      [
        { id: "s", op: "scan", source: "promotions", time: { mode: "all_history" } },
        { id: "f", op: "filter", input: "s", predicate: untypedDate },
        {
          id: "c",
          op: "call",
          unit_id: "other",
          args: {
            label_text: lit("clock"),
            as_of: { kind: "param_ref", param: "as_of" },
            fixed: { kind: "literal_month", value: "2025-03" },
            forward: { kind: "param", name: "codes" },
          },
        },
      ],
      "f",
    );
    const h = formatHybridUnit(u);
    const filter = h.steps.find((s) => s.id === "f");
    assert.deepEqual(filter && "where" in filter ? filter.where : undefined, untypedDate);
    const call = h.steps.find((s) => s.id === "c");
    assert.deepEqual(call && "args" in call ? call.args : undefined, {
      label_text: lit("clock"),
      as_of: { kind: "param_ref", param: "as_of" },
      fixed: "'2025-03'",
      forward: "param(codes)",
    });
    assert.deepEqual(compileHybridUnit(JSON.parse(JSON.stringify(h))), parseUnit(u));
  });
});

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "../src");

/** Follows relative imports from `entry` and returns every non-relative specifier reached. */
function externalImports(entry: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const code = readFileSync(join(SRC_DIR, file), "utf8");
    for (const m of code.matchAll(
      /(?:^|\n)\s*(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)"|import\s*\(\s*"([^"]+)"\s*\)|(?:^|\n)\s*import\s+"([^"]+)"/g,
    )) {
      const spec = (m[1] ?? m[2] ?? m[3])!;
      if (spec.startsWith("./")) visit(spec.slice(2));
      else found.set(spec, [...(found.get(spec) ?? []), file]);
    }
  };
  visit(entry);
  return found;
}

const isServerOnly = (spec: string) => spec.startsWith("node:") || spec.startsWith("@duckdb/");

describe("browser-safe protocol subpath", () => {
  test("the scanner detects server-only imports reachable from the root barrel", () => {
    const root = [...externalImports("index.ts").keys()];
    assert.ok(root.includes("@duckdb/node-api"));
    assert.ok(root.includes("node:crypto"));
  });

  test("@pa/kernel/protocol reaches no node:* or DuckDB import", () => {
    const reached = externalImports("protocol.ts");
    const offenders = [...reached].filter(([spec]) => isServerOnly(spec));
    assert.deepEqual(offenders, []);
    assert.deepEqual([...reached.keys()], ["zod"]);
  });

  test("the package exports the protocol subpath", () => {
    const pkg = JSON.parse(readFileSync(join(SRC_DIR, "../package.json"), "utf8"));
    assert.deepEqual(pkg.exports["./protocol"], {
      types: "./src/protocol.ts",
      bun: "./src/protocol.ts",
      default: "./dist/protocol.js",
    });
  });

  test("the Crystal-Box payload contract accepts real executions and rejects tampering", async () => {
    const registry = sealedRegistry();
    const certified = registry.resolve("ytd_voluntary_turnover_rate")!;
    const derived = fork(
      certified.id,
      compileHybridPatches([
        {
          kind: "insert_filter",
          after: "leaves",
          id: "only_voluntary",
          where: "leave_type = 'voluntary'",
        },
      ]),
      registry,
      { id: "ytd_copy", title: "YTD 副本" },
    );
    const result = await execute(derived, VIEWERS.all, NOV, registry);
    const diff = summarizeDiff(diffUnits(certified, derived, registry));
    assert.equal(diff.changed, true);
    assert.equal(diff.changes.length, 1);
    const payload: CrystalBoxPayload = {
      run_id: "run_1",
      trust_badge: "derived",
      unit_id: derived.id,
      unit_version: derived.version,
      title: derived.title,
      clock: NOV,
      publication_version: fx.manifest.vintage,
      effective_watermarks: result.meta.effective_watermarks,
      columns: result.columns,
      rows: result.rows,
      meta: result.meta,
      narrative: result.narrative,
      diff,
      hybrid_unit: formatHybridUnit(derived),
      params: {},
      param_defs: derived.params,
      can_drilldown: false,
    };
    const roundTripped = JSON.parse(JSON.stringify(payload));
    assert.deepEqual(CrystalBoxPayloadSchema.parse(roundTripped), roundTripped);
    assert.equal(
      CrystalBoxPayloadSchema.safeParse({ ...roundTripped, trust_badge: "official" }).success,
      false,
    );
    assert.equal(
      CrystalBoxPayloadSchema.safeParse({
        ...roundTripped,
        hybrid_unit: { steps: [{ op: "scan" }] },
      }).success,
      false,
    );
    assert.equal(CrystalBoxPayloadSchema.safeParse({ ...roundTripped, leaked: 1 }).success, false);
  });
});

describe("v3_universal workspace instructions", () => {
  const build = (viewer: ViewerContext) =>
    buildWorkspaceInstructions({
      catalog: fx.catalog,
      certified_units: [ytdTurnoverUnit()],
      viewer,
      watermarks: fx.manifest.watermarks,
    });
  const layers = (text: string) => {
    const starts = INSTRUCTION_LAYER_HEADINGS.map((h) => text.indexOf(h));
    assert.ok(
      starts.every((s, i) => s >= 0 && (i === 0 || s > starts[i - 1]!)),
      "layers in order",
    );
    return starts.map((s, i) => text.slice(s, starts[i + 1] ?? text.length));
  };
  const datasetNames = [
    ...Object.keys(fx.catalog.sources),
    ...Object.values(fx.catalog.sources).flatMap((s) => Object.keys(s.columns)),
    ytdTurnoverUnit().id,
  ];
  const leaks = (text: string) =>
    [...new Set(datasetNames)].filter((name) =>
      new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(text),
    );

  test("layers 1 and 2 are dataset-agnostic while layer 3 carries the runtime catalog", () => {
    const [l1, l2, l3] = layers(build(VIEWERS.all));
    assert.deepEqual(leaks(l1!), []);
    assert.deepEqual(leaks(l2!), []);
    assert.ok(leaks(l3!).length > 10, "the leak detector recognizes dataset names");
    assert.equal(build(VIEWERS.all), build(VIEWERS.all));
    assert.equal(
      layers(build(VIEWERS.admin))[0]! + layers(build(VIEWERS.admin))[1]!,
      l1! + l2!,
      "layers 1-2 never vary with the viewer",
    );
  });

  test("layer 1 teaches the unified scan time, all authorable operators and patch shapes", () => {
    const [l1] = layers(build(VIEWERS.all));
    assert.match(l1!, /"time": "at\(clock\)"/);
    for (const op of [
      "scan",
      "survey_summarize",
      "attach_survival",
      "call",
      "filter",
      "select",
      "derive",
      "dedupe",
      "left_join",
      "semi_join",
      "anti_join",
      "inner_join",
      "window",
      "aggregate",
      "union",
      "sort_limit",
    ])
      assert.ok(l1!.includes(`\`${op}\``), op);
    assert.ok(!l1!.includes("transform_plugin"));
    for (const kind of [
      "insert_filter",
      "insert_semi_join",
      "insert_derive",
      "replace_param",
      "set_group_by",
      "set_org_attribution",
      "add_measure",
    ])
      assert.ok(l1!.includes(`"kind": "${kind}"`), kind);
    assert.match(l1!, /结构模式 A/);
    assert.match(l1!, /结构模式 B/);
  });

  test("layer 2 states the governance axioms and the explicit refusal discipline", () => {
    const [, l2] = layers(build(VIEWERS.all));
    for (const code of [
      "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
      "IDENTITY_LEAK_FORBIDDEN",
      "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
      "ORG_ATTRIBUTION_AMBIGUOUS",
      "ADDITIVITY_VIOLATION",
      "SENSITIVITY_UNAUTHORIZED",
    ])
      assert.ok(l2!.includes(code), code);
    assert.match(l2!, /horizon_guard/);
    assert.match(l2!, /明确拒绝，逐条列出全部阻断原因/);
    assert.match(l2!, /未经用户确认，不得自动执行用户未要求的降级查询/);
  });

  test("layer 3 withholds PII and flags unauthorized sensitivity for restricted viewers", () => {
    const [, , restricted] = layers(build(VIEWERS.deptA));
    assert.match(restricted!, /`employee_name`：不可用（实名列/);
    assert.ok(!restricted!.includes("姓名"));
    assert.match(restricted!, /`candidate_name`：不可用/);
    assert.match(restricted!, /`perf_rating`：string，绩效等级 · 敏感域 restricted_perf（未授权/);
    assert.match(restricted!, /`employee_id`：string，员工 · 实体键（employee），仅可关联/);
    assert.match(restricted!, /部门路径 \/1\/10\/ 及其下级/);
    assert.match(restricted!, /默认纳入规则（scan 时自动生效）：`employee_type = 'regular'`/);
    assert.match(restricted!, /数据水位：2026-09-18/);
    assert.match(restricted!, /安全切片维度：`department_id`、`org_name`/);
    assert.match(restricted!, /`ytd_voluntary_turnover_rate` v1 · YTD主动离职率/);
    assert.match(restricted!, /`hc_month`\(aggregate；分组 snapshot_month；指标 headcount\)/);
    const [, , admin] = layers(build(VIEWERS.admin));
    assert.match(admin!, /`employee_name`：string，姓名 · 实名列/);
    assert.match(admin!, /敏感域 restricted_perf(?!（未授权)/);
    assert.ok(!admin!.includes("仅可关联"));
  });
});

test("browser protocol exposes the data-independent exploration guide and clock helpers", () => {
  assert.equal(protocol.buildExploreGuide, buildExploreGuide);
  assert.deepEqual(protocol.parseClockShorthand("latest"), {
    kind: "clock",
    clock: { kind: "latest" },
  });
  assert.deepEqual(protocol.shiftComparisonClock(["2026-01"], "mom"), {
    kind: "point",
    at: "2025-12",
  });
  const guide = buildExploreGuide();
  const [syntax, axioms] = guide.split(INSTRUCTION_LAYER_HEADINGS[1]);
  assert.ok(syntax?.startsWith(INSTRUCTION_LAYER_HEADINGS[0]));
  assert.match(syntax!, /catalog.*unfold.*保留未改动步骤的 `id`.*define_metric.*based_on.*Diff/);
  for (const name of [
    "13 个可编写算子",
    "at(clock)",
    "during(",
    "all_history",
    "latest_on_or_before",
    "结构模式 A",
    "结构模式 B",
    "结构模式 C",
  ])
    assert.ok(syntax!.includes(name), name);
  assert.equal(axioms?.match(/^\d+\. \*\*/gm)?.length, 14);
  assert.match(axioms!, /retry_with_fix/);
  assert.match(axioms!, /stop_and_explain/);
  assert.doesNotMatch(guide, /Layer 3|fork|patches|insert_filter|insert_derive|analyze/);
});

test("handoff routes slicing and comparisons to query and structural changes through define_metric", () => {
  const prompt = protocol.agentHandoffPrompt({
    run_id: "run_42",
    title: "分析",
    trust_badge: "certified",
    unit_id: "population",
    unit_version: "1",
    clock: { kind: "latest" },
    params: {},
  });
  assert.match(prompt, /run_42/);
  assert.match(prompt, /切片.*趋势.*对比.*query.*define_metric.*query/);
  assert.doesNotMatch(prompt, /analyze|fork|compose/);
});
