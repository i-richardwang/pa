import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import {
  applyPolicy,
  compileHybridUnit,
  crystallize,
  defineCatalog,
  diffUnits,
  executeUnit,
  extractPolicy,
  fork,
  formatHybridUnit,
  KernelError,
  logicDigest,
  parseExpr,
  policyMeet,
  resolveClockPin,
  suppressionSubsumes,
  typeCheck,
  unfold,
  UnitRegistry,
  type AnalysisUnit,
  type Catalog,
  type ClockSpec,
  type DiagnosticCode,
  type ExecutionResult,
  type GraphNode,
  type PublicationManifest,
  type SuppressionContract,
  type ViewerContext,
} from "../src/index.ts";
import {
  buildFixture,
  cohortSplitUnit,
  plain,
  promotedRetentionDraft,
  retention18mUnit,
  VIEWERS,
} from "./fixture.ts";

const fx = await buildFixture();
after(() => fx.cleanup());

const NOV: ClockSpec = { kind: "point", at: "2026-11" };

/** Hybrid steps as an executable draft unit. */
function draft(steps: unknown[], extra: Record<string, unknown> = {}): AnalysisUnit {
  return compileHybridUnit({ title: "invariant", steps, ...extra });
}

interface Env {
  catalog?: Catalog;
  registry?: UnitRegistry;
  viewer?: ViewerContext;
  clock?: ClockSpec;
  manifest?: PublicationManifest;
  params?: Record<string, unknown>;
}

const check = (unit: AnalysisUnit, env: Env = {}) =>
  typeCheck({
    unit,
    catalog: env.catalog ?? fx.catalog,
    registry: env.registry ?? new UnitRegistry(),
    viewer: env.viewer ?? VIEWERS.all,
    clock: env.clock ?? NOV,
    manifest: env.manifest ?? fx.manifest,
    params: env.params,
    require_aggregated: true,
  });

async function run(unit: AnalysisUnit, env: Env = {}): Promise<ExecutionResult> {
  const r = await executeUnit({
    instance: fx.instance,
    unit,
    catalog: env.catalog ?? fx.catalog,
    registry: env.registry ?? new UnitRegistry(),
    viewer: env.viewer ?? VIEWERS.all,
    clock: env.clock ?? NOV,
    manifest: env.manifest ?? fx.manifest,
    params: env.params,
    require_aggregated: true,
  });
  assert.ok(r.ok, JSON.stringify(!r.ok && r.diagnostics));
  return r.result;
}

function rejects(unit: AnalysisUnit, code: DiagnosticCode, env: Env = {}) {
  const r = check(unit, env);
  assert.ok(!r.ok, `expected ${code}`);
  assert.ok(
    r.diagnostics.some((d) => d.code === code),
    `expected ${code}, got ${r.diagnostics.map((d) => d.code).join(", ")}`,
  );
}

const staffAt = { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" };
const quarter = {
  id: "s",
  op: "scan",
  source: "staff_snapshot",
  time: "during(clock - 2 month, clock)",
};

/** k-protected variant of the fixture catalog. */
const guarded = defineCatalog({
  sources: {
    ...fx.catalog.sources,
    staff_snapshot: { ...fx.catalog.sources.staff_snapshot!, k_anonymity: 3 },
    promotions: { ...fx.catalog.sources.promotions!, k_anonymity: 50 },
  },
});

/** Version 2 of the retention callee: same reads, fewer measures. */
function sealRetentionV2(registry: UnitRegistry): AnalysisUnit {
  const v1 = promotedRetentionDraft();
  const agg: GraphNode = {
    id: "agg",
    op: "aggregate",
    input: "joined",
    group_by: [],
    measures: { promoted: { op: "count_distinct", column: "employee_id" } },
  };
  const sealed = crystallize(
    { ...v1, nodes: [...v1.nodes.filter((n) => n.id !== "agg"), agg] },
    {
      version: "2",
      lift_params: [{ name: "promo_year", type: "year", title: "晋升年份", value: 2025 }],
      validation: {
        catalog: fx.catalog,
        registry,
        viewer: VIEWERS.all,
        clock: NOV,
        manifest: fx.manifest,
      },
    },
  );
  assert.ok(sealed.ok, JSON.stringify(!sealed.ok && sealed.diagnostics));
  return registry.register(sealed.unit);
}

function sealRetention(registry: UnitRegistry): AnalysisUnit {
  const sealed = crystallize(promotedRetentionDraft(), {
    version: "1",
    lift_params: [{ name: "promo_year", type: "year", title: "晋升年份", value: 2025 }],
    validation: {
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
    },
  });
  assert.ok(sealed.ok, JSON.stringify(!sealed.ok && sealed.diagnostics));
  return registry.register(sealed.unit);
}

describe("1 · type-compiler soundness", () => {
  const corpus: [string, AnalysisUnit, Env?][] = [
    [
      "every measure op",
      draft([
        staffAt,
        {
          id: "m",
          op: "aggregate",
          from: "s",
          by: ["org_name"],
          measures: {
            n: { op: "count" },
            levels: { op: "count", column: "job_level" },
            people: { op: "count_distinct", column: "employee_id" },
            fte_sum: { op: "sum", column: "fte" },
            fte_avg: { op: "avg", column: "fte" },
            level_min: { op: "min", column: "job_level" },
            depth_max: { op: "max", column: "management_level" },
            fte_median: { op: "quantile", column: "fte", quantile: 0.5 },
            fte_depth: { op: "corr", column: "fte", column_b: "management_level" },
            p6_share: {
              op: "safe_ratio",
              numerator: { op: "count", where: "job_level = 'P6'" },
              denominator: { op: "count" },
            },
          },
        },
      ]),
    ],
    [
      "every window fn",
      draft([
        staffAt,
        {
          id: "w",
          op: "window",
          from: "s",
          by: ["department_id"],
          order: ["management_level asc", "job_level asc"],
          functions: {
            rn: { fn: "row_number" },
            rk: { fn: "rank" },
            dr: { fn: "dense_rank" },
            prev: { fn: "lag", column: "job_level", offset: 2 },
            next: { fn: "lead", column: "job_level" },
            first: { fn: "first_value", column: "job_level" },
            last: { fn: "last_value", column: "job_level", frame: "running" },
            running: { fn: "sum", column: "fte", frame: "running" },
            mean: { fn: "avg", column: "fte", frame: "partition" },
            low: { fn: "min", column: "fte" },
            high: { fn: "max", column: "fte" },
            rows: { fn: "count" },
          },
        },
        {
          id: "m",
          op: "aggregate",
          from: "w",
          by: ["department_id"],
          measures: {
            rn: { op: "max", column: "rn" },
            rk: { op: "max", column: "rk" },
            dr: { op: "max", column: "dr" },
            prev: { op: "min", column: "prev" },
            next: { op: "max", column: "next" },
            first: { op: "min", column: "first" },
            last: { op: "max", column: "last" },
            running: { op: "max", column: "running" },
            mean: { op: "max", column: "mean" },
            low: { op: "min", column: "low" },
            high: { op: "max", column: "high" },
            rows: { op: "max", column: "rows" },
          },
        },
      ]),
    ],
    [
      "list params, null and date branches",
      draft(
        [
          staffAt,
          { id: "f", op: "filter", from: "s", where: "org_name IN (param(orgs))" },
          {
            id: "d",
            op: "derive",
            from: "f",
            cols: {
              band: "CASE WHEN job_level = 'P6' THEN 'high' WHEN job_level IS NULL THEN NULL ELSE 'base' END",
              fte_or_zero: "coalesce(NULL, fte, 0)",
              head_month: "CASE WHEN management_level = 1 THEN snapshot_month ELSE NULL END",
              anchor:
                "CASE WHEN management_level = 1 THEN snapshot_month ELSE DATE '2026-01-01' END",
            },
          },
          {
            id: "m",
            op: "aggregate",
            from: "d",
            by: ["org_name", "band"],
            measures: {
              fte: { op: "sum", column: "fte_or_zero" },
              head_month: { op: "max", column: "head_month" },
              anchor: { op: "min", column: "anchor" },
            },
          },
        ],
        {
          params: [
            { name: "orgs", type: "string_list", title: "组织", default: ["Org A", "Org B"] },
          ],
        },
      ),
    ],
    [
      "membrane operators",
      draft([
        {
          id: "promo",
          op: "scan",
          source: "promotions",
          time: "during(start_of_year(clock - 1 year), end_of_year(clock - 1 year))",
        },
        {
          id: "cohort",
          op: "dedupe",
          from: "promo",
          by: ["employee_id"],
          order: ["promotion_date desc"],
          keep: "first",
        },
        { id: "now", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "on_roll", op: "semi_join", left: "cohort", right: "now", on: ["employee_id"] },
        {
          id: "leaves",
          op: "scan",
          source: "terminations",
          time: "during(start_of_year(clock), clock)",
        },
        { id: "stayed", op: "anti_join", left: "on_roll", right: "leaves", on: ["employee_id"] },
        {
          id: "surv",
          op: "attach_survival",
          from: "stayed",
          source: "employment_survival",
          time: "at(clock)",
          entity_col: "employee_id",
          right_prefix: "s_",
        },
        {
          id: "slim",
          op: "select",
          from: "surv",
          cols: ["employee_id", "org_name", "s_employment_status as status"],
        },
        {
          id: "m",
          op: "aggregate",
          from: "slim",
          by: ["org_name", "status"],
          measures: { n: { op: "count_distinct", column: "employee_id" } },
        },
        {
          id: "plan",
          op: "scan",
          source: "headcount_plan",
          time: "at(end_of_year(clock))",
        },
        { id: "plan_org", op: "select", from: "plan", cols: ["org_name", "planned_headcount"] },
        {
          id: "plan_n",
          op: "aggregate",
          from: "plan_org",
          by: ["org_name"],
          measures: { n: { op: "max", column: "planned_headcount" } },
        },
        { id: "promo_n", op: "select", from: "m", cols: ["org_name", "n"] },
        { id: "both", op: "union", inputs: ["promo_n", "plan_n"], mode: "all" },
        { id: "top", op: "sort_limit", from: "both", order: ["n desc"], limit: 3 },
        { id: "out", op: "derive", from: "top", cols: { doubled: "n * 2" } },
      ]),
    ],
    [
      "survey summarize",
      draft([
        {
          id: "e",
          op: "survey_summarize",
          source: "enps_survey",
          time: "latest_on_or_before(clock)",
          answer_derive: {
            points: "CASE WHEN score >= 9 THEN 100 WHEN score <= 6 THEN -100 ELSE 0 END",
          },
          by: ["org_name"],
          measures: { n: { op: "count" }, enps: { op: "avg", column: "points" } },
        },
      ]),
    ],
  ];

  for (const [name, unit, env] of corpus)
    test(`${name}: accepted graphs compile and run with matching output scalars`, async () => {
      const result = await run(unit, env);
      assert.ok(result.rows.length > 0);
      for (const c of result.columns)
        for (const row of result.rows) {
          const v = row[c.key]?.value;
          if (v === null || v === undefined) continue;
          const want =
            c.scalar === "number" ? "number" : c.scalar === "boolean" ? "boolean" : "string";
          assert.equal(typeof v, want, `${name}: ${c.key} = ${String(v)} is not ${c.scalar}`);
        }
    });

  test("sort_limit order survives a downstream derive and select", async () => {
    const result = await run(
      draft([
        staffAt,
        {
          id: "m",
          op: "aggregate",
          from: "s",
          by: ["department_id"],
          measures: { n: { op: "count" } },
        },
        { id: "top", op: "sort_limit", from: "m", order: ["n asc"] },
        { id: "d", op: "derive", from: "top", cols: { twice: "n * 2" } },
        { id: "o", op: "select", from: "d", cols: ["department_id", "n", "twice as size"] },
      ]),
    );
    const sizes = plain(result.rows).map((r) => Number(r.n));
    assert.deepEqual(
      sizes,
      sizes.toSorted((a, b) => a - b),
    );
  });

  test("schema-level contracts reject unsound shapes", () => {
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (error) {
        if (error instanceof KernelError) return error.diagnostics[0]?.code;
        throw error;
      }
      return undefined;
    };
    const ratioWhere = () =>
      draft([
        staffAt,
        {
          id: "m",
          op: "aggregate",
          from: "s",
          by: [],
          measures: {
            r: {
              op: "safe_ratio",
              where: "job_level = 'P6'",
              numerator: { op: "count" },
              denominator: { op: "count" },
            },
          },
        },
      ]);
    assert.equal(code(ratioWhere), "SYNTAX_ERROR");
    rejects(
      draft([staffAt, { id: "m", op: "aggregate", from: "s", by: [], measures: {} }]),
      "GRAPH_INVALID",
    );
    rejects(
      draft(
        [
          staffAt,
          { id: "d", op: "derive", from: "s", cols: { o: "param(orgs)" } },
          { id: "m", op: "aggregate", from: "d", by: ["o"], measures: { n: { op: "count" } } },
        ],
        { params: [{ name: "orgs", type: "string_list", title: "组织", default: ["Org A"] }] },
      ),
      "TYPE_MISMATCH",
    );
    rejects(
      draft([
        staffAt,
        { id: "d", op: "derive", from: "s", cols: { x: "CASE WHEN fte > 0 THEN 1 ELSE 'a' END" } },
        { id: "m", op: "aggregate", from: "d", by: ["x"], measures: { n: { op: "count" } } },
      ]),
      "TYPE_MISMATCH",
    );
    // String columns are never implicitly treated as dates in date functions or CASE branches.
    rejects(
      draft([
        staffAt,
        { id: "d", op: "derive", from: "s", cols: { yr: "year(job_level)" } },
        { id: "m", op: "aggregate", from: "d", by: ["yr"], measures: { n: { op: "count" } } },
      ]),
      "TYPE_MISMATCH",
    );
    rejects(
      draft([
        staffAt,
        {
          id: "d",
          op: "derive",
          from: "s",
          cols: { x: "CASE WHEN fte > 0 THEN snapshot_month ELSE job_level END" },
        },
        { id: "m", op: "aggregate", from: "d", by: ["x"], measures: { n: { op: "count" } } },
      ]),
      "TYPE_MISMATCH",
    );
    rejects(
      draft([
        staffAt,
        {
          id: "w",
          op: "window",
          from: "s",
          by: ["department_id"],
          order: ["job_level asc"],
          functions: { s: { fn: "sum", column: "job_level" }, r: { fn: "rank", column: "fte" } },
        },
        {
          id: "m",
          op: "aggregate",
          from: "w",
          by: [],
          measures: { n: { op: "max", column: "s" } },
        },
      ]),
      "TYPE_MISMATCH",
    );
  });
});

describe("2 · equivalence transforms never weaken protection", () => {
  const sumBy = (input: string, column: string, by: string[] = []) => ({
    id: "m",
    op: "aggregate",
    from: input,
    by,
    measures: { total: { op: "sum", column } },
  });

  test("stock additivity survives copies, renames, dedupe and fan-out joins", () => {
    rejects(draft([quarter, sumBy("s", "fte")]), "ADDITIVITY_VIOLATION");
    rejects(
      draft([quarter, { id: "c", op: "derive", from: "s", cols: { y: "fte" } }, sumBy("c", "y")]),
      "ADDITIVITY_VIOLATION",
    );
    rejects(
      draft([
        quarter,
        { id: "r", op: "select", from: "s", cols: ["employee_id", "snapshot_month", "fte as f"] },
        sumBy("r", "f"),
      ]),
      "ADDITIVITY_VIOLATION",
    );
    rejects(
      draft([
        quarter,
        { id: "r", op: "select", from: "s", cols: ["department_id", "fte"] },
        sumBy("r", "fte", ["department_id"]),
      ]),
      "ADDITIVITY_VIOLATION",
    );
    rejects(
      draft([
        quarter,
        {
          id: "d",
          op: "dedupe",
          from: "s",
          by: ["employee_id", "snapshot_month"],
          order: ["snapshot_month desc"],
          keep: "first",
        },
        sumBy("d", "fte"),
      ]),
      "ADDITIVITY_VIOLATION",
    );
    rejects(
      draft([
        staffAt,
        { id: "p", op: "scan", source: "promotions", time: "all_history" },
        {
          id: "j",
          op: "inner_join",
          left: "s",
          right: "p",
          on: ["employee_id"],
          right_prefix: "p_",
        },
        sumBy("j", "fte", ["org_name"]),
      ]),
      "ADDITIVITY_VIOLATION",
    );
    rejects(
      draft([
        quarter,
        { id: "c", op: "derive", from: "s", cols: { y: { expr: "fte", quantity: "flow" } } },
        sumBy("c", "y", ["snapshot_month"]),
      ]),
      "ADDITIVITY_VIOLATION",
    );
    rejects(
      draft([
        quarter,
        { id: "c", op: "derive", from: "s", cols: { y: { expr: "fte / 1", quantity: "flow" } } },
        sumBy("c", "y"),
      ]),
      "ADDITIVITY_VIOLATION",
    );
    rejects(
      draft([
        quarter,
        { id: "c", op: "derive", from: "s", cols: { y: "fte / 1" } },
        sumBy("c", "y"),
      ]),
      "ADDITIVITY_VIOLATION",
    );
    rejects(
      draft([
        quarter,
        { id: "one", op: "derive", from: "s", cols: { one: "1" } },
        {
          id: "c",
          op: "derive",
          from: "one",
          cols: { y: { expr: "fte / one", quantity: "flow" } },
        },
        sumBy("c", "y"),
      ]),
      "ADDITIVITY_VIOLATION",
    );
    rejects(
      draft([
        quarter,
        { id: "pc", op: "derive", from: "s", cols: { period_copy: "snapshot_month" } },
        {
          id: "per",
          op: "aggregate",
          from: "pc",
          by: ["employee_id", "period_copy"],
          measures: { m: { op: "max", column: "fte" } },
        },
        sumBy("per", "m"),
      ]),
      "ADDITIVITY_VIOLATION",
    );
    rejects(
      draft([
        quarter,
        { id: "b1", op: "derive", from: "s", cols: { tag: "'a'" } },
        { id: "b2", op: "derive", from: "s", cols: { tag: "'b'" } },
        { id: "u", op: "union", inputs: ["b1", "b2"], mode: "distinct" },
        sumBy("u", "fte", ["snapshot_month"]),
      ]),
      "ADDITIVITY_VIOLATION",
    );
    rejects(
      draft([
        staffAt,
        { id: "r", op: "derive", from: "s", cols: { rate: "fte / management_level" } },
        { id: "mix", op: "derive", from: "r", cols: { y: "rate + fte * 0" } },
        sumBy("mix", "y"),
      ]),
      "ADDITIVITY_VIOLATION",
    );
    assert.ok(check(draft([quarter, sumBy("s", "fte", ["snapshot_month"])])).ok);
    const perMonth = draft([
      quarter,
      sumBy("s", "fte", ["snapshot_month", "org_name"]),
      {
        id: "again",
        op: "aggregate",
        from: "m",
        by: ["org_name"],
        measures: { t: { op: "sum", column: "total" } },
      },
    ]);
    rejects(perMonth, "ADDITIVITY_VIOLATION");
  });

  test("rate additivity survives copies and renames", () => {
    const rate = [
      staffAt,
      { id: "r", op: "derive", from: "s", cols: { share: "fte / management_level" } },
    ];
    const avg = (from: string, column: string) => ({
      id: "m",
      op: "aggregate",
      from,
      by: [],
      measures: { mean: { op: "avg", column } },
    });
    rejects(draft([...rate, avg("r", "share")]), "ADDITIVITY_VIOLATION");
    rejects(
      draft([...rate, { id: "c", op: "derive", from: "r", cols: { y: "share" } }, avg("c", "y")]),
      "ADDITIVITY_VIOLATION",
    );
    rejects(
      draft([...rate, { id: "c", op: "select", from: "r", cols: ["share as z"] }, avg("c", "z")]),
      "ADDITIVITY_VIOLATION",
    );
  });

  test("k-guard, sensitivity and identity survive copies and renames", () => {
    const env = { catalog: guarded };
    rejects(
      draft([staffAt, { id: "c", op: "derive", from: "s", cols: { y: "fte" } }]),
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      env,
    );
    rejects(
      draft([staffAt, { id: "c", op: "select", from: "s", cols: ["employee_id as k", "fte"] }]),
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      env,
    );
    rejects(
      draft([
        staffAt,
        { id: "c", op: "derive", from: "s", cols: { p: "perf_rating" } },
        { id: "m", op: "aggregate", from: "c", by: ["p"], measures: { n: { op: "count" } } },
      ]),
      "SENSITIVITY_UNAUTHORIZED",
    );
    rejects(
      draft([
        staffAt,
        { id: "c", op: "select", from: "s", cols: ["employee_id as who"] },
        { id: "m", op: "aggregate", from: "c", by: ["who"], measures: { n: { op: "count" } } },
      ]),
      "IDENTITY_LEAK_FORBIDDEN",
    );
  });
});

describe("3 · call / unfold / direct equivalence", () => {
  test("defaulted and explicit year params, nested calls and unfold agree", async () => {
    const registry = new UnitRegistry();
    sealRetention(registry);
    registry.register({
      ...draft([
        {
          id: "inner",
          op: "call",
          unit_id: "promoted_retention",
          version: "1",
          args: { promo_year: "param(year)" },
        },
      ]),
      id: "retention_wrapper",
      params: [{ name: "year", type: "year", title: "年份", default: 2024 }],
      status: "certified",
      space: "certified",
    });
    const direct = (year: number) => {
      const u = structuredClone(promotedRetentionDraft());
      const promo = u.nodes[0]!;
      if (promo.op === "scan" && promo.time.mode === "during") {
        promo.time.from = { kind: "start_of_year", of: { kind: "literal_year", value: year } };
        promo.time.to = { kind: "end_of_year", of: { kind: "literal_year", value: year } };
      }
      return u;
    };
    const call = (unitId: string, args: Record<string, unknown>) =>
      draft([{ id: "c", op: "call", unit_id: unitId, version: "1", args }]);
    const shape = (r: ExecutionResult) => ({
      rows: r.rows,
      watermarks: r.meta.effective_watermarks,
    });
    for (const [year, viaCall] of [
      [2025, call("promoted_retention", {})],
      [2024, call("promoted_retention", { promo_year: 2024 })],
      [2024, call("retention_wrapper", {})],
      [2023, call("retention_wrapper", { year: 2023 })],
    ] as const) {
      const expected = shape(await run(direct(year), { registry }));
      assert.deepEqual(shape(await run(viaCall, { registry })), expected);
      assert.deepEqual(shape(await run(unfold(viaCall, registry), { registry })), expected);
    }

    // Defaulted month, date and string_list parameters stay equivalent across direct, call and unfold.
    const typedDefaults = {
      ...draft(
        [
          staffAt,
          {
            id: "f",
            op: "filter",
            from: "s",
            where:
              "org_name IN (param(orgs)) AND year(snapshot_month) <= year(param(ref_month)) AND snapshot_month <= param(cutoff)",
          },
          {
            id: "m",
            op: "aggregate",
            from: "f",
            by: ["org_name"],
            measures: { n: { op: "count" } },
          },
        ],
        {
          params: [
            { name: "orgs", type: "string_list", title: "组织", default: ["Org A"] },
            { name: "ref_month", type: "month", title: "参考月", default: "2026-11" },
            { name: "cutoff", type: "date", title: "截止日", default: "2026-11-30" },
          ],
        },
      ),
      id: "typed_defaults_unit",
      status: "certified" as const,
      space: "certified" as const,
    };
    registry.register(typedDefaults);
    const viaTypedCall = draft([
      { id: "c", op: "call", unit_id: "typed_defaults_unit", version: "1", args: {} },
    ]);
    const directTyped = shape(await run(typedDefaults, { registry }));
    assert.deepEqual(shape(await run(viaTypedCall, { registry })), directTyped);
    assert.deepEqual(shape(await run(unfold(viaTypedCall, registry), { registry })), directTyped);
  });
});

describe("4 · crystallize equivalence", () => {
  test("a crystallized unit with default params equals its draft across clocks and viewers", async () => {
    const registry = new UnitRegistry();
    const sealed = sealRetention(registry);
    for (const clock of [{ kind: "point", at: "2026-06" }, NOV] as ClockSpec[])
      for (const viewer of [VIEWERS.all, VIEWERS.deptA]) {
        const env = { registry, clock, viewer };
        const a = await run(promotedRetentionDraft(), env);
        const b = await run(sealed, env);
        assert.deepEqual(b.rows, a.rows);
        assert.deepEqual(b.meta.suppressed_cell_count, a.meta.suppressed_cell_count);
      }
  });
});

describe("5 · three-pin replay determinism", () => {
  test("fixed clocks never resolve to latest", () => {
    assert.throws(
      () => resolveClockPin({ mode: "fixed", spec: { kind: "latest" } }, "2026-11"),
      (e: unknown) => e instanceof KernelError && e.diagnostics[0]?.code === "CLOCK_INVALID",
    );
    const series: ClockSpec = { kind: "series", points: ["2026-09", "2026-11"] };
    assert.deepEqual(resolveClockPin({ mode: "fixed", spec: series }, "2027-03"), series);
  });

  test("pinned logic, vintage and clock replay identically after new callees and data", async () => {
    const registry = new UnitRegistry();
    sealRetention(registry);
    const pinned = draft([
      { id: "c", op: "call", unit_id: "promoted_retention", version: "1", args: {} },
    ]);
    const floating = draft([{ id: "c", op: "call", unit_id: "promoted_retention", args: {} }]);
    const before = await run(pinned, { registry });
    const digests = [
      logicDigest(pinned, registry, fx.catalog),
      logicDigest(floating, registry, fx.catalog),
    ];
    sealRetentionV2(registry);
    const later: PublicationManifest = {
      ...fx.manifest,
      vintage: "20270115T080000Z",
      watermarks: { ...fx.manifest.watermarks, staff_snapshot: "2027-01" },
    };
    const after = await run(pinned, { registry, manifest: later });
    assert.deepEqual(after.rows, before.rows);
    assert.equal(logicDigest(pinned, registry, fx.catalog), digests[0]);
    assert.notEqual(logicDigest(floating, registry, fx.catalog), digests[1]);
    const relocated = defineCatalog({
      sources: {
        ...fx.catalog.sources,
        promotions: {
          ...fx.catalog.sources.promotions!,
          table_ref: "/v2/promotions.parquet",
        },
        employment_survival: {
          ...fx.catalog.sources.employment_survival!,
          table_ref: "/v2/employment_survival.parquet",
        },
      },
    });
    assert.equal(logicDigest(pinned, registry, relocated), digests[0]);
  });
});

describe("6 · permission monotonicity", () => {
  const byDept = () => {
    const u = cohortSplitUnit();
    u.nodes = u.nodes.map((n) =>
      n.id === "split" && n.op === "aggregate"
        ? { ...n, group_by: ["department_id", "status"] }
        : n,
    );
    return u;
  };
  const d11Viewer: ViewerContext = {
    viewer_id: "d11_manager",
    authorized_orgs: [],
    authorized_dept_paths: ["/1/10/11/"],
    capabilities: { pii_drilldown: false, sensitivities: [] },
  };
  const orgAViewer: ViewerContext = {
    viewer_id: "org_a_hrbp",
    authorized_orgs: ["Org A"],
    authorized_dept_paths: [],
    capabilities: { pii_drilldown: false, sensitivities: [] },
  };
  const mixedViewer: ViewerContext = {
    viewer_id: "mixed_hrbp",
    authorized_orgs: ["Org B"],
    authorized_dept_paths: ["/1/10/11/"],
    capabilities: { pii_drilldown: false, sensitivities: [] },
  };

  test("widening the viewer across sub-dept, dept, org and full-org never reclassifies records", async () => {
    for (const clock of [NOV, { kind: "latest" }] as ClockSpec[]) {
      const subDept = await run(byDept(), { viewer: d11Viewer, clock });
      const scoped = await run(byDept(), { viewer: VIEWERS.deptA, clock });
      const orgA = await run(byDept(), { viewer: orgAViewer, clock });
      const wide = await run(byDept(), { viewer: VIEWERS.all, clock });
      assert.deepEqual(scoped.meta.clock_points, ["2026-11"]);
      const deptADepts = new Set(["D10", "D11", "D12"]);
      const wideDeptA = plain(wide.rows).filter((r) => deptADepts.has(String(r.department_id)));
      const wideD11 = plain(wide.rows).filter((r) => r.department_id === "D11");
      assert.ok(wideDeptA.length > 1);
      assert.deepEqual(plain(scoped.rows), wideDeptA);
      assert.deepEqual(plain(orgA.rows), wideDeptA);
      assert.deepEqual(plain(subDept.rows), wideD11);
    }
    // Comparing coarser org_name across a left join under dept-path RLS is rejected statically.
    const coarseOrgCheck = cohortSplitUnit();
    coarseOrgCheck.nodes = coarseOrgCheck.nodes.map((n) =>
      n.id === "classify" && n.op === "derive"
        ? {
            ...n,
            columns: {
              status: {
                title: "当前去向",
                expr: parseExpr(
                  "CASE WHEN now_employee_id IS NOT NULL AND now_org_name = org_name THEN 'retained' WHEN surv_employment_status = 'active' THEN 'moved' ELSE 'left' END",
                ),
              },
            },
          }
        : n,
    );
    rejects(coarseOrgCheck, "ORG_ATTRIBUTION_AMBIGUOUS", { viewer: d11Viewer, clock: NOV });
    assert.ok(check(coarseOrgCheck, { viewer: VIEWERS.all, clock: NOV }).ok);

    // Moving now_org_name = org_name into measure.where, derived wrappers or join keys is equally rejected.
    const baseSplit = cohortSplitUnit();
    const joinIdx = baseSplit.nodes.findIndex((n) => n.id === "with_now");
    const preClassify = baseSplit.nodes.slice(0, joinIdx + 1);
    const coarseInMeasure: AnalysisUnit = {
      ...baseSplit,
      nodes: [
        ...preClassify,
        {
          id: "m",
          op: "aggregate",
          input: "with_now",
          group_by: ["department_id"],
          measures: {
            n: {
              op: "count_distinct",
              column: "employee_id",
              where: parseExpr("now_org_name = org_name"),
            },
          },
        },
      ],
      output: "m",
    };
    rejects(coarseInMeasure, "ORG_ATTRIBUTION_AMBIGUOUS", { viewer: d11Viewer, clock: NOV });
    assert.ok(check(coarseInMeasure, { viewer: VIEWERS.all, clock: NOV }).ok);

    const wrappedCoarse: AnalysisUnit = {
      ...baseSplit,
      nodes: [
        ...preClassify,
        {
          id: "wrap",
          op: "derive",
          input: "with_now",
          columns: { o: { expr: parseExpr("coalesce(now_org_name, '')") } },
        },
        {
          id: "m",
          op: "aggregate",
          input: "wrap",
          group_by: ["department_id"],
          measures: {
            n: { op: "count_distinct", column: "employee_id", where: parseExpr("o = org_name") },
          },
        },
      ],
      output: "m",
    };
    rejects(wrappedCoarse, "ORG_ATTRIBUTION_AMBIGUOUS", { viewer: d11Viewer, clock: NOV });

    const joinOnCoarse = draft([
      { id: "p", op: "scan", source: "promotions", time: "all_history" },
      { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
      {
        id: "j",
        op: "left_join",
        left: "p",
        right: "s",
        on: ["employee_id = employee_id", "org_name = org_name"],
        right_prefix: "now_",
        org_attribution: "left",
      },
      {
        id: "m",
        op: "aggregate",
        from: "j",
        by: ["department_id"],
        measures: { n: { op: "count" } },
      },
    ]);
    rejects(joinOnCoarse, "ORG_ATTRIBUTION_AMBIGUOUS", { viewer: d11Viewer, clock: NOV });
    rejects(joinOnCoarse, "ORG_ATTRIBUTION_AMBIGUOUS", { viewer: mixedViewer, clock: NOV });
    assert.ok(check(joinOnCoarse, { viewer: VIEWERS.all, clock: NOV }).ok);

    // Pre-aggregating the right snapshot at entity grain (by [employee_id, org_name] or min(org_name))
    // keeps the `cropped_org` scope tag, including under mixed org + dept_path authorization.
    const preAggGroup = draft([
      { id: "p", op: "scan", source: "promotions", time: "all_history" },
      { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
      {
        id: "r",
        op: "aggregate",
        from: "s",
        by: ["employee_id", "org_name"],
        measures: { k: { op: "count" } },
      },
      {
        id: "j",
        op: "left_join",
        left: "p",
        right: "r",
        on: ["employee_id = employee_id"],
        right_prefix: "now_",
        org_attribution: "left",
      },
      {
        id: "m",
        op: "aggregate",
        from: "j",
        by: ["department_id"],
        measures: {
          n: { op: "count_distinct", column: "employee_id", where: "now_org_name = org_name" },
        },
      },
    ]);
    const preAggMin = draft([
      { id: "p", op: "scan", source: "promotions", time: "all_history" },
      { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
      {
        id: "r",
        op: "aggregate",
        from: "s",
        by: ["employee_id"],
        measures: { org_name: { op: "min", column: "org_name" } },
      },
      {
        id: "j",
        op: "left_join",
        left: "p",
        right: "r",
        on: ["employee_id = employee_id"],
        right_prefix: "now_",
        org_attribution: "left",
      },
      {
        id: "m",
        op: "aggregate",
        from: "j",
        by: ["department_id"],
        measures: {
          n: { op: "count_distinct", column: "employee_id", where: "now_org_name = org_name" },
        },
      },
    ]);
    for (const u of [preAggGroup, preAggMin]) {
      rejects(u, "ORG_ATTRIBUTION_AMBIGUOUS", { viewer: d11Viewer, clock: NOV });
      rejects(u, "ORG_ATTRIBUTION_AMBIGUOUS", { viewer: mixedViewer, clock: NOV });
      assert.ok(check(u, { viewer: VIEWERS.all, clock: NOV }).ok);
    }

    // Conditional pre-aggregation (count(*) WHERE org_name = 'Org A', min(job_level) WHERE org_name = 'Org A'),
    // pre-filtering on org_name before left_join, and bare/coalesced boolean predicates all preserve cropped-org provenance.
    const preAggCondCount = draft([
      { id: "p", op: "scan", source: "promotions", time: "all_history" },
      { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
      {
        id: "r",
        op: "aggregate",
        from: "s",
        by: ["employee_id"],
        measures: { in_a: { op: "count", where: "org_name = 'Org A'" } },
      },
      {
        id: "j",
        op: "left_join",
        left: "p",
        right: "r",
        on: ["employee_id = employee_id"],
        right_prefix: "now_",
        org_attribution: "left",
      },
      {
        id: "m",
        op: "aggregate",
        from: "j",
        by: ["department_id"],
        measures: { n: { op: "count_distinct", column: "employee_id", where: "now_in_a > 0" } },
      },
    ]);
    const preAggCondMin = draft([
      { id: "p", op: "scan", source: "promotions", time: "all_history" },
      { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
      {
        id: "r",
        op: "aggregate",
        from: "s",
        by: ["employee_id"],
        measures: { lvl: { op: "min", column: "job_level", where: "org_name = 'Org A'" } },
      },
      {
        id: "j",
        op: "left_join",
        left: "p",
        right: "r",
        on: ["employee_id = employee_id"],
        right_prefix: "now_",
        org_attribution: "left",
      },
      {
        id: "m",
        op: "aggregate",
        from: "j",
        by: ["department_id"],
        measures: {
          n: { op: "count_distinct", column: "employee_id", where: "now_lvl IS NOT NULL" },
        },
      },
    ]);
    const preFilteredRight = draft([
      { id: "p", op: "scan", source: "promotions", time: "all_history" },
      { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
      { id: "f", op: "filter", from: "s", where: "org_name = 'Org A'" },
      {
        id: "j",
        op: "left_join",
        left: "p",
        right: "f",
        on: ["employee_id = employee_id"],
        right_prefix: "now_",
        org_attribution: "left",
      },
      {
        id: "m",
        op: "aggregate",
        from: "j",
        by: ["department_id"],
        measures: {
          n: { op: "count_distinct", column: "employee_id", where: "now_employee_id IS NOT NULL" },
        },
      },
    ]);
    const boolFilterUnits = ["now_in_a", "coalesce(now_in_a, false)", "now_in_a = true"].map(
      (where) =>
        draft([
          { id: "p", op: "scan", source: "promotions", time: "all_history" },
          { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
          { id: "d", op: "derive", from: "s", cols: { in_a: "org_name = 'Org A'" } },
          {
            id: "j",
            op: "left_join",
            left: "p",
            right: "d",
            on: ["employee_id = employee_id"],
            right_prefix: "now_",
            org_attribution: "left",
          },
          { id: "f", op: "filter", from: "j", where },
          {
            id: "m",
            op: "aggregate",
            from: "f",
            by: ["department_id"],
            measures: { n: { op: "count_distinct", column: "employee_id" } },
          },
        ]),
    );
    const boolMeasureUnits = [
      "now_in_a",
      "coalesce(now_in_a, false)",
      "CASE WHEN now_in_a THEN true ELSE false END",
      "NOT NOT now_in_a",
      "now_in_a IN (true)",
    ].map((where) =>
      draft([
        { id: "p", op: "scan", source: "promotions", time: "all_history" },
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "d", op: "derive", from: "s", cols: { in_a: "org_name = 'Org A'" } },
        {
          id: "j",
          op: "left_join",
          left: "p",
          right: "d",
          on: ["employee_id = employee_id"],
          right_prefix: "now_",
          org_attribution: "left",
        },
        {
          id: "m",
          op: "aggregate",
          from: "j",
          by: ["department_id"],
          measures: { n: { op: "count_distinct", column: "employee_id", where } },
        },
      ]),
    );
    for (const u of [
      preAggCondCount,
      preAggCondMin,
      preFilteredRight,
      ...boolFilterUnits,
      ...boolMeasureUnits,
    ]) {
      rejects(u, "ORG_ATTRIBUTION_AMBIGUOUS", { viewer: d11Viewer, clock: NOV });
      rejects(u, "ORG_ATTRIBUTION_AMBIGUOUS", { viewer: mixedViewer, clock: NOV });
      assert.ok(check(u, { viewer: VIEWERS.all, clock: NOV }).ok);
    }
  });

  test("an observation past the survival watermark fails closed for every viewer", () => {
    for (const viewer of [VIEWERS.deptA, VIEWERS.all])
      rejects(byDept(), "CLOCK_INVALID", { viewer, clock: { kind: "point", at: "2026-12" } });
    const duringSurv = byDept();
    duringSurv.nodes = duringSurv.nodes.map((n) =>
      n.op === "attach_survival"
        ? { ...n, time: { mode: "during", from: { kind: "clock" }, to: { kind: "clock" } } }
        : n,
    );
    for (const viewer of [VIEWERS.deptA, VIEWERS.all])
      rejects(duringSurv, "CLOCK_INVALID", { viewer, clock: { kind: "point", at: "2026-12" } });
    rejects(
      draft([
        { id: "s", op: "scan", source: "staff_snapshot", time: "at('2027-01')" },
        { id: "m", op: "aggregate", from: "s", by: [], measures: { n: { op: "count" } } },
      ]),
      "CLOCK_INVALID",
    );
    rejects(
      {
        ...draft([
          staffAt,
          { id: "m", op: "aggregate", from: "s", by: [], measures: { n: { op: "count" } } },
        ]),
        nodes: [
          {
            id: "s",
            op: "scan",
            source: "staff_snapshot",
            time: { mode: "at", point: { kind: "event_col", column: "snapshot_month" } },
          },
          { id: "m", op: "aggregate", input: "s", group_by: [], measures: { n: { op: "count" } } },
        ],
      },
      "TIME_BINDING_INVALID",
    );
  });
});

describe("7 · diff completeness", () => {
  test("distinct derived units always produce distinct structured diffs", () => {
    const registry = new UnitRegistry();
    const parent = sealRetention(registry);
    const semi = (org: string) =>
      fork(
        parent.id,
        [
          {
            kind: "insert_semi_join",
            after: "cohort",
            id: "in_target",
            right_nodes: [
              {
                id: "target",
                op: "scan",
                source: "staff_snapshot",
                time: { mode: "at", point: { kind: "clock" } },
              },
              {
                id: "target_org",
                op: "filter",
                input: "target",
                predicate: parseExpr(`org_name = '${org}'`),
              },
            ],
            right: "target_org",
            on: [{ left: "employee_id", right: "employee_id" }],
            label: "目标组",
          },
        ],
        registry,
        { id: `semi_${org.slice(-1).toLowerCase()}`, title: "派生" },
      );
    const [a, b] = [
      diffUnits(parent, semi("Org A"), registry),
      diffUnits(parent, semi("Org B"), registry),
    ];
    assert.notEqual(a.summary, b.summary);
    assert.match(a.summary, /Org A/);
    const grouped = a.entries.filter((e) => e.group_with === "in_target").map((e) => e.node_id);
    assert.deepEqual(grouped.toSorted(), ["target", "target_org"]);
    assert.ok(a.entries.every((e) => e.change !== "added" || e.after !== undefined));

    const chain = (input: string) =>
      draft([
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "f1", op: "filter", from: "s", where: "job_level = 'P6'" },
        { id: "f2", op: "filter", from: input, where: "fte > 0" },
        { id: "m", op: "aggregate", from: "f2", by: [], measures: { n: { op: "count" } } },
      ]);
    const rewired = diffUnits(chain("f1"), chain("s"), registry);
    const f2 = rewired.entries.find((e) => e.node_id === "f2");
    assert.ok(f2 && f2.change === "modified" && f2.before && f2.after);

    sealRetentionV2(registry);
    const caller = (version: string) =>
      draft([{ id: "c", op: "call", unit_id: "promoted_retention", version, args: {} }]);
    const byVersion = diffUnits(caller("1"), caller("2"), registry);
    assert.ok(byVersion.entries.length > 0);
    assert.deepEqual(diffUnits(caller("1"), caller("1"), registry).entries, []);

    // Partial vs full rewiring through an inserted filter produces distinct structured diffs and summaries.
    const fanout = (aIn: string, bIn: string, includeFilter: boolean) =>
      draft([
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        ...(includeFilter ? [{ id: "f", op: "filter", from: "s", where: "job_level = 'P5'" }] : []),
        { id: "a", op: "aggregate", from: aIn, by: [], measures: { n: { op: "count" } } },
        { id: "b", op: "aggregate", from: bIn, by: [], measures: { n: { op: "count" } } },
        { id: "u", op: "union", inputs: ["a", "b"], mode: "all" },
      ]);
    const baseFan = fanout("s", "s", false);
    const partial = diffUnits(baseFan, fanout("f", "s", true), registry);
    const full = diffUnits(baseFan, fanout("f", "f", true), registry);
    assert.notEqual(JSON.stringify(partial), JSON.stringify(full));
    assert.notEqual(partial.summary, full.summary);
    assert.deepEqual(
      partial.entries[0]?.rewired?.map((r) => r.node_id),
      ["a"],
    );
    assert.deepEqual(
      full.entries[0]?.rewired?.map((r) => r.node_id),
      ["a", "b"],
    );

    // Rewiring combined with simultaneous edits to consumer measures still yields distinct diffs.
    const edited = (aIn: string, bIn: string) =>
      draft([
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "f", op: "filter", from: "s", where: "job_level = 'P5'" },
        {
          id: "a",
          op: "aggregate",
          from: aIn,
          by: [],
          measures: { n: { op: "count_distinct", column: "employee_id" } },
        },
        {
          id: "b",
          op: "aggregate",
          from: bIn,
          by: [],
          measures: { n: { op: "count_distinct", column: "employee_id" } },
        },
        { id: "u", op: "union", inputs: ["a", "b"], mode: "all" },
      ]);
    const rewireA = diffUnits(baseFan, edited("f", "s"), registry);
    const rewireB = diffUnits(baseFan, edited("s", "f"), registry);
    assert.notEqual(JSON.stringify(rewireA), JSON.stringify(rewireB));
    assert.notEqual(rewireA.summary, rewireB.summary);
    assert.deepEqual(
      rewireA.entries.find((e) => e.node_id === "f")?.rewired?.map((r) => r.node_id),
      ["a"],
    );
    assert.deepEqual(
      rewireB.entries.find((e) => e.node_id === "f")?.rewired?.map((r) => r.node_id),
      ["b"],
    );
  });
});

describe("8 · full-surface publication safety", () => {
  const env = { catalog: guarded };

  test("sub-k groups keyed by non-public values are dropped while public keys are masked", async () => {
    const result = await run(
      draft([
        staffAt,
        {
          id: "d",
          op: "derive",
          from: "s",
          cols: { role: "CASE WHEN management_level = 1 THEN 'head' ELSE 'member' END" },
        },
        {
          id: "m",
          op: "aggregate",
          from: "d",
          by: ["department_id", "role"],
          measures: { n: { op: "count_distinct", column: "employee_id" } },
        },
      ]),
      env,
    );
    const rows = plain(result.rows);
    assert.ok(rows.length > 0);
    assert.ok(rows.every((r) => r.role === "member" && Number(r.n) >= 3));
    const publicOnly = await run(
      draft([
        staffAt,
        {
          id: "m",
          op: "aggregate",
          from: "s",
          by: ["department_id"],
          measures: { n: { op: "count_distinct", column: "employee_id" } },
        },
      ]),
      {
        catalog: defineCatalog({
          sources: {
            ...guarded.sources,
            staff_snapshot: { ...guarded.sources.staff_snapshot!, k_anonymity: 100 },
          },
        }),
      },
    );
    assert.ok(publicOnly.rows.length > 0);
    assert.ok(publicOnly.rows.every((r) => r.n?.suppressed === true));
  });

  test("row_number and running cumulative counts stay on the entity layer; cross-entity window values cannot group under k-anonymity", () => {
    const ranked = draft([
      staffAt,
      {
        id: "w",
        op: "window",
        from: "s",
        by: ["department_id"],
        order: ["management_level asc"],
        functions: { rn: { fn: "row_number" } },
      },
      { id: "m", op: "aggregate", from: "w", by: ["rn"], measures: { n: { op: "count" } } },
    ]);
    rejects(ranked, "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN");
    rejects(ranked, "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", env);

    const runningCount = draft([
      staffAt,
      {
        id: "w",
        op: "window",
        from: "s",
        by: ["department_id"],
        order: ["management_level asc"],
        functions: { seq: { fn: "count", frame: "running" } },
      },
      { id: "m", op: "aggregate", from: "w", by: ["seq"], measures: { n: { op: "count" } } },
    ]);
    rejects(runningCount, "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN");

    const copiedHead = draft([
      staffAt,
      {
        id: "w",
        op: "window",
        from: "s",
        by: ["department_id"],
        order: ["management_level asc"],
        functions: { head_level: { fn: "first_value", column: "job_level" } },
      },
      {
        id: "m",
        op: "aggregate",
        from: "w",
        by: ["department_id", "head_level"],
        measures: { n: { op: "count" } },
      },
    ]);
    rejects(copiedHead, "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", env);

    // Cross-entity window values cannot leak via measure.where, filter, or horizon_guard either.
    const copiedInMeasureWhere = draft([
      staffAt,
      {
        id: "w",
        op: "window",
        from: "s",
        by: ["org_name"],
        order: ["management_level asc"],
        functions: { head_level: { fn: "first_value", column: "job_level" } },
      },
      {
        id: "m",
        op: "aggregate",
        from: "w",
        by: ["org_name"],
        measures: {
          p9: { op: "count_distinct", column: "employee_id", where: "head_level = 'P9'" },
        },
      },
    ]);
    rejects(copiedInMeasureWhere, "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", env);

    const copiedInFilter = draft([
      staffAt,
      {
        id: "w",
        op: "window",
        from: "s",
        by: ["org_name"],
        order: ["management_level asc"],
        functions: { head_level: { fn: "first_value", column: "job_level" } },
      },
      { id: "f", op: "filter", from: "w", where: "head_level = 'P9'" },
      { id: "m", op: "aggregate", from: "f", by: ["org_name"], measures: { n: { op: "count" } } },
    ]);
    rejects(copiedInFilter, "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", env);

    const copiedInHorizon = draft([
      staffAt,
      {
        id: "w",
        op: "window",
        from: "s",
        by: ["org_name"],
        order: ["management_level asc"],
        functions: { head_date: { fn: "first_value", column: "snapshot_month" } },
      },
      {
        id: "v",
        op: "attach_survival",
        from: "w",
        source: "employment_survival",
        time: "at(clock)",
        entity_col: "employee_id",
        right_prefix: "s_",
        horizon_guard: { anchor_col: "head_date", window: "12 month", policy: "flag_immature" },
      },
      {
        id: "m",
        op: "aggregate",
        from: "v",
        by: ["org_name", "__is_mature"],
        measures: { n: { op: "count" } },
      },
    ]);
    rejects(copiedInHorizon, "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", env);

    const copiedInExcludeHorizon = draft([
      staffAt,
      {
        id: "w",
        op: "window",
        from: "s",
        by: ["org_name"],
        order: ["management_level asc"],
        functions: { head_date: { fn: "first_value", column: "snapshot_month" } },
      },
      {
        id: "v",
        op: "attach_survival",
        from: "w",
        source: "employment_survival",
        time: "at(clock)",
        entity_col: "employee_id",
        right_prefix: "s_",
        horizon_guard: { anchor_col: "head_date", window: "12 month", policy: "exclude_immature" },
      },
      {
        id: "m",
        op: "aggregate",
        from: "v",
        by: ["org_name"],
        measures: { n: { op: "count" } },
      },
    ]);
    rejects(copiedInExcludeHorizon, "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", env);

    // Intra-entity windows (partitioned by subject key) remain allowed under k-anonymity.
    const intraEntityWindow = draft([
      { id: "s", op: "scan", source: "staff_snapshot", time: "during('2026-09', '2026-11')" },
      {
        id: "w",
        op: "window",
        from: "s",
        by: ["employee_id"],
        order: ["snapshot_month asc"],
        functions: { prev_level: { fn: "lag", column: "job_level" } },
      },
      {
        id: "m",
        op: "aggregate",
        from: "w",
        by: ["org_name"],
        measures: {
          changed: {
            op: "count_distinct",
            column: "employee_id",
            where: "prev_level IS NOT NULL",
          },
        },
      },
    ]);
    assert.ok(check(intraEntityWindow, env).ok);
  });

  test("same-source separate scans keep distinct period identities, safe_ratio enforces numeric rate, and calendar dates are validated", async () => {
    const selfJoinBadPeriod = draft([
      { id: "l", op: "scan", source: "staff_snapshot", time: "at('2026-11')" },
      { id: "r", op: "scan", source: "staff_snapshot", time: "during('2026-09', '2026-11')" },
      {
        id: "j",
        op: "inner_join",
        left: "l",
        right: "r",
        on: ["employee_id = employee_id"],
        right_prefix: "r_",
        org_attribution: "left",
      },
      {
        id: "m",
        op: "aggregate",
        from: "j",
        by: ["snapshot_month"],
        measures: { total_fte: { op: "sum", column: "r_fte" } },
      },
    ]);
    rejects(selfJoinBadPeriod, "ADDITIVITY_VIOLATION");

    const selfJoinRightPeriod = draft([
      { id: "l", op: "scan", source: "staff_snapshot", time: "at('2026-11')" },
      { id: "r", op: "scan", source: "staff_snapshot", time: "during('2026-09', '2026-11')" },
      {
        id: "j",
        op: "inner_join",
        left: "l",
        right: "r",
        on: ["employee_id = employee_id"],
        right_prefix: "r_",
        org_attribution: "left",
      },
      {
        id: "m",
        op: "aggregate",
        from: "j",
        by: ["r_snapshot_month"],
        measures: { total_fte: { op: "sum", column: "r_fte" } },
      },
    ]);
    const rightRes = await run(selfJoinRightPeriod);
    assert.deepEqual(
      plain(rightRes.rows).map((r) => Number(r.total_fte)),
      [100.5, 100.5, 100.5],
    );

    const selfJoinEquatedPeriod = draft([
      { id: "l", op: "scan", source: "staff_snapshot", time: "at('2026-11')" },
      { id: "r", op: "scan", source: "staff_snapshot", time: "during('2026-09', '2026-11')" },
      {
        id: "j",
        op: "inner_join",
        left: "l",
        right: "r",
        on: ["employee_id = employee_id", "snapshot_month = snapshot_month"],
        right_prefix: "r_",
        org_attribution: "left",
      },
      {
        id: "m",
        op: "aggregate",
        from: "j",
        by: ["snapshot_month"],
        measures: { total_fte: { op: "sum", column: "r_fte" } },
      },
    ]);
    const eqRes = await run(selfJoinEquatedPeriod);
    assert.deepEqual(
      plain(eqRes.rows).map((r) => Number(r.total_fte)),
      [100.5],
    );

    // LEFT JOIN period equivalence is directional — even when both sides share the same scan node.
    const leftJoinBadRightPeriod = draft([
      { id: "l", op: "scan", source: "staff_snapshot", time: "during('2026-09', '2026-11')" },
      { id: "r", op: "scan", source: "staff_snapshot", time: "at('2026-11')" },
      {
        id: "j",
        op: "left_join",
        left: "l",
        right: "r",
        on: ["employee_id = employee_id", "snapshot_month = snapshot_month"],
        right_prefix: "r_",
        org_attribution: "left",
      },
      {
        id: "m",
        op: "aggregate",
        from: "j",
        by: ["r_snapshot_month"],
        measures: { total_fte: { op: "sum", column: "fte" } },
      },
    ]);
    rejects(leftJoinBadRightPeriod, "ADDITIVITY_VIOLATION");

    const sharedScanLeftBad = draft([
      quarter,
      { id: "r", op: "filter", from: "s", where: "snapshot_month = '2026-11-01'" },
      {
        id: "j",
        op: "left_join",
        left: "s",
        right: "r",
        on: ["employee_id = employee_id", "snapshot_month = snapshot_month"],
        right_prefix: "r_",
        org_attribution: "left",
      },
      {
        id: "m",
        op: "aggregate",
        from: "j",
        by: ["r_snapshot_month"],
        measures: { total_fte: { op: "sum", column: "fte" } },
      },
    ]);
    rejects(sharedScanLeftBad, "ADDITIVITY_VIOLATION");

    const leftJoinGoodLeftPeriod = draft([
      quarter,
      { id: "r", op: "filter", from: "s", where: "snapshot_month = '2026-11-01'" },
      {
        id: "j",
        op: "left_join",
        left: "s",
        right: "r",
        on: ["employee_id = employee_id", "snapshot_month = snapshot_month"],
        right_prefix: "r_",
        org_attribution: "left",
      },
      {
        id: "m",
        op: "aggregate",
        from: "j",
        by: ["snapshot_month"],
        measures: { total_fte: { op: "sum", column: "fte" } },
      },
    ]);
    assert.deepEqual(
      plain((await run(leftJoinGoodLeftPeriod)).rows).map((r) => Number(r.total_fte)),
      [105.5, 103.5, 100.5],
    );

    // Outer-join right keys are nullable and lose subject identity, so dedupe(employee_id, r_employee_id)
    // cannot clear `stock_of`, while dedupe(employee_id) still collapses to 1 row per employee.
    const dedupeAfterOuter = (by: string[]) =>
      draft([
        quarter,
        { id: "r", op: "filter", from: "s", where: "snapshot_month = '2026-11-01'" },
        {
          id: "j",
          op: "left_join",
          left: "s",
          right: "r",
          on: ["employee_id = employee_id", "snapshot_month = snapshot_month"],
          right_prefix: "r_",
          org_attribution: "left",
        },
        { id: "d", op: "dedupe", from: "j", by, order: ["snapshot_month desc"], keep: "first" },
        {
          id: "m",
          op: "aggregate",
          from: "d",
          by: [],
          measures: { total_fte: { op: "sum", column: "fte" }, rows: { op: "count" } },
        },
      ]);
    rejects(dedupeAfterOuter(["employee_id", "r_employee_id"]), "ADDITIVITY_VIOLATION");
    rejects(dedupeAfterOuter(["r_employee_id"]), "ADDITIVITY_VIOLATION");
    const dedupedLeftOnly = await run(dedupeAfterOuter(["employee_id"]));
    assert.deepEqual(plain(dedupedLeftOnly.rows), [{ total_fte: 105.5, rows: 115 }]);

    // Chained dedupes cannot use an upstream composite unique key to bypass subject-key verification.
    const chainedDedupe = (by: string[]) =>
      draft([
        quarter,
        { id: "r", op: "filter", from: "s", where: "snapshot_month = '2026-11-01'" },
        {
          id: "j",
          op: "left_join",
          left: "s",
          right: "r",
          on: ["employee_id = employee_id", "snapshot_month = snapshot_month"],
          right_prefix: "r_",
          org_attribution: "left",
        },
        {
          id: "pass",
          op: "dedupe",
          from: "j",
          by: ["employee_id", "r_employee_id", "snapshot_month"],
          order: ["snapshot_month desc"],
          keep: "first",
        },
        { id: "d", op: "dedupe", from: "pass", by, order: ["snapshot_month desc"], keep: "first" },
        {
          id: "m",
          op: "aggregate",
          from: "d",
          by: [],
          measures: { total_fte: { op: "sum", column: "fte" }, rows: { op: "count" } },
        },
      ]);
    rejects(chainedDedupe(["employee_id", "r_employee_id"]), "ADDITIVITY_VIOLATION");
    rejects(chainedDedupe(["r_employee_id"]), "ADDITIVITY_VIOLATION");
    assert.deepEqual(plain((await run(chainedDedupe(["employee_id"]))).rows), [
      { total_fte: 105.5, rows: 115 },
    ]);

    // Cohort org_aggregate outer joins: nullable right org columns cannot partition the stock regardless of
    // org_attribution (left / right / explicit) and across chained dedupes, while left org grain works.
    const planQuarter = {
      id: "s",
      op: "scan",
      source: "headcount_plan",
      time: "during(clock - 2 month, clock)",
    };
    const planDedupeAfterOuter = (attr: unknown, by: string[], chained: boolean) =>
      draft([
        planQuarter,
        { id: "r", op: "filter", from: "s", where: "plan_month = '2026-11-01'" },
        {
          id: "j",
          op: "left_join",
          left: "s",
          right: "r",
          on: ["org_name = org_name", "dept_path = dept_path", "plan_month = plan_month"],
          right_prefix: "r_",
          org_attribution: attr,
        },
        ...(chained
          ? [
              {
                id: "pass",
                op: "dedupe",
                from: "j",
                by: ["org_name", "dept_path", "r_org_name", "r_dept_path", "plan_month"],
                order: ["plan_month desc", "org_name asc"],
                keep: "first",
              },
            ]
          : []),
        {
          id: "d",
          op: "dedupe",
          from: chained ? "pass" : "j",
          by,
          order: ["plan_month desc", "org_name asc"],
          keep: "first",
        },
        {
          id: "m",
          op: "aggregate",
          from: "d",
          by: [],
          measures: {
            n: { op: "sum", column: "planned_headcount" },
            nr: { op: "count" },
            orgs: { op: "count_distinct", column: "org_name" },
          },
        },
      ]);
    for (const chained of [false, true]) {
      for (const attr of [
        "left",
        "right",
        { mode: "explicit", org_column: "r_org_name", context_label: "r" },
      ]) {
        assert.deepEqual(
          plain((await run(planDedupeAfterOuter(attr, ["org_name", "dept_path"], chained))).rows),
          [{ n: 156, nr: 2, orgs: 2 }],
        );
        rejects(
          planDedupeAfterOuter(attr, ["r_org_name", "r_dept_path"], chained),
          "ADDITIVITY_VIOLATION",
        );
        rejects(
          planDedupeAfterOuter(attr, ["org_name", "r_org_name"], chained),
          "ADDITIVITY_VIOLATION",
        );
      }
      rejects(
        planDedupeAfterOuter(
          { mode: "explicit", org_column: "r_org_name", context_label: "r" },
          ["r_org_name"],
          chained,
        ),
        "ADDITIVITY_VIOLATION",
      );
    }

    // Distinct relative table_ref paths (including nested `versions` dirs) produce distinct logicDigests;
    // the same logical path across publication versions matches.
    const uDigest = draft([
      staffAt,
      { id: "m", op: "aggregate", from: "s", by: [], measures: { n: { op: "count" } } },
    ]);
    const digestFor = (ref: string) => {
      const c = structuredClone(fx.catalog);
      c.sources.staff_snapshot!.table_ref = ref;
      return logicDigest(uDigest, new UnitRegistry(), defineCatalog(c));
    };
    assert.notEqual(digestFor("a/staff.parquet"), digestFor("b/staff.parquet"));
    assert.equal(
      digestFor("/root/versions/v1/a/staff.parquet"),
      digestFor("/root/versions/v2/a/staff.parquet"),
    );
    assert.equal(digestFor("a/staff.parquet"), digestFor("/root/versions/v1/a/staff.parquet"));
    assert.notEqual(
      digestFor("a/versions/local/staff.parquet"),
      digestFor("b/versions/local/staff.parquet"),
    );
    assert.equal(
      digestFor("a/versions/local/staff.parquet"),
      digestFor("/root/versions/v1/a/versions/local/staff.parquet"),
    );

    const nonNumericRatio = draft([
      staffAt,
      {
        id: "m",
        op: "aggregate",
        from: "s",
        by: ["org_name"],
        measures: {
          bad: {
            op: "safe_ratio",
            numerator: { op: "count" },
            denominator: { op: "min", column: "job_level" },
          },
        },
      },
    ]);
    rejects(nonNumericRatio, "TYPE_MISMATCH");

    const downgradedRatio = draft([
      staffAt,
      {
        id: "m",
        op: "aggregate",
        from: "s",
        by: ["org_name"],
        measures: {
          share: {
            op: "safe_ratio",
            quantity: "flow",
            numerator: { op: "count", where: "job_level = 'P5'" },
            denominator: { op: "count" },
          },
        },
      },
    ]);
    rejects(downgradedRatio, "ADDITIVITY_VIOLATION");

    const invalidDate = draft([
      staffAt,
      { id: "f", op: "filter", from: "s", where: "snapshot_month >= '2026-02-31'" },
      { id: "m", op: "aggregate", from: "f", by: [], measures: { n: { op: "count" } } },
    ]);
    rejects(invalidDate, "TYPE_MISMATCH");

    const invalidDateParam = draft(
      [
        staffAt,
        { id: "f", op: "filter", from: "s", where: "snapshot_month >= param(cutoff)" },
        { id: "m", op: "aggregate", from: "f", by: [], measures: { n: { op: "count" } } },
      ],
      { params: [{ name: "cutoff", type: "date", title: "截止日", default: "2026-11-01" }] },
    );
    rejects(invalidDateParam, "PARAM_INVALID", { params: { cutoff: "2026-02-31" } });
  });

  test("implicit sensitivities (attach_survival.extra_on, default_predicate) and raw-catalog strict_anonymous checks fail closed", () => {
    const sensMonth = defineCatalog({
      sources: {
        ...fx.catalog.sources,
        staff_snapshot: {
          ...fx.catalog.sources.staff_snapshot!,
          columns: {
            ...fx.catalog.sources.staff_snapshot!.columns,
            snapshot_month: {
              ...fx.catalog.sources.staff_snapshot!.columns.snapshot_month!,
              sensitivity: ["restricted_perf"],
            },
          },
        },
      },
    });
    const extraOnSens = draft([
      { id: "s", op: "scan", source: "staff_snapshot", time: "all_history" },
      {
        id: "v",
        op: "attach_survival",
        from: "s",
        source: "employment_survival",
        time: "all_history",
        entity_col: "employee_id",
        extra_on: ["snapshot_month = status_month"],
        right_prefix: "sv_",
      },
      { id: "m", op: "aggregate", from: "v", by: [], measures: { n: { op: "count" } } },
    ]);
    rejects(extraOnSens, "SENSITIVITY_UNAUTHORIZED", { catalog: sensMonth, viewer: VIEWERS.all });
    assert.ok(check(extraOnSens, { catalog: sensMonth, viewer: VIEWERS.admin }).ok);

    const sensDefaultPred = defineCatalog({
      sources: {
        ...fx.catalog.sources,
        staff_snapshot: {
          ...fx.catalog.sources.staff_snapshot!,
          default_predicate: parseExpr("perf_rating = 'A'"),
        },
      },
    });
    const countWithSensDefault = draft([
      staffAt,
      { id: "m", op: "aggregate", from: "s", by: [], measures: { n: { op: "count" } } },
    ]);
    rejects(countWithSensDefault, "SENSITIVITY_UNAUTHORIZED", {
      catalog: sensDefaultPred,
      viewer: VIEWERS.all,
    });
    assert.ok(check(countWithSensDefault, { catalog: sensDefaultPred, viewer: VIEWERS.admin }).ok);

    // UNION DISTINCT compares every output column (including restricted perf_rating), while UNION ALL does not.
    const unionDistinct = draft([
      { id: "a", op: "scan", source: "staff_snapshot", time: "at('2026-11')" },
      { id: "b", op: "scan", source: "staff_snapshot", time: "at('2026-11')" },
      { id: "u", op: "union", inputs: ["a", "b"], mode: "distinct" },
      { id: "m", op: "aggregate", from: "u", by: [], measures: { n: { op: "count" } } },
    ]);
    rejects(unionDistinct, "SENSITIVITY_UNAUTHORIZED", { viewer: VIEWERS.all });
    assert.ok(check(unionDistinct, { viewer: VIEWERS.admin }).ok);
    const unionAll = draft([
      { id: "a", op: "scan", source: "staff_snapshot", time: "at('2026-11')" },
      { id: "b", op: "scan", source: "staff_snapshot", time: "at('2026-11')" },
      { id: "u", op: "union", inputs: ["a", "b"], mode: "all" },
      { id: "m", op: "aggregate", from: "u", by: [], measures: { n: { op: "count" } } },
    ]);
    assert.ok(check(unionAll, { viewer: VIEWERS.all }).ok);

    // Even if a caller passes an unvalidated raw Catalog bypassing defineCatalog, typeCheck still blocks
    // anonymous-key filtering and PII grouping (including for pii_drilldown viewers).
    const rawUnsafeSurvey: Catalog = {
      sources: {
        ...fx.catalog.sources,
        enps_survey: {
          ...fx.catalog.sources.enps_survey!,
          safe_slice_dimensions: ["org_name", "response_id", "secret_name"],
          columns: {
            ...fx.catalog.sources.enps_survey!.columns,
            secret_name: { scalar: "string", title: "匿名不应含实名", pii: true },
          },
        },
      },
    };
    const filterByAnonKey = draft([
      {
        id: "q",
        op: "survey_summarize",
        source: "enps_survey",
        time: "all_history",
        where: "response_id = 'R1'",
        by: ["org_name"],
        measures: { n: { op: "count_distinct", column: "response_id" } },
      },
    ]);
    assert.equal(
      check(filterByAnonKey, { catalog: rawUnsafeSurvey, viewer: VIEWERS.admin }).ok,
      false,
    );
    const groupByPii = draft([
      {
        id: "q",
        op: "survey_summarize",
        source: "enps_survey",
        time: "all_history",
        by: ["secret_name"],
        measures: { n: { op: "count_distinct", column: "response_id" } },
      },
    ]);
    assert.equal(check(groupByPii, { catalog: rawUnsafeSurvey, viewer: VIEWERS.admin }).ok, false);
  });

  test("horizon_guard anchor_col propagates sensitivity and strict-anonymous catalogs forbid identity keys in safe_slice_dimensions", () => {
    const sensPromo = defineCatalog({
      sources: {
        ...fx.catalog.sources,
        promotions: {
          ...fx.catalog.sources.promotions!,
          columns: {
            ...fx.catalog.sources.promotions!.columns,
            promotion_date: {
              ...fx.catalog.sources.promotions!.columns.promotion_date!,
              sensitivity: ["restricted_perf"],
            },
          },
        },
      },
    });
    const horizonOnSensitive = draft([
      { id: "p", op: "scan", source: "promotions", time: "all_history" },
      {
        id: "v",
        op: "attach_survival",
        from: "p",
        source: "employment_survival",
        time: "all_history",
        entity_col: "employee_id",
        right_prefix: "s_",
        horizon_guard: {
          anchor_col: "promotion_date",
          window: "18 month",
          policy: "exclude_immature",
        },
      },
      { id: "m", op: "aggregate", from: "v", by: [], measures: { n: { op: "count" } } },
    ]);
    rejects(horizonOnSensitive, "SENSITIVITY_UNAUTHORIZED", {
      catalog: sensPromo,
      viewer: VIEWERS.all,
    });
    assert.ok(check(horizonOnSensitive, { catalog: sensPromo, viewer: VIEWERS.admin }).ok);

    assert.throws(
      () =>
        defineCatalog({
          sources: {
            ...fx.catalog.sources,
            enps_survey: {
              ...fx.catalog.sources.enps_survey!,
              safe_slice_dimensions: ["org_name", "response_id"],
            },
          },
        }),
      (e: unknown) => e instanceof KernelError && e.diagnostics[0]?.code === "CATALOG_INVALID",
    );
  });

  test("k-guarded censor probes never publish a small immature count", async () => {
    const result = await run(retention18mUnit(), {
      ...env,
      clock: { kind: "point", at: "2026-11" },
    });
    const counts = result.meta.censored_counts;
    assert.ok(counts.length > 0);
    for (const c of counts)
      assert.ok(c.count === 0 || c.count === null || c.count >= 50, JSON.stringify(c));
    assert.ok(counts.some((c) => c.suppressed && c.count === null));
    assert.match(result.narrative.steps.join("\n"), /少于 50 条未成熟样本已隐藏/);
  });

  test("unreachable branches never emit censor probes or bypass sensitivity authorization", async () => {
    const deadAuthorized = draft(
      [
        staffAt,
        {
          id: "out",
          op: "aggregate",
          from: "s",
          by: ["org_name"],
          measures: { n: { op: "count" } },
        },
        { id: "promo", op: "scan", source: "promotions", time: "all_history" },
        {
          id: "dead_surv",
          op: "attach_survival",
          from: "promo",
          source: "employment_survival",
          time: "all_history",
          entity_col: "employee_id",
          right_prefix: "s_",
          horizon_guard: {
            anchor_col: "promotion_date",
            window: "18 month",
            policy: "exclude_immature",
          },
        },
      ],
      { output: "out" },
    );
    const res = await run(deadAuthorized);
    assert.deepEqual(res.meta.censored_counts, []);
    assert.equal(res.meta.effective_watermarks.employment_survival, undefined);

    const deadUnauthorized = draft(
      [
        staffAt,
        {
          id: "out",
          op: "aggregate",
          from: "s",
          by: ["org_name"],
          measures: { n: { op: "count" } },
        },
        { id: "secret", op: "filter", from: "s", where: "perf_rating = 'A'" },
        {
          id: "dead_surv",
          op: "attach_survival",
          from: "secret",
          source: "employment_survival",
          time: "all_history",
          entity_col: "employee_id",
          right_prefix: "s_",
          horizon_guard: {
            anchor_col: "snapshot_month",
            window: "18 month",
            policy: "exclude_immature",
          },
        },
      ],
      { output: "out" },
    );
    rejects(deadUnauthorized, "SENSITIVITY_UNAUTHORIZED", { viewer: VIEWERS.all });
  });

  test("published cards drop regression assertions", () => {
    const registry = new UnitRegistry();
    const sealed = sealRetention(registry);
    const withAssertions = {
      ...sealed,
      assertions: [{ id: "a", description: "d", clock: NOV, column: "promoted", expect: 1 }],
    };
    assert.ok(formatHybridUnit(withAssertions).assertions?.length);
    assert.equal(
      formatHybridUnit(withAssertions, { include_assertions: false }).assertions,
      undefined,
    );
  });
});

describe("9 · closed-world axioms", () => {
  /** The fixture catalog with `edit` applied to a deep copy of its sources. */
  function variant(edit: (sources: Catalog["sources"]) => void, base = fx.catalog): Catalog {
    const sources = structuredClone(base.sources);
    edit(sources);
    return defineCatalog({ sources });
  }
  const catalogs: Record<string, Catalog> = {
    fixture: fx.catalog,
    tightened: variant((s) => {
      s.enps_survey!.k_anonymity = 10;
      s.staff_snapshot!.columns.fte!.sensitivity = ["restricted_comp"];
      s.terminations!.sensitivity = ["restricted_exit"];
      s.terminations!.columns.leave_type!.pii = true;
    }),
    relaxed: variant((s) => {
      s.enps_survey!.k_anonymity = 3;
      delete s.staff_snapshot!.columns.perf_rating!.sensitivity;
    }),
    revoked: variant((s) => {
      s.enps_survey!.safe_slice_dimensions = ["org_name"];
      delete s.staff_snapshot!.org_scope!.dept_id_column;
      s.offers!.k_anonymity = 3;
    }),
    pruned: variant((s) => {
      delete s.offers;
      delete s.enps_survey!.columns.tenure_band;
      delete s.staff_snapshot!.columns.job_level;
    }),
    restructured: variant((s) => {
      delete s.promotions!.org_scope!.dept_path_column;
    }),
    reclassified: variant((s) => {
      s.staff_snapshot!.columns.job_level!.identity = {
        entity: "employee",
        class: "reference_key",
      };
      s.enps_survey!.safe_slice_dimensions!.push("score");
    }),
  };
  /** Rejects with `code` and nothing else, so the regression pins the intended axiom. */
  const rejectsOnly = (unit: AnalysisUnit, code: DiagnosticCode, env: Env = {}) => {
    const r = check(unit, env);
    assert.ok(!r.ok, `expected ${code}`);
    assert.deepEqual([...new Set(r.diagnostics.map((d) => d.code))], [code]);
  };
  const policies = Object.entries(catalogs).map(([name, c]) => [name, extractPolicy(c)] as const);
  const under = (current: Catalog, historical = fx.catalog) =>
    applyPolicy(historical, policyMeet(extractPolicy(historical), extractPolicy(current)));

  test("the 7×7 policy meet is idempotent, commutative, associative and a lower bound", () => {
    assert.equal(policies.length, 7);
    for (const [a, pa] of policies) {
      assert.deepEqual(policyMeet(pa, pa), pa, `${a} ∧ ${a}`);
      for (const [b, pb] of policies) {
        const ab = policyMeet(pa, pb);
        assert.deepEqual(ab, policyMeet(pb, pa), `${a} ∧ ${b}`);
        assert.deepEqual(policyMeet(ab, pa), ab, `${a} ∧ ${b} ≤ ${a}`);
        for (const [c, pc] of policies)
          assert.deepEqual(
            policyMeet(ab, pc),
            policyMeet(pa, policyMeet(pb, pc)),
            `(${a} ∧ ${b}) ∧ ${c}`,
          );
      }
    }
  });

  test("applying a met policy to a historical catalog round-trips exactly", () => {
    for (const [h, historical] of Object.entries(catalogs))
      for (const [c, current] of Object.entries(catalogs)) {
        const met = policyMeet(extractPolicy(historical), extractPolicy(current));
        const applied = applyPolicy(historical, met);
        assert.doesNotThrow(() => defineCatalog(applied), `${h} under ${c}`);
        assert.deepEqual(extractPolicy(applied), met, `${h} under ${c}`);
      }

    const named = (name: string) => under(catalogs[name]!);
    assert.equal(named("tightened").sources.enps_survey!.k_anonymity, 10);
    assert.equal(named("relaxed").sources.enps_survey!.k_anonymity, 5);
    assert.deepEqual(named("relaxed").sources.staff_snapshot!.columns.perf_rating!.sensitivity, [
      "restricted_perf",
    ]);
    assert.equal(named("revoked").sources.staff_snapshot!.org_scope!.dept_id_column, undefined);
    assert.deepEqual(named("revoked").sources.enps_survey!.safe_slice_dimensions, ["org_name"]);
    assert.equal(named("pruned").sources.offers, undefined);
    assert.equal(named("pruned").sources.staff_snapshot!.columns.job_level, undefined);
    assert.equal(named("restructured").sources.promotions, undefined);
    assert.deepEqual(named("reclassified").sources.staff_snapshot!.columns.job_level!.identity, {
      entity: "employee",
      class: "reference_key",
      person_entity: true,
    });
    assert.equal(named("reclassified").sources.enps_survey!.columns.score!.quantity, undefined);

    // A policy the historical schema cannot satisfy drops the source instead of widening it.
    const base = extractPolicy(fx.catalog);
    const { employee_type: _, ...columns } = base.sources.staff_snapshot!.columns;
    const unsatisfiable = {
      sources: { ...base.sources, staff_snapshot: { ...base.sources.staff_snapshot!, columns } },
    };
    assert.equal(applyPolicy(fx.catalog, unsatisfiable).sources.staff_snapshot, undefined);
  });

  test("a personal reference_key and a score promoted to a slice reject both in place and under the meet", () => {
    const byLevel = draft([
      staffAt,
      { id: "m", op: "aggregate", from: "s", by: ["job_level"], measures: { n: { op: "count" } } },
    ]);
    const scoreAvg = draft([
      {
        id: "e",
        op: "survey_summarize",
        source: "enps_survey",
        time: "latest_on_or_before(clock)",
        by: [],
        measures: { score: { op: "avg", column: "score" } },
      },
    ]);
    const cases: [AnalysisUnit, DiagnosticCode][] = [
      [byLevel, "IDENTITY_LEAK_FORBIDDEN"],
      [scoreAvg, "STRICT_ANONYMOUS_FILTER_FORBIDDEN"],
    ];
    for (const [u, code] of cases) {
      const r = check(u);
      assert.ok(r.ok, JSON.stringify(!r.ok && r.diagnostics));
      for (const catalog of [catalogs.reclassified!, under(catalogs.reclassified!)])
        rejects(u, code, { catalog });
    }
  });

  test("suppressionSubsumes accepts only an equally or more suppressed recorded contract", () => {
    const byDept = draft([
      staffAt,
      {
        id: "m",
        op: "aggregate",
        from: "s",
        by: ["department_id"],
        measures: { n: { op: "count" }, fte: { op: "sum", column: "fte" } },
      },
    ]);
    const contract = (catalog: Catalog, unit = byDept): SuppressionContract => {
      const r = check(unit, { catalog });
      assert.ok(r.ok, JSON.stringify(!r.ok && r.diagnostics));
      return r.checked.suppression;
    };
    const recorded = contract(guarded);
    assert.deepEqual(recorded.source_k, { staff_snapshot: 3 });
    assert.deepEqual(recorded.gates, [
      { node_id: "m", k: 3, having_min_support: false, masked_columns: ["fte", "n"] },
    ]);
    assert.ok(suppressionSubsumes(recorded, recorded));
    // Lowered k or an unguarded catalog stays subsumed; raised k or a revoked public key does not.
    assert.ok(suppressionSubsumes(contract(fx.catalog), recorded));
    const raised = variant((s) => {
      s.staff_snapshot!.k_anonymity = 8;
    }, guarded);
    assert.ok(!suppressionSubsumes(contract(raised), recorded));
    const deptRevoked = variant((s) => {
      delete s.staff_snapshot!.org_scope!.dept_id_column;
    }, guarded);
    const revokedContract = contract(deptRevoked);
    assert.equal(revokedContract.gates[0]!.having_min_support, true);
    assert.ok(!suppressionSubsumes(revokedContract, recorded));
    assert.ok(suppressionSubsumes(recorded, revokedContract));
    // A gate the recorded run never enforced, a missing source or a dropped mask fails closed.
    const empty: SuppressionContract = { source_k: {}, gates: [] };
    assert.ok(!suppressionSubsumes(recorded, empty));
    assert.ok(suppressionSubsumes(empty, empty));
    assert.ok(
      !suppressionSubsumes(recorded, {
        ...recorded,
        gates: [{ ...recorded.gates[0]!, masked_columns: ["n"] }],
      }),
    );
    assert.ok(!suppressionSubsumes(recorded, { ...recorded, gates: [] }));
    // The horizon_guard censor is a gate of its own.
    const censored = contract(guarded, retention18mUnit());
    assert.ok(
      censored.gates.some((g) => g.node_id === "joined" && g.k > 0),
      JSON.stringify(censored),
    );
    assert.ok(
      !suppressionSubsumes(censored, {
        ...censored,
        gates: censored.gates.filter((g) => g.node_id !== "joined"),
      }),
    );
  });

  test("a default_predicate reading PII rejects before the first execution", () => {
    const leaky = variant((s) => {
      s.staff_snapshot!.default_predicate = {
        kind: "binary",
        op: "neq",
        left: { kind: "col", name: "employee_name" },
        right: { kind: "lit", value: "Person 01" },
      };
    });
    const count = draft([
      staffAt,
      { id: "m", op: "aggregate", from: "s", by: [], measures: { n: { op: "count" } } },
    ]);
    rejects(count, "PII_UNAUTHORIZED", { catalog: leaky });
    assert.ok(check(count, { catalog: leaky, viewer: VIEWERS.admin }).ok);
    assert.ok(check(count).ok);
  });

  test("axiom 1: joins, windows, unions and copies never resurrect a summable stock", async () => {
    const latest = {
      id: "r",
      op: "dedupe",
      from: "s",
      by: ["employee_id"],
      order: ["snapshot_month desc"],
      keep: "first",
    };
    const total = (from: string, by: string[] = [], column = "fte") => ({
      id: "m",
      op: "aggregate",
      from,
      by,
      measures: { sum_fte: { op: "sum", column }, n: { op: "count" } },
    });
    // P0-1a: a self-join against the latest snapshot replicates each person per left month.
    for (const op of ["left_join", "inner_join"])
      for (const self of [true, false]) {
        const steps = [
          quarter,
          ...(self ? [] : [{ ...quarter, id: "t" }]),
          { ...latest, from: self ? "s" : "t" },
          { id: "j", op, left: "s", right: "r", right_prefix: "r_", on: ["employee_id"] },
          total("j", ["r_snapshot_month"]),
        ];
        rejectsOnly(draft(steps), "ADDITIVITY_VIOLATION");
      }
    // P0-1b: deduping a period join by the left unit must not count right stocks once.
    const byMonth = {
      id: "l",
      op: "dedupe",
      from: "s",
      by: ["snapshot_month"],
      order: ["job_level desc", "employee_id asc"],
      keep: "first",
    };
    const months = ["2026-09-01", "2026-10-01", "2026-11-01"];
    const rows = fx.data.staff_snapshot.filter(
      (x) => x.employee_type === "regular" && months.includes(String(x.snapshot_month)),
    );
    const pick = [...new Set(rows.map((x) => String(x.employee_id)))]
      .sort()
      .find((id) => rows.filter((x) => x.employee_id === id).length === 3)!;
    for (const op of ["left_join", "inner_join"])
      for (const right of [
        [{ ...quarter, id: "r" }],
        [
          { ...quarter, id: "rs" },
          { id: "r", op: "filter", from: "rs", where: `employee_id = '${pick}'` },
        ],
      ])
        rejectsOnly(
          draft([
            quarter,
            byMonth,
            ...right,
            { id: "j", op, left: "l", right: "r", on: ["snapshot_month"], right_prefix: "r_" },
            {
              id: "a",
              op: "dedupe",
              from: "j",
              by: ["employee_id"],
              order: ["r_fte desc"],
              keep: "first",
            },
            total("a", [], "r_fte"),
          ]),
          "ADDITIVITY_VIOLATION",
          { viewer: VIEWERS.admin },
        );
    // P0-2: window outputs, coalesced periods and unions are unsummable.
    const lag = (by: string[]) => ({
      id: "w",
      op: "window",
      from: "s",
      by,
      order: ["snapshot_month asc", "department_id asc"],
      functions: { prev: { fn: "lag", column: "fte" } },
    });
    const copy = {
      id: "c",
      op: "derive",
      from: "s",
      cols: { month_copy: "coalesce(snapshot_month, snapshot_month)" },
    };
    const max = (from: string, by: string[]) => ({
      id: "w",
      op: "aggregate",
      from,
      by,
      measures: { x: { op: "max", column: "fte" } },
    });
    const sumX = {
      id: "t",
      op: "aggregate",
      from: "w",
      by: [],
      measures: { t: { op: "sum", column: "x" } },
    };
    const unsummable: unknown[][] = [
      [quarter, lag([]), total("w", ["snapshot_month"], "prev")],
      [quarter, lag(["employee_id"]), total("w", ["snapshot_month"], "prev")],
      [quarter, max("s", ["snapshot_month"]), sumX],
      [quarter, copy, max("c", ["month_copy"]), sumX],
      [quarter, copy, max("c", ["employee_id", "month_copy"]), sumX],
      [
        quarter,
        { id: "u", op: "union", inputs: ["s", "s"], mode: "all" },
        max("u", ["employee_id", "snapshot_month"]),
        sumX,
      ],
      [
        quarter,
        {
          id: "w",
          op: "window",
          from: "s",
          by: [],
          order: ["snapshot_month asc"],
          functions: { x: { fn: "sum", column: "fte" } },
        },
        total("w", ["snapshot_month"], "x"),
      ],
      [
        quarter,
        {
          id: "w",
          op: "window",
          from: "s",
          by: ["snapshot_month"],
          order: ["fte desc"],
          functions: { x: { fn: "sum", column: "fte", frame: "partition" } },
        },
        total("w", ["snapshot_month"], "x"),
      ],
      [
        { id: "p", op: "scan", source: "promotions", time: "all_history" },
        {
          id: "c",
          op: "derive",
          from: "p",
          cols: { m: "coalesce(promotion_date, promotion_date)" },
        },
        {
          id: "w",
          op: "aggregate",
          from: "c",
          by: ["org_name", "m"],
          measures: { x: { op: "count_distinct", column: "employee_id", quantity: "stock" } },
        },
        sumX,
      ],
    ];
    for (const steps of unsummable) rejectsOnly(draft(steps), "ADDITIVITY_VIOLATION");
    // Positive control: a per-month quarter sum stays exact.
    assert.deepEqual(
      plain((await run(draft([quarter, total("s", ["snapshot_month"])]))).rows).map(
        (r) => r.sum_fte,
      ),
      [105.5, 103.5, 100.5],
    );
  });

  test("axiom 2: every org-cropped observation taints entity membership across left, semi and anti joins", () => {
    const env = { viewer: { ...VIEWERS.deptA, authorized_orgs: ["Org B"] } };
    const l = { ...staffAt, id: "l" };
    const count = (from: string) => ({
      id: "m",
      op: "aggregate",
      from,
      by: [],
      measures: { n: { op: "count" } },
    });
    const membership = (op: string, right: string) => [
      {
        id: "j",
        op,
        left: "l",
        right,
        on: ["employee_id"],
        ...(op === "left_join" ? { right_prefix: "r_", org_attribution: "left" } : {}),
      },
      op === "left_join"
        ? { ...count("j"), measures: { n: { op: "count", column: "r_employee_id" } } }
        : count("j"),
    ];
    const scoped = [
      staffAt,
      { id: "d", op: "derive", from: "s", cols: { mark: "'Org A'" } },
      { id: "a", op: "select", from: "s", cols: ["employee_id", "org_name"] },
      { id: "b", op: "select", from: "d", cols: ["employee_id", "mark as org_name"] },
    ];
    const survivalBase = [
      { ...staffAt, id: "b", time: "at(clock - 2 month)" },
      {
        id: "d",
        op: "derive",
        from: "b",
        cols: { a: "CASE WHEN org_name = 'Org A' THEN snapshot_month ELSE NULL END" },
      },
    ];
    const attach = (extra: Record<string, unknown>) => ({
      id: "v",
      op: "attach_survival",
      source: "employment_survival",
      from: "d",
      time: "at(clock - 2 month)",
      entity_col: "employee_id",
      right_prefix: "v_",
      ...extra,
    });
    const taintedRights: Record<string, unknown[]> = {
      "union distinct + count = 1": [
        ...scoped,
        { id: "u", op: "union", inputs: ["a", "b"], mode: "distinct" },
        {
          id: "r",
          op: "aggregate",
          from: "u",
          by: ["employee_id"],
          measures: { k: { op: "count" } },
        },
        { id: "f", op: "filter", from: "r", where: "k = 1" },
      ],
      "union all + entity aggregate + count = 2": [
        ...scoped,
        { id: "u", op: "union", inputs: ["a", "b"], mode: "all" },
        {
          id: "r",
          op: "aggregate",
          from: "u",
          by: ["employee_id", "org_name"],
          measures: { k: { op: "count" } },
        },
        { id: "f", op: "filter", from: "r", where: "k = 2" },
      ],
      "attach_survival extra_on": [
        ...survivalBase,
        attach({ extra_on: ["a = status_month"] }),
        { id: "f", op: "filter", from: "v", where: "v_status_month IS NOT NULL" },
      ],
      "attach_survival horizon_guard": [
        ...survivalBase,
        attach({
          horizon_guard: { anchor_col: "a", window: "1 month", policy: "exclude_immature" },
        }),
        { id: "f", op: "filter", from: "v", where: "employee_id IS NOT NULL" },
      ],
      "window over org_name": [
        staffAt,
        {
          id: "w",
          op: "window",
          from: "s",
          by: ["org_name"],
          order: ["fte desc"],
          functions: { rn: { fn: "row_number" } },
        },
        { id: "f", op: "filter", from: "w", where: "rn <= 60" },
      ],
      "sort_limit by org_name": [
        staffAt,
        {
          id: "f",
          op: "sort_limit",
          from: "s",
          order: ["org_name asc", "fte desc"],
          limit: 60,
        },
      ],
      "dedupe by org_name": [
        staffAt,
        {
          id: "f",
          op: "dedupe",
          from: "s",
          by: ["org_name"],
          order: ["fte desc"],
          keep: "first",
        },
      ],
    };
    for (const [label, right] of Object.entries(taintedRights))
      for (const op of ["left_join", "semi_join", "anti_join"]) {
        const u = draft([l, ...right, ...membership(op, "f")]);
        const r = check(u, env);
        assert.deepEqual(
          r.ok ? [] : [...new Set(r.diagnostics.map((d) => d.code))],
          ["ORG_ATTRIBUTION_AMBIGUOUS"],
          `${label} ${op}`,
        );
        assert.ok(check(u).ok, `${label} ${op} for a full-org viewer`);
      }

    // A default_predicate that reads the cropped org column taints the scan itself.
    const orgPredicate = variant((s) => {
      s.staff_snapshot!.default_predicate = parseExpr(
        "employee_type = 'regular' AND org_name <> 'Org C'",
      );
    });
    for (const op of ["left_join", "semi_join", "anti_join"]) {
      rejectsOnly(draft([l, staffAt, ...membership(op, "s")]), "ORG_ATTRIBUTION_AMBIGUOUS", {
        ...env,
        catalog: orgPredicate,
      });
      assert.ok(check(draft([l, staffAt, ...membership(op, "s")]), env).ok, op);
    }

    // Positive controls: a same-department membership and company-wide survival stay admissible.
    const sameDept = [
      staffAt,
      { id: "f", op: "filter", from: "s", where: "department_id = 'D10'" },
    ];
    for (const op of ["left_join", "semi_join", "anti_join"])
      assert.ok(check(draft([l, ...sameDept, ...membership(op, "f")]), env).ok, op);
    for (const u of [retention18mUnit(), promotedRetentionDraft()]) {
      const r = check(u, env);
      assert.ok(r.ok, JSON.stringify(!r.ok && r.diagnostics));
    }
  });

  test("v3.5 review regressions: org_aggregate physical grain, lossless join domains and normalized personal identity", () => {
    // P0-1: tightening policy must never strip a physical grain column from an `org_aggregate`
    // source and manufacture a coarser unique key; a grain-changing org_aggregate drops out.
    const planWithDept = variant((s) => {
      s.headcount_plan!.columns.department_id = { scalar: "string", title: "部门" };
      s.headcount_plan!.org_scope = {
        org_column: "org_name",
        dept_id_column: "department_id",
        context_label: "编制归属",
      };
    });
    const planWithoutDept = variant((s) => {
      s.headcount_plan!.columns.department_id = { scalar: "string", title: "部门" };
      s.headcount_plan!.org_scope = { org_column: "org_name", context_label: "编制归属" };
    });
    const metPlan = policyMeet(extractPolicy(planWithDept), extractPolicy(planWithoutDept));
    assert.equal(metPlan.sources.headcount_plan, undefined);
    assert.equal(applyPolicy(planWithDept, metPlan).sources.headcount_plan, undefined);
    // Same physical grain preserved when both sides keep `dept_id_column`.
    const metSamePlan = policyMeet(extractPolicy(planWithDept), extractPolicy(planWithDept));
    assert.equal(
      applyPolicy(planWithDept, metSamePlan).sources.headcount_plan?.org_scope?.dept_id_column,
      "department_id",
    );

    // P0-2: numeric join keys can coerce widths lossily in SQL (FLOAT/INT, DOUBLE/BIGINT), so
    // `joinGrain` refuses to treat a numeric join key as a uniqueness proof for stocks.
    const numericJoinStock = draft([
      staffAt,
      {
        id: "r",
        op: "dedupe",
        from: "s",
        by: ["management_level"],
        order: ["fte desc"],
        keep: "first",
      },
      {
        id: "j",
        op: "inner_join",
        left: "s",
        right: "r",
        on: ["management_level = management_level"],
        right_prefix: "r_",
        org_attribution: "left",
      },
      {
        id: "m",
        op: "aggregate",
        from: "j",
        by: [],
        measures: { t: { op: "sum", column: "fte" } },
      },
    ]);
    rejectsOnly(numericJoinStock, "ADDITIVITY_VIOLATION");

    // P1: equivalent `person_entity` encodings on `employee` (omitted, false, true) commute in
    // `policyMeet` and never drop the source.
    const empVariant = (flag: boolean | undefined) =>
      variant((s) => {
        const base = s.staff_snapshot!.columns.employee_id!.identity!;
        s.staff_snapshot!.columns.employee_id!.identity =
          flag === undefined
            ? { entity: base.entity, class: base.class }
            : { entity: base.entity, class: base.class, person_entity: flag };
      });
    const empCatalogs = [empVariant(undefined), empVariant(false), empVariant(true)];
    for (const a of empCatalogs)
      for (const b of empCatalogs) {
        const [pa, pb] = [extractPolicy(a), extractPolicy(b)];
        const ab = policyMeet(pa, pb);
        assert.deepEqual(ab, policyMeet(pb, pa));
        assert.ok(ab.sources.staff_snapshot?.columns.employee_id?.personal_identity);
        const applied = applyPolicy(a, ab);
        assert.ok(applied.sources.staff_snapshot);
        assert.deepEqual(extractPolicy(applied), ab);
      }
  });
});
