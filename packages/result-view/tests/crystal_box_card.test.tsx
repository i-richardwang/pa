import { afterEach, expect, test } from "bun:test";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { compileCrystalChart } from "../src/compiler/crystal_chart.ts";
import { CrystalBoxCard, type CrystalDrillCell } from "../src/components/CrystalBoxCard.tsx";
import { act, cleanup, fireEvent, render, renderHtml } from "./_dom.ts";

afterEach(cleanup);

const base: CrystalBoxPayload = {
  run_id: "run-1",
  trust_badge: "certified",
  unit_id: "headcount_by_org",
  unit_version: "3",
  title: "在职人数（按组织）",
  clock: { kind: "range", from: "2026-09", to: "2026-10", grain: "month" },
  publication_version: "20261201T000000Z",
  effective_watermarks: { staff: "2026-11" },
  columns: [
    {
      key: "__clock_label",
      title: "观察时点",
      scalar: "string",
      role: "clock",
      suppressible: false,
    },
    { key: "org_name", title: "组织", scalar: "string", role: "dimension", suppressible: false },
    {
      key: "headcount",
      title: "在职人数",
      scalar: "number",
      role: "measure",
      quantity: "stock",
      suppressible: true,
    },
    {
      key: "leave_rate",
      title: "离职率",
      scalar: "number",
      role: "measure",
      quantity: "rate",
      suppressible: true,
    },
  ],
  rows: [
    {
      __clock_label: { value: "2026-09" },
      org_name: { value: "Org A" },
      headcount: { value: 1200 },
      leave_rate: { value: 0.042 },
    },
    {
      __clock_label: { value: "2026-10" },
      org_name: { value: "Org B" },
      headcount: { value: null, suppressed: true },
      leave_rate: { value: null, suppressed: true },
    },
  ],
  meta: {
    vintage: "20261201T000000Z",
    clock_points: ["2026-09", "2026-10"],
    effective_watermarks: { staff: "2026-11" },
    censored_counts: [
      { node_id: "guard", clock_label: "2026-09", count: 2, amount: 18, unit: "month" },
      { node_id: "guard", clock_label: "2026-10", count: 3, amount: 18, unit: "month" },
    ],
    suppressed_cell_count: 2,
  },
  narrative: {
    title: "在职人数（按组织）",
    trust_badge: "certified",
    effective_dates: { 观察时点: "2026-09 至 2026-10", "「员工月末快照」数据截至": "2026-11" },
    steps: ["读取「员工月末快照」", "按「组织」分组汇总：「在职人数」= 「员工」去重计数"],
  },
  hybrid_unit: {
    id: "headcount_by_org",
    title: "在职人数（按组织）",
    version: "3",
    status: "certified",
    space: "certified",
    params: [{ name: "level", type: "string", title: "职级", default: "P5" }],
    steps: [{ id: "base", op: "scan", source: "staff", time: "at(clock)" }],
    output: "base",
  },
  params: { level: "P5" },
  param_defs: [{ name: "level", type: "string", title: "职级", default: "P5" }],
  can_drilldown: true,
};

const derived: CrystalBoxPayload = {
  ...base,
  trust_badge: "derived",
  diff: {
    base: { id: "headcount_by_org", version: "3", title: "在职人数（按组织）" },
    changed: true,
    summary: "基于《在职人数（按组织） v3》派生 · 仅变更 1 处",
    changes: [
      {
        change: "added",
        category: "filter",
        node_id: "p5_only",
        description: "+ 新增限定条件：「职级」 等于 “P5”",
      },
    ],
    unchanged_steps: 2,
  },
};

const button = (container: HTMLElement, text: string) => {
  const found = Array.from(container.querySelectorAll("button")).find((b) =>
    b.textContent?.includes(text),
  );
  if (!found) throw new Error(`button ${text} not found`);
  return found;
};

test("信任徽标区分官方认证、派生与探索草稿", () => {
  const certified = renderHtml(<CrystalBoxCard payload={base} />);
  expect(certified).toContain('data-trust="certified"');
  expect(certified).toContain("官方认证");
  expect(certified).toContain("v3");
  expect(certified).toContain("2026-09 至 2026-10（按月）");
  expect(renderHtml(<CrystalBoxCard payload={derived} />)).toContain("基于官方派生");
  const draft = renderHtml(<CrystalBoxCard payload={{ ...base, trust_badge: "draft" }} />);
  expect(draft).toContain("探索草稿");
  expect(draft).not.toContain("v3");
});

test("派生结果展示与官方口径的差异，并可展开变更明细", async () => {
  const { container } = render(<CrystalBoxCard payload={derived} />);
  expect(container.textContent).toContain("基于《在职人数（按组织） v3》派生 · 仅变更 1 处");
  expect(container.textContent).not.toContain("新增限定条件");
  await act(() => {
    fireEvent.click(button(container, "查看变更（1）"));
  });
  expect(container.textContent).toContain("+ 新增限定条件：「职级」 等于 “P5”");
  expect(renderHtml(<CrystalBoxCard payload={base} />)).not.toContain("查看变更");
});

test("治理条展示数据水位、最小样本隐藏与未满观察窗排除数量", () => {
  const html = renderHtml(<CrystalBoxCard payload={base} />);
  expect(html).toContain("数据水位：员工月末快照 2026-11");
  expect(html).toContain("已按最小样本量隐藏 2 个单元格");
  expect(html).toContain("已排除 5 条未满观察窗样本");
  const quiet = renderHtml(
    <CrystalBoxCard
      payload={{ ...base, meta: { ...base.meta, censored_counts: [], suppressed_cell_count: 0 } }}
    />,
  );
  expect(quiet).not.toContain('data-governance="');
});

test("表格以中性破折号呈现被隐藏的单元格并格式化比率", () => {
  const { container } = render(<CrystalBoxCard payload={base} />);
  const suppressed = container.querySelectorAll('[data-suppressed="true"]');
  expect(suppressed.length).toBe(2);
  expect(suppressed[0]?.getAttribute("title")).toBe("样本量低于匿名保护阈值，已隐藏");
  expect(suppressed[0]?.textContent).toBe("—");
  expect(container.textContent).toContain("1,200");
  expect(container.textContent).toContain("4.2%");
});

test("单行纯指标结果以读数卡片呈现", () => {
  const html = renderHtml(
    <CrystalBoxCard
      payload={{
        ...base,
        clock: { kind: "point", at: "2026-10" },
        columns: [base.columns[2]!],
        rows: [{ headcount: { value: 42 } }],
      }}
    />,
  );
  expect(html).not.toContain("<table");
  expect(html).toContain("在职人数");
  expect(html).toContain("42");
  expect(html).toContain("观察时点 2026-10");
});

test("可下钻时点击指标单元格回传维度坐标与观察时点，被隐藏单元格不可点击", async () => {
  const cells: CrystalDrillCell[] = [];
  const { container } = render(
    <CrystalBoxCard payload={base} onDrilldown={(cell) => cells.push(cell)} />,
  );
  const drillable = container.querySelectorAll('button[title="查看构成记录"]');
  expect(drillable.length).toBe(2);
  await act(() => {
    fireEvent.click(drillable[0]!);
  });
  expect(cells).toEqual([{ coordinates: { org_name: "Org A" }, clockLabel: "2026-09" }]);
  cleanup();
  const locked = render(
    <CrystalBoxCard payload={{ ...base, can_drilldown: false }} onDrilldown={() => undefined} />,
  );
  expect(locked.container.querySelectorAll('button[title="查看构成记录"]').length).toBe(0);
});

test("透明口径步骤默认折叠，展开后可编辑参数与观察时点胶囊", async () => {
  const params: [string, unknown][] = [];
  const clocks: unknown[] = [];
  const { container } = render(
    <CrystalBoxCard
      payload={base}
      onEditParam={(name, value) => params.push([name, value])}
      onEditClock={(clock) => clocks.push(clock)}
    />,
  );
  const toggle = button(container, "透明口径步骤");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(container.textContent).not.toContain("读取「员工月末快照」");
  await act(() => {
    fireEvent.click(toggle);
  });
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelectorAll("ol li").length).toBe(2);
  expect(container.textContent).toContain("按「组织」分组汇总");

  await act(() => {
    fireEvent.click(button(container, "职级"));
  });
  const levelInput = container.querySelector('input[aria-label="职级"]') as HTMLInputElement;
  await act(() => {
    fireEvent.change(levelInput, { target: { value: "P6" } });
  });
  await act(() => {
    fireEvent.submit(levelInput.closest("form")!);
  });
  expect(params).toEqual([["level", "P6"]]);

  await act(() => {
    fireEvent.click(button(container, "2026-09 至 2026-10（按月）"));
  });
  const clockInput = container.querySelector('input[aria-label="观察时点"]') as HTMLInputElement;
  expect(clockInput.value).toBe("2026-10");
  await act(() => {
    fireEvent.change(clockInput, { target: { value: "2026-11" } });
  });
  await act(() => {
    fireEvent.submit(clockInput.closest("form")!);
  });
  expect(clocks).toEqual([{ kind: "point", at: "2026-11" }]);
});

test("未提供编辑回调时参数胶囊只读", async () => {
  const { container } = render(<CrystalBoxCard payload={base} />);
  await act(() => {
    fireEvent.click(button(container, "透明口径步骤"));
  });
  expect(button(container, "职级").hasAttribute("disabled")).toBe(true);
});

test("多观察时点结果自动编译为折线图，支持指标切换与图表/表格切换", async () => {
  const trend: CrystalBoxPayload = {
    ...base,
    clock: { kind: "range", from: "2026-09", to: "2026-11", grain: "month" },
    meta: { ...base.meta, clock_points: ["2026-09", "2026-10", "2026-11"] },
    rows: [
      {
        __clock_label: { value: "2026-09" },
        org_name: { value: "Org A" },
        headcount: { value: 1200 },
        leave_rate: { value: 0.04 },
      },
      {
        __clock_label: { value: "2026-10" },
        org_name: { value: "Org A" },
        headcount: { value: 1230 },
        leave_rate: { value: 0.042 },
      },
      {
        __clock_label: { value: "2026-11" },
        org_name: { value: "Org A" },
        headcount: { value: 1260 },
        leave_rate: { value: 0.039 },
      },
      {
        __clock_label: { value: "2026-09" },
        org_name: { value: "Org B" },
        headcount: { value: 500 },
        leave_rate: { value: 0.05 },
      },
      {
        __clock_label: { value: "2026-10" },
        org_name: { value: "Org B" },
        headcount: { value: null, suppressed: true },
        leave_rate: { value: null, suppressed: true },
      },
      {
        __clock_label: { value: "2026-11" },
        org_name: { value: "Org B" },
        headcount: { value: 520 },
        leave_rate: { value: 0.048 },
      },
    ],
  };
  const compiled = compileCrystalChart(trend);
  expect(compiled?.chart.form).toBe("line");
  expect(compiled?.chart.model.categories).toEqual(["2026-09", "2026-10", "2026-11"]);
  expect(compiled?.chart.model.legend.map((l) => l.name)).toEqual(["Org A", "Org B"]);
  // Suppressed cell becomes null in chart series rather than leaking a number.
  expect(compiled?.chart.model.legend[1]?.values).toEqual([500, null, 520]);
  expect(compiled?.measureOptions.map((m) => m.key)).toEqual(["headcount", "leave_rate"]);

  const { container } = render(<CrystalBoxCard payload={trend} />);
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "line",
  );
  await act(() => {
    fireEvent.click(button(container, "离职率"));
  });
  expect(button(container, "离职率").getAttribute("aria-pressed")).toBe("true");
  await act(() => {
    fireEvent.click(button(container, "表格"));
  });
  expect(container.querySelector("table")).not.toBeNull();
});

test("单时点分类对比自动编译为排名条形图，支持周度区间胶囊与查看计算配方", async () => {
  const categorical: CrystalBoxPayload = {
    ...base,
    clock: { kind: "point", at: "2026-11" },
    columns: [base.columns[1]!, base.columns[2]!],
    rows: [
      { org_name: { value: "Org A" }, headcount: { value: 1200 } },
      { org_name: { value: "Org B" }, headcount: { value: 800 } },
      { org_name: { value: "Org C" }, headcount: { value: null, suppressed: true } },
    ],
    meta: { ...base.meta, clock_points: ["2026-11"], suppressed_cell_count: 1 },
  };
  const compiled = compileCrystalChart(categorical);
  expect(compiled?.chart.form).toBe("bar");
  expect(compiled?.chart.layout).toBe("rank");

  const clocks: unknown[] = [];
  const { container } = render(
    <CrystalBoxCard payload={categorical} onEditClock={(c) => clocks.push(c)} />,
  );
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "bar",
  );
  await act(() => {
    fireEvent.click(button(container, "透明口径步骤"));
  });
  await act(() => {
    fireEvent.click(button(container, "查看计算配方"));
  });
  expect(container.querySelector("pre")?.textContent).toContain("headcount_by_org");

  await act(() => {
    fireEvent.click(button(container, "观察时点 2026-11"));
  });
  const input = container.querySelector('input[aria-label="观察时点"]') as HTMLInputElement;
  await act(() => {
    fireEvent.change(input, { target: { value: "2026-10-04..2026-10-25" } });
  });
  await act(() => {
    fireEvent.submit(input.closest("form")!);
  });
  expect(clocks).toEqual([{ kind: "range", from: "2026-10-04", to: "2026-10-25", grain: "week" }]);
});
