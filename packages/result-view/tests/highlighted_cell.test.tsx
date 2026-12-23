import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "./_dom.ts";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import * as echarts from "echarts/core";
import type { CardHighlightCell } from "../src/card_host.ts";
import { CrystalBoxCard } from "../src/components/CrystalBoxCard.tsx";
import { asTable, base, click, exact, pointCard, trend, wide } from "./_card.ts";

// Whichever test loads echarts first may do so without a DOM, and echarts looks for one only then.
const { domSupported } = echarts.env;
/** Every window of a run shares one prototype, so what a test puts on it is taken off again. */
let restoreScrollTo = () => {};
beforeEach(() => {
  echarts.env.domSupported = true;
});
afterEach(async () => {
  restoreScrollTo();
  await cleanup();
  echarts.env.domSupported = domSupported;
});

/** One card with a cell singled out from outside it, and what its inner pane scrolled to. */
function open(payload: CrystalBoxPayload, highlightedCell?: CardHighlightCell) {
  const view = render(<CrystalBoxCard payload={payload} highlightedCell={highlightedCell} />);
  const scrolled: [Element, ScrollToOptions][] = [];
  const { prototype } = window.HTMLElement;
  restoreScrollTo = () => void Reflect.deleteProperty(prototype, "scrollTo");
  Object.defineProperty(prototype, "scrollTo", {
    configurable: true,
    value(this: Element, options: ScrollToOptions) {
      scrolled.push([this, options]);
    },
  });
  return {
    ...view,
    scrolled,
    lit: () => Array.from(view.container.querySelectorAll('[data-highlighted-cell="true"]')),
    single: (cell?: CardHighlightCell) =>
      view.rerender(<CrystalBoxCard payload={payload} highlightedCell={cell} />),
  };
}
const texts = (elements: Element[]) => elements.map((el) => el.textContent);
const rect = (top: number, bottom: number, left = 0, right = 100): DOMRect =>
  ({
    top,
    bottom,
    left,
    right,
    width: right - left,
    height: bottom - top,
    x: left,
    y: top,
  }) as DOMRect;

test("表格按原始行号突出单元格，不受表内排序影响，并只滚动卡片内部窗格", async () => {
  const { container, lit, scrolled, single } = open(asTable(pointCard));
  expect(lit()).toEqual([]);
  const pane = container.querySelector<HTMLElement>(".overflow-auto")!;
  pane.getBoundingClientRect = () => rect(0, 100, 0, 200);
  const rows = container.querySelectorAll("tbody tr");
  for (const td of Array.from(rows[1]!.querySelectorAll("td")))
    td.getBoundingClientRect = () => rect(140, 170, 80, 160);
  single({ row_index: 1, col_key: "headcount" });
  expect(lit().map((el) => [el.tagName, el.textContent])).toEqual([["TD", "800"]]);
  expect(lit()[0]!.className).toContain("bg-blue-weaker");
  expect(lit()[0]!.closest("tr")!.textContent).toContain("Org B");
  expect(scrolled).toEqual([[pane, { top: 70, left: 0, behavior: "smooth" }]]);

  await click(exact(container.querySelector("thead")!, "在职人数"));
  expect(texts(lit())).toEqual(["800"]);
  single({ row_index: 1, col_key: "headcount" });
  expect(scrolled).toHaveLength(1);
  for (const td of Array.from(rows[0]!.querySelectorAll("td")))
    td.getBoundingClientRect = () => rect(-30, 0, 80, 160);
  pane.scrollTop = 60;
  single({ row_index: 0, col_key: "leave_rate" });
  expect(texts(lit())).toEqual(["4.2%"]);
  expect(scrolled).toHaveLength(2);
  expect(scrolled[1]).toEqual([pane, { top: 30, left: 0, behavior: "smooth" }]);
  single();
  expect(lit()).toEqual([]);
  expect(scrolled).toHaveLength(2);
});

test("没有行号的单元格属于整体行；表里没有的列不突出任何位置", () => {
  const totalled = asTable({
    ...pointCard,
    overall_row: { headcount: { value: 2000 }, leave_rate: { value: 0.045 } },
  });
  const { container, lit, single } = open(totalled, { col_key: "headcount" });
  expect(texts(lit())).toEqual(["2,000"]);
  expect(container.querySelector("tfoot")!.contains(lit()[0]!)).toBe(true);
  single({ row_index: 0, col_key: "missing" });
  expect(lit()).toEqual([]);
});

test("排行突出所引数值的那一行，整体对应末尾的整体行，另一指标的数值不突出", () => {
  const ranked = {
    ...wide,
    overall_row: { headcount: { value: 120 }, leave_rate: { value: 0.07 } },
  };
  const { container, lit, scrolled, single } = open(ranked, {
    row_index: 9,
    col_key: "headcount",
  });
  expect(container.querySelector('[data-stage="chart"]')).not.toBeNull();
  expect(lit().map((el) => el.tagName)).toEqual(["TR"]);
  expect(lit()[0]!.textContent).toContain("分组 9");
  expect(lit()[0]!.className).toContain("bg-blue-weaker");
  const pane = container.querySelector<HTMLElement>(".overflow-auto")!;
  pane.getBoundingClientRect = () => rect(0, 100, 0, 200);
  const footer = container.querySelector("tbody tr:last-child")!;
  footer.getBoundingClientRect = () => rect(180, 210, 0, 200);
  single({ col_key: "headcount" });
  expect(texts(lit())).toEqual(["整体120"]);
  expect(scrolled.at(-1)).toEqual([pane, { top: 110, left: 0, behavior: "smooth" }]);
  single({ row_index: 9, col_key: "leave_rate" });
  expect(lit()).toEqual([]);
});

test("指标卡突出对应的指标，整体即唯一的一行", () => {
  const kpi: CrystalBoxPayload = {
    ...pointCard,
    columns: pointCard.columns.slice(1),
    rows: [{ headcount: { value: 1200 }, leave_rate: { value: 0.042 } }],
  };
  const { container, lit, single } = open(kpi, { row_index: 0, col_key: "leave_rate" });
  expect(container.querySelector('[data-stage="kpi"]')).not.toBeNull();
  expect(texts(lit())).toEqual(["离职率4.2%"]);
  expect(lit()[0]!.className).toContain("bg-blue-weaker/60");
  single({ col_key: "headcount" });
  expect(texts(lit())).toEqual(["在职人数1,200"]);
});

test("透视表突出行列交叉处的单元格，悬停该列也不抹去它的描边", async () => {
  const dimension = (key: string, title: string) => ({ ...base.columns[1]!, key, title });
  const rows = ["Org A", "Org B"].flatMap((org, i) =>
    ["技术", "产品"].map((job, j) => ({
      org_name: { value: org },
      job_family: { value: job },
      headcount: { value: 100 * (i + 1) + j },
      leave_rate: { value: 0.01 * (i + 1) },
    })),
  );
  const crossed: CrystalBoxPayload = {
    ...pointCard,
    columns: [
      dimension("org_name", "组织"),
      dimension("job_family", "岗位序列"),
      base.columns[2]!,
      base.columns[3]!,
    ],
    rows,
  };
  const { container, lit, single } = open(crossed, { row_index: 3, col_key: "headcount" });
  expect(container.querySelector('[data-stage="matrix"]')).not.toBeNull();
  expect(texts(lit())).toEqual(["201"]);
  await act(async () => void fireEvent.mouseEnter(lit()[0]!));
  expect((lit()[0] as HTMLElement).style.boxShadow).toBe("");
  expect(lit()[0]!.className).toContain("ring-2");
  single({ row_index: 3, col_key: "leave_rate" });
  expect(lit()).toEqual([]);
});

test("折线图把轴指针移到所引数值处并只突出该系列，不弹出读数，且让位于读者自己的悬停", async () => {
  const { container, single } = open(trend);
  const canvas = container.querySelector<HTMLElement>("[_echarts_instance_]")!;
  const chart = echarts.getInstanceByDom(canvas) as unknown as {
    getModel(): { getComponent(name: string): { get(key: string): Record<string, unknown> } };
    dispatchAction(action: object): void;
    getOption(): { series: { lineStyle?: { color?: string } }[] };
  };
  const pointer = () => {
    const { status, value } = chart.getModel().getComponent("xAxis").get("axisPointer");
    return status === "show" ? value : null;
  };
  const colors = () => chart.getOption().series.map((s) => s.lineStyle?.color);
  const resting = colors();
  expect(pointer()).toBeNull();

  single({ row_index: 5, col_key: "headcount" });
  expect(pointer()).toBe(2);
  expect(colors()[1]).toBe(resting[1]);
  expect(colors()[0]).not.toBe(resting[0]);
  expect(container.querySelector("[data-readout]")).toBeNull();

  single({ row_index: 0, col_key: "headcount" });
  expect(pointer()).toBe(0);
  single();
  expect(pointer()).toBeNull();
  expect(colors()).toEqual(resting);

  // The reader's own hover goes first, even over the very point singled out, and outlives it.
  single({ row_index: 5, col_key: "headcount" });
  const hover = () => chart.dispatchAction({ type: "showTip", seriesIndex: 0, dataIndex: 2 });
  await act(hover);
  expect(container.querySelector('[data-readout="hover"]')).not.toBeNull();
  expect(colors()).toEqual(resting);
  single();
  expect(pointer()).toBe(2);
  single({ row_index: 0, col_key: "headcount" });
  expect(pointer()).toBe(2);
  await act(async () => void fireEvent.mouseLeave(canvas));
  expect(pointer()).toBe(0);
});
