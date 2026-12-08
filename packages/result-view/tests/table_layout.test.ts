import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  PRESENTATION_LIMITS,
  resolveTablePresentation,
  type TableAxis,
  type TableShadingPreferences,
  type ColumnMetadata,
  type QueryResult,
} from "@pa/semantic";
import { SERIES_COLORS } from "../src/chart_config.ts";
import { renderTablePlan } from "../src/compiler/table_layout.ts";

const metricsAxis: TableAxis = { kind: "metrics" };
const timeAxis: TableAxis = { kind: "time" };
const dimensionAxis = (dimension: string): TableAxis => ({ kind: "dimension", dimension });

function compileTableLayout(
  result: QueryResult,
  columns?: readonly TableAxis[],
  shading?: TableShadingPreferences,
) {
  return renderTablePlan(result, resolveTablePresentation(result, columns), shading);
}

function makeResult(overrides: Partial<QueryResult> = {}): QueryResult {
  const columns: ColumnMetadata[] = overrides.columns ?? [
    { key: "bucket_idx", title: "期间", role: "time" },
    { key: "dept", title: "部门", role: "dimension" },
    {
      key: "headcount",
      metric: "headcount",
      title: "在职人数",
      role: "measure",
      format: "integer",
      additive: true,
      drilldown_available: true,
    },
  ];
  return {
    columns,
    rows: overrides.rows ?? [
      { bucket_idx: 0, dept: "研发", headcount: 120 },
      { bucket_idx: 0, dept: "市场", headcount: 45 },
    ],
    summary_rows: overrides.summary_rows ?? [],
    metadata: {
      as_of_month: "2026-05",
      time_context: {},
      observation_scopes: ["在职含试用期"],
      org_scope_summary: { kind: "all" },
      suppressed_count: 0,
      selection_scope: { anchor_bucket: 0 },
      duration_ms: 4,
      snapshot_fingerprint: "demo",
      buckets: [{ from: "2026-05", to: "2026-05", kind: "primary" }],
      ...overrides.metadata,
    },
    ...(overrides.structure_title ? { structure_title: overrides.structure_title } : {}),
    ...(overrides.totals ? { totals: overrides.totals } : {}),
  };
}

describe("默认表格布局", () => {
  test("默认月份交叉表将配对月份的差值合并到同一对照列", () => {
    const result = makeResult();
    const compiled = compileTableLayout({
      ...result,
      columns: result.columns.filter((col) => col.role !== "dimension"),
      rows: [
        { bucket_idx: 0, headcount: 40 },
        { bucket_idx: 1, headcount: 50 },
        { bucket_idx: 2, headcount: 30 },
        { bucket_idx: 3, headcount: 35 },
      ],
      summary_rows: [],
      metadata: {
        ...result.metadata,
        buckets: [
          { from: "2026-04", to: "2026-04", kind: "primary" },
          { from: "2026-05", to: "2026-05", kind: "primary" },
          { from: "2025-04", to: "2025-04", kind: "comparison" },
          { from: "2025-05", to: "2025-05", kind: "comparison" },
        ],
        comparison_pairs: [
          { primary_bucket: 0, comparison_bucket: 2, label: "较上年同期" },
          { primary_bucket: 1, comparison_bucket: 3, label: "较上年同期" },
        ],
      },
      comparison_deltas: [
        {
          row: 0,
          summary: false,
          primary_bucket: 0,
          comparison_bucket: 2,
          column: "headcount",
          value: 0.12,
          format: "percent",
        },
        {
          row: 1,
          summary: false,
          primary_bucket: 1,
          comparison_bucket: 3,
          column: "headcount",
          value: 0.23,
          format: "percent",
        },
      ],
    });
    assert.deepEqual(
      compiled.table.columns.map((col) => col.label),
      ["月份", "2025", "2026", "较上年同期"],
    );
    assert.deepEqual(compiled.table.rows, [
      ["4月", 30, 40, 0.12],
      ["5月", 35, 50, 0.23],
    ]);
  });

  test("差值叶子列计入交叉表列数上限", () => {
    const result = makeResult();
    const measures = Array.from(
      { length: 81 },
      (_, index): ColumnMetadata => ({
        key: `metric_${index}`,
        title: `指标 ${index}`,
        role: "measure",
        format: "integer",
      }),
    );
    const { layout } = compileTableLayout(
      {
        ...result,
        columns: measures,
        metadata: {
          ...result.metadata,
          buckets: [
            { from: "2026-05", to: "2026-05", kind: "primary" },
            { from: "2026-04", to: "2026-04", kind: "comparison" },
          ],
          comparison_pairs: [{ primary_bucket: 0, comparison_bucket: 1, label: "较上期" }],
        },
      },
      [timeAxis],
    );
    assert.equal(layout.state, "error");
    assert.equal(layout.leafColumns, 243);
  });

  test("自定义对照重叠月份按桶保留主值、对照值和配对差值", () => {
    const result = makeResult();
    const compiled = compileTableLayout({
      ...result,
      columns: result.columns.filter((col) => col.role !== "dimension"),
      rows: [60, 80, 40, 50].map((headcount, bucket_idx) => ({ bucket_idx, headcount })),
      metadata: {
        ...result.metadata,
        buckets: [
          { from: "2025-12", to: "2025-12", kind: "primary" },
          { from: "2026-01", to: "2026-01", kind: "primary" },
          { from: "2025-11", to: "2025-11", kind: "comparison" },
          { from: "2025-12", to: "2025-12", kind: "comparison" },
        ],
        comparison_pairs: [
          { primary_bucket: 0, comparison_bucket: 2, label: "较2025年11月" },
          { primary_bucket: 1, comparison_bucket: 3, label: "较2025年12月" },
        ],
      },
      comparison_deltas: [0.5, 0.6].map((value, row) => ({
        row,
        summary: false,
        primary_bucket: row,
        comparison_bucket: row + 2,
        column: "headcount",
        value,
        format: "percent",
      })),
    });
    assert.equal(compiled.layout.state, "applied");
    assert.deepEqual(
      compiled.table.columns.map((col) => col.label),
      ["2025-11", "2025-12", "较2025年11月", "2025-12（对照）", "2026-01", "较2025年12月"],
    );
    assert.deepEqual(compiled.table.rows, [[40, 60, 0.5, 50, 80, 0.6]]);
  });
  test("无多期间时生成平铺表格：维度放行、指标放列，仅可下钻列标记 drillable", () => {
    const result = makeResult({
      columns: [
        { key: "bucket_idx", title: "期间", role: "time" },
        { key: "dept", title: "部门", role: "dimension" },
        {
          key: "headcount",
          metric: "headcount",
          title: "在职人数",
          role: "measure",
          format: "integer",
          drilldown_available: true,
        },
        {
          key: "attrition_rate",
          metric: "attrition_rate",
          title: "离职率",
          role: "measure",
          format: "percent",
          drilldown_available: false,
        },
      ],
      rows: [
        { bucket_idx: 0, dept: "研发", headcount: 120, attrition_rate: 0.04 },
        { bucket_idx: 0, dept: "市场", headcount: 45, attrition_rate: 0.08 },
      ],
    });

    const compiled = compileTableLayout(result);
    assert.equal(compiled.layout.state, "applied");
    assert.equal(compiled.layout.leafColumns, 2);
    assert.deepEqual(
      compiled.table.columns.map((c) => c.label),
      ["部门", "在职人数", "离职率"],
    );
    assert.equal(compiled.table.columns[1].drillable, true);
    assert.equal(compiled.table.columns[2].drillable, false);
    assert.deepEqual(compiled.table.rows, [
      ["研发", 120, 0.04],
      ["市场", 45, 0.08],
    ]);
    assert.deepEqual(compiled.table.sourceRows, [
      [null, 0, null],
      [null, 1, null],
    ]);
  });

  test("存在时间与业务维度且省略 columns 时，默认将时间放列上并生成两层稳定键表头", () => {
    const result = makeResult({
      metadata: {
        as_of_month: "2026-02",
        time_context: {},
        observation_scopes: ["在职"],
        org_scope_summary: { kind: "all" },
        suppressed_count: 0,
        selection_scope: { anchor_bucket: 1 },
        duration_ms: 4,
        snapshot_fingerprint: "demo",
        buckets: [
          { from: "2026-01", to: "2026-01", kind: "primary" },
          { from: "2026-02", to: "2026-02", kind: "primary" },
        ],
      },
      rows: [
        { bucket_idx: 0, dept: "研发", headcount: 110 },
        { bucket_idx: 1, dept: "研发", headcount: 120 },
        { bucket_idx: 0, dept: "市场", headcount: 40 },
        { bucket_idx: 1, dept: "市场", headcount: 45 },
      ],
    });

    const compiled = compileTableLayout(result);
    assert.equal(compiled.layout.state, "applied");
    assert.equal(compiled.layout.leafColumns, 2);
    assert.deepEqual(
      compiled.table.columns.map((c) => c.headerPath),
      [
        [{ key: "row:0:dept", label: "部门" }],
        [
          { key: "metric:headcount", label: "在职人数" },
          { key: "time:bucket:0", label: "2026-01" },
        ],
        [
          { key: "metric:headcount", label: "在职人数" },
          { key: "time:bucket:1", label: "2026-02" },
        ],
      ],
    );
    assert.deepEqual(compiled.table.rows, [
      ["研发", 110, 120],
      ["市场", 40, 45],
    ]);
    assert.deepEqual(compiled.table.sourceRows, [
      [null, 0, 1],
      [null, 2, 3],
    ]);
  });

  test("仅含跨年月份且无其他分组维度时，默认月份放行、年份放列", () => {
    const result = makeResult({
      columns: [
        { key: "bucket_idx", title: "期间", role: "time" },
        {
          key: "headcount",
          metric: "headcount",
          title: "在职人数",
          role: "measure",
          format: "integer",
          drilldown_available: true,
        },
      ],
      metadata: {
        as_of_month: "2026-02",
        time_context: {},
        observation_scopes: ["在职"],
        org_scope_summary: { kind: "all" },
        suppressed_count: 0,
        selection_scope: { anchor_bucket: 1 },
        duration_ms: 4,
        snapshot_fingerprint: "demo",
        buckets: [
          { from: "2026-01", to: "2026-01", kind: "primary" },
          { from: "2026-02", to: "2026-02", kind: "primary" },
          { from: "2025-01", to: "2025-01", kind: "comparison" },
          { from: "2025-02", to: "2025-02", kind: "comparison" },
        ],
      },
      rows: [
        { bucket_idx: 0, headcount: 120 },
        { bucket_idx: 1, headcount: 125 },
        { bucket_idx: 2, headcount: 100 },
        { bucket_idx: 3, headcount: 105 },
      ],
    });

    const compiled = compileTableLayout(result);
    assert.equal(compiled.layout.state, "applied");
    assert.deepEqual(
      compiled.table.columns.map((c) => c.headerPath),
      [
        [{ key: "row:0:month", label: "月份" }],
        [
          { key: "metric:headcount", label: "在职人数" },
          { key: "time:year:2025", label: "2025" },
        ],
        [
          { key: "metric:headcount", label: "在职人数" },
          { key: "time:year:2026", label: "2026" },
        ],
      ],
    );
    assert.deepEqual(compiled.table.rows, [
      ["1月", 100, 120],
      ["2月", 105, 125],
    ]);
    assert.deepEqual(compiled.table.sourceRows, [
      [null, 2, 0],
      [null, 3, 1],
    ]);
  });

  test("仅含单年月份且无其他分组维度时，输出整洁的时间明细表", () => {
    const result = makeResult({
      columns: [
        { key: "bucket_idx", title: "期间", role: "time" },
        {
          key: "headcount",
          metric: "headcount",
          title: "在职人数",
          role: "measure",
          format: "integer",
          drilldown_available: true,
        },
      ],
      metadata: {
        as_of_month: "2026-03",
        time_context: {},
        observation_scopes: ["在职"],
        org_scope_summary: { kind: "all" },
        suppressed_count: 0,
        selection_scope: { anchor_bucket: 2 },
        duration_ms: 4,
        snapshot_fingerprint: "demo",
        buckets: [
          { from: "2026-01", to: "2026-01", kind: "primary" },
          { from: "2026-02", to: "2026-02", kind: "primary" },
          { from: "2026-03", to: "2026-03", kind: "primary" },
        ],
      },
      rows: [
        { bucket_idx: 0, headcount: 100 },
        { bucket_idx: 1, headcount: 110 },
        { bucket_idx: 2, headcount: 120 },
      ],
    });

    const compiled = compileTableLayout(result);
    assert.equal(compiled.layout.state, "applied");
    assert.deepEqual(
      compiled.table.columns.map((c) => c.label),
      ["期间", "在职人数"],
    );
    assert.deepEqual(compiled.table.rows, [
      ["2026-01", 100],
      ["2026-02", 110],
      ["2026-03", 120],
    ]);
  });
});

describe("显式列轴、稳定键表头与边界保护", () => {
  test("按声明顺序排列列轴，无时间维度时静默忽略 time", () => {
    const result = makeResult({
      columns: [
        { key: "bucket_idx", title: "期间", role: "time" },
        { key: "dept", title: "部门", role: "dimension" },
        { key: "band", title: "职级", role: "dimension" },
        {
          key: "headcount",
          metric: "headcount",
          title: "在职人数",
          role: "measure",
          format: "integer",
          drilldown_available: true,
        },
      ],
      rows: [
        { bucket_idx: 0, dept: "研发", band: "P6", headcount: 60 },
        { bucket_idx: 0, dept: "研发", band: "P7", headcount: 40 },
        { bucket_idx: 0, dept: "市场", band: "P6", headcount: 30 },
      ],
    });

    const compiled = compileTableLayout(result, [timeAxis, dimensionAxis("band"), metricsAxis]);
    assert.equal(compiled.layout.state, "applied");
    assert.deepEqual(
      compiled.table.columns.map((c) => c.headerPath),
      [
        [{ key: "row:0:dept", label: "部门" }],
        [
          { key: 'field:band:["string","P6"]', label: "P6" },
          { key: "metric:headcount", label: "在职人数" },
        ],
        [
          { key: 'field:band:["string","P7"]', label: "P7" },
          { key: "metric:headcount", label: "在职人数" },
        ],
      ],
    );
    assert.deepEqual(compiled.table.rows, [
      ["研发", 60, 40],
      ["市场", 30, null],
    ]);
  });

  test("名为 time 与 metrics 的维度按维度轴透视，与期间轴和指标轴互不混淆", () => {
    const result = makeResult({
      columns: [
        { key: "bucket_idx", title: "期间", role: "time" },
        { key: "time", title: "班次", role: "dimension" },
        { key: "metrics", title: "口径", role: "dimension" },
        {
          key: "headcount",
          metric: "headcount",
          title: "在职人数",
          role: "measure",
          format: "integer",
        },
      ],
      rows: [
        { bucket_idx: 0, time: "早班", metrics: "甲", headcount: 10 },
        { bucket_idx: 0, time: "晚班", metrics: "甲", headcount: 20 },
        { bucket_idx: 0, time: "早班", metrics: "乙", headcount: 30 },
      ],
    });

    const compiled = compileTableLayout(result, [dimensionAxis("metrics"), metricsAxis]);
    assert.equal(compiled.layout.state, "applied");
    assert.deepEqual(
      compiled.table.columns.map((c) => c.headerPath.map((part) => part.label)),
      [["班次"], ["甲", "在职人数"], ["乙", "在职人数"]],
    );
    assert.deepEqual(compiled.table.rows, [
      ["早班", 10, 30],
      ["晚班", 20, null],
    ]);
  });

  test("label_for 维度展示名称而非原始 ID，同名不同 ID 的列头键彼此独立不被误合并", () => {
    const result = makeResult({
      columns: [
        { key: "bucket_idx", title: "期间", role: "time" },
        { key: "org", title: "组织", role: "dimension" },
        { key: "dept_id", title: "部门", role: "dimension" },
        { key: "dept_name", label_for: "dept_id", title: "部门名称", role: "dimension" },
        {
          key: "headcount",
          metric: "headcount",
          title: "在职人数",
          role: "measure",
          format: "integer",
        },
      ],
      rows: [
        { bucket_idx: 0, org: "华东", dept_id: 101, dept_name: "产品部", headcount: 20 },
        { bucket_idx: 0, org: "华东", dept_id: 102, dept_name: "产品部", headcount: 35 },
      ],
    });

    const compiled = compileTableLayout(result, [dimensionAxis("dept_id"), metricsAxis]);
    assert.equal(compiled.layout.state, "applied");
    assert.equal(compiled.table.columns.length, 3);
    assert.equal(compiled.table.columns[1].headerPath[0].label, "产品部");
    assert.equal(compiled.table.columns[2].headerPath[0].label, "产品部");
    assert.notEqual(
      compiled.table.columns[1].headerPath[0].key,
      compiled.table.columns[2].headerPath[0].key,
    );
    assert.deepEqual(compiled.table.rows, [["华东", 20, 35]]);

    const flat = compileTableLayout(result);
    assert.deepEqual(flat.table.rows, [
      ["华东", "产品部", 20],
      ["华东", "产品部", 35],
    ]);
  });

  test("存在总计行时禁止业务维度放列轴，回退为明细表并给出中文提示；时间列轴正常映射总计", () => {
    const withSummary = makeResult({
      metadata: {
        as_of_month: "2026-02",
        time_context: {},
        observation_scopes: ["在职"],
        org_scope_summary: { kind: "all" },
        suppressed_count: 0,
        selection_scope: { anchor_bucket: 1 },
        duration_ms: 4,
        snapshot_fingerprint: "demo",
        buckets: [
          { from: "2026-01", to: "2026-01", kind: "primary" },
          { from: "2026-02", to: "2026-02", kind: "primary" },
        ],
      },
      rows: [
        { bucket_idx: 0, dept: "研发", headcount: 100 },
        { bucket_idx: 1, dept: "研发", headcount: 110 },
        { bucket_idx: 0, dept: "市场", headcount: 40 },
        { bucket_idx: 1, dept: "市场", headcount: 50 },
      ],
      summary_rows: [
        { bucket_idx: 0, dept: null, headcount: 140 },
        { bucket_idx: 1, dept: null, headcount: 160 },
      ],
    });

    const conflict = compileTableLayout(withSummary, [dimensionAxis("dept"), metricsAxis]);
    assert.equal(conflict.layout.state, "fallback");
    assert.equal(conflict.layout.reason, "summary_conflict");
    assert.equal(conflict.layout.message, "开启总计时业务维度不能留在列轴，已回退为明细表。");

    const ok = compileTableLayout(withSummary, [metricsAxis, timeAxis], {
      palette: SERIES_COLORS[0],
    });
    assert.equal(ok.layout.state, "applied");
    assert.deepEqual(ok.table.summaryRows, [["总计", 140, 160]]);
    // 总计行 140/160 不参与热力刻度范围，最大值为明细行最大值 110。
    assert.deepEqual(ok.table.shading?.scales.headcount, { min: 40, mid: 75, max: 110 });
    // 有列轴且着色的交叉表按热力矩阵渲染；未着色或回退为明细表时仍是普通表格。
    assert.equal(ok.table.layout, "matrix");
    assert.equal(compileTableLayout(withSummary, [metricsAxis, timeAxis]).table.layout, undefined);
    assert.equal(
      compileTableLayout(withSummary, [dimensionAxis("dept"), metricsAxis], {
        palette: SERIES_COLORS[0],
      }).table.layout,
      undefined,
    );
  });

  test("同一坐标出现多行时回退为明细长表，不静默覆盖也不二次聚合", () => {
    const duplicate = makeResult({
      metadata: {
        as_of_month: "2026-02",
        time_context: {},
        observation_scopes: ["在职"],
        org_scope_summary: { kind: "all" },
        suppressed_count: 0,
        selection_scope: { anchor_bucket: 1 },
        duration_ms: 4,
        snapshot_fingerprint: "demo",
        buckets: [
          { from: "2026-01", to: "2026-01", kind: "primary" },
          { from: "2026-02", to: "2026-02", kind: "primary" },
        ],
      },
      rows: [
        { bucket_idx: 0, dept: "研发", headcount: 100 },
        { bucket_idx: 0, dept: "研发", headcount: 105 },
      ],
    });

    const compiled = compileTableLayout(duplicate, [metricsAxis, timeAxis]);
    assert.equal(compiled.layout.state, "fallback");
    assert.equal(compiled.layout.reason, "duplicate_coordinate");
    assert.match(compiled.layout.message, /多条结果/);
    assert.equal(compiled.table.rows.length, 2);
  });

  test("叶子列数超过 240 时拒绝渲染并返回中文错误诊断", () => {
    const rows = Array.from({ length: PRESENTATION_LIMITS.maxTableLeafColumns + 1 }, (_, i) => ({
      bucket_idx: 0,
      dept: `部门${i}`,
      headcount: i + 1,
    }));
    const wide = makeResult({ rows });

    const compiled = compileTableLayout(wide, [dimensionAxis("dept"), metricsAxis]);
    assert.equal(compiled.layout.state, "error");
    assert.equal(compiled.layout.reason, "resource_limit");
    assert.equal(compiled.layout.leafColumns, PRESENTATION_LIMITS.maxTableLeafColumns + 1);
    assert.equal(compiled.table.columns.length, 0);
    assert.match(compiled.layout.message, /240/);
  });
});
