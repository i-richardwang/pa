import { describe, expect, test } from "bun:test";
import type { CrystalBoxPayload, WorkspaceSource } from "@pa/kernel/protocol";
import {
  dimensionsForCard,
  nextDrillDimension,
  orderedColumns,
  parseFilterBound,
  parseFilterBounds,
  upsertViewFilter,
} from "./dimension_catalog";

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

describe("dimension_catalog", () => {
  test("extracts Chinese groupable dimensions while skipping identity, technical IDs, and survival stream", () => {
    const dims = dimensionsForCard(
      {
        effective_watermarks: { employee_snapshot: "2026-11", employment_survival: "2026-11" },
        columns: [],
      } as Pick<CrystalBoxPayload, "effective_watermarks" | "columns">,
      SOURCES,
    );
    expect(dims.map((d) => d.key)).toEqual([
      "organization_name",
      "department_name",
      "job_level_band",
      "work_location",
    ]);
    expect(dims[2]?.ordered_values).toEqual(["初级", "中级", "高级"]);
  });

  test("intersects dimensions across multiple sources and respects strict_anonymous safe_slice_dimensions", () => {
    const dims = dimensionsForCard(
      {
        effective_watermarks: { employee_snapshot: "2026-11", q12_survey: "2026-09" },
        columns: [],
      } as Pick<CrystalBoxPayload, "effective_watermarks" | "columns">,
      SOURCES,
    );
    expect(dims.map((d) => d.key)).toEqual(["organization_name", "job_level_band"]);
  });

  test("resolves org drill-down hierarchy dynamically for both Demo and multi-tier enterprise schemas", () => {
    const demoDrill = nextDrillDimension(
      ["organization_name"],
      [
        { key: "organization_name", title: "事业部（一级组织）" },
        { key: "department_name", title: "二级部门" },
      ],
      [{ org_hierarchy: ["organization_name", "department_name"] }],
    );
    expect(demoDrill).toEqual({
      columnKey: "organization_name",
      nextKey: "department_name",
      nextTitle: "二级部门",
    });

    const enterpriseDims = [
      { key: "organization_name", title: "组织" },
      { key: "department_t1_name", title: "一级部门" },
      { key: "department_t2_name", title: "二级部门" },
    ];
    expect(
      nextDrillDimension(["organization_name"], enterpriseDims, [
        { org_hierarchy: enterpriseDims.map((d) => d.key) },
      ]),
    ).toEqual({
      columnKey: "organization_name",
      nextKey: "department_t1_name",
      nextTitle: "一级部门",
    });
    expect(
      nextDrillDimension(["department_t1_name"], enterpriseDims, [
        { org_hierarchy: enterpriseDims.map((d) => d.key) },
      ]),
    ).toEqual({
      columnKey: "department_t1_name",
      nextKey: "department_t2_name",
      nextTitle: "二级部门",
    });
    expect(
      nextDrillDimension(["department_t2_name"], enterpriseDims, [
        { org_hierarchy: enterpriseDims.map((d) => d.key) },
      ]),
    ).toBeUndefined();
  });

  test("upsertViewFilter creates eq for 1 value, in for multiple, and removes when empty", () => {
    expect(nextDrillDimension(["x"], [{ key: "y", title: "下级" }])).toBeUndefined();
    const kept = [
      { column: "a", op: "neq", value: 3 },
      { column: "a", op: "gte", value: 1 },
    ] as const;
    expect(upsertViewFilter(kept, "a", [])).toEqual([...kept]);
    const f1 = upsertViewFilter([], "work_location", ["上海"]);
    expect(f1).toEqual([{ column: "work_location", op: "eq", value: "上海" }]);
    const f2 = upsertViewFilter(f1, "job_level_band", ["高级", "专家"]);
    expect(f2).toEqual([
      { column: "work_location", op: "eq", value: "上海" },
      { column: "job_level_band", op: "in", values: ["高级", "专家"] },
    ]);
    const f3 = upsertViewFilter(f2, "work_location", []);
    expect(f3).toEqual([{ column: "job_level_band", op: "in", values: ["高级", "专家"] }]);
  });
});

describe("有序列的范围筛选", () => {
  const source = (extra: Partial<WorkspaceSource> = {}): WorkspaceSource => ({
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
    expect(orderedColumns([source()])).toEqual([
      { key: "hire_date", title: "入职日期", scalar: "date" },
      { key: "approved_at", title: "审批时间", scalar: "timestamp" },
      { key: "tenure_months", title: "司龄（月）", scalar: "number" },
    ]);
  });

  test("多个来源只保留标量类型一致的公共列，严格匿名来源不提供", () => {
    const other = source({
      id: "other",
      columns: [
        { name: "hire_date", title: "入职日期", scalar: "date" },
        { name: "approved_at", title: "审批时间", scalar: "string" },
      ],
    });
    expect(orderedColumns([source(), other]).map((c) => c.key)).toEqual(["hire_date"]);
    expect(orderedColumns([source({ privacy_tier: "strict_anonymous" })])).toEqual([]);
    expect(orderedColumns([])).toEqual([]);
  });

  test("边界值按列类型解析：日期保持字符串，非法输入不产生筛选值", () => {
    expect(parseFilterBound("number", " 12.5 ")).toBe(12.5);
    expect(parseFilterBound("number", "abc")).toBeUndefined();
    expect(parseFilterBound("number", "")).toBeUndefined();

    expect(parseFilterBound("date", "2026-10-01")).toBe("2026-10-01");
    expect(parseFilterBound("date", "2026-02-31")).toBeUndefined();
    expect(parseFilterBound("date", "2026-10")).toBeUndefined();
    expect(parseFilterBound("date", "20261001")).toBeUndefined();
    expect(parseFilterBound("date", "2026-10-01 08:00:00")).toBeUndefined();

    expect(parseFilterBound("timestamp", "2026-10-01")).toBe("2026-10-01");
    expect(parseFilterBound("timestamp", "2026-10-01T08:30")).toBe("2026-10-01 08:30:00");
    expect(parseFilterBound("timestamp", "2026-10-01 08:30:15")).toBe("2026-10-01 08:30:15");
    expect(parseFilterBound("timestamp", "2026-10-01 25:00:00")).toBeUndefined();
    expect(parseFilterBound("timestamp", "昨天")).toBeUndefined();
  });

  test("列表输入去重，任一项非法则整体无效", () => {
    expect(parseFilterBounds("date", "2026-10-01， 2026-10-02,2026-10-01")).toEqual([
      "2026-10-01",
      "2026-10-02",
    ]);
    expect(parseFilterBounds("number", "1, 2,")).toBeUndefined();
    expect(parseFilterBounds("date", "2026-10-01, 明天")).toBeUndefined();
  });
});
