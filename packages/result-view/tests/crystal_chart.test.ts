import assert from "node:assert/strict";
import { test } from "node:test";
import type { CrystalBoxPayload, KernelCell, QuantityKind } from "@pa/kernel/protocol";
import { compileCrystalChart, compileCrystalMatrix } from "../src/compiler/crystal_chart.ts";

function basePayload(patch: Partial<CrystalBoxPayload>): CrystalBoxPayload {
  return {
    run_id: "run-ordered",
    view_spec: {
      id: "view_00000000",
      title: "职级结构",
      space: "official",
      metrics: [{ unit_id: "workforce_structure_by_level", version: "1" }],
    },
    trust_badge: "certified",
    unit_id: "workforce_structure_by_level",
    unit_version: "1",
    title: "职级结构",
    clock: { kind: "point", at: "2026-11" },
    publication_version: "v1",
    effective_watermarks: { employee_snapshot: "2026-11" },
    columns: [],
    rows: [],
    meta: {
      vintage: "v1",
      clock_points: ["2026-11"],
      effective_watermarks: { employee_snapshot: "2026-11" },
      censored_counts: [],
      suppressed_cell_count: 0,
    },
    narrative: {
      title: "职级结构",
      trust_badge: "certified",
      caliber: {
        metrics: [],
        scope: [],
        filters: [],
        time_and_org: "",
        notices: [],
        watermarks: [],
      },
      effective_dates: {},
      steps: [],
    },
    hybrid_unit: {
      id: "workforce_structure_by_level",
      title: "职级结构",
      version: "1",
      status: "certified",
      space: "certified",
      params: [],
      steps: [{ id: "s", op: "scan", source: "x", time: "at(clock)" }],
      output: "s",
    },
    params: {},
    param_defs: [],
    can_drilldown: true,
    ...patch,
  };
}

const sortedView = (
  column: string,
  direction: "asc" | "desc",
): NonNullable<CrystalBoxPayload["view_spec"]> => ({
  id: "rank",
  title: "排行",
  space: "personal",
  metrics: [{ unit_id: "active_headcount" }],
  sort: [{ column, direction }],
});

test("categorical rank and grouped bars honor ascending and secondary sorts with drilldown indices", () => {
  const payload = basePayload({
    view_spec: sortedView("active_headcount", "asc"),
    columns: [
      {
        key: "org",
        title: "组织",
        role: "dimension",
        scalar: "string",
        suppressible: false,
        ordered_values: ["B", "A", "C"],
      },
      {
        key: "active_headcount",
        title: "在职人数",
        role: "measure",
        scalar: "number",
        suppressible: false,
      },
    ],
    rows: ["A", "C", "B"].map((value, i) => ({
      org: { value },
      active_headcount: { value: i + 1 },
    })),
  });
  const rank = compileCrystalChart(payload)!.chart;
  assert.equal(rank.layout, "rank");
  assert.deepEqual(rank.categories, ["A", "C", "B"]);
  assert.deepEqual(rank.series[0]?.values, [1, 2, 3]);
  assert.deepEqual(
    rank.records?.points[0]?.map((p) => p?.row),
    [0, 1, 2],
  );
  const secondary = "voluntary_turnover_rate";
  const grouped = compileCrystalChart({
    ...payload,
    view_spec: {
      ...sortedView(secondary, "desc"),
      metrics: [{ unit_id: "active_headcount" }, { unit_id: "ytd_voluntary_turnover_rate" }],
    },
    columns: [
      { ...payload.columns[0]!, ordered_values: undefined },
      payload.columns[1]!,
      {
        key: secondary,
        title: "主动离职率",
        role: "measure",
        scalar: "number",
        quantity: "rate",
        suppressible: false,
      },
    ],
    rows: [1, 0, 2].map((index, i) => ({
      ...payload.rows[index]!,
      [secondary]: { value: 0.5 - i / 10 },
    })),
  })!.chart;
  assert.deepEqual(grouped.categories, ["C", "A", "B"]);
  assert.deepEqual(grouped.series[0]?.values, [2, 1, 3]);
  assert.deepEqual(grouped.series[1]?.values, [0.5, 0.4, 0.3]);
  assert.deepEqual(
    grouped.records?.points[1]?.map((p) => p?.row),
    [0, 1, 2],
  );
});

test("compileCrystalChart sorts categorical bars by ordered_values while preserving sourceRows indices", () => {
  const payload = basePayload({
    columns: [
      {
        key: "job_level_band",
        title: "职级",
        scalar: "string",
        role: "dimension",
        ordered_values: ["初级", "中级", "高级", "专家"],
        suppressible: false,
      },
      {
        key: "active_headcount",
        title: "在职人数",
        scalar: "number",
        role: "measure",
        quantity: "stock",
        suppressible: false,
      },
    ],
    // Deliberately scrambled row order (UTF-8 alphabetical order)
    rows: [
      { job_level_band: { value: "中级" }, active_headcount: { value: 838 } },
      { job_level_band: { value: "专家" }, active_headcount: { value: 137 } },
      { job_level_band: { value: "初级" }, active_headcount: { value: 420 } },
      { job_level_band: { value: "其他" }, active_headcount: { value: 12 } },
      { job_level_band: { value: "高级" }, active_headcount: { value: 580 } },
    ],
  });

  const compiled = compileCrystalChart(payload);
  assert.ok(compiled);
  assert.deepEqual(compiled.chart.categories, ["初级", "中级", "高级", "专家", "其他"]);
  assert.deepEqual(compiled.chart.series[0]?.values, [420, 838, 580, 137, 12]);
  // Original payload.rows indices preserved for click-to-drilldown!
  assert.deepEqual(
    compiled.chart.records?.points[0]?.map((p) => p?.row),
    [2, 0, 4, 1, 3],
  );
});

test("compileCrystalChart sorts multi-clock series legends by ordered_values", () => {
  const payload = basePayload({
    clock: { kind: "series", points: ["2026-10", "2026-11"] },
    meta: {
      vintage: "v1",
      clock_points: ["2026-10", "2026-11"],
      effective_watermarks: { employee_snapshot: "2026-11" },
      censored_counts: [],
      suppressed_cell_count: 0,
    },
    columns: [
      {
        key: "__clock_label",
        title: "观察时点",
        scalar: "string",
        role: "clock",
        suppressible: false,
      },
      {
        key: "job_level_band",
        title: "职级",
        scalar: "string",
        role: "dimension",
        ordered_values: ["初级", "中级", "高级"],
        suppressible: false,
      },
      {
        key: "active_headcount",
        title: "在职人数",
        scalar: "number",
        role: "measure",
        quantity: "stock",
        suppressible: false,
      },
    ],
    rows: [
      {
        __clock_label: { value: "2026-10" },
        job_level_band: { value: "高级" },
        active_headcount: { value: 50 },
      },
      {
        __clock_label: { value: "2026-10" },
        job_level_band: { value: "初级" },
        active_headcount: { value: 20 },
      },
      {
        __clock_label: { value: "2026-11" },
        job_level_band: { value: "高级" },
        active_headcount: { value: 55 },
      },
      {
        __clock_label: { value: "2026-11" },
        job_level_band: { value: "初级" },
        active_headcount: { value: 25 },
      },
    ],
  });

  const compiled = compileCrystalChart(payload);
  assert.ok(compiled);
  assert.deepEqual(
    compiled.chart.series.map((s) => s.name),
    ["初级", "高级"],
  );
});

test("compileCrystalChart defaults to primary_measure when multiple measures exist", () => {
  const payload = basePayload({
    primary_measure: "attrition_90d_rate",
    clock: { kind: "range", from: "2026-10", to: "2026-11", grain: "month" },
    meta: {
      clock_points: ["2026-10", "2026-11"],
      suppressed_cell_count: 0,
      censored_counts: [],
      effective_watermarks: {},
      vintage: "v1",
    },
    columns: [
      {
        key: "__clock_label",
        title: "观察时点",
        scalar: "string",
        role: "clock",
        suppressible: false,
      },
      {
        key: "organization_name",
        title: "组织",
        scalar: "string",
        role: "dimension",
        suppressible: false,
      },
      {
        key: "mature_hires",
        title: "成熟入职人数",
        scalar: "number",
        role: "measure",
        quantity: "flow",
        suppressible: false,
      },
      {
        key: "attrition_90d_rate",
        title: "入职 90 天流失率",
        scalar: "number",
        role: "measure",
        quantity: "rate",
        suppressible: false,
      },
    ],
    rows: [
      {
        __clock_label: { value: "2026-10" },
        organization_name: { value: "Org A" },
        mature_hires: { value: 100 },
        attrition_90d_rate: { value: 0.12 },
      },
      {
        __clock_label: { value: "2026-11" },
        organization_name: { value: "Org A" },
        mature_hires: { value: 110 },
        attrition_90d_rate: { value: 0.1 },
      },
    ],
  });
  const compiled = compileCrystalChart(payload);
  assert.ok(compiled);
  assert.equal(compiled.activeMeasureKey, "attrition_90d_rate");
  assert.equal(
    compileCrystalChart(payload, { measureKey: "mature_hires" })?.activeMeasureKey,
    "mature_hires",
  );
});

test("compileCrystalChart renders 29-org categorical rankings with Top-15 default, descending sort, full total, and showAll expand", () => {
  const rows = Array.from({ length: 29 }, (_, idx) => ({
    organization_name: { value: `事业部_${String(idx + 1).padStart(2, "0")}` },
    active_headcount: { value: (idx + 1) * 100 },
  }));
  const payload = basePayload({
    columns: [
      {
        key: "organization_name",
        title: "事业部",
        scalar: "string",
        role: "dimension",
        suppressible: false,
      },
      {
        key: "active_headcount",
        title: "在职人数",
        scalar: "number",
        role: "measure",
        quantity: "stock",
        suppressible: false,
      },
    ],
    rows,
    overall_row: { active_headcount: { value: 43500 } },
  });

  const top15 = compileCrystalChart(payload);
  assert.ok(top15);
  assert.equal(top15.chart.layout, "rank");
  assert.equal(top15.totalCategories, 29);
  assert.equal(top15.shownCategories, 15);
  assert.equal(top15.chart.categories.length, 15);
  assert.equal(top15.chart.categories[0], "事业部_29");
  assert.equal(top15.chart.series[0]?.values[0], 2900);
  // Safe additive stock total reflects all 29 rows: sum(1..29)*100 = 43500
  assert.equal(top15.chart.total?.value, 43500);

  const all29 = compileCrystalChart(payload, { showAllCategories: true });
  assert.ok(all29);
  assert.equal(all29.shownCategories, 29);
  assert.equal(all29.chart.categories.length, 29);
});

test("compileCrystalChart renders 29-org multi-month trend with Top-6 default and custom series picker", () => {
  const clocks = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
  const rows = [];
  for (const clk of clocks) {
    for (let i = 1; i <= 29; i++) {
      rows.push({
        __clock_label: { value: clk },
        organization_name: { value: `组织_${String(i).padStart(2, "0")}` },
        active_headcount: { value: i * 50 + clocks.indexOf(clk) * 10 },
      });
    }
  }
  const payload = basePayload({
    clock: { kind: "range", from: "2026-06", to: "2026-11", grain: "month" },
    meta: {
      vintage: "v1",
      clock_points: clocks,
      effective_watermarks: { employee_snapshot: "2026-11" },
      censored_counts: [],
      suppressed_cell_count: 0,
    },
    columns: [
      {
        key: "__clock_label",
        title: "观察时点",
        scalar: "string",
        role: "clock",
        suppressible: false,
      },
      {
        key: "organization_name",
        title: "组织",
        scalar: "string",
        role: "dimension",
        suppressible: false,
      },
      {
        key: "active_headcount",
        title: "在职人数",
        scalar: "number",
        role: "measure",
        quantity: "stock",
        suppressible: false,
      },
    ],
    rows,
  });

  const top6 = compileCrystalChart(payload);
  assert.ok(top6);
  assert.equal(top6.chart.form, "line");
  assert.equal(top6.allSeriesNames?.length, 29);
  assert.equal(top6.selectedSeriesNames?.length, 6);
  assert.equal(top6.selectedSeriesNames?.[0], "组织_29");

  const custom = compileCrystalChart(payload, { selectedSeries: ["组织_01", "组织_02"] });
  assert.ok(custom);
  assert.deepEqual(custom.selectedSeriesNames, ["组织_01", "组织_02"]);
  assert.deepEqual(
    custom.chart.series.map((s) => s.name),
    ["组织_01", "组织_02"],
  );
});

const trendPayload = (rows: CrystalBoxPayload["rows"], clocks: string[]) =>
  basePayload({
    clock: { kind: "range", from: clocks[0]!, to: clocks.at(-1)!, grain: "month" },
    meta: {
      vintage: "v1",
      clock_points: clocks,
      effective_watermarks: { employee_snapshot: clocks.at(-1)! },
      censored_counts: [],
      suppressed_cell_count: 0,
    },
    columns: [
      {
        key: "__clock_label",
        title: "观察时点",
        scalar: "string",
        role: "clock",
        suppressible: false,
      },
      {
        key: "organization_name",
        title: "组织",
        scalar: "string",
        role: "dimension",
        suppressible: true,
      },
      {
        key: "active_headcount",
        title: "在职人数",
        scalar: "number",
        role: "measure",
        quantity: "stock",
        suppressible: false,
      },
    ],
    rows,
  });

test("trend series are keyed by group identity, so hidden groups never merge or shadow a real one", () => {
  const clocks = ["2026-09", "2026-10", "2026-11"];
  const hidden = { value: null, suppressed: true as const };
  const point = (clock: string, org: KernelCell, headcount: number) => ({
    __clock_label: { value: clock },
    organization_name: org,
    active_headcount: { value: headcount },
  });
  const rows = [
    point("2026-09", { value: "研发" }, 100),
    point("2026-09", hidden, 7),
    point("2026-09", hidden, 9),
    point("2026-09", { value: "已隐藏" }, 40),
    point("2026-10", { value: "研发" }, 110),
    point("2026-10", hidden, 8),
    point("2026-10", { value: "已隐藏" }, 41),
    point("2026-11", { value: "研发" }, 120),
    point("2026-11", { value: "已隐藏" }, 42),
  ];
  const compiled = compileCrystalChart(trendPayload(rows, clocks));
  assert.ok(compiled);
  assert.equal(compiled.chart.form, "line");
  assert.deepEqual(
    compiled.chart.series.map((s) => [s.name, s.values]),
    [
      ["研发", [100, 110, 120]],
      ["已隐藏", [7, null, null]],
      ["已隐藏", [9, null, null]],
      ["已隐藏", [40, 41, 42]],
      ["已隐藏", [null, 8, null]],
    ],
  );
});

test("a crowded trend offers only named groups to the series picker", () => {
  const clocks = ["2026-10", "2026-11"];
  const rows = clocks.flatMap((clock, c) => [
    ...Array.from({ length: 10 }, (_, i) => ({
      __clock_label: { value: clock },
      organization_name: { value: `组织_${i}` },
      active_headcount: { value: (i + 1) * 10 + c },
    })),
    {
      __clock_label: { value: clock },
      organization_name: { value: null, suppressed: true as const },
      active_headcount: { value: 999 },
    },
  ]);
  const payload = trendPayload(rows, clocks);
  const top = compileCrystalChart(payload);
  assert.ok(top);
  assert.equal(top.allSeriesNames?.length, 10);
  assert.equal(new Set(top.allSeriesNames).size, 10);
  assert.ok(!top.allSeriesNames?.includes("已隐藏"));
  assert.deepEqual(top.selectedSeriesNames?.slice(0, 2), ["组织_9", "组织_8"]);

  const picked = compileCrystalChart(payload, {
    selectedSeries: ["已隐藏", "组织_0", "组织_0", "不存在"],
  });
  assert.ok(picked);
  assert.deepEqual(picked.selectedSeriesNames, ["组织_0"]);
});

test("compileCrystalMatrix pivots 2D cross-tab respecting ordered_values and preserving drilldown indices", () => {
  const payload = basePayload({
    columns: [
      {
        key: "organization_name",
        title: "事业部",
        scalar: "string",
        role: "dimension",
        suppressible: false,
      },
      {
        key: "job_level_band",
        title: "职级",
        scalar: "string",
        role: "dimension",
        ordered_values: ["初级", "中级", "高级"],
        suppressible: false,
      },
      {
        key: "active_headcount",
        title: "在职人数",
        scalar: "number",
        role: "measure",
        quantity: "stock",
        suppressible: false,
      },
    ],
    rows: [
      {
        organization_name: { value: "研发" },
        job_level_band: { value: "高级" },
        active_headcount: { value: 300 },
      },
      {
        organization_name: { value: "研发" },
        job_level_band: { value: "初级" },
        active_headcount: { value: 100 },
      },
      {
        organization_name: { value: "运营" },
        job_level_band: { value: "中级" },
        active_headcount: { value: 50 },
      },
      {
        organization_name: { value: "运营" },
        job_level_band: { value: "高级" },
        active_headcount: { value: 20 },
      },
    ],
  });

  assert.equal(compileCrystalChart(payload), null);
  const matrix = compileCrystalMatrix(payload);
  assert.ok(matrix);
  assert.deepEqual(matrix.colLabels, ["初级", "中级", "高级"]);
  assert.deepEqual(
    matrix.rows.map((r) => r.label),
    ["研发", "运营"],
  );
  assert.equal(matrix.rows[0]?.cells[0]?.cell?.value, 100);
  assert.equal(matrix.rows[0]?.cells[0]?.rowIndex, 1);
  assert.equal(matrix.rows[0]?.cells[2]?.cell?.value, 300);
  assert.equal(matrix.rows[0]?.cells[2]?.rowIndex, 0);
  assert.equal(matrix.rows[1]?.cells[0]?.rowIndex, -1);
  const sorted = compileCrystalMatrix({
    ...payload,
    view_spec: sortedView("active_headcount", "asc"),
    columns: [
      { ...payload.columns[0]!, ordered_values: ["研发", "运营"] },
      ...payload.columns.slice(1),
    ],
    rows: payload.rows.toReversed(),
  });
  assert.deepEqual(
    sorted?.rows.map((r) => r.label),
    ["运营", "研发"],
  );
  assert.equal(sorted?.rows[0]?.cells[2]?.rowIndex, 0);
});

test("律 7 · 图表和矩阵按主指标、次指标或维度双向排序时保留行序和下钻索引", () => {
  const rows = ["B", "C", "A"].map((value, i) => ({
    org: { value },
    band: { value: ["低", "高", "低"][i]! },
    people: { value: i + 1 },
    hires: { value: [3, 1, 2][i]! },
  }));
  const org = {
    key: "org",
    title: "组织",
    role: "dimension" as const,
    scalar: "string" as const,
    suppressible: false,
    ordered_values: ["A", "C", "B"],
  };
  const people = {
    key: "people",
    title: "人数",
    role: "measure" as const,
    scalar: "number" as const,
    suppressible: false,
  };
  const columns = [org, people, { ...people, key: "hires", title: "入职人数" }];
  const matrixColumns = [org, { ...org, key: "band", title: "档位" }, ...columns.slice(1)];
  for (const column of ["org", "people", "hires"] as const)
    for (const direction of ["asc", "desc"] as const) {
      const sorted = rows.toSorted((a, b) => (a[column].value < b[column].value ? -1 : 1));
      if (direction === "desc") sorted.reverse();
      const payload = basePayload({
        columns,
        rows: sorted,
        view_spec: sortedView(column, direction),
      });
      const chart = compileCrystalChart(payload)!.chart;
      const matrix = compileCrystalMatrix({ ...payload, columns: matrixColumns })!;
      const labels = sorted.map((r) => r.org.value);
      assert.deepEqual(chart.categories, labels);
      assert.deepEqual(
        matrix.rows.map((r) => r.label),
        labels,
      );
      assert.deepEqual(
        matrix.rows.map((r) => r.cells.find((c) => c.cell)?.rowIndex),
        [0, 1, 2],
      );
      assert.deepEqual(
        chart.records?.points[0]?.map((p) => p?.row),
        [0, 1, 2],
      );
      const top = {
        ...payload,
        rows: sorted.slice(0, 1),
        view_spec: { ...payload.view_spec!, limit: 1 },
      };
      assert.equal(compileCrystalChart(top), null);
      assert.equal(compileCrystalMatrix({ ...top, columns: matrixColumns }), null);
    }
});

const clockColumn = {
  key: "clock",
  title: "月份",
  role: "clock",
  scalar: "string",
  suppressible: false,
} as const;
const measures = (["stock", "flow", "rate", "duration", "flow"] as const).map((quantity, i) => ({
  key: `m${i}`,
  title: `指标${i}`,
  quantity,
  role: "measure" as const,
  scalar: "number" as const,
  suppressible: false,
}));
const trend = basePayload({
  primary_measure: "m4",
  columns: [clockColumn, ...measures],
  rows: ["2026-10", "2026-11"].map((value, i) => ({
    clock: { value },
    ...Object.fromEntries(measures.map((m, k) => [m.key, { value: i + k }])),
  })),
});
test("多时点先呈现主指标，超出容量或两个量纲后每项均可选", () => {
  const first = compileCrystalChart(trend)!;
  assert.equal(first.activeMeasureKey, "m4");
  assert.deepEqual(
    first.measureOptions.map((m) => m.key),
    ["m4", "m0", "m1", "m2", "m3"],
  );
  for (const m of measures) {
    const selected = compileCrystalChart(trend, { measureKey: m.key })!;
    assert.equal(selected.chart.series[0]?.name, m.title);
    assert.deepEqual(selected.measureOptions, first.measureOptions);
  }
  assert.equal(
    compileCrystalChart({ ...trend, columns: trend.columns.slice(0, 4) })?.measureOptions.length,
    3,
  );
});
test("存量与流量组合为双轴线柱，时长与存量各用独立刻度", () => {
  for (const other of [measures[1]!, measures[3]!]) {
    const chart = compileCrystalChart({
      ...trend,
      columns: [clockColumn, measures[0]!, other],
    })!.chart;
    assert.deepEqual(
      chart.series.map((item) => [item.mark, item.axis]),
      [
        ["line", 0],
        [other.quantity === "flow" ? "bar" : "line", 1],
      ],
    );
    assert.deepEqual(
      chart.axes.map((axis) => axis.title),
      ["指标0", other.title],
    );
    assert.deepEqual(
      chart.axes.map((axis) => axis.color),
      chart.series.map((item) => item.color),
    );
    assert.notEqual(chart.axes[0]?.color, chart.axes[1]?.color);
  }
});

const orgColumn = {
  key: "org",
  title: "组织",
  role: "dimension",
  scalar: "string",
  suppressible: false,
} as const;
const measureColumn = (key: string, title: string, quantity?: QuantityKind) =>
  ({ key, title, quantity, role: "measure", scalar: "number", suppressible: true }) as const;

function comparisonOf(
  kind: NonNullable<CrystalBoxPayload["comparison"]>["kind"],
  deltas: { key: Record<string, string>; clock?: string; current: number; reference: number }[],
  measure = "hc",
): NonNullable<CrystalBoxPayload["comparison"]> {
  return {
    kind,
    current_label: "2026-11",
    reference_label: kind === "peer" ? "华东大区" : "2025-11",
    comparable: true,
    formula: "current - reference",
    reference_run_id: "run-ref",
    reference_clock: { kind: "point", at: "2025-11" },
    reference_row_count: deltas.length,
    suppressed_delta_count: 0,
    deltas: deltas.map((d) => ({
      key_values: d.key,
      measure_key: measure,
      measure_title: "在职人数",
      quantity: "stock",
      diff: d.current - d.reference,
      pct_change: (d.current - d.reference) / d.reference,
      current_value: d.current,
      reference_value: d.reference,
      ...(d.clock && { clock_label: d.clock }),
    })),
  };
}

test("图元律 · 单个流量随时间成柱，存量与比率成线", () => {
  const over = (quantity: (typeof measures)[number]["quantity"]) =>
    compileCrystalChart(
      basePayload({
        columns: [clockColumn, measureColumn("m", "指标", quantity)],
        rows: ["2026-09", "2026-10", "2026-11"].map((value, i) => ({
          clock: { value },
          m: { value: i + 1 },
        })),
        meta: { ...basePayload({}).meta, clock_points: ["2026-09", "2026-10", "2026-11"] },
      }),
    )!.chart;
  assert.deepEqual([over("flow").form, over("flow").series[0]?.mark], ["bar", "bar"]);
  assert.deepEqual([over("stock").form, over("stock").series[0]?.mark], ["line", "line"]);
  assert.deepEqual([over("rate").form, over("rate").series[0]?.mark], ["line", "line"]);
  assert.deepEqual(over("rate").axes, [{ title: "指标（%）", quantity: "rate" }]);
  assert.deepEqual(over("flow").latest, { index: 2, label: "2026-11" });
});

test("图元律 · 双量纲分类图以柱为主、点为次，每条轴写明单位；共轴多系列用中性轴", () => {
  const payload = basePayload({
    columns: [
      orgColumn,
      measureColumn("hc", "在职人数", "stock"),
      measureColumn("rate", "离职率", "rate"),
    ],
    rows: ["A", "B", "C"].map((value, i) => ({
      org: { value },
      hc: { value: 100 - i },
      rate: { value: 0.1 + i / 100 },
    })),
  });
  const dual = compileCrystalChart(payload)!.chart;
  assert.equal(dual.layout, "cartesian");
  assert.equal(dual.form, "bar");
  assert.deepEqual(
    dual.series.map((item) => [item.name, item.mark, item.axis]),
    [
      ["在职人数", "bar", 0],
      ["离职率", "point", 1],
    ],
  );
  assert.deepEqual(dual.axes, [
    { title: "在职人数", quantity: "stock", color: dual.series[0]!.color },
    { title: "离职率（%）", quantity: "rate", color: dual.series[1]!.color },
  ]);

  const shared = compileCrystalChart({
    ...payload,
    columns: [
      orgColumn,
      measureColumn("hc", "在职人数", "stock"),
      measureColumn("fte", "全职当量", "stock"),
    ],
    rows: payload.rows.map((row) => ({ ...row, fte: { value: 90 } })),
  })!.chart;
  assert.deepEqual(shared.axes, [{ title: "存量", quantity: "stock" }]);
  assert.ok(shared.series.every((item) => item.mark === "bar" && item.axis === 0));
});

test("对比编码律 · 趋势对比：当期在前、对照随后并指回当期，图例取对比双方的名称", () => {
  const clocks = ["2026-09", "2026-10", "2026-11"];
  for (const kind of ["yoy", "mom", "peer", "baseline", "latest", "run"] as const) {
    const comparison = comparisonOf(
      kind,
      clocks.map((clock, i) => ({ key: {}, clock, current: 100 + i, reference: 90 + i })),
    );
    const chart = compileCrystalChart(
      basePayload({
        columns: [clockColumn, measureColumn("hc", "在职人数", "stock")],
        rows: clocks.map((value, i) => ({ clock: { value }, hc: { value: 100 + i } })),
        meta: { ...basePayload({}).meta, clock_points: clocks },
        comparison,
      }),
    )!.chart;
    assert.deepEqual(
      chart.series.map((item) => [item.name, item.pair, item.mark, item.values]),
      [
        ["在职人数", undefined, "line", [100, 101, 102]],
        [comparison.reference_label, 0, "line", [90, 91, 92]],
      ],
      kind,
    );
    assert.deepEqual(chart.comparison, {
      current: "2026-11",
      reference: comparison.reference_label,
    });
    assert.notEqual(chart.series[1]!.color, chart.series[0]!.color);
    assert.equal(chart.series[0]!.deltas?.length, 3);
    assert.deepEqual(chart.axes, [{ title: "在职人数", quantity: "stock" }]);
    assert.deepEqual(chart.records?.points[1], [null, null, null]);
  }
});

test("对比编码律 · 分类对比默认成对柱；超过 12 组自动改为差值排行，读者可切回", () => {
  const groups = (count: number) => Array.from({ length: count }, (_, i) => `组织${i + 1}`);
  const payload = (count: number) =>
    basePayload({
      columns: [orgColumn, measureColumn("hc", "在职人数", "stock")],
      rows: groups(count).map((value, i) => ({ org: { value }, hc: { value: 100 - i } })),
      comparison: comparisonOf(
        "yoy",
        groups(count).map((org, i) => ({ key: { org }, current: 100 - i, reference: 95 + i })),
      ),
    });

  const paired = compileCrystalChart(payload(4))!;
  assert.equal(paired.deltaOnly, false);
  assert.equal(paired.chart.layout, "cartesian");
  assert.deepEqual(
    paired.chart.series.map((item) => [item.name, item.mark, item.pair]),
    [
      ["在职人数", "bar", undefined],
      ["2025-11", "bar", 0],
    ],
  );
  assert.deepEqual(paired.chart.series[1]!.values, [95, 96, 97, 98]);

  const crowded = compileCrystalChart(payload(13))!;
  assert.equal(crowded.deltaOnly, true);
  assert.equal(crowded.chart.layout, "rank");
  assert.equal(crowded.chart.series.length, 1);
  assert.equal(crowded.chart.series[0]!.deltaOnly, true);
  assert.equal(crowded.chart.series[0]!.name, "在职人数 · 差值");
  assert.deepEqual(crowded.chart.series[0]!.values.slice(0, 3), [5, 3, 1]);
  assert.equal(crowded.chart.total, undefined);
  assert.deepEqual(crowded.chart.comparison, { current: "2026-11", reference: "2025-11" });

  assert.equal(compileCrystalChart(payload(13), { deltaOnly: false })!.chart.layout, "cartesian");
  assert.equal(compileCrystalChart(payload(4), { deltaOnly: true })!.chart.layout, "rank");
  assert.equal(compileCrystalChart({ ...payload(4), comparison: undefined })!.deltaOnly, undefined);
});

test("治理图层 · 受保护单元格在模型中与缺失分开标记，且不可下钻", () => {
  const chart = compileCrystalChart(
    basePayload({
      columns: [clockColumn, measureColumn("hc", "在职人数", "stock")],
      rows: [
        { clock: { value: "2026-09" }, hc: { value: 12 } },
        { clock: { value: "2026-10" }, hc: { value: null, suppressed: true } },
        { clock: { value: "2026-11" }, hc: { value: null } },
        { clock: { value: "2026-12" }, hc: { value: 15 } },
      ],
      meta: {
        ...basePayload({}).meta,
        clock_points: ["2026-09", "2026-10", "2026-11", "2026-12"],
      },
    }),
  )!.chart;
  assert.deepEqual(chart.series[0]!.values, [12, null, null, 15]);
  assert.deepEqual(chart.series[0]!.suppressed, [false, true, false, false]);
  assert.deepEqual(
    chart.records?.points[0]?.map((point) => point?.row ?? null),
    [0, null, null, 3],
  );
});

test("治理图层 · 未满观察窗的时点进入 censored，最新读数落在最后一个已满期时点", () => {
  const clocks = ["2026-08", "2026-09", "2026-10", "2026-11"];
  const chart = compileCrystalChart(
    basePayload({
      columns: [clockColumn, measureColumn("rate", "留存率", "rate")],
      rows: clocks.map((value, i) => ({ clock: { value }, rate: { value: 0.9 - i / 10 } })),
      meta: {
        ...basePayload({}).meta,
        clock_points: clocks,
        censored_counts: [
          { node_id: "n", clock_label: "2026-10", count: 3, amount: 90, unit: "day" },
          {
            node_id: "n",
            clock_label: "2026-11",
            count: null,
            suppressed: true,
            amount: 90,
            unit: "day",
          },
          { node_id: "n", clock_label: "2026-09", count: 0, amount: 90, unit: "day" },
          { node_id: "n", clock_label: "2025-01", count: 9, amount: 90, unit: "day" },
        ],
      },
    }),
  )!.chart;
  assert.deepEqual(chart.censored, ["2026-10", "2026-11"]);
  assert.deepEqual(chart.latest, { index: 1, label: "2026-09" });
});

test("治理图层 · 排行的整体参照：可加量给合计，其余量纲（含未标注）给整体基准", () => {
  const ranked = (quantity: QuantityKind | undefined) =>
    compileCrystalChart(
      basePayload({
        columns: [orgColumn, measureColumn("m", "指标", quantity)],
        rows: ["A", "B", "C"].map((value, i) => ({ org: { value }, m: { value: 3 - i } })),
        overall_row: { org: { value: null }, m: { value: 6 } },
      }),
    )!.chart.total;
  assert.deepEqual(ranked("stock"), { value: 6, label: "合计", kind: "sum" });
  assert.deepEqual(ranked("flow"), { value: 6, label: "合计", kind: "sum" });
  for (const quantity of ["rate", "duration", "ordinal", undefined] as const)
    assert.deepEqual(ranked(quantity), { value: 6, label: "整体基准", kind: "benchmark" });
});
