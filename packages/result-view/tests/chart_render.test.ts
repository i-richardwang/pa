import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildCartesianChart,
  CHART_CHROME,
  PLOT_FRAME,
  PLOT_PADDING,
  themedColor,
} from "../src/chart_config.ts";
import {
  gridRect,
  plotRect,
  plotSize,
  renderOption,
  type RenderState,
} from "../src/compiler/chart_render.ts";
import { readableInk } from "../src/compiler/color.ts";
import type { ChartLegendItem, ChartModel, ViewChart } from "../src/components/ViewModels.ts";
import { VALUE_LABEL_CHIP } from "../src/design_tokens.ts";

const state = (over: Partial<RenderState> = {}): RenderState => ({
  dark: false,
  scene: "card",
  viewport: { width: 0, height: 0 },
  focused: null,
  pinned: null,
  ...over,
});

const item = (
  name: string,
  values: (number | null)[],
  extra: Partial<ChartLegendItem> = {},
): ChartLegendItem => ({ name, color: "#3b6fdb", format: "number", values, axis: 0, ...extra });

function chart(
  series: Record<string, unknown>[] = [{ type: "bar", name: "在职人数", data: [120] }],
  model: Partial<ChartModel> = {},
  form: ViewChart["form"] = "bar",
): ViewChart {
  return {
    form,
    height: 300,
    option: {
      grid: { containLabel: false },
      xAxis: { type: "category", data: ["研发"] },
      yAxis: { type: "value" },
      series,
    },
    model: {
      categories: ["研发"],
      legend: [item("在职人数", [120])],
      axes: {},
      pointer: "axis",
      ...model,
    },
  };
}

const gridOf = (option: Record<string, unknown>) => option.grid as Record<string, number | boolean>;

test("绘图区留白按宿主场景（结果卡、整页、瓦片）取值", () => {
  assert.ok(PLOT_PADDING.tile.left < PLOT_PADDING.card.left);
  assert.notEqual(PLOT_PADDING.tile.bottom, PLOT_PADDING.card.bottom);

  const base = gridOf(renderOption(chart(), state()));
  assert.equal(base.left, PLOT_PADDING.card.left);
  assert.equal(base.top, PLOT_PADDING.card.top);

  const page = gridOf(renderOption(chart(), state({ scene: "page" })));
  assert.equal(page.left, PLOT_PADDING.page.left);
  assert.equal(page.right, PLOT_PADDING.page.right);
  assert.equal(page.top, PLOT_PADDING.page.top);
  assert.equal(page.bottom, PLOT_PADDING.page.bottom);

  const tile = gridOf(renderOption(chart(), state({ scene: "tile" })));
  assert.equal(tile.left, PLOT_PADDING.tile.left);
  assert.equal(tile.bottom, PLOT_PADDING.tile.bottom);

  assert.equal(page.containLabel, false);
});

test("图形自身的左侧留白叠加在场景留白之上，grid 与 DOM 边框使用同一个矩形", () => {
  const bars = { ...chart(), plot_gutter: { left: 120 } };
  for (const scene of ["card", "tile", "page"] as const) {
    const rect = plotRect(bars, scene);
    assert.equal(
      rect.left,
      PLOT_PADDING[scene].left + 120,
      `${scene} 场景的分类轴标签区没有计入绘图区`,
    );
    const renderedGrid = gridOf(renderOption(bars, state({ scene })));
    assert.equal(renderedGrid.left, rect.left);
    assert.equal(renderedGrid.right, rect.right);
    assert.equal(renderedGrid.top, rect.top);
    assert.equal(renderedGrid.bottom, rect.bottom);
    assert.equal(plotRect(chart(), scene).left, PLOT_PADDING[scene].left);
  }
});

test("数值标签的留白只缩小数据区：grid 加上留白，绘图区边框不动", () => {
  const labeled = { ...chart(), plot_inset: { top: 22, right: 48 } };
  for (const scene of ["card", "tile", "page"] as const) {
    const frame = plotRect(labeled, scene);
    assert.equal(
      frame.top,
      PLOT_PADDING[scene].top,
      `${scene} 场景的边框位置不应受数值标签开关影响`,
    );
    assert.equal(frame.right, PLOT_PADDING[scene].right);
    const grid = gridRect(labeled, scene);
    assert.equal(grid.top, frame.top + 22);
    assert.equal(grid.right, frame.right + 48);
    const renderedGrid = gridOf(renderOption(labeled, state({ scene })));
    assert.equal(renderedGrid.top, grid.top);
    assert.equal(renderedGrid.right, grid.right);
  }
});

test("标签密度按数据区尺寸计算，不包括坐标轴和场景留白", () => {
  const labeled = { ...chart(), plot_gutter: { left: 80 }, plot_inset: { right: 40 } };
  const rect = gridRect(labeled, "page");
  assert.deepEqual(plotSize(labeled, "page", { width: 500, height: 300 }), {
    width: 500 - rect.left - rect.right,
    height: 300 - rect.top - rect.bottom,
  });
});

test("绘图区边框由 DOM 绘制，grid 不重复画框", () => {
  assert.notEqual(PLOT_FRAME.tile, PLOT_FRAME.page);
  for (const scene of ["card", "tile", "page"] as const) {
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

type Formatter = (params: { value?: unknown; dataIndex?: number }) => string;

test("刻度和数值标签都使用系列声明的小数位", () => {
  const percent = (decimals?: number) =>
    chart([{ type: "bar", name: "组织推荐指数", data: [0.2349], label: { show: true } }], {
      legend: [
        item("组织推荐指数", [0.2349], {
          format: "percent",
          ...(decimals === undefined ? {} : { decimals }),
        }),
      ],
      axes: { y: ["percent"] },
      ...(decimals === undefined ? {} : { axis_decimals: { y: [decimals] } }),
    });
  const option = renderOption(percent(0), state());
  const yAxis = option.yAxis as { axisLabel: { formatter: (value: number) => string } };
  assert.equal(yAxis.axisLabel.formatter(0.225), "23%");
  const series = (option.series as { label: { formatter: Formatter } }[])[0];
  assert.equal(series.label.formatter({ value: 0.2349 }), "23%");

  const plain = renderOption(percent(), state());
  assert.equal(
    (plain.yAxis as { axisLabel: { formatter: (value: number) => string } }).axisLabel.formatter(
      0.225,
    ),
    "22.5%",
  );
});

test("当前不显示标签的系列也配置格式化函数，聚焦时显示的标签格式正确", () => {
  const two = chart(
    [
      { type: "line", name: "在职人数", data: [10, 20], label: { show: true } },
      { type: "line", name: "离职率", data: [0.0234, 0.0312], label: { show: false } },
    ],
    {
      categories: ["1月", "2月"],
      legend: [
        item("在职人数", [10, 20]),
        item("离职率", [0.0234, 0.0312], { format: "percent", decimals: 0 }),
      ],
    },
    "line",
  );
  const hidden = (renderOption(two, state()).series as { label: { formatter: Formatter } }[])[1];
  assert.equal(hidden.label.formatter({ value: 0.0234 }), "2%");
  const focused = (
    renderOption(two, state({ focused: 1 })).series as {
      label: { show: boolean; formatter: Formatter };
    }[]
  )[1];
  assert.equal(focused.label.show, true);
  assert.equal(focused.label.formatter({ value: 0.0312, dataIndex: 1 }), "3%");
});

test("空间不足时数值标签按间隔显示并始终显示最后一个点，空间充足时每个点都显示", () => {
  const three = (type: "line" | "bar") =>
    chart([{ type, name: "在职人数", data: [10, 20, 30], label: { show: true } }], {
      categories: ["1月", "2月", "3月"],
      legend: [item("在职人数", [10, 20, 30])],
    });
  const rect = gridRect(three("line"), "card");
  const run = (c: ViewChart, plotWidth: number) =>
    (
      renderOption(c, state({ viewport: { width: plotWidth + rect.left + rect.right, height: 0 } }))
        .series as { label: { formatter: Formatter } }[]
    )[0].label.formatter;
  const wide = run(three("line"), 120);
  assert.equal(wide({ value: 20, dataIndex: 1 }), "20");
  const sparse = run(three("line"), 90);
  assert.equal(sparse({ value: 10, dataIndex: 0 }), "10");
  assert.equal(sparse({ value: 20, dataIndex: 1 }), "");
  assert.equal(sparse({ value: 30, dataIndex: 2 }), "30");
  const barSparse = run(three("bar"), 60);
  assert.equal(barSparse({ value: 20, dataIndex: 1 }), "");
  assert.equal(barSparse({ value: 30, dataIndex: 2 }), "30");
  const horizontal: ViewChart = {
    ...three("bar"),
    option: {
      ...three("bar").option,
      xAxis: { type: "value" },
      yAxis: { type: "category", data: ["A", "B", "C"] },
    },
  };
  assert.equal(run(horizontal, 60)({ value: 20, dataIndex: 1 }), "20");
  const unlabeled = renderOption(
    chart([{ type: "line", name: "在职人数", data: [10, 20, 30] }], {}, "line"),
    state(),
  );
  assert.equal((unlabeled.series as { label?: unknown }[])[0].label, undefined);
});

test("钉住时期间轴指针固定，饼图显示中心总计并省略轴指针", () => {
  const tooltip = (c: ViewChart, pinned: number | null) =>
    renderOption(c, state({ pinned })).tooltip as { triggerOn?: string } | undefined;
  assert.equal(tooltip(chart(), null)?.triggerOn, "mousemove|click");
  assert.equal(tooltip(chart(), 0)?.triggerOn, "none");
  const pie: ViewChart = {
    form: "pie",
    height: 300,
    option: { series: [{ type: "pie", data: [{ name: "A", value: 100 }] }] },
    model: {
      categories: ["x"],
      legend: [item("A", [100])],
      axes: {},
      total: { value: 100, format: "number" },
      pointer: "item",
    },
  };
  assert.equal(tooltip(pie, 0), undefined);
  const graphic = renderOption(pie, state()).graphic as {
    style: { text: string; rich: { v: { fontSize: number } } };
  }[];
  assert.equal(graphic[0].style.text, "{v|100}\n{l|总计}");
  assert.equal(graphic[0].style.rich.v.fontSize, 22);
});

test("暗色单焦点同步切换系列、标签和衬底，失焦后恢复全彩", () => {
  const pair = buildCartesianChart({
    form: "line",
    categories: ["一月"],
    rows: [{ a: 10, b: 0 }],
    series: ["a", "b"].map((key) => ({ key, name: key, format: "integer", axis: 0 })),
    valueLabels: "all",
  });
  for (const active of [null, 0, 1] as const) {
    const option = renderOption(pair, state({ dark: true, focused: active }));
    const series = option.series as {
      z: number;
      lineStyle: { color: string; opacity?: number };
      label: { show: boolean; position: string };
    }[];
    pair.model.legend.forEach((item, i) => {
      const visible = active === null || i === active;
      assert.equal(
        series[i].lineStyle.color,
        visible ? themedColor(item.color, true) : CHART_CHROME.blurred.dark,
      );
      assert.equal(series[i].label.show, visible);
      assert.equal(series[i].label.position, "top");
      assert.equal(series[2 + i].lineStyle.opacity, visible ? 1 : 0);
      assert.equal(series[2 + i].z, series[i].z - 1);
      if (active === i) assert.ok(series[i].z > series[1 - i].z);
    });
  }
});

test("数值标签字色与底片按主题注入：浅色系列在白底片上加深，深色主题换深底片", () => {
  const labelled = buildCartesianChart({
    form: "bar",
    categories: ["1月", "2月"],
    rows: [
      { a: 10, b: 4 },
      { a: 12, b: 5 },
    ],
    series: [
      { key: "a", name: "在职", format: "number", axis: 0, color: "#5695f1" },
      { key: "b", name: "入职", format: "number", axis: 0, color: "#f7bfb4" },
    ],
    valueLabels: "all",
  });
  type Label = { color: string; backgroundColor: string; borderColor: string };
  const labels = (dark: boolean) =>
    (renderOption(labelled, state({ dark })).series as { label: Label }[])
      .slice(0, 2)
      .map((series) => series.label);

  const [blue, peach] = labels(false);
  assert.equal(blue.color, "#5695f1");
  assert.equal(blue.backgroundColor, VALUE_LABEL_CHIP.fill.light);
  assert.equal(blue.borderColor, VALUE_LABEL_CHIP.edge.light);
  assert.equal(peach.color, readableInk("#f7bfb4", VALUE_LABEL_CHIP.fill.light));
  assert.notEqual(peach.color, "#f7bfb4");

  const [darkBlue, darkPeach] = labels(true);
  assert.equal(darkBlue.backgroundColor, VALUE_LABEL_CHIP.fill.dark);
  assert.equal(darkBlue.borderColor, VALUE_LABEL_CHIP.edge.dark);
  assert.equal(darkPeach.color, "#f7bfb4");
});

test("堆叠柱内标签不加底片，按系列色明暗取黑白字", () => {
  const stacked = buildCartesianChart({
    form: "bar",
    categories: ["1月"],
    rows: [{ a: 10, b: 4 }],
    series: [
      { key: "a", name: "在职", format: "number", axis: 0, color: "#1b1b79" },
      { key: "b", name: "入职", format: "number", axis: 0, color: "#f7bfb4" },
    ],
    stacked: true,
    valueLabels: "all",
  });
  const [deep, light] = (
    renderOption(stacked, state()).series as { label: Record<string, unknown> }[]
  ).map((series) => series.label);
  assert.equal(deep.color, "#ffffff");
  assert.equal(light.color, "#000000");
  assert.equal(deep.backgroundColor, undefined);
});

test("数据点按宽度收起时，衬底圈同步收起", () => {
  const dense = buildCartesianChart({
    form: "line",
    categories: Array.from({ length: 40 }, (_, i) => `${i}`),
    rows: Array.from({ length: 40 }, (_, i) => ({ a: i })),
    series: [{ key: "a", name: "在职", format: "number", axis: 0 }],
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
