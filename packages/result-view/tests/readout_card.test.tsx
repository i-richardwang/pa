// @vitest-environment happy-dom
import { resolveChartStyle, STANDARD_STYLE } from "../src/chart_config.ts";
import { RankRows } from "../src/components/RankRows.tsx";
import type { Sign } from "@pa/kernel/protocol";
import { expect, test } from "bun:test";
import { cleanup, fireEvent, render, renderHtml } from "./_dom.ts";
import type { ReadoutModel } from "../src/compiler/readout.ts";
import { READOUT_RECORDS_ACTION, ReadoutCard } from "../src/components/ReadoutCard.tsx";

const rows = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    series: i,

    name: `系列${i}`,
    value: `${i}`,
  }));

const card = (model: ReadoutModel, props: Partial<Parameters<typeof ReadoutCard>[0]> = {}) =>
  renderHtml(
    <ReadoutCard model={model} ink={resolveChartStyle(STANDARD_STYLE, false)} {...props} />,
  );

test("读数卡使用共享浮层背景和卡片档模糊，不另加底色和阴影", async () => {
  const html = await card({ header: "2026-07", rows: rows(2) });
  expect(html).toContain("pa-popup-surface pa-popup-surface-card");
  expect(html).not.toContain("bg-bg-modal");
  expect(html).not.toContain("shadow-");
});

test("只有一个读数时值大、名称小；多个系列时名称在左、值在右", async () => {
  const sole = await card({ header: "2026-07", rows: rows(1) });
  expect(sole).toContain("text-lg");
  expect(sole).not.toContain("grid-cols-[12px");

  const many = await card({ header: "2026-07", rows: rows(2) });
  expect(many).toContain("grid-cols-[12px_minmax(0,1fr)_auto]");
  expect(many).not.toContain("text-lg");
  expect(many).toContain("text-secondary");
});

test("读数的标记与系列在图里的画法一致：折线是短线，柱是方块，点是菱形", async () => {
  const markOf = async (mark: "line" | "bar" | "point") =>
    await card({ header: "", rows: rows(2).map((row) => ({ ...row, mark })) });
  expect(await markOf("line")).toContain("h-0.5");
  expect(await markOf("bar")).toContain("rounded-[2px]");
  expect(await markOf("point")).toContain("rotate-45");
});

test("每栏 17 行，最多四栏，卡片宽度随栏数变化", async () => {
  const columnsOf = async (count: number) =>
    (await card({ header: "2026-07", rows: rows(count) })).match(/grid-cols-(\d)\b/)?.[1] ?? "1";
  expect(await columnsOf(17)).toBe("1");
  expect(await columnsOf(18)).toBe("2");
  expect(await columnsOf(35)).toBe("3");
  expect(await columnsOf(200)).toBe("4");

  expect(await card({ header: "", rows: rows(2) })).toContain("max-w-[300px]");
  expect(await card({ header: "", rows: rows(18) })).toContain("max-w-[500px]");
});

test("没有标题时不渲染标题行", async () => {
  expect(await card({ header: "2026-07", rows: rows(2) })).toContain('data-slot="readout-title"');
  expect(await card({ header: "", rows: rows(2) })).not.toContain('data-slot="readout-title"');
});

test("当期值旁写出对照值、差值与相对变化", async () => {
  const html = await card({
    header: "2026-07",
    rows: [
      {
        series: 0,

        name: "2025 年",
        value: "1,000",
        compared: { reference: "1,200", diff: "−200", change: "−16.7%", sign: -1 },
      },
    ],
  });
  expect(html).toContain("−200");
  expect(html).toContain("对照 1,200");
  expect(html).toContain("−16.7%");
  expect(html).toContain("background-color: #3a75bf");
  expect(html).toContain('data-delta-sign="-1"');
  expect(html).toContain("text-chart-negative");
  expect(html).not.toContain("text-chart-positive");
});

test("差值按方向着色：上升与下降各用方向色，持平不着色", async () => {
  const toneOf = async (sign: Sign) =>
    (
      await card({
        header: "2026-07",
        rows: [
          {
            series: 0,
            name: "人数",
            value: "1",
            compared: { reference: "1", diff: "0", change: null, sign },
          },
        ],
      })
    ).match(/(text-(?:chart-positive|chart-negative|primary|secondary))" data-delta-sign/)?.[1];
  expect(await toneOf(1)).toBe("text-chart-positive");
  expect(await toneOf(0)).toBe("text-primary");
  expect(await toneOf(-1)).toBe("text-chart-negative");
});

test("只有钉住后才显示关闭按钮和可点击的行", async () => {
  const model: ReadoutModel = {
    header: "2026-07",
    rows: [
      { series: 0, name: "在职人数", value: "1,200", point: { row: 7, column: "hr.headcount" } },
    ],
  };
  expect(await card(model)).not.toContain("点击固定读数");
  expect(await card(model, { pinned: true })).not.toContain("<button");
  const open = () => {};
  const hovering = await card(model, { onRowClick: open });
  expect(hovering).toContain("点击固定读数后可查看明细");
  expect(hovering).not.toContain("关闭读数卡");
  expect(hovering).not.toContain("cursor-pointer");

  const pinned = await card(model, { pinned: true, onClose: open, onRowClick: open });
  expect(pinned).toContain("关闭读数卡");
  expect(pinned).toContain("cursor-pointer");
});

test("没有明细的行不显示为可点击", async () => {
  const html = await card(
    { header: "2026-07", rows: [{ series: 0, name: "占比", value: "62.0%" }] },
    { pinned: true, onRowClick: () => {} },
  );
  expect(html).not.toContain("cursor-pointer");
});

test("钉住的单行读数在分隔线下提供查看构成记录操作", () => {
  const point = { row: 7, column: "hr.headcount" };
  const sole: ReadoutModel = {
    header: "2026-07",
    rows: [{ series: 0, name: "在职人数", value: "1,200", point }],
  };
  const opened: unknown[] = [];
  const { getByRole } = render(
    <ReadoutCard
      model={sole}
      ink={resolveChartStyle(STANDARD_STYLE, false)}
      pinned
      onClose={() => {}}
      onRowClick={(target) => opened.push(target)}
    />,
  );
  const action = getByRole("button", { name: READOUT_RECORDS_ACTION });
  expect(action.closest('[data-slot="readout-actions"]')?.parentElement?.className).toContain(
    "divide-y divide-trans-10",
  );
  fireEvent.click(action);
  expect(opened).toEqual([point]);
  expect(action.querySelector(".lucide-chevron-right")).toBeNull();
  cleanup();

  const props = { ink: resolveChartStyle(STANDARD_STYLE, false), onRowClick: () => {} };
  expect(renderHtml(<ReadoutCard model={sole} {...props} />)).not.toContain("readout-actions");
});

test("钉住的多系列卡片用箭头标示可下钻的行，底部提示按行查看", () => {
  const points = [0, 1, 2].map((row) => ({ row, column: "headcount" }));
  const model = {
    header: "2026-07",
    rows: rows(3).map((row, i) => ({ ...row, ...(i !== 1 && { point: points[i] }) })),
  };
  const opened: unknown[] = [];
  const hovered: (number | null)[] = [];
  const props = {
    model,
    ink: resolveChartStyle(STANDARD_STYLE, false),
    onRowHover: (series: number | null) => hovered.push(series),
    onRowClick: (point: unknown) => opened.push(point),
  };
  const { container, getByRole, queryByRole, getByText, rerender } = render(
    <ReadoutCard {...props} pinned />,
  );
  const hint = container.querySelector('[data-slot="readout-hint"]');
  expect(hint?.textContent).toBe("点击系列查看构成记录");
  expect(hint?.id).toBeTruthy();
  expect(hint?.parentElement?.className).toContain("divide-y divide-trans-10");
  expect(hint?.closest("button")).toBeNull();
  expect(container.querySelector('[data-slot="readout-actions"]')).toBeNull();

  for (const [i, row] of model.rows.entries()) {
    if (i === 1) {
      expect(queryByRole("button", { name: new RegExp(row.name) })).toBeNull();
      const nonDrillable = getByText(row.name).closest('[tabindex="0"]');
      expect(nonDrillable).not.toBeNull();
      expect(nonDrillable?.querySelector(".lucide-chevron-right")).toBeNull();
      expect(nonDrillable?.className).not.toContain("cursor-pointer");
      expect(nonDrillable?.className).toContain("grid-cols-[minmax(0,1fr)_0.75rem]");
      if (nonDrillable) {
        fireEvent.focus(nonDrillable);
        fireEvent.click(nonDrillable);
        fireEvent.blur(nonDrillable);
      }
    } else {
      const button = getByRole("button", { name: new RegExp(row.name) });
      expect(button.getAttribute("aria-describedby")).toBe(hint?.id ?? null);
      const icon = button.querySelector(".lucide-chevron-right");
      expect(icon?.getAttribute("aria-hidden")).toBe("true");
      expect(button.className).toContain("hover:bg-trans-5");
      expect(button.className).toContain("focus-visible:bg-trans-5");
      expect(button.className).toContain("grid-cols-[minmax(0,1fr)_0.75rem]");
      fireEvent.click(button);
    }
  }
  expect(opened).toEqual([points[0], points[2]]);
  expect(hovered).toEqual([1, null]);

  const bare = { ...model, rows: rows(3) };
  for (const pinned of [true, false]) {
    rerender(<ReadoutCard {...props} model={pinned ? bare : model} pinned={pinned} />);
    expect(container.querySelector(".lucide-chevron-right")).toBeNull();
    expect(container.querySelector('[data-slot="readout-hint"]')).toBeNull();
    expect(container.querySelector('[data-slot="readout-actions"]')).toBeNull();
    expect(queryByRole("button", { name: /系列0/ })).toBeNull();
  }
  cleanup();
});

test("固定读数只有可下钻的系列提供按钮，多轨排行只打开所点数值", () => {
  const a = { row: 2, column: "a" },
    b = { row: 2, column: "b" };
  const opened: string[] = [];
  const read = render(
    <ReadoutCard
      pinned
      ink={resolveChartStyle(STANDARD_STYLE, false)}
      model={{
        header: "",
        rows: [
          { name: "在职", value: "4", point: a },
          { name: "净增", value: "1" },
        ],
      }}
      onRowClick={(p) => opened.push(p.column)}
    />,
  );
  fireEvent.click(read.getByText("净增"));
  fireEvent.click(read.getByText("在职"));
  expect(opened).toEqual(["a"]);
  expect(read.getByText("净增").closest("button")).toBeNull();
  cleanup();
  const rank = render(
    <RankRows
      ink={resolveChartStyle(STANDARD_STYLE, false)}
      chart={{
        form: "bar",
        layout: "cartesian",
        categories: [{ key: "x", label: "研发", raw: "研发" }],
        series: ["在职", "离职"].map((name, i) => ({
          name,

          axis: 0,
          mark: "bar",
          values: [i + 1],
        })),
        axes: [],
        records: { points: [[a], [b]] },
      }}
      onPointClick={(p) => opened.push(p.column)}
    />,
  );
  fireEvent.click(rank.getByText("研发"));
  const second = rank.getByText("2");
  expect(second.getAttribute("data-drilldown-cell")).toBe("true");
  expect(second.getAttribute("title")).toBe("查看「离职」构成记录");
  expect(second.className).toContain("decoration-dotted");
  fireEvent.click(second);
  expect(opened).toEqual(["a", "b"]);
  cleanup();
});
