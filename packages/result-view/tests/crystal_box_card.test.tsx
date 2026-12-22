import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, renderHtml } from "./_dom.ts";
import type {
  BaselineComparison,
  CrystalAgentHandoff,
  CrystalBoxPayload,
  CrystalDimensionOption,
  KernelOrgDirectoryView,
  QueryComparison,
} from "@pa/kernel/protocol";
import type { CardHost, CrystalDrillCell, ViewEditPatch } from "../src/card_host.ts";
import { compileCrystalChart } from "../src/compiler/crystal_chart.ts";
import { CrystalBoxCard } from "../src/components/CrystalBoxCard.tsx";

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

/** The same card over a metric that declares a dimensions parameter, so its grouping can change. */
const regroupable: CrystalBoxPayload = {
  ...pointCard,
  param_defs: [
    ...pointCard.param_defs,
    { name: "by", type: "dimensions", title: "分组维度", default: ["org_name"] },
  ],
};

const asTable = (payload: CrystalBoxPayload): CrystalBoxPayload => ({
  ...payload,
  view_spec: { ...payload.view_spec, presentation: { default_view: "table" } },
});

const dimensions: CrystalDimensionOption[] = [
  { key: "org_name", title: "组织", scalar: "string", groupable: true },
  { key: "dept_name", title: "部门", scalar: "string", groupable: true },
  {
    key: "job_family",
    title: "岗位序列",
    scalar: "string",
    groupable: true,
    ordered_values: ["技术", "产品", "运营"],
  },
  { key: "is_manager", title: "是否管理者", scalar: "boolean", groupable: true },
  { key: "tenure_years", title: "司龄", scalar: "number", groupable: false },
  { key: "hire_date", title: "入职日期", scalar: "date", groupable: false },
];

const orgDirectory: KernelOrgDirectoryView = {
  organizations: ["Org A", "Org B"],
  departments: [
    {
      department_id: "d1",
      department_name: "研发部",
      department_id_path: "d1",
      organization: "Org A",
      parent_id: null,
    },
    {
      department_id: "d2",
      department_name: "平台组",
      department_id_path: "d1/d2",
      organization: "Org A",
      parent_id: "d1",
    },
  ],
};

const button = (scope: ParentNode, text: string) => {
  const found = Array.from(scope.querySelectorAll("button")).find((b) =>
    b.textContent?.includes(text),
  );
  if (!found) throw new Error(`button ${text} not found`);
  return found;
};

/** A control pill, found by the name it shows before its value. */
const pill = (scope: ParentNode, label: string) => {
  const found = Array.from(scope.querySelectorAll('[aria-label="查询控件"] button')).find(
    (b) => b.querySelector("span")?.textContent === label,
  );
  if (!found) throw new Error(`pill ${label} not found`);
  return found as HTMLButtonElement;
};

const popup = (label: string) => {
  const found = document.querySelector<HTMLElement>(`[role="dialog"][aria-label="${label}"]`);
  if (!found) throw new Error(`popup ${label} not open`);
  return found;
};
const popupOpen = (label: string) =>
  document.querySelector(`[role="dialog"][aria-label="${label}"]`) !== null;

const labelled = (scope: ParentNode, label: string) => {
  const found = scope.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  if (!found) throw new Error(`${label} not found`);
  return found;
};

/** One button whose whole text is `text`. */
const exact = (scope: ParentNode, text: string) => {
  const found = Array.from(scope.querySelectorAll("button")).find((b) => b.textContent === text);
  if (!found) throw new Error(`button ${text} not found`);
  return found;
};

// 点击后让出一拍，宿主的异步应答（候选值、官方基线）在同一个 act 里落定。
const click = (target: Element) =>
  act(async () => {
    fireEvent.click(target);
    await new Promise<void>((done) => setTimeout(done, 0));
  });
const type = (target: Element, value: string) =>
  act(() => {
    fireEvent.change(target, { target: { value } });
  });
const pressEscape = () =>
  act(() => {
    fireEvent.keyDown(document.body, { key: "Escape" });
  });

async function openPill(scope: ParentNode, label: string, popupLabel: string) {
  await click(pill(scope, label));
  return popup(popupLabel);
}

function recorder(host: CardHost = {}) {
  const patches: ViewEditPatch[] = [];
  return { patches, host: { ...host, edit: (patch: ViewEditPatch) => void patches.push(patch) } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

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
  await click(button(container, "查看变更（1）"));
  expect(container.textContent).toContain("+ 新增限定条件：「职级」 等于 “P5”");
  expect(renderHtml(<CrystalBoxCard payload={base} />)).not.toContain("查看变更");
});

test("治理条只在结果被改动时出现：最小样本隐藏与未满观察窗排除数量", () => {
  const html = renderHtml(<CrystalBoxCard payload={base} />);
  expect(html).toContain("已按最小样本量隐藏 2 个单元格");
  expect(html).toContain("已排除 5 条未满观察窗样本");
  expect(html).not.toContain("数据水位");
  const quiet = renderHtml(
    <CrystalBoxCard
      payload={{ ...base, meta: { ...base.meta, censored_counts: [], suppressed_cell_count: 0 } }}
    />,
  );
  expect(quiet).not.toContain('data-governance="');
});

test("表格以锁形标记呈现被隐藏的单元格并格式化比率", () => {
  const { container } = render(<CrystalBoxCard payload={asTable(base)} />);
  const suppressed = container.querySelectorAll('[data-suppressed="true"]');
  expect(suppressed.length).toBe(2);
  expect(suppressed[0]?.getAttribute("title")).toBe("样本量低于隐私保护阈值，已隐藏");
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
  expect(html).toContain('data-stage-kind="kpi"');
  expect(html).not.toContain("<table");
  expect(html).not.toContain("视图切换");
  expect(html).toContain("在职人数");
  expect(html).toContain("42");
  expect(html).toContain("2026-10");
});

test("实名明细只由宿主出借：有 drilldown 时单元格可点，没有时给出去处提示", async () => {
  const cells: CrystalDrillCell[] = [];
  const { container } = render(
    <CrystalBoxCard payload={asTable(base)} host={{ drilldown: (cell) => cells.push(cell) }} />,
  );
  const drillable = container.querySelectorAll('button[title="查看构成记录"]');
  expect(drillable.length).toBe(2);
  await click(drillable[0]!);
  expect(cells).toEqual([{ coordinates: { org_name: "Org A" }, clockLabel: "2026-09" }]);
  expect(container.querySelector("[data-drill-hint]")).toBeNull();
  cleanup();

  const locked = render(
    <CrystalBoxCard
      payload={asTable({ ...base, can_drilldown: false })}
      host={{ drilldown: () => undefined }}
    />,
  );
  expect(locked.container.querySelectorAll('button[title="查看构成记录"]').length).toBe(0);
  expect(locked.container.querySelector("[data-drill-hint]")).toBeNull();
  cleanup();

  // A surface that lends no drilldown (the MCP widget) only says where the records live.
  const widget = render(
    <CrystalBoxCard payload={asTable(base)} host={{ edit: () => undefined }} />,
  );
  expect(widget.container.querySelectorAll('button[title="查看构成记录"]').length).toBe(0);
  const hint = widget.container.querySelector("[data-drill-hint]");
  expect(hint?.textContent).toBe("实名明细需在 PA Web 控制台查看");
  expect(hint?.getAttribute("tabindex")).toBe("0");
});

test("口径说明默认折叠，逐级展开专家血缘与计算配方", async () => {
  const payload = {
    ...base,
    narrative: {
      ...base.narrative,
      caliber: {
        ...base.narrative.caliber,
        watermarks: [{ source: "员工月末快照", through: "2026-11" }],
      },
    },
  };
  const { container } = render(<CrystalBoxCard payload={payload} />);
  const toggle = button(container, "口径说明");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(container.textContent).not.toContain("读取「员工月末快照」");
  await click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(container.textContent).toContain("员工月末快照 · 2026-11");
  expect(container.textContent).toContain("数据版本 20261201T000000Z");
  expect(container.textContent).not.toContain("治理提醒");
  expect(container.textContent).not.toContain("当前筛选");
  const expert = button(container, "专家血缘与计算配方");
  expect(expert.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector("ol")).toBeNull();
  await click(expert);
  expect(container.querySelectorAll("ol li").length).toBe(2);
  expect(container.textContent).toContain("按「组织」分组汇总");
  expect(container.querySelector("pre")).toBeNull();
  await click(button(container, "查看计算配方"));
  expect(container.querySelector("pre")?.textContent).toContain("headcount_by_org");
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
  expect(container.textContent).not.toContain("指标公式");
  await click(button(container, "口径说明"));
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
  await click(parent);
  expect(parent.getAttribute("aria-expanded")).toBe("true");
  const panel = document.getElementById(parent.getAttribute("aria-controls")!)!;
  expect(panel.textContent).toContain("v3从年初累计");
  expect(panel.textContent).not.toContain("按员工去重");
  await click(button(panel, "离职人数"));
  expect(panel.textContent).toContain("v2按员工去重");
  await click(parent);
  expect(container.textContent).not.toContain("按员工去重");
});

test("只读卡片的控件区只陈述：时点为静态胶囊，参数胶囊不可编辑，没有任何编辑入口", () => {
  const { container } = render(<CrystalBoxCard payload={pointCard} />);
  const controls = labelled(container, "查询控件");
  expect(controls.textContent).toContain("2026-11");
  expect(button(controls, "职级").hasAttribute("disabled")).toBe(true);
  expect(controls.querySelectorAll("button").length).toBe(1);
  for (const text of ["观察时点", "对比", "分组", "添加筛选", "排序", "让 AI 助手调整"])
    expect(controls.textContent).not.toContain(text);
  // Nothing to state and nothing to edit: the region is not drawn at all.
  const bare = render(
    <CrystalBoxCard payload={{ ...pointCard, param_defs: [], can_drilldown: false }} />,
  );
  expect(bare.container.querySelector('[aria-label="查询控件"]')).toBeNull();
});

test("参数胶囊就地编辑：提交为 params 补丁，空值给出提示，Esc 取消", async () => {
  const { patches, host } = recorder();
  const { container } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  expect(container.querySelector('[data-capsules="live"]')).not.toBeNull();
  await click(pill(container, "职级"));
  const level = labelled(container, "职级") as HTMLInputElement;
  expect(level.value).toBe("P5");
  await type(level, "   ");
  await act(() => {
    fireEvent.submit(level.closest("form")!);
  });
  expect(patches).toEqual([]);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("请输入职级");
  await act(() => {
    fireEvent.keyDown(level, { key: "Escape" });
  });
  expect(container.querySelector('input[aria-label="职级"]')).toBeNull();

  await click(pill(container, "职级"));
  const again = labelled(container, "职级");
  await type(again, "P6");
  await act(() => {
    fireEvent.submit(again.closest("form")!);
  });
  expect(patches).toEqual([{ params: { level: "P6" } }]);
});

test("观察时点浮层：最新、近 N 月、今年以来与切回单点各发出一个 clock 补丁", async () => {
  const { patches, host } = recorder();
  const point = render(<CrystalBoxCard payload={pointCard} host={host} />);
  expect(pill(point.container, "观察时点").textContent).toContain("2026-11");
  let menu = await openPill(point.container, "观察时点", "选择观察时点");
  expect(menu.textContent).not.toContain("切回单点");
  await click(button(menu, "近 6 月"));
  expect(popupOpen("选择观察时点")).toBe(false);
  for (const preset of ["近 12 月", "近 3 月", "今年以来", "最新一期"]) {
    menu = await openPill(point.container, "观察时点", "选择观察时点");
    await click(button(menu, preset));
  }
  expect(patches).toEqual([
    { clock: { kind: "range", from: "2026-06", to: "2026-11", grain: "month" } },
    { clock: { kind: "range", from: "2025-12", to: "2026-11", grain: "month" } },
    { clock: { kind: "range", from: "2026-09", to: "2026-11", grain: "month" } },
    { clock: { kind: "range", from: "2026-01", to: "2026-11", grain: "month" } },
    { clock: { kind: "latest" } },
  ]);
  cleanup();

  // A latest clock anchors its presets on the point it resolved to.
  const latest = render(
    <CrystalBoxCard payload={{ ...pointCard, clock: { kind: "latest" } }} host={host} />,
  );
  await click(button(await openPill(latest.container, "观察时点", "选择观察时点"), "近 6 月"));
  expect(patches.at(-1)).toEqual({
    clock: { kind: "range", from: "2026-06", to: "2026-11", grain: "month" },
  });
  cleanup();

  const range = render(<CrystalBoxCard payload={base} host={host} />);
  await click(button(await openPill(range.container, "观察时点", "选择观察时点"), "切回单点"));
  expect(patches.at(-1)).toEqual({ clock: { kind: "point", at: "2026-10" } });
});

test("观察时点浮层的自定义输入：非法与倒置给出提示不提交，月区间与周区间按粒度提交", async () => {
  const { patches, host } = recorder();
  const { container } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  const menu = await openPill(container, "观察时点", "选择观察时点");
  const [from, to] = Array.from(menu.querySelectorAll("input")) as [
    HTMLInputElement,
    HTMLInputElement,
  ];
  expect(from.value).toBe("2026-11");
  expect(to.value).toBe("");
  const submit = () =>
    act(() => {
      fireEvent.submit(from.closest("form")!);
    });
  await type(from, "2026-13");
  await submit();
  expect(patches).toEqual([]);
  expect(from.getAttribute("aria-invalid")).toBe("true");
  expect(menu.querySelector('[role="alert"]')?.textContent).toContain("格式示例");
  await type(from, "");
  await submit();
  expect(menu.querySelector('[role="alert"]')?.textContent).toBe("请输入观察时点");
  await type(from, "2026-10");
  await type(to, "2026-06");
  await submit();
  expect(menu.querySelector('[role="alert"]')?.textContent).toBe("起点不能晚于终点");
  expect(patches).toEqual([]);
  await type(from, " 2026-06");
  await type(to, "2026-10 ");
  await submit();
  expect(patches).toEqual([
    { clock: { kind: "range", from: "2026-06", to: "2026-10", grain: "month" } },
  ]);
  expect(popupOpen("选择观察时点")).toBe(false);

  const weekly = await openPill(container, "观察时点", "选择观察时点");
  const [start, end] = Array.from(weekly.querySelectorAll("input"));
  await type(start!, "2026-10-04");
  await type(end!, "2026-10-25");
  await act(() => {
    fireEvent.submit(start!.closest("form")!);
  });
  expect(patches.at(-1)).toEqual({
    clock: { kind: "range", from: "2026-10-04", to: "2026-10-25", grain: "week" },
  });
});

test("对比控件：同比、环比、切片对照与取消对比都落在 compare_to 上", async () => {
  const { patches, host } = recorder({
    dimensions,
    listDimensionValues: async (column) => (column === "org_name" ? ["Org A", "Org B", null] : []),
  });
  const { container } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  expect(pill(container, "对比").textContent).toContain("无");
  let menu = await openPill(container, "对比", "选择对比方式");
  expect(button(menu, "无对比").getAttribute("aria-pressed")).toBe("true");
  await click(button(menu, "同比"));
  menu = await openPill(container, "对比", "选择对比方式");
  await click(button(menu, "环比"));
  menu = await openPill(container, "对比", "选择对比方式");
  await click(button(menu, "切片对照"));
  expect(menu.textContent).toContain("选择要筛选的列");
  await click(button(menu, "组织"));
  // A null candidate is not a membership value; "为空" is its own mode.
  expect(Array.from(menu.querySelectorAll("button[aria-pressed]"), (b) => b.textContent)).toEqual([
    "包含",
    "排除",
    "为空",
    "非空",
    "Org A",
    "Org B",
  ]);
  await click(button(menu, "Org B"));
  await click(button(menu, "应用对照"));
  expect(popupOpen("选择对比方式")).toBe(false);
  expect(patches).toEqual([
    { compare_to: "yoy" },
    { compare_to: "mom" },
    { compare_to: { filters: [{ column: "org_name", op: "eq", value: "Org B" }] } },
  ]);
  cleanup();

  const peer: QueryComparison = {
    ...comparison.comparison,
    kind: "peer",
    reference_label: "组织：Org B",
  };
  const compared = render(
    <CrystalBoxCard payload={{ ...pointCard, comparison: peer }} host={host} />,
  );
  expect(pill(compared.container, "对比").textContent).toContain("切片对照");
  menu = await openPill(compared.container, "对比", "选择对比方式");
  expect(button(menu, "切片对照").getAttribute("aria-pressed")).toBe("true");
  expect(menu.textContent).toContain("当前对照：组织：Org B");
  await click(button(menu, "无对比"));
  expect(patches.at(-1)).toEqual({ compare_to: null });
});

test("分组控件：点名称立即切换，+ 叠加交叉后统一应用，整体清空分组", async () => {
  const { patches, host } = recorder({ dimensions });
  const { container } = render(<CrystalBoxCard payload={regroupable} host={host} />);
  expect(pill(container, "分组").textContent).toContain("组织");
  let menu = await openPill(container, "分组", "选择分组维度");
  expect(menu.textContent).not.toContain("司龄");
  await click(button(menu, "部门"));
  expect(popupOpen("选择分组维度")).toBe(false);

  menu = await openPill(container, "分组", "选择分组维度");
  await click(labelled(menu, "叠加维度 岗位序列"));
  expect(labelled(menu, "叠加维度 岗位序列").textContent).toBe("2");
  expect(labelled(menu, "叠加维度 组织").textContent).toBe("1");
  expect(menu.textContent).toContain("已选 2 个维度");
  await click(labelled(menu, "叠加维度 是否管理者"));
  // Three crossed dimensions is the most a card takes.
  await click(labelled(menu, "叠加维度 部门"));
  expect(labelled(menu, "叠加维度 部门").getAttribute("aria-pressed")).toBe("false");
  await click(labelled(menu, "叠加维度 是否管理者"));
  await click(button(menu, "应用"));

  menu = await openPill(container, "分组", "选择分组维度");
  await click(labelled(menu, "叠加维度 部门"));
  await click(button(menu, "取消"));
  expect(menu.textContent).not.toContain("已选");
  await click(button(menu, "整体（不分组）"));
  expect(patches).toEqual([
    { group_by: ["dept_name"] },
    { group_by: ["org_name", "job_family"] },
    { group_by: [] },
  ]);
  cleanup();

  const overall = render(
    <CrystalBoxCard
      payload={{ ...regroupable, view_spec: { ...regroupable.view_spec, group_by: [] } }}
      host={host}
    />,
  );
  expect(pill(overall.container, "分组").textContent).toContain("整体");
  cleanup();

  // A metric whose grouping is part of its definition offers no grouping control and no drill.
  const fixed = render(
    <CrystalBoxCard
      payload={asTable(pointCard)}
      host={{ ...host, orgHierarchy: ["org_name", "dept_name"] }}
    />,
  );
  const controls = labelled(fixed.container, "查询控件");
  expect(controls.textContent).not.toContain("分组");
  expect(controls.textContent).toContain("添加筛选");
  expect(fixed.container.querySelector('button[title^="下钻查看"]')).toBeNull();
});

test("筛选编辑器：枚举、布尔与宿主取值多选，数值与日期按边界输入，空值无需取值", async () => {
  const asked: string[] = [];
  const { patches, host } = recorder({
    dimensions,
    listDimensionValues: async (column) => {
      asked.push(column);
      return ["Org A", "Org B"];
    },
  });
  const { container } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  const add = async (column: string) => {
    const menu = await openPill(container, "添加筛选", "添加筛选");
    await click(button(menu, column));
    return menu;
  };

  let menu = await add("岗位序列");
  expect(asked).toEqual([]);
  expect(button(menu, "应用筛选").hasAttribute("disabled")).toBe(true);
  await click(button(menu, "技术"));
  await click(button(menu, "运营"));
  expect(menu.textContent).toContain("已选 2 项");
  await click(button(menu, "应用筛选"));

  menu = await add("组织");
  expect(asked).toEqual(["org_name"]);
  await click(button(labelled(menu, "筛选方式"), "排除"));
  await click(button(menu, "Org B"));
  await click(button(menu, "应用筛选"));

  menu = await add("是否管理者");
  await click(exact(menu, "是"));
  await click(button(menu, "应用筛选"));

  menu = await add("司龄");
  expect(labelled(menu, "筛选方式").textContent).toContain("大于等于");
  await click(button(labelled(menu, "筛选方式"), "大于等于"));
  const bound = labelled(menu, "司龄边界");
  await type(bound, "三年");
  expect(bound.getAttribute("aria-invalid")).toBe("true");
  expect(button(menu, "应用筛选").hasAttribute("disabled")).toBe(true);
  await type(bound, "3");
  await click(button(menu, "应用筛选"));

  menu = await add("入职日期");
  expect(labelled(menu, "筛选方式").textContent).toContain("不早于");
  await type(labelled(menu, "入职日期取值"), "2026-01-01，2026-02-01");
  await click(button(menu, "应用筛选"));

  menu = await add("司龄");
  await click(button(labelled(menu, "筛选方式"), "为空"));
  expect(menu.querySelector("input")).toBeNull();
  await click(button(menu, "应用筛选"));

  expect(patches).toEqual([
    { filters: [{ column: "job_family", op: "in", values: ["技术", "运营"] }] },
    { filters: [{ column: "org_name", op: "neq", value: "Org B" }] },
    { filters: [{ column: "is_manager", op: "eq", value: true }] },
    { filters: [{ column: "tenure_years", op: "gte", value: 3 }] },
    { filters: [{ column: "hire_date", op: "in", values: ["2026-01-01", "2026-02-01"] }] },
    { filters: [{ column: "tenure_years", op: "is_null" }] },
  ]);
});

test("筛选胶囊：可改写、可移除，其余筛选原样保留；严格匿名源只留包含", async () => {
  const filtered: CrystalBoxPayload = {
    ...pointCard,
    view_spec: {
      ...pointCard.view_spec,
      filters: [
        { column: "job_family", op: "eq", value: "技术" },
        { column: "tenure_years", op: "gte", value: 3 },
      ],
    },
  };
  const { patches, host } = recorder({ dimensions });
  const { container } = render(<CrystalBoxCard payload={filtered} host={host} />);
  const chips = container.querySelectorAll("[data-filter-chip]");
  expect(Array.from(chips, (chip) => chip.getAttribute("data-filter-chip"))).toEqual([
    "job_family",
    "tenure_years",
  ]);
  expect(chips[0]?.textContent).toContain("岗位序列：技术");
  await click(chips[0]!.querySelector("button")!);
  const editor = popup("编辑筛选 岗位序列");
  expect(button(editor, "技术").getAttribute("aria-pressed")).toBe("true");
  await click(button(editor, "产品"));
  await click(button(editor, "应用筛选"));
  await click(labelled(container, "移除筛选 司龄"));
  expect(patches).toEqual([
    {
      filters: [
        { column: "job_family", op: "in", values: ["技术", "产品"] },
        { column: "tenure_years", op: "gte", value: 3 },
      ],
    },
    { filters: [{ column: "job_family", op: "eq", value: "技术" }] },
  ]);
  cleanup();

  // Read-only: the filters are stated, never editable.
  const stated = render(<CrystalBoxCard payload={filtered} />);
  expect(stated.container.querySelectorAll("[data-filter-chip]").length).toBe(2);
  expect(stated.container.querySelector("[data-filter-chip] button")).toBeNull();
  cleanup();

  const anonymous = render(
    <CrystalBoxCard payload={pointCard} host={{ ...host, membershipOnly: true }} />,
  );
  const menu = await openPill(anonymous.container, "添加筛选", "添加筛选");
  await click(button(menu, "岗位序列"));
  expect(menu.querySelector('[aria-label="筛选方式"]')).toBeNull();
  await click(button(menu, "产品"));
  await click(button(menu, "应用筛选"));
  expect(patches.at(-1)).toEqual({
    filters: [{ column: "job_family", op: "eq", value: "产品" }],
  });
});

test("宿主取值读取失败时给出原因，读取中显示加载，关闭浮层即中止请求", async () => {
  const pending = deferred<string[]>();
  const signals: AbortSignal[] = [];
  const { host } = recorder({
    dimensions,
    listDimensionValues: (_column, signal) => {
      signals.push(signal);
      return pending.promise;
    },
  });
  const { container } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  let menu = await openPill(container, "添加筛选", "添加筛选");
  await click(button(menu, "部门"));
  expect(menu.querySelector('[role="status"]')).not.toBeNull();
  await click(button(menu, "取消"));
  expect(signals[0]?.aborted).toBe(true);
  cleanup();

  const failing = render(
    <CrystalBoxCard
      payload={pointCard}
      host={{
        ...host,
        listDimensionValues: () => Promise.reject(new Error("当前账号无权读取该列")),
      }}
    />,
  );
  menu = await openPill(failing.container, "添加筛选", "添加筛选");
  await click(button(menu, "部门"));
  expect(menu.querySelector('[role="alert"]')?.textContent).toBe("当前账号无权读取该列");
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

test("排序与前 N 项：选列、方向和数量一次提交，非法数量不可提交，可一键清除", async () => {
  const { patches, host } = recorder();
  const { container } = render(<CrystalBoxCard payload={sortedCard} host={host} />);
  expect(pill(container, "排序").textContent).toContain("离职率降序");
  const menu = await openPill(container, "排序", "排序与前 N 项");
  const columns = labelled(menu, "排序列");
  expect(button(columns, "离职率").getAttribute("aria-pressed")).toBe("true");
  await click(button(columns, "在职人数"));
  await click(button(labelled(menu, "排序方向"), "升序"));
  const limit = menu.querySelector("input")!;
  await type(limit, "0");
  expect(limit.getAttribute("aria-invalid")).toBe("true");
  expect(button(menu, "应用排序").hasAttribute("disabled")).toBe(true);
  await type(limit, "2");
  await act(() => {
    fireEvent.submit(limit.closest("form")!);
  });
  expect(patches).toEqual([{ sort: [{ column: "headcount", direction: "asc" }], limit: 2 }]);

  const again = await openPill(container, "排序", "排序与前 N 项");
  await click(button(labelled(again, "排序列"), "默认顺序"));
  expect(again.querySelector('[aria-label="排序方向"]')).toBeNull();
  await act(() => {
    fireEvent.submit(again.querySelector("form")!);
  });
  expect(patches.at(-1)).toEqual({ sort: [], limit: null });
  await click(button(await openPill(container, "排序", "排序与前 N 项"), "清除排序与限制"));
  expect(patches.at(-1)).toEqual({ sort: [], limit: null });
  cleanup();

  const limited = render(
    <CrystalBoxCard
      payload={{ ...sortedCard, view_spec: { ...sortedCard.view_spec, limit: 5 } }}
      host={host}
    />,
  );
  expect(pill(limited.container, "排序").textContent).toContain("离职率降序 · 前 5 项");
  cleanup();

  // A single value or a pure time series has no rows to rank.
  const single = render(
    <CrystalBoxCard
      payload={{
        ...pointCard,
        columns: [pointCard.columns[1]!],
        rows: [{ headcount: { value: 1 } }],
      }}
      host={host}
    />,
  );
  expect(labelled(single.container, "查询控件").textContent).not.toContain("排序");
});

test("增减指标：调序、移除与搜索添加后整组提交为 metrics", async () => {
  const { patches, host } = recorder({
    availableMetrics: [
      { id: "headcount_by_org", title: "在职人数" },
      { id: "leave_rate", title: "离职率" },
      { id: "span_of_control", title: "管理幅度" },
    ],
  });
  const payload: CrystalBoxPayload = {
    ...pointCard,
    view_spec: {
      ...pointCard.view_spec,
      metrics: [{ unit_id: "headcount_by_org", version: "3" }, { unit_id: "leave_rate" }],
    },
  };
  const { container } = render(<CrystalBoxCard payload={payload} host={host} />);
  expect(pill(container, "指标").textContent).toContain("2");
  const menu = await openPill(container, "指标", "增减指标");
  expect(labelled(menu, "上移 在职人数").hasAttribute("disabled")).toBe(true);
  expect(labelled(menu, "下移 离职率").hasAttribute("disabled")).toBe(true);
  expect(menu.textContent).not.toContain("没有可添加的指标");
  await type(labelled(menu, "搜索可添加指标"), "幅度");
  await click(button(menu, "管理幅度"));
  expect(menu.textContent).toContain("共 3 项指标");
  expect(menu.textContent).toContain("没有可添加的指标");
  await click(labelled(menu, "上移 管理幅度"));
  await click(labelled(menu, "移除 在职人数"));
  await click(button(menu, "更新指标"));
  expect(patches).toEqual([
    { metrics: [{ unit_id: "span_of_control" }, { unit_id: "leave_rate" }] },
  ]);

  const last = await openPill(container, "指标", "增减指标");
  await click(labelled(last, "移除 离职率"));
  // A card keeps at least one metric.
  expect(labelled(last, "移除 在职人数").hasAttribute("disabled")).toBe(true);
  await click(button(last, "取消"));
  expect(patches.length).toBe(1);
});

test("组织范围：勾选组织与逐级展开的部门后显式应用，清除回到全部可见组织", async () => {
  const { patches, host } = recorder({ orgDirectory });
  const { container } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  const menu = await openPill(container, "全部可见组织", "选择组织范围");
  expect(menu.textContent).not.toContain("平台组");
  expect(menu.textContent).not.toContain("清除组织范围");
  await click(button(menu, "Org B"));
  await click(labelled(menu, "展开 研发部"));
  expect(labelled(menu, "收起 研发部").getAttribute("aria-expanded")).toBe("true");
  await click(button(menu, "平台组"));
  expect(menu.textContent).toContain("已选 2 项");
  expect(patches).toEqual([]);
  await click(button(menu, "应用范围"));
  expect(patches).toEqual([
    { org_override: { kind: "scoped", organizations: ["Org B"], department_ids: ["d2"] } },
  ]);
  cleanup();

  const scoped = render(
    <CrystalBoxCard
      payload={{ ...pointCard, org_scope: { kind: "scoped", organizations: ["Org A"] } }}
      host={host}
    />,
  );
  const narrowed = await openPill(scoped.container, "Org A", "选择组织范围");
  expect(button(narrowed, "Org A").getAttribute("aria-pressed")).toBe("true");
  await type(labelled(narrowed, "搜索组织或部门"), "平台");
  expect(narrowed.textContent).not.toContain("研发部");
  await click(button(narrowed, "平台组"));
  await click(button(narrowed, "应用范围"));
  expect(patches.at(-1)).toEqual({
    org_override: { kind: "scoped", organizations: ["Org A"], department_ids: ["d2"] },
  });
  await click(button(await openPill(scoped.container, "Org A", "选择组织范围"), "清除组织范围"));
  expect(patches.at(-1)).toEqual({ org_override: { kind: "all" } });
  cleanup();

  // No directory, no narrowing control.
  const none = render(<CrystalBoxCard payload={pointCard} host={recorder().host} />);
  expect(labelled(none.container, "查询控件").textContent).not.toContain("全部可见组织");
});

test("组织层级下钻：点分组名进入下一级并钉住上级，返回按钮原路还原", async () => {
  const { patches, host } = recorder({
    dimensions,
    orgHierarchy: ["org_name", "dept_name"],
  });
  const { container } = render(<CrystalBoxCard payload={asTable(regroupable)} host={host} />);
  expect(container.textContent).not.toContain("返回");
  await click(
    labelled(container, "查询控件").parentElement!.querySelector(
      'button[title="下钻查看「Org A」下级部门"]',
    )!,
  );
  expect(patches).toEqual([
    { group_by: ["dept_name"], filters: [{ column: "org_name", op: "eq", value: "Org A" }] },
  ]);
  cleanup();

  const drilled: CrystalBoxPayload = {
    ...pointCard,
    columns: [{ ...pointCard.columns[0]!, key: "dept_name", title: "部门" }, pointCard.columns[1]!],
    rows: [
      { dept_name: { value: "研发部" }, headcount: { value: 700 } },
      { dept_name: { value: "销售部" }, headcount: { value: 500 } },
    ],
    view_spec: {
      ...pointCard.view_spec,
      group_by: ["dept_name"],
      filters: [
        { column: "org_name", op: "eq", value: "Org A" },
        { column: "job_family", op: "eq", value: "技术" },
      ],
    },
  };
  const deep = render(<CrystalBoxCard payload={drilled} host={host} />);
  expect(labelled(deep.container, "查询控件").textContent).toContain("Org A · 按部门");
  await click(button(deep.container, "返回组织"));
  expect(patches.at(-1)).toEqual({
    group_by: ["org_name"],
    filters: [{ column: "job_family", op: "eq", value: "技术" }],
  });
});

const trend: CrystalBoxPayload = {
  ...base,
  clock: { kind: "range", from: "2026-09", to: "2026-11", grain: "month" },
  meta: { ...base.meta, clock_points: ["2026-09", "2026-10", "2026-11"] },
  rows: [
    ["2026-09", "Org A", 1200, 0.04],
    ["2026-10", "Org A", 1230, 0.042],
    ["2026-11", "Org A", 1260, 0.039],
    ["2026-09", "Org B", 500, 0.05],
    ["2026-10", "Org B", null, null],
    ["2026-11", "Org B", 520, 0.048],
  ].map(([clock, org, headcount, rate]) => ({
    __clock_label: { value: clock! },
    org_name: { value: org! },
    headcount: headcount === null ? { value: null, suppressed: true } : { value: headcount! },
    leave_rate: rate === null ? { value: null, suppressed: true } : { value: rate! },
  })),
};

test("多观察时点结果自动编译为折线图，支持指标切换与图表/表格切换", async () => {
  const compiled = compileCrystalChart(trend);
  expect(compiled?.chart.form).toBe("line");
  expect(compiled?.chart.categories).toEqual(["2026-09", "2026-10", "2026-11"]);
  expect(compiled?.chart.series.map((s) => s.name)).toEqual(["Org A", "Org B"]);
  // A suppressed cell is a gap in the series, never a number.
  expect(compiled?.chart.series[1]?.values).toEqual([500, null, 520]);
  expect(compiled?.measureOptions.map((m) => m.key)).toEqual(["headcount", "leave_rate"]);

  const { container } = render(<CrystalBoxCard payload={trend} />);
  expect(container.querySelector("article")?.getAttribute("data-stage-kind")).toBe("grouped_trend");
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "line",
  );
  await click(button(container, "离职率"));
  expect(button(container, "离职率").getAttribute("aria-pressed")).toBe("true");
  await click(button(labelled(container, "视图切换"), "表格"));
  expect(container.querySelector('[data-stage="table"] table')).not.toBeNull();
});

test("单时点分类对比自动编译为排名条形图", () => {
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
  const { container } = render(<CrystalBoxCard payload={categorical} />);
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "bar",
  );
  expect(container.querySelector("[data-suppressed]")?.textContent).toBe("已隐藏");
});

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

const derivedPoint: CrystalBoxPayload = {
  ...pointCard,
  trust_badge: "derived",
  diff: derived.diff,
};

test("派生卡片向宿主取官方基线：加载、差值面板（比率用百分点）与隐藏说明，再次展开不重取", async () => {
  const pending = deferred<BaselineComparison>();
  let calls = 0;
  const { container } = render(
    <CrystalBoxCard
      payload={derivedPoint}
      host={{
        compareBaseline: () => {
          calls += 1;
          return pending.promise;
        },
      }}
    />,
  );
  const toggle = button(container, "对比官方基线");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await click(toggle);
  expect(calls).toBe(1);
  expect(container.textContent).toContain("正在运行官方基线…");
  expect(button(container, "收起官方基线").getAttribute("aria-expanded")).toBe("true");
  await act(async () => {
    pending.resolve(comparison);
    await pending.promise;
  });
  const panel = container.querySelector('[data-baseline="panel"]');
  expect(panel?.textContent).not.toContain("正在运行官方基线…");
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
  await click(button(container, "收起官方基线"));
  expect(container.querySelector('[data-baseline="panel"]')).toBeNull();
  await click(button(container, "对比官方基线"));
  expect(container.querySelector('[data-baseline="panel"]')).not.toBeNull();
  expect(calls).toBe(1);
});

test("官方基线失败时给出原因，收起即中止在途请求，认证卡片不提供基线对比", async () => {
  const failed = render(
    <CrystalBoxCard
      payload={derivedPoint}
      host={{ compareBaseline: () => Promise.reject(new Error("官方基线不可用")) }}
    />,
  );
  await click(button(failed.container, "对比官方基线"));
  expect(
    failed.container.querySelector('[data-baseline="panel"] [role="alert"]')?.textContent,
  ).toBe("官方基线不可用");
  cleanup();

  const signals: AbortSignal[] = [];
  const pending = render(
    <CrystalBoxCard
      payload={derivedPoint}
      host={{
        compareBaseline: (signal) => {
          signals.push(signal);
          return new Promise(() => undefined);
        },
      }}
    />,
  );
  await click(button(pending.container, "对比官方基线"));
  await click(button(pending.container, "收起官方基线"));
  expect(signals[0]?.aborted).toBe(true);
  cleanup();

  const incomparable = render(
    <CrystalBoxCard
      payload={derivedPoint}
      host={{
        compareBaseline: async () => ({
          ...comparison,
          comparison: {
            ...comparison.comparison,
            comparable: false,
            deltas: [],
            note: "两侧指标量纲不同",
          },
        }),
      }}
    />,
  );
  await click(button(incomparable.container, "对比官方基线"));
  expect(incomparable.container.textContent).toContain("两侧指标量纲不同");
  expect(incomparable.container.textContent).not.toContain("分组维度不同");
  cleanup();

  const fetch = async () => comparison;
  expect(
    renderHtml(<CrystalBoxCard payload={pointCard} host={{ compareBaseline: fetch }} />),
  ).not.toContain("对比官方基线");
  expect(renderHtml(<CrystalBoxCard payload={derivedPoint} />)).not.toContain("对比官方基线");
});

test("让 AI 助手调整回传紧凑结构句柄，页眉动作逐一触发宿主能力", async () => {
  const handoffs: CrystalAgentHandoff[] = [];
  const calls: string[] = [];
  const { container } = render(
    <CrystalBoxCard
      payload={pointCard}
      host={{
        handoff: (context) => handoffs.push(context),
        exportCsv: () => calls.push("export"),
        pinToBoard: () => calls.push("pin"),
        saveView: () => calls.push("save"),
        crystallize: () => calls.push("crystallize"),
      }}
    />,
  );
  for (const text of ["让 AI 助手调整", "导出 CSV", "添加到看板", "存为视图", "沉淀为官方指标"])
    await click(button(container, text));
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
  expect(calls).toEqual(["export", "pin", "save", "crystallize"]);
  const bare = renderHtml(<CrystalBoxCard payload={pointCard} />);
  for (const text of ["导出 CSV", "添加到看板", "存为视图", "沉淀为官方指标"])
    expect(bare).not.toContain(text);
});

test("重算中保留原图表并禁用操作，操作失败以可关闭提示呈现而不清空卡片", async () => {
  let dismissed = 0;
  const drills: CrystalDrillCell[] = [];
  const { container } = render(
    <CrystalBoxCard
      payload={regroupable}
      host={{
        busy: true,
        edit: () => undefined,
        dimensions,
        orgDirectory,
        drilldown: (cell) => drills.push(cell),
        exportCsv: () => undefined,
        handoff: () => undefined,
        feedback: { error: "当前账号无权查看该组织", dismiss: () => (dismissed += 1) },
      }}
    />,
  );
  expect(container.querySelector("article")?.getAttribute("aria-busy")).toBe("true");
  expect(container.querySelector('[data-stage="chart"]')).not.toBeNull();
  expect(container.querySelector('[role="status"]')?.textContent).toContain("正在重算…");
  for (const label of ["全部可见组织", "观察时点", "对比", "分组", "添加筛选", "排序", "职级"])
    expect(pill(container, label).disabled).toBe(true);
  for (const text of ["导出 CSV", "让 AI 助手调整"])
    expect(button(container, text).hasAttribute("disabled")).toBe(true);
  await click(pill(container, "观察时点"));
  expect(popupOpen("选择观察时点")).toBe(false);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "当前账号无权查看该组织",
  );
  await click(labelled(container, "关闭提示"));
  expect(dismissed).toBe(1);
  cleanup();
  const notice = renderHtml(
    <CrystalBoxCard payload={pointCard} host={{ feedback: { notice: "已复制调整上下文" } }} />,
  );
  expect(notice).toContain("已复制调整上下文");
});

test("tile 变体去除标题框与口径抽屉，仅按需展开查询控件并保留异常治理提示", () => {
  const host = recorder({ dimensions }).host;
  const tileHtml = renderHtml(<CrystalBoxCard payload={pointCard} variant="tile" host={host} />);
  expect(tileHtml).toContain('data-trust="certified"');
  expect(tileHtml).not.toContain("<h2");
  expect(tileHtml).not.toContain("查询控件");
  expect(tileHtml).not.toContain("口径说明");
  expect(tileHtml).not.toContain("全屏");

  const withControls = renderHtml(
    <CrystalBoxCard payload={pointCard} variant="tile" controls host={host} />,
  );
  expect(withControls).toContain("查询控件");
  expect(withControls).toContain("观察时点");
  expect(
    renderHtml(<CrystalBoxCard payload={pointCard} controls={false} host={host} />),
  ).not.toContain("查询控件");

  const suppressedHtml = renderHtml(
    <CrystalBoxCard
      payload={{ ...pointCard, meta: { ...pointCard.meta, suppressed_cell_count: 3 } }}
      variant="tile"
    />,
  );
  expect(suppressedHtml).toContain("已按最小样本量隐藏 3 个单元格");
});

test("查询卡片展示六类对比、分期与整体差值、保护和不可比说明", async () => {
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
  const queried: QueryComparison = {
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
        payload={{ ...derived, comparison: { ...queried, kind } }}
        host={{ compareBaseline: async () => comparison }}
      />,
    );
    const panel = container.querySelector(`[data-comparison="${kind}"]`)!;
    const toggle = panel.querySelector("button")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("本期 − 上期");
    await click(toggle);
    for (const label of [
      "整体",
      "2026-10",
      "2025-10",
      "主动离职率",
      "−1.8 pp",
      "−30%",
      "4.2%",
      "最小样本量",
    ])
      expect(panel.textContent).toContain(label);
    expect(container.textContent?.includes("对比官方基线")).toBe(kind !== "baseline");
    cleanup();
  }
  // An incomparable reference opens by itself: the reason is the whole message.
  const unavailable = {
    ...queried,
    comparable: false,
    note: "请核对分组",
    deltas: [],
    overall_delta: undefined,
  };
  expect(renderHtml(<CrystalBoxCard payload={{ ...base, comparison: unavailable }} />)).toContain(
    "请核对分组",
  );
});

test("按次指标排序的表格在取消列头排序后恢复内核行序", async () => {
  const { container } = render(<CrystalBoxCard payload={sortedCard} />);
  await click(button(labelled(container, "视图切换"), "表格"));
  const labels = () =>
    Array.from(container.querySelectorAll("tbody tr td:first-child"), (c) => c.textContent);
  const sort = () => click(container.querySelectorAll("thead button")[1]!);
  expect(labels()).toEqual(["C", "A", "B"]);
  await sort();
  expect(labels()).toEqual(["B", "C", "A"]);
  await sort();
  expect(labels()).toEqual(["A", "C", "B"]);
  await sort();
  expect(labels()).toEqual(["C", "A", "B"]);
});

test("升序排名图和表格保持一致，限一行时仍显示整体基准", async () => {
  const payload: CrystalBoxPayload = {
    ...sortedCard,
    columns: sortedCard.columns.slice(0, 2),
    rows: [1, 0, 2].map((i) => sortedCard.rows[i]!),
    view_spec: { ...sortedCard.view_spec, sort: [{ column: "headcount", direction: "asc" }] },
  };
  const { container, rerender } = render(<CrystalBoxCard payload={payload} />);
  const labels = () =>
    Array.from(container.querySelectorAll("tbody tr"), (r) => r.textContent?.match(/[ABC]/)?.[0]);
  expect(container.querySelector('[data-stage="chart"]')).not.toBeNull();
  expect(labels().slice(0, 3)).toEqual(["A", "C", "B"]);
  await click(button(labelled(container, "视图切换"), "表格"));
  expect(labels()).toEqual(["A", "C", "B"]);
  const single = { ...payload, rows: payload.rows.slice(0, 1) };
  rerender(<CrystalBoxCard payload={single} />);
  expect(container.querySelector("tfoot")).toBeNull();
  rerender(
    <CrystalBoxCard payload={{ ...single, view_spec: { ...payload.view_spec, limit: 1 } }} />,
  );
  expect(container.querySelector("tfoot")?.textContent).toBe("整体6");
});

test("律 7 · 表格按维度和主度量降序展示内核行序，单行仍保留榜首与整体", async () => {
  for (const [column, indices] of [
    ["org_name", [0, 2, 1]],
    ["headcount", [2, 0, 1]],
  ] as const) {
    const rows = indices.map((i) => sortedCard.rows[i]!);
    const view_spec = { ...sortedCard.view_spec, sort: [{ column, direction: "desc" as const }] };
    const payload = { ...sortedCard, rows, view_spec };
    const { container, rerender, unmount } = render(<CrystalBoxCard payload={payload} />);
    await click(button(labelled(container, "视图切换"), "表格"));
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

test("有负值的排行以零为中心，整体基准与受保护行按行标识", () => {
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
  expect(container.querySelectorAll('[data-benchmark="true"]').length).toBe(3);
  expect(container.querySelector("[data-suppressed]")?.textContent).toBe("已隐藏");
});

test("同比趋势在同一张图里配对呈现当期与对照，并标出未满观察窗", () => {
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
      reference_label: "去年同期",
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
  expect(chart.series.map((s) => [s.pair, s.values])).toEqual([
    [undefined, [1200, 1200]],
    [0, [1500, 1501]],
  ]);
  const { container } = render(<CrystalBoxCard payload={payload} />);
  expect(container.querySelector('[data-legend="reference"]')?.textContent).toContain(
    "对照 · 去年同期",
  );
  expect(container.querySelector('[data-censored="true"]')).not.toBeNull();
});

test("分类对比先画分组柱，可切换差值，明细对比表位于图下", async () => {
  const payload = { ...pointCard, comparison: comparison.comparison };
  const chart = compileCrystalChart(payload)!.chart;
  expect(chart.series.map((s) => [s.mark, s.pair])).toEqual([
    ["bar", undefined],
    ["bar", 0],
  ]);
  const { container } = render(<CrystalBoxCard payload={payload} />);
  expect(container.innerHTML.indexOf('data-stage="chart"')).toBeLessThan(
    container.innerHTML.indexOf("data-comparison"),
  );
  await click(button(container, "显示差值"));
  expect(button(container, "分组对比").getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelector('[data-bar="negative"]')).not.toBeNull();
  expect(container.textContent).toContain("−300");
});

test("default_view 只决定初始视图：多行结果始终保留切换器，单行结果进入 KPI 并内联对照", async () => {
  const payload = {
    ...pointCard,
    rows: pointCard.rows.slice(0, 1),
    comparison: comparison.comparison,
  };
  const html = renderHtml(<CrystalBoxCard payload={payload} />);
  expect(html).toContain('data-stage="kpi"');
  expect(html).toContain("−1.8 pp");
  expect(html).toContain("−20%");
  expect(html).toContain("对照 · 官方 v3《在职人数（按组织）》");
  expect(html.indexOf("−1.8 pp")).toBeLessThan(html.indexOf("data-comparison"));
  // A tile showing a KPI carries the delta inline and drops the panel below it.
  const tile = renderHtml(<CrystalBoxCard payload={payload} variant="tile" />);
  expect(tile).toContain("−1.8 pp");
  expect(tile).not.toContain("data-comparison");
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
      view_spec: { ...sortedCard.view_spec, presentation: { default_view } },
    };
    const { container } = render(<CrystalBoxCard payload={view} />);
    const opened = default_view === "auto" ? "chart" : default_view;
    expect(container.querySelector(`[data-stage="${opened}"]`)).not.toBeNull();
    const switcher = labelled(container, "视图切换");
    expect(Array.from(switcher.querySelectorAll("button"), (b) => b.textContent)).toEqual([
      "指标卡",
      "图表",
      "表格",
    ]);
    await click(button(switcher, default_view === "table" ? "图表" : "表格"));
    expect(
      container.querySelector(`[data-stage="${default_view === "table" ? "chart" : "table"}"]`),
    ).not.toBeNull();
    cleanup();
  }
});

test("时点在首列时整体标记放在维度列，升降序均将空值与隐藏值置底", async () => {
  const payload: CrystalBoxPayload = asTable({
    ...pointCard,
    columns: base.columns,
    overall_row: { headcount: { value: 3 } },
    rows: [null, 2, 999, 1].map((value, i) => ({
      org_name: { value: String(i) },
      headcount: { value, ...(i === 2 && { suppressed: true as const }) },
    })),
  });
  const { container } = render(<CrystalBoxCard payload={payload} />);
  const labels = () =>
    Array.from(container.querySelectorAll("tbody tr td:nth-child(2)"), (td) => td.textContent);
  for (const expected of [
    ["1", "3", "0", "2"],
    ["3", "1", "0", "2"],
  ]) {
    await click(button(container.querySelector("thead")!, "在职人数"));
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
  expect(html).toContain('data-stage-kind="matrix"');
  expect(html).toContain("透视表");
  expect(html).toContain("var(--chart-positive)");
  expect(html).toContain("var(--chart-negative)");
  expect(html).toContain('data-suppressed="true"');
  expect(html).toContain(">0</span>");
});

const wide: CrystalBoxPayload = {
  ...pointCard,
  rows: Array.from({ length: 16 }, (_, i) => ({
    org_name: { value: `分组 ${i}` },
    headcount: i ? { value: i } : { value: 987654, suppressed: true },
    leave_rate: { value: i / 100 },
  })),
};

test("大表按可见文本筛选且隐藏值无法命中", async () => {
  const { container } = render(<CrystalBoxCard payload={asTable(wide)} />);
  const search = labelled(container, "筛选表内数据");
  for (const [value, count] of [
    ["分组 15", 1],
    ["987,654", 0],
    ["已隐藏", 1],
    ["", 16],
  ] as const) {
    await type(search, value);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(count);
  }
});

test("全屏只切换同一节点的布局：视图、表内筛选与列头排序都留在原处，Esc 逐层退出", async () => {
  const { host } = recorder({ dimensions });
  const { container } = render(<CrystalBoxCard payload={wide} host={host} />);
  const article = container.querySelector("article")!;
  await click(button(labelled(container, "视图切换"), "表格"));
  await type(labelled(container, "筛选表内数据"), "分组 1");
  await click(button(container.querySelector("thead")!, "在职人数"));
  const state = () => ({
    mode: button(labelled(container, "视图切换"), "表格").getAttribute("aria-pressed"),
    search: (labelled(container, "筛选表内数据") as HTMLInputElement).value,
    rows: Array.from(container.querySelectorAll("tbody tr td:first-child"), (c) => c.textContent),
  });
  const before = state();
  expect(before.mode).toBe("true");
  expect(before.rows).toEqual([
    "分组 15",
    "分组 14",
    "分组 13",
    "分组 12",
    "分组 11",
    "分组 10",
    "分组 1",
  ]);
  expect(article.getAttribute("role")).toBeNull();

  await click(labelled(container, "全屏"));
  expect(container.querySelector("article")).toBe(article);
  expect(article.getAttribute("role")).toBe("dialog");
  expect(article.getAttribute("aria-modal")).toBe("true");
  expect(article.getAttribute("aria-label")).toBe("在职人数（按组织） · 全屏预览");
  expect(article.className).toContain("fixed inset-0");
  expect(state()).toEqual(before);

  // A popup opened in full screen lives inside it and takes the first Escape.
  await click(pill(container, "观察时点"));
  expect(article.contains(popup("选择观察时点"))).toBe(true);
  await pressEscape();
  expect(popupOpen("选择观察时点")).toBe(false);
  expect(article.getAttribute("role")).toBe("dialog");
  await pressEscape();
  expect(article.getAttribute("role")).toBeNull();
  expect(container.querySelector("article")).toBe(article);
  expect(state()).toEqual(before);

  await click(labelled(container, "全屏"));
  await click(labelled(container, "退出全屏"));
  expect(article.getAttribute("role")).toBeNull();
  expect(state()).toEqual(before);
});

test("全屏保留图表内的度量选择与差值切换；焦点在别的对话框里时 Esc 归它，通知条不拦 Esc", async () => {
  const { container } = render(<CrystalBoxCard payload={trend} />);
  await click(button(container, "离职率"));
  await click(labelled(container, "全屏"));
  expect(button(container, "离职率").getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelector('[data-stage="chart"]')).not.toBeNull();

  const sheet = document.createElement("div");
  sheet.setAttribute("role", "dialog");
  const field = sheet.appendChild(document.createElement("input"));
  document.body.append(sheet);
  await act(() => {
    fireEvent.keyDown(field, { key: "Escape" });
  });
  expect(container.querySelector("article")?.getAttribute("role")).toBe("dialog");
  // A toast announces itself as a dialog yet never holds the keyboard.
  await pressEscape();
  expect(container.querySelector("article")?.getAttribute("role")).toBeNull();
  expect(button(container, "离职率").getAttribute("aria-pressed")).toBe("true");
  sheet.remove();
});

test("宿主接管全屏时卡片只转达意图；框架可受控展开 tile 并拿回页眉", async () => {
  let toggles = 0;
  const hosted = render(
    <CrystalBoxCard
      payload={pointCard}
      host={{ fullscreen: { active: false, toggle: () => (toggles += 1) } }}
    />,
  );
  await click(labelled(hosted.container, "全屏"));
  expect(toggles).toBe(1);
  expect(hosted.container.querySelector("article")?.getAttribute("role")).toBeNull();
  hosted.rerender(
    <CrystalBoxCard
      payload={pointCard}
      host={{ fullscreen: { active: true, toggle: () => (toggles += 1) } }}
    />,
  );
  const active = hosted.container.querySelector("article")!;
  expect(active.getAttribute("role")).toBeNull();
  expect(active.className).not.toContain("fixed");
  await click(labelled(hosted.container, "退出全屏"));
  expect(toggles).toBe(2);
  await pressEscape();
  expect(toggles).toBe(2);
  cleanup();

  // A surface that cannot go full screen offers no button for it.
  const fixed = renderHtml(
    <CrystalBoxCard payload={pointCard} host={{ fullscreen: { active: false } }} />,
  );
  expect(fixed).not.toContain("全屏");

  const changes: boolean[] = [];
  const tile = render(
    <CrystalBoxCard
      payload={pointCard}
      variant="tile"
      expanded
      onExpandedChange={(next) => changes.push(next)}
      host={recorder().host}
    />,
  );
  const expanded = tile.container.querySelector("article")!;
  expect(expanded.getAttribute("role")).toBe("dialog");
  expect(expanded.querySelector("h2")?.textContent).toBe("在职人数（按组织）");
  expect(expanded.querySelector('[aria-label="查询控件"]')).not.toBeNull();
  await pressEscape();
  await click(labelled(tile.container, "退出全屏"));
  expect(changes).toEqual([false, false]);
});

test("所有查询控件都是卡片自己的浮层：整张卡片没有任何原生 select 或月份输入", async () => {
  const { host } = recorder({
    dimensions,
    orgDirectory,
    orgHierarchy: ["org_name", "dept_name"],
    availableMetrics: [{ id: "leave_rate", title: "离职率" }],
    listDimensionValues: async () => ["Org A"],
  });
  const { container } = render(
    <CrystalBoxCard payload={{ ...sortedCard, param_defs: regroupable.param_defs }} host={host} />,
  );
  for (const [label, popupLabel] of [
    ["全部可见组织", "选择组织范围"],
    ["观察时点", "选择观察时点"],
    ["对比", "选择对比方式"],
    ["分组", "选择分组维度"],
    ["添加筛选", "添加筛选"],
    ["排序", "排序与前 N 项"],
    ["指标", "增减指标"],
  ] as const) {
    const menu = await openPill(container, label, popupLabel);
    expect(menu.className).toContain("pa-popup-surface");
    expect(
      document.querySelectorAll('select, input[type="month"], input[type="date"]').length,
    ).toBe(0);
    await pressEscape();
    expect(popupOpen(popupLabel)).toBe(false);
  }
});
