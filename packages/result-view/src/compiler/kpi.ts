import {
  assignChannels,
  PRESENTATION_LIMITS,
  type ChannelPool,
  type ColumnMetadata,
  type PresentationIntent,
  type QueryResult,
} from "@pa/semantic";
import type { TotalBand, TotalBandMetric } from "../components/ViewModels.ts";
import { periodLabel, toCell } from "./format.ts";
import { rowBucketIndex } from "./table_layout.ts";

function buildSingleRowTotals(
  result: QueryResult,
  measureKeys: string[],
  columnByKey: Map<string, ColumnMetadata>,
): TotalBand | null {
  if (result.rows.length !== 1) return null;
  const row = result.rows[0];
  const parsedIdx = rowBucketIndex(row, result.metadata.buckets.length);
  const bucketIdx =
    parsedIdx ??
    (result.metadata.selection_scope.anchor_bucket >= 0
      ? result.metadata.selection_scope.anchor_bucket
      : 0);
  const metrics: TotalBandMetric[] = [];
  for (const key of measureKeys) {
    const col = columnByKey.get(key);
    if (!col) return null;
    const colPeriod = col.periods?.[bucketIdx];
    const bucket = colPeriod ?? result.metadata.buckets[bucketIdx];
    const evaluated = colPeriod?.evaluated;
    const periodRange = evaluated ?? (bucket ? { from: bucket.from, to: bucket.to } : col.period);
    metrics.push({
      column: col.key,
      label: col.title,
      value: toCell(row[col.key]),
      format: col.format ?? "number",
      ...(col.decimals !== undefined ? { decimals: col.decimals } : {}),
      ...(periodRange
        ? {
            period: {
              from: periodRange.from,
              to: periodRange.to,
              label: periodLabel(periodRange),
            },
          }
        : {}),
      comparisons: [],
    });
  }
  return metrics.length ? { metrics } : null;
}

export function compileKpi(
  result: QueryResult,
  pool: ChannelPool,
  intent: PresentationIntent,
  columnByKey: Map<string, ColumnMetadata>,
): { totals: TotalBand } | { fallback: string } {
  if (pool.dimensions.length > 0) {
    return { fallback: "指标卡不支持按业务维度分组，已切换为表格。" };
  }
  const channels = assignChannels("kpi", pool, intent);
  if (!channels) {
    return { fallback: "当前指标配置与指标卡不匹配，已切换为表格。" };
  }
  if (channels.y.length > PRESENTATION_LIMITS.maxKpiMetrics) {
    return {
      fallback: `指标卡最多展示 ${PRESENTATION_LIMITS.maxKpiMetrics} 个指标，当前超出上限，已切换为表格。`,
    };
  }
  // 前端不做指标运算：优先直读服务端计算的 result.totals；缺省时仅允许透传单行原始值且不计算差值。
  if (result.totals?.metrics.length) {
    const byColumn = new Map(result.totals.metrics.map((metric) => [metric.column, metric]));
    const metrics: TotalBandMetric[] = [];
    for (const key of channels.y) {
      const backend = byColumn.get(key);
      if (!backend) {
        return { fallback: "所选指标缺少整段合计，已切换为表格。" };
      }
      metrics.push({
        column: backend.column,
        label: backend.label,
        value: toCell(backend.value),
        format: backend.format,
        ...(backend.decimals !== undefined ? { decimals: backend.decimals } : {}),
        ...(backend.period ? { period: backend.period } : {}),
        comparisons: backend.comparisons.map((cmp) => ({
          label: cmp.label,
          value: cmp.value,
          format: cmp.format,
          ...(cmp.decimals !== undefined ? { decimals: cmp.decimals } : {}),
        })),
      });
    }
    return { totals: { metrics } };
  }

  const singleRow = buildSingleRowTotals(result, channels.y, columnByKey);
  if (singleRow) return { totals: singleRow };
  return { fallback: "当前结果缺少整段合计，无法展示指标卡，已切换为表格。" };
}
