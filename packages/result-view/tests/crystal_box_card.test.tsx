import { readoutModel } from "../src/compiler/readout.ts";
import { afterEach, expect, test } from "bun:test";
import type {
  CrystalAgentHandoff,
  QueryComparison,
  BaselineComparison,
  ClockSpec,
  CrystalBoxPayload,
} from "@pa/kernel/protocol";
import { compileCrystalChart } from "../src/compiler/crystal_chart.ts";
import { CrystalBoxCard, type CrystalDrillCell } from "../src/components/CrystalBoxCard.tsx";
import { act, cleanup, fireEvent, render, renderHtml } from "./_dom.ts";

afterEach(cleanup);

const base: CrystalBoxPayload = {
  run_id: "run-1",
  view_spec: {
    id: "view_00000000",
    title: "在职人数（按组织）",
    space: "official",
    metrics: [{ unit_id: "headcount_by_org", version: "3" }],
  },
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
    caliber: { metrics: [], scope: [], filters: [], time_and_org: "", notices: [], watermarks: [] },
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
  expect(draft).not.toContain(">v3<");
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

test("表格以锁形标记呈现被隐藏的单元格并格式化比率", () => {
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

test("口径说明默认折叠，展开后可编辑参数与观察时点胶囊", async () => {
  const params: [string, unknown][] = [];
  const clocks: unknown[] = [];
  const { container } = render(
    <CrystalBoxCard
      payload={base}
      onEditParam={(name, value) => params.push([name, value])}
      onEditClock={(clock) => clocks.push(clock)}
    />,
  );
  const toggle = button(container, "口径说明");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(container.textContent).not.toContain("读取「员工月末快照」");
  await act(() => {
    fireEvent.click(toggle);
  });
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(container.textContent).not.toContain("治理提醒");
  expect(container.textContent).not.toContain("当前筛选");
  const expert = button(container, "专家血缘与计算配方");
  expect(expert.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector("ol")).toBeNull();
  await act(() => {
    fireEvent.click(expert);
  });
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

test("读者口径按需逐级展开指标引用与治理信息", async () => {
  const child = {
    unit_id: "leaves",
    version: "2",
    title: "离职人数",
    status: "certified" as const,
    summary: "按员工去重",
  };
  const payload = {
    ...base,
    narrative: {
      ...base.narrative,
      caliber: {
        ...base.narrative.caliber,
        metrics: [
          {
            key: "rate",
            title: "累计离职率",
            formula: "离职人数 ÷ 月均人数",
            org_context: "离职时组织",
            refs: [
              {
                ...child,
                title: "累计离职人数",
                unit_id: "ytd",
                version: "3",
                summary: "从年初累计",
                children: [child],
              },
            ],
          },
        ],
        exploration_stages: [{ stage: "确定队列", detail: "筛选已成熟样本" }],
        scope: ["月末在职"],
        filters: ["地区为东区"],
        time_and_org: "按月末组织归属",
        notices: ["小样本已隐藏"],
        diff_highlight: "仅统计全职员工",
      },
    },
  };
  const { container } = render(<CrystalBoxCard payload={payload} />);
  const click = async (name: string) => {
    await act(() => {
      fireEvent.click(button(container, name));
    });
  };
  expect(container.textContent).not.toContain("指标公式");
  await click("口径说明");
  for (const text of [
    "指标公式",
    "累计离职率",
    "离职人数 ÷ 月均人数",
    "离职时组织",
    "探索过程",
    "确定队列",
    "筛选已成熟样本",
    "统计范围",
    "月末在职",
    "当前筛选",
    "地区为东区",
    "时间与归属",
    "按月末组织归属",
    "治理提醒",
    "小样本已隐藏",
    "仅统计全职员工",
  ])
    expect(container.textContent).toContain(text);
  const parent = button(container, "累计离职人数");
  expect(parent.getAttribute("aria-expanded")).toBe("false");
  expect(container.textContent).not.toContain("从年初累计");
  await click("累计离职人数");
  expect(parent.getAttribute("aria-expanded")).toBe("true");
  const panel = document.getElementById(parent.getAttribute("aria-controls")!)!;
  expect(panel.textContent).toContain("v3从年初累计");
  expect(panel.textContent).not.toContain("按员工去重");
  await act(() => {
    fireEvent.click(button(panel, "离职人数"));
  });
  expect(panel.textContent).toContain("v2按员工去重");
  await click("累计离职人数");
  expect(container.textContent).not.toContain("按员工去重");
});

test("未提供编辑回调时参数胶囊只读", async () => {
  const { container } = render(<CrystalBoxCard payload={base} />);
  await act(() => {
    fireEvent.click(button(container, "口径说明"));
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
    fireEvent.click(button(container, "口径说明"));
  });
  await act(() => {
    fireEvent.click(button(container, "专家血缘与计算配方"));
  });
  expect(container.querySelector("pre")).toBeNull();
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

const pointCard: CrystalBoxPayload = {
  ...base,
  clock: { kind: "point", at: "2026-11" },
  columns: [base.columns[1]!, base.columns[2]!, base.columns[3]!],
  rows: [
    { org_name: { value: "Org A" }, headcount: { value: 1200 }, leave_rate: { value: 0.042 } },
    { org_name: { value: "Org B" }, headcount: { value: 800 }, leave_rate: { value: 0.05 } },
  ],
  meta: { ...base.meta, clock_points: ["2026-11"], suppressed_cell_count: 0, censored_counts: [] },
};

const comparison: BaselineComparison = {
  derived_run_id: "run-1",
  baseline_run_id: "run-base",
  parent: { id: "headcount_by_org", version: "3", title: "在职人数（按组织）" },
  baseline: { ...pointCard, run_id: "run-base", trust_badge: "certified" },
  comparison: {
    kind: "baseline",
    comparable: true,
    current_label: "当前派生",
    reference_label: "官方 v3《在职人数（按组织）》",
    formula: "current - reference",
    reference_run_id: "run-base",
    reference_clock: pointCard.clock,
    reference_row_count: 2,
    deltas: [
      {
        key_values: { org_name: "Org A" },
        measure_key: "headcount",
        measure_title: "在职人数",
        quantity: "stock",
        reference_value: 1500,
        current_value: 1200,
        diff: -300,
        pct_change: -0.2,
      },
      {
        key_values: { org_name: "Org A" },
        measure_key: "leave_rate",
        measure_title: "离职率",
        quantity: "rate",
        reference_value: 0.06,
        current_value: 0.042,
        diff: -0.018,
        pct_change: -0.3,
      },
    ],
    suppressed_delta_count: 2,
  },
};

test("胶囊栏无需展开口径抽屉即可编辑，Esc 取消、空值与非法时点给出提示且不提交", async () => {
  const clocks: unknown[] = [];
  const params: [string, unknown][] = [];
  const { container } = render(
    <CrystalBoxCard
      payload={pointCard}
      onEditClock={(clock) => clocks.push(clock)}
      onEditParam={(name, value) => params.push([name, value])}
    />,
  );
  expect(container.querySelector('[data-capsules="live"]')).not.toBeNull();
  expect(button(container, "口径说明").getAttribute("aria-expanded")).toBe("false");

  await act(() => {
    fireEvent.click(button(container, "职级"));
  });
  const level = container.querySelector('input[aria-label="职级"]') as HTMLInputElement;
  await act(() => {
    fireEvent.change(level, { target: { value: "   " } });
  });
  await act(() => {
    fireEvent.submit(level.closest("form")!);
  });
  expect(params).toEqual([]);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("请输入职级");
  await act(() => {
    fireEvent.keyDown(level, { key: "Escape" });
  });
  expect(container.querySelector('input[aria-label="职级"]')).toBeNull();

  await act(() => {
    fireEvent.click(button(container, "观察时点 2026-11"));
  });
  const clock = container.querySelector('input[aria-label="观察时点"]') as HTMLInputElement;
  expect(clock.value).toBe("2026-11");
  expect(clock.getAttribute("placeholder")).toContain("2026-06..2026-11");
  await act(() => {
    fireEvent.change(clock, { target: { value: "2026-13" } });
  });
  await act(() => {
    fireEvent.submit(clock.closest("form")!);
  });
  expect(clocks).toEqual([]);
  expect(clock.getAttribute("aria-invalid")).toBe("true");
  await act(() => {
    fireEvent.change(clock, { target: { value: " 2026-06..2026-10 " } });
  });
  await act(() => {
    fireEvent.submit(clock.closest("form")!);
  });
  expect(clocks).toEqual([{ kind: "range", from: "2026-06", to: "2026-10", grain: "month" }]);
});

test("单点卡片一键展开近 6/12 月趋势，区间卡片一键切回单点", async () => {
  const clocks: ClockSpec[] = [];
  const point = render(<CrystalBoxCard payload={pointCard} onEditClock={(c) => clocks.push(c)} />);
  expect(point.container.textContent).not.toContain("切回单点");
  await act(() => {
    fireEvent.click(button(point.container, "近 6 月趋势"));
  });
  await act(() => {
    fireEvent.click(button(point.container, "近 12 月趋势"));
  });
  expect(clocks).toEqual([
    { kind: "range", from: "2026-06", to: "2026-11", grain: "month" },
    { kind: "range", from: "2025-12", to: "2026-11", grain: "month" },
  ]);
  cleanup();

  const latest = render(
    <CrystalBoxCard
      payload={{ ...pointCard, clock: { kind: "latest" } }}
      onEditClock={(c) => clocks.push(c)}
    />,
  );
  await act(() => {
    fireEvent.click(button(latest.container, "近 6 月趋势"));
  });
  expect(clocks.at(-1)).toEqual({ kind: "range", from: "2026-06", to: "2026-11", grain: "month" });
  cleanup();

  const range = render(<CrystalBoxCard payload={base} onEditClock={(c) => clocks.push(c)} />);
  expect(range.container.textContent).not.toContain("近 6 月趋势");
  await act(() => {
    fireEvent.click(button(range.container, "切回单点"));
  });
  expect(clocks.at(-1)).toEqual({ kind: "point", at: "2026-10" });
  cleanup();

  const readOnly = renderHtml(<CrystalBoxCard payload={pointCard} />);
  expect(readOnly).not.toContain("近 6 月趋势");
});

test("派生卡片可对比官方基线：加载、差值面板（比率用百分点）与遮蔽说明", async () => {
  let toggles = 0;
  const derivedPoint: CrystalBoxPayload = {
    ...pointCard,
    trust_badge: "derived",
    diff: derived.diff,
  };
  const closed = render(
    <CrystalBoxCard payload={derivedPoint} onCompareBaseline={() => (toggles += 1)} />,
  );
  const toggle = button(closed.container, "对比官方基线");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await act(() => {
    fireEvent.click(toggle);
  });
  expect(toggles).toBe(1);
  cleanup();

  const loading = render(
    <CrystalBoxCard payload={derivedPoint} baselineLoading onCompareBaseline={() => undefined} />,
  );
  expect(loading.container.textContent).toContain("正在运行官方基线…");
  expect(button(loading.container, "收起官方基线").getAttribute("aria-expanded")).toBe("true");
  cleanup();

  const failed = renderHtml(
    <CrystalBoxCard
      payload={derivedPoint}
      baselineError="官方基线不可用"
      onCompareBaseline={() => undefined}
    />,
  );
  expect(failed).toContain("官方基线不可用");

  const { container } = render(
    <CrystalBoxCard
      payload={derivedPoint}
      baseline={comparison}
      onCompareBaseline={() => undefined}
    />,
  );
  const panel = container.querySelector('[data-baseline="panel"]');
  expect(panel?.textContent).toContain("官方 v3《在职人数（按组织）》");
  const headcount = panel?.querySelector('[data-delta="headcount"]')?.textContent ?? "";
  expect(headcount).toContain("Org A");
  expect(headcount).toContain("1,500");
  expect(headcount).toContain("−300");
  expect(headcount).toContain("−20%");
  const rate = panel?.querySelector('[data-delta="leave_rate"]')?.textContent ?? "";
  expect(rate).toContain("6%");
  expect(rate).toContain("4.2%");
  expect(rate).toContain("−1.8 pp");
  expect(panel?.querySelector('[data-baseline="suppressed"]')?.textContent).toContain(
    "另有 2 个单元格因最小样本量保护未计算差值",
  );
  const unavailable = renderHtml(
    <CrystalBoxCard
      payload={derivedPoint}
      baseline={{
        ...comparison,
        comparison: {
          ...comparison.comparison,
          comparable: false,
          deltas: [],
          note: "两侧指标量纲不同",
        },
      }}
      onCompareBaseline={() => undefined}
    />,
  );
  expect(unavailable).toContain("两侧指标量纲不同");
  expect(unavailable).not.toContain("分组维度不同");
  // The certified card itself never offers a baseline comparison.
  expect(
    renderHtml(<CrystalBoxCard payload={pointCard} onCompareBaseline={() => undefined} />),
  ).not.toContain("对比官方基线");
});

test("让 AI 助手调整回传紧凑结构句柄，导出 CSV 触发回调", async () => {
  const handoffs: CrystalAgentHandoff[] = [];
  let exports = 0;
  const { container } = render(
    <CrystalBoxCard
      payload={pointCard}
      onAskAgent={(context) => handoffs.push(context)}
      onExportCsv={() => (exports += 1)}
    />,
  );
  await act(() => {
    fireEvent.click(button(container, "让 AI 助手调整"));
  });
  await act(() => {
    fireEvent.click(button(container, "导出 CSV"));
  });
  expect(handoffs).toEqual([
    {
      run_id: "run-1",
      title: "在职人数（按组织）",
      trust_badge: "certified",
      unit_id: "headcount_by_org",
      unit_version: "3",
      clock: { kind: "point", at: "2026-11" },
      params: { level: "P5" },
    },
  ]);
  expect(exports).toBe(1);
});

test("重算中保留原图表并禁用操作，操作失败以可关闭提示呈现而不清空卡片", async () => {
  let dismissed = 0;
  const { container } = render(
    <CrystalBoxCard
      payload={pointCard}
      busy
      actionError="当前账号无权查看该组织"
      onDismissActionError={() => (dismissed += 1)}
      onEditClock={() => undefined}
      onEditParam={() => undefined}
      onExportCsv={() => undefined}
      onAskAgent={() => undefined}
    />,
  );
  expect(container.querySelector("article")?.getAttribute("aria-busy")).toBe("true");
  expect(container.querySelector('[data-stage="chart"]')).not.toBeNull();
  expect(container.textContent).toContain("正在重算…");
  for (const text of ["近 6 月趋势", "职级", "导出 CSV", "让 AI 助手调整"])
    expect(button(container, text).hasAttribute("disabled")).toBe(true);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "当前账号无权查看该组织",
  );
  await act(() => {
    fireEvent.click(container.querySelector('button[aria-label="关闭提示"]')!);
  });
  expect(dismissed).toBe(1);
  cleanup();
  const notice = renderHtml(<CrystalBoxCard payload={pointCard} actionNotice="已复制调整上下文" />);
  expect(notice).toContain("已复制调整上下文");
});

test("tile 变体去除重复标题框与常规数据版本噪音，仅按需展开筛选控件并保留异常治理提示", () => {
  const tileHtml = renderHtml(
    <CrystalBoxCard
      payload={pointCard}
      variant="tile"
      onEditClock={() => undefined}
      onEditParam={() => undefined}
    />,
  );
  expect(tileHtml).toContain('data-trust="certified"');
  expect(tileHtml).not.toContain("<h2");
  expect(tileHtml).not.toContain("数据发布");
  expect(tileHtml).not.toContain("近 6 月趋势");
  expect(tileHtml).toContain("口径说明");

  const withControlsHtml = renderHtml(
    <CrystalBoxCard
      payload={pointCard}
      variant="tile"
      showControls
      onEditClock={() => undefined}
      onEditParam={() => undefined}
    />,
  );
  expect(withControlsHtml).toContain("近 6 月趋势");

  const suppressedHtml = renderHtml(
    <CrystalBoxCard
      payload={{
        ...pointCard,
        meta: { ...pointCard.meta, suppressed_cell_count: 3 },
      }}
      variant="tile"
    />,
  );
  expect(suppressedHtml).toContain("已按最小样本量隐藏 3 个单元格");
});

test("查询卡片展示六类对比、分期与整体差值、保护和不可比说明", () => {
  const delta = {
    measure_key: "leave_rate",
    measure_title: "离职率",
    quantity: "rate" as const,
    reference_value: 0.06,
    current_value: 0.042,
    diff: -0.018,
    pct_change: -0.3,
    key_values: {},
  };
  const comparison: QueryComparison = {
    kind: "baseline",
    current_label: "本期",
    reference_label: "上期",
    formula: "current - reference",
    reference_clock: { kind: "latest" },
    reference_run_id: "ref",
    reference_row_count: 2,
    comparable: true,
    suppressed_delta_count: 1,
    overall_delta: [delta],
    deltas: [
      {
        ...delta,
        key_values: { org_name: "Org A" },
        clock_label: "2026-10",
        reference_clock_label: "2025-10",
        reference_measure_title: "主动离职率",
        reference_measure_key: "active_rate",
      },
    ],
  };
  for (const kind of ["baseline", "latest", "yoy", "mom", "run", "peer"] as const) {
    const { container } = render(
      <CrystalBoxCard
        payload={{ ...derived, comparison: { ...comparison, kind } }}
        onCompareBaseline={() => undefined}
      />,
    );
    const panel = container.querySelector(`[data-comparison="${kind}"]`);
    for (const label of [
      "本期",
      "上期",
      "整体",
      "2026-10",
      "2025-10",
      "主动离职率",
      "−1.8 pp",
      "−30%",
      "4.2%",
      "最小样本量",
    ])
      expect(panel?.textContent).toContain(label);
    expect(container.textContent?.includes("对比官方基线")).toBe(kind !== "baseline");
    cleanup();
  }
  const unavailable = {
    ...comparison,
    comparable: false,
    note: "请核对分组",
    deltas: [],
    overall_delta: undefined,
  };
  expect(renderHtml(<CrystalBoxCard payload={{ ...base, comparison: unavailable }} />)).toContain(
    "请核对分组",
  );
});

const sortedCard: CrystalBoxPayload = {
  ...base,
  clock: { kind: "point", at: "2026-10" },
  meta: { ...base.meta, clock_points: ["2026-10"] },
  columns: [{ ...base.columns[1]!, ordered_values: ["B", "C", "A"] }, ...base.columns.slice(2)],
  rows: ["C", "A", "B"].map((value, i) => ({
    org_name: { value },
    headcount: { value: [2, 1, 3][i]! },
    leave_rate: { value: 0.5 - i / 10 },
  })),
  view_spec: {
    id: "rank",
    title: "排行",
    space: "personal",
    metrics: [{ unit_id: base.unit_id }],
    sort: [{ column: "leave_rate", direction: "desc" }],
  },
  overall_row: { headcount: { value: 6 } },
};

test("按次指标排序的表格在取消列头排序后恢复内核行序", async () => {
  const { container } = render(<CrystalBoxCard payload={sortedCard} />);
  await act(() => {
    fireEvent.click(button(container, "表格"));
  });
  const labels = () =>
    Array.from(container.querySelectorAll("tbody tr td:first-child"), (c) => c.textContent);
  const click = () =>
    act(() => {
      fireEvent.click(container.querySelectorAll("thead button")[1]!);
    });
  expect(labels()).toEqual(["C", "A", "B"]);
  await click();
  expect(labels()).toEqual(["B", "C", "A"]);
  await click();
  expect(labels()).toEqual(["A", "C", "B"]);
  await click();
  expect(labels()).toEqual(["C", "A", "B"]);
});

test("升序排名图和表格保持一致，限一行时仍显示整体基准", async () => {
  const payload: CrystalBoxPayload = {
    ...sortedCard,
    columns: sortedCard.columns.slice(0, 2),
    rows: [1, 0, 2].map((i) => sortedCard.rows[i]!),
    view_spec: { ...sortedCard.view_spec!, sort: [{ column: "headcount", direction: "asc" }] },
  };
  const { container, rerender } = render(<CrystalBoxCard payload={payload} />);
  const labels = () =>
    Array.from(container.querySelectorAll("tbody tr"), (r) => r.textContent?.match(/[ABC]/)?.[0]);
  expect(labels()).toEqual(["A", "C", "B"]);
  await act(() => {
    fireEvent.click(button(container, "表格"));
  });
  expect(labels()).toEqual(["A", "C", "B"]);
  const single = { ...payload, rows: payload.rows.slice(0, 1) };
  rerender(<CrystalBoxCard payload={single} />);
  expect(container.querySelector("tfoot")).toBeNull();
  rerender(
    <CrystalBoxCard payload={{ ...single, view_spec: { ...payload.view_spec!, limit: 1 } }} />,
  );
  expect(container.querySelector("tfoot")?.textContent).toBe("整体6");
});

test("律 7 · 表格按维度和主度量降序展示内核行序，单行仍保留榜首与整体", async () => {
  for (const [column, indices] of [
    ["org_name", [0, 2, 1]],
    ["headcount", [2, 0, 1]],
  ] as const) {
    const rows = indices.map((i) => sortedCard.rows[i]!);
    const view_spec = { ...sortedCard.view_spec!, sort: [{ column, direction: "desc" as const }] };
    const payload = { ...sortedCard, rows, view_spec };
    const { container, rerender, unmount } = render(<CrystalBoxCard payload={payload} />);
    await act(() => {
      fireEvent.click(button(container, "表格"));
    });
    const labels = () =>
      Array.from(container.querySelectorAll("tbody tr td:first-child"), (c) => c.textContent);
    expect(labels()).toEqual(rows.map((r) => String(r.org_name!.value)));
    rerender(
      <CrystalBoxCard
        payload={{ ...payload, rows: rows.slice(0, 1), view_spec: { ...view_spec, limit: 1 } }}
      />,
    );
    expect(labels()).toEqual([String(rows[0]!.org_name!.value)]);
    expect(container.querySelector("tfoot")?.textContent).toContain("整体");
    unmount();
  }
});

test("有负值的排行以零为中心，整体基准与遮蔽保护按行标识", () => {
  const payload = {
    ...pointCard,
    columns: [pointCard.columns[0]!, pointCard.columns[2]!],
    overall_row: { leave_rate: { value: 0.1 } },
    rows: [0.2, -0.1, null].map((value, i) => ({
      org_name: { value: String(i) },
      leave_rate: { value, ...(i === 2 && { suppressed: true as const }) },
    })),
  };
  const { container } = render(<CrystalBoxCard payload={payload} variant="tile" />);
  expect(container.querySelector('[data-bar="negative"]')?.getAttribute("style")).toContain(
    "left: 25%",
  );
  expect(container.querySelector('[data-bar="positive"]')?.getAttribute("style")).toContain(
    "left: 50%",
  );
  expect(container.querySelectorAll('[data-axis="zero"]').length).toBe(3);
  expect(container.querySelectorAll('[title="整体基准"]').length).toBe(3);
  expect(container.querySelector("[data-suppressed]")?.textContent).toBe("已隐藏");
});

test("同比趋势按时点对齐参考虚线，读数展示当期、对照与差值", () => {
  const payload: CrystalBoxPayload = {
    ...base,
    columns: [base.columns[0]!, base.columns[2]!],
    rows: base.meta.clock_points.map((value) => ({
      __clock_label: { value },
      headcount: { value: 1200 },
    })),
    comparison: {
      ...comparison.comparison,
      kind: "yoy",
      deltas: base.meta.clock_points
        .map((clock_label, i) => ({
          ...comparison.comparison.deltas[0]!,
          clock_label,
          key_values: {},
          reference_value: 1500 + i,
          diff: -300 - i,
        }))
        .reverse(),
    },
  };
  const chart = compileCrystalChart(payload)!.chart;
  const [main, ref] = chart.option.series as {
    z: number;
    lineStyle: { type: string };
    data: number[];
  }[];
  expect(ref!.lineStyle.type).toBe("dashed");
  expect(ref!.z).toBeLessThan(main!.z);
  expect(ref!.data).toEqual([1500, 1501]);
  expect(readoutModel(chart, 1).rows).toMatchObject([
    { value: "1,200", prior: "1,501", delta: "−301" },
  ]);
  expect(renderHtml(<CrystalBoxCard payload={payload} />)).toContain("data-censored");
});

test("分类对比先画分组柱，可切换差值，明细对比表位于图下", async () => {
  const payload = { ...pointCard, comparison: comparison.comparison };
  const chart = compileCrystalChart(payload)!.chart;
  expect((chart.option.series as { type: string }[]).map((s) => s.type)).toEqual(["bar", "bar"]);
  const { container } = render(<CrystalBoxCard payload={payload} />);
  expect(container.innerHTML.indexOf('data-stage="chart"')).toBeLessThan(
    container.innerHTML.indexOf("data-comparison"),
  );
  await act(() => {
    fireEvent.click(button(container, "显示差值"));
  });
  expect(container.querySelector('[data-bar="negative"]')).not.toBeNull();
  expect(container.textContent).toContain("−300");
});

test("默认展示方式优先于自动选择，单时点或筛定的单维结果进入 KPI 并内联对照", () => {
  const payload = {
    ...pointCard,
    rows: pointCard.rows.slice(0, 1),
    comparison: comparison.comparison,
  };
  const html = renderHtml(<CrystalBoxCard payload={payload} />);
  expect(html).toContain('data-stage="kpi"');
  expect(html).toContain("−1.8 pp");
  expect(html).toContain("−20%");
  expect(html.indexOf("−1.8 pp")).toBeLessThan(html.indexOf("data-comparison"));
  expect(
    renderHtml(
      <CrystalBoxCard
        payload={{
          ...base,
          columns: [base.columns[0]!, base.columns[2]!],
          rows: base.rows.slice(0, 1),
        }}
      />,
    ),
  ).toContain('data-stage="kpi"');
  for (const default_view of ["auto", "chart", "table", "kpi"] as const) {
    const view = {
      ...sortedCard,
      view_spec: { ...sortedCard.view_spec!, presentation: { default_view } },
    };
    const output = renderHtml(<CrystalBoxCard payload={view} />);
    expect(output).toContain(
      default_view === "table"
        ? "复制表格"
        : default_view === "kpi"
          ? 'data-stage="kpi"'
          : 'data-stage="chart"',
    );
  }
});

test("时点在首列时整体标记放在维度列，升降序均将空值与遮蔽值置底", async () => {
  const payload: CrystalBoxPayload = {
    ...pointCard,
    columns: base.columns,
    view_spec: { ...sortedCard.view_spec!, presentation: { default_view: "table" } },
    overall_row: { headcount: { value: 3 } },
    rows: [null, 2, 999, 1].map((value, i) => ({
      org_name: { value: String(i) },
      headcount: { value, ...(i === 2 && { suppressed: true as const }) },
    })),
  };
  const { container } = render(<CrystalBoxCard payload={payload} />);
  const labels = () =>
    Array.from(container.querySelectorAll("tbody tr td:nth-child(2)"), (td) => td.textContent);
  for (const expected of [
    ["1", "3", "0", "2"],
    ["3", "1", "0", "2"],
  ]) {
    await act(() => {
      fireEvent.click(button(container, "在职人数"));
    });
    expect(labels()).toEqual(expected);
  }
  expect(container.querySelector("tfoot td:nth-child(2)")?.textContent).toBe("整体");
  expect(container.innerHTML).not.toContain("999");
});

test("矩阵热力颜色编码正负值，零、缺失和受保护单元格各自可辨", () => {
  const payload: CrystalBoxPayload = {
    ...pointCard,
    columns: [
      pointCard.columns[0]!,
      { ...pointCard.columns[0]!, key: "dim" },
      pointCard.columns[1]!,
    ],
    rows: [-2, 1, 0, null, null].map((value, i) => ({
      org_name: { value: "A" },
      dim: { value: String(i) },
      headcount: { value, ...(i === 4 && { suppressed: true as const }) },
    })),
  };
  const html = renderHtml(<CrystalBoxCard payload={payload} />);
  expect(html).toContain("var(--chart-positive)");
  expect(html).toContain("var(--chart-negative)");
  expect(html).toContain('data-suppressed="true"');
  expect(html).toContain(">0</span>");
});

test("宿主时钟替代快捷趋势，大表按可见文本筛选且隐藏值无法命中", async () => {
  const payload: CrystalBoxPayload = {
    ...pointCard,
    view_spec: { ...sortedCard.view_spec!, presentation: { default_view: "table" } },
    rows: Array.from({ length: 16 }, (_, i) => ({
      org_name: { value: `分组 ${i}` },
      headcount: i ? { value: i } : { value: 987654, suppressed: true },
    })),
  };
  const { container } = render(
    <CrystalBoxCard
      payload={payload}
      clockControl={<button type="button">宿主时间</button>}
      onEditClock={() => {}}
    />,
  );
  expect(container.textContent).toContain("宿主时间");
  expect(container.textContent).not.toContain("月趋势");
  const search = container.querySelector('input[type="search"]')!;
  for (const [value, count] of [
    ["分组 15", 1],
    ["987,654", 0],
    ["已隐藏", 1],
    ["", 16],
  ] as const) {
    await act(() => {
      fireEvent.change(search, { target: { value } });
    });
    expect(container.querySelectorAll("tbody tr")).toHaveLength(count);
  }
});
