import { describe, expect, test } from "bun:test";
import type { CapabilityMapDto, CatalogDto } from "@pa/semantic";
import {
  buildCapabilityGraph,
  COLUMN_GAP,
  filterPublicCapabilityComponents,
  highlightFor,
  LANE_LABEL_OFFSET,
  NODE_GAP,
  NODE_HEIGHT,
  NODE_WIDTH,
  visibleCapabilityEdges,
} from "./capability_layout";

function sampleCatalogAndMap(): {
  catalog: Pick<CatalogDto, "measures" | "dimensions">;
  map: CapabilityMapDto;
} {
  const catalog: Pick<CatalogDto, "measures" | "dimensions"> = {
    measures: [
      {
        id: "active_headcount",
        title: "在职人数",
        description: "月末在职人数",
        domain: "workforce_structure",
        format: "integer",
        decimals: 0,
        value_basis: "bucket_end",
        capabilities: {},
        drilldown_available: true,
        feasibility: {
          monthly: true,
          year_scoped: false,
          explicit: false,
          calendar: true,
          dimensions: ["organization_name", "job_family"],
          incompatible_dimensions: [],
        },
        formula: "月末在职人数",
        guards: [],
        incompatible_dimensions: [],
        sensitivity: "public",
      },
      {
        id: "hire_count",
        title: "入职人数",
        description: "入职员工数",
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
        formula: "入职员工数",
        guards: [],
        incompatible_dimensions: [],
        sensitivity: "public",
      },
    ],
    dimensions: [
      {
        id: "organization_name",
        title: "组织",
        description: "一级组织",
        type: "string",
        dimension_group: "organization",
        numeric_filterable: false,
        hierarchies: [],
      },
      {
        id: "job_family",
        title: "职族",
        description: "岗位职族",
        type: "string",
        dimension_group: "job_and_level",
        numeric_filterable: false,
        hierarchies: [],
      },
    ],
  };

  const map: CapabilityMapDto = {
    dimension_groups: [
      {
        id: "organization",
        title: "组织与部门",
        description: "组织维度",
        members: ["organization_name"],
        member_count: 1,
      },
      {
        id: "job_and_level",
        title: "岗位与职级",
        description: "岗位维度",
        members: ["job_family"],
        member_count: 1,
      },
      {
        id: "internal_only",
        title: "仅内部技术维度组",
        description: "不含公开成员",
        members: ["internal_secret_dim"],
        member_count: 1,
      },
    ],
    domains: [
      {
        id: "workforce_structure",
        title: "人员规模与结构",
        description: "规模指标域",
        members: ["active_headcount"],
        member_count: 1,
      },
      {
        id: "workforce_movement",
        title: "人员流动",
        description: "流动指标域",
        members: ["hire_count"],
        member_count: 1,
      },
      {
        id: "empty_domain",
        title: "   ",
        description: "缺少业务标题",
        members: ["active_headcount"],
        member_count: 1,
      },
    ],
    datasets: [
      {
        id: "employee_snapshot",
        title: "员工月末快照",
        time_source: "workforce",
        dimensions: ["organization_name", "job_family"],
        measures: ["active_headcount"],
        member_count: 3,
      },
      {
        id: "employee_hire",
        title: "入职记录",
        time_source: "workforce",
        dimensions: ["organization_name"],
        measures: ["hire_count"],
        member_count: 2,
      },
      {
        id: "workforce_exposure",
        title: "在职人月中间表",
        time_source: "workforce",
        dimensions: [],
        measures: ["internal_exposure_metric"],
        member_count: 1,
      },
    ],
  };

  return { catalog, map };
}

describe("capability_layout", () => {
  test("严格过滤无业务标题或无公开成员的组件", () => {
    const { catalog, map } = sampleCatalogAndMap();
    const filtered = filterPublicCapabilityComponents(catalog, map);

    expect(filtered.dimensionGroups.map((g) => g.id)).toEqual(["organization", "job_and_level"]);
    expect(filtered.domains.map((d) => d.id)).toEqual([
      "workforce_structure",
      "workforce_movement",
    ]);
    expect(filtered.datasets.map((d) => d.id)).toEqual(["employee_snapshot", "employee_hire"]);
  });

  test("按三泳道居中分层坐标布局并生成画布内泳道标题坐标", () => {
    const { catalog, map } = sampleCatalogAndMap();
    const graph = buildCapabilityGraph(catalog, map);

    expect(graph.laneLabels).toHaveLength(3);
    expect(graph.laneLabels.map((l) => l.position.x)).toEqual([
      0,
      NODE_WIDTH + COLUMN_GAP,
      2 * (NODE_WIDTH + COLUMN_GAP),
    ]);

    const firstDimPos = graph.positions.get("dimension_group:organization");
    const secondDimPos = graph.positions.get("dimension_group:job_and_level");
    expect(firstDimPos).toEqual({ x: 0, y: 0 });
    expect(secondDimPos).toEqual({ x: 0, y: NODE_HEIGHT + NODE_GAP });
    expect(graph.laneLabels[0]?.position).toEqual({ x: 0, y: -LANE_LABEL_OFFSET });
  });

  test("highlightFor 高亮相连子图并在选中数据来源时展开属性边", () => {
    const { catalog, map } = sampleCatalogAndMap();
    const graph = buildCapabilityGraph(catalog, map);

    // 未选中时仅展示绑定边，不展示 dataset->dimension_group 的属性边
    const defaultVisible = visibleCapabilityEdges(graph.edges, null);
    expect(defaultVisible.every((edge) => edge.kind === "binding")).toBe(true);

    // 选中员工月末快照节点，相连指标域与关联维度组均被点亮
    const highlight = highlightFor(graph.edges, "dataset:employee_snapshot");
    expect(highlight).not.toBeNull();
    expect(highlight?.nodes.has("dataset:employee_snapshot")).toBe(true);
    expect(highlight?.nodes.has("domain:workforce_structure")).toBe(true);
    expect(highlight?.nodes.has("dimension_group:organization")).toBe(true);
    expect(highlight?.nodes.has("dimension_group:job_and_level")).toBe(true);
    expect(highlight?.nodes.has("domain:workforce_movement")).toBe(false);

    const visibleWhenSelected = visibleCapabilityEdges(graph.edges, highlight);
    expect(
      visibleWhenSelected.some(
        (edge) => edge.id === "attribute:employee_snapshot->dimension_group:organization",
      ),
    ).toBe(true);
  });

  test("不同泳道节点数不一致时自动垂直居中对齐泳道节点与泳道标题", () => {
    const { catalog, map } = sampleCatalogAndMap();
    const [firstDomain] = map.domains;
    expect(firstDomain).toBeDefined();
    if (!firstDomain) return;
    const singleDomainMap: CapabilityMapDto = {
      ...map,
      domains: [firstDomain],
    };
    const graph = buildCapabilityGraph(catalog, singleDomainMap);

    // 维度组泳道 2 个节点总高 = 2*88 + 32 = 208；指标域泳道 1 个节点高 88 -> top = (208 - 88) / 2 = 60
    const expectedCenterTop = (2 * NODE_HEIGHT + NODE_GAP - NODE_HEIGHT) / 2;
    expect(graph.positions.get("domain:workforce_structure")).toEqual({
      x: NODE_WIDTH + COLUMN_GAP,
      y: expectedCenterTop,
    });
    expect(graph.laneLabels[1]?.position).toEqual({
      x: NODE_WIDTH + COLUMN_GAP,
      y: expectedCenterTop - LANE_LABEL_OFFSET,
    });
  });
});
