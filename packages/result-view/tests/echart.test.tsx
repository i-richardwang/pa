import { expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, renderHtml } from "./_dom.ts";
import * as echarts from "echarts/core";
import {
  chartMarkerClass,
  PLOT_FRAME,
  PLOT_PADDING,
  PLOT_RADIUS,
  themedColor,
} from "../src/chart_config.ts";
import {
  chartOption,
  focusPatch,
  pinPatch,
  plotRect,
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
} from "../src/components/EChart.tsx";
import type { ChartModel } from "../src/components/ViewModels.ts";
import { CHART_CHROME } from "../src/design_tokens.ts";
import { FLOW_CHART_HEIGHT } from "../src/scene.ts";
import { cartesian, labelled, series } from "./_model.ts";

const state = (over: Partial<RenderState> = {}): RenderState => ({
  dark: false,
  scene: "card",
  viewport: { width: 0, height: 0 },
  ...over,
});

const MULTI_BAR = cartesian(
  [
    series("在职人数", [120, 45], { mark: "bar", color: seriesColorAt(0) }),
    series("入职人数", [12, 6], { mark: "bar", color: seriesColorAt(1) }),
  ],
  { categories: labelled("研发", "市场") },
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

test("图例行与绘图区左边缘按场景对齐", () => {
  const padX = (className: string) =>
    className
      .split(/\s+/)
      .filter((name) => /^(?:px|pl|pr)-/.test(name))
      .sort();
  const legendClass = (scene: "card" | "tile") => {
    const html = renderHtml(<ViewChartCanvas chart={MULTI_BAR} scene={scene} />);
    return html.match(/<div class="(flex shrink-0 flex-wrap[^"]*)"/)?.[1] ?? "";
  };
  expect(padX(legendClass("card"))).toEqual(["px-4"]);

  expect(padX(legendClass("tile"))).toEqual(["px-0"]);
  expect(renderHtml(<ViewChartCanvas chart={MULTI_BAR} scene="tile" />)).toContain(
    chartMarkerClass(),
  );
});

test("触屏设备上图例同时显示最后一个时间桶的名称和数值，桌面端不显示", () => {
  const html = renderHtml(<ViewChartCanvas chart={TREND_LINE} scene="tile" />);
  expect(html).toContain("140");
  expect(html).toContain("2026-02");
  for (const marker of ["140", "2026-02"]) {
    const at = html.indexOf(marker);
    expect(html.slice(Math.max(0, at - 220), at)).toContain("pointer-coarse:block");
  }
  const barHtml = renderHtml(<ViewChartCanvas chart={MULTI_BAR} scene="tile" />);
  expect(barHtml).not.toContain("pointer-coarse:block");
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

test("绘图区域有圆角，瓦片场景不画边框", () => {
  const slabOf = (scene: "card" | "tile") =>
    renderHtml(<ViewChartCanvas chart={MULTI_BAR} scene={scene} />).match(
      /<div[^>]*data-slot="plot-surface"[^>]*>/,
    )?.[0] ?? "";

  const card = slabOf("card");
  expect(card).toContain("border-0.5 border-trans-15");
  expect(card).toMatch(new RegExp(`border-radius:\\s*${PLOT_RADIUS}px`));
  expect(card).toMatch(new RegExp(`inset-inline-start:\\s*${plotRect("card").left}px`));
  expect(plotRect("card").left).toBe(PLOT_PADDING.card.left);

  const tile = slabOf("tile");
  expect(tile).not.toContain("border-trans-15");
  expect(tile).not.toContain("border-radius");
  expect(PLOT_FRAME.card).not.toBe(PLOT_FRAME.tile);
});

test("排行样式逐行显示，条形长度按最大值归一化，不使用 echarts 容器", () => {
  expect(RANK_BAR.layout).toBe("rank");
  const html = renderHtml(<ViewChartCanvas chart={RANK_BAR} scene="card" />);
  for (const text of ["研发", "市场", "120", "30"]) expect(html).toContain(text);
  expect(html).toMatch(/width:\s*100%/);
  expect(html).toMatch(/width:\s*25%/);
  expect(html).toContain('data-slot="plot-surface"');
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

test("高度随容器：无界容器取流式高度并按视口限高，有界容器被图表与排行填满", () => {
  for (const chart of [TREND_LINE, MULTI_BAR]) {
    for (const scene of ["card", "tile"] as const) {
      const flow = renderHtml(<ViewChartCanvas scene={scene} chart={chart} />);
      expect(flow).toMatch(
        new RegExp(`data-slot="chart-canvas"[^>]*height:\\s*${FLOW_CHART_HEIGHT}px`),
      );
      const filled = renderHtml(<ViewChartCanvas scene={scene} chart={chart} fill />);
      const canvas = filled.match(/<div[^>]*data-slot="chart-canvas"[^>]*>/)?.[0] ?? "";
      expect(canvas).toContain(scene === "tile" ? "min-h-28" : "min-h-64");
      expect(canvas).toContain("flex-1");
      expect(canvas).not.toContain("height:");
    }
  }
  const rank = renderHtml(<ViewChartCanvas scene="tile" chart={RANK_BAR} />);
  expect(rank).toContain("max-h-[min(70dvh,40rem)]");
  expect(rank).not.toContain("max-height:");
  const filledRank = renderHtml(<ViewChartCanvas scene="tile" chart={RANK_BAR} fill />);
  expect(filledRank).toContain("min-h-0 flex-1 overflow-auto");
  expect(filledRank).not.toContain("max-h-[");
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
    const { container, getAllByRole } = render(
      <ViewChartCanvas chart={COMPARED(mark)} scene="card" />,
    );
    const legend = container.querySelector('[data-slot="chart-legend"]');
    expect(getAllByRole("button").map((button) => button.textContent)).toEqual(["2026-11"]);
    const reference = legend?.querySelector('[data-legend="reference"]');
    expect(reference?.textContent).toBe("对照 · 2025-11");
    const marker = reference?.querySelector("span")?.className ?? "";
    expect(marker.includes("mask-image")).toBe(mark === "line");
    expect(legend?.textContent).not.toContain("vs");
    cleanup();
  }
  const solo = render(
    <ViewChartCanvas chart={cartesian([series("在职人数", [1, 2])])} scene="card" />,
  );
  expect(solo.container.querySelector('[data-slot="chart-legend"]')).toBeNull();
  cleanup();
});

test("治理图层说明：受保护与未满期各有一行脚注，没有则不占位", () => {
  const governed = cartesian(
    [series("留存率", [0.9, null, 0.7], { suppressed: [false, true, false] })],
    { censored: ["2026-03"] },
  );
  const html = renderHtml(<ViewChartCanvas chart={governed} scene="card" />);
  expect(html).toMatch(/data-censored="true"[^>]*>\* 2026-03 观察窗未满/);
  expect(html).toContain('data-governance="protected"');
  const plain = renderHtml(<ViewChartCanvas chart={TREND_LINE} scene="card" />);
  expect(plain).not.toContain("data-censored");
  expect(plain).not.toContain('data-governance="protected"');
});

test("排行的整体基准以虚线落在每一行，差值排行正值用正向语义色、负值用负向语义色", () => {
  const benchmark: ChartModel = {
    ...RANK_BAR,
    series: [series("满意度", [4, 2], { mark: "bar" })],
    total: { value: 3, label: "整体基准", kind: "benchmark" },
  };
  const withBenchmark = render(<ViewChartCanvas chart={benchmark} scene="card" />);
  const marks = withBenchmark.container.querySelectorAll('[data-benchmark="true"]');
  expect(marks.length).toBe(2);
  expect((marks[0] as HTMLElement).style.left).toBe("75%");
  expect(withBenchmark.container.textContent).toContain("整体基准");
  cleanup();

  const summed = render(
    <ViewChartCanvas
      chart={{ ...benchmark, total: { value: 6, label: "合计", kind: "sum" } }}
      scene="card"
    />,
  );
  expect(summed.container.querySelector('[data-benchmark="true"]')).toBeNull();
  expect(summed.container.textContent).toContain("合计");
  cleanup();

  const delta: ChartModel = {
    ...RANK_BAR,
    series: [series("在职人数 · 差值", [5, -3], { mark: "bar", deltaOnly: true })],
  };
  const diverging = render(<ViewChartCanvas chart={delta} scene="card" />);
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

  const { getByRole, queryByRole, getAllByRole } = render(
    <ViewChartCanvas chart={crowded} scene="tile" />,
  );
  const toggle = getByRole("button", { name: "其余 2 项" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  const legends = () => getAllByRole("button", { name: /^部门/ });
  expect(legends().length).toBe(8);
  expect(queryByRole("button", { name: /^部门9/ })).toBeNull();
  const colors = () =>
    legends().map((button) => button.querySelector("span")?.style.backgroundColor);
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
    const { container } = render(<ViewChartCanvas chart={chart} scene="card" />);
    const keys = container.querySelectorAll('[data-legend="reference"]');
    expect(keys.length).toBe(1);
    const swatch = keys[0]!.querySelector("span")!;
    const neutral = CHART_CHROME.reference.light;
    if (mark === "line") {
      expect(swatch.className).toContain("mask-image");
      expect(swatch.style.backgroundColor).toBe(probe(neutral));
    } else {
      expect(swatch.className).toContain("border");
      expect(swatch.style.borderColor).toBe(neutral);
      expect(swatch.style.backgroundColor).toBe(probe(referenceFill(neutral)));
    }
    cleanup();
  }
});

test("类目标签的点击只认真实的组织取值，且止于标签不再固定读数", () => {
  let click: (params: unknown) => void = () => {};
  const units: string[] = [];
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
    ],
    (unit) => units.push(unit),
  );
  const event = { event: { stopPropagation: () => void stopped++ } };
  for (const dataIndex of [0, 1, 2, 9, undefined])
    click({ targetType: "axisLabel", dataIndex, event });
  click({ targetType: "axisName", dataIndex: 0, event });
  expect(units).toEqual(["研发"]);
  expect(stopped).toBe(1);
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
    const { getByRole } = render(<ViewChartCanvas chart={MULTI_BAR} scene="card" />);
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
