import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assignChannels,
  reconcilePresentation,
  type ChannelPool,
  type Presentation,
  type ChartPreferences,
  buildStructureTitle,
  evaluatePresentationGuard,
  getPresentationCapabilities,
  isMonthlyYearPivotEligible,
  isVerticalBarChart,
  inspectChartForm,
  normalizeChannelPool,
  type Bucket,
  type QueryResult,
  presentation,
  presentationIntent,
  stripVisualPreferences,
  validatePresentationIntent,
  type PresentationIntent,
} from "../src/index.ts";

const metricsAxis = { kind: "metrics" } as const;
const timeAxis = { kind: "time" } as const;
const dimensionAxis = (dimension: string) => ({ kind: "dimension", dimension }) as const;

test("author preferences normalize colors, enforce thresholds and stay outside agent intent", () => {
  const view = {
    type: "table" as const,
    columns: [timeAxis],
    preferences: { table_shading: { palette: "#AbC123", thresholds: { min: 0, mid: 1, max: 2 } } },
  };
  assert.equal(presentationIntent.safeParse(view).success, false);
  assert.deepEqual(stripVisualPreferences(view), { type: "table", columns: [timeAxis] });
  const pool: ChannelPool = { dimensions: [], measures: ["a", "b"], timeShape: "series" };
  const normalized = reconcilePresentation(
    {
      ...view,
      preferences: {
        table_shading: {
          palette: "#AbC123",
          values: false,
          flipped: undefined,
          thresholds: { min: 0, mid: undefined },
        },
      },
    },
    pool,
  );
  assert.deepEqual(normalized, {
    type: "table",
    columns: [timeAxis],
    preferences: {
      table_shading: { palette: "#abc123", values: false, thresholds: { min: 0 } },
    },
  });
  assert.deepEqual(
    reconcilePresentation(
      {
        type: "line",
        preferences: {
          series: { b: { color: undefined }, a: { color: "#787ABC", form: undefined } },
        },
      },
      pool,
    ),
    { type: "line", preferences: { series: { a: { color: "#787abc" } } } },
  );
  for (const thresholds of [
    { min: 1, max: 0 },
    { mid: 1, max: 0 },
    { min: 2, mid: 1 },
  ])
    assert.throws(() =>
      reconcilePresentation(
        { type: "table", preferences: { table_shading: { palette: "magma", thresholds } } },
        pool,
      ),
    );
  const result = resultFor(
    [month("2024-12"), month("2025-01")],
    [
      { key: "category", title: "Category", role: "dimension" },
      { key: "a", title: "A", role: "measure", additive: true },
    ],
    [
      { bucket_idx: 0, category: "x", a: 1 },
      { bucket_idx: 1, category: "y", a: 2 },
    ],
  );
  for (const preferences of [
    { series: { a: { form: "line" } } },
    { value_labels: "main" },
  ] satisfies ChartPreferences[]) {
    const inspection = inspectChartForm(result, { type: "line", groupBy: "category", preferences });
    assert.ok(!inspection.enabled && /系列样式|主系列/.test(inspection.reason));
  }
});
test("presentation schemas admit only the fields each chart type uses", () => {
  for (const view of [
    { type: "line", stack: true },
    { type: "line", orientation: "horizontal" },
    { type: "line", x: "category" },
    { type: "kpi", y2: [] },
    { type: "kpi", preferences: {} },
    { type: "pie", groupBy: "category" },
    { type: "pie", y: ["a", "b"] },
    { type: "pie", preferences: { value_labels: "all" } },
    { type: "table", y: ["a"] },
    { type: "table", preferences: { value_labels: "all" } },
    { type: "bar", columns: [timeAxis] },
    { type: "bar", preferences: { table_shading: { palette: "magma" } } },
    { type: "table", columns: ["time"] },
    { type: "table", columns: [{ kind: "dimension" }] },
    { type: "table", columns: [{ kind: "time", dimension: "region" }] },
  ])
    assert.equal(presentation.safeParse(view).success, false, JSON.stringify(view));
  for (const view of [
    {
      type: "table",
      columns: [timeAxis, dimensionAxis("region"), metricsAxis],
      preferences: { table_shading: { palette: "magma" } },
    },
    { type: "kpi", y: ["a"] },
    { type: "pie", x: "category", y: ["a"] },
    {
      type: "line",
      y: ["a"],
      y2: ["b"],
      groupBy: "category",
      preferences: { value_labels: "all" },
    },
    { type: "bar", x: "category", orientation: "horizontal", stack: true },
  ])
    assert.equal(presentation.safeParse(view).success, true, JSON.stringify(view));
});
test("channel assignment and chart choices agree about scales, grouping and additivity", () => {
  const pool = {
    dimensions: ["region"],
    measures: ["share", "change"],
    scales: { share: "percent", change: "percentage_point" },
    additive: { share: false, change: false },
    timeShape: "series" as const,
  };
  assert.deepEqual(assignChannels("bar", pool), { groupBy: "region", y: ["share"] });
  assert.deepEqual(assignChannels("bar", { ...pool, timeShape: "single" }), {
    x: "region",
    y: ["share"],
    y2: ["change"],
  });
  for (const intent of [
    { type: "bar", y: ["share", "change"] },
    { type: "bar", y: ["share"], y2: ["share"] },
    { type: "pie", y: ["share"] },
    { type: "line", y: ["share"], groupBy: "region", y2: ["change"] },
  ] satisfies PresentationIntent[])
    assert.throws(() => validatePresentationIntent(intent, pool));
  assert.deepEqual(
    validatePresentationIntent(
      { type: "table", columns: [timeAxis, metricsAxis] },
      {
        ...pool,
        timeShape: "single",
      },
    ),
    { type: "table", columns: [metricsAxis] },
  );
  for (const [columns, message] of [
    [[dimensionAxis("unknown")], "表格列轴引用了不存在的维度「unknown」"],
    [[metricsAxis, metricsAxis], "表格列轴不能重复"],
    [[dimensionAxis("region")], "开启总计时业务维度不能留在列轴"],
  ] as const)
    assert.throws(
      () =>
        validatePresentationIntent({ type: "table", columns: [...columns] }, pool, {
          includeTotals: true,
        }),
      { message },
    );
  assert.equal(
    buildStructureTitle({
      columns: [
        { key: "n", title: "人数", role: "measure" },
        { key: "org", title: "组织", role: "dimension" },
      ],
      dimensions: ["org"],
      hasTime: true,
    }),
    "人数 · 按组织 · 月度趋势",
  );
});

const month = (from: string, kind: Bucket["kind"] = "primary"): Bucket => ({
  from,
  to: from,
  kind,
});

function resultFor(
  buckets: Bucket[],
  columns: QueryResult["columns"],
  rows: QueryResult["rows"] = [],
): QueryResult {
  return {
    columns,
    rows,
    summary_rows: [],
    metadata: {
      as_of_month: "2025-12",
      snapshot_fingerprint: "test",
      duration_ms: 0,
      buckets,
      time_context: {},
      org_scope_summary: { kind: "all" },
      observation_scopes: [],
      suppressed_count: 0,
      selection_scope: { anchor_bucket: 0 },
    },
  };
}

test("dimensions named time or metrics stay distinct from the period and metric axes", () => {
  const pool: ChannelPool = {
    dimensions: ["time", "metrics"],
    measures: ["n"],
    timeShape: "series",
  };
  const columns = [dimensionAxis("time"), timeAxis, dimensionAxis("metrics"), metricsAxis];
  assert.deepEqual(validatePresentationIntent({ type: "table", columns }, pool), {
    type: "table",
    columns,
  });
  assert.deepEqual(reconcilePresentation({ type: "table", columns }, pool), {
    type: "table",
    columns,
  });
  assert.deepEqual(
    reconcilePresentation(
      { type: "table", columns },
      { ...pool, timeShape: "single" },
      { includeTotals: true },
    ),
    { type: "table", columns: [metricsAxis] },
  );
});
test("year-and-month pivots require distinct calendar months without observation occurrences", () => {
  const buckets = [month("2024-12"), month("2025-12")];
  assert.ok(isMonthlyYearPivotEligible(buckets));
  assert.equal(isMonthlyYearPivotEligible(buckets.slice(0, 1)), false);
  assert.equal(isMonthlyYearPivotEligible([month("2025-01"), month("2025-02")]), false);
  assert.equal(isMonthlyYearPivotEligible([...buckets, month("2025-12", "comparison")]), false);
  assert.equal(
    isMonthlyYearPivotEligible([...buckets, { ...month("2025-01"), to: "2025-03" }]),
    false,
  );
  assert.equal(
    isMonthlyYearPivotEligible([
      {
        ...buckets[0],
        observation: {
          status: "observed",
          occurrence: { id: "wave", title: "Wave", date: "2024-12-01" },
        },
      },
      buckets[1],
    ]),
    false,
  );

  const trend = ["2024", "2025"].flatMap((year) =>
    Array.from({ length: 12 }, (_, i) => month(`${year}-${String(i + 1).padStart(2, "0")}`)),
  );
  const result = resultFor(
    trend,
    Array.from({ length: 10 }, (_, i) => ({
      key: `m${i}`,
      title: "Metric",
      role: "measure",
    })),
  );
  assert.equal(
    evaluatePresentationGuard(result, { type: "table" }, false).presentation_fallback,
    undefined,
  );
  result.metadata.buckets = [...trend, month("2025-12", "comparison")];
  result.metadata.comparison_pairs = [
    { primary_bucket: 23, comparison_bucket: 24, label: "Custom" },
  ];
  assert.deepEqual(evaluatePresentationGuard(result, { type: "table" }, false).presentation, {
    type: "table",
    columns: [],
  });
});

test("channel normalization and chart guards respect active channels and their limits", () => {
  const columns: QueryResult["columns"] = [
    { key: "org", title: "Org", role: "dimension" },
    { key: "org_name", title: "Name", role: "dimension", label_for: "org" },
    { key: "team", title: "Team", role: "dimension" },
    { key: "locked", title: "Locked", role: "dimension", locked_single_value: true },
    {
      key: "n",
      title: "Count",
      role: "measure",
      format: "integer",
      provenance: { kind: "metric", metric: "n" },
    },
    {
      key: "share",
      title: "Share",
      role: "measure",
      format: "percent",
      provenance: { kind: "percent_of_total", metric: "n" },
    },
  ];
  const rows = Array.from({ length: 6 }, (_, team) => ({
    org: team % 2,
    team,
    n: team,
    share: team / 10,
  }));
  const result = resultFor([month("2025-12")], columns, rows);
  assert.deepEqual(normalizeChannelPool(result, "bar"), {
    dimensions: ["org", "team"],
    measures: ["n"],
    scales: { n: "integer" },
    additive: { n: true },
    timeShape: "single",
  });
  assert.deepEqual(normalizeChannelPool(result, "table").dimensions, ["org", "team", "locked"]);
  assert.deepEqual(normalizeChannelPool(result, "bar", ["share"]).additive, {
    n: true,
    share: false,
  });
  assert.equal(
    evaluatePresentationGuard(result, { type: "bar", x: "org", groupBy: "team" }, false)
      .presentation.type,
    "bar",
  );
  const overcrowdedRows = Array.from({ length: 61 }, (_, team) => ({
    org: team % 2,
    team,
    n: team,
    share: team / 100,
  }));
  assert.equal(
    evaluatePresentationGuard(
      { ...result, rows: overcrowdedRows },
      { type: "bar", x: "org", groupBy: "team" },
      false,
    ).presentation.type,
    "table",
  );

  const dual = resultFor(
    result.metadata.buckets,
    columns.filter((c) => c.key !== "team"),
    rows.map((row, org) => ({ ...row, org })),
  );
  const intent: Extract<PresentationIntent, { type: "bar" }> = { type: "bar", x: "org", y: ["n"] };
  assert.equal(isVerticalBarChart(intent, { series: { share: { form: "line" } } }), false);
  assert.equal(isVerticalBarChart(intent, { series: { n: { form: "line" } } }), true);
  const inspector = getPresentationCapabilities(dual, {
    ...intent,
    preferences: { series: { n: { form: "line" } } },
  });
  assert.deepEqual(inspector.candidates.measures, ["n", "share"]);
  assert.equal(inspector.chart?.type, "bar");
  assert.deepEqual(inspector.chart.channels.y, ["n"]);
  assert.equal(inspector.chart.series[0].mark, "line");
  assert.match(inspector.chart.stackUnavailableReason ?? "", /不能使用折线系列/);
  for (const [key, expected] of [
    ["share", { enabled: true }],
    ["missing", { enabled: false, reason: "系列样式引用了不存在的指标" }],
  ] as const)
    assert.deepEqual(
      inspectChartForm(dual, { ...intent, preferences: { series: { [key]: { form: "line" } } } }),
      expected,
    );
  const dualAxis = getPresentationCapabilities(dual, { ...intent, y2: ["share"] }).chart;
  assert.equal(dualAxis?.type, "bar");
  assert.deepEqual(
    dualAxis.series.map(({ mark }) => mark),
    ["bar", "bar"],
  );
  assert.equal(dualAxis.orientationLockedReason, "使用双轴或折线系列时仅支持纵向柱状图");
  assert.equal(inspector.chart.orientationLockedReason, dualAxis.orientationLockedReason);
  for (const config of [
    { y2: ["share"] },
    { preferences: { series: { n: { form: "line" as const } } } },
  ]) {
    const view = { ...intent, ...config, orientation: "horizontal" as const };
    assert.deepEqual(inspectChartForm(dual, view), {
      enabled: false,
      reason: dualAxis.orientationLockedReason,
    });
    assert.equal(
      evaluatePresentationGuard(dual, view, false).presentation_fallback?.reason,
      `${dualAxis.orientationLockedReason}，当前以表格展示。`,
    );
    assert.equal(inspectChartForm(dual, { ...view, orientation: "vertical" }).enabled, true);
  }
  assert.match(dualAxis.stackUnavailableReason ?? "", /第二数值轴/);
  assert.equal(
    evaluatePresentationGuard(dual, { ...intent, y2: ["share"] }, false).presentation.type,
    "bar",
  );
  assert.equal(
    evaluatePresentationGuard(dual, { ...intent, y2: ["share"], stack: true }, false).presentation
      .type,
    "table",
  );
});

test("reconciliation keeps only selected channels and compatible style across query shapes", () => {
  const pool: ChannelPool = {
    measures: ["n", "m", "rate"],
    dimensions: ["org"],
    additive: { n: true, m: true, rate: false },
    scales: { n: "integer", m: "decimal", rate: "percent" },
    timeShape: "single",
  };
  const viewWithMissingMeasure: Presentation = {
    type: "bar",
    x: "org",
    y: ["removed", "n", "n"],
    stack: true,
    preferences: { value_labels: "main" },
  };
  for (const timeShape of ["single", "single_compare", "series"] as const) {
    const target = { ...pool, timeShape };
    const next = reconcilePresentation(viewWithMissingMeasure, target);
    assert.deepEqual(next, {
      type: "bar",
      y: ["n"],
      ...(timeShape !== "single_compare" && { stack: true }),
      preferences: { value_labels: timeShape === "series" ? "all" : "main" },
    });
    assert.deepEqual(reconcilePresentation(next, target), next);
    assert.equal(
      assignChannels("bar", target, next)?.[timeShape === "series" ? "groupBy" : "x"],
      "org",
    );
  }
  for (const view of [
    { type: "bar", y: ["rate"], stack: true },
    { type: "bar", y: ["n"], y2: ["m"], stack: true, orientation: "horizontal" },
    {
      type: "bar",
      y: ["m"],
      stack: true,
      orientation: "horizontal",
      preferences: { series: { m: { form: "line" } } },
    },
  ] satisfies Presentation[]) {
    const next = reconcilePresentation(view, pool);
    assert.equal(next.type, "bar");
    assert.ok(!Object.hasOwn(next, "stack") && !Object.hasOwn(next, "orientation"));
  }
  assert.deepEqual(
    reconcilePresentation(
      {
        type: "bar",
        y: ["missing"],
        y2: ["m", "m"],
        preferences: { series: { missing: { form: "bar" }, m: { color: undefined } } },
      },
      pool,
    ),
    { type: "bar", y: ["m"] },
  );
  assert.deepEqual(
    reconcilePresentation(
      {
        type: "table",
        columns: [
          dimensionAxis("unknown"),
          dimensionAxis("org"),
          timeAxis,
          metricsAxis,
          metricsAxis,
        ],
        preferences: { table_shading: { palette: "magma" } },
      },
      pool,
      { includeTotals: true },
    ),
    {
      type: "table",
      columns: [metricsAxis],
      preferences: { table_shading: { palette: "magma" } },
    },
  );
  assert.deepEqual(reconcilePresentation({ type: "pie", y: ["rate", "n"] }, pool), {
    type: "pie",
    y: ["n"],
  });
  assert.deepEqual(reconcilePresentation({ type: "pie", y: ["rate"] }, pool), { type: "pie" });
  assert.deepEqual(
    reconcilePresentation(
      { type: "bar", x: "unknown", groupBy: "org", y: ["n"], y2: ["m"] },
      { ...pool, dimensions: ["org", "team"] },
    ),
    { type: "bar", groupBy: "org", y: ["n"] },
  );
});
