import assert from "node:assert/strict";
import { test } from "node:test";
import type { QuantityKind } from "@pa/kernel/protocol";
import { BarChart, LineChart } from "echarts/charts";
import { GridComponent, MarkPointComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { PLOT_FRAME, PLOT_PADDING } from "../src/chart_config.ts";
import {
  chartOption,
  focusPatch,
  gridRect,
  haloId,
  inFocus,
  pinPatch,
  plotInset,
  plotSize,
  referenceFill,
  type RenderState,
  seriesId,
  tailId,
} from "../src/compiler/chart_render.ts";
import type { ChartModel } from "../src/components/ViewModels.ts";
import { CHART_CHROME } from "../src/design_tokens.ts";
import { cartesian, labelled, series } from "./_model.ts";

echarts.use([
  BarChart,
  LineChart,
  GridComponent,
  MarkPointComponent,
  TooltipComponent,
  SVGRenderer,
]);

const state = (over: Partial<RenderState> = {}): RenderState => ({
  dark: false,
  scene: "card",
  viewport: { width: 0, height: 0 },
  ...over,
});

// biome-ignore lint/suspicious/noExplicitAny: ECharts 选项是层层联合的类型，断言按路径读取其中的值
type Drawn = Record<string, any>;
const drawn = (model: ChartModel, over: Partial<RenderState> = {}) =>
  chartOption(model, state(over)).series as Drawn[];
const byId = (items: Drawn[], id: string) => items.find((item) => item.id === id);

const bars = () => cartesian([series("在职人数", [120], { mark: "bar", quantity: "stock" })]);
const trend = () =>
  cartesian([series("在职人数", [100, 120, 140], { quantity: "stock" })], {
    latest: { index: 2, label: "2026-03" },
  });

test("绘图区留白按宿主场景取值，边框由 DOM 绘制，grid 不重复画框", () => {
  assert.ok(PLOT_PADDING.tile.left < PLOT_PADDING.card.left);
  assert.notEqual(PLOT_FRAME.tile, PLOT_FRAME.card);
  for (const scene of ["card", "tile"] as const) {
    const grid = chartOption(bars(), state({ scene })).grid as Record<string, unknown>;
    const inset = plotInset(bars());
    assert.equal(grid.left, PLOT_PADDING[scene].left + inset.left);
    assert.equal(grid.bottom, PLOT_PADDING[scene].bottom);
    assert.equal(grid.top, PLOT_PADDING[scene].top + inset.top);
    assert.equal(grid.containLabel, false);
    for (const key of ["show", "backgroundColor", "borderColor"]) assert.equal(key in grid, false);
  }
});

test("数值轴留白随最宽刻度自适应：折线内嵌刻度不占位，柱图与双轴按标签宽度让位", () => {
  assert.deepEqual(plotInset(trend()), { left: 0, right: 0, top: 22 });
  const small = plotInset(bars());
  const large = plotInset(
    cartesian([series("人数", [1_234_567], { mark: "bar", quantity: "stock" })]),
  );
  assert.ok(small.left >= 24);
  assert.ok(large.left > small.left);
  assert.equal(small.right, 0);

  const dual = plotInset(
    cartesian([
      series("离职人数", [80, 90], { quantity: "flow", mark: "bar" }),
      series("离职率", [0.011, 0.015], { quantity: "rate", axis: 1 }),
    ]),
  );
  assert.ok(dual.left > 0 && dual.right > 0);
  const negative = plotInset(
    cartesian([series("净增", [-1200, 300], { mark: "bar", quantity: "flow" })]),
  );
  assert.ok(negative.left > plotInset(cartesian([series("净增", [1200], { mark: "bar" })])).left);
});

test("标签密度按数据区尺寸计算，不包括坐标轴和场景留白", () => {
  const rect = gridRect(bars(), "card");
  assert.deepEqual(plotSize(bars(), "card", { width: 500, height: 300 }), {
    width: 500 - rect.left - rect.right,
    height: 300 - rect.top - rect.bottom,
  });
  assert.deepEqual(plotSize(bars(), "card", { width: 0, height: 0 }), { width: 0, height: 0 });
});

test("数值轴刻度数随绘图区尺寸变化：每 80px 一个，限制在 2–10；尺寸未知时取 4", () => {
  const ticks = (viewport: { width: number; height: number }) =>
    (chartOption(bars(), state({ viewport })).yAxis as { splitNumber: number }[])[0]!.splitNumber;
  const rect = gridRect(bars(), "card");
  assert.equal(ticks({ width: 0, height: 0 }), 4);
  assert.equal(ticks({ width: 400, height: 240 + rect.top + rect.bottom }), 3);
  assert.equal(ticks({ width: 400, height: 100 + rect.top + rect.bottom }), 2);
  assert.equal(ticks({ width: 400, height: 2000 }), 10);
});

test("每个点宽度不足 12px 时折线圆点与衬底圈一起收起，只在指针悬停时显示", () => {
  const dense = cartesian([series("在职人数", Array(20).fill(1))]);
  const symbols = (width: number) =>
    drawn(dense, { viewport: { width, height: 300 } }).map((item) => item.showSymbol);
  const rect = gridRect(dense, "card");
  assert.deepEqual(symbols(240 + rect.left + rect.right), [true, true]);
  assert.deepEqual(symbols(200 + rect.left + rect.right), [false, false]);
});

test("每条数值轴都写明单位；同轴多条系列时轴用中性色，独占一轴时才随系列着色", () => {
  const dual = cartesian(
    [
      series("离职人数", [80, 90], { quantity: "flow", mark: "bar", color: "#3564cf" }),
      series("离职率", [0.011, 0.015], { quantity: "rate", axis: 1, color: "#c2410c" }),
    ],
    {
      axes: [
        { title: "离职人数", quantity: "flow", color: "#3564cf" },
        { title: "离职率（%）", quantity: "rate", color: "#c2410c" },
      ],
    },
  );
  const axes = chartOption(dual, state()).yAxis as Drawn[];
  assert.deepEqual(
    axes.map((axis) => [axis.name, axis.nameTextStyle.color, axis.axisLabel.color]),
    [
      ["离职人数", "#3564cf", "#3564cf"],
      ["离职率（%）", "#c2410c", "#c2410c"],
    ],
  );
  assert.equal(axes[1]!.axisLabel.formatter(-0.123), "−12.3%");
  assert.equal(axes[0]!.axisLabel.formatter(1234), "1,234");
  assert.equal(axes[1]!.splitLine.show, false);
  assert.deepEqual(
    drawn(dual).map((item) => [item.id, item.type, item.yAxisIndex]),
    [
      ["s:0", "bar", 0],
      ["s:1", "line", 1],
      ["halo:1", "line", 1],
    ],
  );

  const shared = cartesian([series("A 部门", [1, 2]), series("B 部门", [2, 3])], {
    axes: [{ title: "存量", quantity: "stock" }],
  });
  const [only] = chartOption(shared, state()).yAxis as Drawn[];
  assert.equal(only!.name, "存量");
  assert.equal(only!.nameTextStyle.color, CHART_CHROME.axisText.light);
});

test("折线语言：空心圆点、激活点变实心、单系列填面积，最新一期带实心标记与同色衬底", () => {
  const [line, halo] = drawn(trend());
  assert.equal(line!.id, seriesId(0));
  assert.deepEqual(line!.itemStyle, { color: "#ffffff", borderColor: "#3564cf", borderWidth: 1.5 });
  assert.deepEqual(line!.lineStyle, { width: 1.5, color: "#3564cf" });
  assert.deepEqual(line!.areaStyle.color.colorStops, [
    { offset: 0, color: "rgba(53, 100, 207, 0.05)" },
    { offset: 0.7, color: "rgba(53, 100, 207, 0)" },
  ]);
  assert.deepEqual(line!.emphasis.itemStyle, {
    color: "#3564cf",
    borderColor: "#ffffff",
    borderWidth: 1.5,
  });
  assert.equal(line!.emphasis.lineStyle.color, line!.lineStyle.color);
  assert.deepEqual(
    line!.markPoint.data.map((mark: Drawn) => [mark.name, mark.coord]),
    [["latest", [2, 140]]],
  );
  assert.equal(line!.smooth, 1 / 3);
  assert.equal(halo!.id, haloId(0));
  assert.equal(halo!.smooth, line!.smooth);
  assert.ok(halo!.symbolSize > line!.symbolSize);
  assert.equal(halo!.itemStyle.color, CHART_CHROME.surface.light);
  assert.equal(halo!.z, line!.z - 1);
  const tooltip = chartOption(trend(), state()).tooltip as Drawn;
  assert.deepEqual(tooltip.axisPointer.lineStyle.type, [3, 3]);
  assert.equal(tooltip.triggerOn, "mousemove|click");
});

test("无法解析的自定义颜色改用低不透明度平涂，暗色主题按色表替换", () => {
  const custom = drawn(cartesian([series("人数", [1, 2], { color: "var(--brand)" })]));
  assert.deepEqual(custom[0]!.areaStyle, { color: "var(--brand)", opacity: 0.05 });
  const dark = drawn(trend(), { dark: true });
  assert.notEqual(dark[0]!.lineStyle.color, "#3564cf");
  assert.equal(dark[0]!.itemStyle.color, CHART_CHROME.surface.dark);
});

const compared = (mark: "line" | "bar") =>
  cartesian(
    [
      series("在职人数", [100, 120], { mark }),
      series("2025-11", [90, 95], { mark, pair: 0, color: CHART_CHROME.reference.light }),
    ],
    { comparison: { current: "2026-11", reference: "2025-11" } },
  );

test("趋势对比：对照是压在当期下方的虚线，不填面积也不带衬底", () => {
  const items = drawn(compared("line"));
  const current = byId(items, seriesId(0))!;
  const reference = byId(items, seriesId(1))!;
  assert.equal(reference.lineStyle.type, "dashed");
  assert.equal(reference.areaStyle, undefined);
  assert.ok(current.areaStyle);
  assert.ok(reference.z < current.z);
  assert.ok(reference.symbolSize < current.symbolSize);
  assert.equal(byId(items, haloId(1)), undefined);
  assert.ok(byId(items, haloId(0)));
});

test("分组对比柱：对照在左、当期在右，各自按 id 寻址", () => {
  const items = drawn(compared("bar"));
  assert.deepEqual(
    items.map((item) => [item.id, item.name, item.type]),
    [
      ["s:1", "2025-11", "bar"],
      ["s:0", "在职人数", "bar"],
    ],
  );
  const multi = cartesian([
    series("A", [1], { mark: "bar" }),
    series("B", [2], { mark: "bar" }),
    series("A · 对照", [1], { mark: "bar", pair: 0 }),
    series("B · 对照", [2], { mark: "bar", pair: 1 }),
  ]);
  assert.deepEqual(
    drawn(multi).map((item) => item.id),
    ["s:2", "s:0", "s:3", "s:1"],
  );
});

test("聚焦把一条系列与它的对照成对点亮，其余统一失焦；补丁不重发数据", () => {
  const model = cartesian(
    [
      series("A", [1, 2], { color: "#3564cf" }),
      series("B", [2, 3], { color: "#c2410c" }),
      series("A · 对照", [1, 1], { pair: 0, color: "#3564cf" }),
      series("B · 对照", [2, 2], { pair: 1, color: "#c2410c" }),
    ],
    { latest: { index: 1, label: "2026-02" } },
  );
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => inFocus(model, i, 0)),
    [true, false, true, false],
  );
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => inFocus(model, i, 3)),
    [false, true, false, true],
  );
  assert.ok([0, 1, 2, 3].every((i) => inFocus(model, i, null)));

  const patch = focusPatch(model, 0, state()).series as Drawn[];
  assert.ok(patch.every((item) => !("data" in item)));
  const lit = byId(patch, seriesId(0))!;
  const reference = byId(patch, seriesId(2))!;
  const dimmed = byId(patch, seriesId(1))!;
  const blurred = CHART_CHROME.blurred.light;
  assert.equal(lit.lineStyle.color, "#3564cf");
  assert.equal(reference.lineStyle.color, "#3564cf");
  assert.equal(reference.lineStyle.type, "dashed");
  assert.equal(dimmed.lineStyle.color, blurred);
  assert.equal(dimmed.itemStyle.borderColor, blurred);
  assert.equal(dimmed.emphasis.lineStyle.color, blurred);
  assert.equal(dimmed.markPoint.data[0].itemStyle.color, blurred);
  assert.equal(byId(patch, seriesId(3))!.lineStyle.color, blurred);
  assert.ok(lit.z > dimmed.z && reference.z > dimmed.z);
  assert.equal(byId(patch, haloId(1))!.lineStyle.opacity, 0);
  assert.equal(byId(patch, haloId(0))!.lineStyle.opacity, 1);

  const rest = focusPatch(model, null, state()).series as Drawn[];
  const initial = drawn(model);
  for (const i of [0, 1, 2, 3]) {
    assert.equal(byId(rest, seriesId(i))!.z, byId(initial, seriesId(i))!.z);
    assert.equal(byId(rest, seriesId(i))!.lineStyle.color, model.series[i]!.color);
  }
});

test("固定读数只冻结指针，不重建图表", () => {
  assert.deepEqual(pinPatch(true), { tooltip: { triggerOn: "none" } });
  assert.deepEqual(pinPatch(false), { tooltip: { triggerOn: "mousemove|click" } });
});

test("治理图层 · 受保护单元格在原位画锁，绝不与缺失同形", () => {
  const model = cartesian([
    series("人数", [10, null, null], {
      mark: "bar",
      suppressed: [false, true, false],
    }),
  ]);
  const [bar] = drawn(model, { viewport: { width: 400, height: 300 } });
  const marks = bar!.markPoint.data as Drawn[];
  assert.equal(marks.length, 1);
  assert.equal(marks[0]!.name, "protected");
  assert.deepEqual(marks[0]!.coord, [1, 0]);
  assert.match(marks[0]!.symbol, /^path:\/\//);
  assert.equal(marks[0]!.y, 300 - PLOT_PADDING.card.bottom - 9);
  assert.equal(bar!.markPoint.silent, true);
  assert.deepEqual(bar!.data, [10, null, null]);

  const unsized = drawn(model)[0]!.markPoint.data[0] as Drawn;
  assert.equal("y" in unsized, false);
  assert.equal(
    drawn(cartesian([series("人数", [10, null], { mark: "bar" })]))[0]!.markPoint,
    undefined,
  );
});

test("治理图层 · 未满期样本：折线末段改为淡色虚线尾，柱降低不透明度，横轴标注星号", () => {
  const line = cartesian([series("留存率", [0.9, 0.8, 0.7, 0.6], { quantity: "rate" })], {
    censored: ["2026-03", "2026-04"],
  });
  const items = drawn(line);
  assert.deepEqual(byId(items, seriesId(0))!.data, [0.9, 0.8, null, null]);
  const tail = byId(items, tailId(0))!;
  assert.deepEqual(tail.data, [null, { value: 0.8, symbol: "none" }, 0.7, 0.6]);
  assert.deepEqual(tail.lineStyle.type, [4, 4]);
  assert.ok(tail.lineStyle.opacity < 1);
  assert.equal(tail.symbol, "circle");
  assert.equal(tail.itemStyle.color, CHART_CHROME.surface.light);
  assert.equal(tail.silent, true);
  const axis = chartOption(line, state()).xAxis as Drawn;
  assert.equal(axis.axisLabel.formatter("2026-03"), "2026-03 *");
  assert.equal(axis.axisLabel.formatter("2026-01"), "2026-01");
  const patch = focusPatch(line, null, state()).series as Drawn[];
  assert.ok(byId(patch, tailId(0)));

  const scattered = cartesian([series("留存率", [0.9, 0.8, 0.7])], { censored: ["2026-02"] });
  assert.equal(byId(drawn(scattered), tailId(0)), undefined);
  assert.deepEqual(byId(drawn(scattered), seriesId(0))!.data, [0.9, 0.8, 0.7]);

  const bar = cartesian([series("入职人数", [5, 6, 7], { mark: "bar", quantity: "flow" })], {
    censored: ["2026-03"],
  });
  assert.deepEqual(drawn(bar)[0]!.data, [5, 6, { value: 7, itemStyle: { opacity: 0.45 } }]);
});

test("分类上的第二量纲以菱形点落在柱上，不连线", () => {
  const model = cartesian([
    series("在职人数", [10, 20], { mark: "bar", quantity: "stock" }),
    series("离职率", [0.1, 0.2], { mark: "point", quantity: "rate", axis: 1 }),
  ]);
  const point = byId(drawn(model), seriesId(1))!;
  assert.equal(point.type, "line");
  assert.equal(point.lineStyle.width, 0);
  assert.equal(point.symbol, "diamond");
  assert.equal(point.showSymbol, true);
  assert.equal(byId(drawn(model), haloId(1)), undefined);
  const tooltip = chartOption(model, state()).tooltip as Drawn;
  assert.equal(tooltip.axisPointer.type, "shadow");
});

const LATE = ["2026-03", "2026-04"];
const immatureTrend = (censored: string[]) =>
  cartesian(
    [
      series("留存率", [0.9, 0.8, 0.7, 0.6], { quantity: "rate" }),
      series("2025", [0.85, 0.8, 0.75, 0.7], { quantity: "rate", pair: 0 }),
    ],
    { censored, comparison: { current: "2026", reference: "2025" } },
  );

test("未满期只影响当期：对照早已满期，折线不截断，柱不变淡", () => {
  const items = drawn(immatureTrend(LATE));
  assert.deepEqual(byId(items, seriesId(0))!.data, [0.9, 0.8, null, null]);
  assert.deepEqual(byId(items, seriesId(1))!.data, [0.85, 0.8, 0.75, 0.7]);
  assert.equal(byId(items, tailId(1)), undefined);

  const paired = cartesian(
    [
      series("入职人数", [5, 6], { mark: "bar", quantity: "flow" }),
      series("2025", [4, 7], { mark: "bar", quantity: "flow", pair: 0 }),
    ],
    { censored: ["2026-02"] },
  );
  const bars = drawn(paired);
  assert.deepEqual(byId(bars, seriesId(0))!.data, [5, { value: 6, itemStyle: { opacity: 0.45 } }]);
  assert.deepEqual(byId(bars, seriesId(1))!.data, [4, 7]);
});

test("所有时点都未满期时，整条当期线画成虚线，没有任何一段冒充已满期", () => {
  const model = immatureTrend(["2026-01", "2026-02", ...LATE]);
  const items = drawn(model);
  assert.deepEqual(byId(items, seriesId(0))!.data, [null, null, null, null]);
  assert.deepEqual(byId(items, tailId(0))!.data, [0.9, 0.8, 0.7, 0.6]);
  assert.deepEqual(byId(items, seriesId(1))!.data, [0.85, 0.8, 0.75, 0.7]);
});

test("衬底只垫在已满期的一段下面，不垫半透明的虚线尾", () => {
  for (const censored of [LATE, ["2026-01", "2026-02", ...LATE], []]) {
    const items = drawn(immatureTrend(censored));
    assert.deepEqual(byId(items, haloId(0))!.data, byId(items, seriesId(0))!.data);
  }
});

test("对照柱是带描边的浅色柱，与任何当期柱都不同形；明暗主题与失焦时同样如此", () => {
  const color = "#3564cf";
  const model = cartesian([
    series("A", [1, 2], { mark: "bar", color }),
    series("B", [2, 3], { mark: "bar", color: "#c2410c" }),
    series("A · 对照", [1, 1], { mark: "bar", pair: 0, color }),
    series("B · 对照", [2, 2], { mark: "bar", pair: 1, color: "#c2410c" }),
  ]);
  for (const dark of [false, true]) {
    const items = drawn(model, { dark });
    for (const [current, reference] of [
      [0, 2],
      [1, 3],
    ] as const) {
      const solid = byId(items, seriesId(current))!.itemStyle;
      const outlined = byId(items, seriesId(reference))!;
      assert.equal(outlined.itemStyle.borderColor, solid.color);
      assert.equal(outlined.itemStyle.borderWidth, 1);
      assert.equal(outlined.itemStyle.color, referenceFill(solid.color));
      assert.match(outlined.itemStyle.color, /^rgba\(.+, 0\.2\)$/);
      assert.deepEqual(outlined.emphasis.itemStyle, outlined.itemStyle);
      assert.equal(solid.borderWidth, undefined);
    }
    const patch = focusPatch(model, 0, state({ dark })).series as Drawn[];
    const lit = byId(patch, seriesId(2))!.itemStyle;
    const blurred = byId(patch, seriesId(3))!.itemStyle;
    assert.deepEqual(lit, byId(items, seriesId(2))!.itemStyle);
    assert.equal(blurred.borderColor, byId(patch, seriesId(1))!.itemStyle.color);
    assert.notEqual(blurred.borderColor, lit.borderColor);
  }
  // Without a parsable color the outline alone tells the reference apart.
  assert.equal(referenceFill("var(--brand)"), "transparent");
});

/** Tick labels ECharts itself puts on each value axis. */
function tickLabels(model: ChartModel, viewport: { width: number; height: number }): string[][] {
  const instance = echarts.init(null, null, { renderer: "svg", ssr: true, ...viewport });
  const option = chartOption(model, state({ viewport }));
  instance.setOption(option as Parameters<typeof instance.setOption>[0]);
  const labels = (option.yAxis as Drawn[]).map((axis, i) => {
    const { scale } = (
      instance as unknown as {
        getModel: () => { getComponent: (type: string, index: number) => { axis: Drawn } };
      }
    )
      .getModel()
      .getComponent("yAxis", i).axis;
    return scale.getTicks().map(({ value }: { value: number }) => axis.axisLabel.formatter(value));
  });
  instance.dispose();
  return labels;
}

test("数值轴留白容得下 ECharts 实际画出的每个刻度：小数、比率、负数与双轴对齐都不裁切", () => {
  const samples: [number[], QuantityKind][] = [
    [[0.025, 0.012], "rate"],
    [[-0.0125, 0.025], "rate"],
    [[0.125], "rate"],
    [[-0.125, 0.125], "rate"],
    [[0.7, 1.1], "duration"],
    [[-2.4, 1.7], "stock"],
    [[1_234_567], "stock"],
    [[-1200, 300], "flow"],
    [[0], "stock"],
    [[], "stock"],
  ];
  const width = (label: string) => [...label].length * 6.5;
  for (const [values, quantity] of samples)
    for (const height of [120, 200, 320, 480, 900]) {
      const lead = series("值", values, { mark: "bar", quantity });
      const other = series("另一值", [0.031, 0.047], { quantity: "rate", axis: 1 });
      for (const model of [cartesian([lead]), cartesian([lead, other])]) {
        const { left, right } = plotInset(model);
        tickLabels(model, { width: 640, height }).forEach((labels, i) => {
          for (const label of labels)
            assert.ok(width(label) <= (i === 0 ? left : right), `${label} @${height}`);
        });
      }
    }
});

const dualAxis = (lead: number[]) =>
  cartesian([
    series("净增人数", lead, { mark: "bar", quantity: "flow" }),
    series("离职率", [0.1, 0.2], { quantity: "rate", axis: 1 }),
  ]);

test("双数值轴对齐刻度，轴名各占一半绘图宽度；单轴不对齐也不减半", () => {
  const viewport = { width: 360, height: 300 };
  const model = dualAxis([3, 5]);
  const plot = plotSize(model, "card", viewport);
  const axes = chartOption(model, state({ viewport })).yAxis as Drawn[];
  assert.ok(axes.every((axis) => axis.alignTicks === true));
  const captions = axes.map((axis) => axis.nameTextStyle.width as number);
  assert.ok(captions[0]! + captions[1]! < plot.width);
  assert.ok(axes.every((axis) => axis.nameTextStyle.overflow === "truncate"));

  const [only] = chartOption(bars(), state({ viewport })).yAxis as Drawn[];
  assert.equal(only!.alignTicks, undefined);
  assert.ok(only!.nameTextStyle.width > captions[0]!);
});

test("取值跨越零时画出零线，落在跨零的那条数值轴上；不跨零不画", () => {
  const line = (model: ChartModel) => (chartOption(model, state()).xAxis as Drawn).axisLine;
  assert.deepEqual(line(bars()), { show: false });
  assert.deepEqual(line(dualAxis([-3, -5])), { show: false });
  const crossed = line(dualAxis([-3, 5]));
  assert.deepEqual([crossed.show, crossed.onZero, crossed.onZeroAxisIndex], [true, true, 0]);
  assert.equal(crossed.lineStyle.color, CHART_CHROME.zeroLine.light);
  const second = cartesian([
    series("在职人数", [3, 5], { mark: "bar", quantity: "stock" }),
    series("净增率", [-0.1, 0.2], { quantity: "rate", axis: 1 }),
  ]);
  assert.equal(line(second).onZeroAxisIndex, 1);
});

/** Category labels ECharts itself draws; one cut short ends in an ellipsis. */
function drawnLabels(names: string[], width: number, censored?: string[]): string[] {
  const model = cartesian(
    [series("在职人数", Array(names.length).fill(5), { mark: "bar", quantity: "stock" })],
    { categories: labelled(...names), censored },
  );
  const viewport = { width, height: 260 };
  const instance = echarts.init(null, null, { renderer: "svg", ssr: true, ...viewport });
  instance.setOption(
    chartOption(model, state({ viewport })) as Parameters<typeof instance.setOption>[0],
  );
  const svg = instance.renderToSVGString();
  instance.dispose();
  const texts = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => match[1]!);
  return texts.filter((text) =>
    names.some((name) => name.startsWith(text.slice(0, 4)) && text.length > 3),
  );
}

test("横轴长标签截断后各列都有名称；列太窄时等距省略，时点标签从不截断", () => {
  const orgs = [
    "客户解决方案与交付事业部华东大区",
    "产品与技术事业部",
    "企业职能中心",
    "战略发展与投资管理办公室",
  ];
  const narrow = drawnLabels(orgs, 480);
  assert.equal(narrow.length, 4);
  assert.ok(narrow[0]!.endsWith("..."), narrow[0]);
  assert.ok(narrow.includes("企业职能中心"));
  assert.deepEqual(drawnLabels(orgs, 1200), orgs);

  const days = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, "0")}`);
  const shown = drawnLabels(days, 640, days);
  assert.ok(shown.length >= 5 && shown.length < days.length);
  for (const label of shown) assert.match(label, /^2026-11-\d\d \*$/);
  const steps = shown.map((label) => Number(label.slice(8, 10)));
  assert.equal(new Set(steps.slice(1).map((day, i) => day - steps[i]!)).size, 1);

  const months = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`);
  assert.deepEqual(drawnLabels(months, 900), months);
  const unsized = chartOption(bars(), state()).xAxis as Drawn;
  assert.equal(unsized.axisLabel.interval, undefined);
});

test("同一类目有多条系列受保护时，锁标自下而上错开，各自可见", () => {
  const model = cartesian([
    series("A", [null, 1], { suppressed: [true, false] }),
    series("B", [2, null], { suppressed: [false, true] }),
    series("C", [null, 3], { suppressed: [true, false] }),
    series("D", [null, null], { suppressed: [true, true] }),
  ]);
  const items = drawn(model, { viewport: { width: 400, height: 300 } });
  const locks = [0, 1, 2, 3].flatMap((i) =>
    (byId(items, seriesId(i))!.markPoint.data as Drawn[])
      .filter((mark) => mark.name === "protected")
      .map((mark) => [mark.coord[0], mark.y] as const),
  );
  for (const at of [0, 1]) {
    const heights = locks.filter(([j]) => j === at).map(([, y]) => y);
    assert.equal(heights.length, at === 0 ? 3 : 2);
    for (const [i, y] of heights.slice(1).entries()) assert.ok(heights[i]! - y >= 11);
  }
});

test("图表选项只由模型与渲染状态决定，不读取全局环境", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");
  Object.defineProperty(globalThis, "matchMedia", {
    configurable: true,
    value: () => {
      throw new Error("chartOption must not read the environment");
    },
  });
  try {
    assert.equal(chartOption(trend(), state()).animation, true);
    assert.equal(chartOption(trend(), state({ reducedMotion: true })).animation, false);
  } finally {
    if (previous) Object.defineProperty(globalThis, "matchMedia", previous);
    else Reflect.deleteProperty(globalThis, "matchMedia");
  }
});

test("类目标签只在有去处时才响应点击", () => {
  assert.equal((chartOption(bars(), state()).xAxis as Drawn).triggerEvent, undefined);
  const clickable = chartOption(bars(), state({ labelAction: true })).xAxis as Drawn;
  assert.equal(clickable.triggerEvent, true);
});
