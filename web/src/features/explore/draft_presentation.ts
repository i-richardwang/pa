import { chartTitles } from "@pa/result-view";
import {
  assignChannels,
  availableChartTypes,
  type CatalogDto,
  type ChannelForm,
  type ChannelPool,
  type Presentation,
  type PresentationType,
  type SemanticQuery,
} from "@pa/semantic";

export function deriveChannelPoolFromDraft(
  query: SemanticQuery,
  catalog?: CatalogDto,
): ChannelPool {
  const dimensions = [...(query.dimensions ?? [])];
  const measures = query.columns.map((col) => col.key);
  const scales: Record<string, string> = {};
  const additive: Record<string, boolean> = {};
  for (const col of query.columns) {
    if (col.kind === "metric") {
      const m = catalog?.measures.find((item) => item.id === col.metric);
      const format = m?.format ?? "decimal";
      scales[col.key] = format;
      additive[col.key] = format !== "percent" && format !== "percentage_point";
    } else if (col.kind === "percent_of_total") {
      scales[col.key] = "percent";
      additive[col.key] = false;
    } else {
      scales[col.key] = col.format ?? "decimal";
      additive[col.key] = false;
    }
  }
  const hasTime =
    ("grain" in query.time && query.time.grain !== undefined && query.time.grain !== "total") ||
    ("compare" in query.time && Boolean(query.time.compare)) ||
    (query.time.kind === "observation" &&
      (query.time.selection.kind === "trend" ||
        query.time.selection.kind === "last_n" ||
        (query.time.selection.kind === "occurrences" && query.time.selection.ids.length > 1) ||
        (query.time.selection.kind === "occurrence" && Boolean(query.time.selection.compare_id))));
  return { dimensions, measures, scales, additive, hasTime };
}

export function unavailableChartTypeReason(
  type: PresentationType,
  pool: ChannelPool,
): string | undefined {
  if (type === "table") return undefined;
  const available = availableChartTypes(pool);
  if (available.includes(type)) return undefined;
  const label = chartTitles[type];
  if (pool.measures.length === 0) return `${label}至少需要 1 个指标`;
  if (type === "kpi") {
    if (pool.dimensions.length > 0) return "指标卡不支持按业务维度分组";
    return "当前指标配置无法使用指标卡展示";
  }
  if (type === "line") {
    if (pool.hasTime === false) return "折线图需要多个期间，当前为单期间";
    if (pool.dimensions.length > 1) {
      return `折线图最多支持 1 个拆分维度，当前有 ${pool.dimensions.length} 个`;
    }
    return "当前指标量纲或维度结构无法使用折线图展示";
  }
  if (type === "bar") {
    if (pool.dimensions.length === 0) return "柱状图至少需要 1 个分组维度";
    if (pool.dimensions.length > 2) {
      return `柱状图最多支持 2 个维度（分类轴与拆分系列），当前有 ${pool.dimensions.length} 个`;
    }
    return "当前指标量纲或维度结构无法使用柱状图展示";
  }
  if (type === "pie") {
    if (pool.hasTime) return "饼图仅支持单个期间";
    if (pool.dimensions.length !== 1) return "饼图需要且仅支持 1 个分组维度";
    if (!pool.measures.some((key) => pool.additive?.[key])) {
      return "饼图仅支持可加总的数量类指标";
    }
    return "当前结果结构不适合饼图";
  }
  return `当前结果无法使用${label}展示`;
}

export function switchPresentationType(
  current: Presentation,
  nextType: PresentationType,
  pool: ChannelPool,
  includeTotals = false,
): Presentation {
  if (nextType === "table") {
    const existingColumns = current.type === "table" ? current.columns : undefined;
    const cleanedColumns =
      includeTotals && existingColumns
        ? existingColumns.filter((axis) => axis === "time" || axis === "metrics")
        : existingColumns;
    const shading = current.preferences?.table_shading;
    return {
      type: "table",
      ...(cleanedColumns && cleanedColumns.length > 0 ? { columns: cleanedColumns } : {}),
      ...(shading ? { preferences: { table_shading: shading } } : {}),
    };
  }
  const channels = assignChannels(nextType as ChannelForm, pool);
  const groupBy = channels?.groupBy;
  const oldPrefs = current.preferences;
  let nextPreferences: Presentation["preferences"];
  if (nextType === "line" || nextType === "bar") {
    const series = !groupBy && oldPrefs?.series ? oldPrefs.series : undefined;
    const valueLabels =
      oldPrefs?.value_labels === "main" && groupBy ? "all" : oldPrefs?.value_labels;
    if (series || valueLabels) {
      nextPreferences = {
        ...(series ? { series } : {}),
        ...(valueLabels ? { value_labels: valueLabels } : {}),
      };
    }
  }
  return {
    type: nextType,
    ...(channels ?? {}),
    ...(nextType === "bar" && current.type === "bar" && current.stack !== undefined
      ? { stack: current.stack }
      : {}),
    ...(nextPreferences ? { preferences: nextPreferences } : {}),
  };
}
