import assert from "node:assert/strict";
import { test } from "node:test";
import {
  availableChartTypes,
  assignChannels,
  buildStructureTitle,
  evaluatePresentationGuard,
  getPresentationCapabilities,
  isMonthlyYearPivotEligible,
  isVerticalBarChart,
  normalizeChannelPool,
  type Bucket,
  type QueryResult,
  normalizeVisualPreferences,
  presentationIntent,
  stripVisualPreferences,
  validatePresentationIntent,
  validateVisualPreferences,
  type PresentationIntent,
} from "../src/index.ts";

test("author preferences normalize colors, enforce thresholds and stay outside agent intent", () => {
  const view = {
    type: "table" as const,
    columns: ["time"],
    preferences: { table_shading: { palette: "#AbC123", thresholds: { min: 0, mid: 1, max: 2 } } },
  };
  assert.equal(presentationIntent.safeParse(view).success, false);
  assert.deepEqual(stripVisualPreferences(view), { type: "table", columns: ["time"] });
  assert.equal(validateVisualPreferences(view, view.preferences).table_shading?.palette, "#abc123");
  assert.deepEqual(normalizeVisualPreferences({ series: { b: {}, a: { color: "#787ABC" } } }), {
    series: { a: { color: "#787abc" } },
  });
  for (const thresholds of [
    { min: 1, max: 0 },
    { mid: 1, max: 0 },
    { min: 2, mid: 1 },
  ])
    assert.throws(() =>
      normalizeVisualPreferences({ table_shading: { palette: "magma", thresholds } }),
    );
  for (const type of ["table", "pie", "kpi"] as const)
    assert.throws(() => validateVisualPreferences({ type }, { value_labels: "all" }));
  for (const p of [
    { series: { n: { form: "line" } } },
    { value_labels: "main" },
    { table_shading: { palette: "red_blue" } },
  ])
    assert.throws(() => validateVisualPreferences({ type: "line", groupBy: "category" }, p));
});
test("channel assignment and chart choices agree about scales, grouping and additivity", () => {
  const pool = {
    dimensions: ["region"],
    measures: ["share", "change"],
    scales: { share: "percent", change: "percentage_point" },
    additive: { share: false, change: false },
  };
  assert.deepEqual(assignChannels("bar", pool), { x: "region", y: ["share"], y2: ["change"] });
  assert.deepEqual(availableChartTypes(pool), ["table", "line", "bar"]);
  for (const intent of [
    { type: "bar", y: ["share", "change"] },
    { type: "bar", y: ["share"], y2: ["share"] },
    { type: "pie", y: ["share"] },
    { type: "line", y: ["share"], groupBy: "region", y2: ["change"] },
    { type: "line", stack: true },
  ] satisfies PresentationIntent[])
    assert.throws(() => validatePresentationIntent(intent, pool));
  assert.deepEqual(
    validatePresentationIntent({ type: "table", columns: ["time", "metrics"] }, pool, {
      hasTime: false,
    }),
    { type: "table", columns: ["metrics"] },
  );
  for (const columns of [["unknown"], ["metrics", "metrics"], ["region"]])
    assert.throws(() =>
      validatePresentationIntent({ type: "table", columns }, pool, { includeTotals: true }),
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
    hasTime: false,
  });
  assert.deepEqual(normalizeChannelPool(result, "table").dimensions, ["org", "team", "locked"]);
  assert.deepEqual(normalizeChannelPool(result, "bar", ["share"]).additive, {
    n: true,
    share: false,
  });
  assert.equal(
    evaluatePresentationGuard(result, { type: "bar", x: "org", groupBy: "team" }, false)
      .presentation.type,
    "table",
  );
  assert.equal(
    evaluatePresentationGuard(
      { ...result, rows: rows.slice(0, 5) },
      { type: "bar", x: "org", groupBy: "team" },
      false,
    ).presentation.type,
    "bar",
  );

  const dual = resultFor(
    result.metadata.buckets,
    columns.filter((c) => c.key !== "team"),
    rows.map((row, org) => ({ ...row, org })),
  );
  const bar = { type: "bar", x: "org", y: ["n"] } as const;
  const intent: PresentationIntent = { ...bar, y: [...bar.y] };
  assert.equal(isVerticalBarChart(intent, { series: { share: { form: "line" } } }), false);
  assert.equal(isVerticalBarChart(intent, { series: { n: { form: "line" } } }), true);
  const inspector = getPresentationCapabilities(dual, {
    ...intent,
    preferences: { series: { n: { form: "line" } } },
  });
  assert.deepEqual(inspector.candidates.measures, ["n", "share"]);
  assert.equal(inspector.chart?.type, "bar");
  assert.deepEqual(inspector.chart.channels.y, ["n"]);
  assert.equal(inspector.chart.series[0].defaultMark, "bar");
  assert.equal(inspector.chart.series[0].mark, "line");
  assert.match(inspector.chart.stackUnavailableReason ?? "", /不能使用折线系列/);
  const dualAxis = getPresentationCapabilities(dual, { ...intent, y2: ["share"] }).chart;
  assert.equal(dualAxis?.type, "bar");
  assert.deepEqual(
    dualAxis.series.map(({ defaultMark }) => defaultMark),
    ["bar", "line"],
  );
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
