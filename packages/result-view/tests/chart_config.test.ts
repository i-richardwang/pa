import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  buildCartesianChart,
  CHART_CHROME,
  focusedColor,
  focusPatch,
  PLOT_FRAME,
  PLOT_PADDING,
  PLOT_RADIUS,
  SERIES_COLORS,
  sceneInsetClass,
} from "../src/chart_config.ts";
import type { ViewChart } from "../src/components/ViewModels.ts";
import { VIEW_SCENES } from "../src/scene.ts";

function realSeries<T>(chart: ViewChart): T[] {
  return (chart.option.series as T[]).slice(0, chart.model.legend.length);
}

describe("场景与留白布局", () => {
  test("场景具有确定的固有高度", () => {
    assert.equal(VIEW_SCENES.card.height, 320);
    assert.equal(VIEW_SCENES.tile.height, 240);
  });
  test("sceneInsetClass 与 PLOT_PADDING 左边距一致，tile 不画外框", () => {
    assert.equal(sceneInsetClass("card"), "px-4");
    assert.equal(sceneInsetClass("tile"), "px-0");
    assert.equal(PLOT_PADDING.card.left, 16);
    assert.equal(PLOT_PADDING.tile.left, 0);
    assert.equal(PLOT_FRAME.card, true);
    assert.equal(PLOT_FRAME.tile, false);
    assert.equal(PLOT_RADIUS, 10);
  });
});

describe("趋势折线", () => {
  const chart = buildCartesianChart({
    form: "line",
    categories: ["2026-01", "2026-02", "2026-03"],
    rows: [{ count: 100 }, { count: 120 }, { count: 140 }],
    sourceRows: [{ row: 0 }, { row: 1 }, { row: 2 }],
    series: [
      {
        key: "count",
        name: "在职人数",
        column: "active_employee_count",

        axis: 0,
      },
    ],
    markLatest: true,
  });

  test("时间占 x 轴、度量成折线系列，使用项目色板、内嵌 y 轴标签与克制网格", () => {
    assert.equal(chart.form, "line");
    assert.equal(chart.option.color, undefined);
    assert.equal(SERIES_COLORS[0], "#3564cf");
    const xAxis = chart.option.xAxis as {
      type: string;
      data: string[];
      axisLabel: Record<string, unknown>;
      axisLine: { show: boolean };
      splitLine: {
        show: boolean;
        showMinLine: boolean;
        showMaxLine: boolean;
        lineStyle: Record<string, unknown>;
      };
    };
    assert.equal(xAxis.type, "category");
    assert.deepEqual(xAxis.data, ["2026-01", "2026-02", "2026-03"]);
    assert.deepEqual(xAxis.axisLine, { show: false });
    assert.deepEqual(xAxis.axisLabel, {
      hideOverlap: true,
      color: "#767676",
      fontWeight: 400,
      fontSize: 12,
      margin: 6,
    });
    assert.deepEqual(xAxis.splitLine, {
      show: true,
      showMinLine: false,
      showMaxLine: false,
      lineStyle: { color: "#00000026", type: [3, 3], width: 0.5 },
    });
    const yAxis = chart.option.yAxis as {
      axisLabel: Record<string, unknown>;
      splitLine: {
        show: boolean;
        showMinLine: boolean;
        showMaxLine: boolean;
        lineStyle: Record<string, unknown>;
      };
    }[];
    assert.deepEqual(yAxis[0].splitLine, {
      show: true,
      showMinLine: false,
      showMaxLine: false,
      lineStyle: { color: "#00000017", type: [3, 3], width: 1 },
    });
    assert.deepEqual(yAxis[0].axisLabel, {
      hideOverlap: true,
      color: "#767676",
      fontWeight: 400,
      fontSize: 11,
      margin: 6,
      inside: true,
      align: "left",
      verticalAlign: "bottom",
      verticalAlignMaxLabel: "top",
      padding: [4, 0, 4, 0],
    });
    assert.deepEqual(chart.option.stateAnimation, { duration: 0 });
    assert.deepEqual(chart.option.grid, { containLabel: false });
  });

  test("折线语言：空心圆点、激活点变实心、单系列填面积，末尾点带 markPoint", () => {
    const series = chart.option.series as {
      itemStyle: { color: string; borderColor: string; borderWidth: number };
      lineStyle: { width: number; color: string };
      areaStyle?: { color: string };
      markPoint?: { data: { coord: number[] }[]; itemStyle: Record<string, unknown> };
      emphasis: {
        scale: number;
        lineStyle: { color: string };
        itemStyle: Record<string, unknown>;
      };
    }[];
    assert.deepEqual(series[0].itemStyle, {
      color: "#ffffff",
      borderColor: "#3564cf",
      borderWidth: 1.5,
    });
    assert.deepEqual(series[0].lineStyle, { width: 1.5, color: "#3564cf" });
    assert.deepEqual(series[0].areaStyle, { color: "#3564cf" });
    assert.deepEqual(series[0].emphasis.itemStyle, {
      color: "#3564cf",
      borderColor: "#ffffff",
      borderWidth: 1.5,
    });
    assert.equal(series[0].emphasis.lineStyle.color, series[0].lineStyle.color);
    assert.deepEqual(chart.model.latest, { index: 2, label: "2026-03" });
    assert.deepEqual(series[0].markPoint?.data, [{ coord: [2, 140] }]);
    assert.deepEqual(chart.model.records?.points, [
      [
        { row: 0, column: "active_employee_count" },
        { row: 1, column: "active_employee_count" },
        { row: 2, column: "active_employee_count" },
      ],
    ]);
  });

  test("折线单调平滑、数据点带同色衬底圈，指针线为 3/3 虚线", () => {
    type Line = {
      id?: string;
      smooth: number;
      showSymbol: boolean;
      symbolSize: number;
      itemStyle: { color: string };
      z: number;
    };
    const all = chart.option.series as Line[];
    const [line, halo] = all;
    assert.equal(line.smooth, 1 / 3);
    assert.equal(halo.id, "halo:0");
    assert.equal(halo.smooth, line.smooth);
    assert.equal(halo.showSymbol, true);
    assert.ok(halo.symbolSize > line.symbolSize);
    assert.equal(halo.itemStyle.color, CHART_CHROME.surface.light);
    assert.equal(halo.z, line.z - 1);
    const tooltip = chart.option.tooltip as { axisPointer: { lineStyle: { type: unknown } } };
    assert.deepEqual(tooltip.axisPointer.lineStyle.type, [3, 3]);
  });

  test("对照期系列压在主系列下方且只描线，聚焦时仍可置顶", () => {
    const compared = buildCartesianChart({
      form: "line",
      categories: ["1月", "2月"],
      rows: [
        { a: 100, b: 90 },
        { a: 120, b: 95 },
      ],
      series: [
        { key: "a", name: "本期", axis: 0 },
        { key: "b", name: "去年同期", axis: 0, baseline: true },
      ],
    });
    type Line = { id?: string; z: number; areaStyle?: unknown };
    const [lead, baseline, ...halos] = compared.option.series as Line[];
    assert.ok(lead.areaStyle);
    assert.equal(baseline.areaStyle, undefined);
    assert.ok(baseline.z < lead.z);
    const baselineHalo = halos.find((halo) => halo.id === "halo:1");
    assert.equal(baselineHalo, undefined);
    const patch = focusPatch(compared, 1).series ?? [];
    assert.ok((patch[1].z as number) > (patch[0].z as number));
    assert.equal(patch[0].z, lead.z);
  });

  test("失焦取色：无焦点时人人本色，有焦点时只落选换成统一失焦色，不传 data", () => {
    const pair = buildCartesianChart({
      form: "line",
      categories: ["2026-01", "2026-02"],
      rows: [
        { a: 100, b: 8 },
        { a: 120, b: 11 },
      ],
      series: [
        { key: "a", name: "在职人数", column: "a", axis: 0 },
        { key: "b", name: "入职人数", column: "b", axis: 0 },
      ],
      markLatest: true,
    });
    const color = SERIES_COLORS[0];
    assert.equal(focusedColor(color, 0, null), color);
    assert.equal(focusedColor(color, 1, 1), color);
    assert.equal(focusedColor(color, 0, 1), CHART_CHROME.blurred.light);

    const focused = focusPatch(pair, 0).series ?? [];
    const dimmed = focused[1] as {
      lineStyle: { color: string };
      itemStyle: { borderColor: string; color: string };
      emphasis: { lineStyle: { color: string }; itemStyle: { color: string } };
      markPoint: { itemStyle: { color: string } };
      z: number;
      data?: unknown;
    };
    assert.equal(dimmed.lineStyle.color, CHART_CHROME.blurred.light);
    assert.equal(dimmed.itemStyle.borderColor, CHART_CHROME.blurred.light);
    assert.equal(dimmed.itemStyle.color, CHART_CHROME.surface.light);
    assert.equal(dimmed.emphasis.lineStyle.color, CHART_CHROME.blurred.light);
    assert.equal(dimmed.emphasis.itemStyle.color, CHART_CHROME.blurred.light);
    assert.equal(dimmed.markPoint.itemStyle.color, CHART_CHROME.blurred.light);
    assert.equal("data" in dimmed, false);

    const self = focused[0] as {
      lineStyle: { color: string };
      z: number;
    };
    assert.equal(self.lineStyle.color, SERIES_COLORS[0]);
    assert.ok(self.z > dimmed.z);
  });

  test("图例读数取每条系列都有值的最后一桶", () => {
    const ragged = buildCartesianChart({
      form: "line",
      categories: ["2026-07", "2026-08"],
      rows: [
        { a: 100, b: 9 },
        { a: 140, b: null },
      ],
      series: [
        { key: "a", name: "在职人数", axis: 0 },
        { key: "b", name: "入职人数", axis: 0 },
      ],
      markLatest: true,
    });
    assert.deepEqual(ragged.model.latest, { index: 0, label: "2026-07" });
  });
});

describe("双轴", () => {
  test("双轴折线图的两条折线与各自衬底绑定到对应数值轴", () => {
    const dual = buildCartesianChart({
      form: "line",
      categories: ["2024", "2025"],
      rows: [
        { count: 80, rate: 0.011 },
        { count: 90, rate: 0.015 },
      ],
      series: [
        { key: "count", name: "离职人数", axis: 0 },
        { key: "rate", name: "离职率", quantity: "rate", axis: 1 },
      ],
    });
    const series = realSeries<{ type: string; yAxisIndex: number }>(dual);
    assert.deepEqual(
      series.map((s) => [s.type, s.yAxisIndex]),
      [
        ["line", 0],
        ["line", 1],
      ],
    );
    assert.deepEqual(
      dual.model.legend.map((s) => s.quantity),
      [undefined, "rate"],
    );
    const tooltip = dual.option.tooltip as { axisPointer: { type: string } };
    assert.equal(tooltip.axisPointer.type, "line");
    assert.deepEqual(
      (dual.option.series as { yAxisIndex: number }[]).slice(2).map((s) => s.yAxisIndex),
      [0, 1],
    );
  });
});
