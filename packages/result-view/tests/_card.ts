import {
  isMultiClockStructure,
  type CanonicalHybridStep,
  type CanonicalHybridUnit,
  type CrystalBoxPayload,
  type CrystalDimensionOption,
  type DefinitionDiff,
  type KernelOrgDirectoryView,
  type MetricUse,
  type PlotSpec,
  type RankingConflict,
} from "@pa/kernel/protocol";
import { type CardHost, type CardVisit, cardVisit, type ViewEditPatch } from "../src/card_host.ts";
import type { DrillHistoryEntry } from "../src/view_edit.ts";
import { act, fireEvent } from "./_dom.ts";
import { cardOf, column, define, figure, leaf, literal, op, read, rows, step } from "./_reading.ts";

export const headcountPair = {
  current: { key: "headcount", title: "在职人数" },
  reference: { key: "headcount", title: "在职人数" },
};
export const ratePair = {
  current: { key: "leave_rate", title: "离职率" },
  reference: { key: "leave_rate", title: "离职率" },
};

const staff = rows("base", [
  read(
    "base",
    "员工月末快照",
    "观察月末",
    op("=", column("用工类型", "employment_type"), literal("正式员工")),
  ),
]);
/** One column of the metric the card shows, which summarizes the same rows for each of them. */
const columnUse = (key: string, title: string, extra: Parameters<typeof figure>[2]): MetricUse => {
  const at = `by_org.${key}`;
  const figures = { [at]: figure(title, staff, { site: { step: "by_org", title }, ...extra }) };
  return {
    key,
    unit_id: "headcount_by_org",
    version: "3",
    title: "在职人数（按组织）",
    status: "certified",
    measure_key: key,
    measure_title: title,
    bound_args: { level: { title: "职级", type: "string", value: "P5" } },
    by: [{ column: "org_name", title: "组织" }],
    site: { step: "headcount" },
    reading: define([{ key, title, formula: leaf({ figures }, at) }], {
      figures,
      rows: [staff],
      org_context: "在职时点组织",
    }),
  };
};
/** The metric behind the card, as its author keeps it. */
export const recipe: CanonicalHybridUnit = {
  id: "headcount_by_org",
  title: "在职人数（按组织）",
  version: "3",
  status: "certified",
  space: "certified",
  params: [{ name: "level", type: "string", title: "职级", default: "P5" }],
  steps: [
    { id: "base", op: "scan", source: "staff", time: "at(clock)" },
    {
      id: "by_org",
      label: "按组织汇总",
      op: "aggregate",
      from: "base",
      by: ["org_name"],
      measures: {
        headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" },
        leave_rate: { op: "avg", column: "is_leaver", title: "离职率" },
      },
    },
  ],
  output: "by_org",
};

export const base: CrystalBoxPayload = {
  run_id: "run-1",
  view_spec: {
    id: "view_00000000",
    title: "在职人数（按组织）",
    space: "official",
    group_by: ["org_name"],
    metrics: [{ unit_id: "headcount_by_org", version: "3" }],
  },
  trust_badge: "certified",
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
      drilldown: { kind: "records", dimensions: ["org_name"] },
      quantity: "stock",
      suppressible: true,
    },
    {
      key: "leave_rate",
      title: "离职率",
      scalar: "number",
      role: "measure",
      drilldown: { kind: "records", dimensions: ["org_name"] },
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
    suppressed_cell_count: 2,
  },
  reading: cardOf(
    columnUse("headcount", "在职人数", {}),
    columnUse("leave_rate", "离职率", { fn: "avg", of: column("是否离职", "is_leaver") }),
  ),
  run_facts: {
    bound_params: {},
    clock_points: ["2026-09", "2026-10"],
    watermarks: [{ source_id: "staff", source_title: "员工月末快照", through: "2026-11" }],
    view_filters: [],
    gates: [
      {
        kind: "censored",
        columns: ["headcount"],
        amount: 18,
        unit: "month",
        k: 2,
        excluded: [
          { clock_label: "2026-09", count: 2 },
          { clock_label: "2026-10", count: 3 },
        ],
      },
    ],
  },
};

/** The same card, each of its columns called as `extra` has it. */
export const calledWith = (
  payload: CrystalBoxPayload,
  extra: Partial<MetricUse>,
): CrystalBoxPayload => ({
  ...payload,
  reading: cardOf(...Object.values(payload.reading.uses).map((use) => ({ ...use, ...extra }))),
});

const [scan, byOrg] = recipe.steps;
/** Keeps P5 only, under the name the official metric gives its measure. */
export const p5Diff: DefinitionDiff = {
  base: { id: "headcount_by_org", version: "3", title: "在职人数（按组织）" },
  head: { id: "m_0a1b2c3d", version: "1", title: "P5 在职人数" },
  equivalence: "calculation",
  changes: [
    {
      part: "rows",
      after: step("p5_only", {
        r: "filter",
        where: op("=", column("职级", "job_level"), literal("P5")),
      }),
      step: { step: "p5_only" },
      affects: [
        { measure: "headcount", name_kept: true },
        { measure: "headcount", figure: "by_org.headcount", name_kept: true },
      ],
    },
  ],
  labels: {
    base: { headcount: "在职人数", "by_org.headcount": "在职人数" },
    head: { headcount: "在职人数", "by_org.headcount": "在职人数" },
  },
  steps: [
    {
      site: { step: "by_org", title: "按组织汇总" },
      before: byOrg!,
      after: { ...byOrg!, from: "p5_only" } as CanonicalHybridStep,
    },
    {
      site: { step: "p5_only", title: "只看 P5" },
      after: {
        id: "p5_only",
        label: "只看 P5",
        op: "filter",
        from: scan!.id,
        where: "job_level = 'P5'",
      },
    },
  ],
  unchanged_steps: 1,
  params: [],
  pins: [],
  metadata: [{ field: "title", before: "在职人数（按组织）", after: "P5 在职人数" }],
};

export const derived: CrystalBoxPayload = {
  ...calledWith(base, { status: "derived", unit_id: "m_0a1b2c3d", title: "P5 在职人数" }),
  trust_badge: "derived",
  diffs: [{ use_id: "headcount", unit_id: "m_0a1b2c3d", title: "P5 在职人数", diff: p5Diff }],
};

export const pointCard: CrystalBoxPayload = {
  ...base,
  clock: { kind: "point", at: "2026-11" },
  columns: [base.columns[1]!, base.columns[2]!, base.columns[3]!],
  rows: [
    { org_name: { value: "Org A" }, headcount: { value: 1200 }, leave_rate: { value: 0.042 } },
    { org_name: { value: "Org B" }, headcount: { value: 800 }, leave_rate: { value: 0.05 } },
  ],
  meta: { ...base.meta, clock_points: ["2026-11"], suppressed_cell_count: 0 },
  run_facts: { ...base.run_facts, clock_points: ["2026-11"], gates: [] },
};

/** The same card over a metric that accepts dynamic grouping, so its grouping can change. */
export const regroupable: CrystalBoxPayload = calledWith(pointCard, {
  grouping: { value: ["org_name"] },
  bound_args: {
    level: { title: "职级", type: "string", value: "P5" },
  },
});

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

/** The same card under a view that asks for a drawing, of `measure` alone where it names one. */
export const asChart = (payload: CrystalBoxPayload, measure?: string): CrystalBoxPayload => {
  const plot: PlotSpec | undefined = measure
    ? isMultiClockStructure(payload)
      ? { kind: "series", layers: [{ measure }] }
      : { kind: "rank", measure }
    : undefined;
  return {
    ...payload,
    view_spec: {
      ...payload.view_spec,
      presentation: { default_view: "chart", ...(plot && { plot }) },
    },
  };
};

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
  label === "调整查询"
    ? !!scope.querySelector('button[aria-label="调整查询"]')
    : controls(scope).some((b) => b.querySelector("span")?.textContent === label);

/** A control chip, found by the name it gives before its value. */
export const pill = (scope: ParentNode, label: string) => {
  if (label === "调整查询") return labelled(scope, label) as HTMLButtonElement;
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
  act(async () => {
    fireEvent.keyDown(document.body, { key: "Escape" });
  });

/** Opens the panel of a condition: from its chip, or from 「添加」 while it is not set. */
export async function openPill(scope: ParentNode, label: string, popupLabel: string) {
  if (hasPill(scope, label)) await click(pill(scope, label));
  else {
    await click(pill(scope, "调整查询"));
    await click(button(popup("调整查询"), label));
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

/** Opens the multi-measure PlotEditor popup from the stage picker button. */
export async function openPlotEditor(scope: ParentNode) {
  const picker = scope.querySelector(PICKER);
  if (!picker) throw new Error("plot editor trigger not found");
  const label = picker.getAttribute("aria-label")!;
  await click(picker);
  return popup(label);
}

/** One of the presentations a result can be switched to. */
export async function presentation(scope: ParentNode, name: string) {
  const trigger = labelled(scope, "显示方式");
  const form = trigger.querySelector("[data-form]")?.getAttribute("data-form");
  const menu = await openMenu(scope, "显示方式");
  if (name === "图表" && form) {
    const entry = menu.querySelector(`[data-action="form:${form}"]`);
    if (entry) return click(entry);
  }
  await click(exact(menu, name));
}
export async function displayOffers(scope: ParentNode) {
  const menu = await openMenu(scope, "显示方式");
  const labels = Array.from(menu.querySelectorAll("button"), (b) => b.textContent);
  await pressEscape();
  return labels;
}
export function recorder(host: CardHost = {}) {
  const patches: ViewEditPatch[] = [];
  let lastNextDrillPath: ((next: CrystalBoxPayload) => readonly DrillHistoryEntry[]) | undefined;
  return {
    patches,
    apply: (next: CrystalBoxPayload): CardVisit =>
      cardVisit(next, lastNextDrillPath ? lastNextDrillPath(next) : []),
    host: {
      ...host,
      edit: (
        patch: ViewEditPatch,
        _choose?: (conflict: RankingConflict) => void,
        nextDrillPath?: (next: CrystalBoxPayload) => readonly DrillHistoryEntry[],
      ) => {
        patches.push(patch);
        lastNextDrillPath = nextDrillPath;
      },
    },
  };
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
