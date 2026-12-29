import { afterAll, expect, test } from "bun:test";
import {
  checkDefinition,
  KernelError,
  metricSqlText,
  parseExpr,
  renderMetricSql,
  UnitRegistry,
  type AggregateNode,
  type AnalysisUnit,
  type GraphNode,
  type ScanNode,
  typeCheck,
} from "../src/index.ts";
import { buildFixture, clock, col, eq, lit, retention18mUnit, unit, VIEWERS } from "./fixture.ts";
import { demo, checkDemo } from "./demo.ts";
import { RESERVED_IDENT } from "../src/engine/reference_sql.ts";
import { compareSql, logicalViews } from "./reference_check.ts";

const fx = await buildFixture();
afterAll(() => fx.cleanup());
await logicalViews(fx);
const ctx = {
  ...fx,
  registry: new UnitRegistry(),
  clock: { kind: "point", at: "2026-11" } as const,
  viewer: VIEWERS.all,
};
const raw: ScanNode = {
  id: "raw",
  op: "scan",
  source: "staff_snapshot",
  time: { mode: "at", point: clock },
};
const agg: AggregateNode = {
  id: "counts",
  op: "aggregate",
  input: "raw",
  group_by: [],
  measures: { n: { op: "count" } },
};
const probe = (nodes: GraphNode[], extra?: Partial<AnalysisUnit>) =>
  unit("probe", nodes, nodes.at(-1)!.id, extra);
const run = (nodes: GraphNode[]) => compareSql({ ...ctx, unit: probe(nodes) });
const point = { label: "2026-11", date: "2026-11-30" };

test("unclocked empty input has one global count, clocked empty input has none", async () => {
  for (const clocked of [true, false]) {
    const { sql, rows } = await run([
      clocked ? raw : { ...raw, time: { mode: "all_history" } },
      { id: "none", op: "filter", input: "raw", predicate: eq(col("org_name"), lit("missing")) },
      { ...agg, input: "none" },
    ]);
    expect(rows).toHaveLength(clocked ? 0 : 1);
    expect(sql.includes("HAVING COUNT(*) > 0")).toBe(clocked);
  }
});

test("scan projects the same minimal row under different column grants, never a viewer or file", async () => {
  const u = probe([raw, agg]);
  const { sql } = await compareSql({ ...ctx, unit: u });
  expect(sql).toContain("SELECT COUNT(*) AS n");
  expect(sql).not.toContain("WITH\n");
  expect(sql).not.toMatch(
    /employee_name|employee_id|perf_rating|withheld_|hrbp_|parquet|dept_path|salt/,
  );
  for (const viewer of [VIEWERS.noPerf, VIEWERS.deptA, VIEWERS.orgB]) {
    const checked = typeCheck({ ...ctx, viewer, unit: u });
    if (!checked.ok) throw new KernelError(checked.diagnostics);
    expect(metricSqlText(renderMetricSql(checked.checked, { point }))).toBe(sql);
  }
});

test("latest uses the same predicate and precision inside MAX and on the winning period", async () => {
  const catalog = structuredClone(fx.catalog);
  catalog.sources.staff_snapshot!.default_predicate = {
    kind: "binary",
    op: "lt",
    left: col("snapshot_month"),
    right: { kind: "lit", scalar: "date", value: "2026-11-01" },
  };
  const { rows, sql } = await compareSql({
    ...ctx,
    catalog,
    unit: probe([
      { ...raw, time: { mode: "latest_on_or_before", point: clock } },
      { ...agg, group_by: ["snapshot_month"] },
    ]),
  });
  expect(rows[0]?.snapshot_month?.value).toMatch(/^2026-10-/);
  expect(sql.match(/DATE '2026-11-01'/g)).toHaveLength(2);
  expect(sql).toContain("MAX(DATE_TRUNC('month', prior.");
});

test("a lagging survival watermark caps both maturity policies before aggregation", async () => {
  const manifest = {
    ...fx.manifest,
    watermarks: { ...fx.manifest.watermarks, employment_survival: "2026-03" },
  };
  const u = retention18mUnit();
  const joined = u.nodes[3]!,
    counts = u.nodes[4]!;
  if (joined.op !== "attach_survival" || counts.op !== "aggregate") throw new Error("fixture");
  for (const policy of ["exclude_immature", "flag_immature"] as const) {
    if (policy === "flag_immature") {
      joined.horizon_guard = { ...joined.horizon_guard!, policy, flag_column: "mature" };
      counts.group_by = ["mature"];
    }
    const { sql } = await compareSql({ ...ctx, manifest, unit: u });
    expect(sql).toContain("LEAST(DATE '2026-11-30', DATE '2026-03-31')");
    expect(sql).toContain("LEFT JOIN (");
    if (policy === "exclude_immature")
      expect(sql.indexOf("WHERE COALESCE(")).toBeLessThan(sql.indexOf("LEFT JOIN ("));
    else expect(sql).toContain("FALSE) AS mature");
  }
});

test("quote arbitrary maturity identifiers and keep labels on a single comment line", async () => {
  const { sql } = await run([
    raw,
    { ...agg, group_by: ["snapshot_month"] },
    {
      id: "joined",
      op: "join",
      left: "counts",
      right: "counts",
      join_type: "left",
      on: [{ left: "snapshot_month", right: "snapshot_month" }],
      right_prefix: "other_",
      label: "label\nDROP TABLE t;\r\u2028",
      horizon_guard: {
        policy: "flag_immature",
        flag_column: 'flag" --',
        anchor_col: "snapshot_month",
        amount: 1,
        unit: "month",
      },
    },
  ]);
  expect(sql).toContain('AS "flag"" --"');
  expect(sql).toContain("-- label DROP TABLE t;");
});

test("symbolic lists, escaped values, literal substring, empty conditional aggregates and safe ratios", async () => {
  const where = { kind: "contains" as const, arg: col("org_name"), value: lit("%_") };
  const column = "management_level";
  const u = probe(
    [
      raw,
      {
        id: "eligible",
        op: "filter",
        input: "raw",
        predicate: {
          kind: "in_set",
          arg: col("org_name"),
          values: [{ kind: "param", name: "teams" }],
        },
      },
      {
        ...agg,
        input: "eligible",
        measures: {
          n: { op: "count", where },
          distinct_people: { op: "count_distinct", column: "employee_id", where },
          s: { op: "sum", column, where },
          m: { op: "avg", column, where },
          lo: { op: "min", column, where },
          hi: { op: "max", column, where },
          median: { op: "quantile", column, quantile: 0.5 },
          correlation: { op: "corr", column, column_b: column },
          ratio: {
            op: "safe_ratio",
            numerator: { op: "count" },
            denominator: { op: "count", where },
          },
        },
      },
    ],
    { params: [{ name: "teams", type: "string_list", title: "组织" }] },
  );
  const checked = checkDefinition({ ...ctx, unit: u });
  if (!checked.ok) throw new KernelError(checked.diagnostics);
  const doc = renderMetricSql(checked.checked, { point });
  expect(doc.context).toContain(":teams");
  expect(metricSqlText(doc)).toContain("IN (:teams)");
  const { sql, rows } = await compareSql({
    ...ctx,
    unit: u,
    params: { teams: ["Org A", "Org B", "O'Hare'); --"] },
  });
  expect(sql).toContain("'Org A', 'Org B', 'O''Hare''); --'");
  expect(sql).toContain("PERCENTILE_CONT(0.5) WITHIN GROUP");
  expect(sql).toContain("CORR(");
  expect(rows[0]?.n?.value).toBe(0);
  for (const k of ["s", "m", "lo", "hi", "ratio"]) expect(rows[0]?.[k]?.value).toBeNull();
});

test("distinct on both business columns precedes dropping them, regardless of branch order", async () => {
  const { sql, rows } = await run([
    raw,
    ...["first", "second"].map((id, i) => ({
      id,
      op: "select" as const,
      input: "raw",
      columns: (i ? ["department_id", "org_name"] : ["org_name", "department_id"]).map(
        (column) => ({ column }),
      ),
    })),
    { id: "merged", op: "union", inputs: ["first", "second"], mode: "distinct" },
    { ...agg, input: "merged" },
  ]);
  expect(sql).toContain("i.department_id");
  expect(Number(rows[0]?.n?.value)).toBeGreaterThan(2);
});

test("chained keep:last reverses each key, preserves NULLS LAST and never publishes row numbers", async () => {
  const dedupe = {
    op: "dedupe" as const,
    partition_by: ["employee_id"],
    order_by: [
      { column: "snapshot_month", direction: "asc" as const },
      { column: "job_level", direction: "desc" as const },
    ],
    keep: "last" as const,
  };
  const { sql } = await run([
    { ...raw, time: { mode: "all_history" } },
    { ...dedupe, id: "a", input: "raw" },
    { ...dedupe, id: "b", input: "a" },
    { ...agg, input: "b", group_by: ["job_level"] },
  ]);
  expect(sql.match(/snapshot_month DESC NULLS LAST, i\.job_level ASC NULLS LAST/g)).toHaveLength(2);
});

test("ties remain peers for rank while top N uses deterministic extra keys", async () => {
  const order_by = [{ column: "tie", direction: "desc" as const }];
  const nodes: GraphNode[] = [
    raw,
    { ...agg, group_by: ["org_name", "department_id"] },
    {
      id: "tied",
      op: "derive",
      input: "counts",
      columns: { tie: { expr: lit(1), title: "相同值" } },
    },
    {
      id: "ranks",
      op: "window",
      input: "tied",
      partition_by: [],
      order_by,
      functions: { rnk: { fn: "rank" }, dense: { fn: "dense_rank" } },
    },
  ];
  for (const limit of [undefined, 2]) {
    const { sql, rows } = await run([
      ...nodes,
      { id: "top", op: "sort_limit", input: "ranks", order_by, limit },
    ]);
    if (limit) expect(sql).toContain(`LIMIT ${limit}`);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.every((r) => r.rnk?.value === 1 && r.dense?.value === 1)).toBe(true);
  }
});

test("fixed and dynamic calls keep their own grouping and only independently readable metrics have links", async () => {
  const graph = checkDemo(demo.units.find((u) => u.id === "headcount_share")!, ["job_level_band"]);
  for (const allowed of [true, false]) {
    const doc = renderMetricSql(graph, { point, canOpenMetric: () => allowed });
    const links = doc.blocks.flatMap((block) => (block.metric ? [block.metric] : []));
    expect(links).toEqual(allowed ? Array(2).fill({ id: "active_headcount", version: "1" }) : []);
    for (const step of ["grouped", "total"]) {
      const text = doc.blocks
        .filter((b) => b.sites?.some((s) => s.step === step))
        .map((b) => b.text)
        .join("\n");
      expect(text).toContain(`${step} AS (`);
      expect(text.includes("GROUP BY")).toBe(step === "grouped");
    }
  }
});

test("weekly years retain week boundaries while daily sources may reduce a complete calendar year", async () => {
  for (const grain of ["day", "week"] as const) {
    const catalog = structuredClone(fx.catalog);
    catalog.sources.promotions!.time_grain = grain;
    const of = { kind: "param_ref" as const, param: "year_value" };
    const { sql } = await compareSql({
      ...ctx,
      catalog,
      unit: probe(
        [
          {
            ...raw,
            source: "promotions",
            time: {
              mode: "during",
              from: { kind: "start_of_year", of },
              to: { kind: "end_of_year", of },
            },
          },
          agg,
        ],
        { params: [{ name: "year_value", type: "year", title: "年份", default: 2025 }] },
      ),
    });
    expect(sql.includes("EXTRACT(YEAR FROM")).toBe(grain === "day");
    expect(sql.includes("DATE_TRUNC('week'")).toBe(grain === "week");
  }
});

test("a step cannot shadow its source, and two aliases can use the same live field", async () => {
  const { sql } = await run([
    raw,
    { ...agg, id: "staff_snapshot", input: "raw" },
    {
      id: "shown",
      op: "select",
      input: "staff_snapshot",
      columns: [
        { column: "n", as: "first" },
        { column: "n", as: "second" },
      ],
    },
  ]);
  expect(sql).toContain("staff_snapshot_2 AS (");
  expect(sql).toContain("i.n AS first");
  expect(sql).toContain('i.n AS "second"');
});

test("reserved identifiers match the runtime DuckDB keyword catalog", async () => {
  const rows = await fx.query(
    "SELECT keyword_name FROM duckdb_keywords() WHERE keyword_category = 'reserved'",
  );
  expect([...RESERVED_IDENT].sort()).toEqual(rows.map((r) => String(r.keyword_name)).sort());
  const { sql } = await run([
    raw,
    { ...agg, id: "summarize", input: "raw" },
    { id: "out", op: "select", input: "summarize", columns: [{ column: "n", as: "total" }] },
  ]);
  expect(sql).toContain('"summarize" AS (');
});

test("published order resolves an ordered aggregate against its result even if its name shadows the input", async () => {
  const catalog = structuredClone(fx.catalog);
  catalog.sources.staff_snapshot!.columns.job_level!.ordered_values = [
    "P8",
    "P7",
    "P6",
    "P5",
    "P4",
  ];
  const { sql, rows } = await compareSql({
    ...ctx,
    catalog,
    unit: probe([
      raw,
      {
        op: "select",
        id: "bands",
        input: "raw",
        columns: [{ column: "job_level", as: "age_band" }, { column: "org_name" }],
      },
      {
        ...agg,
        input: "bands",
        group_by: ["org_name"],
        measures: { age_band: { op: "min", column: "age_band" } },
      },
    ]),
  });
  expect(rows.length).toBeGreaterThan(1);
  expect(sql).toContain("ORDER BY result.org_name ASC NULLS LAST, CASE result.age_band");
});

test("swapping column names uses the output order and preserves an explicit upstream sort", async () => {
  const { sql, rows } = await run([
    raw,
    { ...agg, group_by: ["org_name", "department_id"] },
    {
      op: "select",
      id: "letters",
      input: "counts",
      columns: [
        { column: "org_name", as: "a" },
        { column: "department_id", as: "b" },
      ],
    },
    {
      op: "sort_limit",
      id: "ranked",
      input: "letters",
      order_by: [{ column: "b", direction: "desc" }],
    },
    {
      op: "select",
      id: "swapped",
      input: "ranked",
      columns: [
        { column: "a", as: "b" },
        { column: "b", as: "a" },
      ],
    },
  ]);
  expect(rows.length).toBeGreaterThan(1);
  expect(sql).toContain("AS result\nORDER BY result.a DESC");
});

test("scalar calls, joins, selects and derived labels have no presentation order, but LIMIT still chooses rows", async () => {
  for (const id of ["ytd_total_turnover_rate", "year_end_plan_fulfillment"]) {
    const g = checkDemo(demo.units.find((u) => u.id === id)!);
    expect(metricSqlText(renderMetricSql(g, { point }))).not.toContain("ORDER BY");
    const call = probe([
      { op: "call", id: "single", unit_id: id, version: g.unit.version, args: {}, group_by: [] },
    ]);
    expect(metricSqlText(renderMetricSql(checkDemo(call), { point }))).not.toContain("ORDER BY");
  }
  const nodes: GraphNode[] = [
    raw,
    agg,
    {
      op: "join",
      id: "joined",
      left: "counts",
      right: "counts",
      join_type: "left",
      on: [],
      right_prefix: "r_",
    },
    { op: "derive", id: "labelled", input: "joined", columns: { label: { expr: lit("overall") } } },
  ];
  for (const size of [2, 3, 4])
    expect((await run(nodes.slice(0, size))).sql).not.toContain("ORDER BY");
  const { sql } = await run([
    ...nodes,
    {
      op: "sort_limit",
      id: "one",
      input: "labelled",
      order_by: [{ column: "n", direction: "desc" }],
      limit: 1,
    },
  ]);
  expect(sql.match(/ORDER BY/g)).toHaveLength(1);
  expect(sql).toContain("LIMIT 1;");
});

test("fractional literals compare as DOUBLE, and period starts aggregate as DATE", async () => {
  const { sql, rows } = await run([
    raw,
    {
      op: "derive",
      id: "typed",
      input: "raw",
      columns: {
        start_day: { expr: { kind: "time_eval", time: { kind: "start_of_year", of: clock } } },
      },
    },
    {
      ...agg,
      input: "typed",
      measures: {
        equal_n: { op: "count", where: parseExpr("0.1 + 0.2 = 0.3") },
        year_start: { op: "min", column: "start_day" },
      },
    },
  ]);
  expect(rows[0]!.equal_n!.value).toBe(0);
  expect(sql).toContain("CAST(0.1 AS DOUBLE) + CAST(0.2 AS DOUBLE) = CAST(0.3 AS DOUBLE)");
  const types = await fx.query(`DESCRIBE ${sql}`);
  expect(types.find((t) => t.column_name === "year_start")!.column_type).toBe("DATE");
});

test("arithmetic, nested comparison, NOT and null tests preserve the authored expression tree", async () => {
  const { sql } = await run([
    raw,
    {
      ...agg,
      measures: {
        n: { op: "count", where: parseExpr("NOT ((9 - (5 - 2) = 6) = (4 / (2 * 2) = 1)) IS NULL") },
        other: {
          op: "count",
          where: parseExpr("(NOT (employee_type = 'regular' OR job_level = 'P4')) IS NOT NULL"),
        },
      },
    },
  ]);
  expect(sql).toContain("9 - (5 - 2)");
  expect(sql).toContain("(NOT (s.employee_type = 'regular' OR s.job_level = 'P4')) IS NOT NULL");
});

test("default OR predicate is one condition both in latest MAX and on selected rows", async () => {
  const catalog = structuredClone(fx.catalog);
  catalog.sources.staff_snapshot!.default_predicate = parseExpr(
    "org_name = 'Org A' OR org_name = 'Org B'",
  );
  const { sql, rows } = await compareSql({
    ...ctx,
    catalog,
    unit: probe([
      { ...raw, time: { mode: "latest_on_or_before", point: clock } },
      { ...agg, group_by: ["snapshot_month"] },
    ]),
  });
  expect(rows).toHaveLength(1);
  for (const a of ["prior", "s"])
    expect(sql).toContain(`AND (${a}.org_name = 'Org A' OR ${a}.org_name = 'Org B')`);
});

test("survey answer conversions are projected once, after latest-wave selection and before all measures", async () => {
  const catalog = structuredClone(fx.catalog);
  catalog.sources.enps_survey!.default_predicate = parseExpr(
    "org_name = 'Org A' OR org_name = 'Org B'",
  );
  const { sql, rows } = await compareSql({
    ...ctx,
    catalog,
    unit: probe([
      {
        id: "survey",
        op: "survey_summarize",
        source: "enps_survey",
        time: { mode: "latest_on_or_before", point: clock },
        where: eq(col("org_name"), lit("Org A")),
        group_by: [],
        answer_derive: {
          points: { expr: parseExpr("score * 10") },
          unused: { expr: col("score") },
        },
        measures: { mean: { op: "avg", column: "points" }, high: { op: "max", column: "points" } },
      },
    ]),
  });
  expect(rows[0]!.mean!.value).not.toBeNull();
  expect(sql.match(/s.score \* 10 AS points/g)).toHaveLength(1);
  expect(sql).toContain("AVG(s.points)");
  expect(sql).toContain("MAX(s.points)");
  expect(sql).toContain("s.response_id");
  expect(sql).not.toMatch(/unused|WITH |SELECT s\.score,/);
  expect(sql).toContain("AND (prior.org_name = 'Org A' OR prior.org_name = 'Org B')");
  expect(sql.match(/org_name = 'Org A'/g)).toHaveLength(3);
  expect(sql).toContain("AND s.org_name = 'Org A'\n) AS s");
});

test("clock context follows the expressions emitted, including direct columns and horizon checks", () => {
  const history: ScanNode = { ...raw, time: { mode: "all_history" } };
  const uses = (nodes: GraphNode[]) => {
    const result = typeCheck({ ...ctx, unit: probe(nodes) });
    if (!result.ok) throw new KernelError(result.diagnostics);
    return renderMetricSql(result.checked, { point, clockContext: "观察时点" }).context;
  };
  expect(uses([history, agg])).toBeUndefined();
  expect(uses([raw, agg])).toBe("观察时点");
  const clocked: GraphNode = {
    op: "derive",
    id: "d",
    input: "raw",
    columns: { day_value: { expr: { kind: "time_eval", time: clock } } },
  };
  for (const column of ["__clock_point", "__clock_label", "day_value"]) {
    expect(
      uses([
        history,
        clocked,
        { ...agg, input: "d", measures: { first_day: { op: "min", column } } },
      ]),
    ).toBe("观察时点");
  }
  expect(uses([history, clocked, { ...agg, input: "d" }])).toBeUndefined();
  const g = checkDemo(demo.units.find((u) => u.id === "new_hire_90d_attrition")!);
  expect(renderMetricSql(g, { point, clockContext: "观察时点" }).context).toBe("观察时点");
});

test("only a proven calendar boundary survives a whole-month shift without truncation", async () => {
  for (const kind of ["start_of_year", "start_of_week"] as const) {
    const { sql } = await run([
      {
        ...raw,
        time: {
          mode: "at",
          point: { kind: "shift", of: { kind, of: clock }, amount: -1, unit: "month" },
        },
      },
      agg,
    ]);
    expect(sql.match(/DATE_TRUNC\('month'/g)).toHaveLength(kind === "start_of_year" ? 1 : 2);
  }
});

test("shared nested calls deduplicate via CSE without ghost _row CTEs and preserve exact output", async () => {
  const registry = new UnitRegistry();
  const baseUnit = unit(
    "staff_base",
    [
      raw,
      {
        id: "kept",
        op: "select",
        input: "raw",
        columns: [{ column: "org_name" }, { column: "employee_id" }, { column: "job_level" }],
      },
      {
        id: "by_org",
        op: "aggregate",
        input: "kept",
        group_by: ["org_name"],
        measures: { base_n: { op: "count_distinct", column: "employee_id" } },
      },
    ],
    "by_org",
    { title: "在职基数", status: "certified", space: "certified" },
  );
  const numeratorUnit = unit(
    "senior_count",
    [
      { id: "base", op: "call", unit_id: "staff_base", version: "1", args: {} },
      { id: "raw_s", op: "scan", source: "staff_snapshot", time: { mode: "at", point: clock } },
      {
        id: "senior",
        op: "aggregate",
        input: "raw_s",
        group_by: ["org_name"],
        measures: {
          raw_n: {
            op: "count_distinct",
            column: "employee_id",
            where: eq(col("job_level"), lit("P6")),
          },
        },
      },
      {
        id: "aligned",
        op: "join",
        join_type: "left",
        left: "base",
        right: "senior",
        on: [{ left: "org_name", right: "org_name" }],
      },
      {
        id: "zeroed",
        op: "derive",
        input: "aligned",
        columns: { senior_n: { expr: parseExpr("coalesce(raw_n, 0)") } },
      },
      {
        id: "projected",
        op: "select",
        input: "zeroed",
        columns: [{ column: "org_name" }, { column: "senior_n" }],
      },
    ],
    "projected",
    { title: "高级人数", status: "certified", space: "certified" },
  );
  const rateUnit = unit(
    "senior_rate",
    [
      { id: "base", op: "call", unit_id: "staff_base", version: "1", args: {} },
      { id: "num", op: "call", unit_id: "senior_count", version: "1", args: {} },
      {
        id: "aligned",
        op: "join",
        join_type: "left",
        left: "base",
        right: "num",
        on: [{ left: "org_name", right: "org_name" }],
      },
      {
        id: "calc",
        op: "derive",
        input: "aligned",
        columns: { rate: { expr: parseExpr("safe_div(senior_n, base_n)") } },
      },
      {
        id: "projected",
        op: "select",
        input: "calc",
        columns: [{ column: "org_name" }, { column: "rate" }],
      },
    ],
    "projected",
    { title: "高级占比" },
  );
  registry.register(baseUnit);
  registry.register(numeratorUnit);
  const { sql, rows } = await compareSql({ ...ctx, registry, unit: rateUnit });
  expect(rows.length).toBeGreaterThan(0);
  expect(sql).not.toContain("1 AS _row");
  expect(sql).not.toContain("base__kept");
  expect(sql.match(/FROM staff_snapshot AS s/g)).toHaveLength(1);
});

test("output select reordering columns is preserved while join+derive output ordering stays unambiguous", async () => {
  const { rows: reordered } = await run([
    raw,
    { ...agg, group_by: ["org_name"] },
    {
      id: "reordered",
      op: "select",
      input: "counts",
      columns: [{ column: "n" }, { column: "org_name" }],
    },
  ]);
  expect(reordered.length).toBeGreaterThan(0);
  const { rows: joinedOut, sql } = await run([
    raw,
    { ...agg, group_by: ["org_name"] },
    {
      id: "joined",
      op: "join",
      join_type: "left",
      left: "counts",
      right: "counts",
      on: [{ left: "org_name", right: "org_name" }],
      right_prefix: "r_",
    },
    {
      id: "bumped",
      op: "derive",
      input: "joined",
      columns: { total: { expr: parseExpr("n + r_n") } },
    },
    {
      id: "out",
      op: "select",
      input: "bumped",
      columns: [{ column: "org_name" }, { column: "total" }],
    },
  ]);
  expect(joinedOut.length).toBeGreaterThan(0);
  expect(sql).toContain("AS result\nORDER BY result.org_name");
});

test("trailing un-limited sort preserves preceding column order and union distinct narrowing", async () => {
  const { rows: reordered } = await run([
    raw,
    { ...agg, group_by: ["org_name"] },
    {
      id: "reordered",
      op: "select",
      input: "counts",
      columns: [{ column: "n" }, { column: "org_name" }],
    },
    {
      id: "ordered",
      op: "sort_limit",
      input: "reordered",
      order_by: [{ column: "n", direction: "desc" }],
    },
  ]);
  expect(reordered.length).toBeGreaterThan(0);

  const { rows: narrowed } = await run([
    raw,
    {
      id: "left_branch",
      op: "select",
      input: "raw",
      columns: [{ column: "org_name" }, { column: "department_id" }],
    },
    {
      id: "right_branch",
      op: "select",
      input: "raw",
      columns: [{ column: "org_name" }, { column: "department_id" }],
    },
    { id: "distinct_rows", op: "union", inputs: ["left_branch", "right_branch"], mode: "distinct" },
    { id: "only_org", op: "select", input: "distinct_rows", columns: [{ column: "org_name" }] },
    {
      id: "ordered",
      op: "sort_limit",
      input: "only_org",
      order_by: [{ column: "org_name", direction: "desc" }],
    },
  ]);
  expect(narrowed.length).toBeGreaterThan(0);

  const { rows: filteredScan } = await run([
    raw,
    {
      id: "reordered_raw",
      op: "select",
      input: "raw",
      columns: [{ column: "department_id" }, { column: "org_name" }],
    },
    {
      id: "kept_raw",
      op: "filter",
      input: "reordered_raw",
      predicate: { kind: "unary", op: "is_not_null", arg: col("org_name") },
    },
  ]);
  expect(filteredScan.length).toBeGreaterThan(0);

  const { rows: shadowedMeasure, sql: shadowedSql } = await compareSql({
    ...ctx,
    viewer: VIEWERS.noPerf,
    unit: probe([
      raw,
      {
        id: "shadowed_counts",
        op: "aggregate",
        input: "raw",
        group_by: ["org_name"],
        measures: { perf_rating: { op: "count" } },
      },
      {
        id: "sorted",
        op: "sort_limit",
        input: "shadowed_counts",
        order_by: [{ column: "perf_rating", direction: "desc" }],
      },
    ]),
  });
  expect(shadowedMeasure.length).toBeGreaterThan(0);
  expect(shadowedSql).toContain("AS result\nORDER BY result.perf_rating DESC");
});

test("CSE shared blocks respect root local ownership and prefer openable metric links", () => {
  const registry = new UnitRegistry();
  const baseAgg: AggregateNode = {
    id: "agg",
    op: "aggregate",
    input: "raw",
    group_by: ["org_name"],
    measures: { n: { op: "count" } },
  };
  registry.register(unit("called_hc", [raw, baseAgg], "agg", { title: "被调人数" }));
  registry.register(unit("private_hc", [raw, baseAgg], "agg", { title: "内部人数" }));
  registry.register(unit("public_hc", [raw, baseAgg], "agg", { title: "公开人数" }));

  // 1. Root metric has a local scan + filter sharing `raw` with `called_hc`.
  const mixed = unit(
    "mixed",
    [
      raw,
      { id: "local_f", op: "filter", input: "raw", predicate: eq(col("job_level"), lit("P6")) },
      { ...baseAgg, id: "local_agg", input: "local_f", measures: { local_n: { op: "count" } } },
      { id: "c1", op: "call", unit_id: "called_hc", version: "1", args: {} },
      {
        id: "j",
        op: "join",
        left: "local_agg",
        right: "c1",
        join_type: "left",
        on: [{ left: "org_name", right: "org_name" }],
      },
      {
        id: "out",
        op: "select",
        input: "j",
        columns: [{ column: "org_name" }, { column: "local_n" }, { column: "n" }],
      },
    ],
    "out",
  );
  const checkedMixed = typeCheck({ ...ctx, registry, unit: mixed });
  if (!checkedMixed.ok) throw new KernelError(checkedMixed.diagnostics);
  const mixedDoc = renderMetricSql(checkedMixed.checked, { point, canOpenMetric: () => true });
  const rawBlock = mixedDoc.blocks.find((b) => b.text.includes("raw AS ("))!;
  const aggBlock = mixedDoc.blocks.find((b) => b.text.includes("c1 AS ("))!;
  expect(rawBlock.metric).toBeUndefined();
  expect(rawBlock.text).not.toContain("-- c1");
  expect(aggBlock.metric).toEqual({ id: "called_hc", version: "1" });
  expect(aggBlock.text).toContain("-- c1 · 被调人数");

  // 2. Two identical calls share their sole emitted block; prefer the openable metric link.
  const shared = unit(
    "shared_calls",
    [
      { id: "c_priv", op: "call", unit_id: "private_hc", version: "1", args: {} },
      { id: "c_pub", op: "call", unit_id: "public_hc", version: "1", args: {} },
      {
        id: "j",
        op: "join",
        left: "c_priv",
        right: "c_pub",
        join_type: "left",
        on: [{ left: "org_name", right: "org_name" }],
        right_prefix: "r_",
      },
      {
        id: "out",
        op: "select",
        input: "j",
        columns: [{ column: "org_name" }, { column: "n" }, { column: "r_n" }],
      },
    ],
    "out",
  );
  const checkedShared = typeCheck({ ...ctx, registry, unit: shared });
  if (!checkedShared.ok) throw new KernelError(checkedShared.diagnostics);
  const sharedDoc = renderMetricSql(checkedShared.checked, {
    point,
    canOpenMetric: (id) => id === "public_hc",
  });
  expect(sharedDoc.blocks.flatMap((b) => (b.metric ? [b.metric] : []))).toEqual([
    { id: "public_hc", version: "1" },
  ]);
});
