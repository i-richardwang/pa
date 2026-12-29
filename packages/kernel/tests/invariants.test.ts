import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, describe, test } from "bun:test";
import { compileHybridUnit, formatHybridUnit } from "../src/engine/hybrid.ts";
import { diffDefinitions } from "../src/engine/diff.ts";
import { unfold, UnitRegistry } from "../src/engine/lifecycle.ts";
import { defineCatalog, type Catalog, type PublicationManifest } from "../src/engine/catalog.ts";
import {
  executeUnit,
  mapDuckDbType,
  stampPhysicalTypes,
  type ExecutionResult,
} from "../src/engine/executor.ts";
import { extractPolicy, policyMeet } from "../src/engine/policy.ts";
import { governs } from "../src/engine/source_read.ts";
import { KernelError, type DiagnosticCode } from "../src/protocol/types.ts";
import { censorScopes, projectRunFacts } from "../src/engine/run_facts.ts";
import { formatGovernanceGate } from "../src/protocol/reading.ts";
import { logicDigest } from "../src/engine/digest.ts";
import { parseExpr } from "../src/engine/expr_parser.ts";
import { parsePolicy, type GovernancePolicy } from "../src/engine/policy_validate.ts";
import { resolveClockPin } from "../src/engine/temporal.ts";
import { suppressionSubsumes } from "../src/engine/check_aggregate.ts";
import { checkDefinition, typeCheck } from "../src/engine/type_checker.ts";
import type { AnalysisUnit, GraphNode } from "../src/engine/ir.ts";
import type { ClockSpec } from "../src/protocol/clock.ts";
import type { SuppressionContract, AnalysisViewer } from "../src/engine/types.ts";
import {
  buildFixture,
  cohortSplitUnit,
  manifestOf,
  plain,
  promotedRetentionDraft,
  retention18mUnit,
  sealRetention,
  VIEWERS,
} from "./fixture.ts";

const fx = await buildFixture();
afterAll(() => fx.cleanup());

const NOV: ClockSpec = { kind: "point", at: "2026-11" };

/** Hybrid steps as an executable draft unit. */
function draft(steps: unknown[], extra: Record<string, unknown> = {}): AnalysisUnit {
  return compileHybridUnit({ title: "invariant", steps, ...extra });
}

interface Env {
  catalog?: Catalog;
  policy?: GovernancePolicy;
  registry?: UnitRegistry;
  viewer?: AnalysisViewer;
  clock?: ClockSpec;
  manifest?: PublicationManifest;
  params?: Record<string, unknown>;
}

const check = (unit: AnalysisUnit, env: Env = {}) =>
  typeCheck({
    unit,
    catalog: env.catalog ?? fx.catalog,
    policy: env.policy,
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
    policy: env.policy,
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

function diffOf(base: AnalysisUnit, head: AnalysisUnit, registry: UnitRegistry) {
  const [before, after] = [base, head].map((unit) => {
    const { catalog, manifest } = fx;
    const r = checkDefinition({ unit, catalog, manifest, registry, viewer: VIEWERS.all });
    assert.ok(r.ok, JSON.stringify(!r.ok && r.diagnostics));
    return r.checked;
  });
  return diffDefinitions(before!, after!, registry);
}

/** Rejects with `code` and nothing else, so the regression pins the intended axiom. */
function rejectsOnly(unit: AnalysisUnit, code: DiagnosticCode, env: Env = {}) {
  const r = check(unit, env);
  assert.ok(!r.ok, `expected ${code}`);
  assert.deepEqual([...new Set(r.diagnostics.map((d) => d.code))], [code]);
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
    measures: { promoted: { op: "count_distinct", column: "employee_id", title: "晋升人数" } },
  };
  const nodes = [...v1.nodes.filter((n) => n.id !== "agg"), agg];
  return sealRetention(fx, registry, { ...v1, nodes }, "2");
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
        quarter,
        {
          id: "w",
          op: "window",
          from: "s",
          by: ["employee_id"],
          order: ["snapshot_month asc"],
          functions: {
            rn: { fn: "row_number" },
            rk: { fn: "rank" },
            dr: { fn: "dense_rank" },
            prev: { fn: "lag", column: "job_level", offset: 2 },
            next: { fn: "lead", column: "job_level" },
            first: { fn: "first_value", column: "job_level" },
            last: { fn: "last_value", column: "job_level", frame: "running" },
            running: { fn: "sum", column: "management_level", frame: "running" },
            mean: { fn: "avg", column: "management_level", frame: "partition" },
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
        {
          id: "combined",
          op: "aggregate",
          from: "both",
          by: ["org_name"],
          measures: { n: { op: "max", column: "n" } },
        },
        { id: "top", op: "sort_limit", from: "combined", order: ["n desc"], limit: 3 },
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
        { id: "b1_d", op: "derive", from: "s", cols: { tag: "'a'" } },
        {
          id: "b1",
          op: "select",
          from: "b1_d",
          cols: ["employee_id", "snapshot_month", "fte", "tag"],
        },
        { id: "b2_d", op: "derive", from: "s", cols: { tag: "'b'" } },
        {
          id: "b2",
          op: "select",
          from: "b2_d",
          cols: ["employee_id", "snapshot_month", "fte", "tag"],
        },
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

  test("k-guard, access and identity survive copies and renames", () => {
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
      "ACCESS_UNAUTHORIZED",
      { viewer: VIEWERS.noPerf },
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
    sealRetention(fx, registry);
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
            measures: { n: { op: "count", title: "记录数" } },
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

describe("4 · certification equivalence", () => {
  test("a sealed unit with default params equals its draft across clocks and viewers", async () => {
    const registry = new UnitRegistry();
    const sealed = sealRetention(fx, registry);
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
    sealRetention(fx, registry);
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
  const d11Viewer: AnalysisViewer = {
    mode: "analysis",
    viewer_id: "d11_manager",
    org_clauses: [{ orgs: [], dept_ids: ["11"] }],
    sources: "all",
  };
  const orgAViewer: AnalysisViewer = {
    mode: "analysis",
    viewer_id: "org_a_hrbp",
    org_clauses: [{ orgs: ["Org A"], dept_ids: [] }],
    sources: "all",
  };
  const mixedViewer: AnalysisViewer = {
    mode: "analysis",
    viewer_id: "mixed_hrbp",
    org_clauses: [{ orgs: ["Org B"], dept_ids: ["11"] }],
    sources: "all",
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

describe("events past the watermark", () => {
  const events = (source: string, time: unknown, params: unknown[] = []) =>
    compileHybridUnit({
      id: "event_count",
      params,
      steps: [
        { id: "s", op: "scan", source, time },
        { id: "m", op: "aggregate", from: "s", by: [], measures: { n: { op: "count" } } },
      ],
    });
  const at = (point: string): ClockSpec => ({ kind: "point", at: point });
  const YTD = "during(start_of_year(clock), clock)";

  test("a period nobody has published is refused, for event and process sources alike", () => {
    for (const source of ["terminations", "offers"]) {
      for (const clock of [at("2027-03"), { kind: "series", points: ["2026-12", "2027-01"] }])
        rejectsOnly(events(source, YTD), "CLOCK_INVALID", { clock: clock as ClockSpec });
      for (const time of [
        "at('2027-01-05')",
        "during('2027-01', '2027-03')",
        "during(clock, clock + 3 month)",
      ])
        rejectsOnly(events(source, time), "CLOCK_INVALID", { clock: at("2026-12") });
    }
    const { watermarks } = fx.manifest;
    const unmarked = {
      ...fx.manifest,
      watermarks: Object.fromEntries(
        Object.entries(watermarks).filter(([source]) => source !== "terminations"),
      ),
    };
    rejectsOnly(events("terminations", YTD), "CLOCK_INVALID", { manifest: unmarked });
  });

  test("published periods, whole histories and a named year still under way are read", () => {
    const year = [{ name: "y", type: "year", title: "年份", default: 2026 }];
    const november: PublicationManifest = {
      ...fx.manifest,
      watermarks: { ...fx.manifest.watermarks, terminations: "2026-11-30" },
    };
    const named = events(
      "terminations",
      "during(start_of_year(param(y)), end_of_year(param(y)))",
      year,
    );
    assert.ok(check(events("terminations", YTD), { clock: at("2026-12") }).ok);
    for (const clock of [at("2026-11"), at("2027-03")])
      for (const time of ["all_history", "latest_on_or_before(clock)"])
        assert.ok(check(events("terminations", time), { clock, manifest: november }).ok, time);
    assert.ok(check(named, { clock: at("2026-11"), manifest: november }).ok);
    // Seen from a later point the same year claims a December nobody has published.
    rejectsOnly(named, "CLOCK_INVALID", { clock: at("2027-01"), manifest: november });
    rejectsOnly(named, "CLOCK_INVALID", {
      clock: at("2026-11"),
      manifest: november,
      params: { y: 2027 },
    });
    assert.ok(check(named, { clock: at("2027-01"), manifest: november, params: { y: 2025 } }).ok);
  });

  test("a bound that leaves the calendar is reported instead of passing unchecked", () => {
    const far = Array.from({ length: 9 }).reduce<string>((time) => `${time} + 1200 year`, "clock");
    for (const source of ["terminations", "staff_snapshot"])
      rejectsOnly(events(source, `during(clock, ${far})`), "CLOCK_INVALID", {
        clock: at("2026-11"),
      });
  });
});

describe("7 · diff completeness", () => {
  test("distinct derived units always produce distinct structured diffs", () => {
    const registry = new UnitRegistry();
    const parent = sealRetention(fx, registry);
    const semi = (org: string): AnalysisUnit => {
      const nodes: GraphNode[] = [];
      for (const n of parent.nodes) {
        nodes.push("input" in n && n.input === "cohort" ? { ...n, input: "in_target" } : n);
        if (n.id === "cohort")
          nodes.push(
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
            {
              id: "in_target",
              op: "join",
              join_type: "semi",
              left: "cohort",
              right: "target_org",
              on: [{ left: "employee_id", right: "employee_id" }],
              label: "目标组",
            },
          );
      }
      return { ...parent, nodes };
    };
    const [a, b] = [semi("Org A"), semi("Org B")].map((u) => diffOf(parent, u, registry));
    assert.notDeepEqual(a!.steps, b!.steps);
    assert.notDeepEqual(a!.changes, b!.changes);
    assert.deepEqual(
      a!.steps.map((s) => [s.site.step, !!s.before]),
      [
        ["joined", true],
        ["target", false],
        ["target_org", false],
        ["in_target", false],
      ],
    );
    assert.partialDeepStrictEqual(a!.steps[2]!.after, { where: "org_name = 'Org A'" });
    // What the cohort is matched against is part of that one change.
    assert.deepEqual(
      a!.changes.map((c) => [c.part, c.step?.step]),
      [["rows", "in_target"]],
    );

    const chain = (input: string) =>
      draft([
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "f1", op: "filter", from: "s", where: "job_level = 'P6'" },
        { id: "f2", op: "filter", from: input, where: "fte > 0" },
        { id: "m", op: "aggregate", from: "f2", by: [], measures: { n: { op: "count" } } },
      ]);
    const rewired = diffOf(chain("f1"), chain("s"), registry);
    assert.partialDeepStrictEqual(rewired.steps, [
      { site: { step: "f2" }, before: { from: "f1" }, after: { from: "s" } },
    ]);
    assert.partialDeepStrictEqual(rewired.changes, [
      { part: "rows", before: { r: "filter", site: { step: "f1" } } },
    ]);

    sealRetentionV2(registry);
    const caller = (version: string) =>
      draft([{ id: "c", op: "call", unit_id: "promoted_retention", version, args: {} }]);
    const byVersion = diffOf(caller("1"), caller("2"), registry);
    assert.deepEqual(byVersion.steps, []);
    assert.deepEqual(byVersion.pins, [
      { step_id: "c", unit_id: "promoted_retention", before: "1", after: "2" },
    ]);
    assert.equal(byVersion.equivalence, "calculation");
    assert.ok(byVersion.changes.length);
    assert.equal(diffOf(caller("1"), caller("1"), registry).equivalence, "identical");

    // Every reader rewired through an inserted filter is listed, and no other.
    const fanout = (aIn: string, bIn: string, includeFilter: boolean) =>
      draft([
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        ...(includeFilter ? [{ id: "f", op: "filter", from: "s", where: "job_level = 'P5'" }] : []),
        { id: "a", op: "aggregate", from: aIn, by: [], measures: { n: { op: "count" } } },
        { id: "b", op: "aggregate", from: bIn, by: [], measures: { n: { op: "count" } } },
        { id: "u", op: "union", inputs: ["a", "b"], mode: "all" },
      ]);
    const baseFan = fanout("s", "s", false);
    const rewiredIn = (unit: AnalysisUnit) =>
      diffOf(baseFan, unit, registry).steps.flatMap(({ site, before, after }) => {
        assert.ok(!before || (before.op === "aggregate" && after?.op === "aggregate"));
        return before && after?.op === "aggregate" && before.from !== after.from ? [site.step] : [];
      });
    assert.deepEqual(rewiredIn(fanout("f", "s", true)), ["a"]);
    assert.deepEqual(rewiredIn(fanout("f", "f", true)), ["a", "b"]);

    // Edits to the readers' own measures do not hide which of them was rewired.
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
    assert.deepEqual(rewiredIn(edited("f", "s")), ["a"]);
    assert.deepEqual(rewiredIn(edited("s", "f")), ["b"]);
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

  test("column access checks on attach_survival.extra_on, union(distinct) provenance and raw-catalog strict_anonymous fail closed", () => {
    const extraOnPerf = draft([
      { id: "s", op: "scan", source: "staff_snapshot", time: "all_history" },
      {
        id: "v",
        op: "attach_survival",
        from: "s",
        source: "employment_survival",
        time: "all_history",
        entity_col: "employee_id",
        extra_on: ["perf_rating = employment_status"],
        right_prefix: "sv_",
      },
      { id: "m", op: "aggregate", from: "v", by: [], measures: { n: { op: "count" } } },
    ]);
    rejects(extraOnPerf, "ACCESS_UNAUTHORIZED", { viewer: VIEWERS.noPerf });
    assert.ok(check(extraOnPerf, { viewer: VIEWERS.all }).ok);

    // UNION DISTINCT records every compared column in `accessed_sources`, while UNION ALL followed
    // by `count()` does not record unused columns; bare scans without select are rejected.
    rejects(
      draft([
        { id: "a", op: "scan", source: "staff_snapshot", time: "at('2026-11')" },
        { id: "b", op: "scan", source: "staff_snapshot", time: "at('2026-11')" },
        { id: "u", op: "union", inputs: ["a", "b"], mode: "distinct" },
        { id: "m", op: "aggregate", from: "u", by: [], measures: { n: { op: "count" } } },
      ]),
      "GRAPH_INVALID",
    );
    const unionDistinct = draft([
      { id: "a0", op: "scan", source: "staff_snapshot", time: "at('2026-11')" },
      { id: "a", op: "select", from: "a0", cols: ["org_name", "perf_rating"] },
      { id: "b0", op: "scan", source: "staff_snapshot", time: "at('2026-11')" },
      { id: "b", op: "select", from: "b0", cols: ["org_name", "perf_rating"] },
      { id: "u", op: "union", inputs: ["a", "b"], mode: "distinct" },
      { id: "m", op: "aggregate", from: "u", by: [], measures: { n: { op: "count" } } },
    ]);
    const distinctChecked = check(unionDistinct, { viewer: VIEWERS.all });
    assert.ok(distinctChecked.ok);
    assert.ok(distinctChecked.checked.accessed_sources.staff_snapshot?.includes("perf_rating"));
    const unionAll = draft([
      { id: "a0", op: "scan", source: "staff_snapshot", time: "at('2026-11')" },
      { id: "a", op: "select", from: "a0", cols: ["org_name", "perf_rating"] },
      { id: "b0", op: "scan", source: "staff_snapshot", time: "at('2026-11')" },
      { id: "b", op: "select", from: "b0", cols: ["org_name", "perf_rating"] },
      { id: "u", op: "union", inputs: ["a", "b"], mode: "all" },
      { id: "m", op: "aggregate", from: "u", by: [], measures: { n: { op: "count" } } },
    ]);
    const allChecked = check(unionAll, { viewer: VIEWERS.all });
    assert.ok(allChecked.ok);
    assert.ok(!allChecked.checked.accessed_sources.staff_snapshot?.includes("perf_rating"));

    // Even if a caller passes an unvalidated raw Catalog bypassing defineCatalog, typeCheck still blocks
    // anonymous-key filtering and PII grouping for an unrestricted analysis viewer.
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
    assert.equal(check(filterByAnonKey, { catalog: rawUnsafeSurvey }).ok, false);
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
    assert.equal(check(groupByPii, { catalog: rawUnsafeSurvey }).ok, false);
  });

  test("horizon_guard anchor_col enforces column access and strict-anonymous catalogs forbid identity keys in safe_slice_dimensions", () => {
    const promoWithEffective = defineCatalog({
      sources: {
        ...fx.catalog.sources,
        promotions: {
          ...fx.catalog.sources.promotions!,
          columns: {
            ...fx.catalog.sources.promotions!.columns,
            effective_date: { scalar: "date", title: "生效日期" },
          },
        },
      },
    });
    const horizonOnUnauthorized = draft([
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
          anchor_col: "effective_date",
          window: "18 month",
          policy: "exclude_immature",
        },
      },
      { id: "m", op: "aggregate", from: "v", by: [], measures: { n: { op: "count" } } },
    ]);
    rejects(horizonOnUnauthorized, "ACCESS_UNAUTHORIZED", {
      catalog: promoWithEffective,
      viewer: VIEWERS.noPerf,
    });
    const okHorizon = check(horizonOnUnauthorized, {
      catalog: promoWithEffective,
      viewer: VIEWERS.all,
    });
    assert.ok(okHorizon.ok);
    assert.ok(okHorizon.checked.accessed_sources.promotions?.includes("effective_date"));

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
    const facts = projectRunFacts(result, censorScopes(result.checked)).run_facts;
    const censored = facts.gates.find((gate) => gate.kind === "censored")!;
    assert.deepEqual(censored, {
      kind: "censored",
      subject: "晋升后 18 个月保留率",
      columns: result.columns.filter((c) => c.role === "measure").map((c) => c.key),
      amount: 18,
      unit: "month",
      k: 50,
      excluded: [{ clock_label: "2026-11", count: null }],
    });
    assert.equal(
      formatGovernanceGate(censored),
      "晋升后 18 个月保留率 · 未满 18 个月观察期的样本已自动排除（排除数量受保护）",
    );
  });

  test("unreachable branches never emit censor probes or bypass access authorization", async () => {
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
    rejects(deadUnauthorized, "ACCESS_UNAUTHORIZED", { viewer: VIEWERS.noPerf });
  });

  test("published cards drop regression assertions", () => {
    const registry = new UnitRegistry();
    const sealed = sealRetention(fx, registry);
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
  // Some grain proofs require a sortable unit key. Use a non-person identity for those
  // checks so an unrelated identity restriction cannot mask an additivity regression.
  const sortableUnits = variant((s) => {
    s.staff_snapshot!.columns.employee_id!.identity!.person_entity = false;
  });
  const catalogs: Record<string, Catalog> = {
    fixture: fx.catalog,
    tightened: variant((s) => {
      s.enps_survey!.k_anonymity = 10;
      s.terminations!.columns.leave_type!.pii = true;
    }),
    relaxed: variant((s) => {
      s.enps_survey!.k_anonymity = 3;
      delete s.staff_snapshot!.columns.employee_name!.pii;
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
        person_entity: true,
      };
      s.enps_survey!.safe_slice_dimensions!.push("score");
    }),
  };
  const policies = Object.entries(catalogs).map(([name, c]) => [name, extractPolicy(c)] as const);
  /** Governance a replay of the immutable `historical` catalog obeys once `current` is live. */
  const met = (current: Catalog, historical = fx.catalog) =>
    policyMeet(extractPolicy(historical), extractPolicy(current));
  const countBy = (by: string[]) => ({
    id: "m",
    op: "aggregate",
    from: "s",
    by,
    measures: { n: { op: "count" } },
  });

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

  test("every met policy is a closed policy document governing the historical catalog", () => {
    for (const [h, historical] of Object.entries(catalogs))
      for (const [c, current] of Object.entries(catalogs)) {
        const policy = met(current, historical);
        assert.deepEqual(
          parsePolicy(JSON.parse(JSON.stringify(policy))),
          policy,
          `${h} under ${c}`,
        );
        for (const [id, p] of Object.entries(policy.sources))
          assert.ok(governs(historical.sources[id]!, p), `${h}/${c}: ${id}`);
      }

    const named = (name: string) => met(catalogs[name]!).sources;
    assert.equal(named("tightened").enps_survey!.k_anonymity, 10);
    assert.equal(named("tightened").terminations!.columns.leave_type!.pii, true);
    assert.equal(named("relaxed").enps_survey!.k_anonymity, 5);
    assert.equal(named("relaxed").staff_snapshot!.columns.employee_name!.pii, true);
    assert.ok(!named("revoked").staff_snapshot!.public_group_keys.includes("department_id"));
    assert.deepEqual(named("revoked").enps_survey!.strict_slice_keys, ["org_name"]);
    assert.equal(named("pruned").offers, undefined);
    assert.equal(named("pruned").staff_snapshot!.columns.job_level, undefined);
    assert.equal(named("restructured").promotions, undefined);
    assert.deepEqual(named("reclassified").staff_snapshot!.columns.job_level!.personal_identity, {
      entity: "employee",
      class: "reference_key",
      person_entity: true,
    });
    assert.ok(!named("reclassified").enps_survey!.strict_answer_keys.includes("score"));

    const invalid = (e: unknown) =>
      e instanceof KernelError && e.diagnostics.every((d) => d.code === "CATALOG_INVALID");
    const staff = extractPolicy(fx.catalog).sources.staff_snapshot!;
    assert.throws(
      () => parsePolicy({ sources: { staff_snapshot: { ...staff, extra: 1 } } }),
      invalid,
    );
    assert.throws(
      () => parsePolicy({ sources: { staff_snapshot: { role: "entity_state" } } }),
      invalid,
    );
  });

  test("governance comes only from the live policy; a policy the catalog cannot satisfy fails closed", () => {
    const byLevel = draft([staffAt, countBy(["job_level"])]);
    const headcount = draft([staffAt, countBy([])]);
    assert.ok(check(byLevel).ok);
    // The immutable historical catalog still stores `job_level`, but the meet revokes it.
    rejectsOnly(byLevel, "REFERENCE_UNKNOWN", { policy: met(catalogs.pruned!) });
    rejectsOnly(
      draft([
        { ...staffAt, source: "promotions", time: "during(clock - 2 month, clock)" },
        countBy([]),
      ]),
      "REFERENCE_UNKNOWN",
      { policy: met(catalogs.restructured!) },
    );
    // A k-anonymity raised only by the policy guards the scan of a catalog that declares none.
    const raised = met(catalogs.tightened!).sources.enps_survey!;
    assert.equal(fx.catalog.sources.enps_survey!.k_anonymity, 5);
    assert.equal(raised.k_anonymity, 10);
    const base = extractPolicy(fx.catalog);
    const guardedStaff = {
      sources: {
        ...base.sources,
        staff_snapshot: { ...base.sources.staff_snapshot!, k_anonymity: 7 },
      },
    };
    const guardedScan = check(headcount, { policy: guardedStaff });
    assert.ok(guardedScan.ok, JSON.stringify(!guardedScan.ok && guardedScan.diagnostics));
    assert.equal(guardedScan.checked.nodes.find((n) => n.node.id === "s")!.scan!.k_anonymity, 7);
    // Missing the `default_predicate` column, or governing another physical structure, rejects.
    const { employee_type: _, ...columns } = base.sources.staff_snapshot!.columns;
    for (const staff of [
      { ...base.sources.staff_snapshot!, columns },
      { ...base.sources.staff_snapshot!, time_column: "employee_type" },
    ])
      rejectsOnly(headcount, "REFERENCE_UNKNOWN", {
        policy: { sources: { ...base.sources, staff_snapshot: staff } },
      });
    const { staff_snapshot: __, ...others } = base.sources;
    rejectsOnly(headcount, "REFERENCE_UNKNOWN", { policy: { sources: others } });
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
      for (const env of [
        { catalog: catalogs.reclassified! },
        { policy: met(catalogs.reclassified!) },
      ])
        rejects(u, code, env);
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
    // A self-join against the latest snapshot replicates each person per left month.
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
    // Deduping a period join by the left unit must not count right stocks once.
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
              order: ["r_fte desc", "r_employee_id asc", "snapshot_month desc"],
              keep: "first",
            },
            total("a", [], "r_fte"),
          ]),
          "ADDITIVITY_VIOLATION",
          { catalog: sortableUnits },
        );
    // Window outputs, coalesced periods and unions are unsummable.
    const lag = (by: string[], order = ["snapshot_month asc", "department_id asc"]) => ({
      id: "w",
      op: "window",
      from: "s",
      by,
      order,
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
    rejectsOnly(
      draft([
        quarter,
        lag([], ["snapshot_month asc", "employee_id asc"]),
        total("w", ["snapshot_month"], "prev"),
      ]),
      "ADDITIVITY_VIOLATION",
      { catalog: sortableUnits },
    );
    const unsummable: unknown[][] = [
      [quarter, lag(["employee_id"]), total("w", ["snapshot_month"], "prev")],
      [quarter, max("s", ["snapshot_month"]), sumX],
      [quarter, copy, max("c", ["month_copy"]), sumX],
      [quarter, copy, max("c", ["employee_id", "month_copy"]), sumX],
      [
        quarter,
        { id: "sel", op: "select", from: "s", cols: ["employee_id", "snapshot_month", "fte"] },
        { id: "u", op: "union", inputs: ["sel", "sel"], mode: "all" },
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
    const env = {
      viewer: {
        ...VIEWERS.deptA,
        org_clauses: [{ orgs: ["Org B"], dept_ids: ["10"] }],
      },
    };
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
        attach({ time: "all_history", extra_on: ["a = status_month"] }),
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
          functions: { rk: { fn: "rank" } },
        },
        { id: "f", op: "filter", from: "w", where: "rk <= 60" },
      ],
      "sort_limit by org_name": [
        staffAt,
        {
          id: "f",
          op: "sort_limit",
          from: "s",
          order: ["org_name asc", "fte desc"],
        },
      ],
      "dedupe by org_name": [
        staffAt,
        {
          id: "f",
          op: "dedupe",
          from: "s",
          by: ["employee_id", "org_name"],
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

  test("Org_aggregate physical grain, lossless join domains and normalized personal identity", () => {
    // Revoking `dept_id_column` is governance only: the `org_aggregate` source survives the
    // meet, its physical grain stays (org, dept, month) and only the public org key is revoked.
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
    assert.deepEqual(metPlan.sources.headcount_plan?.public_group_keys, ["org_name", "plan_month"]);
    const planScan = { id: "s", op: "scan", source: "headcount_plan", time: "at(clock)" };
    const planSelfJoin = (on: string[]) =>
      draft([
        planScan,
        { ...planScan, id: "r" },
        { id: "j", op: "inner_join", left: "s", right: "r", on, right_prefix: "r_" },
        {
          id: "m",
          op: "aggregate",
          from: "j",
          by: [],
          measures: { t: { op: "sum", column: "planned_headcount" } },
        },
      ]);
    rejectsOnly(planSelfJoin(["org_name = org_name"]), "ADDITIVITY_VIOLATION", {
      catalog: planWithDept,
      policy: metPlan,
    });
    const fullGrain = planSelfJoin(["org_name = org_name", "department_id = department_id"]);
    const deptKey = (policy: GovernancePolicy) => {
      const r = check(fullGrain, { catalog: planWithDept, policy });
      assert.ok(r.ok, JSON.stringify(!r.ok && r.diagnostics));
      const { type } = r.checked.nodes.find((n) => n.node.id === "s")!;
      assert.deepEqual(type.unique_keys, [["department_id", "org_name"]]);
      return type.columns.department_id?.public_group_key;
    };
    assert.equal(deptKey(metPlan), undefined);
    assert.equal(deptKey(extractPolicy(planWithDept)), true);

    // Numeric join keys can coerce widths lossily in SQL (FLOAT/INT, DOUBLE/BIGINT), so
    // `joinGrain` refuses to treat a numeric join key as a uniqueness proof for stocks.
    const numericJoinStock = draft([
      staffAt,
      {
        id: "r",
        op: "dedupe",
        from: "s",
        by: ["management_level"],
        order: ["fte desc", "employee_id asc"],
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
    rejectsOnly(numericJoinStock, "ADDITIVITY_VIOLATION", { catalog: sortableUnits });

    const empVariant = (flag: boolean | undefined) =>
      variant((s) => {
        const base = s.staff_snapshot!.columns.employee_id!.identity!;
        s.staff_snapshot!.columns.employee_id!.identity =
          flag === undefined
            ? { entity: base.entity, class: base.class }
            : { entity: base.entity, class: base.class, person_entity: flag };
      });
    assert.equal(
      extractPolicy(empVariant(false)).sources.staff_snapshot!.columns.employee_id!
        .personal_identity,
      undefined,
    );
    const empCatalogs = [empVariant(undefined), empVariant(true)];
    for (const a of empCatalogs)
      for (const b of empCatalogs) {
        const [pa, pb] = [extractPolicy(a), extractPolicy(b)];
        const ab = policyMeet(pa, pb);
        assert.deepEqual(ab, pa);
        assert.deepEqual(ab, policyMeet(pb, pa));
        assert.deepEqual(ab.sources.staff_snapshot?.columns.employee_id?.personal_identity, {
          entity: "employee",
          class: "entity_key",
          person_entity: true,
        });
        assert.ok(check(draft([staffAt, countBy([])]), { catalog: a, policy: ab }).ok);
      }

    // Personal identity meets are associative across absent, personal, conflicting, non-personal
    // and real-name encodings; a conflict drops the column instead of picking a side.
    const levelIdentity = (identity?: object) =>
      extractPolicy(
        variant((s) => {
          if (identity) s.staff_snapshot!.columns.job_level!.identity = identity as never;
        }),
      );
    const identities = [
      levelIdentity(),
      levelIdentity({ entity: "employee", class: "reference_key", person_entity: true }),
      levelIdentity({ entity: "contractor", class: "reference_key", person_entity: true }),
      levelIdentity({ entity: "job_grade", class: "reference_key" }),
      extractPolicy(
        variant((s) => {
          s.staff_snapshot!.columns.job_level!.pii = true;
        }),
      ),
    ];
    for (const pa of identities)
      for (const pb of identities)
        for (const pc of identities)
          assert.deepEqual(policyMeet(policyMeet(pa, pb), pc), policyMeet(pa, policyMeet(pb, pc)));
    const conflict = policyMeet(identities[1]!, identities[2]!);
    assert.equal(conflict.sources.staff_snapshot?.columns.job_level, undefined);
    // No column is both a real name and a personal key, by declaration or by meet.
    const named = policyMeet(identities[1]!, identities[4]!);
    assert.equal(named.sources.staff_snapshot?.columns.job_level, undefined);
    const both = structuredClone(identities[1]!);
    both.sources.staff_snapshot!.columns.job_level!.pii = true;
    assert.throws(() => parsePolicy(JSON.parse(JSON.stringify(both))), /实名列与个人身份键/);
    assert.deepEqual(policyMeet(identities[0]!, identities[3]!), identities[0]);
    assert.deepEqual(policyMeet(identities[0]!, identities[1]!), identities[1]);
  });
});

describe("10 · physical storage types", () => {
  const manifest = manifestOf("physical", { ledger: "2026-11", codes: "2026-11" });
  /** One-month Parquet table keyed by `k` stored as `type`; `ledger` rows carry a summable stock. */
  async function table(name: string, type: string, keys: string[]): Promise<string> {
    const path = `${fx.dir}/${name}.parquet`;
    const rows = keys.map(
      (k, i) =>
        `SELECT 'i${i}' AS item_id, DATE '2026-11-01' AS snapshot_month, 'Org A' AS org_name, CAST(${k} AS ${type}) AS k, CAST(${i + 1} AS DOUBLE) AS amount`,
    );
    await fx.query(`COPY (${rows.join(" UNION ALL ")}) TO '${path}' (FORMAT parquet)`);
    return path;
  }
  const source = (id: string, path: string, physical?: string) => ({
    id,
    title: id,
    role: "entity_state",
    table_ref: path,
    privacy_tier: "governed_business",
    entity: `${id}_item`,
    time_column: "snapshot_month",
    time_grain: "month",
    org_scope: { org_column: "org_name", context_label: "组织" },
    columns: {
      item_id: {
        scalar: "string",
        title: "条目",
        identity: { entity: `${id}_item`, class: "entity_key" },
      },
      snapshot_month: { scalar: "date", title: "月份" },
      org_name: { scalar: "string", title: "组织" },
      k: {
        scalar: "number",
        title: "键",
        quantity: "attribute",
        ...(physical && { physical_type: physical }),
      },
      amount: { scalar: "number", title: "金额", quantity: "stock" },
    },
  });
  const catalogOf = (ledger: string, codes: string, physical?: string) =>
    defineCatalog({
      sources: {
        ledger: source("ledger", ledger, physical),
        codes: source("codes", codes, physical),
      },
    });
  /** Sums the ledger stock through a join on `k` with the codes deduped to one row per `k`. */
  const joinedSum = draft([
    { id: "s", op: "scan", source: "ledger", time: "at(clock)" },
    { id: "c", op: "scan", source: "codes", time: "at(clock)" },
    { id: "r", op: "dedupe", from: "c", by: ["k"], order: ["item_id asc"], keep: "first" },
    { id: "j", op: "inner_join", left: "s", right: "r", on: ["k = k"], right_prefix: "r_" },
    {
      id: "m",
      op: "aggregate",
      from: "j",
      by: [],
      measures: { t: { op: "sum", column: "amount" } },
    },
  ]);
  const env = (catalog: Catalog): Env => ({ catalog, manifest });

  test("DuckDB column types map onto exact storage types or fail closed", () => {
    const cases: [string, string | undefined][] = [
      ["VARCHAR", "utf8"],
      ["BOOLEAN", "boolean"],
      ["DATE", "date"],
      ["TIMESTAMP WITH TIME ZONE", "timestamptz"],
      ["TIMESTAMPTZ", "timestamptz"],
      ["TIMESTAMP_NS", "timestamp"],
      ["INTEGER", "int32"],
      ["UINTEGER", "int64"],
      ["BIGINT", "int64"],
      ["FLOAT", "float32"],
      ["DOUBLE", "float64"],
      ["DECIMAL(18,3)", "decimal"],
      ["HUGEINT", undefined],
      ["UBIGINT", undefined],
      ["BLOB", undefined],
    ];
    for (const [raw, expected] of cases) assert.equal(mapDuckDbType(raw), expected, raw);
  });

  test("lossy numeric join keys never prove uniqueness, declared or stamped", async () => {
    for (const [left, right, leftKey, rightKeys] of [
      ["FLOAT", "INTEGER", "16777216", ["16777216", "16777217"]],
      ["DOUBLE", "BIGINT", "9007199254740992", ["9007199254740992", "9007199254740993"]],
    ] as const) {
      const ledger = await table(`ledger_${left}`, left, [leftKey]);
      const codes = await table(`codes_${right}`, right, [...rightKeys]);
      // The hazard is real: SQL equality coerces both distinct codes onto the one ledger key.
      const [fan] = await fx.query(
        `SELECT count(*)::INTEGER AS n FROM '${ledger}' l JOIN '${codes}' r ON l.k = r.k`,
      );
      assert.equal(fan!.n, 2, `${left}/${right}`);
      const declared = catalogOf(ledger, codes);
      const stamped = await stampPhysicalTypes(fx.instance, declared);
      assert.equal(declared.sources.ledger!.columns.k!.physical_type, undefined);
      assert.equal(stamped.sources.ledger!.columns.k!.physical_type, mapDuckDbType(left));
      for (const catalog of [declared, stamped])
        rejectsOnly(joinedSum, "ADDITIVITY_VIOLATION", env(catalog));
    }
  });

  test("stamped int32/int64 keys prove a lossless join with an exact SUM", async () => {
    const ledger = await table("ledger_int32", "INTEGER", ["7", "8"]);
    const codes = await table("codes_int64", "BIGINT", ["7", "8"]);
    const declared = catalogOf(ledger, codes);
    rejectsOnly(joinedSum, "ADDITIVITY_VIOLATION", env(declared));
    const stamped = await stampPhysicalTypes(fx.instance, declared);
    assert.deepEqual(
      [
        stamped.sources.ledger!.columns.k!.physical_type,
        stamped.sources.codes!.columns.k!.physical_type,
      ],
      ["int32", "int64"],
    );
    assert.deepEqual(plain((await run(joinedSum, env(stamped))).rows), [{ t: 3 }]);
  });

  test("a catalog lying about a storage type fails closed at stamping and execution", async () => {
    const ledger = await table("ledger_lying", "FLOAT", ["16777216"]);
    const codes = await table("codes_lying", "INTEGER", ["16777216", "16777217"]);
    const lying = catalogOf(ledger, codes, "int32");
    assert.ok(check(joinedSum, env(lying)).ok);
    const invalid = (e: unknown) =>
      e instanceof KernelError &&
      e.diagnostics.length === 1 &&
      e.diagnostics[0]!.code === "CATALOG_INVALID";
    await assert.rejects(stampPhysicalTypes(fx.instance, lying), invalid);
    const r = await executeUnit({
      instance: fx.instance,
      unit: joinedSum,
      catalog: lying,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: NOV,
      manifest,
      require_aggregated: true,
    });
    assert.ok(!r.ok);
    assert.deepEqual(
      r.diagnostics.map((d) => d.code),
      ["CATALOG_INVALID"],
    );
  });

  test("stamping the fixture records its storage types without moving any logic digest", async () => {
    const stamped = await stampPhysicalTypes(fx.instance, fx.catalog);
    const staff = stamped.sources.staff_snapshot!.columns;
    assert.deepEqual(
      ["snapshot_month", "employee_id", "management_level", "fte"].map(
        (c) => staff[c]!.physical_type,
      ),
      ["date", "utf8", "int32", "float64"],
    );
    const registry = new UnitRegistry();
    for (const unit of [retention18mUnit(), promotedRetentionDraft(), cohortSplitUnit()])
      assert.equal(logicDigest(unit, registry, stamped), logicDigest(unit, registry, fx.catalog));
  });

  test("Case-insensitive DESCRIBE, exactPair in joinGuard, role policy invariants and safe BIGINT output", async () => {
    // DuckDB matches identifiers case-insensitively; uppercase `K FLOAT` cannot hide behind
    // lowercase `k int32`, and missing or case-ambiguous columns fail closed at stamping & execution.
    const upperPath = `${fx.dir}/ledger_upper.parquet`;
    await fx.query(
      `COPY (SELECT 'i0' AS item_id, DATE '2026-11-01' AS snapshot_month, 'Org A' AS org_name, CAST(16777216 AS FLOAT) AS "K", CAST(10 AS DOUBLE) AS amount) TO '${upperPath}' (FORMAT parquet)`,
    );
    const codes = await table("codes_upper_int", "INTEGER", ["16777216", "16777217"]);
    const upperCat = catalogOf(upperPath, codes, "int32");
    const isCatalogInvalid = (e: unknown) =>
      e instanceof KernelError && e.diagnostics.some((d) => d.code === "CATALOG_INVALID");
    await assert.rejects(stampPhysicalTypes(fx.instance, upperCat), isCatalogInvalid);
    const upperExec = await executeUnit({
      instance: fx.instance,
      unit: joinedSum,
      catalog: upperCat,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: NOV,
      manifest,
      require_aggregated: true,
    });
    assert.ok(!upperExec.ok);
    assert.deepEqual(
      upperExec.diagnostics.map((d) => d.code),
      ["CATALOG_INVALID"],
    );

    const missingPath = `${fx.dir}/ledger_missing.parquet`;
    await fx.query(
      `COPY (SELECT 'i0' AS item_id, DATE '2026-11-01' AS snapshot_month, 'Org A' AS org_name, CAST(10 AS DOUBLE) AS amount) TO '${missingPath}' (FORMAT parquet)`,
    );
    await assert.rejects(
      stampPhysicalTypes(fx.instance, catalogOf(missingPath, codes, "int32")),
      isCatalogInvalid,
    );

    // P0-2: `joinGuard` requires `exactPair` so a FLOAT/INTEGER primary-key join cannot inflate
    // k-anonymity support from 1 protected subject into 2.
    const leftInt = `${fx.dir}/guard_left_int.parquet`;
    const rightFloat = `${fx.dir}/guard_right_float.parquet`;
    await fx.query(
      `COPY (SELECT CAST(16777216 AS INTEGER) AS pid, DATE '2026-11-01' AS snapshot_month, 'Org A' AS org_name UNION ALL SELECT CAST(16777217 AS INTEGER), DATE '2026-11-01', 'Org A') TO '${leftInt}' (FORMAT parquet)`,
    );
    await fx.query(
      `COPY (SELECT CAST(16777216 AS FLOAT) AS pid, DATE '2026-11-01' AS snapshot_month, 'Org A' AS org_name) TO '${rightFloat}' (FORMAT parquet)`,
    );
    const guardSource = (id: string, path: string, k?: number) => ({
      id,
      title: id,
      role: "entity_state" as const,
      table_ref: path,
      privacy_tier: "governed_business" as const,
      entity: "person",
      time_column: "snapshot_month",
      time_grain: "month" as const,
      org_scope: { org_column: "org_name", context_label: "组织" },
      ...(k && { k_anonymity: k }),
      columns: {
        pid: {
          scalar: "number" as const,
          title: "主体",
          identity: { entity: "person", class: "entity_key" as const, person_entity: true },
        },
        snapshot_month: { scalar: "date" as const, title: "月份" },
        org_name: { scalar: "string" as const, title: "组织" },
      },
    });
    const guardCat = await stampPhysicalTypes(
      fx.instance,
      defineCatalog({
        sources: {
          lsrc: guardSource("lsrc", leftInt),
          rsrc: guardSource("rsrc", rightFloat, 2),
        },
      }),
    );
    const guardManifest = manifestOf("guard", { lsrc: "2026-11", rsrc: "2026-11" });
    const guardJoin = draft([
      { id: "l", op: "scan", source: "lsrc", time: "at(clock)" },
      { id: "r", op: "scan", source: "rsrc", time: "at(clock)" },
      {
        id: "j",
        op: "inner_join",
        left: "l",
        right: "r",
        on: ["pid = pid"],
        right_prefix: "r_",
        org_attribution: "left",
      },
      { id: "m", op: "aggregate", from: "j", by: [], measures: { n: { op: "count" } } },
    ]);
    rejectsOnly(guardJoin, "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", {
      catalog: guardCat,
      manifest: guardManifest,
    });

    // P0-3 & P2: `parsePolicy` and `governs` enforce role invariants and column-reference integrity.
    const basePolicy = extractPolicy(fx.catalog);
    const badPolicies = [
      // entity_survival cannot declare k_anonymity or strict_anonymous
      {
        sources: {
          ...basePolicy.sources,
          employment_survival: { ...basePolicy.sources.employment_survival!, k_anonymity: 5 },
        },
      },
      {
        sources: {
          ...basePolicy.sources,
          employment_survival: {
            ...basePolicy.sources.employment_survival!,
            privacy_tier: "strict_anonymous" as const,
          },
        },
      },
      // org_aggregate cannot declare k_anonymity
      {
        sources: {
          ...basePolicy.sources,
          headcount_plan: { ...basePolicy.sources.headcount_plan!, k_anonymity: 3 },
        },
      },
      // Dangling column in public_group_keys breaks idempotence and is rejected on parse
      {
        sources: {
          ...basePolicy.sources,
          staff_snapshot: {
            ...basePolicy.sources.staff_snapshot!,
            public_group_keys: [
              ...basePolicy.sources.staff_snapshot!.public_group_keys,
              "ghost_col",
            ],
          },
        },
      },
    ];
    for (const bad of badPolicies) {
      assert.throws(() => parsePolicy(bad), isCatalogInvalid);
      const id = Object.keys(bad.sources).find(
        (k) => bad.sources[k as keyof typeof bad.sources] !== basePolicy.sources[k],
      )!;
      assert.equal(
        governs(fx.catalog.sources[id]!, bad.sources[id as keyof typeof bad.sources] as never),
        false,
      );
    }

    // BIGINT values outside JS Number.MAX_SAFE_INTEGER fail closed instead of silently rounding.
    const bigPath = await table("ledger_unsafe_bigint", "BIGINT", [
      "9007199254740992",
      "9007199254740993",
    ]);
    const bigCat = await stampPhysicalTypes(fx.instance, catalogOf(bigPath, codes));
    const groupBig = draft([
      { id: "s", op: "scan", source: "ledger", time: "at(clock)" },
      { id: "m", op: "aggregate", from: "s", by: ["k"], measures: { n: { op: "count" } } },
    ]);
    const bigRes = await executeUnit({
      instance: fx.instance,
      unit: groupBig,
      catalog: bigCat,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: NOV,
      manifest,
      require_aggregated: true,
    });
    assert.ok(!bigRes.ok);
    assert.deepEqual(
      bigRes.diagnostics.map((d) => d.code),
      ["TYPE_MISMATCH"],
    );

    // Policies may classify plain columns as personal `reference_key`s, never promote them
    // into a second `entity_key` (nor mismatch or strip a declared physical identity).
    const promotedJob = {
      sources: {
        ...basePolicy.sources,
        staff_snapshot: {
          ...basePolicy.sources.staff_snapshot!,
          columns: {
            ...basePolicy.sources.staff_snapshot!.columns,
            job_level: {
              pii: false,
              personal_identity: {
                entity: "employee",
                class: "entity_key" as const,
                person_entity: true as const,
              },
            },
          },
        },
      },
    };
    assert.throws(() => parsePolicy(promotedJob), isCatalogInvalid);
    assert.equal(
      governs(fx.catalog.sources.staff_snapshot!, promotedJob.sources.staff_snapshot!),
      false,
    );
    const survivalOnJob = draft([
      { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
      {
        id: "sv",
        op: "attach_survival",
        from: "s",
        source: "employment_survival",
        entity_col: "job_level",
        time: "at(clock)",
        right_prefix: "sv_",
      },
      {
        id: "m",
        op: "aggregate",
        from: "sv",
        by: ["sv_employment_status"],
        measures: { n: { op: "count" } },
      },
    ]);
    rejectsOnly(survivalOnJob, "REFERENCE_UNKNOWN", { policy: promotedJob });
    // Even valid `reference_key` reclassification on a plain column cannot anchor `attach_survival`.
    const refJob = parsePolicy({
      sources: {
        ...basePolicy.sources,
        staff_snapshot: {
          ...basePolicy.sources.staff_snapshot!,
          columns: {
            ...basePolicy.sources.staff_snapshot!.columns,
            job_level: {
              pii: false,
              personal_identity: {
                entity: "employee",
                class: "reference_key" as const,
                person_entity: true as const,
              },
            },
          },
        },
      },
    });
    rejectsOnly(survivalOnJob, "SURVIVAL_REQUIRES_SCOPED_ANCHOR", { policy: refJob });
    // Non-person physical `entity_key` cannot be bound to a different entity via policy, and a
    // declared person `entity_key` cannot have `personal_identity` stripped.
    const posCat = defineCatalog({
      sources: {
        positions: {
          id: "positions",
          title: "岗位",
          role: "entity_state",
          table_ref: "positions",
          privacy_tier: "governed_business",
          entity: "position",
          time_column: "snapshot_month",
          time_grain: "month",
          org_scope: { org_column: "org_name", context_label: "组织" },
          columns: {
            pos_id: {
              scalar: "string",
              title: "岗位",
              identity: { entity: "position", class: "entity_key", person_entity: false },
            },
            snapshot_month: { scalar: "date", title: "月份" },
            org_name: { scalar: "string", title: "组织" },
          },
        },
      },
    });
    const posPolicy = extractPolicy(posCat);
    const wrongEntity = parsePolicy({
      sources: {
        positions: {
          ...posPolicy.sources.positions!,
          columns: {
            ...posPolicy.sources.positions!.columns,
            pos_id: {
              pii: false,
              personal_identity: { entity: "employee", class: "entity_key", person_entity: true },
            },
          },
        },
      },
    });
    assert.equal(governs(posCat.sources.positions!, wrongEntity.sources.positions!), false);
    const strippedPerson = parsePolicy({
      sources: {
        ...basePolicy.sources,
        staff_snapshot: {
          ...basePolicy.sources.staff_snapshot!,
          columns: {
            ...basePolicy.sources.staff_snapshot!.columns,
            employee_id: { pii: false },
          },
        },
      },
    });
    assert.equal(
      governs(fx.catalog.sources.staff_snapshot!, strippedPerson.sources.staff_snapshot!),
      false,
    );

    // Real Parquet with case-colliding columns (`col_k INTEGER` + `COL_K FLOAT`) whose
    // `DESCRIBE` auto-renames `COL_K` -> `COL_K_1` is still caught via raw `parquet_schema`.
    const dupPath = `${fx.dir}/ledger_dup_case.parquet`;
    await fx.query(
      `COPY (SELECT 'i0' AS item_id, DATE '2026-11-01' AS snapshot_month, 'Org A' AS org_name, CAST(16777216 AS INTEGER) AS col_k, CAST(16777216 AS FLOAT) AS xol_k, CAST(10 AS DOUBLE) AS amount) TO '${dupPath}' (FORMAT parquet)`,
    );
    const dupBuf = readFileSync(dupPath);
    for (let pos = dupBuf.indexOf("xol_k"); pos >= 0; pos = dupBuf.indexOf("xol_k", pos + 5))
      dupBuf.write("COL_K", pos, "ascii");
    writeFileSync(dupPath, dupBuf);
    const dupCat = defineCatalog({
      sources: {
        ledger: {
          id: "ledger",
          title: "重名列账本",
          role: "entity_state",
          table_ref: dupPath,
          privacy_tier: "governed_business",
          entity: "item",
          time_column: "snapshot_month",
          time_grain: "month",
          org_scope: { org_column: "org_name", context_label: "组织" },
          columns: {
            item_id: {
              scalar: "string",
              title: "编号",
              identity: { entity: "item", class: "entity_key", person_entity: false },
            },
            snapshot_month: { scalar: "date", title: "月份" },
            org_name: { scalar: "string", title: "组织" },
            col_k: { scalar: "number", title: "键", physical_type: "int32" },
            amount: { scalar: "number", title: "金额", quantity: "stock" },
          },
        },
      },
    });
    await assert.rejects(stampPhysicalTypes(fx.instance, dupCat), isCatalogInvalid);
    const dupExec = await executeUnit({
      instance: fx.instance,
      unit: draft([
        { id: "s", op: "scan", source: "ledger", time: "at(clock)" },
        { id: "m", op: "aggregate", from: "s", by: [], measures: { n: { op: "count" } } },
      ]),
      catalog: dupCat,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: manifestOf("dup", { ledger: "2026-11" }),
      require_aggregated: true,
    });
    assert.ok(!dupExec.ok);
    assert.deepEqual(
      dupExec.diagnostics.map((d) => d.code),
      ["CATALOG_INVALID"],
    );
    // Nested struct fields matching a top-level column name are NOT treated as collisions.
    const nestedPath = `${fx.dir}/ledger_nested_ok.parquet`;
    await fx.query(
      `COPY (SELECT 'i0' AS item_id, DATE '2026-11-01' AS snapshot_month, 'Org A' AS org_name, CAST(1 AS INTEGER) AS col_k, {'col_k': 2} AS meta, CAST(10 AS DOUBLE) AS amount) TO '${nestedPath}' (FORMAT parquet)`,
    );
    const nestedStamped = await stampPhysicalTypes(
      fx.instance,
      defineCatalog({
        sources: { ledger: { ...dupCat.sources.ledger!, table_ref: nestedPath } },
      }),
    );
    assert.equal(nestedStamped.sources.ledger!.columns.col_k!.physical_type, "int32");

    // Non-`strict_anonymous` sources reject non-empty survey-only key lists.
    for (const badSurveyFields of [
      { strict_slice_keys: ["org_name"] },
      { strict_answer_keys: ["fte"] },
    ]) {
      const bad = {
        sources: {
          ...basePolicy.sources,
          staff_snapshot: { ...basePolicy.sources.staff_snapshot!, ...badSurveyFields },
        },
      };
      assert.throws(() => parsePolicy(bad), isCatalogInvalid);
      assert.equal(governs(fx.catalog.sources.staff_snapshot!, bad.sources.staff_snapshot!), false);
    }

    // Prototype-named columns/sources (`constructor`) stay closed under `policyMeet`.
    const withCtorCol = parsePolicy({
      sources: {
        ...basePolicy.sources,
        staff_snapshot: {
          ...basePolicy.sources.staff_snapshot!,
          columns: {
            ...basePolicy.sources.staff_snapshot!.columns,
            constructor: { pii: false },
          },
        },
      },
    });
    assert.deepEqual(policyMeet(withCtorCol, basePolicy), basePolicy);
    assert.deepEqual(policyMeet(basePolicy, withCtorCol), basePolicy);
    const withCtorSrc = parsePolicy({
      sources: {
        ...basePolicy.sources,
        constructor: basePolicy.sources.staff_snapshot!,
      },
    });
    assert.deepEqual(policyMeet(withCtorSrc, basePolicy), basePolicy);
    assert.deepEqual(policyMeet(basePolicy, withCtorSrc), basePolicy);

    // Prototype-named columns and sources (`constructor`) work across select,
    // derive, window, aggregate measures, unknown-ref errors and missing watermarks (fixed & latest).
    const ctorPath = `${fx.dir}/ctor_source.parquet`;
    await fx.query(
      `COPY (SELECT 'e1' AS id, DATE '2026-11-01' AS snapshot_month, 'Org A' AS org_name, 'alpha' AS "constructor" UNION ALL SELECT 'e2', DATE '2026-11-01', 'Org A', 'alpha') TO '${ctorPath}' (FORMAT parquet)`,
    );
    const ctorCat = await stampPhysicalTypes(
      fx.instance,
      defineCatalog({
        sources: {
          constructor: {
            id: "constructor",
            title: "构造源",
            role: "entity_state",
            table_ref: ctorPath,
            privacy_tier: "governed_business",
            entity: "item",
            time_column: "snapshot_month",
            time_grain: "month",
            org_scope: { org_column: "org_name", context_label: "组织" },
            columns: {
              id: {
                scalar: "string",
                title: "编号",
                identity: { entity: "item", class: "entity_key", person_entity: false },
              },
              snapshot_month: { scalar: "date", title: "月份" },
              org_name: { scalar: "string", title: "组织" },
              constructor: { scalar: "string", title: "构造列" },
            },
          },
        },
      }),
    );
    const ctorManifest = manifestOf("ctor", { constructor: "2026-11" });
    const ctorMissingManifest = manifestOf("ctor-missing", {});
    const ctorSelectAgg = draft([
      { id: "s", op: "scan", source: "constructor", time: "at(clock)" },
      { id: "p", op: "select", from: "s", columns: ["constructor"] },
      {
        id: "m",
        op: "aggregate",
        from: "p",
        by: ["constructor"],
        measures: { n: { op: "count" } },
      },
    ]);
    for (const clock of [NOV, { kind: "latest" as const }]) {
      const okRun = await executeUnit({
        instance: fx.instance,
        unit: ctorSelectAgg,
        catalog: ctorCat,
        registry: new UnitRegistry(),
        viewer: VIEWERS.all,
        clock,
        manifest: ctorManifest,
        require_aggregated: true,
      });
      assert.ok(okRun.ok, JSON.stringify(!okRun.ok && okRun.diagnostics));
      assert.deepEqual(plain(okRun.result.rows), [{ constructor: "alpha", n: 2 }]);
      // Missing watermark for source `constructor` fails cleanly with CLOCK_INVALID (never TypeError).
      rejectsOnly(ctorSelectAgg, "CLOCK_INVALID", {
        catalog: ctorCat,
        manifest: ctorMissingManifest,
        clock,
      });
    }
    // Measure, derive and window outputs named `constructor` on a table without that column succeed.
    const ctorMeasure = draft([
      { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
      { id: "d", op: "derive", from: "s", columns: { constructor: "org_name" } },
      {
        id: "m",
        op: "aggregate",
        from: "d",
        by: ["org_name"],
        measures: { constructor: { op: "count" } },
      },
    ]);
    const ctorMeasureRun = await executeUnit({
      instance: fx.instance,
      unit: ctorMeasure,
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      require_aggregated: true,
    });
    assert.ok(ctorMeasureRun.ok, JSON.stringify(!ctorMeasureRun.ok && ctorMeasureRun.diagnostics));
    const ctorKey = "constructor";
    assert.ok(
      ctorMeasureRun.result.rows.every(
        (r) => Object.hasOwn(r, ctorKey) && typeof r[ctorKey]?.value === "number",
      ),
    );
    // Referencing a non-existent `constructor` column rejects with REFERENCE_UNKNOWN, never access/conflict.
    const ctorMissingCol = draft([
      { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
      { id: "p", op: "select", from: "s", columns: ["constructor"] },
      { id: "m", op: "aggregate", from: "p", by: [], measures: { n: { op: "count" } } },
    ]);
    rejectsOnly(ctorMissingCol, "REFERENCE_UNKNOWN");

    // Defaulted `string_list` parameter named `constructor` stays equivalent across
    // direct execution, `call` with empty `args`, and `unfold`.
    const ctorCallee = compileHybridUnit({
      id: "ctor_param_callee",
      version: "1",
      title: "构造参数认证单元",
      status: "certified",
      space: "certified",
      params: [{ name: "constructor", type: "string_list", title: "组织列表", default: ["Org A"] }],
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "f", op: "filter", from: "s", where: "org_name IN (param(constructor))" },
        {
          id: "m",
          op: "aggregate",
          from: "f",
          by: ["org_name"],
          measures: { n: { op: "count", title: "记录数" } },
        },
      ],
    });
    const ctorReg = new UnitRegistry();
    ctorReg.register(ctorCallee);
    const ctorCaller = draft([
      { id: "c", op: "call", unit_id: "ctor_param_callee", version: "1", args: {} },
    ]);
    const ctorUnfolded = unfold(ctorCaller, ctorReg);
    const ctorDirect = await executeUnit({
      instance: fx.instance,
      unit: ctorCallee,
      catalog: fx.catalog,
      registry: ctorReg,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      require_aggregated: true,
    });
    const ctorViaCall = await executeUnit({
      instance: fx.instance,
      unit: ctorCaller,
      catalog: fx.catalog,
      registry: ctorReg,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      require_aggregated: true,
    });
    const ctorViaUnfold = await executeUnit({
      instance: fx.instance,
      unit: ctorUnfolded,
      catalog: fx.catalog,
      registry: ctorReg,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      require_aggregated: true,
    });
    assert.ok(ctorDirect.ok && ctorViaCall.ok && ctorViaUnfold.ok);
    assert.deepEqual(plain(ctorViaCall.result.rows), plain(ctorDirect.result.rows));
    assert.deepEqual(plain(ctorViaUnfold.result.rows), plain(ctorDirect.result.rows));

    const extended = structuredClone(ctorCallee);
    const aggregate = extended.nodes.find((n) => n.id === "m");
    assert.ok(aggregate?.op === "aggregate");
    aggregate.measures = {
      ...aggregate.measures,
      constructor: { op: "count" as const, title: "记录数" },
    };
    const added = diffOf(ctorCallee, extended, ctorReg);
    assert.deepEqual(
      added.changes.map((c) => [c.part, "before" in c, c.affects]),
      [["formula", false, [{ measure: "constructor", name_kept: false }]]],
    );
    const removed = diffOf(extended, ctorCallee, ctorReg);
    assert.deepEqual(
      removed.changes.map((c) => [c.part, "after" in c, c.affects]),
      [["formula", false, [{ measure: "constructor", name_kept: false }]]],
    );
    assert.equal(
      suppressionSubsumes({ source_k: { constructor: 5 }, gates: [] }, { source_k: {}, gates: [] }),
      false,
    );
  });

  test("ordinal quantity blocks avg/sum and downgrade relabeling while permitting Top-2 Box ratios", async () => {
    const ordinalCatalog = defineCatalog({
      sources: {
        ...fx.catalog.sources,
        enps_survey: {
          ...fx.catalog.sources.enps_survey!,
          columns: {
            ...fx.catalog.sources.enps_survey!.columns,
            score: { ...fx.catalog.sources.enps_survey!.columns.score!, quantity: "ordinal" },
          },
        },
      },
    });
    const checkWith = (u: AnalysisUnit) =>
      typeCheck({
        unit: u,
        catalog: ordinalCatalog,
        registry: new UnitRegistry(),
        viewer: VIEWERS.all,
        clock: NOV,
        manifest: fx.manifest,
      });

    // Direct AVG and SUM on an ordinal score fail closed with ADDITIVITY_VIOLATION.
    for (const op of ["avg", "sum"] as const) {
      const bad = checkWith(
        draft([
          {
            id: "s",
            op: "survey_summarize",
            source: "enps_survey",
            time: "latest_on_or_before(clock)",
            by: ["org_name"],
            measures: { bad_m: { op, column: "score" } },
          },
        ]),
      );
      assert.ok(!bad.ok && bad.diagnostics.some((d) => d.code === "ADDITIVITY_VIOLATION"));
    }

    // Wrapping in arithmetic or trying to relabel ordinal -> attribute cannot escape the guard.
    const relabel = checkWith(
      draft([
        {
          id: "s",
          op: "survey_summarize",
          source: "enps_survey",
          time: "latest_on_or_before(clock)",
          answer_derive: { tricked: { expr: "score + 0", quantity: "attribute" } },
          by: ["org_name"],
          measures: { bad_m: { op: "avg", column: "tricked" } },
        },
      ]),
    );
    assert.ok(!relabel.ok && relabel.diagnostics.some((d) => d.code === "ADDITIVITY_VIOLATION"));

    // Averaging per-org medians (quantile preserves ordinal) is also blocked.
    const avgMedian = checkWith(
      draft([
        {
          id: "s",
          op: "survey_summarize",
          source: "enps_survey",
          time: "latest_on_or_before(clock)",
          by: ["org_name"],
          measures: { med: { op: "quantile", column: "score", quantile: 0.5 } },
        },
        {
          id: "outer",
          op: "aggregate",
          from: "s",
          by: [],
          measures: { bad_avg: { op: "avg", column: "med" } },
        },
      ]),
    );
    assert.ok(
      !avgMedian.ok && avgMedian.diagnostics.some((d) => d.code === "ADDITIVITY_VIOLATION"),
    );

    // Top-2 Box / Net Promoter conditional indicator counting is valid and produces a rate.
    const topBox = checkWith(
      draft([
        {
          id: "s",
          op: "survey_summarize",
          source: "enps_survey",
          time: "latest_on_or_before(clock)",
          answer_derive: { promoter: "CASE WHEN score >= 9 THEN 1 ELSE 0 END" },
          by: ["org_name"],
          measures: {
            respondents: { op: "count_distinct", column: "response_id" },
            promoter_rate: {
              op: "safe_ratio",
              numerator: { op: "sum", column: "promoter" },
              denominator: { op: "count", column: "score" },
            },
          },
        },
      ]),
    );
    assert.ok(topBox.ok, JSON.stringify(!topBox.ok && topBox.diagnostics));
    assert.equal(topBox.checked.output.type.columns.promoter_rate?.quantity, "rate");
  });

  test("survey_summarize count(answer_col) uses column non-null support, not where subset, while keeping avg/skipped guards strict", async () => {
    const baseUnit = compileHybridUnit({
      title: "survey count col",
      steps: [
        {
          id: "s",
          op: "survey_summarize",
          source: "enps_survey",
          time: "latest_on_or_before(clock)",
          by: ["department_id"],
          measures: {
            n: { op: "count" },
            promoters_bare: { op: "count", where: "score >= 9" },
            promoters_col: { op: "count", column: "score", where: "score >= 9" },
            rate_col: {
              op: "safe_ratio",
              numerator: { op: "count", column: "score", where: "score >= 9" },
              denominator: { op: "count", column: "score" },
            },
            // avg with subset where (< k=5 promoters) MUST stay suppressed!
            promoter_avg: { op: "avg", column: "score", where: "score >= 9" },
          },
        },
      ],
    });
    const res = await executeUnit({
      instance: fx.instance,
      unit: baseUnit,
      catalog: fx.catalog,
      manifest: fx.manifest,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: { kind: "point", at: "2026-10" },
    });
    assert.ok(res.ok, JSON.stringify(!res.ok && res.diagnostics));
    const rows = plain(res.result.rows);
    const eligible = rows.filter((r) => r.n !== null);
    assert.ok(eligible.length > 0, JSON.stringify(rows));
    // Every cell with n >= 5 matches bare count(where) and count(score, where) identically!
    for (const row of eligible) {
      assert.equal(row.promoters_col, row.promoters_bare, JSON.stringify(row));
      assert.ok(row.rate_col !== null, JSON.stringify(row));
      if (Number(row.promoters_bare) < 5) {
        // Subset avg over < 5 rows must STILL remain suppressed even when count(score, where) passes.
        assert.equal(row.promoter_avg, null, JSON.stringify(row));
      }
    }
    // Every cell with n < 5 must remain fully suppressed.
    const small = rows.filter((r) => r.n === null);
    assert.ok(small.length > 0, JSON.stringify(rows));
    for (const row of small) {
      assert.equal(row.promoters_col, null);
      assert.equal(row.rate_col, null);
    }
  });

  test("attach_survival blocks single-point time with period extra_on and steers right_prefix mistakes", () => {
    const check = (steps: unknown[]) =>
      typeCheck({
        unit: compileHybridUnit({
          title: "survival guard",
          steps: [
            ...steps,
            { id: "a", op: "aggregate", from: "s", by: [], measures: { n: { op: "count" } } },
          ],
        }),
        catalog: fx.catalog,
        manifest: fx.manifest,
        registry: new UnitRegistry(),
        viewer: VIEWERS.all,
        clock: { kind: "point", at: "2026-11" },
      });

    // Single-point latest_on_or_before(clock) + extra_on referencing survival time_column must fail statically.
    const singlePoint = check([
      { id: "p", op: "scan", source: "promotions", time: "during(2025, 2025)" },
      {
        id: "cp",
        op: "derive",
        from: "p",
        cols: { cp_month: "date_trunc('month', promotion_date) + 6 month" },
      },
      {
        id: "s",
        op: "attach_survival",
        from: "cp",
        source: "employment_survival",
        time: "latest_on_or_before(clock)",
        entity_col: "employee_id",
        extra_on: ["cp_month = status_month"],
        right_prefix: "s_",
      },
    ]);
    assert.ok(!singlePoint.ok);
    const tb = singlePoint.diagnostics.find((d) => d.code === "TIME_BINDING_INVALID");
    assert.ok(tb, JSON.stringify(singlePoint.diagnostics));
    assert.equal(tb.disposition, "retry_with_fix");
    assert.ok(tb.suggestion.includes("all_history"));

    // Writing right_prefix on the right side of extra_on emits a pinpointed suggestion.
    const badPrefix = check([
      { id: "p", op: "scan", source: "promotions", time: "during(2025, 2025)" },
      {
        id: "cp",
        op: "derive",
        from: "p",
        cols: { cp_month: "date_trunc('month', promotion_date) + 6 month" },
      },
      {
        id: "s",
        op: "attach_survival",
        from: "cp",
        source: "employment_survival",
        time: "all_history",
        entity_col: "employee_id",
        extra_on: ["cp_month = s_status_month"],
        right_prefix: "s_",
      },
    ]);
    assert.ok(!badPrefix.ok);
    const refErr = badPrefix.diagnostics.find((d) => d.code === "REFERENCE_UNKNOWN");
    assert.ok(refErr, JSON.stringify(badPrefix.diagnostics));
    assert.equal(refErr.disposition, "retry_with_fix");
    assert.ok(refErr.suggestion.includes("status_month"));

    // Valid all_history + date_trunc('month', col) + 6 month compiles and checks cleanly.
    const valid = check([
      { id: "p", op: "scan", source: "promotions", time: "during(2025, 2025)" },
      {
        id: "cp",
        op: "derive",
        from: "p",
        cols: { cp_month: "date_trunc('month', promotion_date) + 6 month" },
      },
      {
        id: "s",
        op: "attach_survival",
        from: "cp",
        source: "employment_survival",
        time: "all_history",
        entity_col: "employee_id",
        extra_on: ["cp_month = status_month"],
        right_prefix: "s_",
      },
    ]);
    assert.ok(valid.ok, JSON.stringify(!valid.ok && valid.diagnostics));
  });

  test("diagnostics distinguish terminal stop_and_explain from recoverable retry_with_fix", () => {
    const piiBlocked = typeCheck({
      unit: compileHybridUnit({
        title: "pii leak",
        steps: [
          { id: "e", op: "scan", source: "staff_snapshot", time: "at(clock)" },
          { id: "out", op: "filter", from: "e", where: "employee_name = 'Name'" },
        ],
      }),
      catalog: fx.catalog,
      manifest: fx.manifest,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: { kind: "point", at: "2026-11" },
    });
    assert.ok(!piiBlocked.ok);
    assert.equal(piiBlocked.diagnostics[0]?.code, "PII_UNAUTHORIZED");
    assert.equal(piiBlocked.diagnostics[0]?.disposition, "stop_and_explain");

    const accessBlocked = typeCheck({
      unit: compileHybridUnit({
        title: "access leak",
        steps: [
          { id: "e", op: "scan", source: "staff_snapshot", time: "at(clock)" },
          {
            id: "a",
            op: "aggregate",
            from: "e",
            by: ["org_name", "perf_rating"],
            measures: { n: { op: "count_distinct", column: "employee_id" } },
          },
        ],
      }),
      catalog: fx.catalog,
      manifest: fx.manifest,
      registry: new UnitRegistry(),
      viewer: VIEWERS.noPerf,
      clock: { kind: "point", at: "2026-11" },
    });
    assert.ok(!accessBlocked.ok);
    const accessDiag = accessBlocked.diagnostics.find((d) => d.code === "ACCESS_UNAUTHORIZED");
    assert.equal(accessDiag?.disposition, "stop_and_explain");
  });

  test("survey_summarize enforces safe slicing and produces exact filter diff", async () => {
    const reg = new UnitRegistry();
    const certifiedSurvey = compileHybridUnit({
      id: "enps_certified",
      title: "官方调研",
      version: "1",
      status: "certified",
      space: "certified",
      steps: [
        {
          id: "s",
          op: "survey_summarize",
          source: "enps_survey",
          time: "latest_on_or_before(clock)",
          by: ["org_name"],
          measures: { respondents: { op: "count", title: "答卷数" } },
        },
      ],
    });
    reg.register(certifiedSurvey);
    const sliced = (where: string) =>
      compileHybridUnit({
        ...certifiedSurvey,
        id: "enps_org_a",
        nodes: certifiedSurvey.nodes.map((n) => ({ ...n, group_by: [], where: parseExpr(where) })),
      });
    const derived = sliced("org_name = 'Org A'");
    const diff = diffOf(certifiedSurvey, derived, reg);
    assert.partialDeepStrictEqual(diff.steps, [
      { before: { by: ["org_name"] }, after: { by: [], where: "org_name = 'Org A'" } },
    ]);
    assert.deepEqual(diff.changes.map((c) => c.part).toSorted(), ["grouping", "rows"]);

    const res = await executeUnit({
      instance: fx.instance,
      unit: derived,
      catalog: fx.catalog,
      manifest: fx.manifest,
      registry: reg,
      viewer: VIEWERS.all,
      clock: { kind: "point", at: "2026-10" },
    });
    assert.ok(res.ok, JSON.stringify(!res.ok && res.diagnostics));
    const rows = plain(res.result.rows);
    assert.equal(rows.length, 1);
    assert.ok(Number(rows[0]!.respondents) >= 5);

    const unsafe = sliced("score >= 9");
    const badCheck = typeCheck({
      unit: unsafe,
      catalog: fx.catalog,
      manifest: fx.manifest,
      registry: reg,
      viewer: VIEWERS.all,
      clock: { kind: "point", at: "2026-10" },
    });
    assert.ok(
      !badCheck.ok &&
        badCheck.diagnostics.some((d) => d.code === "STRICT_ANONYMOUS_FILTER_FORBIDDEN"),
    );
  });

  test("same-step derive chaining emits a pinpointed split-step suggestion", () => {
    const res = typeCheck({
      unit: compileHybridUnit({
        title: "chained derive",
        steps: [
          { id: "p", op: "scan", source: "promotions", time: "during(2025, 2025)" },
          {
            id: "d1",
            op: "derive",
            from: "p",
            cols: {
              cp_month: "date_trunc('month', promotion_date) + 6 month",
              is_ready: "cp_month <= clock",
            },
          },
        ],
      }),
      catalog: fx.catalog,
      manifest: fx.manifest,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: { kind: "point", at: "2026-11" },
    });
    assert.ok(!res.ok);
    const diag = res.diagnostics.find((d) => d.code === "REFERENCE_UNKNOWN");
    assert.ok(diag, JSON.stringify(res.diagnostics));
    assert.equal(diag.disposition, "retry_with_fix");
    assert.ok(diag.message.includes("同一 derive 步骤内不可引用本步骤新建的列"), diag.message);
    assert.ok(diag.suggestion.includes('from: "d1"'), diag.suggestion);
  });
});
