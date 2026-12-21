import assert from "node:assert/strict";
import { test } from "node:test";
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
  type RenderState,
  seriesId,
  tailId,
} from "../src/compiler/chart_render.ts";
import type { ChartModel } from "../src/components/ViewModels.ts";
import { CHART_CHROME } from "../src/design_tokens.ts";
import { cartesian, series } from "./_model.ts";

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
  assert.deepEqual(tail.data, [null, 0.8, 0.7, 0.6]);
  assert.deepEqual(tail.lineStyle.type, [4, 4]);
  assert.ok(tail.lineStyle.opacity < 1);
  assert.equal(tail.symbol, "emptyCircle");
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
