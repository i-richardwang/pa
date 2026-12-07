import { describe, expect, test } from "bun:test";
import type { CatalogDto, SemanticQuery, Wave } from "@pa/semantic";
import { timeOptionReason } from "./draft";
import {
  currentComparisonOption,
  defaultCustomComparisonRange,
  formatComparisonLabel,
  formatTimeSummary,
  summarizeResolvedTime,
} from "#/ui/kit/time_presentation";
import { defaultTimeForKind } from "./time_helpers";

const WAVES: Wave[] = [
  { id: "w1", date: "2025-06-01", title: "2025 H1 调研" },
  { id: "w2", date: "2025-12-01", title: "2025 H2 调研" },
  { id: "w3", date: "2026-06-01", title: "2026 H1 调研" },
];

const MOCK_CATALOG: CatalogDto = {
  domains: [
    { id: "org", title: "组织", description: "组织指标", time_source: "cal" },
    { id: "survey", title: "调研", description: "调研指标", time_source: "obs" },
  ],
  measures: [
    {
      id: "headcount",
      title: "在职人数",
      description: "期末人数",
      domain: "org",
      format: "integer",
      decimals: 0,
      value_basis: "bucket_end",
      capabilities: { percent_of_total: true },
      drilldown_available: true,
      feasibility: {
        monthly: false,
        year_scoped: false,
        explicit: false,
        calendar: true,
        dimensions: ["org_name"],
        incompatible_dimensions: [],
      },
      formula: "count()",
      guards: [],
      incompatible_dimensions: [],
      sensitivity: "public",
    },
    {
      id: "monthly_only",
      title: "月度招聘",
      description: "按月指标",
      domain: "org",
      format: "integer",
      decimals: 0,
      value_basis: "whole_bucket",
      capabilities: {},
      drilldown_available: false,
      feasibility: {
        monthly: true,
        year_scoped: false,
        explicit: false,
        calendar: true,
        dimensions: ["org_name"],
        incompatible_dimensions: [],
      },
      formula: "count()",
      guards: [],
      incompatible_dimensions: [],
      sensitivity: "public",
    },
    {
      id: "engagement",
      title: "敬业度",
      description: "调研得分",
      domain: "survey",
      format: "decimal",
      decimals: 1,
      value_basis: "whole_bucket",
      capabilities: {},
      drilldown_available: false,
      feasibility: {
        monthly: false,
        year_scoped: false,
        explicit: true,
        calendar: false,
        dimensions: ["org_name"],
        incompatible_dimensions: [],
      },
      formula: "avg()",
      guards: [],
      incompatible_dimensions: [],
      sensitivity: "public",
    },
  ],
  dimensions: [
    {
      id: "org_name",
      title: "组织",
      description: "组织名称",
      type: "string",
      dimension_group: "g1",
      numeric_filterable: false,
      hierarchies: [],
    },
  ],
  dimension_groups: [{ id: "g1", title: "基本", description: "基本维度" }],
  hierarchies: [],
  org_scope: { primary: { dimension: "org_name", title: "组织" } },
  org_directory: { organizations: [], departments: [] },
  as_of_month: "2026-08",
  time_context: {
    cal: { actualThrough: "2026-08", availableThrough: "2026-08" },
    obs: { actualThrough: "2026-06", availableThrough: "2026-06", occurrences: WAVES },
  },
  business_terms: [],
};

describe("TimeBar pure helpers", () => {
  test("seeds custom comparison from the board range or Explore's prior year", () => {
    const time = { kind: "range", from: "2026-01", to: "2026-06", grain: "month" } as const;
    expect(defaultCustomComparisonRange(time, "2026-08", "board_range")).toEqual({
      from: "2026-01",
      to: "2026-06",
    });
    expect(defaultCustomComparisonRange(time, "2026-08", "prior_year")).toEqual({
      from: "2025-01",
      to: "2025-06",
    });
  });

  test("labels named and custom comparisons", () => {
    const latest = { kind: "latest_month", compare: "previous_year" } as const;
    expect(currentComparisonOption(latest)).toBe("previous_year");
    expect(formatComparisonLabel(latest)).toBe("对比去年同月");
    expect(summarizeResolvedTime(latest, "2026-09")).toContain("对比 2025年9月");
    expect(
      formatComparisonLabel(
        { kind: "latest_month", compare: { kind: "custom", from: "2025-09", to: "2025-09" } },
        "board",
      ),
    ).toBe("对比 2025年9月");
  });

  test("formats time summaries and resolved previews for calendar and observation specs", () => {
    expect(formatTimeSummary({ kind: "latest_month" }, { anchor: "2026-08" })).toBe(
      "最新月份（2026年8月）",
    );
    expect(
      summarizeResolvedTime({ kind: "ytd", grain: "month", compare: "previous_year" }, "2026-08"),
    ).toContain("共 8 期");
    expect(summarizeResolvedTime({ kind: "latest_month" }, "2026-08")).toBe("2026年8月");

    const multiWave = {
      kind: "observation" as const,
      selection: { kind: "occurrences" as const, ids: ["w1", "w3"] },
    };
    expect(formatTimeSummary(multiWave, { waves: WAVES })).toBe("已选 2 个期次");
    expect(summarizeResolvedTime(multiWave, "2026-08", WAVES)).toContain("共 2 期");

    const asOf = {
      kind: "observation" as const,
      selection: { kind: "as_of" as const, date: "2026-01-15" },
    };
    expect(formatTimeSummary(asOf, { waves: WAVES })).toBe("截至 2026-01-15");
    expect(summarizeResolvedTime(asOf, "2026-08", WAVES)).toContain("2025 H2 调研");

    const trend = {
      kind: "observation" as const,
      selection: { kind: "trend" as const, from: "2025-01-01", to: "2026-12-31" },
    };
    expect(summarizeResolvedTime(trend, "2026-08", WAVES)).toContain("共 3 期");
  });

  test("enforces column-level single-period constraints and bidirectional disabling", () => {
    const calQuery: SemanticQuery = {
      time: { kind: "latest_month" },
      columns: [{ kind: "metric", key: "headcount", metric: "headcount" }],
    };

    expect(
      timeOptionReason(
        MOCK_CATALOG,
        calQuery,
        { kind: "month", month: "2026-06", compare: "previous_year" },
        { singleColumn: true, columnMetricId: "headcount" },
      ),
    ).toContain("不支持同期比较");

    expect(
      timeOptionReason(
        MOCK_CATALOG,
        calQuery,
        { kind: "range", from: "2026-01", to: "2026-06", grain: "month" },
        { singleColumn: true, columnMetricId: "headcount" },
      ),
    ).toContain("单个汇总期间");

    expect(
      timeOptionReason(
        MOCK_CATALOG,
        calQuery,
        { kind: "observation", selection: { kind: "occurrences", ids: ["w1", "w2"] } },
        { singleColumn: true, columnMetricId: "engagement" },
      ),
    ).toContain("单个观测期次");

    expect(
      timeOptionReason(
        MOCK_CATALOG,
        calQuery,
        { kind: "observation", selection: { kind: "as_of", date: "2026-06-01" } },
        { singleColumn: true, columnMetricId: "engagement" },
      ),
    ).toBeUndefined();

    const singleDefault = defaultTimeForKind("range", "2026-08", true);
    expect(singleDefault.kind === "range" && singleDefault.grain).toBe("total");
  });
});
