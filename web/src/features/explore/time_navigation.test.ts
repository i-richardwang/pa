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
import {
  adoptWindow,
  grainChoices,
  observationOptions,
  periodKey,
  periodOptions,
  presetOf,
  presetTime,
  stepTime,
} from "./time_navigation";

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

describe("time presentation helpers", () => {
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

    const singleRange = adoptWindow(
      { kind: "range", from: "2026-01", to: "2026-06", grain: "month" },
      { kind: "latest_month" },
      true,
    );
    expect(singleRange.kind === "range" && singleRange.grain).toBe("total");
  });
});

describe("footer time navigation", () => {
  const anchor = "2026-08";

  test("maps time specs onto monthly presets", () => {
    expect(presetOf({ kind: "latest_month" }, anchor)).toBe("1m");
    expect(presetOf({ kind: "quarter", year: 2026, quarter: 2 }, anchor)).toBe("3m");
    expect(presetOf({ kind: "ytd", grain: "month" }, anchor)).toBe("1y");
    expect(presetOf({ kind: "trailing", count: 4, unit: "quarter", grain: "month" }, anchor)).toBe(
      "1y",
    );
    expect(presetOf({ kind: "trailing", count: 2, unit: "year", grain: "month" }, anchor)).toBe(
      "2y",
    );
    expect(
      presetOf({ kind: "range", from: "2025-03", to: "2026-02", grain: "month" }, anchor),
    ).toBe("1y");
    expect(
      presetOf({ kind: "range", from: "2026-01", to: "2026-05", grain: "month" }, anchor),
    ).toBe("custom");
    expect(presetOf({ kind: "observation", selection: { kind: "latest" } }, anchor)).toBe(
      undefined,
    );
  });

  test("switching presets keeps the author's grain and comparison when allowed", () => {
    expect(presetTime("1y", { kind: "trailing", count: 6, unit: "month", grain: "total" })).toEqual(
      { kind: "trailing", count: 12, unit: "month", grain: "total" },
    );
    expect(presetTime("5y", { kind: "latest_month", compare: "previous_year" })).toEqual({
      kind: "trailing",
      count: 5,
      unit: "year",
      grain: "quarter",
      compare: "previous_year",
    });
    expect(
      presetTime("1m", { kind: "trailing", count: 12, unit: "month", grain: "month" }),
    ).toEqual({ kind: "latest_month" });
  });

  test("period options list rolling windows before complete calendar periods", () => {
    const options = periodOptions(
      "1y",
      { kind: "trailing", count: 6, unit: "month", grain: "quarter" },
      anchor,
    );
    expect(options.map((option) => option.label)).toEqual([
      "近 12 个月",
      "年初至今",
      "最近完整年度（2025年）",
    ]);
    expect(options[0]?.time).toEqual({
      kind: "trailing",
      count: 12,
      unit: "month",
      grain: "quarter",
    });
    expect(options[1]?.time).toEqual({ kind: "ytd", grain: "quarter" });
    expect(periodOptions("3m", { kind: "latest_month" }, anchor)[1]?.time).toEqual({
      kind: "quarter",
      year: 2026,
      quarter: 2,
      grain: "month",
    });
    expect(
      periodOptions("all", { kind: "latest_month" }, anchor, true).every(
        (option) => !("grain" in option.time) || option.time.grain === "total",
      ),
    ).toBe(true);
    expect(periodKey({ kind: "trailing", count: 2, unit: "year", grain: "month" })).toBe(
      periodKey({ kind: "trailing", count: 24, unit: "month", grain: "total" }),
    );
  });

  test("steps by the window length and returns to the rolling form at the anchor", () => {
    const rolling = { kind: "trailing", count: 12, unit: "month", grain: "month" } as const;
    const previous = stepTime(rolling, -1, anchor, []);
    expect(previous).toEqual({ kind: "range", from: "2024-09", to: "2025-08", grain: "month" });
    expect(stepTime(rolling, 1, anchor, [])).toBeUndefined();
    expect(previous && stepTime(previous, 1, anchor, [])).toEqual(rolling);

    expect(stepTime({ kind: "latest_month", compare: "previous_year" }, -1, anchor, [])).toEqual({
      kind: "month",
      month: "2026-07",
      compare: "previous_year",
    });
    expect(stepTime({ kind: "month", month: "2026-07" }, 1, anchor, [])).toEqual({
      kind: "latest_month",
    });
    expect(stepTime({ kind: "quarter", year: 2026, quarter: 1 }, 1, anchor, [])).toEqual({
      kind: "quarter",
      year: 2026,
      quarter: 2,
      grain: "total",
    });
    expect(stepTime({ kind: "quarter", year: 2026, quarter: 2 }, 1, anchor, [])).toBeUndefined();
    expect(stepTime({ kind: "ytd", grain: "month" }, -1, anchor, [])).toEqual({
      kind: "year",
      year: 2025,
      grain: "month",
    });
  });

  test("returning to the anchor restores rolling windows of any length and year-to-date", () => {
    const eighteen = { kind: "trailing", count: 18, unit: "month", grain: "month" } as const;
    const back = stepTime(eighteen, -1, anchor, []);
    expect(back).toEqual({ kind: "range", from: "2023-09", to: "2025-02", grain: "month" });
    expect(back && stepTime(back, 1, anchor, [])).toEqual(eighteen);

    const ytd = { kind: "ytd", grain: "quarter", compare: "previous_year" } as const;
    const lastYear = stepTime(ytd, -1, anchor, []);
    expect(lastYear).toEqual({
      kind: "year",
      year: 2025,
      grain: "quarter",
      compare: "previous_year",
    });
    expect(lastYear && stepTime(lastYear, 1, anchor, [])).toEqual(ytd);
    expect(stepTime({ kind: "year", year: 2024, grain: "month" }, 1, anchor, [])).toEqual({
      kind: "year",
      year: 2025,
      grain: "month",
    });
  });

  test("steps between single observation waves", () => {
    const latest = { kind: "observation", selection: { kind: "latest" } } as const;
    expect(stepTime(latest, -1, anchor, WAVES)).toEqual({
      kind: "observation",
      selection: { kind: "occurrence", id: "w2" },
    });
    expect(
      stepTime(
        { kind: "observation", selection: { kind: "occurrence", id: "w2" } },
        1,
        anchor,
        WAVES,
      ),
    ).toEqual(latest);
    expect(
      stepTime({ kind: "observation", selection: { kind: "last_n", count: 2 } }, -1, anchor, WAVES),
    ).toBeUndefined();
  });

  test("stepping and picking waves keep the observation comparison", () => {
    const compared = (id: string, compare_id?: string) =>
      ({
        kind: "observation",
        selection: { kind: "occurrence", id, ...(compare_id ? { compare_id } : {}) },
      }) as const;
    expect(stepTime(compared("w1", "w3"), 1, anchor, WAVES)).toEqual(compared("w2", "w3"));
    expect(stepTime(compared("w2", "w1"), 1, anchor, WAVES)).toEqual(compared("w3", "w1"));
    expect(stepTime(compared("w2", "w3"), 1, anchor, WAVES)).toEqual({
      kind: "observation",
      selection: { kind: "latest" },
    });
    expect(stepTime(compared("w3", "w1"), -1, anchor, WAVES)).toEqual(compared("w2", "w1"));

    const options = observationOptions(compared("w1", "w3").selection, WAVES);
    expect(options.map((option) => option.label)).toEqual([
      "2026 H1 调研",
      "2025 H2 调研",
      "2025 H1 调研",
    ]);
    expect(options.map((option) => option.time)).toEqual([
      compared("w3"),
      compared("w2", "w3"),
      compared("w1", "w3"),
    ]);
    expect(observationOptions({ kind: "latest" }, WAVES)[0]?.label).toBe("最新期次");
  });

  test("offers grains in a fixed order and none for single months", () => {
    expect(grainChoices({ kind: "latest_month" })).toEqual([]);
    expect(grainChoices({ kind: "quarter", year: 2026, quarter: 1 })).toEqual(["month", "total"]);
    expect(grainChoices({ kind: "trailing", count: 3, unit: "month", grain: "month" })).toEqual([
      "month",
      "quarter",
      "year",
      "total",
    ]);
  });
});
