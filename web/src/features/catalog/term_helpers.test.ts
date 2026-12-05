import { describe, expect, test } from "bun:test";
import type { BusinessTermDto, CatalogDto } from "@pa/semantic";
import {
  ALL_FILTER,
  filterBusinessTerms,
  filterCatalogDimensions,
  filterCatalogMeasures,
  formatTermAliases,
  orderDimensionValues,
  parseFormulaTokens,
  parseTermAliases,
  resolveTermMembers,
} from "./term_helpers";

function createSampleCatalog(): CatalogDto {
  return {
    domains: [
      {
        id: "workforce_movement",
        title: "人员流动",
        description: "入离职与流动率分析",
        time_source: "workforce",
        synonyms: ["离职率", "Turnover"],
      },
      {
        id: "workforce_structure",
        title: "人员规模与结构",
        description: "在职人数与FTE分析",
        time_source: "workforce",
        synonyms: ["Headcount"],
      },
    ],
    measures: [
      {
        id: "hire_count",
        title: "入职人数",
        description: "所选期间新增雇佣关系的员工人数。",
        domain: "workforce_movement",
        format: "integer",
        decimals: 0,
        value_basis: "whole_bucket",
        capabilities: {},
        drilldown_available: true,
        feasibility: {
          monthly: true,
          year_scoped: false,
          explicit: false,
          calendar: true,
          dimensions: ["organization_name"],
          incompatible_dimensions: [],
        },
        formula: "所选期间新增雇佣关系的员工人数。",
        guards: [],
        incompatible_dimensions: [],
        sensitivity: "public",
      },
      {
        id: "monthly_hire_rate",
        title: "月度入职率",
        description: "所选月份入职人数除以同月平均人员规模。",
        domain: "workforce_movement",
        format: "percent",
        decimals: 1,
        value_basis: "whole_bucket",
        capabilities: {},
        drilldown_available: true,
        feasibility: {
          monthly: true,
          year_scoped: false,
          explicit: false,
          calendar: true,
          dimensions: ["organization_name"],
          incompatible_dimensions: [],
        },
        formula: "（入职人数 ÷ 在职人月）",
        guards: [],
        incompatible_dimensions: [],
        sensitivity: "public",
      },
    ],
    dimensions: [
      {
        id: "organization_name",
        title: "组织",
        description: "员工所属的一级组织。",
        type: "string",
        dimension_group: "organization",
        numeric_filterable: false,
        hierarchies: [],
      },
    ],
    dimension_groups: [
      {
        id: "organization",
        title: "组织与部门",
        description: "组织架构属性",
      },
    ],
    hierarchies: [],
    org_scope: {
      primary: { dimension: "organization_name", title: "组织" },
    },
    org_directory: { organizations: ["研发中心"], departments: [] },
    as_of_month: "2026-06",
    time_context: {},
    business_terms: [],
  };
}

describe("term_helpers", () => {
  test("parseTermAliases 支持中英文逗号、顿号、分号与换行分隔并自动去重", () => {
    expect(
      parseTermAliases("核心骨干、高潜人才，高绩效; Key Talent；核心骨干\nA类员工,  "),
    ).toEqual(["核心骨干", "高潜人才", "高绩效", "Key Talent", "A类员工"]);
    expect(parseTermAliases("   ")).toEqual([]);
    expect(formatTermAliases(["高潜", "骨干"])).toBe("高潜、骨干");
  });

  test("resolveTermMembers 准确区分生效成员与已下线成员并生成目录跳转链接", () => {
    const catalog = createSampleCatalog();
    const term: Pick<BusinessTermDto, "members" | "member_status"> = {
      members: ["hire_count", "organization_name", "legacy_metric", "restricted_metric"],
      member_status: {
        hire_count: "active",
        organization_name: "active",
        legacy_metric: "offline",
        restricted_metric: "active",
      },
    };

    const resolved = resolveTermMembers(term, catalog);
    expect(resolved).toEqual([
      {
        id: "hire_count",
        title: "入职人数",
        kind: "measure",
        status: "active",
        href: "/catalog?tab=metrics&item=hire_count",
      },
      {
        id: "organization_name",
        title: "组织",
        kind: "dimension",
        status: "active",
        href: "/catalog?tab=dimensions&item=organization_name",
      },
      {
        id: "legacy_metric",
        title: "已下线成员",
        kind: "unknown",
        status: "offline",
        href: null,
      },
      {
        id: "restricted_metric",
        title: "受限成员",
        kind: "unknown",
        status: "active",
        href: null,
      },
    ]);
  });

  test("parseFormulaTokens 区分复合公式中的公开组件指标与内部辅助指标，并支持可用性保护表达式", () => {
    const catalog = createSampleCatalog();
    const [hireCount, hireRate] = catalog.measures;
    expect(hireCount).toBeDefined();
    expect(hireRate).toBeDefined();
    if (!hireCount || !hireRate) return;
    expect(parseFormulaTokens(hireCount, catalog.measures)).toBeNull();
    expect(parseFormulaTokens(hireRate, catalog.measures)).toEqual([
      { key: "member:hire_count#1", kind: "member", title: "入职人数", measureId: "hire_count" },
      { key: "op:÷#1", kind: "operator", text: "÷" },
      { key: "internal:在职人月#1", kind: "internal", title: "在职人月" },
    ]);

    const guarded = parseFormulaTokens(
      {
        description: "带可用性保护的比率",
        formula: "入职人数（在职人月大于零时）",
      },
      catalog.measures,
    );
    expect(guarded?.map((t) => [t.kind, t.kind === "operator" ? t.text : t.title])).toEqual([
      ["member", "入职人数"],
      ["operator", "（"],
      ["internal", "在职人月"],
      ["operator", "大于零时"],
      ["operator", "）"],
    ]);
  });

  test("orderDimensionValues 保留维度声明的 value_order 顺序并将未声明值追加在末尾", () => {
    const raw = ["5年以上", "1年以内", "未知区间", "1-3年", "3-5年"];
    const ordered = orderDimensionValues(raw, ["1年以内", "1-3年", "3-5年", "5年以上"]);
    expect(ordered).toEqual(["1年以内", "1-3年", "3-5年", "5年以上", "未知区间"]);
  });

  test("目录筛选支持按分组、中文业务标题与同义词检索", () => {
    const catalog = createSampleCatalog();
    expect(filterCatalogMeasures(catalog, ALL_FILTER, "Turnover").map((m) => m.id)).toEqual([
      "hire_count",
      "monthly_hire_rate",
    ]);
    expect(filterCatalogMeasures(catalog, "workforce_structure", "").length).toBe(0);
    expect(filterCatalogDimensions(catalog, "organization", "一级组织").map((d) => d.id)).toEqual([
      "organization_name",
    ]);

    const terms: BusinessTermDto[] = [
      {
        id: "t1",
        name: "主动流动",
        definition: "员工主动离职引发的人员变化",
        context: "用于月度复盘",
        aliases: ["自离", "Voluntary"],
        members: ["hire_count"],
        member_status: { hire_count: "active" },
        archived_at: null,
        updated_at: "2026-06-01T00:00:00Z",
      },
    ];
    expect(filterBusinessTerms(terms, catalog, "自离")).toHaveLength(1);
    expect(filterBusinessTerms(terms, catalog, "入职人数")).toHaveLength(1);
    expect(filterBusinessTerms(terms, catalog, "不存在")).toHaveLength(0);
  });
});
