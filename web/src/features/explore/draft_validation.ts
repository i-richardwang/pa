import { columnDisplayTitle, dimensionDisplayTitle } from "#/lib/query_history";
import {
  type CatalogDto,
  type Diagnostic,
  buildFeasibilityCatalog,
  resolveTimeSpec,
  type SemanticQuery,
  singlePeriodTime,
  type SinglePeriodTime,
  type TimeSpec,
  timeSpec,
  validateQueryFeasibility,
} from "@pa/semantic";
import type { z } from "zod";
import {
  CALC_OP_SHORT_LABELS,
  FILTER_OP_LABELS,
  type FilterScalar,
  type MetricColumn,
  nextColumnKey,
  type PercentOfTotalColumn,
  type QueryColumn,
  type QueryFilter,
  sharedWavesFor,
  wavesForMetrics,
} from "./draft_types";

const DEFAULT_EXPLORE_TIMES: readonly TimeSpec[] = [
  { kind: "trailing", count: 12, unit: "month", grain: "month" },
  { kind: "ytd", grain: "month" },
  { kind: "latest_month" },
];

export function defaultExploreTime(
  catalog: CatalogDto | undefined,
  metricIds: readonly string[] = [],
): TimeSpec {
  const measures = metricIds.map((id) => catalog?.measures.find((m) => m.id === id));
  if (
    measures.length > 0 &&
    measures.every((m) => m && !m.feasibility.calendar) &&
    wavesForMetrics(catalog, metricIds)?.length
  ) {
    return { kind: "observation", selection: { kind: "latest" } };
  }
  const query: SemanticQuery = {
    time: DEFAULT_EXPLORE_TIMES[0],
    columns: metricIds.map((metric, index) => ({ kind: "metric", key: `m${index}`, metric })),
  };
  return (
    DEFAULT_EXPLORE_TIMES.find(
      (time) => !catalog || !timeOptionReason(catalog, { ...query, time }, time),
    ) ?? { kind: "latest_month" }
  );
}

function collectEmptyFilterDiagnostics(
  filters: readonly QueryFilter[] | undefined,
  fieldPrefix: string,
  catalog: CatalogDto,
): Diagnostic[] {
  const problems: Diagnostic[] = [];
  for (const [index, filter] of (filters ?? []).entries()) {
    const dimTitle = dimensionDisplayTitle(catalog, filter.dimension);
    if (filter.op === "one_of" || filter.op === "none_of") {
      if (!Array.isArray(filter.value) || filter.value.length === 0) {
        problems.push({
          code: "empty_filter",
          field: `${fieldPrefix}.${index}`,
          message: `请为「${dimTitle}」筛选选择至少一个取值`,
          suggestion: "添加筛选取值或移除该筛选条件。",
        });
      }
    } else if (filter.op === "between") {
      const [low, high] = Array.isArray(filter.value) ? filter.value : [Number.NaN, Number.NaN];
      if (!Number.isFinite(low) || !Number.isFinite(high)) {
        problems.push({
          code: "invalid_filter_range",
          field: `${fieldPrefix}.${index}`,
          message: `请为「${dimTitle}」填写完整的数值区间`,
          suggestion: "填写有效的下界和上界数值。",
        });
      } else if (low > high) {
        problems.push({
          code: "invalid_filter_range",
          field: `${fieldPrefix}.${index}`,
          message: `「${dimTitle}」的区间下界不能大于上界`,
          suggestion: "调整上下界顺序。",
        });
      }
    } else if (!Number.isFinite(filter.value)) {
      problems.push({
        code: "invalid_filter_value",
        field: `${fieldPrefix}.${index}`,
        message: `请为「${dimTitle}」填写有效的筛选数值`,
        suggestion: "输入有效数字。",
      });
    }
  }
  return problems;
}

function sanitizeDiagnosticMessage(
  message: string,
  catalog: CatalogDto,
  columns: readonly QueryColumn[] = [],
): string {
  let result = message;
  for (const measure of catalog.measures) {
    if (result.includes(measure.id)) {
      result = result.replaceAll(measure.id, measure.title);
    }
  }
  for (const dimension of catalog.dimensions) {
    if (result.includes(dimension.id)) {
      result = result.replaceAll(dimension.id, dimension.title);
    }
  }
  for (const column of columns) {
    if (result.includes(column.key)) {
      result = result.replaceAll(column.key, columnDisplayTitle(column, catalog));
    }
  }
  for (const [op, label] of Object.entries(FILTER_OP_LABELS)) {
    result = result.replaceAll(op, label);
  }
  result = result.replaceAll("pct_diff", CALC_OP_SHORT_LABELS.pct_diff);
  return result;
}

export function validateDraftFeasibility(catalog: CatalogDto, query: SemanticQuery): Diagnostic[] {
  if (query.columns.length === 0) {
    return [
      {
        code: "empty_columns",
        field: "columns",
        message: "请至少添加一个指标",
        suggestion: "在右侧「指标」栏中添加指标后即可查看结果。",
      },
    ];
  }

  const filterProblems = [
    ...collectEmptyFilterDiagnostics(query.filters, "filters", catalog),
    ...query.columns.flatMap((col, index) =>
      col.kind === "metric"
        ? collectEmptyFilterDiagnostics(col.filters, `columns.${index}.filters`, catalog)
        : [],
    ),
  ];
  if (filterProblems.length > 0) return filterProblems;

  const feasibilityCatalog = buildFeasibilityCatalog(catalog);
  const raw = validateQueryFeasibility(feasibilityCatalog, query, {
    as_of_month: catalog.as_of_month,
  });
  return raw.map((item) => ({
    ...item,
    message: sanitizeDiagnosticMessage(item.message, catalog, query.columns),
  }));
}

export function metricCandidateReason(
  catalog: CatalogDto,
  query: SemanticQuery,
  metricId: string,
): string | undefined {
  const measure = catalog.measures.find((item) => item.id === metricId);
  if (!measure) return "目录中不存在该指标";

  const candidateColumn: MetricColumn = {
    kind: "metric",
    key: nextColumnKey(query, metricId, catalog, [metricId]),
    metric: metricId,
  };
  const candidateQuery: SemanticQuery = {
    ...query,
    columns: [...query.columns, candidateColumn],
  };

  // 尚未选指标且仍处于默认最新月份时，先只校验维度与筛选，避免阻碍首个观测指标入列。
  const effectiveQuery: SemanticQuery =
    query.columns.length === 0 &&
    query.time.kind === "latest_month" &&
    !measure.feasibility.calendar
      ? { ...candidateQuery, time: { kind: "observation", selection: { kind: "latest" } } }
      : candidateQuery;

  const feasibilityCatalog = buildFeasibilityCatalog(catalog);
  const issues = validateQueryFeasibility(feasibilityCatalog, effectiveQuery, {
    as_of_month: catalog.as_of_month,
  });

  const relevant = issues.find((issue) =>
    [
      "incompatible_dimension",
      "dimension_unavailable",
      "observation_unavailable",
      "explicit_comparison_required",
      "month_required",
      "year_required",
    ].includes(issue.code),
  );
  return relevant
    ? sanitizeDiagnosticMessage(relevant.message, catalog, effectiveQuery.columns)
    : undefined;
}

export function dimensionCandidateReason(
  catalog: CatalogDto,
  query: SemanticQuery,
  dimId: string,
  replaceDimId?: string,
): string | undefined {
  const current = query.dimensions ?? [];
  const nextDims = replaceDimId
    ? current.map((id) => (id === replaceDimId ? dimId : id))
    : [...current, dimId];

  if (query.columns.length === 0) {
    if (!replaceDimId && current.includes(dimId)) return "已在当前分组中";
    if (nextDims.length > 12) return "最多选择 12 个分组维度";
    return undefined;
  }

  const candidateQuery: SemanticQuery = {
    ...query,
    dimensions: nextDims,
    columns: replaceDimId
      ? query.columns.map((col) =>
          col.kind === "percent_of_total" && col.over_dimension === replaceDimId
            ? { ...col, over_dimension: dimId }
            : col,
        )
      : query.columns,
  };
  const feasibilityCatalog = buildFeasibilityCatalog(catalog);
  const issues = validateQueryFeasibility(feasibilityCatalog, candidateQuery, {
    as_of_month: catalog.as_of_month,
  });
  const relevant = issues.find((issue) =>
    [
      "duplicate_dimension",
      "too_many_dimensions",
      "incompatible_dimension",
      "dimension_unavailable",
      "percent_of_total_hierarchy_conflict",
      "field_collision",
    ].includes(issue.code),
  );
  return relevant
    ? sanitizeDiagnosticMessage(relevant.message, catalog, candidateQuery.columns)
    : undefined;
}

export function filterDimensionCandidateReason(
  catalog: CatalogDto,
  query: SemanticQuery,
  dimId: string,
): string | undefined {
  if (query.columns.length === 0) return undefined;
  const dimension = catalog.dimensions.find((item) => item.id === dimId);
  if (!dimension) return "维度不可用";
  const feasibilityCatalog = buildFeasibilityCatalog(catalog);
  const sampleValue: FilterScalar =
    dimension.type === "number" ? 0 : dimension.type === "boolean" ? true : "_";
  const candidateQuery: SemanticQuery = {
    ...query,
    filters: [...(query.filters ?? []), { dimension: dimId, op: "one_of", value: [sampleValue] }],
  };
  const issues = validateQueryFeasibility(feasibilityCatalog, candidateQuery, {
    as_of_month: catalog.as_of_month,
  });
  const relevant = issues.find((issue) =>
    ["incompatible_dimension", "dimension_unavailable"].includes(issue.code),
  );
  return relevant
    ? sanitizeDiagnosticMessage(relevant.message, catalog, candidateQuery.columns)
    : undefined;
}

const SINGLE_PERIOD_REASONS: Record<string, string> = {
  compare: "列级时间覆盖不支持同期比较",
  grain: "列级时间覆盖仅支持单个汇总期间",
  selection: "列级时间覆盖仅支持单个观测期次",
};

function singlePeriodReason(issue: z.core.$ZodIssue): string {
  const field = issue.path[0] ?? (issue.code === "unrecognized_keys" ? issue.keys[0] : undefined);
  return SINGLE_PERIOD_REASONS[String(field)] ?? "列级时间覆盖仅支持单个期间";
}

const TIME_ISSUE_CODES = [
  "invalid_period",
  "observation_unavailable",
  "explicit_comparison_required",
  "month_required",
  "year_required",
];

export function timeOptionReason(
  catalog: CatalogDto,
  query: SemanticQuery,
  candidateTime: TimeSpec,
  options?: { singleColumn?: boolean; columnMetricId?: string },
): string | undefined {
  const parsed = timeSpec.safeParse(candidateTime);
  if (!parsed.success) return "时间设置无效，请检查起止期间或参数";

  let columnTime: SinglePeriodTime | undefined;
  if (options?.singleColumn) {
    const single = singlePeriodTime.safeParse(candidateTime);
    if (!single.success) return singlePeriodReason(single.error.issues[0]);
    columnTime = single.data;
  }

  const waves =
    options?.singleColumn && options.columnMetricId
      ? wavesForMetrics(catalog, [options.columnMetricId])
      : sharedWavesFor(catalog, query);

  if (candidateTime.kind === "observation") {
    const activeMetrics =
      options?.singleColumn && options.columnMetricId
        ? [options.columnMetricId]
        : query.columns
            .filter(
              (col): col is MetricColumn | PercentOfTotalColumn =>
                col.kind !== "calc" && (col.kind !== "metric" || !col.time),
            )
            .map((col) => col.metric);
    const hasCalendarMetric = activeMetrics.some(
      (id) => catalog.measures.find((m) => m.id === id)?.feasibility.calendar,
    );
    if (hasCalendarMetric) {
      return "当前包含日历时间指标，不支持切换为观测期次";
    }
    if (!waves || waves.length === 0) {
      return "当前指标未配置观测期次";
    }
  }

  try {
    resolveTimeSpec(candidateTime, {
      as_of_month: catalog.as_of_month,
      occurrences: waves ?? [],
    });
  } catch {
    return candidateTime.kind === "observation"
      ? "所选观测期次在当前数据中不可用"
      : "时间范围超出可查询的期间数或年份范围";
  }

  const feasibilityCatalog = buildFeasibilityCatalog(catalog);

  if (columnTime && options?.columnMetricId) {
    const probeQuery: SemanticQuery = {
      time: { kind: "latest_month" },
      columns: [
        {
          kind: "metric",
          key: "probe_col",
          metric: options.columnMetricId,
          time: columnTime,
        },
      ],
    };
    const issues = validateQueryFeasibility(feasibilityCatalog, probeQuery, {
      as_of_month: catalog.as_of_month,
    });
    const relevant = issues.find((issue) => TIME_ISSUE_CODES.includes(issue.code));
    return relevant ? sanitizeDiagnosticMessage(relevant.message, catalog) : undefined;
  }

  if (query.columns.length === 0) return undefined;

  const probeQuery: SemanticQuery = {
    ...query,
    time: candidateTime,
    filters: undefined,
    columns: query.columns.map((col) =>
      col.kind === "metric" ? { ...col, filters: undefined } : col,
    ),
  };
  const issues = validateQueryFeasibility(feasibilityCatalog, probeQuery, {
    as_of_month: catalog.as_of_month,
  });
  const relevant = issues.find((issue) => TIME_ISSUE_CODES.includes(issue.code));
  return relevant ? sanitizeDiagnosticMessage(relevant.message, catalog, query.columns) : undefined;
}
