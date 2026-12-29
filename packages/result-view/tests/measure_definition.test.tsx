// @vitest-environment happy-dom
import { describe, expect, test } from "bun:test";
import { cleanup, fireEvent, act, render } from "./_dom.ts";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { TileCaliber } from "../src/components/CardHeader.tsx";
import { ReadingCard } from "../src/components/ReadingCard.tsx";
import { CrystalBoxCard } from "../src/components/CrystalBoxCard.tsx";
import {
  asChart,
  asTable,
  button,
  calledWith,
  click,
  derived,
  exact,
  labelled,
  openMenu,
  pickMeasure,
  pointCard,
  recipe,
  popup,
  popupOpen,
  pressEscape,
  trend,
} from "./_card.ts";

const HEADCOUNT = "「在职人数」的口径";
const RATE = "「离职率」的口径";
const [org, headcountColumn] = pointCard.columns;
/** One measure for the whole company, as a figure of its own. */
const lone: CrystalBoxPayload = {
  ...pointCard,
  title: "全公司",
  columns: [headcountColumn!],
  rows: [{ headcount: { value: 2000 } }],
};
/** Focus moves into a popup, and back out of it, a frame after it opens or closes. */
const settled = () => act(() => new Promise<void>((done) => setTimeout(done, 40)));
const thead = (scope: ParentNode) => scope.querySelector("thead")!;
const order = (scope: ParentNode) =>
  Array.from(scope.querySelectorAll("tbody td:first-child"), (td) => td.textContent);

describe("指标名在哪里出现，就在哪里打开这一列的口径", () => {
  test("表头：点名称只看口径，点箭头只排序，维度列点名称排序", async () => {
    const { container } = render(<CrystalBoxCard payload={asTable(pointCard)} />);
    const before = order(container);
    await click(exact(thead(container), "离职率"));
    expect(popup(RATE).textContent).toContain("是否离职取平均");
    expect(popup(RATE).textContent).not.toContain("去重计数");
    expect(order(container)).toEqual(before);
    expect(container.querySelector("[aria-sort]")).toBeNull();
    await pressEscape();
    expect(popupOpen(RATE)).toBe(false);

    await click(labelled(container, "按「离职率」排序当前结果"));
    expect(popupOpen(RATE)).toBe(false);
    expect(order(container)).toEqual(before.toReversed());
    await click(exact(thead(container), org!.title));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(exact(thead(container), org!.title).closest("th")!.hasAttribute("aria-sort")).toBe(true);
  });

  test("瓦片长表头保留完整口径与独立排序", async () => {
    const title = "年初至今主动离职率（含跨组织调动）";
    const columns = pointCard.columns.map((column) =>
      column.key === "leave_rate" ? { ...column, title } : column,
    );
    const { container } = render(
      <ReadingCard payload={asTable({ ...pointCard, columns })} frame="standard" />,
    );
    const name = exact(thead(container), title);
    expect(name.closest("th")?.getAttribute("scope")).toBe("col");
    expect(
      container.querySelector('[data-stage="table"] [data-slot="column-position"]'),
    ).toBeNull();
    const before = order(container);
    await click(name);
    expect(popup(`「${title}」的口径`).textContent).toContain("是否离职取平均");
    expect(order(container)).toEqual(before);
    await pressEscape();
    await click(labelled(container, `按「${title}」排序当前结果`));
    expect(order(container)).toEqual(before.toReversed());
  });

  test("指标卡、单指标图与透视表：名称本身就是入口，分组名不是", async () => {
    const kpi = render(<CrystalBoxCard payload={lone} />);
    await click(exact(kpi.container.querySelector('[data-stage="kpi"]')!, "在职人数"));
    expect(popupOpen(HEADCOUNT)).toBe(true);
    cleanup();

    const grouped = { ...lone, columns: [org!, headcountColumn!], rows: [pointCard.rows[0]!] };
    const named = render(<CrystalBoxCard payload={grouped} />);
    const name = named.container.querySelector('[data-stage="kpi"] p')!;
    expect(name.textContent).toBe("Org A · 在职人数");
    expect(name.querySelector("button")?.textContent).toBe("在职人数");
    cleanup();

    const drawn = { ...pointCard, title: "各组织规模", columns: [org!, headcountColumn!] };
    const chart = render(<CrystalBoxCard payload={drawn} />);
    expect(chart.container.querySelector('[data-stage="chart"]')).not.toBeNull();
    await click(exact(chart.container.querySelector('[aria-label="查询控件"]')!, "在职人数"));
    expect(popupOpen(HEADCOUNT)).toBe(true);
    cleanup();

    const level = { ...org!, key: "level", title: "职级" };
    const crossed: CrystalBoxPayload = {
      ...drawn,
      columns: [org!, level, headcountColumn!],
      rows: ["Org A", "Org B"].flatMap((unit, i) =>
        ["P5", "P6"].map((rank, j) => ({
          org_name: { value: unit },
          level: { value: rank },
          headcount: { value: 10 * i + j + 1 },
        })),
      ),
    };
    const matrix = render(<CrystalBoxCard payload={crossed} />);
    expect(matrix.container.querySelector('[data-stage="matrix"]')).not.toBeNull();
    await click(exact(matrix.container, "在职人数"));
    expect(popupOpen(HEADCOUNT)).toBe(true);
  });

  test("切换指标的下拉仍只切换，旁边的入口跟着当前指标走", async () => {
    const { container } = render(<CrystalBoxCard payload={asChart(trend, "headcount")} />);
    await click(labelled(container, HEADCOUNT));
    expect(popupOpen(HEADCOUNT)).toBe(true);
    await pressEscape();
    await pickMeasure(container, "离职率");
    expect(container.querySelector(`[aria-label="${HEADCOUNT}"]`)).toBeNull();
    await click(labelled(container, RATE));
    expect(popup(RATE).querySelector("h3")?.textContent).toBe("离职率");
  });

  test("标题已写出唯一的指标时图上不再重复，入口在标题旁", async () => {
    const titled = { ...pointCard, columns: [org!, headcountColumn!] };
    const { container } = render(<CrystalBoxCard payload={titled} />);
    expect(container.querySelector('[data-slot="stage-row"]')).toBeNull();
    await click(labelled(container.querySelector("header")!, HEADCOUNT));
    expect(popupOpen(HEADCOUNT)).toBe(true);
    cleanup();
    // Several measures under one title leave nothing for the title to lead to.
    const several = render(<CrystalBoxCard payload={asTable(pointCard)} />);
    expect(several.container.querySelector(`header [aria-label="${HEADCOUNT}"]`)).toBeNull();
  });

  test("图例只有代表指标时才能打开口径，代表组织或对照期的不能", async () => {
    const [clock] = trend.columns;
    const count = (key: string, title: string) => ({ ...headcountColumn!, key, title });
    const together: CrystalBoxPayload = {
      ...calledWith(trend, {}),
      title: "人员流动",
      columns: [clock!, count("headcount", "在职人数"), count("leave_rate", "离职人数")],
      rows: ["2026-09", "2026-10", "2026-11"].map((at, i) => ({
        __clock_label: { value: at },
        headcount: { value: 100 + i },
        leave_rate: { value: 90 + i },
      })),
    };
    const legend = (scope: ParentNode) => scope.querySelector('[data-slot="chart-legend"]')!;
    const drawn = render(<CrystalBoxCard payload={asChart(together)} />);
    const entry = button(legend(drawn.container), "在职人数");
    expect(entry.getAttribute("aria-haspopup")).toBe("dialog");
    await click(entry);
    expect(popupOpen(HEADCOUNT)).toBe(true);
    cleanup();

    const groups = render(<CrystalBoxCard payload={asChart(trend, "headcount")} />);
    const unit = button(legend(groups.container), "Org A");
    expect(unit.getAttribute("aria-haspopup")).toBeNull();
    await click(unit);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

test("关闭后焦点回到所点的名称；换了运行，打开着的口径随之关闭", async () => {
  const table = asTable(pointCard);
  const { container, rerender } = render(<CrystalBoxCard payload={table} />);
  const name = () => exact(thead(container), "在职人数");
  await act(() => name().focus());
  await click(name());
  await settled();
  expect(popup(HEADCOUNT).contains(document.activeElement)).toBe(true);
  await act(async () => void fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
  await settled();
  expect(popupOpen(HEADCOUNT)).toBe(false);
  expect(document.activeElement).toBe(name());
  await click(name());
  rerender(<CrystalBoxCard payload={{ ...table, run_id: "run-2" }} />);
  expect(popupOpen(HEADCOUNT)).toBe(false);
});

test("本次业务实参按名称列出；改了名的列注明原指标，非官方的标出来历", async () => {
  const payload = asTable(
    calledWith(pointCard, {
      status: "draft",
      title: "留存总览",
      grouping: { value: ["org_name"] },
      bound_args: {
        level: { title: "职级", type: "string", value: "P5" },
      },
    }),
  );
  const columns = payload.columns.map((c) =>
    c.key === "headcount" ? { ...c, title: "在职人数（P5）" } : c,
  );
  const { container } = render(<CrystalBoxCard payload={{ ...payload, columns }} />);
  await click(exact(thead(container), "在职人数（P5）"));
  const panel = popup("「在职人数（P5）」的口径");
  expect(panel.querySelector("h3")?.textContent).toBe("在职人数（P5）探索草稿");
  expect(panel.querySelector("h3 + p")?.textContent).toBe("留存总览");
  const given = Array.from(panel.querySelectorAll("dt")).find(
    (dt) => dt.textContent === "本次参数",
  );
  expect(given?.nextElementSibling?.textContent).toBe("职级 = P5");
  expect(panel.textContent).not.toContain("分组维度");
});

test("派生指标的口径里可以展开它与官方指标的差异", async () => {
  const { container } = render(<CrystalBoxCard payload={asTable(derived)} />);
  await click(exact(thead(container), "在职人数"));
  const panel = popup(HEADCOUNT);
  expect(panel.querySelector("[data-recipe-diff]")).toBeNull();
  await click(button(panel, "与官方指标的差异"));
  expect(panel.querySelector("[data-recipe-diff]")?.textContent).toContain("职级 = P5");
  expect(panel.textContent).not.toContain("定义改动");
});

test("宿主未提供完整定义时，列口径保留业务说明", async () => {
  const { container } = render(
    <CrystalBoxCard payload={asTable(pointCard)} host={{ copyText: async () => true }} />,
  );
  await click(exact(thead(container), "在职人数"));
  const panel = popup(HEADCOUNT);
  expect(panel.textContent).toContain("按员工编号去重计数");
  expect(panel.textContent).not.toMatch(/完整定义|查看步骤/);
  await pressEscape();
  const menu = await openMenu(container, "更多操作");
  expect(menu.textContent).toContain("复制表格");
  expect(menu.textContent).not.toContain("视图定义");
});

test("瓦片外框：标题写出唯一指标时先给它的口径，多个指标时只有运行依据", async () => {
  const titled = { ...pointCard, columns: [org!, headcountColumn!] };
  const one = render(<TileCaliber payload={titled} />);
  await click(labelled(one.container, HEADCOUNT));
  expect(popup(HEADCOUNT).textContent).toContain("按员工编号去重计数");
  expect(popup(HEADCOUNT).querySelector("[data-run-basis]")).not.toBeNull();
  expect(popup(HEADCOUNT).textContent).not.toContain("完整定义");
  cleanup();

  const several = render(<TileCaliber payload={pointCard} />);
  await click(labelled(several.container, "运行依据"));
  const basis = popup("运行依据");
  expect(basis.querySelector("[data-reading]")).toBeNull();
  for (const { title } of pointCard.columns) expect(basis.textContent).not.toContain(title);
});

test("列口径展开后才请求定义，失败可重试，复制与展示一致并在收起后复用", async () => {
  const calls: string[] = [];
  const copied: string[] = [];
  const { container } = render(
    <CrystalBoxCard
      payload={asTable(pointCard)}
      host={{
        metricRecipe: async (measure) => {
          calls.push(measure);
          if (calls.length === 1) throw new Error("internal details");
          return {
            recipe,
            sql: { context: "仅最近一期 2026-11", blocks: [{ text: "SELECT 1;" }] },
          };
        },
        copyText: async (text) => {
          copied.push(text);
          return true;
        },
      }}
    />,
  );
  await click(exact(thead(container), "在职人数"));
  const panel = popup(HEADCOUNT);
  expect(calls).toHaveLength(0);
  await click(button(panel, "完整定义"));
  expect(panel.textContent).not.toContain("internal details");
  await click(button(panel, "重试"));
  expect(panel.textContent).toContain("仅最近一期 2026-11");
  await click(button(panel, "复制 SQL"));
  expect(copied).toEqual([panel.querySelector("[data-sql]")!.textContent]);
  await click(button(panel, "完整定义"));
  await click(button(panel, "完整定义"));
  expect(calls).toEqual(["headcount", "headcount"]);
});
