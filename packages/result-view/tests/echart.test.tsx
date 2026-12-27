import { expect, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render, renderHtml } from "./_dom.ts";
import * as echarts from "echarts/core";
import { themedColor } from "../src/chart_config.ts";
import {
  chartOption,
  focusPatch,
  pinPatch,
  referenceFill,
  type RenderState,
} from "../src/compiler/chart_render.ts";
import { seriesColorAt } from "../src/compiler/crystal_chart.ts";
import {
  applyPin,
  movedPointer,
  readoutPosition,
  subscribeReadout,
  ViewChartCanvas,
  watchLabelClicks,
  watchLabelHover,
} from "../src/components/EChart.tsx";
import type { ChartModel } from "../src/components/ViewModels.ts";
import { CHART_CHROME } from "../src/design_tokens.ts";
import { FLOW_CHART_HEIGHT, TILE_CHART_HEIGHT } from "../src/scene.ts";
import * as elementSize from "../src/theme/element_size.ts";
import { setThemePreference } from "../src/theme/theme_store.ts";
import { cartesian, labelled, series } from "./_model.ts";

const state = (over: Partial<RenderState> = {}): RenderState => ({
  dark: false,
  viewport: { width: 0, height: 0 },
  ...over,
});

const MULTI_BAR = cartesian(
  [
    series("在职人数", [120, 45], { mark: "bar", color: seriesColorAt(0) }),
    series("入职人数", [12, 6], { mark: "bar", color: seriesColorAt(1) }),
  ],
  { temporal: false, categories: labelled("研发", "市场") },
);

const TREND_LINE = cartesian(
  [
    series("在职人数", [100, 140], { color: seriesColorAt(0) }),
    series("入职人数", [9, 11], { color: seriesColorAt(1) }),
  ],
  { latest: { index: 1, label: "2026-02" } },
);

const RANK_BAR: ChartModel = {
  form: "bar",
  layout: "rank",
  categories: labelled("研发", "市场"),
  categoryTitle: "部门",
  series: [series("在职人数", [120, 30], { mark: "bar" })],
  axes: [],
};

test("图例标记与系列在图里的画法一致：折线是短线，柱是方块", () => {
  const swatch = (chart: ChartModel) =>
    renderHtml(<ViewChartCanvas chart={chart} />).match(
      /<button[^>]*><span[^>]*class="([^"]*)/,
    )?.[1];
  expect(swatch(MULTI_BAR)).toContain("size-2");
  expect(swatch({ ...TREND_LINE, temporal: false })).toContain("w-3");
});

test("图上没写出末值时，图例同时说明最近一期的名称和数值；没有时点的图不说明", () => {
  const html = renderHtml(<ViewChartCanvas chart={TREND_LINE} />);
  for (const told of ["140", "2026年2月"]) expect(html).toContain(told);
  expect(renderHtml(<ViewChartCanvas chart={MULTI_BAR} />)).not.toContain("tabular-nums");
});

test("分组多到写不下名称时改成横条：每组写出名称，对照在前、当前在后，各带数值", () => {
  const names = [
    "工程研发",
    "销售",
    "客户成功",
    "产品管理",
    "数据分析",
    "专业服务",
    "财务",
    "法务",
  ];
  const chart = cartesian(
    [
      series(
        "在职人数",
        names.map((_, i) => 100 - i),
        { mark: "bar" },
      ),
      series(
        "2025年11月",
        names.map((_, i) => 90 - i),
        { mark: "bar", pair: 0 },
      ),
    ],
    {
      temporal: false,
      categories: labelled(...names),
      comparison: { current: "2026-11", reference: "2025-11" },
      records: {
        points: [
          names.map((_, row) => ({ row, column: "active_headcount" })),
          names.map(() => null),
        ],
      },
    },
  );
  // The first mount sets up the document the widths are measured in.
  render(<i />);
  const measured = spyOn(HTMLElement.prototype, "getBoundingClientRect");
  const at = (width: number) => {
    measured.mockReturnValue({ width, height: 300 } as DOMRect);
    return render(<ViewChartCanvas chart={chart} />);
  };
  const wide = at(900);
  expect(wide.container.querySelector("table")).toBeNull();
  wide.unmount();
  const { container } = at(240);
  const rows = Array.from(container.querySelectorAll("tbody tr"));
  expect(rows).toHaveLength(names.length);
  expect(rows[0]!.textContent).toBe("工程研发2025年11月 90在职人数 100");
  // Both bars of a row are held against the largest figure of the whole list.
  const widths = Array.from(rows[1]!.querySelectorAll<HTMLElement>("[data-bar]"), (bar) =>
    Number.parseFloat(bar.style.width),
  );
  expect(widths).toEqual([89, 99]);
  expect(container.querySelector('[data-legend="reference"]')).not.toBeNull();
  measured.mockRestore();
  cleanup();
});

test("窄屏下双轴柱点图保持 ECharts 画布并横向滚动，绝不把菱形 point 静默改写为全柱横条", () => {
  const names = [
    "工程研发",
    "销售",
    "客户成功",
    "产品管理",
    "数据分析",
    "专业服务",
    "财务",
    "法务",
  ];
  const dualPoint = cartesian(
    [
      series(
        "在职人数",
        names.map((_, i) => 100 - i * 5),
        { mark: "bar", axis: 0 },
      ),
      series(
        "离职率",
        names.map((_, i) => 0.02 + i * 0.005),
        { mark: "point", axis: 1 },
      ),
    ],
    {
      temporal: false,
      categories: labelled(...names),
      axes: [
        { title: "在职人数（人）", quantity: "stock" },
        { title: "离职率（%）", quantity: "rate" },
      ],
    },
  );
  render(<i />);
  const measured = spyOn(HTMLElement.prototype, "getBoundingClientRect");
  measured.mockReturnValue({ width: 240, height: 300 } as DOMRect);
  try {
    const { container } = render(<ViewChartCanvas chart={dualPoint} />);
    expect(container.querySelector('[data-slot="chart-canvas"]')).not.toBeNull();
    expect(container.querySelector("table")).toBeNull();
    expect(container.firstElementChild?.className).toContain("overflow-x-auto");
  } finally {
    measured.mockRestore();
    cleanup();
  }
});

test("聚焦只改变颜色与层级，不改变绘图区尺寸", () => {
  const patches = (focused: number | null, dark = false) =>
    focusPatch(MULTI_BAR, focused, state({ dark })).series as Record<string, unknown>[];
  const levels = (focused: number | null) => patches(focused).map((item) => Number(item.z));
  const [base, second] = levels(null);
  const [background, focused] = levels(1);
  expect(background).toBe(base);
  expect(focused).toBeGreaterThan(second!);
  expect(patches(1).every((item) => !("data" in item) && !("grid" in item))).toBe(true);

  const colors = (over: { focused: number | null; dark?: boolean }) =>
    patches(over.focused, over.dark).map((s) => (s.itemStyle as { color: string }).color);
  expect(colors({ focused: 0 })).toEqual([seriesColorAt(0), CHART_CHROME.blurred.light]);
  expect(colors({ focused: null })).toEqual([seriesColorAt(0), seriesColorAt(1)]);
  expect(colors({ focused: 0, dark: true })).toEqual([
    themedColor(seriesColorAt(0), true),
    CHART_CHROME.blurred.dark,
  ]);
});

test("读数卡显示在光标左侧 24px 处，左侧放不下时显示在右侧，并始终留在绘图区域内", () => {
  const card = { width: 200, height: 100 };
  const bounds = { width: 800, height: 400 };
  expect(readoutPosition({ x: 500, y: 200 }, card, bounds)).toEqual({ left: 276, top: 150 });
  expect(readoutPosition({ x: 100, y: 200 }, card, bounds).left).toBe(124);
  expect(readoutPosition({ x: 500, y: 10 }, card, bounds).top).toBe(10);
  expect(readoutPosition({ x: 500, y: 390 }, card, bounds).top).toBe(290);
  expect(readoutPosition({ x: 60, y: 10 }, card, { width: 150, height: 400 }).left).toBe(10);
});

test("固定读数期间指针停在固定的数据点上，取消后恢复跟随鼠标；固定只发补丁不重建图表", () => {
  const calls: unknown[] = [];
  const stub = { dispatchAction: (action: unknown) => void calls.push(action) };

  expect(pinPatch(true)).toEqual({ tooltip: { triggerOn: "none" } });
  expect(Object.keys(pinPatch(true))).toEqual(["tooltip"]);
  expect((chartOption(MULTI_BAR, state()).tooltip as { triggerOn: string }).triggerOn).toBe(
    "mousemove|click",
  );
  applyPin(stub, 3);
  expect(calls).toEqual([{ type: "showTip", seriesIndex: 0, dataIndex: 3 }]);

  calls.length = 0;
  applyPin(stub, null);
  expect(calls).toEqual([{ type: "hideTip" }]);
});

test("排行样式逐行显示，条形长度按最大值归一化，不使用 echarts 容器", () => {
  expect(RANK_BAR.layout).toBe("rank");
  const html = renderHtml(<ViewChartCanvas chart={RANK_BAR} />);
  for (const text of ["研发", "市场", "120", "30"]) expect(html).toContain(text);
  expect(html).toMatch(/width:\s*100%/);
  expect(html).toMatch(/width:\s*25%/);
  expect(html).not.toContain('data-slot="chart-canvas"');
});

test("排行合计只出现一次，整体基准仍在行后", () => {
  const sum = renderHtml(
    <ViewChartCanvas chart={{ ...RANK_BAR, total: { kind: "sum", label: "合计", value: 150 } }} />,
  );
  expect(sum).toMatch(/<caption.*150.*合计.*<tbody/);
  expect(sum.split("合计")).toHaveLength(2);
  const benchmark = renderHtml(
    <ViewChartCanvas
      chart={{ ...RANK_BAR, total: { kind: "benchmark", label: "整体", value: 75 } }}
    />,
  );
  expect(benchmark).not.toContain("<caption");
  expect(benchmark.indexOf("整体</span>")).toBeGreaterThan(benchmark.indexOf("市场"));
});

test("读数订阅的清理只使用订阅时拿到的引用，实例 dispose 后也能正常退订", () => {
  const disposableSource = () => {
    const events: string[] = [];
    const zr = {
      on: (event: string) => events.push(`zr.on:${event}`),
      off: (event: string) => events.push(`zr.off:${event}`),
    };
    let alive = true;
    return {
      events,
      dispose: () => {
        alive = false;
      },
      source: {
        on: (event: string) => events.push(`on:${event}`),
        off: (event: string) => events.push(`off:${event}`),
        getZr: () => {
          if (!alive) throw new Error("getZr after dispose");
          return zr;
        },
      },
    };
  };

  const axis = disposableSource();
  const releaseAxis = subscribeReadout(axis.source, () => {});
  expect(axis.events).toEqual(["on:updateAxisPointer", "zr.on:globalout"]);
  axis.dispose();
  expect(() => releaseAxis?.()).not.toThrow();
});

test("高度随容器：无界容器取流式高度并按界面给定的上限限高，有界容器被图表与排行填满", () => {
  for (const chart of [TREND_LINE, MULTI_BAR]) {
    const flow = renderHtml(<ViewChartCanvas chart={chart} />);
    expect(flow).toMatch(
      new RegExp(`data-slot="chart-canvas"[^>]*height:\\s*${FLOW_CHART_HEIGHT}px`),
    );
    const filled = renderHtml(<ViewChartCanvas chart={chart} fill />);
    const canvas = filled.match(/<div[^>]*data-slot="chart-canvas"[^>]*>/)?.[0] ?? "";
    expect(canvas).toContain("min-h-28");
    expect(canvas).toContain("flex-1");
    expect(canvas).toContain(`flex-basis: ${TILE_CHART_HEIGHT}px`);
    expect(canvas).not.toMatch(/[^-]height:/);
  }
  const rank = renderHtml(<ViewChartCanvas chart={RANK_BAR} />);
  expect(rank).toContain("max-h-(--pa-pane-limit)");
  expect(rank).not.toContain("max-height:");
  const filledRank = renderHtml(<ViewChartCanvas chart={RANK_BAR} fill />);
  expect(filledRank).toContain("min-h-0 flex-1 overflow-auto");
  expect(filledRank).not.toContain("max-h-");
});

const COMPARED = (mark: "line" | "bar") =>
  cartesian(
    [
      series("在职人数", [100, 120], { mark, color: seriesColorAt(0) }),
      series("2025-11", [90, 95], { mark, pair: 0, color: CHART_CHROME.reference.light }),
    ],
    { comparison: { current: "2026-11", reference: "2025-11" } },
  );

test("对比图例成对：当期以对比标签命名，对照只用一枚说明，不出现“指标 vs 时点”", () => {
  for (const mark of ["line", "bar"] as const) {
    const { container, getAllByRole } = render(<ViewChartCanvas chart={COMPARED(mark)} />);
    const legend = container.querySelector('[data-slot="chart-legend"]');
    expect(getAllByRole("button").map((button) => button.textContent)).toContain("2026年11月");
    const reference = legend?.querySelector('[data-legend="reference"]');
    expect(reference?.textContent).toBe("对照 2025年11月");
    // A dashed line is keyed by its two dashes, an outlined bar by one square.
    expect(reference?.querySelector("span")?.childElementCount).toBe(mark === "line" ? 2 : 0);
    expect(legend?.textContent).not.toContain("vs");
    cleanup();
  }
  const solo = render(<ViewChartCanvas chart={cartesian([series("在职人数", [1, 2])])} />);
  expect(solo.container.querySelector('[data-slot="chart-readings"]')?.textContent).toContain(
    "在职人数",
  );
  cleanup();
});

test("未满期与隐藏的单元格由卡片统一说明，图上不重复", () => {
  const governed = cartesian(
    [series("留存率", [0.9, null, 0.7], { suppressed: [false, true, false] })],
    { censored: ["2026-03"] },
  );
  const html = renderHtml(<ViewChartCanvas chart={governed} />);
  expect(html).not.toContain("观察期未满");
  expect(html).not.toContain("已隐藏");
});

test("排行的整体基准以虚线落在每一行，差值排行的正负各用方向色", () => {
  const benchmark: ChartModel = {
    ...RANK_BAR,
    series: [series("满意度", [4, 2], { mark: "bar" })],
    total: { value: 3, label: "整体基准", kind: "benchmark" },
  };
  const withBenchmark = render(<ViewChartCanvas chart={benchmark} />);
  const marks = withBenchmark.container.querySelectorAll('[data-benchmark="true"]');
  expect(marks.length).toBe(2);
  expect((marks[0] as HTMLElement).style.left).toBe("75%");
  expect(withBenchmark.container.textContent).toContain("整体基准");
  cleanup();

  const summed = render(
    <ViewChartCanvas chart={{ ...benchmark, total: { value: 6, label: "合计", kind: "sum" } }} />,
  );
  expect(summed.container.querySelector('[data-benchmark="true"]')).toBeNull();
  expect(summed.container.textContent).toContain("合计");
  cleanup();

  const delta: ChartModel = {
    ...RANK_BAR,
    series: [series("在职人数 · 差值", [5, -3], { mark: "bar", deltaOnly: true })],
  };
  const diverging = render(<ViewChartCanvas chart={delta} />);
  const barsOf = Array.from(diverging.container.querySelectorAll<HTMLElement>("[data-bar]"));
  expect(barsOf.map((bar) => [bar.dataset.bar, bar.style.background])).toEqual([
    ["positive", "var(--chart-positive)"],
    ["negative", "var(--chart-negative)"],
  ]);
  expect(diverging.container.querySelectorAll('[data-axis="zero"]').length).toBe(2);
  cleanup();
});

test("长图例按原序折叠、展开并保留全部系列颜色，焦点暂时突出单条系列", async () => {
  const crowded = cartesian(
    Array.from({ length: 10 }, (_, i) =>
      series(`部门${i + 1}`, [(i + 1) * 10, (i + 1) * 10], { color: seriesColorAt(i) }),
    ),
    { latest: { index: 1, label: "2026-02" } },
  );

  const { getByRole, queryByRole, getAllByRole } = render(<ViewChartCanvas chart={crowded} />);
  const toggle = getByRole("button", { name: "其余 2 项" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  const legends = () => getAllByRole("button", { name: /^部门/ });
  expect(legends().length).toBe(8);
  expect(queryByRole("button", { name: /^部门9/ })).toBeNull();
  const colors = () =>
    legends().map(
      (button) =>
        button.parentElement?.querySelector<HTMLElement>("span[aria-hidden]")?.style
          .backgroundColor,
    );
  const palette = crowded.series.map(({ color }) => {
    const marker = document.createElement("span");
    marker.style.backgroundColor = color;
    return marker.style.backgroundColor;
  });
  expect(colors()).toEqual(palette.slice(0, 8));
  const lines = (chartOption(crowded, state()).series as Record<string, unknown>[]).slice(
    0,
    crowded.series.length,
  );
  expect(lines.map((s) => (s.lineStyle as { color: string }).color)).toEqual(
    crowded.series.map((s) => s.color),
  );
  await act(() => {
    fireEvent.click(toggle);
  });
  expect(colors()).toEqual(palette);
  const last = legends()[9];
  await act(() => {
    last.focus();
  });
  expect(colors()[9]).toBe(palette[9]);
  expect(colors()[0]).not.toBe(palette[0]);
  await act(() => {
    last.blur();
  });
  expect(colors()).toEqual(palette);
  await act(() => {
    fireEvent.click(getByRole("button", { name: "收起图例" }));
  });
  expect(colors()).toEqual(palette.slice(0, 8));
  cleanup();
});

test("只上报变化的轴索引，整列受保护时仍可按横轴取读数", () => {
  let report: (...args: unknown[]) => void = () => {};
  const updates: (number | null)[] = [];
  const release = subscribeReadout(
    {
      on: (_, handler) => {
        report = handler;
      },
      off: () => {},
      getZr: () => ({ on: () => {}, off: () => {} }),
    },
    (index) => updates.push(index),
  );
  for (let i = 0; i < 60; i++) report({ dataIndex: 1 });
  report({ axesInfo: [{ axisDim: "x", value: 2 }] });
  report({});
  expect(updates).toEqual([1, 2, null]);
  release?.();
});

test("多系列对比的图例只有一枚中性对照标记，不借用任何系列的颜色", () => {
  const probe = (color: string) => {
    const node = document.createElement("span");
    node.style.backgroundColor = color;
    return node.style.backgroundColor;
  };
  for (const mark of ["line", "bar"] as const) {
    const chart = cartesian(
      [0, 1].flatMap((pair) => [
        series(`系列${pair}`, [1, 2], { mark, color: seriesColorAt(pair) }),
        series(`系列${pair} · 对照`, [2, 1], { mark, pair: pair * 2, color: seriesColorAt(pair) }),
      ]),
      { comparison: { current: "2026-11", reference: "2025-11" } },
    );
    const { container } = render(<ViewChartCanvas chart={chart} />);
    const keys = container.querySelectorAll('[data-legend="reference"]');
    expect(keys.length).toBe(1);
    const swatch = keys[0]!.querySelector("span")!;
    const neutral = CHART_CHROME.reference.light;
    if (mark === "line") {
      const dashes = Array.from(swatch.children) as HTMLElement[];
      expect(dashes.map((dash) => dash.style.backgroundColor)).toEqual([
        probe(neutral),
        probe(neutral),
      ]);
    } else {
      expect(swatch.className).toContain("border");
      expect(swatch.style.borderColor).toBe(neutral);
      expect(swatch.style.backgroundColor).toBe(probe(referenceFill(neutral)));
    }
    cleanup();
  }
});

test("类目标签的点击支持文本与布尔层级取值，且止于标签不再固定读数", () => {
  let click: (params: unknown) => void = () => {};
  const units: (string | boolean)[] = [];
  let stopped = 0;
  watchLabelClicks(
    {
      on: (event, query, handler) => {
        expect([event, query]).toEqual(["click", "xAxis"]);
        click = handler;
      },
    },
    () => [
      { key: "a", label: "研发", raw: "研发" },
      { key: "b", label: "未分类", raw: null },
      { key: "c", label: "已隐藏", raw: null, suppressed: true },
      { key: "d", label: "是", raw: true },
    ],
    (unit) => units.push(unit),
  );
  const event = { event: { stopPropagation: () => void stopped++ } };
  for (const dataIndex of [0, 1, 2, 3, 9, undefined])
    click({ targetType: "axisLabel", dataIndex, event });
  click({ targetType: "axisName", dataIndex: 0, event });
  expect(units).toEqual(["研发", true]);
  expect(stopped).toBe(2);
});

test("宽屏 EChartSurface 消费动态 labelClickTitle：悬停分类轴标签展示跳层目标，移出清除", async () => {
  // 1. Unit check on watchLabelHover for xAxis/yAxis, suppressed/null cells, and mouseout.
  const handlers: Record<string, (params: unknown) => void> = {};
  const titles: (string | undefined)[] = [];
  const release = watchLabelHover(
    {
      on: (event, handler) => {
        handlers[event] = handler;
      },
      off: (event) => {
        delete handlers[event];
      },
    },
    () => ({
      categories: [
        { key: "tech", label: "产品与技术事业部", raw: "产品与技术事业部" },
        { key: "corp", label: "企业职能中心", raw: "企业职能中心" },
        { key: "hidden", label: "已隐藏", raw: null, suppressed: true },
      ],
      canClick: true,
      canClickNull: false,
      title: (cat) =>
        cat.raw === "企业职能中心"
          ? "下钻查看「企业职能中心」下级一级部门"
          : `下钻查看「${cat.label}」下级部门集`,
    }),
    (next) => titles.push(next),
  );
  handlers.mouseover!({ componentType: "xAxis", targetType: "axisLabel", dataIndex: 0 });
  handlers.mouseover!({ componentType: "yAxis", targetType: "axisLabel", dataIndex: 1 });
  handlers.mouseover!({ componentType: "xAxis", targetType: "axisLabel", dataIndex: 2 });
  handlers.mouseout!({ componentType: "xAxis", targetType: "axisLabel" });
  expect(titles).toEqual([
    "下钻查看「产品与技术事业部」下级部门集",
    "下钻查看「企业职能中心」下级一级部门",
    undefined,
    undefined,
  ]);
  release();

  // 2. Full ViewChartCanvas wide EChartSurface integration: container title updates via ECharts mouseover/mouseout.
  render(<i />);
  const measured = spyOn(HTMLElement.prototype, "getBoundingClientRect");
  measured.mockReturnValue({ width: 900, height: 300 } as DOMRect);
  let overHandler: ((params: unknown) => void) | undefined;
  let outHandler: ((params: unknown) => void) | undefined;
  const probe = echarts.init(null, null, { renderer: "svg", ssr: true, width: 10, height: 10 });
  const surface = Object.getPrototypeOf(probe) as {
    on: (...args: unknown[]) => unknown;
  };
  probe.dispose();
  const originalOn = surface.on;
  surface.on = function (this: unknown, ...args: unknown[]) {
    if (args[0] === "mouseover" && typeof args[1] === "function")
      overHandler = args[1] as (params: unknown) => void;
    if (args[0] === "mouseout" && typeof args[1] === "function")
      outHandler = args[1] as (params: unknown) => void;
    return originalOn.apply(this, args);
  };
  try {
    const chart = cartesian([series("在职人数", [120, 45], { mark: "bar" })], {
      temporal: false,
      categories: labelled("产品与技术事业部", "企业职能中心"),
    });
    const asked: string[] = [];
    const { container } = render(
      <ViewChartCanvas
        chart={chart}
        onLabelClick={() => {}}
        labelClickTitle={(cat) => {
          asked.push(String(cat.raw));
          return cat.raw === "企业职能中心"
            ? "下钻查看「企业职能中心」下级一级部门"
            : "下钻查看「产品与技术事业部」下级部门集";
        }}
      />,
    );
    const canvas = container.querySelector('[data-slot="chart-canvas"] > div') as HTMLElement;
    expect(overHandler).toBeDefined();
    expect(outHandler).toBeDefined();
    overHandler!({ componentType: "xAxis", targetType: "axisLabel", dataIndex: 0 });
    expect(canvas.title).toBe("下钻查看「产品与技术事业部」下级部门集");
    overHandler!({ componentType: "xAxis", targetType: "axisLabel", dataIndex: 1 });
    expect(canvas.title).toBe("下钻查看「企业职能中心」下级一级部门");
    expect(asked).toEqual(["产品与技术事业部", "企业职能中心"]);
    outHandler!({ componentType: "xAxis", targetType: "axisLabel" });
    expect(canvas.getAttribute("title")).toBeNull();
  } finally {
    surface.on = originalOn;
    measured.mockRestore();
    await cleanup();
  }
});

test("固定的读数随图表缩放，仍停在它所读的位置旁；尺寸未知时不动", () => {
  const from = { width: 600, height: 300 };
  expect(movedPointer({ x: 300, y: 150 }, from, { width: 300, height: 600 })).toEqual({
    x: 150,
    y: 300,
  });
  expect(movedPointer({ x: 300, y: 150 }, { width: 0, height: 0 }, from)).toEqual({
    x: 300,
    y: 150,
  });
});

test("首次绘制只提交一次整图；聚焦与失焦各补一次补丁，不重建", async () => {
  const drawn: { full: boolean }[] = [];
  render(<span />);
  const probe = echarts.init(null, null, { renderer: "svg", ssr: true, width: 10, height: 10 });
  const surface = Object.getPrototypeOf(probe) as { setOption: (...args: unknown[]) => void };
  probe.dispose();
  const original = surface.setOption;
  surface.setOption = function (this: unknown, ...args: unknown[]) {
    drawn.push({ full: (args[1] as { notMerge?: boolean } | undefined)?.notMerge === true });
    return original.apply(this, args);
  };
  try {
    const { getByRole } = render(<ViewChartCanvas chart={MULTI_BAR} />);
    await act(async () => {
      await new Promise<void>((done) => setTimeout(done, 20));
    });
    expect(drawn).toEqual([{ full: true }]);
    const legend = getByRole("button", { name: "入职人数" });
    await act(() => legend.focus());
    await act(() => legend.blur());
    expect(drawn).toEqual([{ full: true }, { full: false }, { full: false }]);
  } finally {
    surface.setOption = original;
    await cleanup();
  }
});

test("双向溯源高亮在首次 setOption 之后真实触发，并在主题切换、resize 重建与清除时正确同步", async () => {
  const ranked: ChartModel = {
    ...RANK_BAR,
    records: {
      points: [
        [
          { row: 0, column: "hc" },
          { row: 1, column: "hc" },
        ],
      ],
    },
  };
  const plain = render(<ViewChartCanvas chart={ranked} />);
  expect(plain.container.querySelector('[data-highlighted="true"]')).toBeNull();
  cleanup();

  const lit = render(<ViewChartCanvas chart={ranked} highlighted={{ row: 1, column: "hc" }} />);
  const rows = Array.from(lit.container.querySelectorAll("tbody tr"));
  expect(rows[0]!.getAttribute("data-highlighted")).toBeNull();
  expect(rows[1]!.getAttribute("data-highlighted")).toBe("true");
  cleanup();

  const cart = cartesian([series("在职人数", [100, 140], { color: seriesColorAt(0) })], {
    records: {
      points: [
        [
          { row: 0, column: "hc" },
          { row: 1, column: "hc" },
        ],
      ],
    },
  });

  render(<span />);
  const events: string[] = [];
  const probe = echarts.init(null, null, { renderer: "svg", ssr: true, width: 10, height: 10 });
  const surface = Object.getPrototypeOf(probe) as {
    setOption: (...args: unknown[]) => void;
    dispatchAction: (...args: unknown[]) => void;
  };
  probe.dispose();
  const originalSetOption = surface.setOption;
  const originalDispatch = surface.dispatchAction;
  surface.setOption = function (this: unknown, ...args: unknown[]) {
    if ((args[1] as { notMerge?: boolean } | undefined)?.notMerge === true) {
      events.push("setOption");
    }
    return originalSetOption.apply(this, args);
  };
  surface.dispatchAction = function (this: unknown, ...args: unknown[]) {
    const action = args[0] as { type?: string; dataIndex?: number } | undefined;
    if (action?.type === "highlight" || action?.type === "downplay") {
      events.push(`${action.type}:${action.dataIndex}`);
    }
    return originalDispatch.apply(this, args);
  };

  const sizeCallbacks = new Set<(size: { width: number; height: number }) => void>();
  const sizeSpy = spyOn(elementSize, "observeElementSize").mockImplementation((_el, cb) => {
    sizeCallbacks.add(cb);
    cb({ width: 640, height: 320 });
    return () => {
      sizeCallbacks.delete(cb);
    };
  });

  try {
    const { container, rerender } = render(
      <ViewChartCanvas chart={cart} highlighted={{ row: 1, column: "hc" }} />,
    );
    await act(async () => {
      await new Promise<void>((done) => setTimeout(done, 20));
    });
    expect(
      container.querySelector('[data-slot="chart-canvas"]')?.getAttribute("data-highlighted-index"),
    ).toBe("1");
    expect(events).toEqual(["setOption", "highlight:1"]);

    events.length = 0;
    rerender(<ViewChartCanvas chart={cart} highlighted={{ row: 0, column: "hc" }} />);
    await act(async () => {
      await new Promise<void>((done) => setTimeout(done, 20));
    });
    expect(events).toEqual(["downplay:1", "highlight:0"]);

    events.length = 0;
    await act(async () => {
      setThemePreference("dark");
      await new Promise<void>((done) => setTimeout(done, 20));
    });
    expect(events).toEqual(["setOption", "highlight:0"]);

    events.length = 0;
    await act(async () => {
      for (const cb of sizeCallbacks) cb({ width: 820, height: 360 });
      await new Promise<void>((done) => setTimeout(done, 20));
    });
    expect(events).toEqual(["setOption", "highlight:0"]);

    events.length = 0;
    rerender(<ViewChartCanvas chart={cart} highlighted={null} />);
    await act(async () => {
      await new Promise<void>((done) => setTimeout(done, 20));
    });
    expect(events).toEqual(["downplay:0"]);
  } finally {
    await act(() => setThemePreference("light"));
    sizeSpy.mockRestore();
    surface.setOption = originalSetOption;
    surface.dispatchAction = originalDispatch;
    await cleanup();
  }
});

test("真实 ECharts SVG 渲染器下，柱图高亮在目标 SVG 柱形上产生可见 stroke 变化，取消高亮后恢复原状", async () => {
  const barChart = cartesian(
    [series("在职人数", [120, 45], { mark: "bar", color: seriesColorAt(0) })],
    {
      categories: labelled("研发", "市场"),
      records: {
        points: [
          [
            { row: 0, column: "hc" },
            { row: 1, column: "hc" },
          ],
        ],
      },
    },
  );
  const sizeSpy = spyOn(elementSize, "observeElementSize").mockImplementation((_el, cb) => {
    cb({ width: 640, height: 320 });
    return () => {};
  });

  try {
    const { container, rerender } = render(<ViewChartCanvas chart={barChart} highlighted={null} />);
    await act(async () => {
      await new Promise<void>((done) => setTimeout(done, 30));
    });

    const barPaths = () =>
      Array.from(container.querySelectorAll("svg path")).filter(
        (el) => el.getAttribute("fill") === seriesColorAt(0),
      );
    const before = barPaths();
    expect(before.length).toBe(2);
    for (const bar of before) {
      const stroke = bar.getAttribute("stroke");
      expect(stroke === null || stroke === "none").toBe(true);
    }

    rerender(<ViewChartCanvas chart={barChart} highlighted={{ row: 1, column: "hc" }} />);
    await act(async () => {
      await new Promise<void>((done) => setTimeout(done, 30));
    });
    const lit = barPaths();
    expect(lit.length).toBe(2);
    const [unlitBar, litBar] = [lit[0]!, lit[1]!];
    const unlitStroke = unlitBar.getAttribute("stroke");
    expect(unlitStroke === null || unlitStroke === "none").toBe(true);
    expect(litBar.getAttribute("stroke")).toBe(CHART_CHROME.labelText.light);
    expect(litBar.getAttribute("stroke-width")).toBe("2");

    rerender(<ViewChartCanvas chart={barChart} highlighted={null} />);
    await act(async () => {
      await new Promise<void>((done) => setTimeout(done, 30));
    });
    const restored = barPaths();
    expect(restored.length).toBe(2);
    for (const bar of restored) {
      const stroke = bar.getAttribute("stroke");
      expect(stroke === null || stroke === "none").toBe(true);
    }
  } finally {
    sizeSpy.mockRestore();
    await cleanup();
  }
});

test("时间读数支持键盘、按钮与缺值，钻取使用选定月份", async () => {
  const opened: unknown[] = [];
  const chart = cartesian([series("在职人数", [100, null, 140])], {
    records: { points: [[{ row: 0, column: "hc" }, null, { row: 2, column: "hc" }]] },
  });
  const { container, getByRole } = render(
    <ViewChartCanvas chart={chart} onPointClick={(point) => opened.push(point)} />,
  );
  const slider = getByRole("slider", { name: "读数时点" });
  const strip = container.querySelector('[data-slot="chart-readings"]')!;
  expect(strip.textContent).toContain("140");
  await act(() => {
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
  });
  expect(strip.textContent).toContain("—");
  expect(strip.querySelector('[aria-label*="查看构成记录"]')).toBeNull();
  await act(() => {
    const previous = getByRole("button", { name: "上一期" });
    previous.focus();
    fireEvent.click(previous);
  });
  const boundary = getByRole("button", { name: "上一期" });
  expect(document.activeElement).toBe(boundary);
  expect(boundary.getAttribute("aria-disabled")).toBe("true");
  await act(() => {
    fireEvent.click(boundary);
  });
  expect(slider.getAttribute("aria-valuenow")).toBe("1");
  await act(() => {
    fireEvent.click(getByRole("button", { name: /查看构成记录/ }));
  });
  expect(opened).toEqual([{ row: 0, column: "hc" }]);
  await act(() => {
    fireEvent.keyDown(slider, { key: "End" });
  });
  expect(slider.getAttribute("aria-valuetext")).toBe("2026年3月");
  cleanup();
});

test("上下轨指针按同一列选择，移出画布可继续操作读数", async () => {
  render(<i />);
  const measured = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: 600,
    height: 320,
    left: 0,
  } as DOMRect);
  try {
    const chart = cartesian([
      series("在职", [2200, 2210, 2215], { quantity: "stock" }),
      series("入职", [10, 12, 8], { axis: 1, mark: "bar", quantity: "flow" }),
    ]);
    const { container, getByRole } = render(<ViewChartCanvas chart={chart} />);
    const surface = container.querySelector('[data-tracks="2"] > div')!;
    const date = getByRole("slider");
    for (const [x, y, month] of [
      [120, 35, 1],
      [310, 220, 2],
      [510, 220, 3],
    ] as const) {
      await act(() => {
        fireEvent(
          surface,
          new MouseEvent("pointermove", { bubbles: true, clientX: x, clientY: y }),
        );
        fireEvent.mouseLeave(surface);
      });
      expect(date.getAttribute("aria-valuenow")).toBe(String(month));
    }
  } finally {
    measured.mockRestore();
    cleanup();
  }
});
