import { describe, expect, test } from "bun:test";
import type { BoardDto, CatalogDto, TimeSpec } from "@pa/semantic";
import {
  allowedGrainsForTimeSpec,
  type BoardFilterState,
  boardFiltersToSearch,
  buildBoardHref,
  collectCatalogWaves,
  defaultBoardFilters,
  formatOrgFilterSummary,
  formatTimeSpecSummary,
  isFiltersMatchingDefault,
  parseListParam,
  parseTimeParam,
  resolveBoardFilters,
  serializeListParam,
  serializeTimeParam,
  timeSpecWithCompare,
  timeSpecWithGrain,
  toEffectiveOrgFilter,
  validateBoardListTab,
  validateBoardSearch,
} from "./board_filters";

describe("time URL serialization round-trip", () => {
  const cases: readonly TimeSpec[] = [
    { kind: "latest_month" },
    { kind: "month", month: "2026-06" },
    { kind: "month", month: "2026-06", compare: "previous_period" },
    { kind: "month", month: "2026-06", compare: "previous_year" },
    {
      kind: "month",
      month: "2026-06",
      compare: { kind: "custom", from: "2025-06", to: "2025-06" },
    },
    { kind: "range", from: "2026-01", to: "2026-06", grain: "month" },
    { kind: "range", from: "2025-01", to: "2026-06", grain: "quarter", compare: "previous_year" },
    { kind: "ytd", grain: "month" },
    { kind: "ytd", grain: "total", compare: "previous_year" },
    { kind: "trailing", count: 6, unit: "month", grain: "month" },
    { kind: "trailing", count: 2, unit: "year", grain: "year", compare: "previous_period" },
    { kind: "quarter", year: 2026, quarter: 2, grain: "month" },
    { kind: "year", year: 2025, grain: "quarter" },
    { kind: "observation", selection: { kind: "latest" } },
    { kind: "observation", selection: { kind: "last_n", count: 4 } },
    { kind: "observation", selection: { kind: "occurrence", id: "2026_h1" } },
    {
      kind: "observation",
      selection: { kind: "occurrence", id: "wave 2026/h1", compare_id: "wave 2025/h2" },
    },
    { kind: "observation", selection: { kind: "occurrences", ids: ["w1", "w2", "w3"] } },
    { kind: "observation", selection: { kind: "as_of", date: "2026-06-30" } },
    { kind: "observation", selection: { kind: "trend", from: "2025-01-01", to: "2026-06-30" } },
  ];

  test("round-trips every valid TimeSpec variant losslessly", () => {
    for (const spec of cases) {
      const encoded = serializeTimeParam(spec);
      const decoded = parseTimeParam(encoded);
      expect(decoded).toEqual(spec);
    }
  });

  test("parses clear sentinel and rejects malformed strings gracefully", () => {
    expect(parseTimeParam("none")).toBeNull();
    expect(parseTimeParam("")).toBeUndefined();
    expect(parseTimeParam(undefined)).toBeUndefined();
    expect(parseTimeParam("month:not-a-date")).toBeUndefined();
    expect(parseTimeParam("range:2026-08..2026-01:month")).toBeUndefined();
    expect(parseTimeParam("obs:last_n:-5")).toBeUndefined();
    expect(parseTimeParam("unknown:foo")).toBeUndefined();
  });
});

describe("org & dept URL list encoding", () => {
  test("preserves Unicode, commas, percent signs, and literal asterisk", () => {
    const values = ["研发中心", "A,B 事业部", "100% 专项组", "*"];
    const encoded = serializeListParam(values);
    expect(parseListParam(encoded)).toEqual(values);
  });

  test("parses clear sentinel and deduplicates items", () => {
    expect(parseListParam("*")).toEqual([]);
    expect(parseListParam("研发中心,研发中心,产品部")).toEqual(["研发中心", "产品部"]);
    expect(parseListParam("")).toBeUndefined();
  });
});

describe("board filter state <-> URL search params sync", () => {
  const boardDefaults: BoardDto["default_filters"] = {
    time: { kind: "ytd", grain: "month" },
    organizations: ["研发中心"],
    department_ids: ["d_100"],
    org_filter_enabled: true,
  };

  test("matching defaults produces empty search params and resolves back cleanly", () => {
    const base = defaultBoardFilters(boardDefaults);
    const search = boardFiltersToSearch(base, boardDefaults);
    expect(search).toEqual({});
    expect(isFiltersMatchingDefault(base, boardDefaults)).toBe(true);
    expect(resolveBoardFilters(boardDefaults, search)).toEqual(base);
  });

  test("modified time and org filters round-trip via URL search params", () => {
    const modified: BoardFilterState = {
      time: { kind: "range", from: "2026-01", to: "2026-05", grain: "month" },
      organizations: ["研发中心", "产品部"],
      department_ids: ["d_200"],
    };
    const search = boardFiltersToSearch(modified, boardDefaults);
    expect(search.time).toBe("range:2026-01..2026-05:month");
    expect(search.org).toBe("研发中心,产品部");
    expect(search.dept).toBe("d_200");
    expect(isFiltersMatchingDefault(modified, boardDefaults)).toBe(false);
    expect(resolveBoardFilters(boardDefaults, search)).toEqual(modified);
  });

  test("explicitly clearing default time and default orgs reproduces on reload/share", () => {
    const cleared: BoardFilterState = {
      time: null,
      organizations: [],
      department_ids: [],
    };
    const search = boardFiltersToSearch(cleared, boardDefaults);
    expect(search).toEqual({ time: "none", org: "*", dept: "*" });
    expect(resolveBoardFilters(boardDefaults, search)).toEqual(cleared);
    expect(toEffectiveOrgFilter(cleared)).toBeNull();
  });

  test("resetting search params to {} restores board default_filters", () => {
    expect(resolveBoardFilters(boardDefaults, {})).toEqual({
      time: { kind: "ytd", grain: "month" },
      organizations: ["研发中心"],
      department_ids: ["d_100"],
    });
  });

  test("buildBoardHref, validateBoardSearch, and validateBoardListTab", () => {
    expect(buildBoardHref("board-1", {})).toBe("/boards/board-1");
    expect(buildBoardHref("board-1", { time: "latest_month", org: "研发中心" })).toBe(
      "/boards/board-1?time=latest_month&org=%E7%A0%94%E5%8F%91%E4%B8%AD%E5%BF%83",
    );
    expect(validateBoardSearch({ time: " latest_month ", org: "", dept: 123 })).toEqual({
      time: "latest_month",
    });
    expect(validateBoardListTab("all")).toBe("all");
    expect(validateBoardListTab("mine")).toBe("mine");
    expect(validateBoardListTab("archived")).toBe("archived");
    expect(validateBoardListTab("invalid")).toBeUndefined();
  });
});

describe("time helpers, summaries, and catalog waves", () => {
  test("grain and compare transitions follow time_contract rules", () => {
    expect(allowedGrainsForTimeSpec({ kind: "latest_month" })).toEqual([]);
    expect(allowedGrainsForTimeSpec({ kind: "ytd", grain: "month" })).toEqual([
      "month",
      "quarter",
      "total",
    ]);
    expect(
      allowedGrainsForTimeSpec({ kind: "range", from: "2026-01", to: "2026-06", grain: "month" }),
    ).toEqual(["month", "quarter", "year", "total"]);
    expect(timeSpecWithGrain({ kind: "ytd", grain: "month" }, "quarter")).toEqual({
      kind: "ytd",
      grain: "quarter",
    });
    expect(timeSpecWithCompare({ kind: "latest_month" }, "previous_year", "2026-06")).toEqual({
      kind: "month",
      month: "2026-06",
      compare: "previous_year",
    });
    expect(
      timeSpecWithCompare({ kind: "ytd", grain: "month" }, "previous_period", "2026-06"),
    ).toEqual({
      kind: "ytd",
      grain: "month",
      compare: "previous_year",
    });
  });

  test("collectCatalogWaves deduplicates and sorts waves descending by date", () => {
    const catalog = {
      time_context: {
        engagement: {
          actualThrough: "2026-06",
          availableThrough: "2026-06",
          occurrences: [
            { id: "w1", date: "2025-06-30", title: "2025 H1 调研" },
            { id: "w2", date: "2026-06-30", title: "2026 H1 调研" },
          ],
        },
        engagement_alt: {
          actualThrough: "2026-06",
          availableThrough: "2026-06",
          occurrences: [{ id: "w2", date: "2026-06-30", title: "2026 H1 调研" }],
        },
      },
    } as unknown as CatalogDto;

    const waves = collectCatalogWaves(catalog);
    expect(waves.map((w) => w.id)).toEqual(["w2", "w1"]);
    expect(
      formatTimeSpecSummary(
        { kind: "observation", selection: { kind: "occurrence", id: "w2" } },
        waves,
      ),
    ).toBe("期次：2026 H1 调研");
    expect(formatTimeSpecSummary(null)).toBe("保持报告默认");
    expect(formatOrgFilterSummary({ organizations: [], department_ids: [] })).toBe("全部可见组织");
    expect(formatOrgFilterSummary({ organizations: ["研发中心"], department_ids: [] })).toBe(
      "研发中心",
    );
    expect(formatOrgFilterSummary({ organizations: ["研发中心"], department_ids: ["d1"] })).toBe(
      "已选 2 项组织范围",
    );
  });
});
