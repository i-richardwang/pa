import type {
  CrystalBoxPayload,
  CrystalDimensionOption,
  KernelOrgDirectoryView,
} from "@pa/kernel/protocol";
import type { CardHost, ViewEditPatch } from "../src/card_host.ts";
import { act, fireEvent } from "./_dom.ts";

export const base: CrystalBoxPayload = {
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

export const derived: CrystalBoxPayload = {
  ...base,
  trust_badge: "derived",
  diff: {
    base: { id: "headcount_by_org", version: "3", title: "在职人数（按组织）" },
    changed: true,
    summary: "基于「在职人数（按组织） v3」派生 · 仅变更 1 处",
    changes: [
      {
        change: "added",
        category: "filter",
        node_id: "p5_only",
        description: "+ 新增限定条件：「职级」等于“P5”",
      },
    ],
    unchanged_steps: 2,
  },
};

export const pointCard: CrystalBoxPayload = {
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
export const regroupable: CrystalBoxPayload = {
  ...pointCard,
  param_defs: [
    ...pointCard.param_defs,
    { name: "by", type: "dimensions", title: "分组维度", default: ["org_name"] },
  ],
};

export const trend: CrystalBoxPayload = {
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

export const wide: CrystalBoxPayload = {
  ...pointCard,
  rows: Array.from({ length: 16 }, (_, i) => ({
    org_name: { value: `分组 ${i}` },
    headcount: i ? { value: i } : { value: 987654, suppressed: true },
    leave_rate: { value: i / 100 },
  })),
};

export const asTable = (payload: CrystalBoxPayload): CrystalBoxPayload => ({
  ...payload,
  view_spec: { ...payload.view_spec, presentation: { default_view: "table" } },
});

export const dimensions: CrystalDimensionOption[] = [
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

export const orgDirectory: KernelOrgDirectoryView = {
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

export const button = (scope: ParentNode, text: string) => {
  const found = Array.from(scope.querySelectorAll("button")).find((b) =>
    b.textContent?.includes(text),
  );
  if (!found) throw new Error(`button ${text} not found`);
  return found;
};

const controls = (scope: ParentNode) =>
  Array.from(scope.querySelectorAll<HTMLButtonElement>('[aria-label="查询控件"] button'));
/** Whether the view is set to something of this name, so that a chip of its own shows it. */
export const hasPill = (scope: ParentNode, label: string) =>
  controls(scope).some((b) => b.querySelector("span")?.textContent === label);

/** A control chip, found by the name it gives before its value. */
export const pill = (scope: ParentNode, label: string) => {
  const found = controls(scope).find((b) => b.querySelector("span")?.textContent === label);
  if (!found) throw new Error(`pill ${label} not found`);
  return found;
};

export const popup = (label: string) => {
  const found = document.querySelector<HTMLElement>(`[role="dialog"][aria-label="${label}"]`);
  if (!found) throw new Error(`popup ${label} not open`);
  return found;
};
export const popupOpen = (label: string) =>
  document.querySelector(`[role="dialog"][aria-label="${label}"]`) !== null;

export const labelled = (scope: ParentNode, label: string) => {
  const found = scope.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  if (!found) throw new Error(`${label} not found`);
  return found;
};

/** One button whose whole text is `text`. */
export const exact = (scope: ParentNode, text: string) => {
  const found = Array.from(scope.querySelectorAll("button")).find((b) => b.textContent === text);
  if (!found) throw new Error(`button ${text} not found`);
  return found;
};

// 点击后让出一拍，宿主的异步应答（候选值、官方指标）在同一个 act 里落定。
export const click = (target: Element) =>
  act(async () => {
    fireEvent.click(target);
    await new Promise<void>((done) => setTimeout(done, 0));
  });
export const type = (target: Element, value: string) =>
  act(() => {
    fireEvent.change(target, { target: { value } });
  });
export const pressEscape = () =>
  act(() => {
    fireEvent.keyDown(document.body, { key: "Escape" });
  });

/** Opens the panel of a condition: from its chip, or from 「添加」 while it is not set. */
export async function openPill(scope: ParentNode, label: string, popupLabel: string) {
  if (hasPill(scope, label)) await click(pill(scope, label));
  else {
    await click(pill(scope, "添加"));
    await click(button(popup("添加条件"), label));
  }
  return popup(popupLabel);
}

/** Opens a menu by its label and gives its entries by name. */
export async function openMenu(scope: ParentNode, label: string) {
  await click(labelled(scope, label));
  const menu = document.querySelector<HTMLElement>(`[role="menu"][aria-label="${label}"]`);
  if (!menu) throw new Error(`menu ${label} not open`);
  return menu;
}

/** An action of the card's header, which names two of them, and lists the rest unless it is one. */
export async function choose(scope: ParentNode, name: string) {
  const alone = scope.querySelector(`button[aria-label="${name}"]`);
  if (alone) return click(alone);
  await click(exact(await openMenu(scope, "更多操作"), name));
}

const PICKER = '[aria-label^="切换指标"]';
/** The measure on stage, by the picker that says so. */
export const measureOf = (scope: ParentNode) => scope.querySelector(PICKER)?.textContent;
export async function pickMeasure(scope: ParentNode, title: string) {
  const picker = scope.querySelector(PICKER);
  if (!picker) throw new Error("measure picker not found");
  await click(exact(await openMenu(scope, picker.getAttribute("aria-label")!), title));
}

/** One of the presentations a result can be switched to. */
export const presentation = (scope: ParentNode, name: string) =>
  labelled(labelled(scope, "视图切换"), name) as HTMLButtonElement;

export function recorder(host: CardHost = {}) {
  const patches: ViewEditPatch[] = [];
  return { patches, host: { ...host, edit: (patch: ViewEditPatch) => void patches.push(patch) } };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}
