import assert from "node:assert/strict";
import { test } from "node:test";
import { legendShares, readoutModel } from "../src/compiler/readout.ts";
import type { ChartLegendItem, ChartModel, ViewChart } from "../src/components/ViewModels.ts";

function cartesian(
  legend: ChartLegendItem[],
  extras: Partial<ChartModel> = {},
  categories = ["研发", "市场"],
): ViewChart {
  return {
    form: "bar",
    height: 300,
    option: {},
    model: { categories, legend, axes: {}, pointer: "axis", ...extras },
  };
}

const count = (
  name: string,
  values: (number | null)[],
  extra: Partial<ChartLegendItem> = {},
): ChartLegendItem => ({ name, color: "#3b6fdb", format: "number", values, axis: 0, ...extra });

test("标题取类目名，每个系列一行，格式和小数位按系列声明", () => {
  const chart = cartesian([
    count("在职人数", [1200, 45]),
    {
      name: "完成率",
      color: "#e0857a",
      format: "percent",
      decimals: 0,
      values: [0.2349, 0.5],
      axis: 1,
    },
  ]);
  const model = readoutModel(chart, 0);
  assert.equal(model.header, "研发");
  assert.deepEqual(model.rows, [
    { series: 0, color: "#3b6fdb", name: "在职人数", value: "1,200" },
    { series: 1, color: "#e0857a", name: "完成率", value: "23%" },
  ]);
  assert.equal(readoutModel(chart, 1).header, "市场");
  assert.equal(readoutModel(chart, 1).rows[0].value, "45");
});

test("空值显示破折号，不显示 0，也不省略该行", () => {
  const chart = cartesian([count("在职人数", [null, 45])]);
  assert.equal(readoutModel(chart, 0).rows[0].value, "—");
});

test("有构成占比时在卡片末尾加一行占比", () => {
  const chart = cartesian([
    count("在职人数", [1200, 45], {
      share: { title: "占比", values: [0.62, null] },
    }),
  ]);
  assert.deepEqual(readoutModel(chart, 0).rows.at(-1), { name: "占比", value: "62.0%" });
  assert.equal(readoutModel(chart, 1).rows.length, 1);
});

test("对照差值只显示服务端给出的值：数量指标为变化率，比率指标为百分点", () => {
  const overlay = (format: "number" | "percent", values: number[][], comparisonValues: number[]) =>
    cartesian([
      { name: "2026 年", color: "#3b6fdb", format, values: values[0], axis: 0 },
      {
        name: "2025 年",
        color: "#e0857a",
        format,
        values: values[1],
        axis: 0,
        comparison: {
          values: comparisonValues,
          format: format === "percent" ? "percentage_point" : "percent",
          ...(format === "percent" ? { decimals: 1 } : {}),
        },
        ...(format === "percent" ? { decimals: 1 } : {}),
      },
    ]);
  const counts = readoutModel(
    overlay(
      "number",
      [
        [1200, 45],
        [1000, 60],
      ],
      [0.2, -0.25],
    ),
    0,
  );
  assert.equal(counts.rows[0].delta, undefined);
  assert.equal(counts.rows[1].delta, "+20.0%");

  const rates = readoutModel(
    overlay(
      "percent",
      [
        [0.12, 0.2],
        [0.095, 0.2],
      ],
      [0.025, 0],
    ),
    0,
  );
  assert.equal(rates.rows[1].delta, "+2.5 pp");
  const down = readoutModel(
    overlay(
      "number",
      [
        [1000, 45],
        [1200, 60],
      ],
      [-1 / 6, -0.25],
    ),
    0,
  );
  assert.equal(down.rows[1].delta, "-16.7%");
});

test("对照期缺少数值时不显示差值", () => {
  const chart = cartesian([
    count("2026 年", [null, 45]),
    count("2025 年", [1000, 60], {
      color: "#e0857a",
      comparison: { values: [null, -0.25], format: "percent" },
    }),
  ]);
  assert.equal(readoutModel(chart, 0).rows[1].delta, undefined);
});

test("饼图读数卡列出全部扇区及其占比，标题为指标名，与指针所在扇区无关", () => {
  const chart: ViewChart = {
    form: "pie",
    height: 300,
    option: {},
    model: {
      categories: ["在职人数"],
      legend: [
        count("研发", [60], { share: { values: [0.6] } }),
        count("市场", [40], { color: "#e0857a", share: { values: [0.4] } }),
      ],
      axes: {},
      total: { value: 100, format: "number" },
      pointer: "item",
    },
  };
  const rows = [
    { series: 0, color: "#3b6fdb", name: "研发", value: "60", secondary: "60.0%" },
    { series: 1, color: "#e0857a", name: "市场", value: "40", secondary: "40.0%" },
  ];
  assert.deepEqual(readoutModel(chart, 1), { header: "在职人数", rows });
  assert.deepEqual(readoutModel(chart, 0), { header: "在职人数", rows });
  assert.deepEqual(legendShares(chart.model), ["60.0%", "40.0%"]);
});

test("每行带有对应的明细坐标，钉住后点击行查看该数据点的明细", () => {
  const chart = cartesian([count("在职人数", [1200, 45])], {
    records: { points: [[{ row: 7, column: "hr.active_employee_count" }, null]] },
  });
  assert.deepEqual(readoutModel(chart, 0).rows[0].point, {
    row: 7,
    column: "hr.active_employee_count",
  });
  assert.equal(readoutModel(chart, 1).rows[0].point, undefined);
});
