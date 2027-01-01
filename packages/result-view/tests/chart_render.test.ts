import { CHART_PALETTES, resolveChartStyle, STANDARD_STYLE } from "../src/chart_config.ts";
import assert from "node:assert/strict";
import { test } from "bun:test";
import type { QuantityKind } from "@pa/kernel/protocol";
import { BarChart, LineChart } from "echarts/charts";
import { GridComponent, MarkPointComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import {
  chartLayout,
  chartOption,
  focusPatch,
  haloId,
  inFocus,
  namesFit,
  pinPatch,
  referenceFill,
  type RenderState,
  seriesId,
  tailId,
} from "../src/compiler/chart_render.ts";
import type { ChartModel } from "../src/components/ViewModels.ts";
import { CHART_CHROME } from "../src/design_tokens.ts";
import { cartesian, INK, labelled, SECOND_INK, series } from "./_model.ts";

echarts.use([
  BarChart,
  LineChart,
  GridComponent,
  MarkPointComponent,
  TooltipComponent,
  SVGRenderer,
]);

const state = (over: Partial<RenderState> = {}): RenderState => ({
  ink: resolveChartStyle(STANDARD_STYLE, false),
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

const UNSIZED = { width: 0, height: 0 };
const insets = (model: ChartModel) => chartLayout(model, UNSIZED).grid;

test("绘图区的位置由 chartLayout 给出，ECharts 不再收缩，也不画边框", () => {
  for (const model of [bars(), trend()]) {
    const viewport = { width: 640, height: 320 };
    const { grid, plot } = chartLayout(model, viewport);
    const option = chartOption(model, state({ viewport })).grid as Record<string, unknown>;
    assert.deepEqual(option, { containLabel: false, ...grid });
    assert.deepEqual(plot, {
      width: 640 - grid.left - grid.right,
      height: 320 - grid.top - grid.bottom,
    });
  }
  assert.deepEqual(chartLayout(bars(), UNSIZED).plot, UNSIZED);
});

test("数值轴留白随最宽刻度自适应，折线与柱图一样让位，刻度不压在线上", () => {
  const small = insets(bars());
  const large = insets(
    cartesian([series("人数", [1_234_567], { mark: "bar", quantity: "stock" })]),
  );
  assert.ok(small.left >= 24);
  assert.ok(large.left > small.left);
  assert.ok(insets(trend()).left >= small.left);

  const dual = insets(
    cartesian([
      series("离职人数", [80, 90], { quantity: "flow", mark: "bar" }),
      series("离职率", [0.011, 0.015], { quantity: "rate", axis: 1 }),
    ]),
  );
  assert.ok(dual.left >= 24 && dual.right >= 24);
  const negative = insets(
    cartesian([series("净增", [-1200, 300], { mark: "bar", quantity: "flow" })]),
  );
  assert.ok(negative.left > insets(cartesian([series("净增", [1200], { mark: "bar" })])).left);
});

/** The end value each line carries, by its series. */
const endValues = (model: ChartModel, height = 300) =>
  drawn(model, { viewport: { width: 640, height } }).flatMap((item) =>
    ((item.markPoint?.data ?? []) as Drawn[]).flatMap((mark) =>
      mark.label?.show ? [mark.label.formatter] : [],
    ),
  );

test("折线末端写出最新值；末值挤在一起、系列过多或末期不在图末时交给图例与读数", () => {
  const lines = (...ends: number[]) =>
    cartesian(
      ends.map((end, i) => series(`部门${i}`, [10, 20, end], { quantity: "stock" })),
      { latest: { index: 2, label: "2026-03" } },
    );
  assert.deepEqual(endValues(lines(1400)), ["1,400"]);
  assert.deepEqual(endValues(lines(100, 60)), ["100", "60"]);
  assert.deepEqual(endValues(lines(100, 99)), []);
  assert.deepEqual(endValues(lines(100, 80, 60, 40, 20)), []);
  assert.deepEqual(endValues({ ...lines(100), latest: { index: 1, label: "2026-02" } }), []);
  const wide = chartLayout(lines(1_234_567), { width: 640, height: 300 });
  const narrow = chartLayout(lines(9), { width: 640, height: 300 });
  assert.ok(wide.grid.right > narrow.grid.right);
});

test("数值轴刻度数随绘图区高度变化：每 64px 一个，限制在 2–6；尺寸未知时取 4", () => {
  const ticks = (viewport: { width: number; height: number }) =>
    (chartOption(bars(), state({ viewport })).yAxis as { splitNumber: number }[])[0]!.splitNumber;
  const { top, bottom } = insets(bars());
  assert.equal(ticks(UNSIZED), 4);
  assert.equal(ticks({ width: 400, height: 256 + top + bottom }), 4);
  assert.equal(ticks({ width: 400, height: 80 + top + bottom }), 2);
  assert.equal(ticks({ width: 400, height: 2000 }), 6);
});

test("每个点宽度不足 22px 时折线圆点与衬底圈一起收起；连不成线的孤点仍单独标出", () => {
  const values = [1, 2, null, 4, null, ...Array<number>(15).fill(1)];
  const dense = cartesian([series("在职人数", values)]);
  const { left, right } = insets(dense);
  const at = (plot: number) =>
    drawn(dense, { viewport: { width: plot + left + right, height: 300 } });
  const isolated = (items: Drawn[]) =>
    ((items[0]!.markPoint?.data ?? []) as Drawn[])
      .filter((mark) => mark.name === "isolated")
      .map((mark) => mark.coord);
  assert.deepEqual(
    at(480).map((item) => item.showSymbol),
    [true, true],
  );
  assert.deepEqual(isolated(at(480)), []);
  assert.deepEqual(
    at(400).map((item) => item.showSymbol),
    [false, false],
  );
  assert.deepEqual(isolated(at(400)), [[3, 4]]);
});

test("多线趋势保留末期、断点和对照孤点，隐藏重复的圆圈与衬底", () => {
  const chart = cartesian(
    [series("人数", [1, 2, null, 4, null, 6]), series("对照", [2, 3, 4, 5, null, 7], { pair: 0 })],
    { latest: { index: 5, label: "2026-06" } },
  );
  const lines = drawn(chart, { viewport: { width: 900, height: 300 } });
  assert.ok(lines.every((line) => !line.showSymbol && !line.smooth));
  const marks = (i: number) =>
    lines
      .find((line) => line.id === seriesId(i))!
      .markPoint.data.map((mark: Drawn) => [mark.name, mark.coord]);
  assert.deepEqual(marks(0), [
    ["latest", [5, 6]],
    ["isolated", [3, 4]],
  ]);
  assert.deepEqual(marks(1), [["isolated", [5, 7]]]);
});

test("两条数值轴各自写明单位并随系列着色；只有一条轴时不写轴名，用中性色", () => {
  const dual = cartesian(
    [
      series("离职人数", [80, 90], { quantity: "flow", mark: "bar" }),
      series("离职率", [0.011, 0.015], { quantity: "rate", axis: 1 }),
    ],
    {
      axes: [
        { title: "离职人数", quantity: "flow", series: 0 },
        { title: "离职率（%）", quantity: "rate", series: 1 },
      ],
    },
  );
  const axes = chartOption(dual, state()).yAxis as Drawn[];
  assert.deepEqual(
    axes.map((axis) => [axis.name, axis.nameTextStyle.color, axis.axisLabel.color]),
    [
      ["离职人数", INK, INK],
      ["离职率（%）", SECOND_INK, SECOND_INK],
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
  assert.equal(only!.name, undefined);
  assert.equal(only!.axisLabel.color, CHART_CHROME.axisText.light);
});

test("折线语言：空心圆点、激活点变实心、单系列填面积，最新一期带实心标记，衬底与底色相同", () => {
  const [line, halo] = drawn(trend());
  assert.equal(line!.id, seriesId(0));
  assert.deepEqual(line!.itemStyle, {
    color: CHART_CHROME.surface.light,
    borderColor: INK,
    borderWidth: 1.5,
  });
  assert.deepEqual(line!.lineStyle, { width: 2, color: INK, cap: "round", join: "round" });
  const [top, bottom] = line!.areaStyle.color.colorStops as { color: string }[];
  assert.match(top!.color, /^rgba\(.+, 0\.08\)$/);
  assert.match(bottom!.color, /^rgba\(.+, 0\)$/);
  assert.deepEqual(line!.emphasis.itemStyle, {
    color: INK,
    borderColor: CHART_CHROME.surface.light,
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
  assert.equal(tooltip.axisPointer.type, "line");
  assert.equal(tooltip.triggerOn, "mousemove|click");
});

test("自定义颜色用于渐变，深色外观使用对应的系列色", () => {
  const custom = drawn(trend(), {
    ink: resolveChartStyle({ ...STANDARD_STYLE, palette: ["#315f55"] }, false),
  });
  assert.equal(custom[0]!.areaStyle.color.colorStops[0].color, "rgba(49, 95, 85, 0.08)");
  const dark = drawn(trend(), { ink: resolveChartStyle(STANDARD_STYLE, true) });
  assert.notEqual(dark[0]!.lineStyle.color, INK);
  assert.equal(dark[0]!.itemStyle.color, CHART_CHROME.surface.dark);
});

const compared = (mark: "line" | "bar") =>
  cartesian(
    [series("在职人数", [100, 120], { mark }), series("2025-11", [90, 95], { mark, pair: 0 })],
    { comparison: { current: "2026-11", reference: "2025-11" } },
  );

test("趋势对比：对照是压在当期下方的虚线，不填面积也不带衬底", () => {
  const items = drawn(compared("line"));
  const current = byId(items, seriesId(0))!;
  const reference = byId(items, seriesId(1))!;
  assert.deepEqual(reference.lineStyle.type, [4, 3]);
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
      series("A", [1, 2]),
      series("B", [2, 3]),
      series("A · 对照", [1, 1], { pair: 0 }),
      series("B · 对照", [2, 2], { pair: 1 }),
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
  assert.equal(lit.lineStyle.color, INK);
  assert.equal(reference.lineStyle.color, INK);
  assert.deepEqual(reference.lineStyle.type, [4, 3]);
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
    assert.equal(byId(rest, seriesId(i))!.lineStyle.color, i % 2 === 0 ? INK : SECOND_INK);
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
  assert.equal(marks[0]!.y, 300 - insets(model).bottom - 9);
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
  assert.deepEqual(
    line.categories.map(({ label }, i) => axis.axisLabel.formatter(label, i)),
    ["2026年1月", "2月", "3月 *", "4月 *"],
  );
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

test("柱上的点画在所有柱之上：点系列排在柱之前、柱被聚焦时，每个点都仍可见", () => {
  const bar = (name: string, values: number[]) =>
    series(name, values, { mark: "bar", quantity: "stock" });
  const model = cartesian(
    [
      bar("在职人数", [1078, 898, 270]),
      series("编制使用率", [0.931, 0.938, 0.971], {
        mark: "point",
        quantity: "rate",
        axis: 1,
      }),
      bar("计划编制", [1158, 957, 278]),
      bar("编制缺口", [80, 59, 8]),
    ],
    { temporal: false, categories: labelled("甲", "乙", "丙") },
  );
  const viewport = { width: 640, height: 320 };
  for (const focused of [null, 0, 2]) {
    const instance = echarts.init(null, null, { renderer: "svg", ssr: true, ...viewport });
    const set = (option: object) =>
      instance.setOption(option as Parameters<typeof instance.setOption>[0]);
    set(chartOption(model, state({ viewport })));
    if (focused !== null) set(focusPatch(model, focused, state({ viewport })));
    // Drawn later is drawn on top; the id is that of the series a shape belongs to.
    const drawnOrder = [
      ...instance.renderToSVGString().matchAll(/<path[^>]*ecmeta_series_index="(\d)"/g),
    ].map(([, owner]) => Number(owner));
    instance.dispose();
    assert.deepEqual(drawnOrder.slice(-3), [1, 1, 1]);
    assert.equal(drawnOrder.filter((owner) => owner === 1).length, 3);
  }
});

const LATE = ["2026-03", "2026-04"];
const immatureTrend = (censored: string[]) =>
  cartesian(
    [
      series("留存率", [0.9, 0.8, 0.7, 0.6], { quantity: "rate", censored }),
      series("2025", [0.85, 0.8, 0.75, 0.7], { quantity: "rate", pair: 0 }),
    ],
    { comparison: { current: "2026", reference: "2025" } },
  );

test("未满期只影响当期：对照早已满期，折线不截断，柱不变淡", () => {
  const items = drawn(immatureTrend(LATE));
  assert.deepEqual(byId(items, seriesId(0))!.data, [0.9, 0.8, null, null]);
  assert.deepEqual(byId(items, seriesId(1))!.data, [0.85, 0.8, 0.75, 0.7]);
  assert.equal(byId(items, tailId(1)), undefined);

  const paired = cartesian([
    series("入职人数", [5, 6], { mark: "bar", quantity: "flow", censored: ["2026-02"] }),
    series("2025", [4, 7], { mark: "bar", quantity: "flow", pair: 0 }),
  ]);
  const bars = drawn(paired);
  assert.deepEqual(byId(bars, seriesId(0))!.data, [5, { value: 6, itemStyle: { opacity: 0.45 } }]);
  assert.deepEqual(byId(bars, seriesId(1))!.data, [4, 7]);
});

test("未满期只在对照时，折线、焦点和柱都只标注对应的对照时点", () => {
  const model = immatureTrend([]);
  model.series[1]!.censored = LATE;
  const lines = drawn(model);
  assert.deepEqual(byId(lines, seriesId(0))!.data, [0.9, 0.8, 0.7, 0.6]);
  assert.deepEqual(byId(lines, seriesId(1))!.data, [0.85, 0.8, null, null]);
  assert.deepEqual(byId(lines, tailId(1))!.data.slice(2), [0.75, 0.7]);
  assert.equal(byId(lines, haloId(1)), undefined);
  assert.ok(byId(focusPatch(model, 0, state()).series as Drawn[], tailId(1)));
  for (const item of model.series) item.mark = "bar";
  const bars = drawn(model);
  assert.deepEqual(byId(bars, seriesId(0))!.data, [0.9, 0.8, 0.7, 0.6]);
  assert.deepEqual(byId(bars, seriesId(1))!.data[2], { value: 0.75, itemStyle: { opacity: 0.45 } });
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
  const model = cartesian([
    series("A", [1, 2], { mark: "bar" }),
    series("B", [2, 3], { mark: "bar" }),
    series("A · 对照", [1, 1], { mark: "bar", pair: 0 }),
    series("B · 对照", [2, 2], { mark: "bar", pair: 1 }),
  ]);
  for (const dark of [false, true]) {
    const items = drawn(model, { ink: resolveChartStyle(STANDARD_STYLE, dark) });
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
      assert.equal(outlined.emphasis.itemStyle.color, outlined.itemStyle.color);
      assert.equal(outlined.emphasis.itemStyle.borderColor, solid.color);
      assert.equal(outlined.emphasis.itemStyle.borderWidth, 2);
      assert.equal(solid.borderWidth, undefined);
    }
    const patch = focusPatch(model, 0, state({ ink: resolveChartStyle(STANDARD_STYLE, dark) }))
      .series as Drawn[];
    const lit = byId(patch, seriesId(2))!.itemStyle;
    const blurred = byId(patch, seriesId(3))!.itemStyle;
    assert.deepEqual(lit, byId(items, seriesId(2))!.itemStyle);
    assert.equal(blurred.color, referenceFill(byId(patch, seriesId(1))!.itemStyle.color));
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
        const { left, right } = insets(model);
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

test("双数值轴对齐刻度，轴名各占一半绘图宽度；单轴不对齐", () => {
  const viewport = { width: 360, height: 300 };
  const model = dualAxis([3, 5]);
  const { plot } = chartLayout(model, viewport);
  const axes = chartOption(model, state({ viewport })).yAxis as Drawn[];
  assert.ok(axes.every((axis) => axis.alignTicks === true));
  const captions = axes.map((axis) => axis.nameTextStyle.width as number);
  assert.ok(captions[0]! + captions[1]! <= plot.width);
  assert.ok(axes.every((axis) => axis.nameTextStyle.overflow === "truncate"));

  const [only] = chartOption(bars(), state({ viewport })).yAxis as Drawn[];
  assert.equal(only!.alignTicks, undefined);
});

test("取值跨越零时零线落在跨零的那条数值轴上；不跨零时只有图底的基线", () => {
  const line = (model: ChartModel) => (chartOption(model, state()).xAxis as Drawn).axisLine;
  for (const model of [bars(), dualAxis([-3, -5])]) {
    assert.equal(line(model).onZero, undefined);
    assert.equal(line(model).lineStyle.color, CHART_CHROME.baseLine.light);
  }
  const crossed = line(dualAxis([-3, 5]));
  assert.deepEqual([crossed.show, crossed.onZero, crossed.onZeroAxisIndex], [true, true, 0]);
  assert.equal(crossed.lineStyle.color, CHART_CHROME.zeroLine.light);
  const second = cartesian([
    series("在职人数", [3, 5], { mark: "bar", quantity: "stock" }),
    series("净增率", [-0.1, 0.2], { quantity: "rate", axis: 1 }),
  ]);
  assert.equal(line(second).onZeroAxisIndex, 1);
});

/** Every text ECharts itself draws at one width; one cut short ends in an ellipsis. */
function drawnTexts(model: ChartModel, width: number, ink = state().ink): string[] {
  const viewport = { width, height: 260 };
  const instance = echarts.init(null, null, { renderer: "svg", ssr: true, ...viewport });
  instance.setOption(
    chartOption(model, state({ viewport, ink })) as Parameters<typeof instance.setOption>[0],
  );
  const svg = instance.renderToSVGString();
  instance.dispose();
  return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => match[1]!);
}

const pad = (n: number) => String(n).padStart(2, "0");

test("分类名称放不下时按词折成两行，再放不下才截短；窄图里每一组仍有名称", () => {
  const orgs = [
    "客户解决方案与交付事业部华东大区",
    "产品与技术事业部",
    "企业职能中心",
    "战略发展与投资管理办公室",
  ];
  const model = (names: readonly string[]) =>
    cartesian(
      [
        series(
          "在职人数",
          names.map(() => 5),
          { mark: "bar", quantity: "stock" },
        ),
      ],
      {
        temporal: false,
        categories: labelled(...names),
      },
    );
  const named = (names: readonly string[], width: number) =>
    drawnTexts(model(names), width).filter((text) => /[\u4e00-\u9fff]/.test(text));
  assert.deepEqual(named(orgs, 1200), orgs);

  const narrow = named(orgs, 380);
  assert.deepEqual(narrow.slice(2, 4), ["产品与技术", "事业部"]);
  assert.ok(narrow.includes("企业职能中心"));
  assert.ok(narrow[1]!.endsWith("…"), narrow[1]);

  const three = ["产品与技术事业部", "客户解决方案事业部", "企业职能中心"];
  for (const width of [300, 320, 340, 360]) {
    const lines = named(three, width);
    assert.equal(lines.join(""), three.join(""));
    assert.ok(
      lines.every((line) => line.length > 1),
      lines.join("|"),
    );
  }

  // The second line takes its room from the plot, not from the card around it.
  const height = 260;
  const inset = (width: number) => chartLayout(model(orgs), { width, height }).grid.bottom;
  assert.ok(inset(380) > inset(1200));

  // Where a column leaves its name too little, the chart is not drawn in columns.
  const departments = ["工程研发", "销售", "客户成功", "产品管理", "数据分析", "专业服务"];
  const twelve = [...departments, "运营", "用户体验", "人力资源", "信息技术", "财务", "法务合规"];
  assert.equal(namesFit(model(twelve), 640), true);
  assert.equal(named(twelve, 640).join(""), twelve.join(""));
  assert.equal(namesFit(model(twelve), 326), false);
  assert.equal(namesFit(model(three), 326), true);
});

test("时点标签从不截断：放不下时等距抽稀，首尾两期总在，年份只在首个与换年处写出", () => {
  const over = (points: string[], mark: "bar" | "line", width: number, censored?: string[]) =>
    drawnTexts(
      cartesian(
        [
          series(
            "在职人数",
            points.map(() => 5),
            { mark, quantity: "stock" },
          ),
        ],
        {
          categories: labelled(...points),
          censored,
        },
      ),
      width,
    ).filter((text) => /[年月日]/.test(text));

  const days = Array.from({ length: 30 }, (_, i) => `2026-11-${pad(i + 1)}`);
  const shown = over(days, "bar", 640, days);
  assert.ok(shown.length >= 5 && shown.length < days.length);
  assert.equal(shown[0], "2026年11月1日 *");
  for (const label of shown.slice(1)) assert.match(label, /^11月\d+日 \*$/);
  assert.equal(shown.at(-1), "11月30日 *");
  const steps = shown.map((label) => Number(label.match(/月(\d+)日/)![1]));
  const gaps = steps.slice(1).map((day, i) => day - steps[i]!);
  assert.ok(Math.max(...gaps) - Math.min(...gaps) <= 1, gaps.join());

  const months = Array.from(
    { length: 12 },
    (_, i) => `${i < 1 ? 2025 : 2026}-${pad(((i + 11) % 12) + 1)}`,
  );
  assert.deepEqual(over(months, "bar", 1100), [
    "2025年12月",
    "2026年1月",
    ...Array.from({ length: 10 }, (_, i) => `${i + 2}月`),
  ]);
  for (const mark of ["bar", "line"] as const) {
    const narrow = over(months, mark, 320);
    assert.ok(narrow.length >= 2 && narrow.length < 12, narrow.join());
    assert.equal(narrow[0], "2025年12月");
    assert.match(narrow[1]!, /^2026年\d+月$/);
    assert.equal(narrow.at(-1), "11月");
  }
  // One pair of names too close for its months: every other one goes, not only those in the way.
  assert.deepEqual(over(months, "line", 700), [
    "2025年12月",
    "2026年2月",
    "4月",
    "7月",
    "9月",
    "11月",
  ]);
});

test("折线在受保护处断开，锁标落在断口两侧读数的中间，全程受保护时落在底线", () => {
  const model = cartesian([
    series("A", [10, null, 20, null], { suppressed: [false, true, false, true] }),
    series("B", [null, null, null, null], { suppressed: [false, true, false, false] }),
  ]);
  const items = drawn(model, { viewport: { width: 400, height: 300 } });
  const locks = (i: number) =>
    (byId(items, seriesId(i))!.markPoint.data as Drawn[]).filter((m) => m.name === "protected");
  assert.deepEqual(
    locks(0).map((mark) => [mark.coord, "y" in mark]),
    [
      [[1, 15], false],
      [[3, 20], false],
    ],
  );
  assert.equal(locks(1)[0]!.y, 300 - insets(model).bottom - 9);
});

test("同一类目有多条系列受保护时，锁标自下而上错开，各自可见", () => {
  const model = cartesian([
    series("A", [null, 1], { mark: "bar", suppressed: [true, false] }),
    series("B", [2, null], { mark: "bar", suppressed: [false, true] }),
    series("C", [null, 3], { mark: "bar", suppressed: [true, false] }),
    series("D", [null, null], { mark: "bar", suppressed: [true, true] }),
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

test("未满期尾段和虚线聚焦只属于受影响的度量", () => {
  const plot = cartesian(
    [
      series("2024 届", [0.9, 0.8, 0.7]),
      series("2025 届", [0.8, 0.7, 0.6], { censored: ["2026-03"] }),
    ],
    { latest: { index: 2, label: "2026-03" } },
  );
  const rendered = drawn(plot);
  assert.deepEqual(byId(rendered, seriesId(0))!.data, [0.9, 0.8, 0.7]);
  assert.deepEqual(byId(rendered, seriesId(1))!.data, [0.8, 0.7, null]);
  assert.equal(byId(rendered, tailId(0)), undefined);
  assert.ok(byId(rendered, tailId(1)));
  const patch = focusPatch(plot, 0, state()).series as Drawn[];
  assert.equal(byId(patch, tailId(0)), undefined);
  assert.ok(byId(patch, tailId(1)));
  assert.ok(
    !byId(rendered, seriesId(1))!.markPoint?.data.some((mark: Drawn) => mark.name === "latest"),
  );
});

test("柱线混合图中折线及其衬底始终高于柱子（含聚焦柱时），点位于最高数据层，双轴不与末值标重叠", () => {
  const combo = cartesian(
    [
      series("月末在职", [120, 130, 140], { mark: "line", quantity: "stock", axis: 0 }),
      series("入职人数", [15, 18, 22], {
        mark: "bar",
        quantity: "flow",
        axis: 1,
      }),
      series("离职人数", [8, 10, 12], { mark: "bar", quantity: "flow", axis: 1 }),
    ],
    {
      latest: { index: 2, label: "2026-03" },
      axes: [
        { title: "月末在职", quantity: "stock", series: 0 },
        { title: "流量", quantity: "flow" },
      ],
    },
  );
  const items = drawn(combo, { viewport: { width: 640, height: 320 } });
  const line = byId(items, seriesId(0))!;
  const halo = byId(items, haloId(0))!;
  const bar1 = byId(items, seriesId(1))!;
  const bar2 = byId(items, seriesId(2))!;
  assert.ok(halo.z > bar1.z && halo.z > bar2.z);
  assert.ok(line.z > halo.z);
  const patch = focusPatch(combo, 1, state({ viewport: { width: 640, height: 320 } }))
    .series as Drawn[];
  assert.ok(byId(patch, haloId(0))!.z > byId(patch, seriesId(1))!.z);
  assert.ok(byId(patch, seriesId(0))!.z > byId(patch, haloId(0))!.z);
  assert.deepEqual(endValues(combo), []);
});

test("分类折线图（非时序）：直线段（smooth: false）、始终显示数据点、无面积填充、居中对齐类目并支持暗色主题", () => {
  const ordered = cartesian(
    [series("在职人数", [40, 120, 95, 30], { mark: "line", quantity: "stock" })],
    {
      temporal: false,
      categories: labelled("P4", "P5", "P6", "P7"),
    },
  );
  const option = chartOption(ordered, state({ viewport: { width: 64, height: 280 } }));
  const xAxis = option.xAxis as Drawn;
  const tooltip = option.tooltip as Drawn;
  const items = option.series as Drawn[];
  assert.equal(xAxis.boundaryGap, true);
  assert.equal(tooltip.axisPointer.type, "line");
  const main = byId(items, seriesId(0))!;
  const halo = byId(items, haloId(0))!;
  assert.equal(main.type, "line");
  assert.equal(main.smooth, false);
  assert.equal(main.showSymbol, true);
  assert.equal(main.areaStyle, undefined);
  assert.equal(halo.smooth, false);
  assert.equal(halo.showSymbol, true);

  const darkItems = drawn(ordered, {
    ink: resolveChartStyle(STANDARD_STYLE, true),
    viewport: { width: 520, height: 280 },
  });
  assert.equal(byId(darkItems, seriesId(0))!.itemStyle.color, CHART_CHROME.surface.dark);
  assert.equal(byId(darkItems, haloId(0))!.lineStyle.color, CHART_CHROME.surface.dark);
});

test("存量折线始终位于流量柱上方，跨轨月份对齐，柱从零起绘", () => {
  for (const upper of [0, 1] as const) {
    const lower = upper === 0 ? 1 : 0;
    const model = cartesian(
      [
        series("入职", [18, 26, 21], { axis: lower, mark: "bar", quantity: "flow" }),
        series("离职", [10, 8, 16], { axis: lower, mark: "bar", quantity: "flow" }),
        series("在职", [2200, 2218, 2223], {
          axis: upper,
          quantity: "stock",
          censored: ["2026-03"],
        }),
      ],
      { form: "combo" },
    );
    for (const width of [320, 800]) {
      const viewport = { width, height: 260 };
      const instance = echarts.init(null, null, { renderer: "svg", ssr: true, ...viewport });
      try {
        const option = chartOption(
          model,
          state({
            viewport,
            ink: resolveChartStyle(STANDARD_STYLE, width === 320),
            reducedMotion: true,
          }),
        );
        instance.setOption(option as Parameters<typeof instance.setOption>[0]);
        const grids = option.grid as Drawn[];
        assert.ok(grids[upper]!.top < grids[lower]!.top);
        for (const item of option.series as Drawn[]) assert.equal(item.xAxisIndex, item.yAxisIndex);
        for (const month of [0, 1, 2])
          assert.equal(
            instance.convertToPixel({ xAxisIndex: upper }, month),
            instance.convertToPixel({ xAxisIndex: lower }, month),
          );
        assert.equal(
          instance.convertToPixel({ yAxisIndex: lower }, 0),
          viewport.height - grids[lower]!.bottom,
        );
        assert.ok(Number(instance.convertToPixel({ yAxisIndex: upper }, 0)) > viewport.height);
        assert.match(instance.renderToSVGString(), /折线 · 在职/);
      } finally {
        instance.dispose();
      }
    }
    assert.ok(!Array.isArray(chartOption({ ...model, temporal: false }, state()).grid));
  }
});

test("同一份数据和配色下，三种样式区分画法，保留刻度范围与实际数值", () => {
  const viewport = { width: 640, height: 260 };
  for (const dark of [false, true])
    for (const palette of ["classic", "mineral"] as const) {
      const model = trend();
      const views = (["standard", "briefing", "editorial"] as const).map((design) => {
        const ink = resolveChartStyle({ design, palette }, dark);
        const option = chartOption(model, state({ viewport, ink })) as Drawn;
        assert.deepEqual(option.series[0].data, model.series[0]!.values);
        assert.equal(
          option.series[0].lineStyle.color,
          CHART_PALETTES[palette][0]![dark ? "dark" : "light"],
        );
        assert.deepEqual(chartLayout(model, viewport, ink.labels).grid, {
          left: option.grid.left,
          right: option.grid.right,
          top: option.grid.top,
          bottom: option.grid.bottom,
        });
        return option;
      });
      const [standard, briefing, editorial] = views as [Drawn, Drawn, Drawn];
      assert.equal(standard.series[0].showSymbol, true);
      const line = briefing.series[0];
      assert.ok(line.smooth > standard.series[0].smooth);
      assert.equal(line.showSymbol, false);
      assert.equal(line.areaStyle.color.colorStops[1].offset, 1);
      assert.match(line.areaStyle.color.colorStops[0].color, /0\.16\)$/);
      assert.deepEqual(
        line.markPoint.data.map((m: Drawn) => m.name),
        ["reading", "reading", "reading"],
      );
      assert.equal(briefing.yAxis[0].show, false);
      assert.equal(briefing.xAxis.axisLabel.show, false);
      assert.equal(briefing.xAxis.axisLabel.formatter("", 2), "3月");
      assert.equal(editorial.series[0].smooth, false);
      assert.equal(editorial.series[0].areaStyle, undefined);
      assert.equal(editorial.series[0].markPoint.data[0].symbol, "rect");
      assert.ok(editorial.series[0].markPoint.data[0].label.backgroundColor);
      assert.ok(editorial.xAxis.axisLine.lineStyle.width > standard.xAxis.axisLine.lineStyle.width);
    }
});

test("简报只在能完整读数时省略坐标轴；密集、受保护、未满期和多系列保留读数边界", () => {
  const ink = resolveChartStyle({ ...STANDARD_STYLE, design: "briefing" }, false);
  const render = (model: ChartModel, width = 640) =>
    chartOption(model, state({ ink, viewport: { width, height: 260 } })) as Drawn;
  const signed = cartesian([series("净增", [-1, 0, 1])], { latest: trend().latest });
  const censored = cartesian([series("人数", [50, 70, 90], { censored: ["2026-03"] })], {
    latest: trend().latest,
    censored: ["2026-03"],
  });
  const locked = cartesian([series("人数", [50, null, 90], { suppressed: [false, true, false] })], {
    latest: trend().latest,
  });
  const missing = cartesian([series("人数", [50, null, 90])], { latest: trend().latest });
  for (const opt of [
    render(trend(), 110),
    render(locked),
    render(censored),
    render(missing),
    render(signed),
    render(compared("line")),
  ]) {
    assert.notEqual(opt.yAxis[0].show, false);
    assert.ok(opt.yAxis[0].splitLine.show);
    assert.equal(
      opt.series[0].markPoint?.data.some((m: Drawn) => m.name === "reading") ?? false,
      false,
    );
  }
  assert.ok(render(signed).xAxis.axisLine.onZero);
  assert.equal(render(signed).series[0].areaStyle, undefined);
  assert.ok(render(locked).series[0].markPoint.data.some((m: Drawn) => m.name === "protected"));
  assert.ok(render(censored).series.some((s: Drawn) => s.id === tailId(0)));
  assert.equal(render(censored).xAxis.axisLabel.formatter("", 2), "3月 *");
  assert.equal(
    render(censored).series[0].markPoint?.data.some((m: Drawn) => m.name === "latest") ?? false,
    false,
  );
  assert.ok(render(compared("line")).series.every((s: Drawn) => !s.areaStyle && !s.smooth));
  for (const mark of ["bar", "line"] as const) {
    const plot = cartesian([series("人数", [100, 120, 140], { mark })], { latest: trend().latest });
    const text = drawnTexts(plot, 640, ink);
    for (const value of ["100", "120", "140"])
      assert.equal(text.filter((t) => t === value).length, 1);
  }
});

test("刊物和自定义风格同时控制曲线、填充、负柱和网格，聚焦后保留原色和对照", () => {
  for (const dark of [false, true]) {
    const ink = resolveChartStyle({ design: "editorial", palette: "mineral" }, dark);
    const [line] = drawn(trend(), { ink });
    assert.equal(line!.smooth, false);
    assert.equal(line!.areaStyle, undefined);
    assert.equal(line!.lineStyle.color, CHART_PALETTES.mineral[0]![dark ? "dark" : "light"]);
    const model = cartesian([
      series("A", [-1, 2], { mark: "bar" }),
      series("B", [2, 3]),
      series("上期", [-1, 4], { mark: "bar", pair: 0 }),
    ]);
    const option = chartOption(model, state({ ink })) as Drawn;
    assert.equal(option.yAxis[0].splitLine.show, true);
    assert.equal(option.yAxis[0].splitLine.lineStyle.type, undefined);
    const bar = byId(option.series, seriesId(0))!;
    assert.deepEqual(bar.itemStyle.borderRadius, [0, 0, 0, 0]);
    assert.deepEqual(bar.data[0].itemStyle.borderRadius, [0, 0, 0, 0]);
    const lit = focusPatch(model, 0, state({ ink })).series as Drawn[];
    assert.equal(byId(lit, seriesId(2))!.itemStyle.borderColor, ink.series(0));
    assert.equal(byId(lit, seriesId(1))!.lineStyle.color, ink.tone(CHART_CHROME.blurred));
    assert.equal(option.xAxis.axisLine.onZero, true);
    const round = byId(
      drawn(model, { ink: resolveChartStyle({ ...STANDARD_STYLE, design: "briefing" }, dark) }),
      seriesId(0),
    )!;
    assert.deepEqual(round.data[0].itemStyle.borderRadius, [0, 0, 7, 7]);
  }
});

test("简报分别为时点和数值留白，紧凑时保留年份，放不下时保留坐标轴", () => {
  for (const mark of ["line", "bar"] as const) {
    const layout = (width: number, count: number, value = 42) => {
      const model = cartesian([series("人数", Array(count).fill(value), { mark })], {
        latest: { index: count - 1, label: `2026-${String(count).padStart(2, "0")}` },
      });
      return chartLayout(model, { width, height: 220 }, "direct");
    };
    for (const [width, count] of [
      [388, 8],
      [560, 12],
    ] as const) {
      const fit = layout(width, count);
      assert.equal(fit.direct?.length, count);
      assert.equal(fit.time?.labels[0], "1月\n2026年");
      assert.equal(layout(width, count, 12345678).direct, undefined);
    }
    assert.equal(layout(840, 8).time?.labels[0], "2026年1月");
    assert.equal(layout(290, 12).direct, undefined);
  }
});

test("同一组八期柱图在桌面常见宽度下有不同的实际柱宽", () => {
  const model = cartesian([series("入职", [21, 29, 25, 31, 29, 37, 28, 32], { mark: "bar" })], {
    latest: { index: 7, label: "2026-08" },
  });
  for (const width of [500, 600, 800]) {
    const viewport = { width, height: 250 };
    const instance = echarts.init(null, null, { renderer: "svg", ssr: true, ...viewport });
    try {
      const sizes = (["briefing", "standard", "editorial"] as const).map((design) => {
        const ink = resolveChartStyle({ ...STANDARD_STYLE, design }, false);
        const option = chartOption(model, state({ ink, viewport, reducedMotion: true }));
        instance.setOption(option as Parameters<typeof instance.setOption>[0], { notMerge: true });
        const rects = instance
          .getZr()
          .storage.getDisplayList()
          .filter((item) => item.type === "rect" && item.style.fill === ink.series(0));
        assert.equal(rects.length, 8);
        return rects[0]!.getBoundingRect().width;
      });
      assert.ok(sizes[0]! < sizes[1]! && sizes[1]! < sizes[2]!, JSON.stringify(sizes));
    } finally {
      instance.dispose();
    }
  }
});

test("简报时点由读数选中，坐标轴回退不引入固定端点，孤立末值仍可见", () => {
  const ink = resolveChartStyle({ ...STANDARD_STYLE, design: "briefing" }, false);
  for (const width of [100, 640]) {
    const viewport = { width, height: 260 };
    const line = drawn(trend(), { viewport, ink })[0]!;
    assert.equal(line.showSymbol, false);
    assert.ok((line.markPoint?.data ?? []).every((m: Drawn) => m.name === "reading"));
    assert.equal(chartLayout(trend(), viewport, ink.labels).ends.width, 0);
    const gaps = cartesian([series("人数", [21, null, 32])], { latest: trend().latest });
    assert.deepEqual(
      drawn(gaps, { viewport, ink })[0]!.markPoint.data.map((m: Drawn) => [m.name, m.coord]),
      [
        ["isolated", [0, 21]],
        ["isolated", [2, 32]],
      ],
    );
  }
});
