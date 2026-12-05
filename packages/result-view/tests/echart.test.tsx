import { expect, test } from "bun:test";
import {
  buildCartesianChart,
  buildHorizontalBarChart,
  CHART_CHROME,
  CHART_DARK_COLORS,
  chartMarkerClass,
  PLOT_FRAME,
  PLOT_PADDING,
  PLOT_RADIUS,
  SERIES_COLORS,
  SERIES_Z,
  haloZ,
  seriesZ,
} from "../src/chart_config.ts";
import { plotRect, renderOption, type RenderState } from "../src/compiler/chart_render.ts";
import {
  applyPin,
  readoutPosition,
  subscribeReadout,
  ViewChartCanvas,
} from "../src/components/EChart.tsx";
import type { ViewChart } from "../src/components/ViewModels.ts";
import { renderHtml } from "./_dom.ts";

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

test("图例行与绘图区左边缘按场景对齐", async () => {
  const padX = (className: string) =>
    className
      .split(/\s+/)
      .filter((name) => /^(?:px|pl|pr)-/.test(name))
      .sort();
  const legendClass = async (scene: "card" | "tile" | "page") => {
    const html = await renderHtml(<ViewChartCanvas chart={MULTI_BAR} scene={scene} />);
    return html.match(/<div class="(flex shrink-0 flex-wrap[^"]*)"/)?.[1] ?? "";
  };
  expect(padX(await legendClass("card"))).toEqual(["px-4"]);
  expect(padX(await legendClass("page"))).toEqual(["px-0"]);
  expect(padX(await legendClass("tile"))).toEqual(["px-0"]);
  expect(await renderHtml(<ViewChartCanvas chart={MULTI_BAR} scene="page" />)).toContain(
    chartMarkerClass(),
  );
});

test("触屏设备上图例同时显示最后一个时间桶的名称和数值，桌面端不显示", async () => {
  const html = await renderHtml(<ViewChartCanvas chart={TREND_LINE} scene="page" />);
  expect(html).toContain("140");
  expect(html).toContain("2026-02");
  for (const marker of ["140", "2026-02"]) {
    const at = html.indexOf(marker);
    expect(html.slice(Math.max(0, at - 220), at)).toContain("pointer-coarse:block");
  }
  const barHtml = await renderHtml(<ViewChartCanvas chart={MULTI_BAR} scene="page" />);
  expect(barHtml).not.toContain("pointer-coarse:block");
});

test("聚焦只改变颜色与层级，不改变绘图区尺寸", () => {
  const z = (focused: number | null) => seriesOf(MULTI_BAR, { focused }).map((s) => s.z);
  expect(z(1).slice(0, 2)).toEqual([seriesZ(0), SERIES_Z.focused]);
  expect(z(null).slice(0, 2)).toEqual([seriesZ(0), seriesZ(1)]);
  expect(haloZ(1)).toBeGreaterThan(seriesZ(0));
  expect(haloZ(1)).toBeLessThan(seriesZ(1));

  const colors = (over: Partial<RenderState>) =>
    seriesOf(MULTI_BAR, over)
      .slice(0, 2)
      .map((s) => (s.itemStyle as { color: string }).color);
  expect(colors({ focused: 0 })).toEqual([SERIES_COLORS[0], CHART_CHROME.blurred.light]);
  expect(colors({ focused: null })).toEqual([SERIES_COLORS[0], SERIES_COLORS[1]]);
  expect(colors({ focused: 0, dark: true })).toEqual([
    CHART_DARK_COLORS[SERIES_COLORS[0].toLowerCase()],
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
  applyPin(stub, MULTI_BAR, 3);
  expect(calls).toEqual([{ type: "showTip", seriesIndex: 0, dataIndex: 3 }]);

  calls.length = 0;
  applyPin(stub, MULTI_BAR, null);
  expect(calls).toEqual([{ type: "hideTip" }]);

  calls.length = 0;
  applyPin(stub, { model: { ...MULTI_BAR.model, pointer: "item" } }, 3);
  expect(calls).toEqual([]);
});

test("绘图区域有圆角，瓦片场景不画边框", async () => {
  const slabOf = async (scene: "card" | "tile" | "page") =>
    (await renderHtml(<ViewChartCanvas chart={MULTI_BAR} scene={scene} />)).match(
      /<div[^>]*data-slot="plot-surface"[^>]*>/,
    )?.[0] ?? "";

  const card = await slabOf("card");
  expect(card).toContain("border-pa-line");
  expect(card).toMatch(new RegExp(`border-radius:\\s*${PLOT_RADIUS}px`));
  expect(card).toMatch(new RegExp(`inset-inline-start:\\s*${plotRect(MULTI_BAR, "card").left}px`));
  expect(plotRect(MULTI_BAR, "card").left).toBeGreaterThan(PLOT_PADDING.card.left);

  const tile = await slabOf("tile");
  expect(tile).not.toContain("border-pa-line");
  expect(tile).not.toContain("border-radius");
  expect(PLOT_FRAME.card).not.toBe(PLOT_FRAME.tile);
});

test("排行样式逐行显示，条形长度按最大值归一化，不使用 echarts 容器", async () => {
  expect(RANK_BAR.layout).toBe("rank");
  const html = await renderHtml(<ViewChartCanvas chart={RANK_BAR} scene="card" />);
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

test("RankRows 在 card 场景为 PlotSlab 留白与边框预留高度避免裁切末尾行", async () => {
  const html = await renderHtml(<ViewChartCanvas chart={RANK_BAR} scene="card" />);
  // RANK_BAR 有 2 行（2 * 44 = 88px），叠加 top(0) + bottom(12) + border(2) = 102px
  expect(html).toMatch(/height:\s*102px/);
  expect(html).toMatch(/bottom:\s*12px/);
});
