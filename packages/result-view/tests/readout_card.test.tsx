import { expect, test } from "bun:test";
import type { QueryResult } from "@pa/semantic";
import { chartMarkerClass } from "../src/chart_config.ts";
import { compileView } from "../src/compiler/index.ts";
import { readoutModel, type ReadoutModel } from "../src/compiler/readout.ts";
import { READOUT_RECORDS_ACTION, ReadoutCard } from "../src/components/ReadoutCard.tsx";
import { cleanup, fireEvent, render, renderHtml } from "./_dom.ts";

const rows = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    series: i,
    color: "#3b6fdb",
    name: `系列${i}`,
    value: `${i}`,
  }));

const card = (model: ReadoutModel, props: Partial<Parameters<typeof ReadoutCard>[0]> = {}) =>
  renderHtml(<ReadoutCard model={model} dark={false} {...props} />);

test("读数卡使用共享浮层背景和卡片档模糊，不另加底色和阴影", async () => {
  const html = await card({ header: "2026-07", rows: rows(2) });
  expect(html).toContain("pa-popup-surface pa-popup-surface-card");
  expect(html).not.toContain("bg-bg-modal");
  expect(html).not.toContain("shadow-");
});

test("只有一个读数时值大、名称小；多个系列时名称在左、值在右", async () => {
  const sole = await card({ header: "2026-07", rows: rows(1) });
  expect(sole).toContain("text-lg");
  expect(sole).toContain("text-tertiary");
  expect(sole).not.toContain("min-content");
  expect(sole).toContain(chartMarkerClass("lead"));

  const many = await card({ header: "2026-07", rows: rows(2) });
  expect(many).toContain("grid-cols-[12px_1fr_min-content]");
  expect(many).not.toContain("text-lg");
  expect(many).toContain("text-secondary");
  expect(many).toContain(chartMarkerClass("row"));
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
  expect(await card({ header: "", rows: rows(2) })).not.toContain("pt-3");
});

test("占比和差值显示在值下方，使用中性色", async () => {
  const html = await card({
    header: "2026-07",
    rows: [{ series: 0, color: "#3b6fdb", name: "2025 年", value: "1,000", delta: "-200" }],
  });
  expect(html).toContain("-200");
  expect(html).not.toContain("text-positive");
  expect(html).not.toContain("text-negative");
});

test.each([
  { format: "integer", deltaFormat: "percent", value: 0.125, label: "+12.5%" },
  { format: "percent", deltaFormat: "percentage_point", value: 0.012, label: "+1.2 pp" },
] as const)(
  "对照折线的悬停和钉住读数读取服务端 $deltaFormat 差值",
  ({ format, deltaFormat, value, label }) => {
    const result: QueryResult = {
      columns: [{ key: "metric", title: "指标", role: "measure", format }],
      rows: [
        { bucket_idx: 3, metric: 10 },
        { bucket_idx: 1, metric: 30 },
        { bucket_idx: 2, metric: 11 },
        { bucket_idx: 0, metric: 12 },
      ],
      summary_rows: [],
      comparison_deltas: [
        {
          row: 3,
          summary: false,
          primary_bucket: 0,
          comparison_bucket: 2,
          column: "metric",
          format: deltaFormat,
          value,
        },
        {
          row: 1,
          summary: false,
          primary_bucket: 1,
          comparison_bucket: 3,
          column: "metric",
          format: deltaFormat,
          value: null,
        },
      ],
      metadata: {
        as_of_month: "2026-02",
        time_context: {},
        observation_scopes: [],
        org_scope_summary: { kind: "all" },
        suppressed_count: 0,
        selection_scope: { anchor_bucket: 1 },
        duration_ms: 1,
        snapshot_fingerprint: "demo",
        buckets: [
          { from: "2026-01", to: "2026-01", kind: "primary" },
          { from: "2026-02", to: "2026-02", kind: "primary" },
          { from: "2025-03", to: "2025-03", kind: "comparison" },
          { from: "2025-04", to: "2025-04", kind: "comparison" },
        ],
        comparison_pairs: [
          { primary_bucket: 0, comparison_bucket: 2, label: "较2025年3月" },
          { primary_bucket: 1, comparison_bucket: 3, label: "较2025年4月" },
        ],
      },
    };
    const { block } = compileView(result, { type: "line" });
    if (block.type !== "line") throw new Error("预期生成对照折线");
    for (const pinned of [false, true]) {
      const html = card(readoutModel(block.chart, 0), { pinned });
      expect(html).toContain("2025年3—4月");
      expect(html.split(label)).toHaveLength(2);
      expect(card(readoutModel(block.chart, 1), { pinned })).not.toContain(label);
    }
  },
);

test("只有钉住后才显示关闭按钮和可点击的行", async () => {
  const model: ReadoutModel = {
    header: "2026-07",
    rows: [
      { series: 0, name: "在职人数", value: "1,200", point: { row: 7, column: "hr.headcount" } },
    ],
  };
  const open = () => {};
  const hovering = await card(model, { onRowClick: open });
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

test("宿主判定无法查看明细时，行不显示为可点击", async () => {
  const model: ReadoutModel = {
    header: "2026-07",
    rows: [
      { series: 0, name: "敬业度得分", value: "4.0", point: { row: 3, column: "survey.q12" } },
    ],
  };
  const props = { pinned: true, onRowClick: () => {} };
  expect(await card(model, { ...props, canOpenRow: () => true })).toContain("cursor-pointer");
  expect(await card(model, { ...props, canOpenRow: () => false })).not.toContain("cursor-pointer");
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
      dark={false}
      pinned
      onClose={() => {}}
      onRowClick={(target) => opened.push(target)}
    />,
  );
  const action = getByRole("button", { name: READOUT_RECORDS_ACTION });
  expect(action.closest('[data-slot="readout-actions"]')?.parentElement?.className).toContain(
    "divide-y-0.5 divide-trans-15",
  );
  fireEvent.click(action);
  expect(opened).toEqual([point]);
  expect(action.querySelector(".lucide-chevron-right")).toBeNull();
  cleanup();

  const props = { dark: false, onRowClick: () => {} };
  expect(renderHtml(<ReadoutCard model={sole} {...props} />)).not.toContain("readout-actions");
});

test("钉住的多系列卡片用箭头标示可下钻的行，底部提示按行查看", () => {
  const points = [0, 1, 2].map((row) => ({ row, column: "headcount" }));
  const model = {
    header: "2026-07",
    rows: rows(3).map((row, i) => ({ ...row, point: points[i] })),
  };
  const opened: unknown[] = [];
  const hovered: (number | null)[] = [];
  const props = {
    model,
    dark: false,
    onRowHover: (series: number | null) => hovered.push(series),
    onRowClick: (point: unknown) => opened.push(point),
  };
  const { container, getByRole, queryByRole, getByText, rerender } = render(
    <ReadoutCard {...props} pinned canOpenRow={(point) => point.row !== 1} />,
  );
  const hint = container.querySelector('[data-slot="readout-hint"]');
  expect(hint?.textContent).toBe("点击系列查看构成记录");
  expect(hint?.id).toBeTruthy();
  expect(hint?.parentElement?.className).toContain("divide-y-0.5 divide-trans-15");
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

  for (const pinned of [true, false]) {
    rerender(<ReadoutCard {...props} pinned={pinned} canOpenRow={() => !pinned} />);
    expect(container.querySelector(".lucide-chevron-right")).toBeNull();
    expect(container.querySelector('[data-slot="readout-hint"]')).toBeNull();
    expect(container.querySelector('[data-slot="readout-actions"]')).toBeNull();
    expect(queryByRole("button", { name: /系列0/ })).toBeNull();
  }
  cleanup();
});

test("系列读数行的圆点至少跨两行，单行读数高 26px", () => {
  const html = renderHtml(<ReadoutCard model={{ header: "", rows: rows(2) }} dark={false} />);
  expect(html).toMatch(/grid-row:\s*span 2/);
  expect(html).toContain("gap-y-0.5 py-1");
});
