import { describe, expect, test } from "bun:test";
import {
  deriveChannelPoolFromQuery,
  inspectChartForm,
  type CatalogDto,
  type PrincipalDto,
  type QueryResult,
  type ReportDto,
} from "@pa/semantic";
import {
  addCalcColumn,
  addDimension,
  addGlobalFilter,
  addMetricColumn,
  addPercentOfTotalColumn,
  CALC_OP_LABELS,
  canAuthorAssets,
  canEditAsset,
  createEmptyDraft,
  dimensionCandidateReason,
  draftFromReport,
  FILTER_OP_LABELS,
  HAVING_OP_LABELS,
  isDraftDirty,
  metricCandidateReason,
  removeColumn,
  removeDimension,
  replaceDimension,
  setDraftHaving,
  setDraftPresentation,
  setDraftPresentationType,
  setDraftSort,
  setDraftTime,
  setIncludeTotals,
  switchPresentationType,
  timeOptionReason,
  updateColumn,
  setGlobalFilters,
  validateDraftFeasibility,
  withDerivedPresentation,
} from "./draft";

const MOCK_CATALOG: CatalogDto = {
  domains: [
    { id: "org", title: "组织人力", description: "组织人力域", time_source: "cal" },
    { id: "survey", title: "敬业度调研", description: "调研域", time_source: "obs" },
  ],
  measures: [
    {
      id: "headcount",
      title: "在职人数",
      description: "期末在职员工人数",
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
        dimensions: ["org_name", "grade", "age"],
        incompatible_dimensions: [
          { dimension: "survey_wave", reason: "在职人数不支持按调研期次分组" },
        ],
      },
      formula: "count()",
      guards: [],
      incompatible_dimensions: [
        { dimension: "survey_wave", reason: "在职人数不支持按调研期次分组" },
      ],
      sensitivity: "public",
    },
    {
      id: "monthly_hire",
      title: "月度入职人数",
      description: "仅支持按月查询的入职人数",
      domain: "org",
      format: "integer",
      decimals: 0,
      value_basis: "whole_bucket",
      capabilities: { percent_of_total: false },
      drilldown_available: true,
      feasibility: {
        monthly: true,
        year_scoped: false,
        explicit: false,
        calendar: true,
        dimensions: ["org_name", "grade"],
        incompatible_dimensions: [],
      },
      formula: "count()",
      guards: [],
      incompatible_dimensions: [],
      sensitivity: "public",
    },
    {
      id: "ytd_turnover_rate",
      title: "年累计离职率",
      description: "不允许跨自然年汇总",
      domain: "org",
      format: "percent",
      decimals: 1,
      value_basis: "ytd",
      capabilities: { percent_of_total: false },
      drilldown_available: false,
      feasibility: {
        monthly: false,
        year_scoped: true,
        explicit: false,
        calendar: true,
        dimensions: ["org_name"],
        incompatible_dimensions: [],
      },
      formula: "ratio",
      guards: [],
      incompatible_dimensions: [],
      sensitivity: "public",
    },
    {
      id: "engagement_score",
      title: "敬业度得分",
      description: "观测期次调研指标",
      domain: "survey",
      format: "decimal",
      decimals: 1,
      value_basis: "whole_bucket",
      capabilities: { percent_of_total: false },
      drilldown_available: false,
      feasibility: {
        monthly: false,
        year_scoped: false,
        explicit: true,
        calendar: false,
        dimensions: ["org_name", "survey_wave"],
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
      title: "一级组织",
      description: "业务组织名称",
      type: "string",
      dimension_group: "org_group",
      numeric_filterable: false,
      hierarchies: [],
    },
    {
      id: "grade",
      title: "职级",
      description: "员工职级",
      type: "string",
      dimension_group: "org_group",
      numeric_filterable: false,
      hierarchies: [],
    },
    {
      id: "age",
      title: "年龄",
      description: "员工年龄",
      type: "number",
      dimension_group: "org_group",
      numeric_filterable: true,
      hierarchies: [],
    },
    {
      id: "survey_wave",
      title: "调研期次",
      description: "敬业度调研期次",
      type: "string",
      dimension_group: "survey_group",
      numeric_filterable: false,
      hierarchies: [],
    },
  ],
  dimension_groups: [
    { id: "org_group", title: "组织与人员", description: "人员维度" },
    { id: "survey_group", title: "调研", description: "调研维度" },
  ],
  hierarchies: [],
  org_scope: { primary: { dimension: "org_name", title: "组织" } },
  org_directory: { organizations: ["技术部", "产品部"], departments: [] },
  as_of_month: "2026-08",
  time_context: {
    cal: { actualThrough: "2026-08", availableThrough: "2026-08" },
    obs: {
      actualThrough: "2026-06",
      availableThrough: "2026-06",
      occurrences: [
        { id: "w2025h2", date: "2025-12-01", title: "2025 下半年调研" },
        { id: "w2026h1", date: "2026-06-01", title: "2026 上半年调研" },
      ],
    },
  },
  business_terms: [],
};

describe("draft state helpers", () => {
  test("maps all filter, having, and calc operators to Chinese labels without leaking raw tokens", () => {
    expect(FILTER_OP_LABELS).toEqual({
      one_of: "属于",
      none_of: "排除",
      gt: "大于",
      gte: "大于等于",
      lt: "小于",
      lte: "小于等于",
      between: "区间",
    });
    expect(HAVING_OP_LABELS.gte).toBe("大于等于");
    expect(CALC_OP_LABELS["*"]).toContain("相乘");
    expect(CALC_OP_LABELS.pct_diff).toContain("变化率");
  });

  test("supports column titles, local time overrides, local filters, and editing existing filters", () => {
    let draft = createEmptyDraft({ catalog: MOCK_CATALOG });
    draft = addMetricColumn(draft, "headcount", MOCK_CATALOG);
    draft = addMetricColumn(draft, "headcount", MOCK_CATALOG);
    expect(draft.query.columns.map((c) => c.key)).toEqual(["headcount", "headcount_2"]);

    draft = updateColumn(draft, "headcount_2", (col) => ({
      ...col,
      title: "去年同期在职人数",
      time: { kind: "month", month: "2025-08" },
      filters: [{ dimension: "grade", op: "one_of", value: ["P7", "P8"] }],
    }));

    const second = draft.query.columns[1];
    expect(second.kind).toBe("metric");
    if (second.kind === "metric") {
      expect(second.title).toBe("去年同期在职人数");
      expect(second.time).toEqual({ kind: "month", month: "2025-08" });
      expect(second.filters).toEqual([{ dimension: "grade", op: "one_of", value: ["P7", "P8"] }]);
    }

    draft = addGlobalFilter(draft, { dimension: "org_name", op: "one_of", value: ["技术部"] });
    draft = setGlobalFilters(draft, [
      {
        dimension: "org_name",
        op: "none_of",
        value: ["产品部"],
      },
    ]);
    expect(draft.query.filters).toEqual([
      { dimension: "org_name", op: "none_of", value: ["产品部"] },
    ]);
    expect(validateDraftFeasibility(MOCK_CATALOG, draft.query)).toEqual([]);
  });

  test("formats literal calc operands and removes only calculations that depend on removed columns", () => {
    let draft = createEmptyDraft({ metric: "headcount", catalog: MOCK_CATALOG });
    draft = addMetricColumn(draft, "headcount", MOCK_CATALOG);

    draft = addCalcColumn(
      draft,
      {
        op: "*",
        left: "headcount",
        right: "headcount_2",
        title: "乘积测试",
        format: "decimal",
        decimals: 2,
      },
      MOCK_CATALOG,
    );
    draft = addCalcColumn(
      draft,
      { op: "pct_diff", left: "headcount", right: "headcount_2", format: "percent", decimals: 1 },
      MOCK_CATALOG,
    );

    draft = addCalcColumn(
      draft,
      { op: "+", left: { literal: 2.5 }, right: "headcount" },
      MOCK_CATALOG,
    );

    const literal = draft.query.columns[4];
    expect(literal).toMatchObject({
      title: "求和（2.5、在职人数）",
      expr: { op: "+", left: { literal: 2.5 }, right: "headcount" },
    });

    const mulCol = draft.query.columns[2];
    const pctCol = draft.query.columns[3];
    expect(mulCol.kind).toBe("calc");
    expect(pctCol.kind).toBe("calc");
    if (mulCol.kind === "calc") {
      expect(mulCol.expr.op).toBe("*");
      expect(mulCol.decimals).toBe(2);
    }
    if (pctCol.kind === "calc") {
      expect(pctCol.expr.op).toBe("pct_diff");
      expect(pctCol.format).toBe("percent");
    }

    draft = updateColumn(draft, pctCol.key, (col) =>
      col.kind === "calc"
        ? { ...col, title: "同比变化率", expr: { ...col.expr, op: "/" }, decimals: 3 }
        : col,
    );
    const updatedPct = draft.query.columns[3];
    expect(updatedPct.kind === "calc" && updatedPct.title).toBe("同比变化率");
    expect(updatedPct.kind === "calc" && updatedPct.expr.op).toBe("/");
    expect(updatedPct.kind === "calc" && updatedPct.decimals).toBe(3);

    const afterRemove = removeColumn(
      setDraftPresentation(draft, {
        type: "bar",
        y: ["headcount_2"],
        y2: ["headcount"],
        preferences: { series: { headcount_2: { form: "line" } } },
      }),
      "headcount_2",
    );
    expect(afterRemove.presentation).toEqual({ type: "bar", y: ["headcount"] });
    expect(afterRemove.query.columns.map((c) => c.key)).toEqual(["headcount", literal.key]);
  });

  test("toggling include_totals ON automatically strips business dimensions from presentation.columns", () => {
    let draft = createEmptyDraft({ metric: "headcount", dim: "org_name", catalog: MOCK_CATALOG });
    draft = setDraftTime(draft, { kind: "latest_month", compare: "previous_period" });
    draft = setDraftPresentation(draft, {
      type: "table",
      columns: [
        { kind: "dimension", dimension: "org_name" },
        { kind: "metrics" },
        { kind: "time" },
      ],
    });

    const withTotals = setIncludeTotals(draft, true, MOCK_CATALOG);
    expect(withTotals.query.summary).toBe("grand_total");
    expect(withTotals.presentation).toEqual({
      type: "table",
      columns: [{ kind: "metrics" }, { kind: "time" }],
    });

    const withoutTotals = setIncludeTotals(withTotals, false, MOCK_CATALOG);
    expect(withoutTotals.query.summary).toBeUndefined();
  });

  test("totals live only on a table with dimensions", () => {
    const table = setIncludeTotals(
      setDraftPresentation(
        createEmptyDraft({ metric: "headcount", dim: "org_name", catalog: MOCK_CATALOG }),
        { type: "table" },
      ),
      true,
      MOCK_CATALOG,
    );
    const pool = deriveChannelPoolFromQuery(table.query, MOCK_CATALOG);

    const bar = setDraftPresentationType(table, "bar", pool);
    expect(bar.presentation.type).toBe("bar");
    expect(bar.autoPresentation).toBe(false);
    expect(bar.query.summary).toBeUndefined();

    expect(setDraftPresentationType(table, "table", pool).query.summary).toBe("grand_total");

    const ungrouped = removeDimension(table, "org_name");
    expect(ungrouped.query.dimensions).toBeUndefined();
    expect(ungrouped.query.summary).toBeUndefined();

    const twoDims = setIncludeTotals(addDimension(table, "grade"), true, MOCK_CATALOG);
    expect(removeDimension(twoDims, "grade").query.summary).toBe("grand_total");
  });

  test("keeps an explicit flat table when enabling totals", () => {
    const draft = setDraftPresentation(createEmptyDraft(), { type: "table", columns: [] });
    expect(setIncludeTotals(draft, true, MOCK_CATALOG).presentation).toEqual(draft.presentation);
    expect(
      switchPresentationType(draft.presentation, "table", {
        dimensions: [],
        measures: [],
        timeShape: "single",
      }),
    ).toEqual({ type: "table", columns: [] });
  });

  test("bidirectional metric <-> time feasibility disabling returns Chinese reasons without raw IDs", () => {
    // 1. 观测期次模式下，日历指标不可用。
    let obsDraft = createEmptyDraft({ catalog: MOCK_CATALOG });
    obsDraft = addMetricColumn(obsDraft, "engagement_score", MOCK_CATALOG);
    expect(obsDraft.query.time.kind).toBe("observation");
    const calReason = metricCandidateReason(MOCK_CATALOG, obsDraft.query, "headcount");
    expect(calReason).toBeDefined();
    expect(calReason).toContain("在职人数");
    expect(calReason).not.toContain("headcount");

    // 2. 日历多月合计模式下，按月指标不可用。
    let multiMonthTotal = createEmptyDraft({ catalog: MOCK_CATALOG });
    multiMonthTotal = addMetricColumn(multiMonthTotal, "headcount", MOCK_CATALOG);
    multiMonthTotal = setDraftTime(multiMonthTotal, {
      kind: "range",
      from: "2026-01",
      to: "2026-06",
      grain: "total",
    });
    const monthlyReason = metricCandidateReason(
      MOCK_CATALOG,
      multiMonthTotal.query,
      "monthly_hire",
    );
    expect(monthlyReason).toBeDefined();
    expect(monthlyReason).toContain("按月");

    // 3. 跨自然年合计时，year_scoped 指标不可用。
    const crossYear = setDraftTime(multiMonthTotal, {
      kind: "range",
      from: "2025-10",
      to: "2026-03",
      grain: "total",
    });
    const yearScopedReason = metricCandidateReason(
      MOCK_CATALOG,
      crossYear.query,
      "ytd_turnover_rate",
    );
    expect(yearScopedReason).toBeDefined();
    expect(yearScopedReason).toContain("自然年");

    // 4. 反向校验：已选日历指标时，切换为观测期次不可用。
    const obsSwitchReason = timeOptionReason(MOCK_CATALOG, multiMonthTotal.query, {
      kind: "observation",
      selection: { kind: "latest" },
    });
    expect(obsSwitchReason).toBeDefined();
    expect(obsSwitchReason).toContain("日历");

    // 5. 反向校验：已选按月指标时，多月 total 不可用，按月可用。
    const monthlyDraft = createEmptyDraft({ metric: "monthly_hire", catalog: MOCK_CATALOG });
    expect(
      timeOptionReason(MOCK_CATALOG, monthlyDraft.query, {
        kind: "range",
        from: "2026-01",
        to: "2026-06",
        grain: "total",
      }),
    ).toBeDefined();
    expect(
      timeOptionReason(MOCK_CATALOG, monthlyDraft.query, {
        kind: "range",
        from: "2026-01",
        to: "2026-06",
        grain: "month",
      }),
    ).toBeUndefined();

    // 6. 反向校验：已选显式对比指标（敬业度）时，自动相对对比不可用。
    expect(
      timeOptionReason(MOCK_CATALOG, obsDraft.query, {
        kind: "month",
        month: "2026-06",
        compare: "previous_year",
      }),
    ).toContain("对比");

    // 7. 维度不可用校验
    const badDimReason = dimensionCandidateReason(
      MOCK_CATALOG,
      multiMonthTotal.query,
      "survey_wave",
    );
    expect(badDimReason).toContain("调研期次");
  });

  test("new explores default to a trailing year and derive the chart until the author pins one", () => {
    const empty = createEmptyDraft({ catalog: MOCK_CATALOG });
    expect(empty.query.time).toEqual({
      kind: "trailing",
      count: 12,
      unit: "month",
      grain: "month",
    });
    expect(empty.autoPresentation).toBe(true);

    let draft = createEmptyDraft({ metric: "headcount", catalog: MOCK_CATALOG });
    expect(draft.presentation).toEqual({ type: "line" });
    draft = withDerivedPresentation(setDraftTime(draft, { kind: "latest_month" }), MOCK_CATALOG);
    expect(draft.presentation).toEqual({ type: "kpi" });
    draft = withDerivedPresentation(addDimension(draft, "org_name"), MOCK_CATALOG);
    expect(draft.presentation).toEqual({ type: "bar" });

    draft = setDraftPresentation(draft, { type: "table" });
    expect(draft.autoPresentation).toBe(false);
    const pinned = withDerivedPresentation(
      setDraftTime(draft, { kind: "trailing", count: 6, unit: "month", grain: "month" }),
      MOCK_CATALOG,
    );
    expect(pinned.presentation).toEqual({ type: "table" });
  });

  test("dirty detection covers both presentation and query changes", () => {
    const report: ReportDto = {
      id: "rpt_1",
      owner_id: "u_owner",
      name: "组织人力月报",
      visibility: "shared",
      is_official: false,
      revision: 3,
      archived_at: null,
      created_at: "2026-08-01T00:00:00Z",
      updated_at: "2026-08-02T00:00:00Z",
      query_ir: {
        dimensions: ["org_name"],
        time: { kind: "latest_month" },
        columns: [{ kind: "metric", key: "headcount", metric: "headcount" }],
      },
      presentation: { type: "table" },
    };

    const baseline = draftFromReport(report);
    let draft = draftFromReport(report);
    expect(draft.autoPresentation).toBe(false);
    expect(isDraftDirty(draft, baseline)).toBe(false);

    // 仅调整呈现样式：草稿变脏，查询不变。
    draft = setDraftPresentation(draft, { type: "bar", x: "org_name", y: ["headcount"] });
    expect(isDraftDirty(draft, baseline)).toBe(true);
    expect(draft.query).toEqual(baseline.query);

    // 更改查询条件：草稿变脏且查询随之改变。
    draft = addDimension(draft, "grade");
    expect(isDraftDirty(draft, baseline)).toBe(true);
    expect(draft.query).not.toEqual(baseline.query);
  });

  test("dimension replacement and removal propagate to percent_of_total and presentation", () => {
    let draft = createEmptyDraft({ metric: "headcount", dim: "org_name", catalog: MOCK_CATALOG });
    draft = addPercentOfTotalColumn(draft, "headcount", "org_name", MOCK_CATALOG);
    draft = setDraftPresentation(draft, { type: "bar", x: "org_name", y: ["headcount"] });

    draft = replaceDimension(draft, "org_name", "grade");
    expect(draft.query.dimensions).toEqual(["grade"]);
    expect(draft.presentation).toEqual({ type: "bar", x: "grade", y: ["headcount"] });
    expect(
      draft.query.columns[1].kind === "percent_of_total" && draft.query.columns[1].over_dimension,
    ).toBe("grade");

    draft = removeDimension(draft, "grade");
    expect(draft.query.dimensions).toBeUndefined();
    expect(draft.query.columns.map((c) => c.key)).toEqual(["headcount"]);
  });

  test("keeps result conditions separate from dimension-level Top N", () => {
    let draft = createEmptyDraft({ metric: "headcount", dim: "org_name", catalog: MOCK_CATALOG });
    draft = setDraftHaving(draft, [
      { column: "headcount", op: "is_not_null" },
      { column: "headcount", op: "ne", value: 0 },
    ]);
    const ranked = { kind: "column", column: "headcount", direction: "desc" } as const;
    draft = setDraftSort(draft, { ...ranked, limit: { count: 5, level: "org_name" } });

    const renamed = replaceDimension(draft, "org_name", "grade");
    expect(renamed.query.sort).toEqual({ ...ranked, limit: { count: 5, level: "grade" } });
    const removed = removeDimension(renamed, "grade");
    expect(removed.query.sort).toEqual({ ...ranked, limit: { count: 5 } });
    expect(removed.query.having).toEqual(draft.query.having);
    expect(validateDraftFeasibility(MOCK_CATALOG, removed.query)).toEqual([]);

    const byDimension = setDraftSort(draft, {
      kind: "dimension",
      dimension: "org_name",
      direction: "asc",
    });
    expect(replaceDimension(byDimension, "org_name", "grade").query.sort).toEqual({
      kind: "dimension",
      dimension: "grade",
      direction: "asc",
    });
    expect(removeDimension(byDimension, "org_name").query.sort).toBeUndefined();
  });

  test("Top N reports when the ranking dimension drops the percentage denominator", () => {
    let draft = createEmptyDraft({ metric: "headcount", dim: "org_name", catalog: MOCK_CATALOG });
    draft = addDimension(draft, "grade");
    draft = addPercentOfTotalColumn(draft, "headcount", "org_name", MOCK_CATALOG);
    draft = setDraftSort(draft, {
      kind: "column",
      column: draft.query.columns[1].key,
      direction: "desc",
      limit: { count: 5, level: "grade" },
    });

    expect(validateDraftFeasibility(MOCK_CATALOG, draft.query)).toContainEqual(
      expect.objectContaining({
        code: "invalid_sort",
        field: "sort.limit.level",
        message: expect.stringContaining("缺少占比的分母维度"),
      }),
    );
  });

  test("permissions allow analyst to Save As on read-only shared reports while blocking direct edit", () => {
    const analyst: PrincipalDto = {
      userId: "u_analyst",
      email: "a@example.com",
      name: "分析师",
      role: "analyst",
      orgScope: { kind: "all" },
      sensitiveScopes: [],
    };
    const viewer: PrincipalDto = { ...analyst, userId: "u_viewer", role: "viewer" };
    const sharedByOther = { owner_id: "u_other" };

    expect(canAuthorAssets(analyst)).toBe(true);
    expect(canEditAsset(sharedByOther, analyst)).toBe(false);
    expect(canAuthorAssets(viewer)).toBe(false);
    expect(canEditAsset(sharedByOther, viewer)).toBe(false);
  });

  test("chart type availability distinguishes single, single_compare, and series time shapes", () => {
    const singlePeriodPool = {
      dimensions: ["org_name"],
      measures: ["headcount"],
      scales: { headcount: "integer" },
      additive: { headcount: true },
      timeShape: "single" as const,
    };
    const lineOption = inspectChartForm(singlePeriodPool, "line");
    expect(lineOption.enabled ? null : lineOption.reason).toContain("多个连续期间");
    expect(lineOption.enabled ? null : lineOption.reason).not.toContain("已切换为表格");
    const kpiOption = inspectChartForm(singlePeriodPool, "kpi");
    expect(kpiOption.enabled ? null : kpiOption.reason).toContain("业务维度");
    const barOption = inspectChartForm(singlePeriodPool, "bar");
    expect(barOption.enabled).toBe(true);

    const compareDraft = setDraftTime(
      createEmptyDraft({ metric: "headcount", dim: "org_name", catalog: MOCK_CATALOG }),
      { kind: "latest_month", compare: "previous_period" },
    );
    const comparePool = deriveChannelPoolFromQuery(compareDraft.query, MOCK_CATALOG);
    expect(comparePool.timeShape).toBe("single_compare");
    expect(inspectChartForm(comparePool, "bar").enabled).toBe(true);
    expect(inspectChartForm(comparePool, "line").enabled).toBe(false);
    expect(inspectChartForm(comparePool, "pie").enabled).toBe(false);

    const seriesDraft = setDraftTime(
      createEmptyDraft({ metric: "headcount", dim: "org_name", catalog: MOCK_CATALOG }),
      { kind: "range", from: "2026-01", to: "2026-03", grain: "month" },
    );
    const seriesPool = deriveChannelPoolFromQuery(seriesDraft.query, MOCK_CATALOG);
    expect(seriesPool.timeShape).toBe("series");
    expect(inspectChartForm(seriesPool, "line").enabled).toBe(true);
    expect(inspectChartForm(seriesPool, "bar").enabled).toBe(true);

    const switched = switchPresentationType(
      {
        type: "table",
        columns: [{ kind: "dimension", dimension: "org_name" }, { kind: "metrics" }],
        preferences: { table_shading: { palette: "viridis" } },
      },
      "bar",
      singlePeriodPool,
    );
    expect(switched).toEqual({ type: "bar" });

    const compareBar = switchPresentationType(
      {
        type: "line",
        y: ["headcount"],
        preferences: { series: { headcount: { color: "#3b6fdb" } }, value_labels: "all" },
      },
      "bar",
      comparePool,
    );
    expect(compareBar.type === "bar" && compareBar.preferences).toEqual({ value_labels: "all" });
  });

  test("chart choices report result limits and switching form clears orientation", () => {
    const compareResult: QueryResult = {
      structure_title: "在职人数 · 按组织",
      columns: [
        { key: "bucket_idx", title: "期间", role: "time" },
        { key: "org_name", title: "组织归属", role: "dimension" },
        {
          key: "headcount",
          metric: "headcount",
          title: "在职人数",
          role: "measure",
          format: "integer",
          additive: true,
        },
      ],
      rows: Array.from({ length: 15 }, (_, idx) => [
        { bucket_idx: 0, org_name: `组织${idx + 1}`, headcount: 100 + idx },
        { bucket_idx: 1, org_name: `组织${idx + 1}`, headcount: 110 + idx },
      ]).flat(),
      summary_rows: [],
      metadata: {
        as_of_month: "2026-11",
        time_context: {},
        observation_scopes: [],
        org_scope_summary: { kind: "all" },
        suppressed_count: 0,
        selection_scope: { anchor_bucket: 1 },
        duration_ms: 4,
        snapshot_fingerprint: "snap_compare",
        buckets: [
          { from: "2026-10", to: "2026-10", kind: "comparison" },
          { from: "2026-11", to: "2026-11", kind: "primary" },
        ],
        comparison_pairs: [{ primary_bucket: 1, comparison_bucket: 0, label: "较上期" }],
      },
    };
    const pool = {
      dimensions: ["org_name"],
      measures: ["headcount"],
      timeShape: "single_compare" as const,
    };
    expect(inspectChartForm(compareResult, "bar").enabled).toBe(true);
    expect(inspectChartForm(compareResult, "line").enabled).toBe(false);

    const singleTooManySlices: QueryResult = {
      ...compareResult,
      rows: Array.from({ length: 15 }, (_, idx) => ({
        bucket_idx: 0,
        org_name: `组织${idx + 1}`,
        headcount: 100 + idx,
      })),
      metadata: {
        ...compareResult.metadata,
        buckets: [{ from: "2026-11", to: "2026-11", kind: "primary" }],
        comparison_pairs: undefined,
      },
    };
    const pieTooMany = inspectChartForm(singleTooManySlices, "pie");
    expect(pieTooMany.enabled).toBe(false);
    expect(pieTooMany.enabled ? "" : pieTooMany.reason).toContain("12");
    expect(pieTooMany.enabled ? "" : pieTooMany.reason).not.toContain("已切换为表格");

    const vertical = { type: "bar", orientation: "vertical" } as const;
    expect(switchPresentationType(vertical, "line", pool)).toEqual({ type: "line" });
    expect(switchPresentationType(vertical, "table", pool)).toEqual({ type: "table" });
  });

  test("生成列标识时会避开即将补全的层级祖先维度及其标签列", () => {
    const baseMeasure = MOCK_CATALOG.measures[0];
    if (!baseMeasure) throw new Error("missing base measure");
    const catalog: CatalogDto = {
      ...MOCK_CATALOG,
      hierarchies: [{ id: "geo", levels: ["region", "city"] }],
      dimensions: [
        {
          id: "region",
          title: "大区",
          description: "大区编码",
          type: "string",
          dimension_group: "org",
          entity_label: "region_name",
          numeric_filterable: false,
          hierarchies: ["geo"],
        },
        {
          id: "region_name",
          title: "大区名称",
          description: "大区显示名",
          type: "string",
          dimension_group: "org",
          numeric_filterable: false,
          hierarchies: [],
        },
        {
          id: "city",
          title: "城市",
          description: "所在城市",
          type: "string",
          dimension_group: "org",
          numeric_filterable: false,
          hierarchies: ["geo"],
        },
      ],
      measures: [
        {
          ...baseMeasure,
          id: "region",
          title: "大区覆盖数",
          feasibility: {
            ...baseMeasure.feasibility,
            hierarchies: [{ levels: ["region", "city"] }],
            dimensions: ["region", "region_name", "city"],
          },
        },
      ],
    };
    const grouped = addDimension(createEmptyDraft({ catalog }), "city");
    const added = addMetricColumn(grouped, "region", catalog);
    expect(added.query.columns[0]?.key).toBe("region_2");
    expect(validateDraftFeasibility(catalog, added.query)).toEqual([]);
  });
});
