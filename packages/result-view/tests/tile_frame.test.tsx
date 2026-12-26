import { afterEach, expect, test } from "bun:test";
import type { CrystalBoxPayload, ViewFilter } from "@pa/kernel/protocol";
import { act, cleanup, fireEvent, render } from "./_dom.ts";
import { CrystalBoxCard } from "../src/components/CrystalBoxCard.tsx";
import { rankFit } from "../src/components/RankRows.tsx";
import {
  asChart,
  asTable,
  button,
  calledWith,
  click,
  dimensions,
  labelled,
  measureOf,
  openMenu,
  orgDirectory,
  pointCard,
  popup,
  presentation,
  recorder,
  regroupable,
  trend,
} from "./_card.ts";

afterEach(cleanup);

const stage = (container: ParentNode) =>
  container.querySelector("[data-stage]")?.getAttribute("data-stage");
const switches = (scope: ParentNode) => scope.querySelectorAll('[aria-label="视图切换"]').length;

test("瓦片把图型切换与复制交给外框的位置；外框尚未就位时先不画，不给位置时浮在卡片角上", async () => {
  const written: string[] = [];
  const host = { copyText: async (text: string) => written.push(text) > 0 };
  const card = (slot: HTMLElement | null | undefined) => (
    <CrystalBoxCard payload={asChart(pointCard)} variant="tile" host={host} tools={slot} />
  );
  const { container, rerender } = render(card(null));
  expect(switches(container)).toBe(0);

  const tools = document.body.appendChild(document.createElement("div"));
  rerender(card(tools));
  expect([switches(tools), switches(container)]).toEqual([1, 0]);
  expect(tools.querySelector('[aria-label="复制表格"]')).toBeNull();
  await click(presentation(tools, "表格"));
  expect(stage(container)).toBe("table");
  await click(labelled(tools, "复制表格"));
  expect(written).toHaveLength(1);
  expect(container.querySelector('[role="status"]')?.textContent).toBe("已复制");

  rerender(card(undefined));
  expect([switches(tools), switches(container)]).toEqual([0, 1]);
  // Out of sight until pointed at, focused or touched, and never by moving the figures.
  const corner = labelled(container, "视图切换").closest(".absolute")!;
  for (const name of [
    "absolute",
    "opacity-0",
    "group-hover/card:opacity-100",
    "focus-within:opacity-100",
    "pointer-coarse:opacity-100",
  ])
    expect(corner.classList.contains(name), name).toBe(true);
  tools.remove();
});

test("瓦片上的多个指标收成一个下拉，当前指标直接可见", async () => {
  const { container } = render(
    <CrystalBoxCard payload={asChart(trend, "headcount")} variant="tile" tools={null} />,
  );
  expect(measureOf(container)).toBe("在职人数");
  const menu = await openMenu(container, "切换指标，当前为在职人数");
  const entries = Array.from(menu.querySelectorAll('[role="menuitemradio"]'));
  expect(entries.map((e) => [e.textContent, e.getAttribute("aria-checked")])).toEqual([
    ["在职人数", "true"],
    ["离职率", "false"],
  ]);
  await click(entries[1]!);
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(measureOf(container)).toBe("离职率");
});

test("菜单打开时键盘落在当前项上，Esc 关闭并把焦点交还按钮", async () => {
  const { container } = render(<CrystalBoxCard payload={asChart(trend, "headcount")} />);
  const trigger = labelled(container, "切换指标，当前为在职人数");
  await act(() => trigger.focus());
  const menu = await openMenu(container, "切换指标，当前为在职人数");
  const settle = () =>
    act(async () => {
      await new Promise<void>((done) => setTimeout(done, 20));
    });
  await settle();
  expect(menu.querySelector('[tabindex="0"]')?.textContent).toBe("在职人数");
  await act(() => {
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  });
  await settle();
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test("「添加」只列还没设置的条件；选定一项后在同一浮层里设置", async () => {
  const { host } = recorder({ dimensions });
  const { container } = render(<CrystalBoxCard payload={regroupable} host={host} />);
  await click(button(labelled(container, "查询控件"), "添加"));
  const offered = popup("添加条件");
  expect(Array.from(offered.querySelectorAll("button"), (b) => b.textContent)).toEqual([
    "对比",
    "筛选",
    "排序与前 N 项",
  ]);
  await click(offered.querySelector("button")!);
  popup("选择对比方式");
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
});

test("表格放不下时横向滚动、首列固定，单元格不逐字换行", async () => {
  const { container } = render(<CrystalBoxCard payload={asTable(pointCard)} variant="tile" />);
  for (const cell of Array.from(container.querySelectorAll("th, tbody td"))) {
    expect(cell.className).toContain("whitespace-nowrap");
    expect(cell.className).toContain("first:sticky");
  }
  expect(container.querySelector('[data-stage="table"]')?.className).toContain("overflow-auto");
});

test("一次给出多个读数时按宽度分列；多组多指标时组名作小标题，指标名不被截掉", async () => {
  const GRID = /grid-cols-\[repeat\(auto-fit,minmax\(min\(100%,[\d.]+rem\),1fr\)\)\]/;
  for (const variant of ["default", "tile"] as const) {
    const { container } = render(<CrystalBoxCard payload={pointCard} variant={variant} />);
    await click(presentation(container, "指标卡"));
    const groups = Array.from(container.querySelectorAll("[data-group]"));
    expect(groups.map((g) => g.querySelector("h3")?.textContent)).toEqual(["Org A", "Org B"]);
    for (const group of groups) {
      expect(group.querySelector("div")?.className).toMatch(GRID);
      expect(Array.from(group.querySelectorAll("p"), (p) => p.textContent)).toEqual([
        "在职人数",
        "离职率",
      ]);
    }
    cleanup();

    const sole = { ...pointCard, columns: pointCard.columns.slice(0, 2) };
    const flat = render(<CrystalBoxCard payload={sole} variant={variant} />).container;
    await click(presentation(flat, "指标卡"));
    expect(flat.querySelector('[data-stage="kpi"]')?.className).toMatch(GRID);
    expect(flat.querySelector("[data-group]")).toBeNull();
    expect(flat.textContent).toContain("Org A · 在职人数");
    cleanup();
  }
});

test("排行的行高随窗格分配，但有上限：行少时余地留在下方，行多时收紧到可读下限再滚动", () => {
  const pane = { width: 560, height: 320 };
  const roomy = rankFit(5, pane, false);
  expect(roomy).toMatchObject({ row: 60, stacked: true });
  // Three rows in the same pane stand no farther apart than five.
  expect(rankFit(3, pane, false).row).toBe(roomy.row);
  expect(rankFit(6, pane, false)).toMatchObject({ row: 53, stacked: true });
  expect(rankFit(30, pane, false)).toMatchObject({ row: 34, stacked: false });
  // The closing row takes its own height out of the same pane.
  expect(rankFit(6, pane, true).row).toBeLessThan(rankFit(6, pane, false).row);
  // A narrow pane has no room for a name beside its bar.
  expect(rankFit(30, { width: 300, height: 320 }, false).stacked).toBe(true);
  // Without a height to fill, rows take their own.
  expect(rankFit(4, { width: 560, height: 0 }, false)).toMatchObject({ row: 40, stacked: false });
});

test("排行向只限最大高度的容器要自身的高度，照这个高度排布不再变化", () => {
  for (const width of [560, 300])
    for (const footer of [false, true]) {
      const own = rankFit(4, { width, height: 0 }, footer);
      expect(rankFit(4, { width, height: own.basis }, footer)).toEqual(own);
      // Full screen and back: what the list asks for does not follow from the pane it was in.
      expect(rankFit(4, { width, height: 900 }, footer).basis).toBe(own.basis);
    }
});

test("瓦片上的表格省去只是名称编码的列，展开的卡片两列都在；末行都说明共几行", () => {
  const coded = asTable({
    ...pointCard,
    columns: [
      { ...pointCard.columns[0]!, key: "org_code", title: "组织编码" },
      ...pointCard.columns,
    ],
    rows: pointCard.rows.map((row, at) => ({ org_code: { value: `o${at}` }, ...row })),
    overall_row: { headcount: { value: 2000 }, leave_rate: { value: 0.045 } },
  });
  const read = (variant: "tile" | "default") => {
    const { container, unmount } = render(<CrystalBoxCard payload={coded} variant={variant} />);
    const texts = (selector: string) =>
      Array.from(container.querySelectorAll(selector)).map((cell) => cell.textContent);
    const seen = { head: texts("th"), foot: texts("tfoot td")[0] };
    unmount();
    return seen;
  };
  expect(read("tile")).toEqual({ head: ["组织", "在职人数", "离职率"], foot: "整体2 行" });
  expect(read("default")).toEqual({
    head: ["组织", "组织编码", "在职人数", "离职率"],
    foot: "整体2 行",
  });
});

test("触屏上的瓦片把切换收进一个按钮：图型单选、差值与复制同在一处；只有一项时不折叠", async () => {
  const written: string[] = [];
  const host = { copyText: async (text: string) => written.push(text) > 0 };
  const card = (payload: typeof pointCard, slot: HTMLElement | null) => (
    <CrystalBoxCard payload={asChart(payload)} variant="tile" host={host} tools={slot} />
  );
  const { container, rerender } = render(card(pointCard, null));
  const tools = document.body.appendChild(document.createElement("div"));
  rerender(card(pointCard, tools));
  const spread = labelled(tools, "视图切换").parentElement!;
  const folded = labelled(tools, "显示方式").parentElement!;
  expect(spread.classList.contains("pointer-coarse:hidden")).toBe(true);
  expect(folded.className).toBe("hidden pointer-coarse:block");
  const entries = async () => {
    const menu = await openMenu(tools, "显示方式");
    return Array.from(menu.querySelectorAll<HTMLElement>("button"));
  };
  const drawn = await entries();
  expect(drawn.map((e) => [e.textContent, e.getAttribute("aria-checked")])).toEqual([
    ["指标卡", "false"],
    ["排行条", "false"],
    ["柱状图", "false"],
    ["折线图", "false"],
    ["组合图", "true"],
    ["表格", "false"],
  ]);
  await click(drawn.find((e) => e.textContent === "表格")!);
  expect(stage(container)).toBe("table");
  await click((await entries()).at(-1)!);
  expect(written).toHaveLength(1);

  // A table-only result with readable numbers leaves the copy button alone without folding.
  const tableOnly = {
    ...pointCard,
    rows: Array.from({ length: 13 }, (_, i) => ({
      org_name: { value: "Org A" },
      headcount: { value: 100 + i },
      leave_rate: { value: 0.04 },
    })),
  };
  rerender(card(tableOnly, tools));
  expect(tools.querySelector('[aria-label="显示方式"]')).toBeNull();
  expect(labelled(tools, "复制表格").parentElement?.className).not.toContain("hidden");

  // A card with no readable numbers hides switches and copy consistently on tiles too.
  rerender(
    card(
      {
        ...pointCard,
        rows: pointCard.rows.map((r) => ({
          ...r,
          headcount: { value: null, suppressed: true },
          leave_rate: { value: null, suppressed: true },
        })),
      },
      tools,
    ),
  );
  expect(tools.querySelector('[aria-label="显示方式"]')).toBeNull();
  expect(tools.querySelector('[aria-label="视图切换"]')).toBeNull();
  expect(tools.querySelector('[aria-label="复制表格"]')).toBeNull();
  tools.remove();
});

test("展开的卡片把图型切换放在查询控件一行，换成表格也不移位；没有控件的卡片放在图形上方", async () => {
  const { host } = recorder({ dimensions });
  const { container } = render(<CrystalBoxCard payload={regroupable} host={host} />);
  const placed = () => labelled(container, "视图切换").closest('[aria-label="查询控件"]');
  expect(placed()).not.toBeNull();
  await click(presentation(container, "表格"));
  expect(stage(container)).toBe("table");
  expect(placed()).not.toBeNull();
  expect(container.querySelector('[data-slot="stage-row"]')).toBeNull();
  cleanup();

  const bare = render(
    <CrystalBoxCard payload={regroupable} host={host} controls={false} />,
  ).container;
  expect(labelled(bare, "视图切换").closest('[data-slot="stage-row"]')).not.toBeNull();
});

test("被隐藏的大号读数写明「已隐藏」，不画成一条横线", async () => {
  const hidden = {
    ...pointCard,
    columns: pointCard.columns.slice(1, 2),
    rows: [{ headcount: { value: null, suppressed: true as const } }],
  };
  const { container } = render(<CrystalBoxCard payload={hidden} variant="tile" />);
  expect(stage(container)).toBe("kpi");
  const figure = container.querySelector('[data-stage="kpi"] [data-suppressed="true"]');
  expect(figure?.textContent).toBe("已隐藏");
  expect(figure?.getAttribute("title")).toBe("样本量低于隐私保护阈值，已隐藏");
});

test("数字按所在列收缩字号，一组数字取最宽的一个，大小一致", async () => {
  const fits = (rows: (typeof pointCard)["rows"]) => {
    const { container } = render(
      <CrystalBoxCard
        payload={{ ...pointCard, columns: pointCard.columns.slice(1), rows }}
        variant="tile"
      />,
    );
    const figures = Array.from(
      container.querySelectorAll<HTMLElement>('[data-stage="kpi"] [style*="--pa-figure-fit"]'),
    );
    // Container units resolve against the column only when the figure's parent is the container.
    for (const f of figures) expect(f.parentElement?.className).toContain("@container");
    const sizes = figures.map((f) =>
      Number.parseFloat(f.style.getPropertyValue("--pa-figure-fit")),
    );
    cleanup();
    return sizes;
  };
  const row = (headcount: number) => [{ ...pointCard.rows[0]!, headcount: { value: headcount } }];
  const [short, ...others] = fits(row(2246));
  const long = fits(row(1234567));
  expect(others.every((size) => size === short)).toBe(true);
  expect(new Set(long).size).toBe(1);
  expect(long[0]!).toBeLessThan(short!);
});

test("紧凑卡片、隐藏控件与只读结果都说明查询的排名范围和作者提示", () => {
  const description = "离职总数含其他离职";
  const payload = {
    ...pointCard,
    description,
    view_spec: {
      ...pointCard.view_spec,
      description,
      limit: 1,
      sort: [
        { column: "leave_rate", direction: "desc" as const },
        { column: "org_name", direction: "asc" as const },
      ],
    },
  };
  for (const props of [{ variant: "tile" as const }, { controls: false }, {}]) {
    const { container } = render(<CrystalBoxCard payload={payload} {...props} />);
    expect(container.textContent).toContain("离职率降序、组织升序 · 前 1 项");
    expect(container.textContent?.split(description)).toHaveLength(2);
    cleanup();
  }
});

test("收起控件时保留运行筛选、组织交集和实际参数，展开控件后各条件只显示一次", () => {
  const filters: ViewFilter[] = [
    { column: "hire_channel", op: "eq", value: "校招" },
    { column: "is_manager", op: "eq", value: false },
    { column: "job_family", op: "not_in", values: ["技术", "运营"] },
    { column: "tenure_years", op: "gte", value: 3 },
  ];
  const payload: CrystalBoxPayload = {
    ...calledWith(pointCard, {
      bound_args: {
        remote: { title: "包含远程", type: "boolean", value: false },
        level: { title: "职级", type: "string", value: "P5" },
      },
    }),
    department_labels: { d2: "平台组" },
    view_spec: {
      ...pointCard.view_spec,
      description: "默认包含所有招聘渠道",
      filters,
      metrics: [{ ...pointCard.view_spec.metrics[0]!, params: { remote: false } }],
      org_scope: [
        { kind: "scoped", organizations: ["Org A"] },
        { kind: "scoped", department_ids: ["d2"] },
      ],
    },
    run_facts: {
      ...pointCard.run_facts,
      view_filters: filters.map((filter, index) => ({
        filter,
        title: ["招聘渠道", "管理者", "岗位序列", "司龄"][index]!,
      })),
    },
  };
  const { host } = recorder({ dimensions, orgDirectory });
  const tile = (controls: boolean) => (
    <CrystalBoxCard
      payload={payload}
      variant="tile"
      controls={controls}
      host={controls ? host : undefined}
    />
  );
  const { container, rerender } = render(tile(false));
  const summary = labelled(container, "生效条件");
  expect(summary.textContent).toBe(
    "组织范围：Org A ∩ 平台组 · 招聘渠道：校招 · 管理者：否 · 岗位序列 排除 技术、运营 · 司龄≥3 · 包含远程：否 · 职级：P5",
  );
  expect(summary.querySelector("button")).toBeNull();
  expect(container.textContent).toContain("默认包含所有招聘渠道");
  rerender(tile(true));
  expect(container.querySelector('[aria-label="生效条件"]')).toBeNull();
  const controls = labelled(container, "查询控件");
  expect(controls.querySelectorAll("[data-filter-chip]")).toHaveLength(4);
  expect(controls.textContent).toContain("管理者：否");
  expect(controls.textContent).toContain("Org A ∩ 平台组");
  expect(container.textContent?.split("招聘渠道：校招")).toHaveLength(2);
  rerender(<CrystalBoxCard payload={payload} controls={false} />);
  expect(labelled(container, "生效条件").textContent).toContain("2026年11月");
  rerender(
    <CrystalBoxCard payload={{ ...pointCard, run_facts: payload.run_facts }} variant="tile" />,
  );
  expect(labelled(container, "生效条件").textContent).toContain("招聘渠道：校招");
  rerender(<CrystalBoxCard payload={pointCard} variant="tile" />);
  expect(labelled(container, "生效条件").textContent).toBe("职级：P5");
  rerender(<CrystalBoxCard payload={calledWith(pointCard, { bound_args: {} })} variant="tile" />);
  expect(container.querySelector('[aria-label="生效条件"]')).toBeNull();
});

test("长筛选可在卡片内展开和收起全文，换条件后重新收起", async () => {
  const { container, rerender } = render(<div />);
  const prototype = Object.getPrototypeOf(document.createElement("p"));
  Object.defineProperty(prototype, "scrollHeight", { configurable: true, value: 100 });
  try {
    const card = (last: string) => (
      <CrystalBoxCard
        variant="tile"
        payload={{
          ...pointCard,
          view_spec: {
            ...pointCard.view_spec,
            filters: [{ column: "org_name", op: "in", values: ["北区", "南区", last] }],
          },
        }}
      />
    );
    rerender(card("东区"));
    const summary = () => labelled(container, "生效条件");
    await click(button(summary(), "全文"));
    expect(summary().textContent).toContain("组织：北区、南区、东区");
    await click(button(summary(), "收起"));
    await click(button(summary(), "全文"));
    rerender(card("西区"));
    expect(button(summary(), "全文").getAttribute("aria-expanded")).toBe("false");
    expect(summary().textContent).toContain("组织：北区、南区、西区");
  } finally {
    delete prototype.scrollHeight;
  }
});
