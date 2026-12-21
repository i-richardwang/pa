import { expect, test } from "bun:test";
import {
  buildCartesianChart,
  buildHorizontalBarChart,
  CHART_CHROME,
  chartMarkerClass,
  PLOT_FRAME,
  PLOT_PADDING,
  PLOT_RADIUS,
  themedColor,
  SERIES_COLORS,
} from "../src/chart_config.ts";
import {
  plotRect,
  renderFocusPatch,
  renderOption,
  type RenderState,
} from "../src/compiler/chart_render.ts";
import {
  applyPin,
  readoutPosition,
  subscribeReadout,
  ViewChartCanvas,
} from "../src/components/EChart.tsx";
import type { ViewChart } from "../src/components/ViewModels.ts";
import { act, cleanup, fireEvent, render, renderHtml } from "./_dom.ts";

const state = (over: Partial<RenderState> = {}): RenderState => ({
  dark: false,
  scene: "card",
  viewport: { width: 0, height: 0 },
  pinned: null,
  ...over,
});

const seriesOf = (chart: ViewChart, over: Partial<RenderState> = {}) =>
  renderOption(chart, state(over)).series as Record<string, unknown>[];

const MULTI_BAR = buildCartesianChart({
  form: "bar",
  categories: ["研发", "市场"],
  rows: [
    { headcount: 120, hires: 12 },
    { headcount: 45, hires: 6 },
  ],
  series: [
    {
      key: "headcount",
      name: "在职人数",
      column: "hr.active_employee_count",

      axis: 0,
    },
    { key: "hires", name: "入职人数", column: "hr.new_hire_count", axis: 0 },
  ],
});

const TREND_LINE = buildCartesianChart({
  form: "line",
  categories: ["2026-01", "2026-02"],
  rows: [
    { headcount: 100, hires: 9 },
    { headcount: 140, hires: 11 },
  ],
  series: [
    {
      key: "headcount",
      name: "在职人数",
      column: "hr.active_employee_count",

      axis: 0,
    },
    { key: "hires", name: "入职人数", column: "hr.new_hire_count", axis: 0 },
  ],
  markLatest: true,
});

const RANK_BAR = buildHorizontalBarChart({
  categories: ["研发", "市场"],
  rows: [{ headcount: 120 }, { headcount: 30 }],
  series: [
    {
      key: "headcount",
      name: "在职人数",
      column: "hr.active_employee_count",

      axis: 0,
    },
  ],
});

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
    renderFocusPatch(MULTI_BAR, focused, dark).series as Record<string, unknown>[];
  const levels = (focused: number | null) => patches(focused).map((series) => Number(series.z));
  const [base, second] = levels(null);
  const [background, focused] = levels(1);
  expect(background).toBe(base);
  expect(focused).toBeGreaterThan(second);

  const colors = (over: { focused: number | null; dark?: boolean }) =>
    patches(over.focused, over.dark)
      .slice(0, 2)
      .map((s) => (s.itemStyle as { color: string }).color);
  expect(colors({ focused: 0 })).toEqual([SERIES_COLORS[0], CHART_CHROME.blurred.light]);
  expect(colors({ focused: null })).toEqual([SERIES_COLORS[0], SERIES_COLORS[1]]);
  expect(colors({ focused: 0, dark: true })).toEqual([
    themedColor(SERIES_COLORS[0], true),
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

test("钉住期间指针停在钉住的数据点上，取消钉住后恢复跟随鼠标", () => {
  const calls: unknown[] = [];
  const stub = { dispatchAction: (action: unknown) => void calls.push(action) };

  expect(
    (renderOption(MULTI_BAR, state({ pinned: 3 })).tooltip as { triggerOn: string }).triggerOn,
  ).toBe("none");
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

test("BoardTile 在自动高度容器内给笛卡尔图明确高度，排名表独立限高", () => {
  for (const chart of [TREND_LINE, MULTI_BAR]) {
    const html = renderHtml(<ViewChartCanvas scene="tile" chart={chart} />);
    expect(html).toMatch(/data-slot="chart-canvas"[^>]*height:\s*240px/);
  }
  expect(renderHtml(<ViewChartCanvas scene="tile" chart={RANK_BAR} />)).toMatch(
    /max-height:\s*280px/,
  );
  expect(renderHtml(<ViewChartCanvas scene="card" chart={RANK_BAR} />)).toMatch(
    /max-height:\s*321px/,
  );
});

test("长图例按原序折叠、展开并保留全部系列颜色，焦点暂时突出单条系列", async () => {
  const series = Array.from({ length: 10 }, (_, i) => ({
    key: `s${i}`,
    name: `部门${i + 1}`,

    axis: 0 as const,
  }));
  const row = Object.fromEntries(series.map((item, i) => [item.key, (i + 1) * 10]));
  const crowded = buildCartesianChart({
    form: "line",
    categories: ["2026-01", "2026-02"],
    rows: [row, row],
    series,
    markLatest: true,
  });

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
  const palette = crowded.model.legend.map(({ color }) => {
    const marker = document.createElement("span");
    marker.style.backgroundColor = color;
    return marker.style.backgroundColor;
  });
  expect(colors()).toEqual(palette.slice(0, 8));
  const lines = seriesOf(crowded).slice(0, series.length);
  expect(lines.map((s) => (s.lineStyle as { color: string }).color)).toEqual(
    crowded.model.legend.map((s) => s.color),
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
