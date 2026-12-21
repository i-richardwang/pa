import assert from "node:assert/strict";
import { test } from "node:test";
import type { CrystalBoxPayload, KernelCell } from "@pa/kernel/protocol";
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
  assert.deepEqual(rank.model.categories, ["A", "C", "B"]);
  assert.deepEqual(rank.model.legend[0]?.values, [1, 2, 3]);
  assert.deepEqual(
    rank.model.records?.points[0]?.map((p) => p?.row),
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
  assert.deepEqual(grouped.model.categories, ["C", "A", "B"]);
  assert.deepEqual((grouped.option.xAxis as { data: string[] }).data, grouped.model.categories);
  assert.deepEqual(grouped.model.legend[0]?.values, [2, 1, 3]);
  assert.deepEqual(grouped.model.legend[1]?.values, [0.5, 0.4, 0.3]);
  assert.deepEqual(
    grouped.model.records?.points[1]?.map((p) => p?.row),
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
  assert.deepEqual(compiled.chart.model.categories, ["初级", "中级", "高级", "专家", "其他"]);
  assert.deepEqual(compiled.chart.model.legend[0]?.values, [420, 838, 580, 137, 12]);
  // Original payload.rows indices preserved for click-to-drilldown!
  assert.deepEqual(
    compiled.chart.model.records?.points[0]?.map((p) => p?.row),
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
    compiled.chart.model.legend.map((s) => s.name),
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
  assert.equal(compileCrystalChart(payload, "mature_hires")?.activeMeasureKey, "mature_hires");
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
  assert.equal(top15.chart.model.categories.length, 15);
  assert.equal(top15.chart.model.categories[0], "事业部_29");
  assert.equal(top15.chart.model.legend[0]?.values[0], 2900);
  // Safe additive stock total reflects all 29 rows: sum(1..29)*100 = 43500
  assert.equal(top15.chart.model.total?.value, 43500);

  const all29 = compileCrystalChart(payload, { showAllCategories: true });
  assert.ok(all29);
  assert.equal(all29.shownCategories, 29);
  assert.equal(all29.chart.model.categories.length, 29);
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
    custom.chart.model.legend.map((s) => s.name),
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
    compiled.chart.model.legend.map((s) => [s.name, s.values]),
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
      assert.deepEqual(chart.model.categories, labels);
      assert.deepEqual(
        matrix.rows.map((r) => r.label),
        labels,
      );
      assert.deepEqual(
        matrix.rows.map((r) => r.cells.find((c) => c.cell)?.rowIndex),
        [0, 1, 2],
      );
      assert.deepEqual(
        chart.model.records?.points[0]?.map((p) => p?.row),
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
    const selected = compileCrystalChart(trend, m.key)!;
    assert.equal(selected.chart.model.legend[0]?.name, m.title);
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
    const series = chart.option.series as { type: string; yAxisIndex: number }[];
    assert.deepEqual(
      series.slice(0, 2).map((s) => [s.type, s.yAxisIndex]),
      [
        ["line", 0],
        [other.quantity === "flow" ? "bar" : "line", 1],
      ],
    );
    const axes = chart.option.yAxis as { name: string; nameTextStyle: { color: string } }[];
    assert.deepEqual(
      axes.map((a) => a.name),
      ["指标0", other.title],
    );
    assert.notEqual(axes[0]?.nameTextStyle.color, axes[1]?.nameTextStyle.color);
  }
});
