import assert from "node:assert/strict";
import { afterAll, describe, test } from "bun:test";
import { derivedDiff } from "../src/engine/diff.ts";
import { UnitRegistry } from "../src/engine/lifecycle.ts";
import { executeUnit, type ExecutionResult } from "../src/engine/executor.ts";
import type { AnalysisUnit } from "../src/engine/ir.ts";
import type { ClockSpec } from "../src/protocol/clock.ts";
import { resolveLeafLabels, termText } from "../src/protocol/reading.ts";
import type { AnalysisViewer } from "../src/engine/types.ts";
import {
  promotedTurnover,
  buildFixture,
  cohortSplitUnit,
  col,
  lit,
  offerFunnelUnit,
  orgHealthUnit,
  plain,
  pq,
  retention18mUnit,
  round,
  sealRetention,
  unit,
  VIEWERS,
  yearEndFulfillmentUnit,
  ytdTurnoverUnit,
} from "./fixture.ts";

const fx = await buildFixture();
afterAll(() => fx.cleanup());
const P = {
  snap: pq(fx.paths.staff_snapshot),
  term: pq(fx.paths.terminations),
  promo: pq(fx.paths.promotions),
  surv: pq(fx.paths.employment_survival),
  plan: pq(fx.paths.headcount_plan),
  enps: pq(fx.paths.enps_survey),
  offers: pq(fx.paths.offers),
};

async function run(
  u: AnalysisUnit,
  viewer: AnalysisViewer,
  clock: ClockSpec,
  registry = new UnitRegistry(),
  params?: Record<string, unknown>,
): Promise<ExecutionResult> {
  const r = await executeUnit({
    instance: fx.instance,
    unit: u,
    catalog: fx.catalog,
    registry,
    viewer,
    clock,
    manifest: fx.manifest,
    params,
  });
  if (!r.ok) assert.fail(JSON.stringify(r.diagnostics, null, 2));
  return r.result;
}

/** Normalizes DuckDB JSON values (BIGINT arrives as string) for numeric comparison. */
function normalize(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.map((r) =>
    Object.fromEntries(
      Object.entries(r).map(([k, v]) => [
        k,
        round(typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v),
      ]),
    ),
  );
}

const pick = (rows: Record<string, unknown>[], keys: string[]) =>
  normalize(rows.map((r) => Object.fromEntries(keys.map((k) => [k, r[k] ?? null]))));

describe("scenario 1: year-end headcount fulfillment", () => {
  const clock: ClockSpec = { kind: "range", from: "2026-01", to: "2026-12", grain: "month" };
  const reference = `
    WITH hc AS (
      SELECT strftime(snapshot_month, '%Y-%m') AS __clock_label, org_name, count(DISTINCT employee_id) AS headcount
      FROM ${P.snap}
      WHERE employee_type = 'regular' AND snapshot_month BETWEEN DATE '2026-01-01' AND DATE '2026-12-01'
      GROUP BY ALL),
    plan AS (
      SELECT org_name, sum(planned_headcount) AS planned_dec FROM ${P.plan}
      WHERE plan_month = DATE '2026-12-01' GROUP BY ALL)
    SELECT hc.*, plan.planned_dec, hc.headcount / plan.planned_dec AS fulfillment_rate
    FROM hc LEFT JOIN plan USING (org_name) ORDER BY 1, 2`;
  const keys = ["__clock_label", "org_name", "headcount", "planned_dec", "fulfillment_rate"];

  test("matches independent SQL across a vectorized 12-month clock", async () => {
    const result = await run(yearEndFulfillmentUnit(), VIEWERS.all, clock);
    const expected = await fx.query(reference);
    assert.equal(result.rows.length, 24);
    assert.deepEqual(pick(plain(result.rows), keys), pick(expected, keys));
    assert.deepEqual(result.meta.clock_points.length, 12);
  });

  test("binds the December plan once per month without duplicating plan rows", async () => {
    const result = await run(yearEndFulfillmentUnit(), VIEWERS.all, clock);
    const decPlan = normalize(
      await fx.query(
        `SELECT org_name, planned_headcount FROM ${P.plan} WHERE plan_month = DATE '2026-12-01'`,
      ),
    );
    for (const row of plain(result.rows)) {
      const plan = decPlan.find((p) => p.org_name === row.org_name)!;
      assert.equal(row.planned_dec, plan.planned_headcount);
    }
  });

  test("org-scoped viewers see exactly their authorized subset", async () => {
    const result = await run(yearEndFulfillmentUnit(), VIEWERS.orgB, clock);
    const expected = (await fx.query(reference)).filter((r) => r.org_name === "Org B");
    assert.deepEqual(pick(plain(result.rows), keys), pick(expected, keys));
  });
});

describe("scenario 2: promoted cohort retention with transfer-safe RLS", () => {
  test("Dept A manager sees the company-true split of last year's promotions", async () => {
    const result = await run(cohortSplitUnit(), VIEWERS.deptA, { kind: "point", at: "2026-11" });
    const truth = await fx.query(`
      WITH cohort AS (
        SELECT employee_id, arg_max(department_id, promotion_date) AS department_id FROM ${P.promo}
        WHERE promotion_date BETWEEN DATE '2025-01-01' AND DATE '2025-12-31' AND starts_with(dept_path, '/1/10/')
        GROUP BY employee_id),
      now AS (
        SELECT employee_id, dept_path, department_id FROM ${P.snap}
        WHERE snapshot_month = DATE '2026-11-01' AND employee_type = 'regular')
      SELECT CASE
          WHEN starts_with(now.dept_path, '/1/10/') AND now.department_id = cohort.department_id THEN 'retained_in_dept'
          WHEN now.employee_id IS NOT NULL THEN 'transferred_active_elsewhere'
          ELSE 'left_company' END AS status,
        count(*) AS employees
      FROM cohort LEFT JOIN now USING (employee_id) GROUP BY 1 ORDER BY 1`);
    assert.deepEqual(
      pick(plain(result.rows), ["status", "employees"]),
      pick(truth, ["status", "employees"]),
    );
    const statuses = plain(result.rows).map((r) => r.status);
    assert.ok(statuses.includes("transferred_active_elsewhere"));
    assert.ok(statuses.includes("retained_in_dept"));
  });

  test("the same manager cannot read other-org attributes from the survival stream", async () => {
    const u = cohortSplitUnit();
    u.nodes.push({
      id: "peek",
      op: "derive",
      input: "with_surv",
      columns: { other_dept: { expr: col("surv_department_id") } },
    });
    const r = await executeUnit({
      instance: fx.instance,
      unit: { ...u, output: "split" },
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.deptA,
      clock: { kind: "point", at: "2026-11" },
      manifest: fx.manifest,
    });
    assert.equal(r.ok, false);
    assert.ok(
      !r.ok && r.diagnostics.some((d) => d.code === "REFERENCE_UNKNOWN" && d.node_id === "peek"),
    );
  });

  test("18-month retention excludes immature promotions against the survival watermark", async () => {
    const result = await run(retention18mUnit(), VIEWERS.deptA, { kind: "point", at: "2026-12" });
    const [expected] = normalize(
      await fx.query(`
      WITH cohort AS (
        SELECT employee_id, promotion_date FROM ${P.promo}
        WHERE promotion_date BETWEEN DATE '2025-01-01' AND DATE '2025-12-31' AND starts_with(dept_path, '/1/10/')
        QUALIFY row_number() OVER (PARTITION BY employee_id ORDER BY promotion_date DESC) = 1),
      flagged AS (
        SELECT *, CAST(promotion_date + INTERVAL 18 MONTH AS DATE) <= DATE '2026-11-30' AS mature FROM cohort),
      joined AS (
        SELECT f.employee_id, s.employment_status FROM flagged f
        LEFT JOIN ${P.surv} s ON s.employee_id = f.employee_id
          AND s.status_month = date_trunc('month', f.promotion_date + INTERVAL 18 MONTH)
        WHERE f.mature)
      SELECT (SELECT count(*) FROM flagged WHERE NOT mature) AS censored,
        count(DISTINCT employee_id) AS cohort,
        count(DISTINCT employee_id) FILTER (WHERE employment_status = 'active') AS retained
      FROM joined`),
    ) as [Record<string, number>];
    const [row] = plain(result.rows);
    assert.equal(row!.cohort, expected.cohort);
    assert.equal(row!.retained, expected.retained);
    assert.equal(round(row!.retention_rate), round(expected.retained! / expected.cohort!));
    const censored = result.meta.censored_counts.reduce((s, c) => s + (c.count ?? 0), 0);
    assert.ok(expected.censored! > 0);
    assert.equal(censored, expected.censored);
    assert.deepEqual(result.audit.censored_counts, result.meta.censored_counts);
    assert.deepEqual(result.run_facts.gates, [
      { kind: "viewer_scope", clauses: [{ orgs: [], dept_ids: ["10"] }] },
      {
        kind: "censored",
        node_id: "joined",
        amount: 18,
        unit: "month",
        k: 0,
        excluded: [{ clock_label: "2026-12", count: expected.censored }],
      },
    ]);
  });
});

describe("scenario 3: org structure and department-level eNPS", () => {
  test("span, depth and k-anonymous eNPS match independent SQL with cell suppression", async () => {
    const result = await run(orgHealthUnit(), VIEWERS.all, { kind: "point", at: "2026-09" });
    const expected = normalize(
      await fx.query(`
      WITH snap AS (
        SELECT * FROM ${P.snap} WHERE snapshot_month = DATE '2026-09-01' AND employee_type = 'regular'),
      reports AS (
        SELECT manager_id, count(DISTINCT employee_id) AS n FROM snap WHERE manager_id IS NOT NULL GROUP BY 1),
      span AS (
        SELECT m.department_id, avg(r.n) AS avg_span, max(r.n) AS max_span
        FROM reports r JOIN snap m ON m.employee_id = r.manager_id GROUP BY 1),
      depth AS (
        SELECT department_id, max(management_level) AS max_depth, count(DISTINCT employee_id) AS headcount
        FROM snap GROUP BY 1),
      wave AS (SELECT max(wave_date) AS w FROM ${P.enps} WHERE wave_date <= DATE '2026-09-30'),
      enps AS (
        SELECT department_id, count(*) AS respondents,
          count(*) FILTER (WHERE score >= 9) AS promoters, count(*) FILTER (WHERE score <= 6) AS detractors
        FROM ${P.enps}, wave WHERE wave_date = w GROUP BY 1)
      SELECT d.department_id, d.max_depth, d.headcount, s.avg_span, s.max_span,
        e.respondents, e.promoters, e.detractors,
        (e.promoters - e.detractors) * 100.0 / e.respondents AS enps
      FROM depth d LEFT JOIN span s USING (department_id) LEFT JOIN enps e USING (department_id)
      ORDER BY 1`),
    );
    const protectedKeys = ["respondents", "promoters", "detractors", "enps"];
    const rows = result.rows.toSorted((a, b) =>
      String(a.department_id!.value).localeCompare(String(b.department_id!.value)),
    );
    assert.equal(rows.length, expected.length);
    let small = 0;
    for (const [i, row] of rows.entries()) {
      const exp = expected[i]!;
      assert.ok(!Object.keys(row).some((key) => key.startsWith("__")));
      for (const key of ["department_id", "max_depth", "headcount", "avg_span", "max_span"])
        assert.equal(round(row[key]!.value), exp[key], `${String(exp.department_id)}.${key}`);
      const suppressed = typeof exp.respondents === "number" && exp.respondents < 5;
      if (suppressed) small++;
      for (const key of protectedKeys) {
        if (suppressed) assert.deepEqual(row[key], { value: null, suppressed: true });
        else assert.deepEqual({ value: round(row[key]!.value) }, { value: exp[key] });
        if (!suppressed) assert.equal(row[key]!.suppressed, undefined);
      }
    }
    assert.ok(small > 0, "fixture must contain a department below k");
    assert.equal(result.meta.suppressed_cell_count, small * protectedKeys.length);
    assert.deepEqual(
      result.run_facts.gates,
      [
        { kind: "anonymous", k: 5 },
        { kind: "suppressed", thresholds: [5], cells: small * protectedKeys.length },
      ],
      "ungated aggregates of the same graph contribute no k = 0 threshold",
    );
  });

  test("a person-level survey join and differencing filters are rejected before execution", async () => {
    const base = orgHealthUnit();
    const personJoin = {
      ...base,
      nodes: [
        ...base.nodes,
        {
          id: "leak",
          op: "join" as const,
          left: "enps_counts",
          right: "snap",
          join_type: "inner" as const,
          on: [{ left: "department_id", right: "department_id" }],
          org_attribution: { mode: "left" as const },
        },
      ],
    };
    const neqFilter = {
      ...base,
      nodes: base.nodes.map((n) =>
        n.op === "survey_summarize"
          ? {
              ...n,
              where: {
                kind: "binary" as const,
                op: "neq" as const,
                left: col("department_id"),
                right: lit("D10"),
              },
            }
          : n,
      ),
    };
    for (const [u, code] of [
      [personJoin, "ANONYMOUS_ENTITY_JOIN_FORBIDDEN"],
      [neqFilter, "STRICT_ANONYMOUS_FILTER_FORBIDDEN"],
    ] as const) {
      const r = await executeUnit({
        instance: fx.instance,
        unit: u,
        catalog: fx.catalog,
        registry: new UnitRegistry(),
        viewer: VIEWERS.all,
        clock: { kind: "point", at: "2026-09" },
        manifest: fx.manifest,
      });
      assert.ok(!r.ok && r.diagnostics.some((d) => d.code === code), code);
    }
  });
});

describe("scenario 4: hiring process funnel", () => {
  test("cycle-time medians and conversion rates match SQL per approval month", async () => {
    const clock: ClockSpec = { kind: "range", from: "2026-01", to: "2026-12", grain: "month" };
    const result = await run(offerFunnelUnit(), VIEWERS.all, clock);
    const expected = await fx.query(`
      SELECT strftime(approval_date, '%Y-%m') AS __clock_label, count(*) AS approved,
        count(sent_date) AS sent, count(accepted_date) AS accepted, count(hired_date) AS hired,
        quantile_cont(date_diff('day', approval_date, sent_date), 0.5) AS median_approve_to_send,
        quantile_cont(date_diff('day', sent_date, accepted_date), 0.5) AS median_send_to_accept,
        count(accepted_date) / nullif(count(sent_date), 0) AS acceptance_rate,
        count(hired_date) / nullif(count(accepted_date), 0) AS hire_rate
      FROM ${P.offers} GROUP BY 1 ORDER BY 1`);
    const keys = Object.keys(expected[0]!);
    assert.deepEqual(pick(plain(result.rows), keys), pick(expected, keys));
    assert.equal(result.rows.length, 12);
  });
});

describe("scenario 5: bi-directional conversion", () => {
  const clock: ClockSpec = { kind: "point", at: "2026-11" };
  const turnoverSql = (promotedOnly: boolean) => `
    WITH pop AS (
      SELECT * FROM ${P.snap}
      WHERE employee_type = 'regular' AND snapshot_month BETWEEN DATE '2025-12-01' AND DATE '2026-11-01'
      ${promotedOnly ? `AND employee_id IN (SELECT employee_id FROM ${P.promo})` : ""}),
    hc AS (SELECT snapshot_month, count(DISTINCT employee_id) AS n FROM pop GROUP BY 1),
    lv AS (
      SELECT count(DISTINCT employee_id) AS n FROM ${P.term}
      WHERE leave_date BETWEEN DATE '2026-01-01' AND DATE '2026-11-30' AND leave_type = 'voluntary'
        AND employee_id IN (SELECT employee_id FROM pop))
    SELECT (SELECT avg(n) FROM hc) AS avg_headcount, (SELECT n FROM lv) AS leavers,
      (SELECT n FROM lv) / (SELECT avg(n) FROM hc) AS turnover_rate`;
  const keys = ["avg_headcount", "leavers", "turnover_rate"];

  test("certified turnover and its promoted-only variant both match independent SQL", async () => {
    const registry = new UnitRegistry();
    const certified = registry.register(ytdTurnoverUnit());
    const official = await run(certified, VIEWERS.all, clock, registry);
    assert.deepEqual(
      pick(plain(official.rows), keys),
      pick(await fx.query(turnoverSql(false)), keys),
    );

    const derived = promotedTurnover(certified);
    assert.equal(derived.status, "derived");
    assert.deepEqual(derived.lineage?.parent_id, certified.id);
    const result = await run(derived, VIEWERS.all, clock, registry);
    assert.deepEqual(pick(plain(result.rows), keys), pick(await fx.query(turnoverSql(true)), keys));
    const { equivalence, changes, steps, labels } = derivedDiff(derived, {
      catalog: fx.catalog,
      manifest: fx.manifest,
      viewer: VIEWERS.all,
      registry,
    })!;
    assert.equal(equivalence, "calculation");
    assert.deepEqual(
      steps.map((step) => step.site.step),
      ["hc_month", "leavers_in_population", "promoted", "promoted_population"],
    );
    // One step was added, and both sides of the ratio count the narrower population.
    assert.deepEqual(
      changes.map((c) => [c.part, c.step?.step]),
      [["rows", "promoted_population"]],
    );
    const reached = changes[0]!.affects.flatMap((a) => (a.figure ? [labels.head[a.figure]] : []));
    assert.deepEqual(new Set(reached), new Set(["月末人数", "平均人数", "主动离职人数"]));
    const { rows } = result.reading;
    assert.partialDeepStrictEqual(rows.promoted_population!.steps, [
      { r: "read" },
      { r: "match", keep: "present", target_title: "晋升记录" },
    ]);
  });

  test("a sealed draft becomes a certified unit callable from another graph", async () => {
    const registry = new UnitRegistry();
    sealRetention(fx, registry);
    const caller = unit(
      "retention_by_cohort",
      [
        { id: "c24", op: "call", unit_id: "promoted_retention", args: { promo_year: lit(2024) } },
        {
          id: "y24",
          op: "derive",
          input: "c24",
          columns: { cohort_year: { expr: lit(2024), title: "晋升年份" } },
        },
        { id: "c25", op: "call", unit_id: "promoted_retention", args: {} },
        {
          id: "y25",
          op: "derive",
          input: "c25",
          columns: { cohort_year: { expr: lit(2025), title: "晋升年份" } },
        },
        { id: "both", op: "union", inputs: ["y24", "y25"], mode: "all" },
      ],
      "both",
    );
    const result = await run(caller, VIEWERS.all, clock, registry);
    const expected = await fx.query(`
      WITH c AS (
        SELECT DISTINCT year(promotion_date) AS cohort_year, employee_id FROM ${P.promo}
        WHERE year(promotion_date) IN (2024, 2025)),
      s AS (SELECT employee_id, employment_status FROM ${P.surv} WHERE status_month = DATE '2026-11-01')
      SELECT cohort_year, count(DISTINCT c.employee_id) AS promoted,
        count(DISTINCT c.employee_id) FILTER (WHERE employment_status = 'active') AS active,
        count(DISTINCT c.employee_id) FILTER (WHERE employment_status = 'active') / count(DISTINCT c.employee_id) AS retention_rate
      FROM c LEFT JOIN s USING (employee_id) GROUP BY 1 ORDER BY 1`);
    const actual = plain(result.rows).toSorted(
      (a, b) => Number(a.cohort_year) - Number(b.cohort_year),
    );
    const cols = ["cohort_year", "promoted", "active", "retention_rate"];
    assert.deepEqual(pick(actual, cols), pick(expected, cols));
    const rate = result.reading.measures.find((m) => m.key === "retention_rate")!;
    const { formula } = rate;
    assert.ok(formula.t === "op" && formula.op === "union");
    assert.deepEqual(
      formula.args.map((arg) => {
        const { title, overall, bound_args } = result.reading.uses[(arg as { key: string }).key]!;
        return [title, overall, bound_args.promo_year];
      }),
      [
        ["晋升人员保留率", true, { title: "晋升年份", type: "year", value: 2024 }],
        ["晋升人员保留率", true, { title: "晋升年份", type: "year", value: 2025 }],
      ],
    );
  });
});

describe("window and sort_limit operators", () => {
  test("promotion gaps by organization match a window-function reference", async () => {
    const u = unit(
      "promotion_gaps",
      [
        { id: "promo", op: "scan", source: "promotions", time: { mode: "all_history" } },
        {
          id: "seq",
          op: "window",
          input: "promo",
          partition_by: ["employee_id"],
          order_by: [{ column: "promotion_date", direction: "asc" }],
          functions: {
            prev_date: { fn: "lag", column: "promotion_date" },
            promo_seq: { fn: "row_number" },
          },
        },
        {
          id: "gaps",
          op: "derive",
          input: "seq",
          columns: {
            gap_months: {
              expr: {
                kind: "date_diff",
                unit: "month",
                from: col("prev_date"),
                to: col("promotion_date"),
              },
            },
          },
        },
        {
          id: "by_org",
          op: "aggregate",
          input: "gaps",
          group_by: ["org_name"],
          measures: {
            repeat_promotions: {
              op: "count",
              where: { kind: "binary", op: "gte", left: col("promo_seq"), right: lit(2) },
            },
            avg_gap: { op: "avg", column: "gap_months" },
          },
        },
        {
          id: "top",
          op: "sort_limit",
          input: "by_org",
          order_by: [{ column: "avg_gap", direction: "desc" }],
          limit: 1,
        },
      ],
      "top",
    );
    const result = await run(u, VIEWERS.all, { kind: "point", at: "2026-12" });
    const expected = await fx.query(`
      WITH s AS (
        SELECT org_name, row_number() OVER w AS seq,
          date_sub('month', lag(promotion_date) OVER w, promotion_date) AS gap
        FROM ${P.promo} WINDOW w AS (PARTITION BY employee_id ORDER BY promotion_date))
      SELECT org_name, count(*) FILTER (WHERE seq >= 2) AS repeat_promotions, avg(gap) AS avg_gap
      FROM s GROUP BY 1 ORDER BY avg_gap DESC NULLS LAST LIMIT 1`);
    const keys = ["org_name", "repeat_promotions", "avg_gap"];
    assert.deepEqual(pick(plain(result.rows), keys), pick(expected, keys));
  });

  test("a computed column is read from the branch that computes it, not its namesake's", async () => {
    const u = unit(
      "scoped_fold",
      [
        { id: "a", op: "scan", source: "promotions", time: { mode: "all_history" } },
        {
          id: "d1",
          op: "derive",
          input: "a",
          columns: { helper: { expr: lit(1), title: "分支甲标记" } },
        },
        {
          id: "agg1",
          op: "aggregate",
          input: "d1",
          group_by: ["org_name"],
          measures: { n1: { op: "sum", column: "helper" } },
        },
        {
          id: "b",
          op: "scan",
          source: "staff_snapshot",
          time: { mode: "at", point: { kind: "clock" } },
        },
        {
          id: "d2",
          op: "derive",
          input: "b",
          label: "分支乙计算",
          columns: { helper: { expr: col("fte"), title: "分支乙权重" } },
        },
        {
          id: "agg2",
          op: "aggregate",
          input: "d2",
          group_by: ["org_name"],
          measures: { n2: { op: "sum", column: "helper" } },
        },
        {
          id: "j",
          op: "join",
          left: "agg1",
          right: "agg2",
          join_type: "left",
          on: [{ left: "org_name", right: "org_name" }],
          org_attribution: { mode: "left" },
        },
      ],
      "j",
    );
    const result = await run(u, VIEWERS.all, { kind: "point", at: "2026-11" });
    const { figures, rows } = result.reading;
    const words = { labels: resolveLeafLabels(undefined, result.reading) };
    assert.deepEqual(
      Object.values(figures).map((f) => [f.rows, f.of!.t, termText(f.of!, words)]),
      [
        ["a", "field", "分支甲标记"],
        ["b", "column", "分支乙权重"],
      ],
    );
    assert.deepEqual(Object.keys(rows.a!.fields!), ["d1.helper"]);
    assert.equal(rows.b!.fields, undefined);
  });
});
