import { expect, test } from "bun:test";
import {
  buildCartesianChart,
  buildPieChart,
  buildHorizontalBarChart,
  CHART_CHROME,
  chartMarkerClass,
  PLOT_FRAME,
  PLOT_PADDING,
  PLOT_RADIUS,
  RANK_ROW,
  SERIES_COLORS,
} from "../src/chart_config.ts";
import { plotRect, renderOption, type RenderState } from "../src/compiler/chart_render.ts";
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
  focused: null,
  pinned: null,
  ...over,
});

const seriesOf = (chart: ViewChart, over: Partial<RenderState> = {}) =>
  renderOption(chart, state(over)).series as Record<string, unknown>[];

const MULTI_BAR = buildHorizontalBarChart({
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
      format: "number",
      axis: 0,
    },
    { key: "hires", name: "入职人数", column: "hr.new_hire_count", format: "number", axis: 0 },
  ],
  format: "number",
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
      format: "number",
      axis: 0,
    },
    { key: "hires", name: "入职人数", column: "hr.new_hire_count", format: "number", axis: 0 },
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
      format: "number",
      axis: 0,
    },
  ],
  format: "number",
});

test("图例行与绘图区左边缘按场景对齐", () => {
  const padX = (className: string) =>
    className
      .split(/\s+/)
      .filter((name) => /^(?:px|pl|pr)-/.test(name))
      .sort();
  const legendClass = (scene: "card" | "tile" | "page") => {
    const html = renderHtml(<ViewChartCanvas chart={MULTI_BAR} scene={scene} />);
    return html.match(/<div class="(flex shrink-0 flex-wrap[^"]*)"/)?.[1] ?? "";
  };
  expect(padX(legendClass("card"))).toEqual(["px-4"]);
  expect(padX(legendClass("page"))).toEqual(["px-0"]);
  expect(padX(legendClass("tile"))).toEqual(["px-0"]);
  expect(renderHtml(<ViewChartCanvas chart={MULTI_BAR} scene="page" />)).toContain(
    chartMarkerClass(),
  );
});

test("触屏设备上图例同时显示最后一个时间桶的名称和数值，桌面端不显示", () => {
  const html = renderHtml(<ViewChartCanvas chart={TREND_LINE} scene="page" />);
  expect(html).toContain("140");
  expect(html).toContain("2026-02");
  for (const marker of ["140", "2026-02"]) {
    const at = html.indexOf(marker);
    expect(html.slice(Math.max(0, at - 220), at)).toContain("pointer-coarse:block");
  }
  const barHtml = renderHtml(<ViewChartCanvas chart={MULTI_BAR} scene="page" />);
  expect(barHtml).not.toContain("pointer-coarse:block");
});

test("聚焦只改变颜色与层级，不改变绘图区尺寸", () => {
  const levels = (focused: number | null) =>
    seriesOf(MULTI_BAR, { focused }).map((series) => Number(series.z));
  const [base, second] = levels(null);
  const [background, focused] = levels(1);
  expect(background).toBe(base);
  expect(focused).toBeGreaterThan(second);

  const colors = (over: Partial<RenderState>) =>
    seriesOf(MULTI_BAR, over)
      .slice(0, 2)
      .map((s) => (s.itemStyle as { color: string }).color);
  expect(colors({ focused: 0 })).toEqual([SERIES_COLORS[0], CHART_CHROME.blurred.light]);
  expect(colors({ focused: null })).toEqual([SERIES_COLORS[0], SERIES_COLORS[1]]);
  expect(colors({ focused: 0, dark: true })).toEqual([SERIES_COLORS[0], CHART_CHROME.blurred.dark]);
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
  applyPin(stub, MULTI_BAR, 3);
  expect(calls).toEqual([{ type: "showTip", seriesIndex: 0, dataIndex: 3 }]);

  calls.length = 0;
  applyPin(stub, MULTI_BAR, null);
  expect(calls).toEqual([{ type: "hideTip" }]);

  calls.length = 0;
  applyPin(stub, { model: { ...MULTI_BAR.model, pointer: "item" } }, 3);
  expect(calls).toEqual([]);
});

test("绘图区域有圆角，瓦片场景不画边框", () => {
  const slabOf = (scene: "card" | "tile" | "page") =>
    renderHtml(<ViewChartCanvas chart={MULTI_BAR} scene={scene} />).match(
      /<div[^>]*data-slot="plot-surface"[^>]*>/,
    )?.[0] ?? "";

  const card = slabOf("card");
  expect(card).toContain("border-0.5 border-trans-15");
  expect(card).toMatch(new RegExp(`border-radius:\\s*${PLOT_RADIUS}px`));
  expect(card).toMatch(new RegExp(`inset-inline-start:\\s*${plotRect(MULTI_BAR, "card").left}px`));
  expect(plotRect(MULTI_BAR, "card").left).toBeGreaterThan(PLOT_PADDING.card.left);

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

  const pie = disposableSource();
  const release = subscribeReadout(
    pie.source,
    { model: { ...MULTI_BAR.model, pointer: "item" } },
    () => {},
  );
  expect(pie.events).toEqual(["on:mouseover", "on:mouseout", "zr.on:globalout"]);
  pie.dispose();
  release?.();
  expect(pie.events.slice(3)).toEqual([
    "off:mouseover",
    "off:mouseout",
    "off:updateAxisPointer",
    "zr.off:globalout",
  ]);

  const axis = disposableSource();
  const releaseAxis = subscribeReadout(axis.source, MULTI_BAR, () => {});
  expect(axis.events).toEqual(["on:updateAxisPointer", "zr.on:globalout"]);
  axis.dispose();
  expect(() => releaseAxis?.()).not.toThrow();
});

test("排名面板按内容收高：卡片限高 8 行并在面板内滚动，铺满场景不撑满剩余高度", () => {
  const card = renderHtml(<ViewChartCanvas chart={RANK_BAR} scene="card" />);
  expect(card).toContain("rounded-lg border border-trans-10 p-5");
  expect(card).toMatch(new RegExp(`max-height:\\s*${RANK_ROW.header + RANK_ROW.height * 8}px`));
  const page = renderHtml(<ViewChartCanvas chart={RANK_BAR} scene="page" />);
  const slab = page.match(/<div[^>]*data-slot="plot-surface"[^>]*>/)?.[0] ?? "";
  expect(slab).toContain("flex min-h-0 flex-col");
  expect(slab).not.toContain("flex-1");
});

test("横向多系列柱图在 fill 场景启用内部纵向滚动，图例固定在滚动区外", () => {
  const html = renderHtml(<ViewChartCanvas chart={MULTI_BAR} scene="page" />);
  expect(html).toContain('data-slot="chart-scroll-area"');
  expect(html.indexOf('data-slot="chart-legend"')).toBeLessThan(
    html.indexOf('data-slot="chart-scroll-area"'),
  );
  const lineHtml = renderHtml(<ViewChartCanvas chart={TREND_LINE} scene="page" />);
  expect(lineHtml).not.toContain('data-slot="chart-scroll-area"');
});

test("卡片横向多系列图的绘图区限高，图例留在滚动区外", () => {
  const html = renderHtml(<ViewChartCanvas chart={{ ...MULTI_BAR, height: 1200 }} scene="card" />);
  expect(html).toContain('data-slot="chart-scroll-area"');
  expect(html).toMatch(/max-height:\s*352px/);
  expect(html).toMatch(/height:\s*1200px/);
  expect(html.indexOf('data-slot="chart-legend"')).toBeLessThan(
    html.indexOf('data-slot="chart-scroll-area"'),
  );
});

test("柱图在纵向与可滚动横向之间切换后仍绘制在页面内的容器上", () => {
  const verticalBar = buildCartesianChart({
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
        format: "number",
        axis: 0,
      },
      { key: "hires", name: "入职人数", column: "hr.new_hire_count", format: "number", axis: 0 },
    ],
  });
  const { container, rerender } = render(<ViewChartCanvas chart={verticalBar} scene="page" />);
  expect(container.querySelector("svg")).not.toBeNull();
  rerender(<ViewChartCanvas chart={MULTI_BAR} scene="page" />);
  expect(container.querySelector('[data-slot="chart-scroll-area"] svg')).not.toBeNull();
  rerender(<ViewChartCanvas chart={verticalBar} scene="page" />);
  expect(container.querySelector('[data-slot="chart-scroll-area"]')).toBeNull();
  expect(container.querySelector("svg")).not.toBeNull();
  cleanup();
});

test("十个扇区的饼图完整显示图例", () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({
    label: `类别${i + 1}`,
    value: 1,
    share: 0.1,
  }));
  const chart = buildPieChart({ seriesName: "数量", format: "number", rows, total: 10 });
  const { container } = render(<ViewChartCanvas chart={chart} scene="card" />);
  const legend = container.querySelector('[data-slot="chart-legend"]');
  expect(legend?.querySelectorAll("button").length).toBe(10);
  for (const row of rows) expect(legend?.textContent).toContain(row.label);
  expect(legend?.querySelector("[aria-expanded]")).toBeNull();
  cleanup();
});

test("长图例按原序折叠、展开并保留全部系列颜色，焦点暂时突出单条系列", async () => {
  const series = Array.from({ length: 10 }, (_, i) => ({
    key: `s${i}`,
    name: `部门${i + 1}`,
    format: "number" as const,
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
    <ViewChartCanvas chart={crowded} scene="page" />,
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
