import assert from "node:assert/strict";
import { join } from "node:path";
import { afterAll, describe, test } from "bun:test";
import { defineCatalog, parseManifest } from "../src/engine/catalog.ts";
import { executeUnit } from "../src/engine/executor.ts";
import { parseExpr } from "../src/engine/expr_parser.ts";
import { typeCheck } from "../src/engine/type_checker.ts";
import { UnitRegistry } from "../src/engine/lifecycle.ts";
import type { AnalysisUnit, GraphNode, MeasureSpec } from "../src/engine/ir.ts";
import type { ClockSpec } from "../src/protocol/clock.ts";
import type { DiagnosticCode, KernelDiagnostic, KernelRow } from "../src/protocol/types.ts";
import type { AnalysisViewer } from "../src/engine/types.ts";
import { buildFixture, clock, pq, unit, VIEWERS } from "./fixture.ts";

const fx = await buildFixture();
afterAll(() => fx.cleanup());

// Governed sources with k > 0: D10 has 5 people but one P6 and one rated person, D11 has 2 people,
// D20 has 4. The k=10 training source holds 15 trainees in D10 and 3 in D20.
const STAFF_K = [
  ["K01", "Org A", "D10", "/1/10/", "P6", 1000, 4.5],
  ["K02", "Org A", "D10", "/1/10/", "P5", 100, null],
  ["K03", "Org A", "D10", "/1/10/", "P5", 200, null],
  ["K04", "Org A", "D10", "/1/10/", "P5", 300, null],
  ["K05", "Org A", "D10", "/1/10/", "P5", 400, null],
  ["K06", "Org A", "D11", "/1/10/11/", "P5", 50, null],
  ["K07", "Org A", "D11", "/1/10/11/", "P5", 70, null],
  ["K08", "Org B", "D20", "/1/20/", "P5", 10, 3],
  ["K09", "Org B", "D20", "/1/20/", "P6", 20, 3.5],
  ["K10", "Org B", "D20", "/1/20/", "P6", 30, 4],
  ["K11", "Org B", "D20", "/1/20/", "P5", 40, null],
] as const;
const TRAINING_K10 = [
  ...Array.from({ length: 15 }, (_, i) => [`T${i + 1}`, "Org A", "D10", "/1/10/"] as const),
  ...Array.from({ length: 3 }, (_, i) => [`T${i + 16}`, "Org B", "D20", "/1/20/"] as const),
];

const lit = (v: string | number | null) =>
  v === null ? "NULL" : typeof v === "number" ? String(v) : `'${v}'`;
const staffPath = join(fx.dir, "staff_k.parquet");
const trainingPath = join(fx.dir, "training_k10.parquet");
const quoted = (p: string) => `'${p.replaceAll("'", "''")}'`;
await fx.query(
  `COPY (SELECT CAST('2026-11-01' AS DATE) AS snapshot_month, employee_id, org_name, department_id, dept_path, job_level, CAST(bonus AS DOUBLE) AS bonus, CAST(rating AS DOUBLE) AS rating FROM (VALUES ${STAFF_K.map((r) => `(${r.map(lit).join(", ")})`).join(", ")}) AS t(employee_id, org_name, department_id, dept_path, job_level, bonus, rating)) TO ${quoted(staffPath)} (FORMAT parquet)`,
);
await fx.query(
  `COPY (SELECT CAST('2026-11-10' AS DATE) AS training_date, employee_id, org_name, department_id, dept_path, CAST(2 AS DOUBLE) AS hours FROM (VALUES ${TRAINING_K10.map((r) => `(${r.map(lit).join(", ")})`).join(", ")}) AS t(employee_id, org_name, department_id, dept_path)) TO ${quoted(trainingPath)} (FORMAT parquet)`,
);

const org = (context_label: string) => ({
  org_column: "org_name",
  dept_id_column: "department_id",
  dept_path_column: "dept_path",
  context_label,
});
const orgCols = {
  org_name: { scalar: "string", title: "组织" },
  department_id: { scalar: "string", title: "部门" },
  dept_path: { scalar: "string", title: "部门路径" },
};
const employeeKey = {
  scalar: "string",
  title: "员工",
  identity: { entity: "employee", class: "entity_key", person_entity: true },
};
const catalog = defineCatalog({
  sources: {
    ...fx.catalog.sources,
    staff_k: {
      id: "staff_k",
      title: "考核快照",
      role: "entity_state",
      table_ref: staffPath,
      privacy_tier: "governed_business",
      entity: "employee",
      time_column: "snapshot_month",
      time_grain: "month",
      org_scope: org("快照组织"),
      k_anonymity: 3,
      columns: {
        snapshot_month: { scalar: "date", title: "快照月份" },
        employee_id: employeeKey,
        ...orgCols,
        job_level: { scalar: "string", title: "职级" },
        bonus: { scalar: "number", title: "奖金", quantity: "flow" },
        rating: { scalar: "number", title: "评分", quantity: "attribute" },
      },
    },
    training_k10: {
      id: "training_k10",
      title: "培训记录",
      role: "entity_event",
      table_ref: trainingPath,
      privacy_tier: "governed_business",
      entity: "employee",
      time_column: "training_date",
      time_grain: "day",
      org_scope: org("培训组织"),
      k_anonymity: 10,
      columns: {
        training_date: { scalar: "date", title: "培训日期" },
        employee_id: employeeKey,
        ...orgCols,
        hours: { scalar: "number", title: "学时", quantity: "flow" },
      },
    },
  },
});
const manifest = parseManifest({
  ...fx.manifest,
  watermarks: { ...fx.manifest.watermarks, staff_k: "2026-11", training_k10: "2026-11-30" },
});

const NOV: ClockSpec = { kind: "point", at: "2026-11" };
const SEP: ClockSpec = { kind: "point", at: "2026-09" };

const check = (u: AnalysisUnit, extra: { require_aggregated?: boolean; clock?: ClockSpec } = {}) =>
  typeCheck({
    unit: u,
    catalog,
    registry: new UnitRegistry(),
    viewer: VIEWERS.all,
    clock: extra.clock ?? NOV,
    manifest,
    require_aggregated: extra.require_aggregated,
  });

async function run(
  u: AnalysisUnit,
  clockSpec: ClockSpec = NOV,
  viewer: AnalysisViewer = VIEWERS.all,
) {
  const r = await executeUnit({
    instance: fx.instance,
    unit: u,
    catalog,
    registry: new UnitRegistry(),
    viewer,
    clock: clockSpec,
    manifest,
  });
  assert.ok(r.ok, JSON.stringify(!r.ok && r.diagnostics));
  return r.result;
}

function expectCode(
  result: { ok: true } | { ok: false; diagnostics: KernelDiagnostic[] },
  code: DiagnosticCode,
  nodeId?: string,
) {
  assert.equal(result.ok, false, `expected ${code}`);
  if (result.ok) return;
  assert.ok(
    result.diagnostics.some(
      (d) => d.code === code && (nodeId === undefined || d.node_id === nodeId),
    ),
    `expected ${code}${nodeId ? ` at ${nodeId}` : ""}, got ${JSON.stringify(result.diagnostics)}`,
  );
}

function expectOk(result: { ok: boolean; diagnostics?: KernelDiagnostic[] }) {
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
}

const HIDDEN = { value: null, suppressed: true };
const byDept = (rows: KernelRow[], dept: string, key = "department_id") =>
  rows.find((r) => r[key]?.value === dept);

const scan = (
  id: string,
  source: string,
  time: GraphNode & { op: "scan" } extends { time: infer T } ? T : never = {
    mode: "at",
    point: clock,
  },
): GraphNode => ({ id, op: "scan", source, time });
const derive = (
  id: string,
  input: string,
  columns: Record<string, string | { expr: string; quantity?: "rate" }>,
): GraphNode => ({
  id,
  op: "derive",
  input,
  columns: Object.fromEntries(
    Object.entries(columns).map(([k, v]) => {
      const spec = typeof v === "string" ? { expr: v } : v;
      return [k, { ...spec, expr: parseExpr(spec.expr, id) }];
    }),
  ),
});
const filter = (id: string, input: string, where: string): GraphNode => ({
  id,
  op: "filter",
  input,
  predicate: parseExpr(where, id),
});
type TextWhere<M> = M extends unknown ? Omit<M, "where"> & { where?: string } : never;
type Measures = Record<string, TextWhere<MeasureSpec>>;
const measuresOf = (id: string, measures: Measures) =>
  Object.fromEntries(
    Object.entries(measures).map(([k, m]) => [
      k,
      { ...m, ...(m.where !== undefined && { where: parseExpr(m.where, id) }) } as MeasureSpec,
    ]),
  );
const agg = (id: string, input: string, group_by: string[], measures: Measures): GraphNode => ({
  id,
  op: "aggregate",
  input,
  group_by,
  measures: measuresOf(id, measures),
});
const summarize = (
  id: string,
  group_by: string[],
  measures: Measures,
  extra: { where?: string; answer_derive?: Record<string, string> } = {},
): GraphNode => ({
  id,
  op: "survey_summarize",
  source: "enps_survey",
  time: { mode: "latest_on_or_before", point: clock },
  group_by,
  measures: measuresOf(id, measures),
  ...(extra.where !== undefined && { where: parseExpr(extra.where, id) }),
  ...(extra.answer_derive && {
    answer_derive: Object.fromEntries(
      Object.entries(extra.answer_derive).map(([k, v]) => [k, { expr: parseExpr(v, id) }]),
    ),
  }),
});
const attach = (id: string, input: string, entity_col = "employee_id"): GraphNode => ({
  id,
  op: "attach_survival",
  input,
  source: "employment_survival",
  time: { mode: "at", point: clock },
  entity_col,
  right_prefix: "v_",
});
const select = (id: string, input: string, cols: (string | [string, string])[]): GraphNode => ({
  id,
  op: "select",
  input,
  columns: cols.map((c) => (typeof c === "string" ? { column: c } : { column: c[0], as: c[1] })),
});
const leftJoin = (
  id: string,
  left: string,
  right: string,
  on: [string, string][],
  extra: Partial<GraphNode & { op: "join" }> = {},
): GraphNode => ({
  id,
  op: "join",
  left,
  right,
  join_type: "left",
  on: on.map(([l, r]) => ({ left: l, right: r })),
  ...extra,
});
const enpsByDept = (where?: string): GraphNode =>
  summarize(
    "e",
    ["department_id"],
    { respondents: { op: "count" }, avg_score: { op: "avg", column: "score" } },
    where === undefined ? {} : { where },
  );

describe("1 · survey_summarize is the only reader of strict-anonymous answers", () => {
  test("strict-anonymous rows are never scannable", () => {
    const u = unit("raw", [scan("s", "enps_survey", { mode: "all_history" })], "s");
    expectCode(check(u, { clock: SEP }), "STRICT_ANONYMOUS_FILTER_FORBIDDEN", "s");
  });

  const slicing = [
    "CASE WHEN department_id != 'D10' THEN score ELSE NULL END",
    "CASE WHEN tenure_band = '0-1y' THEN score ELSE NULL END",
    "CASE WHEN department_id = 'D12' THEN score ELSE NULL END",
    "score + (0 / (year(wave_date) - 2026))",
  ];
  for (const expr of slicing)
    test(`answer_derive rejects ${expr}`, () => {
      const u = unit(
        "smuggle",
        [
          summarize(
            "a",
            ["org_name"],
            { m: { op: "avg", column: "x" } },
            { answer_derive: { x: expr } },
          ),
        ],
        "a",
      );
      expectCode(check(u, { clock: SEP }), "STRICT_ANONYMOUS_FILTER_FORBIDDEN", "a");
    });

  test("unsafe where, non-safe grouping and non-answer measures are rejected", () => {
    const rejected = (node: GraphNode, code: DiagnosticCode) =>
      expectCode(check(unit("bad", [node], "a"), { clock: SEP }), code, "a");
    for (const where of [
      "department_id != 'D10'",
      "NOT (department_id = 'D10')",
      "org_name = 'Org A' OR department_id = 'D20'",
      "tenure_band = '0-1y'",
      "score > 5",
    ])
      rejected(
        summarize("a", ["department_id"], { n: { op: "count" } }, { where }),
        "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
      );
    rejected(
      summarize("a", ["tenure_band"], { n: { op: "count" } }),
      "STRICT_ANONYMOUS_GROUP_FORBIDDEN",
    );
    rejected(
      summarize("a", ["org_name"], { n: { op: "count", where: "department_id = 'D12'" } }),
      "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
    );
    rejected(
      summarize("a", ["org_name"], { n: { op: "count_distinct", column: "tenure_band" } }),
      "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
    );
    rejected(
      summarize(
        "a",
        ["department_id"],
        { n: { op: "count" } },
        { where: "wave_date >= wave_date + 0 day" },
      ),
      "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
    );
    rejected(
      summarize(
        "a",
        ["department_id"],
        { avg_b: { op: "avg", column: "b" } },
        { answer_derive: { a: "score * 10", b: "a + 1" } },
      ),
      "REFERENCE_UNKNOWN",
    );
    expectOk(
      check(
        unit(
          "safe",
          [
            summarize(
              "a",
              ["department_id"],
              { n: { op: "count_distinct", column: "response_id" } },
              {
                where:
                  "department_id IN ('D10', 'D12') AND (org_name = 'Org A' OR org_name = 'Org B')",
              },
            ),
          ],
          "a",
        ),
        { clock: SEP },
      ),
    );
  });

  test("answer-only CASE WHEN passes and reproduces exact eNPS with D12 masked at the exit", async () => {
    const u = unit(
      "enps_points",
      [
        summarize(
          "a",
          ["department_id"],
          { n: { op: "count" }, enps: { op: "avg", column: "points" } },
          {
            answer_derive: {
              points: "CASE WHEN score >= 9 THEN 100 WHEN score <= 6 THEN -100 ELSE 0 END",
            },
          },
        ),
      ],
      "a",
    );
    const checked = check(u, { clock: SEP });
    expectOk(checked);
    const out = checked.ok ? checked.checked.output.type : undefined;
    assert.ok(out?.layer === "cohort" && out.from_anonymous && out.k_anonymity === 5);
    assert.deepEqual(Object.keys(out.columns), ["department_id", "n", "enps"]);
    const result = await run(u, SEP);
    const expected = await fx.query(
      `SELECT department_id, count(*) AS n, (count(*) FILTER (WHERE score >= 9) - count(*) FILTER (WHERE score <= 6)) * 100.0 / count(*) AS enps FROM ${pq(fx.paths.enps_survey)} WHERE wave_date = DATE '2026-09-18' GROUP BY 1 ORDER BY 1`,
    );
    assert.equal(result.rows.length, expected.length);
    for (const exp of expected) {
      const row = byDept(result.rows, String(exp.department_id))!;
      if (Number(exp.n) < 5) {
        assert.deepEqual(row.enps, HIDDEN);
        assert.deepEqual(row.n, HIDDEN);
      } else assert.ok(Math.abs(Number(row.enps?.value) - Number(exp.enps)) < 1e-9);
    }
    assert.ok(
      expected.some((e) => Number(e.n) < 5),
      "fixture must hold a department below k",
    );
  });
});

describe("2 · per-measure and conditional-derive k-anonymity on governed sources", () => {
  const staff = () => scan("b", "staff_k");

  test("measure.where sub-population below k is masked while the group count stays visible", async () => {
    const result = await run(
      unit(
        "p6",
        [
          staff(),
          agg("a", "b", ["department_id"], {
            n: { op: "count_distinct", column: "employee_id" },
            p6_bonus: { op: "avg", column: "bonus", where: "job_level = 'P6'" },
          }),
        ],
        "a",
      ),
    );
    const d10 = byDept(result.rows, "D10")!;
    assert.deepEqual(d10.n, { value: 5 });
    assert.deepEqual(d10.p6_bonus, HIDDEN);
    assert.deepEqual(byDept(result.rows, "D11")?.n, HIDDEN);
  });

  test("nullable columns count only non-null support, even through coalesce", async () => {
    const result = await run(
      unit(
        "nullable",
        [
          staff(),
          derive("d", "b", { rating_or_zero: "coalesce(rating, 0)" }),
          agg("a", "d", ["department_id"], {
            n: { op: "count" },
            avg_rating: { op: "avg", column: "rating" },
            avg_rating_zero: { op: "avg", column: "rating_or_zero" },
          }),
        ],
        "a",
      ),
    );
    const d10 = byDept(result.rows, "D10")!;
    assert.deepEqual(d10.n, { value: 5 });
    assert.deepEqual(d10.avg_rating, HIDDEN);
    assert.deepEqual(d10.avg_rating_zero, HIDDEN);
    const d20 = byDept(result.rows, "D20")!;
    assert.deepEqual(d20.avg_rating, { value: 3.5 });
    assert.deepEqual(d20.avg_rating_zero, { value: 2.625 });
  });

  test("CASE WHEN value selection cannot be summarized, but may bucket groups", async () => {
    expectCode(
      check(
        unit(
          "cond_sum",
          [
            staff(),
            derive("d", "b", { p6_bonus: "CASE WHEN job_level = 'P6' THEN bonus ELSE 0 END" }),
            agg("a", "d", ["department_id"], { total: { op: "sum", column: "p6_bonus" } }),
          ],
          "a",
        ),
      ),
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      "a",
    );
    const bucketed = unit(
      "cond_group",
      [
        staff(),
        derive("d", "b", { band: "CASE WHEN job_level = 'P6' THEN 'high' ELSE 'base' END" }),
        agg("a", "d", ["department_id", "band"], {
          n: { op: "count" },
          total: { op: "sum", column: "bonus" },
        }),
      ],
      "a",
    );
    expectOk(check(bucketed));
    const rows = (await run(bucketed)).rows;
    const cell = (band: string) =>
      rows.find((r) => r.department_id?.value === "D10" && r.band?.value === band)!;
    assert.deepEqual(cell("base").total, { value: 1000 });
    // A derived bucket is not a public group key: its sub-k group is dropped, not masked.
    assert.equal(cell("high"), undefined);
  });

  test("identical guards share one deduplicated suppression flag", () => {
    const checked = check(
      unit(
        "dedupe_flags",
        [
          staff(),
          agg("a", "b", ["department_id"], {
            rows: { op: "count" },
            people: { op: "count_distinct", column: "employee_id" },
            bonus: { op: "sum", column: "bonus" },
          }),
        ],
        "a",
      ),
    );
    assert.ok(checked.ok);
    const plan = checked.checked.nodes.find((n) => n.node.id === "a")!.suppression!;
    assert.equal(plan.measures.rows, "__k_sup_a_row");
    assert.equal(plan.measures.people, "__k_sup_a_row");
    assert.equal(plan.measures.bonus, "__k_sup_a_1");
    const out = checked.checked.output.type;
    assert.deepEqual(out.layer === "cohort" && out.row_suppression_flags, ["__k_sup_a_row"]);
  });
});

describe("3 · materialized masking blinds every downstream operator", () => {
  // Org A holds the hidden D12 between D11 and D20; Org B holds no hidden row.
  const windowed = async (partition_by: string[], order: string, functions: object) => {
    const result = await run(
      unit(
        "windowed",
        [
          summarize("e", ["org_name", "department_id"], {
            respondents: { op: "count" },
            avg_score: { op: "avg", column: "score" },
          }),
          {
            id: "w",
            op: "window",
            input: "e",
            partition_by,
            order_by: [
              { column: order, direction: "asc" },
              ...["department_id", "org_name"]
                .filter((col) => col !== order && !partition_by.includes(col))
                .map((column) => ({ column, direction: "asc" as const })),
            ],
            functions,
          } as GraphNode,
        ],
        "w",
      ),
      SEP,
    );
    const depts = ["D10", "D11", "D12", "D20", "D21"];
    const column = (key: string) => depts.map((d) => byDept(result.rows, d)![key]);
    assert.deepEqual(column("respondents")[2], HIDDEN);
    const seen = column("respondents").map((cell) => Number(cell?.value));
    return { column, seen, meta: result.meta };
  };
  const shown = (...values: (number | null)[]) => values.map((value) => ({ value }));
  const AGGREGATES = {
    running: { fn: "sum", column: "respondents" },
    total: { fn: "sum", column: "respondents", frame: "partition" },
    rows: { fn: "count", frame: "running" },
    mean: { fn: "avg", column: "avg_score", frame: "running" },
    low: { fn: "min", column: "respondents" },
  };
  const RANKS = { rk: { fn: "rank" }, dr: { fn: "dense_rank" }, rn: { fn: "row_number" } };

  test("a window aggregate over a frame holding a hidden row is hidden, never a partial total", async () => {
    const { column, seen, meta } = await windowed([], "department_id", AGGREGATES);
    const [d10, d11] = seen as [number, number];
    assert.deepEqual(column("running"), [...shown(d10, d10 + d11), HIDDEN, HIDDEN, HIDDEN]);
    assert.deepEqual(column("rows"), [...shown(1, 2), HIDDEN, HIDDEN, HIDDEN]);
    assert.deepEqual(column("low"), [...shown(d10, Math.min(d10, d11)), HIDDEN, HIDDEN, HIDDEN]);
    assert.deepEqual(column("mean").slice(2), [HIDDEN, HIDDEN, HIDDEN]);
    assert.ok(column("mean")[1]!.value !== null);
    assert.deepEqual(column("total"), Array(5).fill(HIDDEN));
    // D12's two own cells, three rows of each running value and the whole-partition total.
    assert.equal(meta.suppressed_cell_count, 2 + 4 * 3 + 5);
  });

  test("lag and lead onto a hidden neighbour are hidden, not an absent period", async () => {
    const { column, seen } = await windowed([], "department_id", {
      prev: { fn: "lag", column: "respondents" },
      next: { fn: "lead", column: "respondents" },
      first: { fn: "first_value", column: "respondents" },
      last: { fn: "last_value", column: "respondents" },
    });
    const [d10, d11, , d20, d21] = seen as number[];
    assert.deepEqual(column("prev"), [...shown(null, d10!), HIDDEN, HIDDEN, ...shown(d20!)]);
    assert.deepEqual(column("next"), [...shown(d11!), HIDDEN, HIDDEN, ...shown(d21!, null)]);
    assert.deepEqual(column("first"), [...shown(d10!, d10!), HIDDEN, ...shown(d10!, d10!)]);
    assert.deepEqual(column("last"), [...shown(d21!, d21!), HIDDEN, ...shown(d21!, d21!)]);
  });

  test("a ranking is hidden across a partition holding a hidden row", async () => {
    const whole = await windowed([], "department_id", RANKS);
    for (const key of Object.keys(RANKS))
      assert.deepEqual(whole.column(key), Array(5).fill(HIDDEN));
    // A hidden order key leaves no row's place known, whatever the function.
    const byHidden = await windowed([], "avg_score", { ...RANKS, ...AGGREGATES });
    for (const key of Object.keys({ ...RANKS, ...AGGREGATES }))
      assert.deepEqual(byHidden.column(key), Array(5).fill(HIDDEN), key);
  });

  test("a partition without a hidden row is computed in full", async () => {
    const { column, seen } = await windowed(["org_name"], "department_id", {
      ...RANKS,
      ...AGGREGATES,
      prev: { fn: "lag", column: "respondents" },
    });
    const [d10, d11, , d20, d21] = seen as number[];
    for (const key of Object.keys(RANKS))
      assert.deepEqual(column(key), [HIDDEN, HIDDEN, HIDDEN, ...shown(1, 2)], key);
    assert.deepEqual(column("running"), [
      ...shown(d10!, d10! + d11!),
      HIDDEN,
      ...shown(d20!, d20! + d21!),
    ]);
    assert.deepEqual(column("total"), [HIDDEN, HIDDEN, HIDDEN, ...shown(d20! + d21!, d20! + d21!)]);
    assert.deepEqual(column("rows"), [...shown(1, 2), HIDDEN, ...shown(1, 2)]);
    assert.deepEqual(column("prev"), [...shown(null, d10!), HIDDEN, ...shown(null, d20!)]);
  });

  test("post-aggregate filters cannot observe a hidden value", async () => {
    const raw = await fx.query(
      `SELECT avg(bonus) AS v FROM read_parquet(${quoted(staffPath)}) WHERE department_id = 'D11'`,
    );
    assert.ok(Number(raw[0]?.v) > 0, "the hidden D11 value is positive");
    for (const where of ["avg_bonus > 0", "avg_bonus <= 0", "avg_bonus = 60"]) {
      const result = await run(
        unit(
          "oracle",
          [
            scan("b", "staff_k"),
            agg("a", "b", ["department_id"], { avg_bonus: { op: "avg", column: "bonus" } }),
            filter("f", "a", where),
          ],
          "f",
        ),
      );
      assert.equal(byDept(result.rows, "D11"), undefined, where);
    }
  });

  test("joins, dedupe, sort_limit and coalesce keep suppressed and unmatched cells empty", async () => {
    const steps: GraphNode[] = [
      scan("snap", "staff_snapshot"),
      agg("depth", "snap", ["department_id"], {
        headcount: { op: "count_distinct", column: "employee_id" },
      }),
      enpsByDept("org_name = 'Org A'"),
      leftJoin("j", "depth", "e", [["department_id", "department_id"]], {
        org_attribution: { mode: "left" },
      }),
      derive("d", "j", { filled: "coalesce(avg_score, -999)" }),
      {
        id: "dd",
        op: "dedupe",
        input: "d",
        partition_by: ["department_id"],
        order_by: [{ column: "avg_score", direction: "desc" }],
        keep: "first",
      },
      {
        id: "o",
        op: "sort_limit",
        input: "dd",
        order_by: [{ column: "filled", direction: "desc" }],
        limit: 10,
      },
    ];
    const result = await run(unit("chain", steps, "o"), SEP);
    assert.deepEqual(byDept(result.rows, "D12")?.filled, HIDDEN);
    assert.deepEqual(byDept(result.rows, "D12")?.avg_score, HIDDEN);
    for (const dept of ["D20", "D21"]) {
      const row = byDept(result.rows, dept)!;
      assert.equal(row.filled?.value, null, `${dept} must not fabricate -999`);
      assert.ok(Number(row.headcount?.value) > 0);
    }
    assert.ok(result.rows.every((r) => r.filled?.value !== -999));
    assert.equal(result.rows.at(-1)?.filled?.value ?? null, null);
  });

  test("heterogeneous k branches stay independent and self-joins never collide", async () => {
    const steps: GraphNode[] = [
      scan("b", "staff_k"),
      agg("people", "b", ["department_id"], { n: { op: "count_distinct", column: "employee_id" } }),
      scan("t", "training_k10", {
        mode: "during",
        from: { kind: "start_of_month", of: clock },
        to: clock,
      }),
      agg("trained", "t", ["department_id"], {
        trainees: { op: "count_distinct", column: "employee_id" },
      }),
      leftJoin("j", "people", "trained", [["department_id", "department_id"]], {
        right_prefix: "t_",
        org_attribution: { mode: "left" },
      }),
    ];
    const result = await run(unit("hetero", steps, "j"));
    assert.deepEqual(
      [byDept(result.rows, "D10")?.n, byDept(result.rows, "D10")?.t_trainees],
      [{ value: 5 }, { value: 15 }],
    );
    assert.deepEqual(
      [byDept(result.rows, "D20")?.n, byDept(result.rows, "D20")?.t_trainees],
      [{ value: 4 }, HIDDEN],
    );
    assert.deepEqual(
      [byDept(result.rows, "D11")?.n, byDept(result.rows, "D11")?.t_trainees],
      [HIDDEN, { value: null }],
    );

    const self = unit(
      "self",
      [
        scan("b", "staff_k"),
        agg("a", "b", ["department_id"], {
          n: { op: "count" },
          avg_bonus: { op: "avg", column: "bonus" },
        }),
        {
          id: "sj",
          op: "join",
          left: "a",
          right: "a",
          join_type: "inner",
          on: [{ left: "department_id", right: "department_id" }],
          right_prefix: "r_",
        },
      ],
      "sj",
    );
    const checked = check(self);
    assert.ok(checked.ok);
    assert.deepEqual(checked.checked.output.join?.right_flags, [
      { from: "__k_sup_a_row", to: "__k_sup_a_row__r_sj" },
      { from: "__k_sup_a_1", to: "__k_sup_a_1__r_sj" },
    ]);
    const rows = (await run(self)).rows;
    assert.deepEqual(byDept(rows, "D11")?.r_avg_bonus, HIDDEN);
    assert.deepEqual(byDept(rows, "D11")?.avg_bonus, HIDDEN);
    assert.deepEqual(byDept(rows, "D10")?.r_avg_bonus, { value: 400 });
  });

  test("cohort-level re-aggregation never reads suppressed rows", async () => {
    const result = await run(
      unit(
        "stage2",
        [
          scan("b", "staff_k"),
          agg("a", "b", ["org_name", "department_id"], { n: { op: "count" } }),
          agg("o", "a", ["org_name", "department_id"], {
            depts: { op: "count" },
            people: { op: "sum", column: "n" },
          }),
        ],
        "o",
      ),
    );
    const d11 = byDept(result.rows, "D11")!;
    assert.deepEqual([d11.depts, d11.people], [HIDDEN, HIDDEN]);
    assert.deepEqual(byDept(result.rows, "D10")?.people, { value: 5 });
  });

  test("a rollup over any suppressed row it reads is suppressed, never a partial total", async () => {
    // Org A holds D10 (5 people) and the suppressed D11 (2); Org B holds only D20 (4).
    const rollup = (by: string[], measures: Measures) =>
      run(
        unit(
          "rollup",
          [
            scan("b", "staff_k"),
            agg("a", "b", ["org_name", "department_id"], { n: { op: "count" } }),
            agg("o", "a", by, measures),
          ],
          "o",
        ),
      );
    const byOrg = async (measures: Measures) => {
      const { rows } = await rollup(["org_name"], measures);
      return [byDept(rows, "Org A", "org_name"), byDept(rows, "Org B", "org_name")].map(
        (r) => r?.m,
      );
    };
    for (const [m, orgB] of [
      [{ op: "sum", column: "n" }, 4],
      [{ op: "avg", column: "n" }, 4],
      [{ op: "max", column: "n" }, 4],
      [{ op: "count", column: "n" }, 1],
      [{ op: "count" }, 1],
      // A suppressed count cannot prove it fails the condition.
      [{ op: "count", where: "n is not null" }, 1],
      [{ op: "sum", column: "n", where: "n > 1" }, 4],
    ] as const)
      assert.deepEqual(await byOrg({ m }), [HIDDEN, { value: orgB }], JSON.stringify(m));
    // Rows the measure provably leaves out do not taint it.
    assert.deepEqual(
      await byOrg({ m: { op: "sum", column: "n", where: "department_id = 'D10'" } }),
      [{ value: 5 }, { value: null }],
    );
    const total = await rollup([], {
      m: { op: "sum", column: "n" },
      b_share: {
        op: "safe_ratio",
        numerator: { op: "sum", column: "n", where: parseExpr("org_name = 'Org B'", "o") },
        denominator: { op: "sum", column: "n" },
      },
    });
    assert.deepEqual(total.rows, [{ m: HIDDEN, b_share: HIDDEN }]);
    assert.equal(total.meta.suppressed_cell_count, 2);
  });

  test("a semi join drops an organization only when all of its groups are hidden", async () => {
    const result = await run(
      unit(
        "semi_rollup",
        [
          scan("b", "staff_k"),
          agg("small", "b", ["org_name", "department_id"], { n: { op: "count" } }),
          filter("a_only", "small", "department_id = 'D11'"),
          agg("all_orgs", "small", ["org_name"], { m: { op: "sum", column: "n" } }),
          agg("hidden_orgs", "a_only", ["org_name"], { m: { op: "sum", column: "n" } }),
          agg("orgs", "b", ["org_name"], { people: { op: "count" } }),
          {
            id: "kept",
            op: "join",
            left: "orgs",
            right: "all_orgs",
            join_type: "semi",
            on: [{ left: "org_name", right: "org_name" }],
          },
          {
            id: "gone",
            op: "join",
            left: "kept",
            right: "hidden_orgs",
            join_type: "anti",
            on: [{ left: "org_name", right: "org_name" }],
          },
        ],
        "gone",
      ),
    );
    assert.deepEqual(result.rows.map((r) => r.org_name?.value).toSorted(), ["Org A", "Org B"]);
  });

  test("internal flag columns are never addressable", () => {
    const steps = [enpsByDept()];
    expectCode(
      check(unit("peek", [...steps, select("x", "e", ["department_id", "__k_sup_e_row"])], "x"), {
        clock: SEP,
      }),
      "GRAPH_INVALID",
      "x",
    );
    const peek: GraphNode = {
      id: "y",
      op: "derive",
      input: "e",
      columns: { leak: { expr: { kind: "col", name: "__k_sup_e_row" } } },
    };
    expectCode(
      check(unit("peek2", [...steps, peek], "y"), { clock: SEP }),
      "REFERENCE_UNKNOWN",
      "y",
    );
  });
});

describe("4 · union column-level lattice", () => {
  const literal = (id: string, input: string, value: string) => [
    derive(`${id}_d`, input, { x: value }),
    select(id, `${id}_d`, ["x"]),
  ];
  const unionOf = (inputs: string[]): GraphNode => ({ id: "u", op: "union", inputs, mode: "all" });

  test("a person key merged with a literal is an identity leak", () => {
    const u = unit(
      "u_person",
      [
        scan("a", "staff_snapshot"),
        ...literal("dummy", "a", "'dummy'"),
        select("ids", "a", [["employee_id", "x"]]),
        unionOf(["dummy", "ids"]),
      ],
      "u",
    );
    expectCode(check(u), "IDENTITY_LEAK_FORBIDDEN", "u");
  });

  test("a survey cohort never unions with per-person rows", () => {
    const u = unit(
      "u_anon",
      [
        enpsByDept(),
        scan("a", "staff_snapshot"),
        select("ids", "a", ["department_id", ["employee_id", "respondents"]]),
        select("e2", "e", ["department_id", "respondents"]),
        unionOf(["e2", "ids"]),
      ],
      "u",
    );
    expectCode(check(u, { clock: SEP }), "ANONYMOUS_ENTITY_JOIN_FORBIDDEN", "u");
  });

  test("an unprotected branch never unmasks a protected branch", async () => {
    const u = unit(
      "u_mask",
      [
        scan("snap", "staff_snapshot"),
        agg("hc", "snap", ["department_id"], {
          m: { op: "count_distinct", column: "employee_id" },
        }),
        derive("hc_tag", "hc", { branch: "'staff'" }),
        summarize("resp", ["department_id"], { m: { op: "count" } }),
        derive("resp_tag", "resp", { branch: "'survey'" }),
        unionOf(["hc_tag", "resp_tag"]),
      ],
      "u",
    );
    const checked = check(u, { clock: SEP });
    assert.ok(checked.ok);
    assert.deepEqual(checked.checked.output.type.columns.m?.suppression_flags, ["__k_sup_u_m"]);
    const rows = (await run(u, SEP)).rows;
    const cell = (branch: string) =>
      rows.find((r) => r.department_id?.value === "D12" && r.branch?.value === branch)!;
    assert.deepEqual(cell("survey").m, HIDDEN);
    assert.equal(cell("staff").m?.suppressed, undefined);
    assert.ok(Number(cell("staff").m?.value) > 0);
  });

  test("a rate branch keeps the merged column non-additive", () => {
    const u = unit(
      "u_rate",
      [
        scan("a", "staff_snapshot"),
        ...literal("dummy", "a", "0"),
        derive("rated", "a", { x: { expr: "fte / 1", quantity: "rate" } }),
        select("rates", "rated", ["x"]),
        unionOf(["dummy", "rates"]),
        agg("avg", "u", [], { r: { op: "avg", column: "x" } }),
      ],
      "avg",
    );
    expectCode(check(u), "ADDITIVITY_VIOLATION", "avg");
  });

  test("an aggregated branch never unions with raw rows", () => {
    const u = unit(
      "u_grain",
      [
        scan("a", "staff_snapshot"),
        agg("by_dept", "a", ["department_id"], { n: { op: "count" } }),
        derive("raw", "a", { n: "1" }),
        select("raw_rows", "raw", ["department_id", "n"]),
        unionOf(["by_dept", "raw_rows"]),
      ],
      "u",
    );
    expectCode(check(u), "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", "u");
  });
});

describe("5 · attach_survival is the only reader of the global survival stream", () => {
  const deptA = [scan("a", "staff_snapshot"), filter("dept_a", "a", "department_id = 'D10'")];
  const byStatus = (input: string) =>
    agg("agg", input, ["department_id", "v_employment_status"], {
      n: { op: "count_distinct", column: "employee_id" },
    });

  test("the survival stream is never scannable or joinable", () => {
    expectCode(
      check(unit("raw", [scan("v", "employment_survival")], "v")),
      "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
      "v",
    );
    const joined = unit(
      "joined",
      [
        ...deptA,
        scan("v", "employment_survival"),
        leftJoin("j", "dept_a", "v", [["employee_id", "employee_id"]], { right_prefix: "v_" }),
      ],
      "j",
    );
    expectCode(check(joined), "SURVIVAL_REQUIRES_SCOPED_ANCHOR", "v");
  });

  test("cohort anchors, survey cohorts and non-entity anchor columns are rejected", () => {
    const cohort = unit(
      "cohort",
      [...deptA, agg("c", "dept_a", ["department_id"], { n: { op: "count" } }), attach("j", "c")],
      "j",
    );
    expectCode(check(cohort), "SURVIVAL_REQUIRES_SCOPED_ANCHOR", "j");
    const survey = unit("survey", [enpsByDept(), attach("j", "e", "department_id")], "j");
    expectCode(check(survey, { clock: SEP }), "ANONYMOUS_ENTITY_JOIN_FORBIDDEN", "j");
    expectCode(
      check(unit("wrong_key", [...deptA, attach("j", "dept_a", "department_id")], "j")),
      "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
      "j",
    );
  });

  test("an employee-key anchored attach passes, stays RLS-scoped and runs", async () => {
    const u = unit("survival", [...deptA, attach("j", "dept_a"), byStatus("j")], "agg");
    expectOk(check(u));
    const rows = (await run(u)).rows;
    const expected = await fx.query(
      `SELECT v.employment_status AS status, count(DISTINCT a.employee_id) AS n FROM ${pq(fx.paths.staff_snapshot)} a LEFT JOIN ${pq(fx.paths.employment_survival)} v ON v.employee_id = a.employee_id AND v.status_month = DATE '2026-11-01' WHERE a.snapshot_month = DATE '2026-11-01' AND a.employee_type = 'regular' AND a.department_id = 'D10' GROUP BY 1 ORDER BY 1`,
    );
    assert.ok(rows.every((r) => r.department_id?.value === "D10"));
    assert.deepEqual(
      rows
        .map((r) => [r.v_employment_status?.value ?? null, r.n?.value])
        .toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
      expected
        .map((e) => [e.status ?? null, Number(e.n)])
        .toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
    assert.ok(rows.some((r) => r.v_employment_status?.value === "active"));
  });
});

describe("6 · entity join laws, 3-valued union flags & semi-join isolation", () => {
  const fanOut = (left: string, right: string, l: string) =>
    unit(
      "fan_out",
      [
        scan("snap", "staff_snapshot"),
        scan("sk", "staff_k"),
        filter("one_p6", "sk", "job_level = 'P6'"),
        {
          id: "j",
          op: "join",
          left,
          right,
          join_type: "inner",
          on: [{ left: l, right: l }],
          right_prefix: "k_",
          org_attribution: { mode: "left" },
        },
      ],
      "j",
    );

  test("entity joins under k > 0 reject cross-entity fan-out", () => {
    // D10 has many staff_snapshot rows but ONE P6 in staff_k: a department fan-out would leak it.
    expectCode(
      check(fanOut("snap", "one_p6", "department_id")),
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      "j",
    );
    expectCode(
      check(fanOut("one_p6", "snap", "department_id")),
      "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
      "j",
    );
    const managers = unit(
      "manager_fan_out",
      [
        scan("snap", "staff_snapshot"),
        scan("sk", "staff_k"),
        {
          id: "j",
          op: "join",
          left: "snap",
          right: "sk",
          join_type: "inner",
          on: [{ left: "manager_id", right: "employee_id" }],
          right_prefix: "k_",
          org_attribution: { mode: "left" },
        },
      ],
      "j",
    );
    expectCode(check(managers), "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", "j");
  });

  test("1:1 primary-key enrichment under k > 0 keeps the k>0 masking", async () => {
    const u = unit(
      "pk_enrich",
      [
        scan("sk", "staff_k"),
        scan("sk2", "staff_k"),
        leftJoin("j", "sk", "sk2", [["employee_id", "employee_id"]], {
          right_prefix: "r_",
          org_attribution: { mode: "left" },
        }),
        agg("a", "j", ["department_id"], {
          people: { op: "count_distinct", column: "employee_id" },
          avg_bonus: { op: "avg", column: "r_bonus" },
          avg_p6_bonus: { op: "avg", column: "r_bonus", where: "r_job_level = 'P6'" },
        }),
      ],
      "a",
    );
    expectOk(check(u));
    const rows = (await run(u)).rows;
    assert.deepEqual(byDept(rows, "D10")?.people, { value: 5 });
    assert.deepEqual(byDept(rows, "D10")?.avg_p6_bonus, HIDDEN);
    assert.deepEqual(byDept(rows, "D20")?.avg_p6_bonus, HIDDEN);
    assert.deepEqual(
      [byDept(rows, "D10")?.avg_bonus, byDept(rows, "D20")?.avg_bonus],
      [{ value: 400 }, { value: 25 }],
    );
    assert.deepEqual(byDept(rows, "D11")?.people, HIDDEN);
  });

  test("per-entity aggregation under k > 0 is rejected statically", () => {
    const u = unit(
      "per_person",
      [
        scan("sk", "staff_k"),
        agg("a", "sk", ["employee_id"], { bonus: { op: "sum", column: "bonus" } }),
      ],
      "a",
    );
    expectCode(check(u), "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", "a");
  });

  test("survey cohorts never join per-person rows, whatever the shared key", () => {
    const u = unit(
      "entity_join_survey",
      [
        scan("snap", "staff_snapshot"),
        enpsByDept(),
        leftJoin("j", "snap", "e", [["department_id", "department_id"]], {
          right_prefix: "s_",
          org_attribution: { mode: "left" },
        }),
      ],
      "j",
    );
    expectCode(check(u, { clock: SEP }), "ANONYMOUS_ENTITY_JOIN_FORBIDDEN", "j");
  });

  test("pre-aggregation select cannot drop an active k-anonymity support key", () => {
    const dropped = unit(
      "drop_support_key",
      [
        scan("sk", "staff_k"),
        select("s", "sk", ["department_id", "bonus"]),
        agg("a", "s", ["department_id"], { avg_bonus: { op: "avg", column: "bonus" } }),
      ],
      "a",
    );
    expectCode(check(dropped), "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", "s");
  });

  test("union preserves 3-valued NULL suppression flags from unmatched left joins", async () => {
    // Filtering survey to Org A leaves D20/D21 unmatched (NULL flag), D12 suppressed (TRUE), D10 visible (FALSE).
    const u = unit(
      "union_unmatched_null",
      [
        scan("snap", "staff_snapshot"),
        agg("depts", "snap", ["department_id"], {
          hc: { op: "count_distinct", column: "employee_id" },
        }),
        enpsByDept("org_name = 'Org A'"),
        leftJoin("j1", "depts", "e", [["department_id", "department_id"]], {
          org_attribution: { mode: "left" },
        }),
        select("b1", "j1", ["department_id", "avg_score"]),
        select("b2", "j1", ["department_id", "avg_score"]),
        { id: "u", op: "union", inputs: ["b1", "b2"], mode: "distinct" },
        derive("d", "u", { filled: "coalesce(avg_score, -999)" }),
      ],
      "d",
    );
    const res = await run(u, SEP);
    assert.deepEqual(byDept(res.rows, "D12")?.filled, HIDDEN);
    assert.ok(Number(byDept(res.rows, "D10")?.filled?.value) > 0);
    for (const dept of ["D20", "D21"]) {
      const row = byDept(res.rows, dept);
      assert.ok(row, `${dept} must remain present from left branch`);
      assert.deepEqual(row.filled, { value: null });
    }
  });

  test("semi_join against a k-protected aggregate ignores suppressed groups", async () => {
    const u = unit(
      "semi_suppressed",
      [
        scan("snap", "staff_snapshot"),
        agg("depts", "snap", ["department_id"], {
          hc: { op: "count_distinct", column: "employee_id" },
        }),
        enpsByDept(),
        {
          id: "semi",
          op: "join",
          left: "depts",
          right: "e",
          join_type: "semi",
          on: [{ left: "department_id", right: "department_id" }],
        },
      ],
      "semi",
    );
    const res = await run(u, SEP);
    assert.equal(byDept(res.rows, "D12"), undefined, "suppressed D12 must not satisfy semi_join");
    assert.ok(res.rows.length > 0, "unsuppressed departments still satisfy semi_join");
  });

  test("attach_survival over multiple periods without period alignment flags stock multi_period", () => {
    const unaligned = unit(
      "surv_fanout",
      [
        scan("snap", "staff_snapshot"),
        {
          id: "surv",
          op: "attach_survival",
          input: "snap",
          source: "employment_survival",
          time: { mode: "all_history" },
          entity_col: "employee_id",
          right_prefix: "s_",
        },
        agg("a", "surv", ["department_id"], { total_fte: { op: "sum", column: "fte" } }),
      ],
      "a",
    );
    expectCode(check(unaligned), "ADDITIVITY_VIOLATION", "a");
    const aligned = unit(
      "surv_aligned",
      [
        scan("snap", "staff_snapshot"),
        {
          id: "surv",
          op: "attach_survival",
          input: "snap",
          source: "employment_survival",
          time: { mode: "all_history" },
          entity_col: "employee_id",
          extra_on: [{ left: "snapshot_month", right: "status_month" }],
          right_prefix: "s_",
        },
        agg("a", "surv", ["department_id"], { total_fte: { op: "sum", column: "fte" } }),
      ],
      "a",
    );
    expectOk(check(aligned));
  });
});
