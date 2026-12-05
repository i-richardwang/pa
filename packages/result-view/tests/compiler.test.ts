import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PRESENTATION_LIMITS, type ColumnMetadata, type QueryResult } from "@pa/semantic";
import { formatValue } from "../src/compiler/format.ts";
import {
  compileView,
  drillCell,
  resolveDrilldownTarget,
  toDrillCell,
} from "../src/compiler/index.ts";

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
    assert.deepEqual(drillCell(result, result.rows[0], headcountCol), {
      column: "headcount",
      metric: "active_headcount",
      cell_coordinates: { dept: 1 },
      bucket_idx: 0,
    });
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
    assert.deepEqual(rank.block.chart.model.share, {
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
    const combo = compileView(makeResult(), {
      type: "bar",
      y: ["headcount"],
      y2: ["attrition_rate"],
      preferences: {
        series: { attrition_rate: { form: "line", color: "#3b6fdb" } },
        value_labels: "main",
      },
    });
    assert.equal(combo.block.type, "bar");
    if (combo.block.type !== "bar") return;
    assert.equal(combo.block.chart.layout, undefined);
    assert.deepEqual(combo.block.chart.model.axes.y, ["integer", "percent"]);
    assert.equal(combo.block.chart.model.legend[1].axis, 1);
    assert.equal(combo.block.chart.model.legend[1].color, "#3b6fdb");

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
          headcount: 35,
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

    // 超过 50 个分类回退表格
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

  test("line：支持同比叠加折线、多系列上限 5、双轴单位隔离（% 与 pp 不共轴）", () => {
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
      },
      rows: [
        { bucket_idx: 0, headcount: 120 },
        { bucket_idx: 1, headcount: 130 },
        { bucket_idx: 2, headcount: 100 },
        { bucket_idx: 3, headcount: 110 },
      ],
    });

    const yoy = compileView(yoyResult, { type: "line" });
    assert.equal(yoy.block.type, "line");
    if (yoy.block.type !== "line") return;
    assert.deepEqual(yoy.block.chart.model.categories, ["2026-01", "2026-02"]);
    assert.deepEqual(
      yoy.block.chart.model.legend.map((s) => ({ name: s.name, values: s.values })),
      [
        { name: "2026年", values: [120, 130] },
        { name: "2025年", values: [100, 110] },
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

    // 超过 5 条分组折线回退表格
    const sixSeries = makeResult({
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
      rows: Array.from({ length: 6 }, (_, i) => [
        { bucket_idx: 0, dept: `部门${i}`, headcount: 10 + i },
        { bucket_idx: 1, dept: `部门${i}`, headcount: 12 + i },
      ]).flat(),
    });
    const overLine = compileView(sixSeries, { type: "line", groupBy: "dept" });
    assert.equal(overLine.block.type, "table");
    assert.match(overLine.fallbackReason ?? "", /5/);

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

    // 超过 8 个 KPI 指标回退表格
    const nineCols: ColumnMetadata[] = Array.from(
      { length: PRESENTATION_LIMITS.maxKpiMetrics + 1 },
      (_, i) => ({
        key: `m${i}`,
        title: `指标${i}`,
        role: "measure",
        format: "integer",
      }),
    );
    const nineResult = makeResult({
      columns: [{ key: "bucket_idx", title: "期间", role: "time" }, ...nineCols],
      rows: [Object.fromEntries([["bucket_idx", 0], ...nineCols.map((c) => [c.key, 1])])],
    });
    const overKpi = compileView(nineResult, { type: "kpi" });
    assert.equal(overKpi.block.type, "table");
    assert.match(overKpi.fallbackReason ?? "", /8/);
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
