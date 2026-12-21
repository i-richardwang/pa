import assert from "node:assert/strict";
import { test } from "node:test";
import { cardContext, cardSourceIds } from "../src/protocol/console.ts";
import type { CrystalBoxPayload } from "../src/protocol/card.ts";
import type { WorkspaceSource } from "../src/protocol/console.ts";

const SOURCES: WorkspaceSource[] = [
  {
    id: "employee_snapshot",
    title: "员工月末快照",
    role: "entity_state",
    privacy_tier: "governed_business",
    time_column: "period_month",
    time_grain: "month",
    watermark: "2026-11",
    columns: [
      { name: "employee_id", title: "员工编号", scalar: "string", identity: "entity_key" },
      {
        display_order: 1,
        name: "organization_name",
        title: "事业部（一级组织）",
        scalar: "string",
      },
      { hidden: true, name: "department_id", title: "部门编码", scalar: "string" },
      { hidden: true, name: "department_id_path", title: "部门路径", scalar: "string" },
      { display_order: 2, name: "department_name", title: "二级部门", scalar: "string" },
      {
        display_order: 3,
        name: "job_level_band",
        title: "职级",
        scalar: "string",
        ordered_values: ["初级", "中级", "高级"],
      },
      { name: "work_location", title: "工作地点", scalar: "string" },
      { name: "fte", title: "全职当量", scalar: "number", quantity: "stock" },
    ],
    withheld_columns: ["employee_name"],
  },
  {
    id: "employment_survival",
    title: "全局在职存续流",
    role: "entity_survival",
    privacy_tier: "governed_business",
    time_column: "period_month",
    time_grain: "month",
    watermark: "2026-11",
    columns: [{ name: "employee_id", title: "员工编号", scalar: "string", identity: "entity_key" }],
    withheld_columns: [],
  },
  {
    id: "q12_survey",
    title: "Q12 员工敬业度调研",
    role: "anonymous_survey",
    privacy_tier: "strict_anonymous",
    time_column: "survey_wave",
    time_grain: "quarter",
    watermark: "2026-09",
    safe_slice_dimensions: ["organization_name", "job_level_band"],
    columns: [
      {
        display_order: 1,
        name: "organization_name",
        title: "事业部（一级组织）",
        scalar: "string",
      },
      { display_order: 2, name: "department_name", title: "二级部门", scalar: "string" },
      {
        display_order: 3,
        name: "job_level_band",
        title: "职级",
        scalar: "string",
        ordered_values: ["初级", "中级", "高级"],
      },
      { name: "q01_score", title: "Q01", scalar: "number", quantity: "ordinal" },
    ],
    withheld_columns: [],
  },
];

type Card = Pick<CrystalBoxPayload, "effective_watermarks" | "columns">;
const card = (...sourceIds: string[]): Card => ({
  effective_watermarks: Object.fromEntries(sourceIds.map((id) => [id, "2026-11"])),
  columns: [],
});

test("卡片上下文按来源列给出可分组维度，跳过身份列、隐藏列与存续流，范围列只可筛选", () => {
  const payload = card("employee_snapshot", "employment_survival");
  assert.deepEqual(cardSourceIds(payload, SOURCES), ["employee_snapshot"]);
  const context = cardContext(payload, SOURCES);
  assert.deepEqual(
    context.dimensions.map((d) => [d.key, d.groupable]),
    [
      ["organization_name", true],
      ["department_name", true],
      ["job_level_band", true],
      ["work_location", true],
      ["fte", false],
    ],
  );
  assert.deepEqual(context.dimensions[2]?.ordered_values, ["初级", "中级", "高级"]);
  assert.equal(context.membership_only, false);
  assert.deepEqual(context.org_hierarchy, []);
});

test("多来源取公共列，严格匿名来源只留安全切片维度且只接受成员筛选", () => {
  const context = cardContext(card("employee_snapshot", "q12_survey"), SOURCES);
  assert.deepEqual(
    context.dimensions.map((d) => d.key),
    ["organization_name", "job_level_band"],
  );
  assert.ok(context.dimensions.every((d) => d.groupable));
  assert.equal(context.membership_only, true);
  // An anonymous source alone offers no measure column to range over either.
  assert.deepEqual(
    cardContext(card("q12_survey"), SOURCES).dimensions.map((d) => d.key),
    ["organization_name", "job_level_band"],
  );
});

const movement = (extra: Partial<WorkspaceSource> = {}): WorkspaceSource => ({
  id: "movement",
  title: "异动事件",
  role: "entity_event",
  privacy_tier: "governed_business",
  time_column: "event_date",
  time_grain: "day",
  watermark: "2026-11-30",
  columns: [
    { name: "employee_id", title: "员工编号", scalar: "string", identity: "entity_key" },
    { name: "event_date", title: "异动日期", scalar: "date" },
    { name: "hire_date", title: "入职日期", scalar: "date" },
    { name: "approved_at", title: "审批时间", scalar: "timestamp" },
    { name: "tenure_months", title: "司龄（月）", scalar: "number" },
    { hidden: true, name: "internal_seq", title: "内部序号", scalar: "number" },
    { name: "work_location", title: "工作地点", scalar: "string" },
  ],
  withheld_columns: [],
  ...extra,
});

test("数值、日期、时间戳列可做范围筛选，时间列、隐藏列与身份列除外", () => {
  const { dimensions } = cardContext(card("movement"), [movement()]);
  assert.deepEqual(dimensions[0], {
    key: "work_location",
    title: "工作地点",
    scalar: "string",
    groupable: true,
  });
  assert.deepEqual(
    dimensions
      .slice(1)
      .map((d) => [d.key, d.scalar, d.groupable])
      .toSorted(),
    [
      ["approved_at", "timestamp", false],
      ["hire_date", "date", false],
      ["tenure_months", "number", false],
    ],
  );
});

test("公共列须标量类型一致；任一来源声明不可分组则整列只可筛选", () => {
  const other = movement({
    id: "other",
    columns: [
      { name: "hire_date", title: "入职日期", scalar: "date" },
      { name: "approved_at", title: "审批时间", scalar: "string" },
      { name: "work_location", title: "工作地点", scalar: "string", groupable: false },
    ],
  });
  const { dimensions } = cardContext(card("movement", "other"), [movement(), other]);
  assert.deepEqual(
    dimensions.map((d) => [d.key, d.groupable]),
    [["hire_date", false]],
  );
});

test("组织层级取各来源中最长的一条", () => {
  const sources = [
    movement({ org_hierarchy: ["organization_name"] }),
    movement({ id: "deep", org_hierarchy: ["organization_name", "department_name", "team_name"] }),
  ];
  assert.deepEqual(cardContext(card("movement", "deep"), sources).org_hierarchy, [
    "organization_name",
    "department_name",
    "team_name",
  ]);
});

test("读不到卡片的某个来源时不提供任何维度；没有工作区来源时以卡片自己的维度列兜底", () => {
  assert.deepEqual(cardContext(card("employee_snapshot", "payroll"), SOURCES), {
    dimensions: [],
    org_hierarchy: [],
    membership_only: false,
  });
  const columns: Card["columns"] = [
    { key: "org_name", title: "组织", scalar: "string", role: "dimension", suppressible: false },
    {
      key: "level",
      title: "职级",
      scalar: "string",
      role: "dimension",
      suppressible: false,
      ordered_values: ["初级", "高级"],
    },
    { key: "headcount", title: "在职人数", scalar: "number", role: "measure", suppressible: true },
  ];
  assert.deepEqual(cardContext({ effective_watermarks: { staff: "2026-11" }, columns }, []), {
    dimensions: [
      { key: "org_name", title: "组织", scalar: "string", groupable: true },
      {
        key: "level",
        title: "职级",
        scalar: "string",
        groupable: true,
        ordered_values: ["初级", "高级"],
      },
    ],
    org_hierarchy: [],
    membership_only: false,
  });
});
