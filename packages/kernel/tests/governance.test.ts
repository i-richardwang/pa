import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import {
  defineCatalog,
  DIAGNOSTIC_CODES,
  compileGraph,
  compileHybridUnit,
  executeUnit,
  KernelError,
  parseExpr,
  typeCheck,
  UnitRegistry,
  type AnalysisUnit,
  type ClockSpec,
  type DiagnosticCode,
  type Expr,
  type GraphNode,
  type KernelDiagnostic,
  type PluginFn,
  type ViewerContext,
} from "../src/index.ts";
import {
  buildFixture,
  catalogFor,
  clock,
  col,
  eq,
  lit,
  orgHealthUnit,
  plain,
  shift,
  unit,
  VIEWERS,
  ytdTurnoverUnit,
} from "./fixture.ts";

const fx = await buildFixture();
after(() => fx.cleanup());

const NOV: ClockSpec = { kind: "point", at: "2026-11" };
const seen = new Set<DiagnosticCode>();

function check(
  u: AnalysisUnit,
  viewer: ViewerContext = VIEWERS.all,
  extra: { clock?: ClockSpec; params?: Record<string, unknown>; plugin_ids?: string[] } = {},
) {
  return typeCheck({
    unit: u,
    catalog: fx.catalog,
    registry: new UnitRegistry(),
    viewer,
    clock: extra.clock ?? NOV,
    manifest: fx.manifest,
    params: extra.params,
    plugin_ids: extra.plugin_ids,
  });
}

function expectCode(
  result: { ok: true } | { ok: false; diagnostics: KernelDiagnostic[] },
  code: DiagnosticCode,
  nodeId?: string,
) {
  assert.equal(result.ok, false, `expected ${code}`);
  if (result.ok) return;
  const hit = result.diagnostics.find(
    (d) => d.code === code && (nodeId === undefined || d.node_id === nodeId),
  );
  assert.ok(
    hit,
    `expected ${code}${nodeId ? ` at ${nodeId}` : ""}, got ${JSON.stringify(result.diagnostics)}`,
  );
  assert.ok(/[一-鿿]/.test(hit.message), "message must be actionable Chinese");
  assert.ok(hit.suggestion.length > 0);
  seen.add(code);
}

function expectOk(result: { ok: boolean; diagnostics?: KernelDiagnostic[] }) {
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
}

function caught(fn: () => unknown): { ok: false; diagnostics: KernelDiagnostic[] } {
  try {
    fn();
  } catch (error) {
    if (error instanceof KernelError) return { ok: false, diagnostics: error.diagnostics };
    throw error;
  }
  assert.fail("expected a KernelError");
}

const scan = (
  id: string,
  source: string,
  time: GraphNode & { op: "scan" } extends { time: infer T } ? T : never = {
    mode: "at",
    point: clock,
  },
): GraphNode => ({
  id,
  op: "scan",
  source,
  time,
});
const agg = (
  id: string,
  input: string,
  group_by: string[],
  measures: Record<string, object>,
): GraphNode => ({ id, op: "aggregate", input, group_by, measures }) as GraphNode;
const count = { n: { op: "count" } };
const filter = (id: string, input: string, predicate: Expr): GraphNode => ({
  id,
  op: "filter",
  input,
  predicate,
});

describe("graph and reference diagnostics", () => {
  test("structural errors: duplicate ids, unknown sources, params, types, clocks", () => {
    expectCode(
      check(unit("dup", [scan("a", "staff_snapshot"), scan("a", "promotions")], "a")),
      "GRAPH_INVALID",
    );
    expectCode(check(unit("unk", [scan("a", "payroll")], "a")), "REFERENCE_UNKNOWN", "a");
    expectCode(
      check(
        unit(
          "p",
          [
            scan("a", "promotions", { mode: "at", point: { kind: "param_ref", param: "as_of" } }),
            agg("b", "a", [], count),
          ],
          "b",
          {
            params: [{ name: "as_of", type: "date", title: "截止日" }],
          },
        ),
      ),
      "PARAM_INVALID",
    );
    expectCode(
      check(
        unit(
          "t",
          [
            scan("a", "staff_snapshot"),
            {
              id: "b",
              op: "derive",
              input: "a",
              columns: {
                x: { expr: { kind: "binary", op: "+", left: col("employee_type"), right: lit(1) } },
              },
            },
            agg("c", "b", [], { s: { op: "sum", column: "x" } }),
          ],
          "c",
        ),
      ),
      "TYPE_MISMATCH",
      "b",
    );
    expectCode(
      check(
        unit("clk", [scan("a", "staff_snapshot"), agg("b", "a", [], count)], "b"),
        VIEWERS.all,
        {
          clock: { kind: "range", from: "2026-12", to: "2026-01", grain: "month" },
        },
      ),
      "CLOCK_INVALID",
    );
  });

  test("scan bindings cannot be event-relative", () => {
    const u = unit(
      "ev",
      [
        scan("a", "promotions", {
          mode: "at",
          point: { kind: "event_col", column: "promotion_date" },
        }),
        agg("b", "a", [], count),
      ],
      "b",
    );
    expectCode(check(u), "TIME_BINDING_INVALID", "a");
  });

  test("colliding right-side columns require a prefix", () => {
    const u = unit(
      "conflict",
      [
        scan("a", "staff_snapshot"),
        scan("b", "promotions", { mode: "all_history" }),
        {
          id: "j",
          op: "join",
          left: "a",
          right: "b",
          join_type: "inner",
          on: [{ left: "employee_id", right: "employee_id" }],
          org_attribution: { mode: "left" },
        },
        agg("c", "j", [], count),
      ],
      "c",
    );
    expectCode(check(u), "COLUMN_CONFLICT", "j");
  });

  test("catalog role semantics are validated at load", () => {
    const paths = fx.paths;
    const base = catalogFor(paths);
    const survival = base.sources.employment_survival!;
    expectCode(
      caught(() =>
        defineCatalog({
          sources: {
            ...base.sources,
            employment_survival: {
              ...survival,
              columns: {
                ...survival.columns,
                department_id: { scalar: "string", title: "当前部门" },
              },
            },
          },
        }),
      ),
      "CATALOG_INVALID",
    );
    expectCode(
      caught(() =>
        defineCatalog({
          sources: {
            ...base.sources,
            enps_survey: { ...base.sources.enps_survey!, privacy_tier: "governed_business" },
          },
        }),
      ),
      "CATALOG_INVALID",
    );
    const snap = base.sources.staff_snapshot!;
    expectCode(
      caught(() =>
        defineCatalog({
          sources: {
            ...base.sources,
            staff_snapshot: {
              ...snap,
              columns: {
                ...snap.columns,
                employee_id: { ...snap.columns.employee_id!, pii: true },
              },
            },
          },
        }),
      ),
      "CATALOG_INVALID",
    );
  });
});

describe("axiom 1: identity and pseudonym soundness", () => {
  test("PII columns are withheld at scan without drill-down", () => {
    const u = unit(
      "pii",
      [scan("a", "staff_snapshot"), agg("b", "a", ["employee_name"], count)],
      "b",
    );
    expectCode(check(u), "PII_UNAUTHORIZED", "b");
    expectOk(check(u, VIEWERS.admin));
  });

  test("pseudonyms never reach outputs, final groupings, sorts or value predicates", () => {
    const rows = unit("rows", [scan("a", "promotions", { mode: "all_history" })], "a");
    expectCode(check(rows), "IDENTITY_LEAK_FORBIDDEN", "a");
    expectOk(check(rows, VIEWERS.admin));
    const grouped = unit(
      "grouped",
      [scan("a", "promotions", { mode: "all_history" }), agg("b", "a", ["employee_id"], count)],
      "b",
    );
    expectCode(check(grouped), "IDENTITY_LEAK_FORBIDDEN", "b");
    const sorted = unit(
      "sorted",
      [
        scan("a", "promotions", { mode: "all_history" }),
        agg("b", "a", ["org_name"], count),
        {
          id: "c",
          op: "sort_limit",
          input: "a",
          order_by: [{ column: "employee_id", direction: "asc" }],
          limit: 3,
        },
      ],
      "b",
    );
    expectCode(check(sorted), "IDENTITY_LEAK_FORBIDDEN", "c");
    const probe = unit(
      "probe",
      [
        scan("a", "staff_snapshot"),
        filter("b", "a", eq(col("employee_id"), lit("E0001"))),
        agg("c", "b", [], count),
      ],
      "c",
    );
    expectCode(check(probe), "IDENTITY_LEAK_FORBIDDEN", "b");
  });

  test("pseudonyms remain usable for joins, partitions, distinct counts and null checks", () => {
    const u = unit(
      "allowed",
      [
        scan("a", "staff_snapshot"),
        scan("p", "promotions", { mode: "all_history" }),
        {
          id: "d",
          op: "dedupe",
          input: "p",
          partition_by: ["employee_id"],
          order_by: [{ column: "promotion_date", direction: "desc" }],
          keep: "first",
        },
        {
          id: "w",
          op: "window",
          input: "a",
          partition_by: ["manager_id"],
          order_by: [{ column: "management_level", direction: "asc" }],
          functions: { rank_in_team: { fn: "row_number" } },
        },
        {
          id: "j",
          op: "join",
          left: "w",
          right: "d",
          join_type: "semi",
          on: [{ left: "employee_id", right: "employee_id" }],
        },
        filter("f", "j", { kind: "unary", op: "is_not_null", arg: col("manager_id") }),
        agg("g", "f", ["org_name"], { people: { op: "count_distinct", column: "employee_id" } }),
      ],
      "g",
    );
    expectOk(check(u));
  });
});

const pulse = (
  id: string,
  group_by: string[],
  measures: Record<string, object>,
  extra: Record<string, unknown> = {},
): GraphNode =>
  ({
    id,
    op: "survey_summarize",
    source: "enps_survey",
    time: { mode: "latest_on_or_before", point: clock },
    group_by,
    measures,
    ...extra,
  }) as GraphNode;
const ENPS_MEASURES = {
  respondents: { op: "count_distinct", column: "response_id" },
  promoters: {
    op: "count",
    where: { kind: "binary", op: "gte", left: col("score"), right: lit(9) },
  },
  detractors: {
    op: "count",
    where: { kind: "binary", op: "lte", left: col("score"), right: lit(6) },
  },
};
const enpsScore: GraphNode = {
  id: "d",
  op: "derive",
  input: "a",
  columns: {
    enps: {
      expr: {
        kind: "binary",
        op: "safe_div",
        left: {
          kind: "binary",
          op: "*",
          left: { kind: "binary", op: "-", left: col("promoters"), right: col("detractors") },
          right: lit(100),
        },
        right: col("respondents"),
      },
    },
  },
};

describe("axiom 2: anonymous domain isolation", () => {
  const join = (right: string, l: string, r: string): GraphNode => ({
    id: "j",
    op: "join",
    left: "s",
    right,
    join_type: "inner",
    on: [{ left: l, right: r }],
    right_prefix: "e_",
    org_attribution: { mode: "left" },
  });
  test("anonymous cohorts never meet per-person rows, whatever the key", () => {
    for (const [l, r] of [
      ["department_id", "employee_id"],
      ["department_id", "department_id"],
    ] as const) {
      const u = unit(
        "leak",
        [pulse("s", ["department_id"], count), scan("e", "staff_snapshot"), join("e", l, r)],
        "j",
      );
      expectCode(check(u), "ANONYMOUS_ENTITY_JOIN_FORBIDDEN", "j");
    }
    const unioned = unit(
      "leak_union",
      [
        pulse("s", ["department_id"], count),
        scan("e", "staff_snapshot"),
        { id: "u", op: "union", inputs: ["s", "e"], mode: "all" },
      ],
      "u",
    );
    expectCode(check(unioned), "ANONYMOUS_ENTITY_JOIN_FORBIDDEN", "u");
    const attached = unit(
      "leak_attach",
      [
        pulse("s", ["department_id"], count),
        {
          id: "v",
          op: "attach_survival",
          input: "s",
          source: "employment_survival",
          time: { mode: "at", point: clock },
          entity_col: "department_id",
        },
      ],
      "v",
    );
    expectCode(check(attached), "ANONYMOUS_ENTITY_JOIN_FORBIDDEN", "v");
  });

  test("shared non-personal keys join cleanly at the cohort layer", () => {
    const u = unit(
      "legal",
      [
        pulse("s", ["department_id"], count),
        scan("e", "staff_snapshot"),
        agg("hc", "e", ["department_id"], {
          headcount: { op: "count_distinct", column: "employee_id", quantity: "stock" },
        }),
        join("hc", "department_id", "department_id"),
      ],
      "j",
    );
    expectOk(check(u));
    expectOk(check(orgHealthUnit()));
  });
});

describe("axiom 3: two-tier anti-differencing", () => {
  const filtered = (where: Expr) =>
    unit("f", [pulse("a", ["department_id"], count, { where })], "a");
  const or = (left: Expr, right: Expr): Expr => ({ kind: "binary", op: "or", left, right });
  test("only equality and enumeration filters on safe dimensions are allowed", () => {
    const forbidden: Expr[] = [
      { kind: "binary", op: "neq", left: col("department_id"), right: lit("D10") },
      { kind: "unary", op: "not", arg: eq(col("department_id"), lit("D10")) },
      or(eq(col("org_name"), lit("Org A")), {
        kind: "binary",
        op: "gt",
        left: col("score"),
        right: lit(5),
      }),
      or(eq(col("org_name"), lit("Org A")), eq(col("department_id"), lit("D20"))),
      eq(col("tenure_band"), lit("0-1y")),
    ];
    for (const p of forbidden)
      expectCode(check(filtered(p)), "STRICT_ANONYMOUS_FILTER_FORBIDDEN", "a");
    expectOk(
      check(
        filtered({
          kind: "binary",
          op: "and",
          left: { kind: "in_set", arg: col("department_id"), values: [lit("D10"), lit("D11")] },
          right: {
            kind: "binary",
            op: "gte",
            left: col("wave_date"),
            right: { kind: "time_eval", time: shift(clock, -12, "month") },
          },
        }),
      ),
    );
    expectOk(
      check(filtered(or(eq(col("org_name"), lit("Org A")), eq(col("org_name"), lit("Org B"))))),
    );
  });

  test("conditional measures cannot re-slice anonymous cells even via derived answers", () => {
    const u = unit(
      "sub_cell",
      [
        pulse("a", ["org_name"], {
          n: { op: "count", where: eq(col("department_id"), lit("D12")) },
        }),
      ],
      "a",
    );
    expectCode(check(u), "STRICT_ANONYMOUS_FILTER_FORBIDDEN", "a");
    const derivedBypass = unit(
      "derived_sub_cell",
      [
        pulse(
          "a",
          ["org_name"],
          { n: { op: "count", where: eq(col("dept_flag"), lit(1)) } },
          {
            answer_derive: {
              dept_flag: {
                expr: {
                  kind: "case_when",
                  branches: [{ when: eq(col("department_id"), lit("D12")), result: lit(1) }],
                  else: lit(0),
                },
                quantity: "flow",
              },
            },
          },
        ),
      ],
      "a",
    );
    expectCode(check(derivedBypass), "STRICT_ANONYMOUS_FILTER_FORBIDDEN", "a");
  });

  test("grouping is limited to safe dimensions and waves", () => {
    expectCode(
      check(unit("g", [pulse("a", ["tenure_band"], count)], "a")),
      "STRICT_ANONYMOUS_GROUP_FORBIDDEN",
      "a",
    );
    expectOk(
      check(
        unit(
          "g",
          [pulse("a", ["wave_date", "department_id"], count, { time: { mode: "all_history" } })],
          "a",
        ),
      ),
    );
  });

  test("anonymous rows are never readable outside survey_summarize", () => {
    const u = unit("raw", [scan("s", "enps_survey", { mode: "all_history" })], "s");
    expectCode(check(u), "STRICT_ANONYMOUS_FILTER_FORBIDDEN", "s");
  });

  test("aggregated cohorts never meet raw entity rows", () => {
    const u = unit(
      "mixed",
      [
        scan("e", "staff_snapshot"),
        agg("a", "e", ["department_id"], count),
        {
          id: "j",
          op: "join",
          left: "e",
          right: "a",
          join_type: "left",
          on: [{ left: "department_id", right: "department_id" }],
          right_prefix: "a_",
        },
      ],
      "j",
    );
    expectCode(check(u), "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", "j");
  });
});

describe("axiom 4: dual-layer transfer-safe organization RLS", () => {
  const attach = (input: string, entity_col = "employee_id", source = "employment_survival") =>
    ({
      id: "v",
      op: "attach_survival",
      input,
      source,
      time: { mode: "at", point: clock },
      entity_col,
      right_prefix: "x_",
    }) as GraphNode;
  test("the global survival stream is only reachable from an RLS-scoped entity anchor", () => {
    expectCode(
      check(unit("alone", [scan("v", "employment_survival")], "v")),
      "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
      "v",
    );
    const promo = scan("p", "promotions", { mode: "all_history" });
    const distinct = agg("a", "v", [], { n: { op: "count_distinct", column: "employee_id" } });
    const anchored = (...nodes: GraphNode[]) => unit("j", [promo, ...nodes, distinct], "a");
    expectCode(
      check(anchored(agg("c", "p", ["org_name"], count), attach("c", "org_name"))),
      "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
      "v",
    );
    expectCode(check(anchored(attach("p", "org_name"))), "SURVIVAL_REQUIRES_SCOPED_ANCHOR", "v");
    expectCode(
      check(anchored(attach("p", "employee_id", "staff_snapshot"))),
      "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
      "v",
    );
    expectOk(check(anchored(attach("p"))));
  });

  test("scoped scans filter at the boundary and an empty grant yields no rows", async () => {
    const u = unit(
      "orgs",
      [
        scan("a", "staff_snapshot"),
        agg("b", "a", ["org_name"], { n: { op: "count_distinct", column: "employee_id" } }),
      ],
      "b",
    );
    const run = (viewer: ViewerContext) =>
      executeUnit({
        instance: fx.instance,
        unit: u,
        catalog: fx.catalog,
        registry: new UnitRegistry(),
        viewer,
        clock: NOV,
        manifest: fx.manifest,
      });
    const deptA = await run(VIEWERS.deptA);
    assert.ok(deptA.ok);
    assert.deepEqual(deptA.ok && plain(deptA.result.rows).map((r) => r.org_name), ["Org A"]);
    assert.match(deptA.ok ? deptA.result.sql : "", /starts_with\(s\."dept_path", \$\d+\)/);
    assert.doesNotMatch(deptA.ok ? deptA.result.sql : "", /\/1\/10\//);
    const none = await run({ ...VIEWERS.deptA, viewer_id: "nobody", authorized_dept_paths: [] });
    assert.ok(none.ok);
    assert.deepEqual(none.ok && none.result.rows, []);
  });
});

describe("axiom 5: multi-temporal org attribution", () => {
  const u = (attribution?: "left" | "right") =>
    unit(
      "attr",
      [
        scan("p", "promotions", { mode: "all_history" }),
        scan("s", "staff_snapshot"),
        {
          id: "j",
          op: "join",
          left: "p",
          right: "s",
          join_type: "left",
          on: [{ left: "employee_id", right: "employee_id" }],
          right_prefix: "now_",
          ...(attribution ? { org_attribution: { mode: attribution } } : {}),
        },
        agg("a", "j", ["org_name"], { n: { op: "count_distinct", column: "employee_id" } }),
      ],
      "a",
    );
  test("joining two differently attributed branches requires an explicit choice", () => {
    expectCode(check(u()), "ORG_ATTRIBUTION_AMBIGUOUS", "j");
    expectOk(check(u("left")));
    const checked = check(u("right"));
    assert.ok(
      checked.ok &&
        checked.checked.nodes.find((n) => n.node.id === "j")!.type.org_context === "月末快照组织",
    );
  });
});

describe("axiom 6: sensitivity, k-anonymity and additivity", () => {
  test("restricted performance taints every downstream node monotonically", () => {
    const grouped = unit(
      "perf",
      [scan("a", "staff_snapshot"), agg("b", "a", ["perf_rating"], count)],
      "b",
    );
    expectCode(check(grouped), "SENSITIVITY_UNAUTHORIZED", "b");
    expectOk(check(grouped, VIEWERS.admin));
    const filteredOnly = unit(
      "perf_filter",
      [
        scan("a", "staff_snapshot"),
        filter("f", "a", eq(col("perf_rating"), lit("A"))),
        agg("b", "f", ["org_name"], count),
        { id: "s", op: "sort_limit", input: "b", order_by: [{ column: "n", direction: "desc" }] },
      ],
      "s",
    );
    expectCode(check(filteredOnly), "SENSITIVITY_UNAUTHORIZED", "s");
  });

  test("k-anonymity is enforced at the survey membrane and propagates as suppression flags", () => {
    const checked = check(orgHealthUnit());
    assert.ok(checked.ok);
    const out = checked.checked.output.type;
    assert.equal(out.layer, "cohort");
    assert.ok(out.layer === "cohort" && out.k_anonymity === 5 && out.from_anonymous);
    const enps = checked.checked.nodes.find((n) => n.node.id === "enps_counts")!;
    assert.ok(enps.suppression?.flags.length);
    assert.deepEqual(
      checked.checked.output_columns.filter((c) => c.suppressible).map((c) => c.key),
      ["respondents", "promoters", "detractors", "enps"],
    );
  });

  test("stock sums across periods and rate sums or averages are rejected", () => {
    const quarter = { mode: "during" as const, from: shift(clock, -2, "month"), to: clock };
    const fte = (
      group: string[],
      time: typeof quarter | { mode: "at"; point: typeof clock } = quarter,
    ) =>
      unit(
        "fte",
        [
          scan("a", "staff_snapshot", time),
          agg("b", "a", group, { fte: { op: "sum", column: "fte" } }),
        ],
        "b",
      );
    expectCode(check(fte([])), "ADDITIVITY_VIOLATION", "b");
    expectOk(check(fte(["snapshot_month"])));
    expectOk(check(fte([], { mode: "at", point: clock })));
    const deduped = unit(
      "fte_latest",
      [
        scan("a", "staff_snapshot", quarter),
        {
          id: "d",
          op: "dedupe",
          input: "a",
          partition_by: ["employee_id"],
          order_by: [{ column: "snapshot_month", direction: "desc" }],
          keep: "first",
        },
        agg("b", "d", [], { fte: { op: "sum", column: "fte" } }),
      ],
      "b",
    );
    expectOk(check(deduped));
    const summedHeadcount = ytdTurnoverUnit();
    summedHeadcount.nodes = summedHeadcount.nodes.map((n) =>
      n.id === "avg_hc"
        ? { ...n, measures: { avg_headcount: { op: "sum", column: "headcount" } } }
        : n,
    ) as GraphNode[];
    expectCode(check(summedHeadcount), "ADDITIVITY_VIOLATION", "avg_hc");
    const avgRate = ytdTurnoverUnit();
    avgRate.nodes.push(agg("mean_rate", "rate", [], { r: { op: "avg", column: "turnover_rate" } }));
    avgRate.output = "mean_rate";
    expectCode(check(avgRate), "ADDITIVITY_VIOLATION", "mean_rate");
  });
});

describe("transform_plugin", () => {
  const pluginUnit = (
    schemaExtra: Record<string, object> = {},
    groupBy = ["department_id"],
  ): AnalysisUnit =>
    unit(
      "plug",
      [
        scan("a", "staff_snapshot"),
        agg("b", "a", groupBy, {
          headcount: { op: "count_distinct", column: "employee_id", quantity: "stock" },
        }),
        {
          id: "p",
          op: "transform_plugin",
          input: "b",
          plugin_id: "size_band",
          config: { threshold: 20 },
          output_schema: {
            [groupBy[0]!]: { scalar: "string", title: "维度" },
            headcount: { scalar: "number", title: "在册人数", quantity: "stock" },
            size_band: { scalar: "string", title: "规模档" },
            ...schemaExtra,
          },
        } as GraphNode,
      ],
      "p",
    );
  const sizeBand: PluginFn = (rows, config) =>
    rows.map((r) => ({
      ...r,
      size_band: Number(r.headcount) >= Number(config.threshold) ? "large" : "small",
    }));
  const exec = (
    u: AnalysisUnit,
    plugins: Record<string, PluginFn>,
    viewer: ViewerContext = VIEWERS.all,
  ) =>
    executeUnit({
      instance: fx.instance,
      unit: u,
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer,
      clock: NOV,
      manifest: fx.manifest,
      plugins,
    });

  test("registered host functions run between DuckDB stages", async () => {
    const r = await exec(pluginUnit(), { size_band: sizeBand });
    assert.ok(r.ok, JSON.stringify(!r.ok && r.diagnostics));
    const rows = r.ok ? plain(r.result.rows) : [];
    assert.ok(rows.length >= 4);
    for (const row of rows)
      assert.equal(row.size_band, Number(row.headcount) >= 20 ? "large" : "small");
    assert.ok(r.ok && r.result.narrative.steps.some((s) => s.includes("宿主插件「size_band」")));
  });

  test("missing registrations and malformed outputs fail cleanly", async () => {
    expectCode(await exec(pluginUnit(), {}), "PLUGIN_NOT_REGISTERED", "p");
    expectCode(check(pluginUnit(), VIEWERS.all, { plugin_ids: [] }), "PLUGIN_NOT_REGISTERED", "p");
    expectCode(
      await exec(pluginUnit(), { size_band: (rows) => rows.map(({ size_band: _, ...r }) => r) }),
      "PLUGIN_OUTPUT_INVALID",
      "p",
    );
    expectCode(
      await exec(pluginUnit(), {
        size_band: (rows) => rows.map(({ __clock_point: _, ...r }) => ({ ...r, size_band: "x" })),
      }),
      "PLUGIN_OUTPUT_INVALID",
      "p",
    );
  });

  test("plugins keep upstream taint, cannot mint PII, and cannot bypass k-anonymity", async () => {
    expectCode(check(pluginUnit({}, ["perf_rating"])), "SENSITIVITY_UNAUTHORIZED", "p");
    expectOk(check(pluginUnit({}, ["perf_rating"]), VIEWERS.admin));
    expectCode(
      check(pluginUnit({ full_name: { scalar: "string", title: "姓名", pii: true } })),
      "PII_UNAUTHORIZED",
      "p",
    );
    const surveyPlugin = unit(
      "survey_plug",
      [
        pulse("a", ["department_id"], { avg_score: { op: "avg", column: "score" } }),
        {
          id: "p",
          op: "transform_plugin",
          input: "a",
          plugin_id: "score_copy",
          output_schema: {
            department_id: { scalar: "string", title: "部门" },
            copied_score: { scalar: "number", title: "复制分" },
          },
        },
      ],
      "p",
    );
    const checked = check(surveyPlugin);
    assert.ok(checked.ok);
    assert.equal(
      checked.ok &&
        checked.checked.output_columns.find((c) => c.key === "copied_score")?.suppressible,
      true,
    );
    const masked = await exec(surveyPlugin, {
      score_copy: (rows) => rows.map((r) => ({ ...r, copied_score: r.avg_score ?? 0 })),
    });
    assert.ok(masked.ok);
    const d12 = masked.ok
      ? masked.result.rows.find((r) => r.department_id?.value === "D12")
      : undefined;
    assert.deepEqual(d12?.copied_score, { value: null, suppressed: true });
    const cleared = await exec(surveyPlugin, {
      score_copy: (rows) =>
        rows.map((r) => ({
          ...Object.fromEntries(
            Object.entries(r).map(([k, v]) => [k, k.startsWith("__k_sup_") ? false : v]),
          ),
          copied_score: r.avg_score ?? 0,
        })),
    });
    expectCode(cleared, "PLUGIN_OUTPUT_INVALID", "p");
  });

  test("session pseudonyms are salted per execution and consistent within one", async () => {
    const u = unit(
      "salted",
      [
        scan("a", "staff_snapshot"),
        {
          id: "m",
          op: "join",
          left: "a",
          right: "a",
          join_type: "inner",
          on: [{ left: "manager_id", right: "employee_id" }],
          right_prefix: "m_",
        },
        agg("n", "m", ["department_id"], { linked: { op: "count" } }),
      ],
      "n",
    );
    const checked = check(u);
    assert.ok(checked.ok);
    const conn = await fx.instance.connect();
    const execute = async (salt: string) => {
      const { main } = compileGraph(checked.checked, salt);
      const head = main.sql.slice(0, main.sql.lastIndexOf("SELECT o."));
      const keys = await conn.runAndReadAll(
        `${head}SELECT employee_id, manager_id FROM "a"`,
        main.params,
      );
      const totals = await conn.runAndReadAll(main.sql, main.params);
      return {
        keys: keys.getRowObjectsJson() as { employee_id: string; manager_id: string | null }[],
        linked: totals.getRowObjectsJson().reduce((s, r) => s + Number(r.linked), 0),
      };
    };
    try {
      const [a, b] = [await execute("salt-a"), await execute("salt-b")];
      assert.ok(a.keys.every((r) => /^[0-9a-f]{64}$/.test(r.employee_id)));
      const ids = (rows: typeof a.keys) => new Set(rows.map((r) => r.employee_id));
      assert.equal([...ids(a.keys)].filter((x) => ids(b.keys).has(x)).length, 0);
      const managed = a.keys.filter((r) => r.manager_id && ids(a.keys).has(r.manager_id));
      assert.ok(managed.length > 0);
      assert.equal(a.linked, managed.length);
      assert.equal(b.linked, a.linked);
    } finally {
      conn.closeSync();
    }
  });
});

describe("lifecycle diagnostics", () => {
  test("registered versions are immutable", () => {
    const registry = new UnitRegistry();
    registry.register(ytdTurnoverUnit());
    expectCode(
      caught(() => registry.register(ytdTurnoverUnit())),
      "LIFECYCLE_INVALID",
    );
  });
});

describe("select operator governance and execution", () => {
  test("projects and renames columns while preserving k-anonymity masking and vectorized clock", async () => {
    const u = unit(
      "select_enps",
      [
        pulse("a", ["department_id"], ENPS_MEASURES),
        enpsScore,
        {
          id: "s",
          op: "select",
          input: "d",
          columns: [
            { column: "department_id" },
            { column: "respondents" },
            { column: "enps", as: "enps_score" },
          ],
        },
      ],
      "s",
    );
    const res = await executeUnit({
      instance: fx.instance,
      unit: u,
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: { kind: "point", at: "2026-09" },
      manifest: fx.manifest,
    });
    assert.ok(res.ok);
    if (!res.ok) return;
    assert.deepEqual(
      res.result.columns.map((c) => c.key),
      ["department_id", "respondents", "enps_score"],
    );
    const small = res.result.rows.find((r) => r.department_id?.value === "D12");
    assert.ok(small?.respondents?.suppressed && small.respondents.value === null);
    assert.ok(small?.enps_score?.suppressed && small.enps_score.value === null);
    assert.ok(res.result.meta.suppressed_cell_count >= 2);
  });

  test("renaming a pseudonym or dropping a sensitive column never bypasses governance", () => {
    const renameId = unit(
      "select_leak",
      [
        scan("a", "staff_snapshot"),
        { id: "s", op: "select", input: "a", columns: [{ column: "employee_id", as: "eid" }] },
      ],
      "s",
    );
    expectCode(check(renameId), "IDENTITY_LEAK_FORBIDDEN", "s");

    const dropPerf = unit(
      "select_taint",
      [
        scan("a", "staff_snapshot"),
        filter("f", "a", eq(col("perf_rating"), lit("S"))),
        { id: "s", op: "select", input: "f", columns: [{ column: "org_name" }] },
      ],
      "s",
    );
    expectCode(check(dropPerf), "SENSITIVITY_UNAUTHORIZED", "s");

    const pii = unit(
      "select_pii",
      [
        scan("a", "staff_snapshot"),
        { id: "s", op: "select", input: "a", columns: [{ column: "employee_name" }] },
      ],
      "s",
    );
    expectCode(check(pii), "PII_UNAUTHORIZED", "s");
  });

  test("sorting by a k-protected measure masks suppressed cells before ordering (no ordering side-channel)", async () => {
    const u = unit(
      "sort_k_safe",
      [
        pulse("a", ["department_id"], ENPS_MEASURES),
        enpsScore,
        {
          id: "o",
          op: "sort_limit",
          input: "d",
          order_by: [{ column: "enps", direction: "desc" }],
        },
      ],
      "o",
    );
    const res = await executeUnit({
      instance: fx.instance,
      unit: u,
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: { kind: "point", at: "2026-09" },
      manifest: fx.manifest,
    });
    assert.ok(res.ok);
    if (!res.ok) return;
    // D12 has <5 respondents; its suppressed enps must sort NULLS LAST rather than leaking above negative depts.
    assert.equal(res.result.rows.at(-1)?.department_id?.value, "D12");
    assert.ok(res.result.rows.at(-1)?.enps?.suppressed);
  });

  test("select after sort_limit preserves upstream ordering even across column renames", async () => {
    const u = unit(
      "sort_then_select",
      [
        scan("s", "staff_snapshot"),
        agg("a", "s", ["department_id"], {
          hc: { op: "count_distinct", column: "employee_id" },
        }),
        {
          id: "sl",
          op: "sort_limit",
          input: "a",
          order_by: [{ column: "hc", direction: "desc" }],
          limit: 3,
        },
        {
          id: "out",
          op: "select",
          input: "sl",
          columns: [{ column: "department_id" }, { column: "hc", as: "headcount" }],
        },
      ],
      "out",
    );
    const res = await executeUnit({
      instance: fx.instance,
      unit: u,
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: { kind: "point", at: "2026-11" },
      manifest: fx.manifest,
    });
    assert.ok(res.ok);
    if (!res.ok) return;
    const vals = res.result.rows.map((r) => Number(r.headcount?.value));
    assert.equal(vals.length, 3);
    assert.ok(vals[0]! >= vals[1]! && vals[1]! >= vals[2]!);
  });
});

describe("protocol syntax", () => {
  test("malformed leaf SQL and hybrid steps fail with located syntax diagnostics", () => {
    expectCode(
      caught(() => parseExpr("leave_type = ", "f")),
      "SYNTAX_ERROR",
      "f",
    );
    expectCode(
      caught(() =>
        compileHybridUnit({
          steps: [
            { id: "a", op: "scan", source: "staff_snapshot", time: "at(clock)" },
            { id: "b", op: "aggregate", from: "a", measures: { n: "count(*)" } },
          ],
        }),
      ),
      "SYNTAX_ERROR",
      "b",
    );
  });

  test("closed ordered_values domain rejects out-of-domain filter literals", () => {
    const baseStaff = fx.catalog.sources.staff_snapshot!;
    const orderedCatalog = defineCatalog({
      sources: {
        ...fx.catalog.sources,
        staff_snapshot: {
          ...baseStaff,
          columns: {
            ...baseStaff.columns,
            job_level: {
              ...baseStaff.columns.job_level!,
              ordered_values: ["P5", "P6", "P7", "P8", "M1"],
            },
          },
        },
      },
    });
    const bad = compileHybridUnit({
      id: "bad_domain_filter",
      title: "非法枚举值筛选",
      version: "1",
      status: "draft",
      space: "personal",
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "f", op: "filter", from: "s", where: "job_level = 'P99'" },
        { id: "a", op: "aggregate", from: "f", by: ["org_name"], measures: { n: { op: "count" } } },
      ],
    });
    const res = typeCheck({
      unit: bad,
      catalog: orderedCatalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: { kind: "point", at: "2026-11" },
      manifest: fx.manifest,
    });
    expectCode(res, "DOMAIN_VIOLATION", "f");
  });
});

describe("diagnostic coverage", () => {
  test("every diagnostic code is proven by a negative test", () => {
    const missing = DIAGNOSTIC_CODES.filter((c) => !seen.has(c));
    assert.deepEqual(missing, []);
  });
});
