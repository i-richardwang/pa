import { describe, expect, test } from "bun:test";
import type { CrystalBoxPayload, WorkspaceSource } from "@pa/kernel/protocol";
import { dimensionsForCard, nextDrillDimension, upsertViewFilter } from "./dimension_catalog";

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
