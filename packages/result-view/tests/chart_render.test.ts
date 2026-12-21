import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCartesianChart, PLOT_FRAME, PLOT_PADDING } from "../src/chart_config.ts";
import {
  gridRect,
  plotSize,
  renderOption,
  type RenderState,
} from "../src/compiler/chart_render.ts";
import type { ChartLegendItem, ChartModel, ViewChart } from "../src/components/ViewModels.ts";

const state = (over: Partial<RenderState> = {}): RenderState => ({
  dark: false,
  scene: "card",
  viewport: { width: 0, height: 0 },
  pinned: null,
  ...over,
});

const item = (
  name: string,
  values: (number | null)[],
  extra: Partial<ChartLegendItem> = {},
): ChartLegendItem => ({ name, color: "#3b6fdb", values, axis: 0, ...extra });

function chart(
  series: Record<string, unknown>[] = [{ type: "bar", name: "在职人数", data: [120] }],
  model: Partial<ChartModel> = {},
  form: ViewChart["form"] = "bar",
): ViewChart {
  return {
    form,
    option: {
      grid: { containLabel: false },
      xAxis: { type: "category", data: ["研发"] },
      yAxis: { type: "value" },
      series,
    },
    model: {
      categories: ["研发"],
      legend: [item("在职人数", [120])],
      ...model,
    },
  };
}

const gridOf = (option: Record<string, unknown>) => option.grid as Record<string, number | boolean>;

test("绘图区留白按宿主场景（结果卡、瓦片）取值", () => {
  assert.ok(PLOT_PADDING.tile.left < PLOT_PADDING.card.left);
  assert.notEqual(PLOT_PADDING.tile.bottom, PLOT_PADDING.card.bottom);

  const base = gridOf(renderOption(chart(), state()));
  assert.equal(base.left, PLOT_PADDING.card.left);
  assert.equal(base.top, PLOT_PADDING.card.top);

  const tile = gridOf(renderOption(chart(), state({ scene: "tile" })));
  assert.equal(tile.left, PLOT_PADDING.tile.left);
  assert.equal(tile.bottom, PLOT_PADDING.tile.bottom);

  assert.equal(tile.containLabel, false);
});

test("标签密度按数据区尺寸计算，不包括坐标轴和场景留白", () => {
  const labeled = { ...chart(), plot_inset: { right: 40 } };
  const rect = gridRect(labeled, "card");
  assert.deepEqual(plotSize(labeled, "card", { width: 500, height: 300 }), {
    width: 500 - rect.left - rect.right,
    height: 300 - rect.top - rect.bottom,
  });
});

test("绘图区边框由 DOM 绘制，grid 不重复画框", () => {
  assert.notEqual(PLOT_FRAME.tile, PLOT_FRAME.card);
  for (const scene of ["card", "tile"] as const) {
    const grid = gridOf(renderOption(chart(), state({ scene })));
    assert.equal("show" in grid, false, `${scene} 场景的 echarts grid 不应再画边框`);
    assert.equal("backgroundColor" in grid, false);
    assert.equal("borderColor" in grid, false);
  }
});

test("数值轴刻度数随绘图区尺寸变化：每 80px 一个，限制在 2–10；尺寸未知时保留编译时的值", () => {
  const ticks = (viewport: { width: number; height: number }) =>
    (renderOption(chart(), state({ viewport })).yAxis as { splitNumber?: number }).splitNumber;
  assert.equal(ticks({ width: 0, height: 0 }), undefined);
  const rect = gridRect(chart(), "card");
  assert.equal(ticks({ width: 400, height: 240 + rect.top + rect.bottom }), 3);
  assert.equal(ticks({ width: 400, height: 100 + rect.top + rect.bottom }), 2);
  assert.equal(ticks({ width: 400, height: 2000 }), 10);
});

test("每个点宽度不足 12px 时关闭折线圆点（showSymbol），只在指针悬停时显示", () => {
  const line = chart(
    [{ type: "line", name: "在职人数", data: Array(20).fill(1), showSymbol: true }],
    { legend: [item("在职人数", Array(20).fill(1))] },
    "line",
  );
  const symbol = (width: number) =>
    (
      renderOption(line, state({ viewport: { width, height: 300 } })).series as {
        showSymbol: boolean;
      }[]
    )[0].showSymbol;
  const rect = gridRect(line, "card");
  assert.equal(symbol(240 + rect.left + rect.right), true);
  assert.equal(symbol(200 + rect.left + rect.right), false);
});

function areaLineChart(color: string): ViewChart {
  return chart(
    [{ type: "line", name: "在职人数", data: [120], areaStyle: { color } }],
    { legend: [item("在职人数", [120], { color })] },
    "line",
  );
}

const areaOf = (c: ViewChart, dark: boolean) =>
  (renderOption(c, state({ dark })).series as { areaStyle: Record<string, unknown> }[])[0]
    .areaStyle;

test("面积渐变按系列色生成，从顶部 5% 不透明度渐变到 70% 处透明，深浅主题一致", () => {
  const light = areaOf(areaLineChart("#5695f1"), false);
  assert.deepEqual(light.color, {
    type: "linear",
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: 0, color: "rgba(86, 149, 241, 0.05)" },
      { offset: 0.7, color: "rgba(86, 149, 241, 0)" },
    ],
  });
  assert.deepEqual(areaOf(areaLineChart("#5695f1"), true).color, light.color);
});

test("无法解析的自定义颜色改用低不透明度平涂", () => {
  const area = areaOf(areaLineChart("var(--brand)"), false);
  assert.equal(area.color, "var(--brand)");
  assert.equal(area.opacity, 0.05);
});

test("比率刻度与读数使用同一格式", () => {
  const opt = renderOption(
    chart(undefined, { legend: [item("比率", [0.123], { quantity: "rate" })] }),
    state(),
  );
  const axis = opt.yAxis as { axisLabel: { formatter: (v: number) => string } };
  assert.equal(axis.axisLabel.formatter(-0.123), "−12.3%");
});
test("数据点按宽度收起时，衬底圈同步收起", () => {
  const dense = buildCartesianChart({
    form: "line",
    categories: Array.from({ length: 40 }, (_, i) => `${i}`),
    rows: Array.from({ length: 40 }, (_, i) => ({ a: i })),
    series: [{ key: "a", name: "在职", axis: 0 }],
  });
  const symbols = (width: number) =>
    (
      renderOption(dense, state({ viewport: { width, height: 300 } })).series as {
        showSymbol: boolean;
      }[]
    ).map((series) => series.showSymbol);
  assert.deepEqual(symbols(200), [false, false]);
  assert.deepEqual(symbols(1200), [true, true]);
});
