import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import {
  checkArtifactDrift,
  classifyTimeExpr,
  evalTimeExpr,
  executeUnit,
  KernelError,
  parseClockShorthand,
  resolveClock,
  resolveClockPin,
  shiftComparisonClock,
  UnitRegistry,
  type AnalysisUnit,
  type ClockSpec,
  type ExecutionResult,
  type SavedArtifactSpec,
  type TimeExpr,
  type ViewerContext,
} from "../src/index.ts";
import {
  buildFixture,
  clock,
  col,
  endOfYear,
  lit,
  plain,
  pq,
  retention18mUnit,
  shift,
  startOfYear,
  unit,
  VIEWERS,
  yearEndFulfillmentUnit,
  ytdTurnoverUnit,
} from "./fixture.ts";

const fx = await buildFixture();
after(() => fx.cleanup());

async function run(
  u: AnalysisUnit,
  clockSpec: ClockSpec,
  viewer: ViewerContext = VIEWERS.all,
): Promise<ExecutionResult> {
  const r = await executeUnit({
    instance: fx.instance,
    unit: u,
    catalog: fx.catalog,
    registry: new UnitRegistry(),
    viewer,
    clock: clockSpec,
    manifest: fx.manifest,
  });
  if (!r.ok) assert.fail(JSON.stringify(r.diagnostics, null, 2));
  return r.result;
}

describe("TimeExpr calculus", () => {
  const at = (expr: TimeExpr, date: string) => evalTimeExpr(expr, { clock: date, params: {} });

  test("classifies clock-relative, event-relative, absolute and parameterized time", () => {
    assert.equal(classifyTimeExpr(endOfYear(shift(clock, -1, "year"))), "clock_rel");
    assert.equal(
      classifyTimeExpr({
        kind: "shift_event",
        of: { kind: "event_col", column: "promotion_date" },
        amount: 18,
        unit: "month",
      }),
      "event_rel",
    );
    assert.equal(classifyTimeExpr(startOfYear({ kind: "literal_year", value: 2025 })), "absolute");
    assert.equal(classifyTimeExpr({ kind: "param_ref", param: "as_of" }), "param");
  });

  test("projects the clock with calendar-correct month clamping", () => {
    assert.equal(at(endOfYear(clock), "2026-03-31"), "2026-12-31");
    assert.equal(at(startOfYear(shift(clock, -1, "year")), "2026-03-31"), "2025-01-01");
    assert.equal(at(shift(clock, -1, "month"), "2026-03-31"), "2026-02-28");
    assert.equal(at(shift(clock, 1, "year"), "2024-02-29"), "2025-02-28");
    assert.equal(at({ kind: "literal_month", value: "2025-06" }, "2026-01-31"), "2025-06-30");
  });

  test("JS evaluation agrees with compiled DuckDB SQL at every clock point", async () => {
    const exprs: Record<string, TimeExpr> = {
      soy_prev: startOfYear(shift(clock, -1, "year")),
      eoy: endOfYear(clock),
      back_month: shift(clock, -1, "month"),
      end_month: { kind: "end_of_month", of: shift(clock, -40, "day") },
      start_month: { kind: "start_of_month", of: shift(clock, 18, "month") },
    };
    const u = unit(
      "probe_time",
      [
        { id: "plan", op: "scan", source: "headcount_plan", time: { mode: "at", point: clock } },
        {
          id: "one",
          op: "aggregate",
          input: "plan",
          group_by: [],
          measures: { n: { op: "count" } },
        },
        {
          id: "times",
          op: "derive",
          input: "one",
          columns: Object.fromEntries(
            Object.entries(exprs).map(([k, t]) => [k, { expr: { kind: "time_eval", time: t } }]),
          ),
        },
      ],
      "times",
    );
    const spec: ClockSpec = {
      kind: "series",
      points: ["2025-02", "2025-12", "2026-03", "2026-08-15"],
    };
    const result = await run(u, spec);
    const points = resolveClock(spec, undefined);
    assert.equal(result.rows.length, points.length);
    for (const [i, row] of plain(result.rows).entries())
      for (const [k, t] of Object.entries(exprs))
        assert.equal(row[k], at(t, points[i]!.date), `${k} @ ${points[i]!.label}`);
  });
});

describe("ClockSpec resolution", () => {
  test("resolves points, series, ranges and latest", () => {
    assert.deepEqual(resolveClock({ kind: "point", at: "2026-02" }, undefined), [
      { date: "2026-02-28", label: "2026-02" },
    ]);
    assert.equal(
      resolveClock({ kind: "range", from: "2026-01", to: "2026-12", grain: "month" }, undefined)
        .length,
      12,
    );
    assert.deepEqual(
      resolveClock(
        { kind: "range", from: "2025-02", to: "2026-03", grain: "quarter" },
        undefined,
      ).map((p) => p.label),
      ["2025-Q1", "2025-Q2", "2025-Q3", "2025-Q4", "2026-Q1"],
    );
    assert.deepEqual(
      resolveClock({ kind: "range", from: "2024-05", to: "2026-12", grain: "year" }, undefined).map(
        (p) => p.date,
      ),
      ["2024-12-31", "2025-12-31", "2026-12-31"],
    );
    assert.deepEqual(resolveClock({ kind: "latest" }, "2026-11"), [
      { date: "2026-11-30", label: "2026-11" },
    ]);
    assert.throws(() => resolveClock({ kind: "latest" }, undefined), KernelError);
    assert.throws(
      () => resolveClock({ kind: "series", points: ["2026-01", "2026-01"] }, undefined),
      KernelError,
    );
    assert.throws(
      () => resolveClock({ kind: "series", points: ["2026-03", "2026-03-31"] }, undefined),
      KernelError,
    );
  });

  test("latest resolves against the primary anchor watermark", async () => {
    const u = unit(
      "latest_hc",
      [
        { id: "hc", op: "scan", source: "staff_snapshot", time: { mode: "at", point: clock } },
        {
          id: "n",
          op: "aggregate",
          input: "hc",
          group_by: [],
          measures: { n: { op: "count_distinct", column: "employee_id" } },
        },
      ],
      "n",
    );
    const result = await run(u, { kind: "latest" });
    assert.deepEqual(result.meta.clock_points, ["2026-12"]);
    assert.deepEqual(result.meta.effective_watermarks, { staff_snapshot: "2026-12" });
  });
});

describe("vectorized evaluation", () => {
  test("year-end plan binds one December row per org at every clock point", async () => {
    const result = await run(yearEndFulfillmentUnit(), {
      kind: "range",
      from: "2026-01",
      to: "2026-12",
      grain: "month",
    });
    const rows = plain(result.rows);
    assert.equal(rows.length, 24);
    const labels = [...new Set(rows.map((r) => r.__clock_label))];
    assert.equal(labels.length, 12);
    for (const org of ["Org A", "Org B"]) {
      const plans = new Set(rows.filter((r) => r.org_name === org).map((r) => r.planned_dec));
      assert.equal(plans.size, 1, `${org} plan must be the single December value`);
    }
    assert.ok(result.narrative.steps[0]!.includes("共 12 个时点"));
  });

  test("latest_on_or_before tracks irregular survey waves per clock point", async () => {
    const u = unit(
      "waves",
      [
        {
          id: "a",
          op: "survey_summarize",
          source: "enps_survey",
          time: { mode: "latest_on_or_before", point: clock },
          group_by: ["wave_date"],
          measures: { n: { op: "count" } },
        },
      ],
      "a",
    );
    const result = await run(u, { kind: "series", points: ["2026-02", "2026-04", "2026-10"] });
    assert.deepEqual(
      plain(result.rows).map((r) => [r.__clock_label, r.wave_date]),
      [
        ["2026-02", "2025-09-15"],
        ["2026-04", "2026-03-20"],
        ["2026-10", "2026-09-18"],
      ],
    );
    const counts = await fx.query(
      `SELECT wave_date::VARCHAR AS w, count(*)::INTEGER AS n FROM ${pq(fx.paths.enps_survey)} GROUP BY 1 ORDER BY 1`,
    );
    assert.deepEqual(
      plain(result.rows).map((r) => r.n),
      counts.map((c) => c.n),
    );
  });

  test("latest_on_or_before respects source default_predicate", async () => {
    const u = unit(
      "latest_regular",
      [
        {
          id: "s",
          op: "scan",
          source: "staff_snapshot",
          time: { mode: "latest_on_or_before", point: clock },
        },
        {
          id: "a",
          op: "aggregate",
          input: "s",
          group_by: ["snapshot_month"],
          measures: { n: { op: "count_distinct", column: "employee_id" } },
        },
      ],
      "a",
    );
    const result = await run(u, { kind: "point", at: "2026-11" });
    assert.equal(plain(result.rows)[0]?.snapshot_month, "2026-11-01");
    assert.ok(
      result.sql.includes("WHERE CAST(date_trunc('month', s2.\"snapshot_month\") AS DATE) <="),
    );
    assert.ok(result.sql.includes('s2."employee_type" ='));
  });
});

describe("HorizonGuard right-censoring", () => {
  const cutoffSql = (cutoff: string) => `
    WITH cohort AS (
      SELECT employee_id, promotion_date FROM ${pq(fx.paths.promotions)}
      WHERE promotion_date BETWEEN DATE '2025-01-01' AND DATE '2025-12-31' AND starts_with(dept_path, '/1/10/')
      QUALIFY row_number() OVER (PARTITION BY employee_id ORDER BY promotion_date DESC) = 1)
    SELECT count(*) FILTER (WHERE CAST(promotion_date + INTERVAL 18 MONTH AS DATE) > DATE '${cutoff}')::INTEGER AS immature,
      count(*)::INTEGER AS total FROM cohort`;

  test("excludes immature rows against LEAST(clock, survival watermark) and reports counts", async () => {
    const result = await run(retention18mUnit(), { kind: "point", at: "2026-12" }, VIEWERS.deptA);
    const [ref] = await fx.query(cutoffSql("2026-11-30"));
    assert.deepEqual(result.meta.censored_counts, [
      {
        node_id: "joined",
        clock_label: "2026-12",
        count: ref!.immature,
        amount: 18,
        unit: "month",
      },
    ]);
    assert.equal(plain(result.rows)[0]!.cohort, Number(ref!.total) - Number(ref!.immature));
  });

  test("flag_immature keeps rows and exposes the maturity flag", async () => {
    const u = retention18mUnit();
    u.nodes = u.nodes.map((n) =>
      n.op === "attach_survival"
        ? {
            ...n,
            horizon_guard: {
              ...n.horizon_guard!,
              policy: "flag_immature",
              flag_column: "is_mature",
            },
          }
        : n,
    );
    u.nodes = u.nodes.map((n) =>
      n.id === "agg"
        ? {
            id: "agg",
            op: "aggregate",
            input: "joined",
            group_by: ["is_mature"],
            measures: { n: { op: "count" } },
          }
        : n,
    );
    const result = await run(u, { kind: "point", at: "2026-12" }, VIEWERS.deptA);
    const [ref] = await fx.query(cutoffSql("2026-11-30"));
    const byFlag = Object.fromEntries(plain(result.rows).map((r) => [String(r.is_mature), r.n]));
    assert.deepEqual(byFlag, {
      false: ref!.immature,
      true: Number(ref!.total) - Number(ref!.immature),
    });
    assert.deepEqual(result.meta.censored_counts, []);
  });

  test("censoring is evaluated per clock point when vectorized", async () => {
    const result = await run(
      retention18mUnit(),
      { kind: "series", points: ["2026-06", "2026-12"] },
      VIEWERS.deptA,
    );
    const [june] = await fx.query(cutoffSql("2026-06-30"));
    const [dec] = await fx.query(cutoffSql("2026-11-30"));
    assert.deepEqual(
      result.meta.censored_counts.map((c) => [c.clock_label, c.count]),
      [
        ["2026-06", june!.immature],
        ["2026-12", dec!.immature],
      ],
    );
  });
});

describe("three independent pins and drift", () => {
  const registry = new UnitRegistry();
  registry.register(ytdTurnoverUnit("1"));
  registry.register(ytdTurnoverUnit("2", ["voluntary", "mutual"]));
  const artifact = (over: Partial<SavedArtifactSpec>): SavedArtifactSpec => ({
    id: "board_tile",
    title: "看板卡片",
    logic_pin: { mode: "follow", unit_id: "ytd_voluntary_turnover_rate" },
    vintage_pin: { mode: "latest" },
    clock_pin: { mode: "relative", spec: { kind: "latest" } },
    params: {},
    ...over,
  });

  test("logic drift is reported with a structural diff, independent of vintage", () => {
    const report = checkArtifactDrift(
      artifact({
        logic_pin: { mode: "pinned", unit_id: "ytd_voluntary_turnover_rate", version: "1" },
      }),
      registry,
      fx.manifest,
    );
    assert.equal(report.logic.status, "drifted");
    assert.equal(report.vintage.status, "following");
    assert.ok(report.logic.status === "drifted");
    if (report.logic.status !== "drifted") return;
    assert.deepEqual(
      report.logic.diff.entries.map((e) => [e.change, e.category, e.node_id]),
      [["modified", "filter", "voluntary"]],
    );
    assert.ok(report.logic.diff.summary.includes("仅变更 1 处"));
  });

  test("vintage drift is reported independently of logic", () => {
    const report = checkArtifactDrift(
      artifact({ vintage_pin: { mode: "pinned", vintage: "20261101T000000Z" } }),
      registry,
      fx.manifest,
    );
    assert.equal(report.logic.status, "following");
    assert.equal(report.logic.resolved_version, "2");
    assert.deepEqual(report.vintage, {
      status: "drifted",
      resolved_vintage: "20261101T000000Z",
      current_vintage: fx.manifest.vintage,
    });
    const current = checkArtifactDrift(
      artifact({
        logic_pin: { mode: "pinned", unit_id: "ytd_voluntary_turnover_rate", version: "2" },
        vintage_pin: { mode: "pinned", vintage: fx.manifest.vintage },
      }),
      registry,
      fx.manifest,
    );
    assert.equal(current.logic.status, "current");
    assert.equal(current.vintage.status, "current");
  });

  test("clock pins move with the publication without counting as drift", () => {
    const trailing = checkArtifactDrift(
      artifact({
        clock_pin: { mode: "relative", spec: { kind: "trailing", count: 3, unit: "month" } },
      }),
      registry,
      fx.manifest,
    );
    assert.deepEqual(trailing.clock, {
      mode: "relative",
      resolved: { kind: "series", points: ["2026-10", "2026-11", "2026-12"] },
    });
    assert.equal(trailing.logic.status, "following");
    assert.equal(trailing.vintage.status, "following");
    const fixed: ClockSpec = { kind: "point", at: "2025-12" };
    assert.deepEqual(resolveClockPin({ mode: "fixed", spec: fixed }, "2026-12"), fixed);
    assert.deepEqual(
      resolveClockPin(
        { mode: "relative", spec: { kind: "trailing", count: 2, unit: "year" } },
        "2026-12",
      ),
      {
        kind: "series",
        points: ["2025-12", "2026-12"],
      },
    );
  });
});

describe("parameterized time", () => {
  test("param_ref time binds through typed parameters", async () => {
    const u = unit(
      "promos_in_year",
      [
        {
          id: "p",
          op: "scan",
          source: "promotions",
          time: {
            mode: "during",
            from: startOfYear({ kind: "param_ref", param: "y" }),
            to: endOfYear({ kind: "param_ref", param: "y" }),
          },
        },
        {
          id: "f",
          op: "filter",
          input: "p",
          predicate: { kind: "binary", op: "neq", left: col("to_level"), right: lit("P99") },
        },
        { id: "a", op: "aggregate", input: "f", group_by: [], measures: { n: { op: "count" } } },
      ],
      "a",
      { params: [{ name: "y", type: "year", title: "年份", default: 2024 }] },
    );
    const result = await run(u, { kind: "point", at: "2026-12" });
    const [ref] = await fx.query(
      `SELECT count(*)::INTEGER AS n FROM ${pq(fx.paths.promotions)} WHERE year(promotion_date) = 2024`,
    );
    assert.equal(plain(result.rows)[0]!.n, ref!.n);
  });

  test("during with literal_month or literal_year spans start of first period through end of last period", async () => {
    const offersByMonth = unit(
      "offers_q1_literal_month",
      [
        {
          id: "o",
          op: "scan",
          source: "offers",
          time: {
            mode: "during",
            from: { kind: "literal_month", value: "2026-01" },
            to: { kind: "literal_month", value: "2026-03" },
          },
        },
        { id: "a", op: "aggregate", input: "o", group_by: [], measures: { n: { op: "count" } } },
      ],
      "a",
    );
    const res1 = await run(offersByMonth, { kind: "point", at: "2026-03" });
    const [ref1] = await fx.query(
      `SELECT count(*)::INTEGER AS n FROM ${pq(fx.paths.offers)} WHERE approval_date BETWEEN DATE '2026-01-01' AND DATE '2026-03-31'`,
    );
    assert.equal(plain(res1.rows)[0]!.n, ref1!.n);

    const promosByYear = unit(
      "promos_2025_literal_year",
      [
        {
          id: "p",
          op: "scan",
          source: "promotions",
          time: {
            mode: "during",
            from: { kind: "literal_year", value: 2025 },
            to: { kind: "literal_year", value: 2025 },
          },
        },
        { id: "a", op: "aggregate", input: "p", group_by: [], measures: { n: { op: "count" } } },
      ],
      "a",
    );
    const res2 = await run(promosByYear, { kind: "point", at: "2026-12" });
    const [ref2] = await fx.query(
      `SELECT count(*)::INTEGER AS n FROM ${pq(fx.paths.promotions)} WHERE promotion_date BETWEEN DATE '2025-01-01' AND DATE '2025-12-31'`,
    );
    assert.equal(plain(res2.rows)[0]!.n, ref2!.n);
  });

  test("weekly clock ranges step by 7 calendar days and reject coarse month bounds", () => {
    const pts = resolveClock(
      { kind: "range", from: "2026-10-04", to: "2026-10-25", grain: "week" },
      undefined,
    );
    assert.deepEqual(
      pts.map((p) => p.date),
      ["2026-10-04", "2026-10-11", "2026-10-18", "2026-10-25"],
    );
    assert.deepEqual(
      pts.map((p) => p.label),
      ["2026-10-04", "2026-10-11", "2026-10-18", "2026-10-25"],
    );
    assert.throws(
      () =>
        resolveClock({ kind: "range", from: "2026-10", to: "2026-11", grain: "week" }, undefined),
      (err: unknown) => err instanceof KernelError && err.diagnostics[0]?.code === "CLOCK_INVALID",
    );
    assert.throws(
      () =>
        resolveClock(
          { kind: "range", from: "2026-10-25", to: "2026-10-04", grain: "week" },
          undefined,
        ),
      (err: unknown) => err instanceof KernelError && err.diagnostics[0]?.code === "CLOCK_INVALID",
    );
  });
});

describe("clock shorthand and comparisons", () => {
  const invalid = (err: unknown) =>
    err instanceof KernelError && err.diagnostics[0]?.code === "CLOCK_INVALID";

  test("normalizes points, series, month ranges and full clocks without resolving watermarks", () => {
    const points = ["2024-02-29", "2025-01"];
    for (const [raw, clock] of [
      ["latest", { kind: "latest" }],
      ...points.map((at) => [at, { kind: "point", at }]),
      [points, { kind: "series", points }],
      ["2024-12..2025-02", { kind: "range", from: "2024-12", to: "2025-02", grain: "month" }],
    ]) {
      assert.deepEqual(parseClockShorthand(raw), { kind: "clock", clock });
      assert.deepEqual(parseClockShorthand(clock), { kind: "clock", clock });
    }
    for (const grain of ["week", "quarter", "year"]) {
      const clock = { kind: "range", from: "2024-01-01", to: "2025-12-31", grain };
      assert.deepEqual(parseClockShorthand(clock), { kind: "clock", clock });
    }
    for (const [unit, max] of [
      ["month", 60],
      ["year", 10],
    ] as const) {
      assert.deepEqual(parseClockShorthand(`last_1_${unit}`), {
        kind: "trailing",
        count: 1,
        unit,
      });
      for (const count of [1, max])
        assert.deepEqual(parseClockShorthand(`last_${count}_${unit}s`), {
          kind: "trailing",
          count,
          unit,
        });
    }
  });

  test("invalid calendar values, ranges, counts and object shapes fail with CLOCK_INVALID", () => {
    for (const raw of [
      null,
      2025,
      "",
      "2025-Q5",
      "2024-00",
      "2024-13",
      "2025-02-29",
      "2024-04-31",
      "2025-01..2024-12",
      "2025-01..2025-13",
      "2025-01-01..2025-02-01",
      "last_0_months",
      "last_61_months",
      "last_0_years",
      "last_11_years",
      "last_1.5_years",
      [],
      ["2025-01", "latest"],
      ["2025-02-29"],
      { kind: "latest", at: "2025-01" },
      { kind: "point", at: "2025-02-29" },
    ])
      assert.throws(() => parseClockShorthand(raw), invalid, JSON.stringify(raw));
  });

  test("shifts month and day labels in order, clamping leap years and short months", () => {
    assert.deepEqual(shiftComparisonClock(["2025-01"], "mom"), { kind: "point", at: "2024-12" });
    assert.deepEqual(shiftComparisonClock(["2024-02-29"], "yoy"), {
      kind: "point",
      at: "2023-02-28",
    });
    assert.deepEqual(shiftComparisonClock(["2025-01-31", "2024-03-31", "2025-03"], "mom"), {
      kind: "series",
      points: ["2024-12-31", "2024-02-29", "2025-02"],
    });
    assert.deepEqual(shiftComparisonClock(["2025-01", "2025-04"], "yoy"), {
      kind: "series",
      points: ["2024-01", "2024-04"],
    });
    assert.deepEqual(shiftComparisonClock(["2024-Q1", "2024-Q2"], "mom"), {
      kind: "series",
      points: ["2023-Q4", "2024-Q1"],
    });
    assert.deepEqual(shiftComparisonClock(["2025-Q3", "2025"], "yoy"), {
      kind: "series",
      points: ["2024-Q3", "2024"],
    });
    assert.deepEqual(resolveClock(shiftComparisonClock(["2025-Q1", "2025"], "yoy"), undefined), [
      { label: "2024-Q1", date: "2024-03-31" },
      { label: "2024", date: "2024-12-31" },
    ]);
    assert.throws(() => shiftComparisonClock(["2024"], "mom"), /CLOCK_INVALID.*yoy/);
    for (const points of [[], ["2024-Q0"], ["2025-01", "2025-02-29"], ["2024-13"]])
      assert.throws(() => shiftComparisonClock(points, "mom"), invalid);
  });
});
