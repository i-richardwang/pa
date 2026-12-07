import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  getPresentationCapabilities,
  inspectChartForm,
  normalizeChannelPool,
  validatePresentationIntent,
  evaluatePresentationGuard,
  isVerticalBarChart,
  PRESENTATION_LIMITS,
  type ColumnMetadata,
  type Presentation,
  type QueryResult,
} from "@pa/semantic";
import { formatValue } from "../src/compiler/format.ts";
import { compileView, resolveDrilldownTarget, toDrillCell } from "../src/compiler/index.ts";
import { readoutModel } from "../src/compiler/readout.ts";

const headcountCol: ColumnMetadata = {
  key: "headcount",
  metric: "active_headcount",
  title: "在职人数",
  role: "measure",
  format: "integer",
  additive: true,
  drilldown_available: true,
  provenance: { kind: "metric", metric: "active_headcount" },
};

const attritionRateCol: ColumnMetadata = {
  key: "attrition_rate",
  metric: "attrition_rate",
  title: "离职率",
  role: "measure",
  format: "percent",
  decimals: 1,
  additive: false,
  drilldown_available: false,
  provenance: { kind: "metric", metric: "attrition_rate" },
};

const deltaPpCol: ColumnMetadata = {
  key: "rate_delta",
  metric: "rate_delta",
  title: "同比变化",
  role: "measure",
  format: "percentage_point",
  decimals: 1,
  additive: false,
  drilldown_available: false,
};

function makeResult(overrides: Partial<QueryResult> = {}): QueryResult {
  return {
    columns: overrides.columns ?? [
      { key: "bucket_idx", title: "期间", role: "time" },
      { key: "dept", title: "部门", role: "dimension" },
      { key: "dept_name", label_for: "dept", title: "部门名称", role: "dimension" },
      headcountCol,
      attritionRateCol,
    ],
    rows: overrides.rows ?? [
      { bucket_idx: 0, dept: 1, dept_name: "研发部", headcount: 120, attrition_rate: 0.045 },
      { bucket_idx: 0, dept: 2, dept_name: "市场部", headcount: 60, attrition_rate: 0.082 },
    ],
    summary_rows: overrides.summary_rows ?? [],
    metadata: {
      as_of_month: "2026-05",
      time_context: {},
      observation_scopes: ["在职含试用期"],
      org_scope_summary: { kind: "all" },
      suppressed_count: 0,
      selection_scope: { anchor_bucket: 0 },
      duration_ms: 8,
      snapshot_fingerprint: "snap_01",
      buckets: [{ from: "2026-05", to: "2026-05", kind: "primary" }],
      ...overrides.metadata,
    },
    ...(overrides.structure_title ? { structure_title: overrides.structure_title } : {}),
    ...(overrides.totals ? { totals: overrides.totals } : {}),
    ...(overrides.comparison_deltas ? { comparison_deltas: overrides.comparison_deltas } : {}),
  };
}

describe("数值格式化与下钻坐标", () => {
  test("formatValue 正确处理舍入、负零、百分比、百分点、货币与空值", () => {
    assert.equal(formatValue(-1.25, { ...headcountCol, format: "decimal", decimals: 1 }), "-1.3");
    assert.equal(formatValue(-0.004, { ...headcountCol, format: "decimal", decimals: 2 }), "0.00");
    assert.equal(formatValue(0.1245, { ...attritionRateCol, decimals: 1 }), "12.5%");
    assert.equal(formatValue(0.025, deltaPpCol), "2.5 pp");
    assert.equal(
      formatValue(1250, { ...headcountCol, format: "currency", decimals: 2 }),
      "¥1,250.00",
    );
    assert.equal(formatValue(null, headcountCol), "—");
    assert.equal(formatValue(0.145, { ...attritionRateCol, decimals: 0 }), "15%");
    assert.equal(formatValue(1250.5, { ...headcountCol, decimals: 2 }), "1,251");
  });

  test("resolveDrilldownTarget 与 toDrillCell 保留精确坐标并拒绝不可下钻列和空单元格", () => {
    const result = makeResult();
    const target = resolveDrilldownTarget(result, 0, "headcount");
    assert.deepEqual(target, {
      rowIndex: 0,
      columnKey: "headcount",
      metric: "active_headcount",
      dimensions: { dept: 1 },
      period: { from: "2026-05", to: "2026-05" },
      bucketIdx: 0,
    });
    assert.deepEqual(toDrillCell(target!), {
      column: "headcount",
      metric: "active_headcount",
      cell_coordinates: { dept: 1 },
      bucket_idx: 0,
    });
    assert.equal(resolveDrilldownTarget(result, 0, "attrition_rate"), null);
    assert.equal(
      resolveDrilldownTarget(
        makeResult({ rows: [{ ...result.rows[0], headcount: null }] }),
        0,
        "headcount",
      ),
      null,
    );
  });
});

describe("五种图型编译与语义可读性守护", () => {
  test("pie：可加总指标通过 label_for 解析名称并生成 records；非加总/超上限/负数均回退表格", () => {
    const result = makeResult({
      columns: [
        { key: "bucket_idx", title: "期间", role: "time" },
        { key: "dept", title: "部门", role: "dimension" },
        { key: "dept_name", label_for: "dept", title: "部门名称", role: "dimension" },
        headcountCol,
        attritionRateCol,
      ],
    });

    const ok = compileView(result, { type: "pie", y: ["headcount"] });
    assert.equal(ok.block.type, "pie");
    if (ok.block.type !== "pie") return;
    assert.deepEqual(
      ok.block.chart.model.legend.map((item) => item.name),
      ["研发部", "市场部"],
    );
    assert.equal(ok.block.chart.model.total?.value, 180);
    assert.deepEqual(ok.block.chart.model.records?.points, [
      [{ row: 0, column: "headcount" }],
      [{ row: 1, column: "headcount" }],
    ]);

    // 比率/均值等非加总指标必须被拒绝
    const ratePie = compileView(result, { type: "pie", y: ["attrition_rate"] });
    assert.equal(ratePie.block.type, "table");
    assert.match(ratePie.fallbackReason ?? "", /可加总/);

    // 超过 12 个扇区回退表格
    const tooManySlices = makeResult({
      rows: Array.from({ length: PRESENTATION_LIMITS.maxPieSlices + 1 }, (_, i) => ({
        bucket_idx: 0,
        dept: i + 1,
        dept_name: `部门${i + 1}`,
        headcount: 10,
        attrition_rate: 0.05,
      })),
    });
    const sliceFallback = compileView(tooManySlices, { type: "pie", y: ["headcount"] });
    assert.equal(sliceFallback.block.type, "table");
    assert.match(sliceFallback.fallbackReason ?? "", /12/);

    // 负数扇区回退表格
    const negative = makeResult({
      rows: [
        { bucket_idx: 0, dept: 1, dept_name: "研发部", headcount: 100, attrition_rate: 0.05 },
        { bucket_idx: 0, dept: 2, dept_name: "市场部", headcount: -5, attrition_rate: 0.05 },
      ],
    });
    const negFallback = compileView(negative, { type: "pie", y: ["headcount"] });
    assert.equal(negFallback.block.type, "table");
    assert.match(negFallback.fallbackReason ?? "", /负数/);
  });

  test("饼图的重复分类、负数和全零使用同一语义回退", () => {
    const rows = [
      { bucket_idx: 0, dept: "a", headcount: 5 },
      { bucket_idx: 0, dept: "b", headcount: 3 },
    ];
    const view: Presentation = { type: "pie", y: ["headcount"] };
    for (const [data, reason] of [
      [[...rows, rows[0]], /同一分类/],
      [[rows[0], { ...rows[1], headcount: -1 }], /负数/],
      [rows.map((row) => ({ ...row, headcount: 0 })), /大于零/],
    ] as const) {
      const result = makeResult({ rows: [...data] });
      const server = evaluatePresentationGuard(result, view, false);
      const client = compileView(result, view);
      assert.equal(server.presentation.type, "table");
      assert.equal(client.block.type, "table");
      assert.match(client.fallbackReason ?? "", reason);
      assert.equal(client.fallbackReason, server.presentation_fallback?.reason);
    }
  });

  test("折线图拒绝堆叠，单轴柱状图的折线系列也无法堆叠", () => {
    const base = makeResult();
    const line = makeResult({
      rows: [
        { bucket_idx: 0, headcount: 3 },
        { bucket_idx: 1, headcount: 4 },
      ],
      columns: [headcountCol],
      metadata: {
        ...base.metadata,
        buckets: [
          { from: "2026-04", to: "2026-04", kind: "primary" },
          { from: "2026-05", to: "2026-05", kind: "primary" },
        ],
      },
    });
    const lineIntent = { type: "line", stack: true } as const;
    const compiled = compileView(line, lineIntent);
    assert.equal(compiled.block.type, "table");
    assert.match(compiled.fallbackReason ?? "", /只有柱状图支持堆叠/);
    assert.equal(
      compiled.fallbackReason,
      evaluatePresentationGuard(line, lineIntent, false).presentation_fallback?.reason,
    );
    const bar: Presentation = {
      type: "bar",
      y: ["headcount"],
      stack: true,
      preferences: { series: { headcount: { form: "line" } } },
    };
    assert.match(compileView(base, bar).fallbackReason ?? "", /不能使用折线系列/);
    assert.equal(evaluatePresentationGuard(base, bar, false).presentation.type, "table");
  });

  test("占比按指标来源和实际计算期间关联，多个分母时不猜测", () => {
    const april = { from: "2026-04", to: "2026-04" };
    const may = { from: "2026-05", to: "2026-05" };
    const share = (
      key: string,
      evaluated: typeof april,
      over_dimension = "dept",
    ): ColumnMetadata => ({
      key,
      title: key,
      role: "measure",
      format: "percent",
      provenance: { kind: "percent_of_total", metric: "active_headcount", over_dimension },
      periods: [{ ...may, evaluated, kind: "primary" }],
    });
    const base = makeResult();
    const result = makeResult({
      columns: [
        ...base.columns.filter((col) => col.role === "dimension"),
        { ...headcountCol, key: "count_april", period: april },
        { ...headcountCol, key: "count_may", period: may },
        share("share_april", april),
        share("share_may", may),
      ],
      rows: [
        {
          bucket_idx: 0,
          dept: "a",
          count_april: 5,
          count_may: 6,
          share_april: 0.4,
          share_may: 0.25,
          other_share: 0.1,
        },
        {
          bucket_idx: 0,
          dept: "b",
          count_april: 7,
          count_may: 14,
          share_april: 0.6,
          share_may: 0.75,
          other_share: 0.9,
        },
      ],
    });
    const bar = compileView(result, { type: "bar" }).block;
    assert.equal(bar.type, "bar");
    assert.deepEqual(
      bar.chart.model.legend.map((item) => item.share?.values),
      [
        [0.4, 0.6],
        [0.25, 0.75],
      ],
    );
    const pie = compileView(result, { type: "pie", y: ["count_may"] }).block;
    assert.equal(pie.type, "pie");
    assert.deepEqual(
      pie.chart.model.legend.map((item) => item.share?.values[0]),
      [0.25, 0.75],
    );

    const ambiguous = {
      ...result,
      columns: [...result.columns, share("other_share", may, "region")],
    };
    const singleBar = compileView(ambiguous, { type: "bar", y: ["count_may"] }).block;
    assert.equal(singleBar.type, "bar");
    assert.equal(singleBar.chart.model.legend[0].share, undefined);
    const ambiguousPie = compileView(ambiguous, { type: "pie", y: ["count_may"] }).block;
    assert.equal(ambiguousPie.type, "pie");
    assert.deepEqual(
      ambiguousPie.chart.model.legend.map((item) => item.share?.values[0]),
      [0.3, 0.7],
    );
  });

  test("bar：单系列横向自动进入 RankRows，附带 companion percent_of_total 占比；支持双轴、堆叠与分类上限", () => {
    const shareCol: ColumnMetadata = {
      key: "headcount_share",
      metric: "active_headcount",
      title: "占比",
      role: "measure",
      format: "percent",
      additive: false,
      provenance: {
        kind: "percent_of_total",
        metric: "active_headcount",
        over_dimension: "dept",
      },
    };
    const single = makeResult({
      columns: [
        { key: "bucket_idx", title: "期间", role: "time" },
        { key: "dept", title: "部门", role: "dimension" },
        { key: "dept_name", label_for: "dept", title: "部门名称", role: "dimension" },
        headcountCol,
        shareCol,
      ],
      rows: [
        { bucket_idx: 0, dept: 1, dept_name: "研发部", headcount: 120, headcount_share: 0.667 },
        { bucket_idx: 0, dept: 2, dept_name: "市场部", headcount: 60, headcount_share: 0.333 },
      ],
    });

    const rank = compileView(single, { type: "bar" });
    assert.equal(rank.block.type, "bar");
    if (rank.block.type !== "bar") return;
    assert.equal(rank.block.chart.layout, "rank");
    assert.deepEqual(rank.block.chart.model.categories, ["研发部", "市场部"]);
    assert.deepEqual(rank.block.chart.model.legend[0].share, {
      title: "占比",
      values: [0.667, 0.333],
    });
    assert.deepEqual(rank.block.chart.model.records?.points, [
      [
        { row: 0, column: "headcount" },
        { row: 1, column: "headcount" },
      ],
    ]);

    // 双轴柱折混合图走纵向 cartesian
    const base = makeResult();
    const combo = compileView(
      makeResult({
        columns: [...base.columns, shareCol],
        rows: base.rows.map((row) => ({ ...row, headcount_share: 0.42 })),
      }),
      {
        type: "bar",
        y: ["headcount"],
        y2: ["attrition_rate"],
        preferences: {
          series: { attrition_rate: { form: "line", color: "#3b6fdb" } },
          value_labels: "main",
        },
      },
    );
    assert.equal(combo.block.type, "bar");
    if (combo.block.type !== "bar") return;
    assert.equal(combo.block.chart.layout, undefined);
    assert.deepEqual(combo.block.chart.model.axes.y, ["integer", "percent"]);
    assert.equal(combo.block.chart.model.legend[1].axis, 1);
    assert.equal(combo.block.chart.model.legend[1].color, "#3b6fdb");
    const readout = readoutModel(combo.block.chart, 0);
    assert.equal(readout.rows[0].secondary, "42.0%");
    assert.equal(readout.rows[1].secondary, undefined);

    // 堆叠柱状图（带 groupBy + label_for）
    const stackedResult = makeResult({
      columns: [
        { key: "bucket_idx", title: "期间", role: "time" },
        { key: "dept", title: "部门", role: "dimension" },
        { key: "dept_name", label_for: "dept", title: "部门名称", role: "dimension" },
        { key: "level", title: "职级", role: "dimension" },
        { key: "level_name", label_for: "level", title: "职级名称", role: "dimension" },
        headcountCol,
      ],
      rows: [
        {
          bucket_idx: 0,
          dept: 1,
          dept_name: "研发部",
          level: "a",
          level_name: "初级",
          headcount: 40,
        },
        {
          bucket_idx: 0,
          dept: 1,
          dept_name: "研发部",
          level: "b",
          level_name: "高级",
          headcount: 80,
        },
        {
          bucket_idx: 0,
          dept: 2,
          dept_name: "市场部",
          level: "a",
          level_name: "初级",
          headcount: 0,
        },
      ],
    });
    const stacked = compileView(stackedResult, {
      type: "bar",
      x: "dept",
      groupBy: "level",
      stack: true,
    });
    assert.equal(stacked.block.type, "bar");
    if (stacked.block.type !== "bar") return;
    assert.equal(stacked.block.chart.layout, undefined);
    assert.deepEqual(stacked.block.chart.model.categories, ["研发部", "市场部"]);
    assert.deepEqual(
      stacked.block.chart.model.legend.map((item) => item.name),
      ["初级", "高级"],
    );
    assert.deepEqual(stacked.block.chart.model.legend[0].values, [40, 0]);
    assert.deepEqual(stacked.block.chart.model.legend[1].values, [80, null]);
    assert.equal(stacked.block.chart.model.records?.points[0][1]?.row, 2);
    assert.equal(stacked.block.chart.model.records?.points[1][1], null);

    const grouped = compileView(stackedResult, { type: "bar", x: "dept", groupBy: "level" });
    assert.equal(grouped.block.type, "bar");
    assert.deepEqual(grouped.block.chart.model.legend[0].values, [40, 0]);
    assert.deepEqual(grouped.block.chart.model.legend[1].values, [80, null]);

    for (const format of ["percent", "decimal", "currency"] as const) {
      const sparseAverage = compileView(
        {
          ...stackedResult,
          columns: [
            ...stackedResult.columns.filter((col) => col.key !== "headcount"),
            { key: "average", role: "measure", title: "均值", format, additive: false },
          ],
          rows: stackedResult.rows.map((row) => ({ ...row, average: row.headcount })),
        },
        { type: "bar", x: "dept", groupBy: "level", y: ["average"] },
      );
      assert.equal(sparseAverage.block.type, "bar");
      assert.deepEqual(sparseAverage.block.chart.model.legend[0].values, [40, 0]);
      assert.deepEqual(sparseAverage.block.chart.model.legend[1].values, [80, null]);
    }

    const suppressedCount = compileView(
      makeResult({
        columns: stackedResult.columns,
        rows: [...stackedResult.rows, { bucket_idx: 0, dept: 2, level: "b", headcount: null }],
      }),
      { type: "bar", x: "dept", groupBy: "level" },
    );
    assert.equal(suppressedCount.block.type, "bar");
    assert.deepEqual(suppressedCount.block.chart.model.legend[1].values, [80, null]);

    const tooManyCats = makeResult({
      columns: [
        { key: "bucket_idx", title: "期间", role: "time" },
        { key: "dept", title: "部门", role: "dimension" },
        headcountCol,
      ],
      rows: Array.from({ length: PRESENTATION_LIMITS.maxHorizontalCategories + 1 }, (_, i) => ({
        bucket_idx: 0,
        dept: `部门${i}`,
        headcount: i + 1,
      })),
    });
    assert.equal(compileView(tooManyCats, { type: "bar" }).block.type, "table");
  });

  test("柱状图按语义层的纵向判定与分类上限回退", () => {
    const views: Presentation[] = [
      { type: "bar", y: ["headcount"] },
      { type: "bar", y: ["headcount"], y2: ["attrition_rate"] },
      { type: "bar", y: ["headcount"], preferences: { series: { headcount: { form: "line" } } } },
      {
        type: "bar",
        y: ["headcount"],
        preferences: { series: { attrition_rate: { form: "line" } } },
      },
    ];
    for (const [index, view] of views.entries()) {
      const vertical = isVerticalBarChart(view, view.preferences);
      assert.equal(vertical, index === 1 || index === 2);
      const limit = vertical
        ? PRESENTATION_LIMITS.maxVerticalCategories
        : PRESENTATION_LIMITS.maxHorizontalCategories;
      for (const length of [limit, limit + 1]) {
        const result = makeResult({
          rows: Array.from({ length }, (_, i) => ({
            bucket_idx: 0,
            dept: i,
            headcount: i + 1,
            attrition_rate: 0.07,
          })),
        });
        const actual = compileView(result, view);
        const expected = length === limit ? "bar" : "table";
        assert.equal(actual.block.type, expected);
        assert.equal(evaluatePresentationGuard(result, view, false).presentation.type, expected);
        if (actual.block.type === "bar") {
          assert.equal(actual.block.chart.layout, vertical ? undefined : "rank");
        }
      }
    }
  });

  test("柱状图与语义层共享拆分系列上限、双轴堆叠和锁定维度约束", () => {
    const base = makeResult();
    const view: Presentation = { type: "bar", x: "dept", y: ["headcount"] };
    const splitResult = {
      ...base,
      columns: [...base.columns, { key: "team", title: "团队", role: "dimension" as const }],
      rows: Array.from({ length: PRESENTATION_LIMITS.maxSeries + 1 }, (_, i) => ({
        bucket_idx: 0,
        dept: i % 2,
        team: i,
        headcount: i + 1,
      })),
    };
    for (const [result, intent] of [
      [splitResult, { ...view, groupBy: "team" }],
      [base, { ...view, stack: true, y2: ["attrition_rate"] }],
      [base, { type: "bar", stack: true }],
      [
        {
          ...splitResult,
          columns: splitResult.columns.map((col) =>
            col.key === "team" ? { ...col, locked_single_value: true } : col,
          ),
        },
        { ...view, groupBy: "team" },
      ],
    ] satisfies [QueryResult, Presentation][]) {
      assert.equal(evaluatePresentationGuard(result, intent, false).presentation.type, "table");
      assert.equal(compileView(result, intent).block.type, "table");
    }
  });

  test("line：支持同比叠加折线、系列数量上限、双轴单位隔离（% 与 pp 不共轴）", () => {
    const yoyResult = makeResult({
      columns: [{ key: "bucket_idx", title: "期间", role: "time" }, headcountCol],
      metadata: {
        as_of_month: "2026-02",
        time_context: {},
        observation_scopes: ["在职"],
        org_scope_summary: { kind: "all" },
        suppressed_count: 0,
        selection_scope: { anchor_bucket: 1 },
        duration_ms: 4,
        snapshot_fingerprint: "snap_yoy",
        buckets: [
          { from: "2026-01", to: "2026-01", kind: "primary" },
          { from: "2026-02", to: "2026-02", kind: "primary" },
          { from: "2025-01", to: "2025-01", kind: "comparison" },
          { from: "2025-02", to: "2025-02", kind: "comparison" },
        ],
        comparison_pairs: [
          { primary_bucket: 0, comparison_bucket: 2, label: "较上年同期" },
          { primary_bucket: 1, comparison_bucket: 3, label: "较上年同期" },
        ],
      },
      rows: [
        { bucket_idx: 0, headcount: 120 },
        { bucket_idx: 1, headcount: 130 },
        { bucket_idx: 2, headcount: 100 },
        { bucket_idx: 3, headcount: 110 },
      ],
    });

    const overlayBar = compileView(yoyResult, { type: "bar" }).block;
    assert.equal(overlayBar.type, "bar");
    assert.deepEqual(overlayBar.chart.model.categories, ["2026-01", "2026-02"]);
    assert.deepEqual(
      overlayBar.chart.model.legend.map((item) => item.values),
      [
        [120, 130],
        [100, 110],
      ],
    );
    assert.ok(
      (overlayBar.chart.option.series as { type: string; stack?: string }[]).every(
        (item) => item.type === "bar" && !item.stack,
      ),
    );
    const stackedOverlay = compileView(yoyResult, { type: "bar", stack: true }).block;
    assert.equal(stackedOverlay.type, "bar");
    assert.deepEqual(stackedOverlay.chart.model.legend, overlayBar.chart.model.legend);
    assert.ok((stackedOverlay.chart.option.series as { stack?: string }[]).every((s) => !s.stack));
    const yoy = compileView(yoyResult, { type: "line" });
    assert.equal(yoy.block.type, "line");
    if (yoy.block.type !== "line") return;
    assert.deepEqual(yoy.block.chart.model.categories, ["2026-01", "2026-02"]);
    assert.deepEqual(
      yoy.block.chart.model.legend.map((s) => ({ name: s.name, values: s.values })),
      [
        { name: "2026年1—2月", values: [120, 130] },
        { name: "2025年1—2月", values: [100, 110] },
      ],
    );
    assert.deepEqual(yoy.block.chart.model.records?.points, [
      [
        { row: 0, column: "headcount" },
        { row: 1, column: "headcount" },
      ],
      [
        { row: 2, column: "headcount" },
        { row: 3, column: "headcount" },
      ],
    ]);

    const overSeriesLimit = makeResult({
      columns: [
        { key: "bucket_idx", title: "期间", role: "time" },
        { key: "dept", title: "部门", role: "dimension" },
        headcountCol,
      ],
      metadata: {
        as_of_month: "2026-02",
        time_context: {},
        observation_scopes: ["在职"],
        org_scope_summary: { kind: "all" },
        suppressed_count: 0,
        selection_scope: { anchor_bucket: 1 },
        duration_ms: 4,
        snapshot_fingerprint: "snap_6",
        buckets: [
          { from: "2026-01", to: "2026-01", kind: "primary" },
          { from: "2026-02", to: "2026-02", kind: "primary" },
        ],
      },
      rows: Array.from({ length: PRESENTATION_LIMITS.maxSeries + 1 }, (_, i) => [
        { bucket_idx: 0, dept: `部门${i}`, headcount: 10 + i },
        { bucket_idx: 1, dept: `部门${i}`, headcount: 12 + i },
      ]).flat(),
    });
    const overLine = compileView(overSeriesLimit, { type: "line", groupBy: "dept" });
    assert.equal(overLine.block.type, "table");
    assert.match(overLine.fallbackReason ?? "", /60/);

    // % 与 pp 永远不能共享同一 Y 轴
    const pctAndPp = makeResult({
      columns: [{ key: "bucket_idx", title: "期间", role: "time" }, attritionRateCol, deltaPpCol],
      metadata: {
        as_of_month: "2026-02",
        time_context: {},
        observation_scopes: ["在职"],
        org_scope_summary: { kind: "all" },
        suppressed_count: 0,
        selection_scope: { anchor_bucket: 1 },
        duration_ms: 4,
        snapshot_fingerprint: "snap_pp",
        buckets: [
          { from: "2026-01", to: "2026-01", kind: "primary" },
          { from: "2026-02", to: "2026-02", kind: "primary" },
        ],
      },
      rows: [
        { bucket_idx: 0, attrition_rate: 0.05, rate_delta: 0.01 },
        { bucket_idx: 1, attrition_rate: 0.06, rate_delta: 0.015 },
      ],
    });
    const forcedSameAxis = compileView(pctAndPp, {
      type: "line",
      y: ["attrition_rate", "rate_delta"],
    });
    assert.equal(forcedSameAxis.block.type, "table");

    const autoSplitAxis = compileView(pctAndPp, { type: "line" });
    assert.equal(autoSplitAxis.block.type, "line");
    if (autoSplitAxis.block.type !== "line") return;
    assert.deepEqual(autoSplitAxis.block.chart.model.axes.y, ["percent", "percentage_point"]);
  });

  test("自定义折线按服务端坐标配对，图例和读数保留基准期间", () => {
    const result = makeResult();
    const custom = makeResult({
      columns: [headcountCol],
      rows: [120, 130, 100, 110].map((headcount, bucket_idx) => ({ bucket_idx, headcount })),
      metadata: {
        ...result.metadata,
        buckets: [
          { from: "2026-04", to: "2026-04", kind: "primary" },
          { from: "2026-05", to: "2026-05", kind: "primary" },
          { from: "2025-02", to: "2025-02", kind: "comparison" },
          { from: "2025-01", to: "2025-01", kind: "comparison" },
        ],
        comparison_pairs: [
          { primary_bucket: 1, comparison_bucket: 2, label: "较2025年2月" },
          { primary_bucket: 0, comparison_bucket: 3, label: "较2025年1月" },
        ],
      },
      comparison_deltas: [
        {
          row: 0,
          summary: false,
          primary_bucket: 0,
          comparison_bucket: 3,
          column: "headcount",
          value: 0.09,
          format: "percent",
        },
      ],
    });
    const { block } = compileView(custom, { type: "line" });
    assert.equal(block.type, "line");
    assert.deepEqual(block.chart.model.categories, ["2026-04", "2026-05"]);
    assert.deepEqual(block.chart.model.legend[1].values, [110, 100]);
    const { rows } = readoutModel(block.chart, 0);
    assert.equal(rows[0].delta, "+9.0%");
    assert.equal(rows[1].name, "2025年1—2月");
  });

  test("缺少完整的一一配对时，多期间折线按时间显示同一指标", () => {
    const base = makeResult();
    const buckets: QueryResult["metadata"]["buckets"] = [
      { from: "2026-04", to: "2026-04", kind: "primary" },
      { from: "2026-05", to: "2026-05", kind: "primary" },
      ...["2025-01", "2025-02", "2025-03", "2025-04"].map((month) => ({
        from: month,
        to: month,
        kind: "comparison" as const,
      })),
    ];
    const incomplete = [{ primary_bucket: 0, comparison_bucket: 2, label: "较2025年1月" }];
    for (const [count, pairs] of [
      [6, undefined],
      [4, undefined],
      [4, incomplete],
      [4, [...incomplete, { ...incomplete[0], primary_bucket: 1 }]],
    ] as const) {
      const result = makeResult({
        columns: [headcountCol],
        rows: Array.from({ length: count }, (_, bucket_idx) => ({
          bucket_idx,
          headcount: bucket_idx + 10,
        })),
        metadata: {
          ...base.metadata,
          buckets: buckets.slice(0, count),
          comparison_pairs: pairs ? [...pairs] : undefined,
        },
      });
      const { block } = compileView(result, { type: "line" });
      assert.equal(block.type, "line");
      assert.equal(block.chart.model.legend.length, 1);
      assert.deepEqual(
        block.chart.model.categories,
        buckets
          .slice(0, count)
          .map((bucket) => bucket.from)
          .sort(),
      );
    }
  });

  test("kpi：直读后端 totals 且零前端运算；缺失 totals 时仅透传单行原始值；支持 locked_single_value", () => {
    const withTotals = makeResult({
      columns: [
        { key: "bucket_idx", title: "期间", role: "time" },
        { key: "org", title: "组织", role: "dimension", locked_single_value: true },
        headcountCol,
      ],
      metadata: {
        as_of_month: "2026-02",
        time_context: {},
        observation_scopes: ["在职"],
        org_scope_summary: { kind: "all" },
        suppressed_count: 0,
        selection_scope: { anchor_bucket: 1 },
        duration_ms: 4,
        snapshot_fingerprint: "snap_kpi",
        buckets: [
          { from: "2026-01", to: "2026-01", kind: "primary" },
          { from: "2026-02", to: "2026-02", kind: "primary" },
        ],
      },
      rows: [
        { bucket_idx: 0, org: "总部", headcount: 100 },
        { bucket_idx: 1, org: "总部", headcount: 120 },
      ],
      totals: {
        metrics: [
          {
            column: "headcount",
            label: "在职人数",
            value: 120,
            format: "integer",
            period: { from: "2026-01", to: "2026-02", label: "2026年1—2月" },
            comparisons: [{ label: "较上年同期", value: 0.2, format: "percent", decimals: 1 }],
          },
        ],
      },
    });

    const compiled = compileView(withTotals, { type: "kpi" });
    assert.equal(compiled.block.type, "kpi");
    if (compiled.block.type !== "kpi") return;
    assert.deepEqual(compiled.block.totals.metrics, [
      {
        column: "headcount",
        label: "在职人数",
        value: 120,
        format: "integer",
        period: { from: "2026-01", to: "2026-02", label: "2026年1—2月" },
        comparisons: [{ label: "较上年同期", value: 0.2, format: "percent", decimals: 1 }],
      },
    ]);

    // 无 totals 的单行纯指标结果可透传但不计算差值
    const singleRowNoTotals = makeResult({
      columns: [
        { key: "bucket_idx", title: "期间", role: "time" },
        {
          ...headcountCol,
          periods: [
            {
              from: "2026-05",
              to: "2026-05",
              kind: "primary",
              evaluated: { from: "2026-01", to: "2026-05" },
            },
          ],
        },
      ],
      rows: [{ bucket_idx: 0, headcount: 88 }],
    });
    const singleKpi = compileView(singleRowNoTotals, { type: "kpi" });
    assert.equal(singleKpi.block.type, "kpi");
    if (singleKpi.block.type !== "kpi") return;
    assert.equal(singleKpi.block.totals.metrics[0].value, 88);
    assert.equal(singleKpi.block.totals.metrics[0].period?.label, "2026-01 至 2026-05");
    assert.deepEqual(singleKpi.block.totals.metrics[0].comparisons, []);

    // 无 totals 且多行结果拒绝前端求和，回退表格
    const multiRowNoTotals = makeResult({
      columns: [{ key: "bucket_idx", title: "期间", role: "time" }, headcountCol],
      rows: [
        { bucket_idx: 0, headcount: 50 },
        { bucket_idx: 1, headcount: 60 },
      ],
      metadata: {
        as_of_month: "2026-02",
        time_context: {},
        observation_scopes: ["在职"],
        org_scope_summary: { kind: "all" },
        suppressed_count: 0,
        selection_scope: { anchor_bucket: 1 },
        duration_ms: 4,
        snapshot_fingerprint: "snap_multi",
        buckets: [
          { from: "2026-01", to: "2026-01", kind: "primary" },
          { from: "2026-02", to: "2026-02", kind: "primary" },
        ],
      },
    });
    assert.equal(compileView(multiRowNoTotals, { type: "kpi" }).block.type, "table");

    const manyMetrics: ColumnMetadata[] = Array.from(
      { length: PRESENTATION_LIMITS.maxKpiMetrics + 1 },
      (_, i) => ({
        key: `m${i}`,
        title: `指标${i}`,
        role: "measure",
        format: "integer",
      }),
    );
    const manyMetricResult = makeResult({
      columns: [{ key: "bucket_idx", title: "期间", role: "time" }, ...manyMetrics],
      rows: [Object.fromEntries([["bucket_idx", 0], ...manyMetrics.map((c) => [c.key, 1])])],
    });
    assert.equal(
      compileView(manyMetricResult, {
        type: "kpi",
        y: manyMetrics.slice(0, PRESENTATION_LIMITS.maxKpiMetrics).map((metric) => metric.key),
      }).block.type,
      "kpi",
    );
    const overKpi = compileView(manyMetricResult, { type: "kpi" });
    assert.equal(overKpi.block.type, "table");
    assert.match(overKpi.fallbackReason ?? "", /12/);
  });

  test("structure_title、作者标题覆盖、notices 与 user_note 正确生成", () => {
    const result = makeResult({
      structure_title: "在职人数 · 按部门",
      columns: [
        { key: "bucket_idx", title: "期间", role: "time" },
        { key: "dept", title: "部门", role: "dimension", user_note: "仅统计正式部门" },
        {
          ...headcountCol,
          formula_summary: "月末在职员工去重计数",
          minimum_support: 5,
        },
      ],
      rows: [{ bucket_idx: 0, dept: "研发", headcount: 100 }],
      metadata: {
        as_of_month: "2026-05",
        time_context: {},
        observation_scopes: ["在职"],
        org_scope_summary: { kind: "all" },
        suppressed_count: 3,
        selection_scope: { anchor_bucket: 0, limit: 1 },
        duration_ms: 4,
        snapshot_fingerprint: "snap_meta",
        buckets: [
          {
            from: "2026-05",
            to: "2026-05",
            kind: "primary",
            observation: {
              status: "no_release",
              occurrence: { id: "w1", date: "2026-03-01", title: "2026 Q1 调研" },
            },
          },
        ],
      },
    });

    const compiled = compileView(result, { type: "table" }, { title: "管理层人员概览" });
    assert.equal(compiled.title, "管理层人员概览");
    assert.equal(compiled.subtitle, "在职人数 · 按部门");
    assert.equal(compiled.structureTitle, "在职人数 · 按部门");
    assert.deepEqual(compiled.notices.map((n) => n.kind).sort(), [
      "observation",
      "suppressed",
      "truncated",
      "user_note",
    ]);
    assert.equal(compiled.queryNotes.length, 3);
  });
});

const primary = { kind: "primary", from: "2026-11", to: "2026-11" } as const;
const comparison = { kind: "comparison", from: "2026-10", to: "2026-10" } as const;
const previous = { ...comparison, kind: "primary" } as const;

function withBuckets(
  buckets: QueryResult["metadata"]["buckets"],
  overrides: Partial<QueryResult> = {},
) {
  return makeResult({
    ...overrides,
    metadata: { ...makeResult().metadata, ...overrides.metadata, buckets },
  });
}

test("时间形态取决于主桶数，探测与实际展示共用通道和数据校验", () => {
  assert.equal(normalizeChannelPool(withBuckets([]), "bar").timeShape, "single");
  assert.equal(normalizeChannelPool(withBuckets([comparison]), "bar").timeShape, "single");
  assert.equal(
    normalizeChannelPool(withBuckets([primary, comparison, comparison]), "bar").timeShape,
    "single_compare",
  );
  assert.equal(
    normalizeChannelPool(withBuckets([comparison, comparison]), "bar").timeShape,
    "series",
  );
  assert.equal(
    normalizeChannelPool(withBuckets([primary, previous, comparison]), "bar").timeShape,
    "series",
  );
  for (const buckets of [[primary], [primary, comparison], [primary, previous]]) {
    for (const result of [
      withBuckets(buckets),
      withBuckets(buckets, { rows: [] }),
      withBuckets(buckets, { rows: [...makeResult().rows, ...makeResult().rows] }),
      withBuckets(buckets, {
        columns: [headcountCol],
        rows: buckets.map((_, bucket_idx) => ({ bucket_idx, headcount: 0 })),
      }),
    ]) {
      for (const type of ["line", "bar", "pie", "kpi", "table"] as const) {
        const availability = inspectChartForm(result, type);
        if (availability.enabled) {
          assert.equal(compileView(result, { type }).block.type, type);
        } else {
          assert.doesNotMatch(availability.reason, /当前以表格展示|已切换|已回退/);
          const plan = compileView(result, { type });
          assert.equal(plan.block.type, "table");
          assert.equal(plan.fallbackReason, `${availability.reason}，当前以表格展示。`);
        }
      }
    }
  }
});

test("草稿按时间形态绑定业务维度和表格期间轴", () => {
  const pool = { dimensions: ["team", "dept"], measures: ["n"], additive: { n: true } };
  assert.deepEqual(validatePresentationIntent({ type: "bar" }, { ...pool, timeShape: "single" }), {
    type: "bar",
    x: "team",
    groupBy: "dept",
    y: ["n"],
  });
  for (const [timeShape, type, reason] of [
    ["single", "line", "折线图需要多个连续期间"],
    ["single_compare", "line", "折线图需要多个连续期间，当前为单期对比"],
    ["single_compare", "bar", "同期对比柱状图最多支持 1 个分类维度"],
    ["series", "bar", "多期间柱状图最多支持 1 个拆分维度"],
    ["single_compare", "pie", "饼图仅支持单个期间"],
    ["series", "pie", "饼图仅支持单个期间"],
  ] as const) {
    assert.throws(() => validatePresentationIntent({ type }, { ...pool, timeShape }), {
      message: reason,
    });
  }
  const table: Presentation = { type: "table", columns: ["time", "metrics"] };
  assert.deepEqual(validatePresentationIntent(table, { ...pool, timeShape: "single" }).columns, [
    "metrics",
  ]);
  assert.deepEqual(
    validatePresentationIntent(table, { ...pool, timeShape: "single_compare" }).columns,
    table.columns,
  );
});

test("单期分类对比按时间排列，主期读取配对差值，保留稀疏坐标、原始行与主题颜色", () => {
  const result = withBuckets([primary, comparison], {
    rows: [
      { dept: 1, dept_name: "甲", bucket_idx: 0, headcount: 0 },
      { dept: 2, dept_name: "乙", bucket_idx: 1, headcount: 13 },
      { dept: 1, dept_name: "甲", bucket_idx: 1, headcount: 11 },
    ],
    metadata: {
      ...makeResult().metadata,
      comparison_pairs: [{ primary_bucket: 0, comparison_bucket: 1, label: "较上期" }],
    },
    comparison_deltas: [
      {
        primary_bucket: 0,
        comparison_bucket: 1,
        row: 0,
        summary: false,
        column: "headcount",
        value: -0.67,
        format: "percent",
        decimals: 1,
      },
    ],
  });
  const view: Presentation = {
    type: "bar",
    preferences: {
      series: { headcount: { form: "line", color: "#123456" } },
      value_labels: "main",
    },
  };
  const { chart } = getPresentationCapabilities(result, view);
  assert.equal(chart?.type, "bar");
  assert.equal(chart.singleMeasure, true);
  assert.equal(chart.canStyleSeries, false);
  assert.equal(chart.timeAxis, false);
  assert.equal(chart.compareSeries, true);
  assert.equal(chart.vertical, false);
  assert.equal(chart.stackUnavailableReason, "同期对比柱状图不支持堆叠");
  const block = compileView(result, view).block;
  assert.equal(block.type, "bar");
  assert.deepEqual(block.chart.model.categories, ["甲", "乙"]);
  assert.deepEqual(
    block.chart.model.legend.map(({ name, color, values }) => [name, color, values]),
    [
      ["2026-10", "#8c7b6b", [11, 13]],
      ["2026-11", "#3b6fdb", [0, null]],
    ],
  );
  assert.deepEqual(block.chart.model.records?.points[1], [{ row: 0, column: "headcount" }, null]);
  assert.deepEqual(
    (block.chart.option.series as { type: string; label: { show: boolean } }[]).map((s) => [
      s.type,
      s.label.show,
    ]),
    [
      ["bar", false],
      ["bar", true],
    ],
  );
  assert.equal(readoutModel(block.chart, 0).rows[1].delta, "-67.0%");
  assert.equal(readoutModel(block.chart, 0).rows[0].delta, undefined);
  for (const settings of [
    { groupBy: "dept" },
    { y: ["headcount", "attrition_rate"] },
    { y: ["headcount"], y2: ["attrition_rate"] },
    { stack: true },
  ]) {
    assert.equal(compileView(result, { type: "bar", ...settings }).block.type, "table");
  }
});

test("时间轴柱图支持双轴与单轴堆叠，保留月份排序，并按方向裁定分类上限", () => {
  const quantity = { ...headcountCol, key: "quantity" };
  for (const buckets of [
    [primary, comparison],
    [primary, previous],
  ]) {
    const result = withBuckets(buckets, {
      columns: [headcountCol, quantity, attritionRateCol],
      rows: [
        { bucket_idx: 0, headcount: 8, quantity: 7, attrition_rate: 0.2 },
        { bucket_idx: 1, headcount: 3, quantity: 4, attrition_rate: 0.1 },
      ],
    });
    const settings = getPresentationCapabilities(result, { type: "bar" }).chart;
    assert.equal(settings?.type, "bar");
    assert.deepEqual(
      [
        settings.timeAxis,
        settings.vertical,
        settings.canStyleSeries,
        settings.singleMeasure,
        settings.compareSeries,
      ],
      [true, true, true, false, false],
    );
    const dual = compileView(result, {
      type: "bar",
      y: ["headcount"],
      y2: ["attrition_rate"],
    }).block;
    assert.equal(dual.type, "bar");
    assert.deepEqual(dual.chart.model.categories, ["2026-10", "2026-11"]);
    assert.deepEqual(dual.chart.model.axes.y, ["integer", "percent"]);
    assert.deepEqual(
      (dual.chart.option.series as { type: string }[]).slice(0, 2).map((s) => s.type),
      ["bar", "bar"],
    );
    const stacked = compileView(result, {
      type: "bar",
      y: ["headcount", "quantity"],
      stack: true,
    }).block;
    assert.equal(stacked.type, "bar");
    assert.deepEqual(
      (stacked.chart.option.series as { stack?: string }[]).map((s) => s.stack),
      ["total", "total"],
    );
  }
  for (const count of [25, 120, 121]) {
    const buckets = Array.from({ length: count }, (_, i) => ({
      ...primary,
      from: String(1900 + i),
      to: String(1900 + i),
    }));
    const result = withBuckets(buckets, {
      columns: [headcountCol],
      rows: buckets.map((_, bucket_idx) => ({ bucket_idx, headcount: 1 })),
    });
    const view = compileView(result, { type: "bar" });
    assert.equal(view.block.type, count > 120 ? "table" : "bar");
    const horizontal = compileView(result, { type: "bar", orientation: "horizontal" }).block;
    assert.equal(horizontal.type, "bar");
    assert.equal(horizontal.chart.layout, "rank");
    assert.equal(horizontal.chart.model.categories.length, count);
  }
});

test("拆分图保留所有系列与堆叠，超过系列上限回退", () => {
  for (const count of [8, 9, 60, 61]) {
    for (const type of ["line", "bar"] as const) {
      const result = withBuckets([previous, primary], {
        rows: Array.from({ length: count }, (_, dept) => [
          { bucket_idx: 0, dept, headcount: dept === 0 ? 100 : -10 },
          { bucket_idx: 1, dept, headcount: dept === 0 ? null : dept },
        ]).flat(),
      });
      const view = compileView(result, { type, ...(type === "bar" && { stack: true }) });
      if (count > 60) {
        assert.equal(view.block.type, "table");
        assert.match(view.fallbackReason ?? "", /60 条/);
        continue;
      }
      assert.equal(view.block.type, type);
      assert.ok(view.block.type === "bar" || view.block.type === "line");
      assert.equal(view.block.chart.model.legend.length, count);
      assert.equal(view.fallbackReason, undefined);
      if (type === "bar")
        assert.ok(
          (view.block.chart.option.series as { stack: string }[]).every((s) => s.stack === "total"),
        );
    }
  }
});

test("单期单指标显式纵向使用标准柱图，横向时间拆分系列使用滚动条形图", () => {
  const vertical = compileView(makeResult(), {
    type: "bar",
    y: ["headcount"],
    orientation: "vertical",
  }).block;
  assert.equal(vertical.type, "bar");
  assert.equal(vertical.chart.layout, undefined);
  assert.equal((vertical.chart.option.xAxis as { type: string }).type, "category");
  const result = withBuckets([previous, primary], {
    rows: [
      { bucket_idx: 0, dept: "A", headcount: 10 },
      { bucket_idx: 1, dept: "B", headcount: 20 },
    ],
  });
  const horizontal = compileView(result, { type: "bar", orientation: "horizontal" }).block;
  assert.equal(horizontal.type, "bar");
  assert.equal(horizontal.chart.scrollable, true);
  assert.equal((horizontal.chart.option.yAxis as { type: string }).type, "category");
  assert.deepEqual(horizontal.chart.model.categories, ["2026-10", "2026-11"]);
});
