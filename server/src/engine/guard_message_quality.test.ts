import { describe, expect, test } from "bun:test";
import type { CubeView, TimeContext } from "../ports/cube_gateway.js";
import { parseAnalysisSpec } from "../semantic_core/analysis_spec.js";
import {
  parseAnalysisDefinition,
  parseSemanticViewIntent,
} from "../semantic_core/semantic_analysis.js";
import { observationScopes } from "./catalog_document.js";
import { planTimeQuery } from "../test_support/planning.js";

const views: CubeView[] = [
  {
    name: "flow",
    title: "人员流动",
    meta: { time_source: "workforce", observation_scope: "统计范围" },
    dimensions: [
      { name: "flow.org", title: "组织", type: "string" },
      { name: "flow.year", title: "年", type: "number" },
    ],
    measures: [
      {
        name: "flow.active_employee_count",
        title: "在职人数",
        type: "number",
        meta: { time_contract: { aggregation: "last", window: "selected" } },
      },
      {
        name: "flow.hires",
        title: "入职人数",
        type: "number",
        meta: { time_contract: { aggregation: "sum", window: "selected" } },
      },
      {
        name: "flow.ytd_rate",
        title: "YTD主要事件率",
        type: "number",
        meta: { time_contract: { aggregation: "recompute", window: "year_to_date" } },
      },
      {
        name: "flow.share",
        title: "结构占比",
        type: "number",
        meta: { calculation_role: "structure_share" },
      },
    ],
  },
  {
    name: "hc",
    title: "编制",
    meta: { time_source: "hc", observation_scope: "统计范围" },
    dimensions: [],
    measures: [
      {
        name: "hc.plan",
        title: "编制数",
        type: "number",
        meta: { time_contract: { aggregation: "last", window: "selected" } },
      },
    ],
  },
];

const context: TimeContext = {
  dataAsOf: "2026-07",
  sources: {
    workforce: { actualThrough: "2026-07", availableThrough: "2026-07" },
    hc: { actualThrough: "2026-07", availableThrough: "2026-12", planThrough: "2026-12" },
  },
};

function errorMessage(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("测试规格应被护栏拒绝");
}

describe("拒绝文案", () => {
  test("canonical 分析规格错误有明确上下文", () => {
    expect(errorMessage(() => parseAnalysisSpec({ views: [] }))).toContain("分析规格无效");
    expect(
      errorMessage(() =>
        parseAnalysisSpec({
          views: [
            { id: "source", measures: ["flow.active_employee_count"], time: {} },
            {
              id: "combined",
              view_title: "派生",
              from: ["missing"],
              columns: [{ col: "active_employee_count", source: "missing" }],
            },
          ],
        }),
      ),
    ).toMatch(/引用的视图 missing 不存在/);
  });

  test("查询语义校验的错误信息给出具体的修改方法", () => {
    const cases = [
      () =>
        planTimeQuery(
          { measures: ["flow.active_employee_count"], dimensions: ["flow.year"] },
          {},
          context,
          views,
        ),
      () =>
        planTimeQuery(
          { measures: ["flow.active_employee_count"] },
          { cutoff: "2026-08" },
          context,
          views,
        ),
      () =>
        planTimeQuery(
          { measures: ["flow.hires"] },
          { range: { from: "2026-06", to: "2026-05" }, grain: "month" },
          context,
          views,
        ),
      () =>
        planTimeQuery(
          { measures: ["flow.ytd_rate"] },
          { range: { from: "2025-06", to: "2026-06" }, grain: "total" },
          context,
          views,
        ),
      () =>
        planTimeQuery(
          { measures: ["flow.ytd_rate"] },
          {
            cutoff: "2026-06",
            compare: [{ cutoff: "2025-06" }],
            grain: "total",
          },
          context,
          views,
        ),
    ];
    for (const run of cases) {
      expect(errorMessage(run)).toMatch(/请|必须|只能|删除|拆|改用|改为/);
    }
  });

  test("Agent 常见的错误写法，错误信息都指明具体改法", () => {
    const query = {
      measures: ["measure:active_employee_count"],
      time: { window: { kind: "current_month" as const } },
    };

    const parallel = errorMessage(() => parseAnalysisDefinition({ queries: [query, query] }));
    expect(parallel).toMatch(/query\.measures/);
    expect(parallel).toMatch(/derived\.joined/);
    expect(parallel).not.toMatch(/拆成多次 run_analysis 调用$/);

    expect(
      errorMessage(() =>
        parseAnalysisDefinition({
          query,
          derived: {
            view_title: "结果",
            columns: [
              { source: "joined", member: "measure:active_employee_count", as: "headcount" },
            ],
          },
        }),
      ),
    ).toMatch(/没有声明 derived\.joined/);

    expect(
      errorMessage(() =>
        parseSemanticViewIntent({
          type: "table",
          columns: ["time", "measure:active_employee_count"],
        }),
      ),
    ).toMatch(/列轴|分类通道/);

    expect(
      errorMessage(() =>
        parseSemanticViewIntent({ type: "bar", series: ["dimension:organization_name"] }),
      ),
    ).toMatch(/指标通道/);
    expect(
      errorMessage(() =>
        parseSemanticViewIntent({ type: "bar", category: "measure:active_employee_count" }),
      ),
    ).toMatch(/分类通道/);

    expect(() => parseAnalysisDefinition({ query })).not.toThrow();
    expect(() =>
      parseSemanticViewIntent({ type: "table", columns: ["time", "dimension:org"] }),
    ).not.toThrow();
    expect(() =>
      parseSemanticViewIntent({ type: "bar", category: "dimension:org", series: ["measure:x"] }),
    ).not.toThrow();
  });

  test("没有可见视图时，错误信息指明是权限问题", () => {
    const message = errorMessage(() => observationScopes([]));
    expect(message).toMatch(/没有可见数据视图.*查询参数无需修改.*管理员/);
  });
});
