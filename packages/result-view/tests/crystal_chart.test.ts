import { drawn } from "./_plot.ts";
import { resolveStagePresentation } from "../src/compiler/stage_presentation.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CrystalBoxPayload, KernelCell, QuantityKind } from "@pa/kernel/protocol";
import { compileCrystalChart, compileCrystalMatrix } from "../src/compiler/crystal_chart.ts";
import { readoutModel } from "../src/compiler/readout.ts";
import type { ChartModel } from "../src/components/ViewModels.ts";
import { define } from "./_reading.ts";

function optionsOf(payload: CrystalBoxPayload) {
  const { measureControl } = resolveStagePresentation(payload);
  assert.ok(measureControl.kind === "create_plot" || measureControl.kind === "chart_measure");
  return measureControl.options.map((m) => m.key);
}

const labelsOf = (chart: ChartModel) => chart.categories.map((c) => c.label);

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
    title: "职级结构",
    clock: { kind: "point", at: "2026-11" },
    publication_version: "v1",
    effective_watermarks: { employee_snapshot: "2026-11" },
    rows: [],
    meta: {
      vintage: "v1",
      clock_points: ["2026-11"],
      effective_watermarks: { employee_snapshot: "2026-11" },
      suppressed_cell_count: 0,
    },
    reading: define([]),
    run_facts: {
      bound_params: {},
      clock_points: ["2026-11"],
      watermarks: [],
      view_filters: [],
      gates: [],
    },
    ...patch,
    columns: (patch.columns ?? []).map((c) =>
      c.role === "measure" ? { ...c, drilldown: { kind: "records", dimensions: [] } } : c,
    ),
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
  const ordered = compileCrystalChart(payload)!.chart;
  assert.equal(ordered.layout, "cartesian");
  assert.deepEqual(labelsOf(ordered), ["A", "C", "B"]);
  assert.deepEqual(ordered.series[0]?.values, [1, 2, 3]);
  assert.deepEqual(
    ordered.records?.points[0]?.map((p) => p?.row),
    [0, 1, 2],
  );
  const rank = compileCrystalChart(payload, {
    plot: { kind: "rank", measure: "active_headcount" },
  })!.chart;
  assert.equal(rank.layout, "rank");
  assert.deepEqual(labelsOf(rank), ["A", "C", "B"]);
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
  assert.deepEqual(labelsOf(grouped), ["C", "A", "B"]);
  assert.deepEqual(grouped.records?.points[1], [null, null, null]);
  assert.deepEqual(grouped.series[0]?.values, [2, 1, 3]);
  assert.deepEqual(grouped.series[1]?.values, [0.5, 0.4, 0.3]);
  assert.deepEqual(Object.keys(grouped.records!), ["points"]);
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
  assert.deepEqual(labelsOf(compiled.chart), ["初级", "中级", "高级", "专家", "其他"]);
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
  assert.equal(compiled.chart.ranked, undefined);

  const [clock, level, measure] = payload.columns;
  const unordered = compileCrystalChart({
    ...payload,
    columns: [clock!, { ...level!, ordered_values: undefined }, measure!],
  });
  assert.equal(unordered?.chart.ranked, true);
});

test("compileCrystalChart defaults to primary_measure when multiple measures exist", () => {
  const payload = basePayload({
    primary_measure: "attrition_90d_rate",
    clock: { kind: "range", from: "2026-10", to: "2026-11", grain: "month" },
    meta: {
      clock_points: ["2026-10", "2026-11"],
      suppressed_cell_count: 0,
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
  assert.deepEqual(drawn(compiled), ["attrition_90d_rate"]);
  assert.deepEqual(
    drawn(
      compileCrystalChart(payload, {
        plot: { kind: "series", layers: [{ measure: "mature_hires" }] },
      }),
    ),
    ["mature_hires"],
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
  assert.equal(top15.chart.categories[0]?.label, "事业部_29");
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
  assert.equal(top6.allSeriesOptions?.length, 29);
  assert.equal(top6.chart.series.length, 6);
  assert.equal(top6.chart.series[0]?.name, "组织_29");

  const custom = compileCrystalChart(payload, { selectedSeries: ["组织_01", "组织_02"] });
  assert.ok(custom);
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
  assert.equal(top.allSeriesOptions?.length, 10);
  assert.equal(new Set(top.allSeriesOptions?.map((group) => group.label)).size, 10);
  assert.ok(!top.allSeriesOptions?.map((group) => group.label)?.includes("已隐藏"));
  assert.deepEqual(top.chart.series.map((series) => series.name).slice(0, 2), ["组织_9", "组织_8"]);

  const picked = compileCrystalChart(payload, {
    selectedSeries: ["已隐藏", "组织_0", "组织_0", "不存在"],
  });
  assert.ok(picked);
  assert.deepEqual(
    picked.chart.series.map((series) => series.name),
    ["组织_0"],
  );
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
  assert.deepEqual(
    matrix.columns.map((c) => c.label),
    ["初级", "中级", "高级"],
  );
  assert.deepEqual(
    matrix.rows.map((r) => r.category.label),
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
    sorted?.rows.map((r) => r.category.label),
    ["运营", "研发"],
  );
  assert.equal(sorted?.rows[0]?.cells[2]?.rowIndex, 0);
});

test("一个维度从属于另一个时没有交叉可看，不画矩阵；只剩一个上级分组时仍可并排比较", () => {
  const dimension = { role: "dimension", scalar: "string", suppressible: false } as const;
  const cell = (org: string, dept: string, people: number) => ({
    org: { value: org },
    dept: { value: dept },
    people: { value: people },
  });
  const rows = [cell("研发", "平台", 3), cell("研发", "算法", 2), cell("运营", "客服", 1)];
  const matrixOf = (shown: typeof rows, order: ("org" | "dept")[] = ["org", "dept"]) =>
    compileCrystalMatrix(
      basePayload({
        columns: [
          ...order.map((key) => ({ ...dimension, key, title: key })),
          { key: "people", title: "人数", role: "measure", scalar: "number", suppressible: false },
        ],
        rows: shown,
      }),
    );
  assert.equal(matrixOf(rows), null);
  assert.equal(matrixOf(rows, ["dept", "org"]), null);
  assert.equal(matrixOf(rows.slice(0, 2))?.rows.length, 1);
  assert.equal(matrixOf([...rows, cell("运营", "平台", 1)])?.rows.length, 2);
});

test("律 7 · 图表和矩阵按主指标、次指标或维度双向排序时保留行序和下钻索引", () => {
  const rows = ["B", "C", "A"].map((value, i) => ({
    org: { value },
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
      const crossed = sorted.flatMap((row) =>
        ["低", "高"].map((value) => ({ ...row, band: { value } })),
      );
      const matrix = compileCrystalMatrix({ ...payload, columns: matrixColumns, rows: crossed })!;
      const labels = sorted.map((r) => r.org.value);
      assert.deepEqual(labelsOf(chart), labels);
      assert.deepEqual(
        matrix.rows.map((r) => r.category.label),
        labels,
      );
      assert.deepEqual(
        matrix.rows.map((r) => r.cells.map((c) => c.rowIndex)),
        [
          [0, 1],
          [2, 3],
          [4, 5],
        ],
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
  assert.deepEqual(drawn(first), ["m4"]);
  assert.deepEqual(optionsOf(trend), ["m4", "m0", "m1", "m2", "m3"]);
  for (const m of measures) {
    const selected = compileCrystalChart(trend, {
      plot: { kind: "series", layers: [{ measure: m.key }] },
    })!;
    assert.equal(selected.chart.series[0]?.name, m.title);
    assert.deepEqual(drawn(selected), [m.key]);
  }
  assert.equal(optionsOf({ ...trend, columns: trend.columns.slice(0, 4) }).length, 3);
});
test("画在一起的指标也可以只画一项，画了哪些都如实给出", () => {
  const pair = { ...trend, columns: trend.columns.slice(0, 3) };
  const together = compileCrystalChart(pair)!;
  const keys = measures.slice(0, 2).map((m) => m.key);
  assert.equal(keys.length, 2);
  assert.deepEqual(drawn(together), keys);
  const one = compileCrystalChart(pair, {
    plot: { kind: "series", layers: [{ measure: keys[1]! }] },
  })!;
  assert.deepEqual(drawn(one), [keys[1]]);

  const blank = {
    ...pair,
    rows: pair.rows.map((row) => ({ ...row, [keys[1]!]: { value: null } })),
  };
  assert.deepEqual(drawn(compileCrystalChart(blank)), [keys[0]]);
  const all = compileCrystalChart(trend)!;
  assert.deepEqual(drawn(all), ["m4"]);
});
test("并列柱沿用结果的行序，只画一项才按它从高到低排", () => {
  const payload = basePayload({
    columns: [
      { key: "org", title: "组织", role: "dimension", scalar: "string", suppressible: false },
      measures[0]!,
      measures[1]!,
    ],
    rows: [1, 3, 2].map((value, i) => ({
      org: { value: ["A", "B", "C"][i]! },
      [measures[0]!.key]: { value },
      [measures[1]!.key]: { value: 9 },
    })),
  });
  assert.deepEqual(labelsOf(compileCrystalChart(payload)!.chart), ["A", "B", "C"]);
  assert.deepEqual(
    labelsOf(
      compileCrystalChart(payload, { plot: { kind: "rank", measure: measures[0]!.key } })!.chart,
    ),
    ["B", "C", "A"],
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
    measure_pairs: [
      {
        current: { key: measure, title: "在职人数" },
        reference: { key: measure, title: "在职人数" },
      },
    ],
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

test("单位贯穿图例、双轴、读数与对照系列，绘制和排序保留原值", () => {
  const books = {
    ...measureColumn("books", "借阅量", "flow"),
    value_unit: { symbol: "册", scale: "万" },
  } as const;
  const average = {
    ...measureColumn("average", "人均借阅量", "rate"),
    value_unit: { symbol: "册/人" },
  };
  const payload = basePayload({
    columns: [orgColumn, books, average],
    rows: ["A", "B"].map((value, i) => ({
      org: { value },
      books: { value: 32500 + i },
      average: { value: 5 + i },
    })),
  });
  const { chart } = compileCrystalChart(payload)!;
  assert.deepEqual(
    chart.axes.map((axis) => axis.title),
    ["借阅量（万册）", "人均借阅量（册/人）"],
  );
  assert.deepEqual(chart.series[0]?.values, [32500, 32501]);
  assert.deepEqual(
    readoutModel(chart, 0).rows.map(({ name, value }) => [name, value]),
    [
      ["借阅量（万册）", "3.25"],
      ["人均借阅量（册/人）", "5"],
    ],
  );
  const comparison = comparisonOf(
    "yoy",
    payload.rows.map((row) => ({
      key: { org: String(row.org!.value) },
      current: Number(row.books!.value),
      reference: 30000,
    })),
    books.key,
  );
  comparison.deltas = comparison.deltas.map((d) => ({
    ...d,
    quantity: books.quantity,
    value_unit: books.value_unit,
  }));
  const compared = compileCrystalChart({
    ...payload,
    columns: [orgColumn, books],
    comparison,
  })!.chart;
  assert.deepEqual(
    compared.series.map((s) => s.value_unit),
    [books.value_unit, books.value_unit],
  );
  assert.equal(readoutModel(compared, 0).rows[0]?.compared?.reference, "3");
  assert.equal(readoutModel(compared, 0).rows[0]?.compared?.diff, "+0.25");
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
  assert.equal(dual.form, "combo");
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
  assert.equal(paired.plot.kind, "series");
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
  assert.deepEqual(crowded.plot, { kind: "rank", measure: "hc", value: "delta" });
  assert.equal(crowded.chart.layout, "rank");
  assert.equal(crowded.chart.series.length, 1);
  assert.equal(crowded.chart.series[0]!.deltaOnly, true);
  assert.equal(crowded.chart.series[0]!.name, "在职人数 · 差值");
  assert.deepEqual(crowded.chart.series[0]!.values.slice(0, 3), [-19, -17, -15]);
  assert.equal(crowded.chart.total, undefined);
  assert.deepEqual(crowded.chart.comparison, { current: "2026-11", reference: "2025-11" });

  assert.equal(
    compileCrystalChart(payload(13), {
      plot: { kind: "series", layers: [{ measure: "hc", mark: "bar" }] },
    })!.chart.layout,
    "cartesian",
  );
  assert.equal(
    compileCrystalChart(payload(4), { plot: { kind: "rank", measure: "hc", value: "delta" } })!
      .chart.layout,
    "rank",
  );
  assert.equal(
    compileCrystalChart({ ...payload(4), comparison: undefined })!.chart.series[0]!.deltaOnly,
    undefined,
  );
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

test("治理图层 · 未满观察期的时点进入 censored，最新读数落在最后一个已满期时点", () => {
  const clocks = ["2026-08", "2026-09", "2026-10", "2026-11"];
  const chart = compileCrystalChart(
    basePayload({
      columns: [clockColumn, measureColumn("rate", "留存率", "rate")],
      rows: clocks.map((value, i) => ({ clock: { value }, rate: { value: 0.9 - i / 10 } })),
      meta: {
        ...basePayload({}).meta,
        clock_points: clocks,
      },
      run_facts: {
        ...basePayload({}).run_facts,
        gates: [
          {
            kind: "censored",
            columns: ["rate"],
            k: 3,
            unit: "day",
            amount: 90,
            excluded: [
              { clock_label: "2026-10", count: 3 },
              { clock_label: "2026-11", count: null },
              { clock_label: "2025-01", count: 9 },
            ],
          },
        ],
      },
    }),
  )!.chart;
  assert.deepEqual(chart.censored, ["2026-10", "2026-11"]);
  assert.deepEqual(chart.latest, { index: 1, label: "2026-09" });
});

test("并列两届留存率时，一届未满观察期不会给另一届打星或截短尾段", () => {
  const clocks = ["2026-10", "2026-11"];
  const payload = basePayload({
    columns: [
      clockColumn,
      measureColumn("older", "2024 届", "rate"),
      measureColumn("newer", "2025 届", "rate"),
    ],
    rows: clocks.map((value) => ({
      clock: { value },
      older: { value: 0.9 },
      newer: { value: 0.8 },
    })),
    meta: { ...basePayload({}).meta, clock_points: clocks },
    run_facts: {
      ...basePayload({}).run_facts,
      clock_points: clocks,
      gates: [
        {
          kind: "censored",
          columns: ["newer"],
          amount: 12,
          unit: "month",
          k: 0,
          excluded: [
            { clock_label: "2026-10", count: 75 },
            { clock_label: "2026-11", count: 36 },
          ],
        },
      ],
    },
  });
  const combined = compileCrystalChart(payload)!.chart;
  assert.equal(combined.censored, undefined);
  assert.deepEqual(
    combined.series.map((s) => s.censored),
    [[], clocks],
  );
  assert.equal(combined.latest?.label, "2026-11");
  const single = (measure: string) =>
    compileCrystalChart(payload, { plot: { kind: "series", layers: [{ measure }] } })!.chart;
  assert.equal(single("older").censored, undefined);
  assert.deepEqual(single("newer").censored, clocks);
});
test("治理图层 · 排行的整体参照：可加量列全时给合计、只列出一部分时给整体，其余量纲（含未标注）给整体基准", () => {
  const ranked = (quantity: QuantityKind | undefined, limit?: number) =>
    compileCrystalChart(
      basePayload({
        view_spec: { ...basePayload({}).view_spec, ...(limit === undefined ? {} : { limit }) },
        columns: [orgColumn, measureColumn("m", "指标", quantity)],
        rows: ["A", "B", "C"].map((value, i) => ({ org: { value }, m: { value: 3 - i } })),
        overall_row: { org: { value: null }, m: { value: 6 } },
      }),
    )!.chart.total;
  assert.deepEqual(ranked("stock"), { value: 6, label: "合计", kind: "sum" });
  assert.deepEqual(ranked("flow"), { value: 6, label: "合计", kind: "sum" });
  assert.deepEqual(ranked("stock", 3), { value: 6, label: "整体", kind: "sum" });
  for (const quantity of ["rate", "duration", "ordinal", undefined] as const)
    assert.deepEqual(ranked(quantity), { value: 6, label: "整体基准", kind: "benchmark" });
});

const HIDDEN: KernelCell = { value: null, suppressed: true };
const keysOf = (categories: readonly { key: string }[]) => categories.map((c) => c.key);

test("类目身份 · 多个受保护的维度单元格各成一类，不与彼此、空值或同名取值混同", () => {
  const cells: KernelCell[] = [
    HIDDEN,
    { value: "研发" },
    HIDDEN,
    { value: null },
    { value: "已隐藏" },
    { value: "未分类" },
  ];
  const payload = basePayload({
    columns: [orgColumn, measureColumn("hc", "在职人数", "stock")],
    rows: cells.map((org, i) => ({ org, hc: { value: 60 - i } })),
  });
  const { chart } = compileCrystalChart(payload)!;
  assert.deepEqual(
    chart.categories.map((c) => [c.label, c.raw, c.suppressed ?? false]),
    [
      ["已隐藏", null, true],
      ["研发", "研发", false],
      ["已隐藏", null, true],
      ["未分类", null, false],
      ["已隐藏", "已隐藏", false],
      ["未分类", "未分类", false],
    ],
  );
  assert.equal(new Set(keysOf(chart.categories)).size, cells.length);
  assert.deepEqual(chart.series[0]!.values, [60, 59, 58, 57, 56, 55]);

  for (const twin of [{ value: "研发" }, { value: null }])
    assert.equal(
      compileCrystalChart({ ...payload, rows: [...payload.rows, { org: twin, hc: { value: 1 } }] }),
      null,
      "两行说同一个组时退回表格",
    );
});

test("类目身份 · 透视表的行与列各自容纳多个受保护的分组，同一格出现两次时退回表格", () => {
  const levelColumn = { ...orgColumn, key: "level", title: "职级" };
  const payload = basePayload({
    columns: [orgColumn, levelColumn, measureColumn("hc", "在职人数", "stock")],
    rows: [
      { org: { value: "研发" }, level: { value: "P5" }, hc: { value: 10 } },
      { org: { value: "研发" }, level: { value: "P6" }, hc: { value: 20 } },
      { org: HIDDEN, level: { value: "P5" }, hc: { value: 5 } },
      { org: HIDDEN, level: { value: "P5" }, hc: { value: 4 } },
      { org: { value: null }, level: HIDDEN, hc: { value: 3 } },
    ],
  });
  const matrix = compileCrystalMatrix(payload)!;
  assert.deepEqual(
    matrix.rows.map(({ category }) => [category.label, category.raw, !!category.suppressed]),
    [
      ["研发", "研发", false],
      ["已隐藏", null, true],
      ["已隐藏", null, true],
      ["未分类", null, false],
    ],
  );
  assert.deepEqual(
    matrix.columns.map((c) => c.label),
    ["P5", "P6", "已隐藏"],
  );
  assert.deepEqual(
    matrix.rows.map(({ cells }) => cells.map(({ rowIndex }) => rowIndex)),
    [
      [0, 1, -1],
      [2, -1, -1],
      [3, -1, -1],
      [-1, -1, 4],
    ],
  );
  assert.equal(
    compileCrystalMatrix({ ...payload, rows: [...payload.rows, payload.rows[0]!] }),
    null,
  );
});

const PAIR = [measureColumn("hc", "在职人数", "stock"), measureColumn("exit", "离职人数", "flow")];

test("画不成趋势时保住读者的选择器：换成稀疏指标或稀疏分组后仍可换回", () => {
  const clocks = ["2026-10", "2026-11"];
  const meta = { ...basePayload({}).meta, clock_points: clocks };
  const point = (clock: string, org: string, hc: number, exit: KernelCell) => ({
    clock: { value: clock },
    org: { value: org },
    hc: { value: hc },
    exit,
  });
  const grouped = basePayload({
    meta,
    columns: [clockColumn, orgColumn, ...PAIR],
    rows: [
      point("2026-10", "A", 10, HIDDEN),
      point("2026-10", "B", 20, HIDDEN),
      point("2026-11", "A", 11, { value: 1 }),
      point("2026-11", "B", 21, { value: null }),
    ],
  });
  assert.equal(compileCrystalChart(grouped)!.undrawable, undefined);
  const sparse = compileCrystalChart(grouped, {
    plot: { kind: "series", layers: [{ measure: "exit" }] },
  })!;
  assert.equal(sparse.undrawable, "one_clock");
  assert.deepEqual(drawn(sparse), ["exit"]);
  assert.deepEqual(optionsOf(grouped), ["hc", "exit"]);
  const silent = {
    ...grouped,
    rows: grouped.rows.map((row) => ({ ...row, exit: HIDDEN })),
  };
  assert.equal(
    compileCrystalChart(silent, { plot: { kind: "series", layers: [{ measure: "exit" }] } })!
      .undrawable,
    "no_readings",
  );
  // With nothing to pick instead, the result is a table and offers no chart.
  const lone = { ...grouped, columns: [clockColumn, orgColumn, PAIR[1]!] };
  assert.equal(compileCrystalChart(lone), null);

  const compared = {
    ...grouped,
    columns: [clockColumn, ...PAIR],
    rows: [grouped.rows[0]!, grouped.rows[2]!],
    comparison: comparisonOf("yoy", [{ key: {}, clock: "2026-11", current: 11, reference: 9 }]),
  };
  const single = compileCrystalChart(compared, {
    plot: { kind: "series", layers: [{ measure: "exit" }] },
  })!;
  assert.equal(single.undrawable, "one_clock");
  assert.equal(optionsOf(compared).length, 2);

  const crowded = basePayload({
    meta,
    columns: [clockColumn, orgColumn, PAIR[0]!],
    rows: [
      ...clocks.flatMap((clock) =>
        Array.from({ length: 9 }, (_, i) => ({
          clock: { value: clock },
          org: { value: `组织${i}` },
          hc: { value: 100 - i },
        })),
      ),
      { clock: { value: "2026-11" }, org: { value: "新组织" }, hc: { value: 1 } },
    ],
  });
  const picked = compileCrystalChart(crowded, { selectedSeries: ["新组织"] })!;
  assert.equal(picked.undrawable, "one_clock");
  assert.deepEqual(
    picked.chart.series.map((series) => series.name),
    ["新组织"],
  );
  assert.equal(picked.allSeriesOptions?.length, 10);
});

test("分类图的稀疏指标同样保住指标选择器，只有一个指标时退回表格", () => {
  const measures = [...PAIR, measureColumn("days", "平均司龄", "duration")];
  const payload = basePayload({
    columns: [orgColumn, ...measures],
    rows: ["A", "B"].map((value) => ({
      org: { value },
      hc: { value: 3 },
      exit: HIDDEN,
      days: { value: 4 },
    })),
  });
  const blank = compileCrystalChart(payload, { plot: { kind: "rank", measure: "exit" } })!;
  assert.equal(blank.undrawable, "no_readings");
  assert.equal(optionsOf(payload).length, 3);
  assert.equal(compileCrystalChart({ ...payload, columns: [orgColumn, PAIR[1]!] }), null);
});

test("差值排行先按差值大小排列再截取前 15 项；视图自带排序时沿用视图的排序", () => {
  const diffs = [3, -40, 5, 40, 0, 1, 2, -7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 90];
  const name = (i: number) => `组织${String(i).padStart(2, "0")}`;
  const payload = basePayload({
    columns: [orgColumn, measureColumn("hc", "在职人数", "stock")],
    rows: [
      { org: { value: "无对照" }, hc: { value: 9999 } },
      ...diffs.map((_, i) => ({ org: { value: name(i) }, hc: { value: 1000 - i } })),
    ],
    comparison: comparisonOf(
      "yoy",
      diffs.map((diff, i) => ({
        key: { org: name(i) },
        current: 1000 - i,
        reference: 1000 - i - diff,
      })),
    ),
  });
  const ranked = compileCrystalChart(payload)!;
  assert.equal(ranked.chart.series[0]!.deltaOnly, true);
  assert.equal(ranked.rankedByDelta, true);
  assert.deepEqual([ranked.totalCategories, ranked.shownCategories], [19, 15]);
  assert.deepEqual(
    ranked.chart.series[0]!.values,
    [90, 40, -40, 16, 15, 14, 13, 12, 11, 10, 9, 8, -7, 5, 3],
  );
  const all = compileCrystalChart(payload, { showAllCategories: true })!;
  assert.deepEqual(labelsOf(all.chart).slice(-2), [name(4), "无对照"]);
  assert.equal(all.chart.series[0]!.values.at(-1), null);

  const sorted = compileCrystalChart({ ...payload, view_spec: sortedView("hc", "desc") })!;
  assert.equal(sorted.rankedByDelta, undefined);
  assert.deepEqual(labelsOf(sorted.chart).slice(0, 3), ["无对照", name(0), name(1)]);
  // Paired bars show levels, so they keep the order of levels.
  const paired = compileCrystalChart(payload, {
    plot: { kind: "series", layers: [{ measure: "hc", mark: "bar" }] },
  })!;
  assert.equal(paired.rankedByDelta, undefined);
  assert.equal(labelsOf(paired.chart)[0], "无对照");
});

test("分组趋势的数值轴写指标名；一条系列缺最新一期时，其余系列的最新读数仍标出", () => {
  const clocks = ["2026-10", "2026-11"];
  const { chart } = compileCrystalChart(
    basePayload({
      meta: { ...basePayload({}).meta, clock_points: clocks },
      columns: [clockColumn, orgColumn, measureColumn("rate", "主动离职率", "rate")],
      rows: clocks.flatMap((clock, c) =>
        ["A", "B"].map((org) => ({
          clock: { value: clock },
          org: { value: org },
          rate: c === 1 && org === "B" ? HIDDEN : { value: 0.1 },
        })),
      ),
    }),
  )!;
  assert.deepEqual(chart.axes, [{ title: "主动离职率（%）", quantity: "rate" }]);
  assert.deepEqual(chart.latest, { index: 1, label: "2026-11" });
});

test("显式 PlotSpec 图元覆盖：flow 可画折线，stock 可画竖柱，6 指标宽表可选 3 列柱线双轴", () => {
  const clocks = ["2026-09", "2026-10", "2026-11"];
  const wideFlow = basePayload({
    meta: { ...basePayload({}).meta, clock_points: clocks },
    columns: [
      clockColumn,
      measureColumn("hires", "入职人数", "flow"),
      measureColumn("leavers", "离职人数", "flow"),
      measureColumn("net", "净增人数", "flow"),
      measureColumn("headcount", "月末在职", "stock"),
      measureColumn("turnover", "离职率", "rate"),
      measureColumn("tenure", "平均司龄", "duration"),
    ],
    rows: clocks.map((clock, i) => ({
      clock: { value: clock },
      hires: { value: 30 + i * 5 },
      leavers: { value: 12 + i * 2 },
      net: { value: 18 + i * 3 },
      headcount: { value: 500 + i * 20 },
      turnover: { value: 0.02 + i * 0.002 },
      tenure: { value: 2.5 + i * 0.1 },
    })),
  });

  const combo = compileCrystalChart(wideFlow, {
    plot: {
      kind: "series",
      layers: [
        { measure: "hires", mark: "bar" },
        { measure: "leavers", mark: "bar" },
        { measure: "headcount", mark: "line" },
      ],
    },
  })!;
  assert.equal(combo.chart.layout, "cartesian");
  assert.equal(combo.chart.form, "combo");
  assert.deepEqual(drawn(combo), ["hires", "leavers", "headcount"]);
  assert.deepEqual(
    combo.chart.series.map((s) => [s.name, s.mark, s.axis]),
    [
      ["入职人数", "bar", 0],
      ["离职人数", "bar", 0],
      ["月末在职", "line", 1],
    ],
  );

  const flowLine = compileCrystalChart(wideFlow, {
    plot: { kind: "series", layers: [{ measure: "hires", mark: "line" }] },
  })!;
  assert.equal(flowLine.chart.form, "line");
  assert.equal(flowLine.chart.series[0]!.mark, "line");

  const stockBar = compileCrystalChart(wideFlow, {
    plot: { kind: "series", layers: [{ measure: "headcount", mark: "bar" }] },
  })!;
  assert.equal(stockBar.chart.form, "bar");
  assert.equal(stockBar.chart.series[0]!.mark, "bar");
});

test("有序维度与无序分类均支持显式折线图：有序维度按声明顺序排列，无序维度保持结果行序", () => {
  const ordered = basePayload({
    columns: [
      {
        key: "job_level",
        title: "职级",
        role: "dimension",
        scalar: "string",
        suppressible: false,
        ordered_values: ["P4", "P5", "P6", "P7", "P8", "P9"],
      },
      measureColumn("hc", "在职人数", "stock"),
    ],
    rows: [
      { job_level: { value: "P7" }, hc: { value: 90 } },
      { job_level: { value: "P4" }, hc: { value: 40 } },
      { job_level: { value: "P9" }, hc: { value: 12 } },
      { job_level: { value: "P5" }, hc: { value: 150 } },
      { job_level: { value: "P8" }, hc: { value: 35 } },
      { job_level: { value: "P6" }, hc: { value: 130 } },
    ],
  });
  const line = compileCrystalChart(ordered, {
    plot: { kind: "series", layers: [{ measure: "hc", mark: "line" }] },
  })!;
  assert.equal(line.chart.layout, "cartesian");
  assert.equal(line.chart.form, "line");
  assert.equal(line.chart.temporal, undefined);
  assert.deepEqual(labelsOf(line.chart), ["P4", "P5", "P6", "P7", "P8", "P9"]);
  assert.deepEqual(line.chart.series[0]!.values, [40, 150, 130, 90, 35, 12]);
  assert.equal(line.chart.series[0]!.mark, "line");

  const unordered = {
    ...ordered,
    columns: [{ ...ordered.columns[0]!, ordered_values: undefined }, ordered.columns[1]!],
  };
  const unorderedLine = compileCrystalChart(unordered, {
    plot: { kind: "series", layers: [{ measure: "hc", mark: "line" }] },
  })!;
  assert.equal(unorderedLine.chart.layout, "cartesian");
  assert.equal(unorderedLine.chart.form, "line");
  assert.deepEqual(labelsOf(unorderedLine.chart), ["P7", "P4", "P9", "P5", "P8", "P6"]);
});

test("单指标分类下 series 编译为 cartesian 竖柱，rank 编译为 rank 排行条，互不混淆", () => {
  const payload = basePayload({
    columns: [orgColumn, measureColumn("hc", "在职人数", "stock")],
    rows: [
      { org: { value: "研发" }, hc: { value: 120 } },
      { org: { value: "运营" }, hc: { value: 80 } },
      { org: { value: "财务" }, hc: { value: 30 } },
    ],
  });
  const asSeries = compileCrystalChart(payload, {
    plot: { kind: "series", layers: [{ measure: "hc", mark: "bar" }] },
  })!;
  assert.equal(asSeries.chart.layout, "cartesian");
  assert.equal(asSeries.chart.form, "bar");
  assert.equal(asSeries.chart.series[0]!.mark, "bar");

  const asRank = compileCrystalChart(payload, {
    plot: { kind: "rank", measure: "hc" },
  })!;
  assert.equal(asRank.chart.layout, "rank");
  assert.equal(asRank.chart.form, "bar");
});

test("嵌套二维（含不同事业部下的同名部门）以复合类目身份绘制 series 与 rank，绝不合并、行索引精确", () => {
  const deptCol = {
    key: "department_name",
    title: "部门",
    role: "dimension" as const,
    scalar: "string" as const,
    suppressible: false,
  };
  const payload = basePayload({
    columns: [
      { ...orgColumn, key: "organization_name", title: "事业部" },
      deptCol,
      measureColumn("hc", "在职人数", "stock"),
      measureColumn("plan", "计划编制", "stock"),
    ],
    rows: [
      {
        organization_name: { value: "产品技术" },
        department_name: { value: "综合部" },
        hc: { value: 25 },
        plan: { value: 30 },
      },
      {
        organization_name: { value: "企业职能" },
        department_name: { value: "综合部" },
        hc: { value: 40 },
        plan: { value: 45 },
      },
      {
        organization_name: { value: "产品技术" },
        department_name: { value: "工程研发" },
        hc: { value: 180 },
        plan: { value: 200 },
      },
    ],
  });
  const strictlyNested = {
    ...payload,
    rows: [
      {
        organization_name: { value: "产品技术" },
        department_name: { value: "工程研发" },
        hc: { value: 180 },
        plan: { value: 200 },
      },
      {
        organization_name: { value: "产品技术" },
        department_name: { value: "产品管理" },
        hc: { value: 50 },
        plan: { value: 55 },
      },
      {
        organization_name: { value: "企业职能" },
        department_name: { value: "财务部" },
        hc: { value: 40 },
        plan: { value: 45 },
      },
    ],
  };
  assert.equal(compileCrystalMatrix(strictlyNested), null);
  assert.equal(
    compileCrystalChart(strictlyNested, { plot: { kind: "rank", measure: "hc" } })?.chart.layout,
    "rank",
  );

  const grouped = compileCrystalChart(payload, {
    plot: {
      kind: "series",
      layers: [
        { measure: "hc", mark: "bar" },
        { measure: "plan", mark: "bar" },
      ],
    },
  })!;
  assert.equal(grouped.chart.layout, "cartesian");
  assert.deepEqual(labelsOf(grouped.chart), [
    "产品技术 / 综合部",
    "企业职能 / 综合部",
    "产品技术 / 工程研发",
  ]);
  assert.equal(new Set(grouped.chart.categories.map((c) => c.key)).size, 3);
  assert.ok(grouped.chart.categories.every((c) => c.raw === null));
  assert.deepEqual(grouped.chart.series[0]!.values, [25, 40, 180]);
  assert.deepEqual(grouped.chart.series[1]!.values, [30, 45, 200]);
  assert.deepEqual(grouped.chart.records?.points[0], [
    { row: 0, column: "hc" },
    { row: 1, column: "hc" },
    { row: 2, column: "hc" },
  ]);

  const ranked = compileCrystalChart(payload, {
    plot: { kind: "rank", measure: "hc" },
  })!;
  assert.equal(ranked.chart.layout, "rank");
  assert.deepEqual(labelsOf(ranked.chart), [
    "产品技术 / 工程研发",
    "企业职能 / 综合部",
    "产品技术 / 综合部",
  ]);
  assert.deepEqual(ranked.chart.series[0]!.values, [180, 40, 25]);
  assert.deepEqual(ranked.chart.records?.points[0], [
    { row: 2, column: "hc" },
    { row: 1, column: "hc" },
    { row: 0, column: "hc" },
  ]);
});

test("透视矩阵对比率等不可加度量绝不行求和排序，并自动折叠 1:1 编码列", () => {
  const codeCol = {
    key: "dept_code",
    title: "部门编码",
    role: "dimension" as const,
    scalar: "string" as const,
    suppressible: false,
  };
  const levelCol = {
    key: "job_level",
    title: "职级",
    role: "dimension" as const,
    scalar: "string" as const,
    suppressible: false,
    ordered_values: ["P5", "P6"],
  };
  const payload = basePayload({
    columns: [
      codeCol,
      { ...orgColumn, key: "dept_name", title: "部门" },
      levelCol,
      measureColumn("rate", "主动离职率", "rate"),
    ],
    rows: [
      {
        dept_code: { value: "sales" },
        dept_name: { value: "销售" },
        job_level: { value: "P5" },
        rate: { value: 0.4 },
      },
      {
        dept_code: { value: "sales" },
        dept_name: { value: "销售" },
        job_level: { value: "P6" },
        rate: { value: 0.5 },
      },
      {
        dept_code: { value: "eng" },
        dept_name: { value: "工程" },
        job_level: { value: "P5" },
        rate: { value: 0.1 },
      },
      {
        dept_code: { value: "eng" },
        dept_name: { value: "工程" },
        job_level: { value: "P6" },
        rate: { value: 0.1 },
      },
    ],
  });
  const matrix = compileCrystalMatrix(payload)!;
  assert.equal(matrix.rowDim.key, "dept_name");
  assert.equal(matrix.colDim.key, "job_level");
  assert.deepEqual(
    matrix.rows.map((r) => r.category.label),
    ["工程", "销售"],
  );
});

test("趋势与分组趋势遇到重复坐标时拒绝编译而非静默覆盖", () => {
  const clocks = ["2026-10", "2026-11"];
  const dupTrend = basePayload({
    meta: { ...basePayload({}).meta, clock_points: clocks },
    columns: [clockColumn, measureColumn("hc", "在职人数", "stock")],
    rows: [
      { clock: { value: "2026-10" }, hc: { value: 100 } },
      { clock: { value: "2026-10" }, hc: { value: 110 } },
      { clock: { value: "2026-11" }, hc: { value: 120 } },
    ],
  });
  assert.equal(compileCrystalChart(dupTrend), null);
  assert.equal(
    compileCrystalChart(dupTrend, { plot: { kind: "series", layers: [{ measure: "hc" }] } }),
    null,
  );

  const dupGrouped = basePayload({
    meta: { ...basePayload({}).meta, clock_points: clocks },
    columns: [clockColumn, orgColumn, measureColumn("hc", "在职人数", "stock")],
    rows: [
      { clock: { value: "2026-10" }, org: { value: "研发" }, hc: { value: 100 } },
      { clock: { value: "2026-10" }, org: { value: "研发" }, hc: { value: 105 } },
      { clock: { value: "2026-11" }, org: { value: "研发" }, hc: { value: 120 } },
    ],
  });
  assert.equal(compileCrystalChart(dupGrouped), null);
  assert.equal(
    compileCrystalChart(dupGrouped, { plot: { kind: "series", layers: [{ measure: "hc" }] } }),
    null,
  );
});

test("显式排序在柱/线/排行间始终严格一致；无显式排序时有序维度按自然顺序升序", () => {
  const bands = ["25以下", "25-34", "35-44", "45-54", "55以上"];
  const payload = basePayload({
    view_spec: sortedView("active_headcount", "desc"),
    columns: [
      {
        key: "age_band",
        title: "年龄段",
        scalar: "string",
        role: "dimension",
        ordered_values: bands,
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
      { age_band: { value: "35-44" }, active_headcount: { value: 500 } },
      { age_band: { value: "45-54" }, active_headcount: { value: 350 } },
      { age_band: { value: "25-34" }, active_headcount: { value: 280 } },
      { age_band: { value: "55以上" }, active_headcount: { value: 120 } },
      { age_band: { value: "25以下" }, active_headcount: { value: 80 } },
    ],
  });

  const sortedOrder = ["35-44", "45-54", "25-34", "55以上", "25以下"];
  const lineChart = compileCrystalChart(payload, {
    plot: { kind: "series", layers: [{ measure: "active_headcount", mark: "line" }] },
  })!;
  assert.deepEqual(labelsOf(lineChart.chart), sortedOrder);
  assert.deepEqual(lineChart.chart.series[0]?.values, [500, 350, 280, 120, 80]);

  const barChart = compileCrystalChart(payload, {
    plot: { kind: "series", layers: [{ measure: "active_headcount", mark: "bar" }] },
  })!;
  assert.deepEqual(labelsOf(barChart.chart), sortedOrder);

  const rankChart = compileCrystalChart(payload, {
    plot: { kind: "rank", measure: "active_headcount" },
  })!;
  assert.deepEqual(labelsOf(rankChart.chart), sortedOrder);

  const unsortedLine = compileCrystalChart(
    { ...payload, view_spec: { ...payload.view_spec, sort: undefined } },
    { plot: { kind: "series", layers: [{ measure: "active_headcount", mark: "line" }] } },
  )!;
  assert.deepEqual(labelsOf(unsortedLine.chart), bands);
  assert.deepEqual(unsortedLine.chart.series[0]?.values, [80, 280, 500, 350, 120]);
  assert.deepEqual(
    unsortedLine.chart.records?.points[0]?.map((p) => p?.row),
    [4, 2, 0, 1, 3],
  );
});

test("缺失中间月份的趋势图保留完整 clock_points 并在缺口处断开为 null；无对照时拒绝非法 rank(delta)", () => {
  const clocks = ["2026-08", "2026-09", "2026-10", "2026-11"];
  const gappedTrend = basePayload({
    meta: { ...basePayload({}).meta, clock_points: clocks },
    columns: [clockColumn, measureColumn("hc", "在职人数", "stock")],
    rows: [
      { clock: { value: "2026-08" }, hc: { value: 100 } },
      { clock: { value: "2026-10" }, hc: { value: 120 } },
      { clock: { value: "2026-11" }, hc: { value: 130 } },
    ],
  });
  const compiled = compileCrystalChart(gappedTrend)!;
  assert.deepEqual(labelsOf(compiled.chart), clocks);
  assert.deepEqual(compiled.chart.series[0]?.values, [100, null, 120, 130]);

  const singleClock = basePayload({
    columns: [orgColumn, measureColumn("hc", "在职人数", "stock")],
    rows: [
      { org: { value: "A" }, hc: { value: 10 } },
      { org: { value: "B" }, hc: { value: 20 } },
    ],
  });
  assert.equal(
    compileCrystalChart(singleClock, { plot: { kind: "rank", measure: "hc", value: "delta" } }),
    null,
  );
});

test("趋势分组同时含真实字符串「未分类」、null 与受保护单元格时仅空值消歧，受保护保持「已隐藏」", () => {
  const payload = basePayload({
    columns: [
      clockColumn,
      {
        key: "org_name",
        title: "组织",
        role: "dimension",
        scalar: "string",
        suppressible: false,
      },
      measureColumn("hc", "在职人数"),
    ],
    meta: {
      vintage: "v1",
      clock_points: ["2026-10", "2026-11"],
      effective_watermarks: { employee_snapshot: "2026-11" },
      suppressed_cell_count: 2,
    },
    rows: [
      { __clock_label: { value: "2026-10" }, org_name: { value: "未分类" }, hc: { value: 10 } },
      { __clock_label: { value: "2026-11" }, org_name: { value: "未分类" }, hc: { value: 12 } },
      { __clock_label: { value: "2026-10" }, org_name: { value: null }, hc: { value: 5 } },
      { __clock_label: { value: "2026-11" }, org_name: { value: null }, hc: { value: 7 } },
      {
        __clock_label: { value: "2026-10" },
        org_name: { value: null, suppressed: true },
        hc: { value: 3 },
      },
      {
        __clock_label: { value: "2026-11" },
        org_name: { value: null, suppressed: true },
        hc: { value: 4 },
      },
    ],
  });

  const compiled = compileCrystalChart(payload, {
    plot: { kind: "series", layers: [{ measure: "hc", mark: "line" }] },
  })!;
  assert.deepEqual(
    compiled.chart.series.map((s) => s.name),
    ["未分类", "未分类（空值）", "已隐藏", "已隐藏"],
  );
});
