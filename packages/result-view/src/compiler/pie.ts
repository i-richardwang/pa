import {
  assignChannels,
  PRESENTATION_LIMITS,
  type ChannelPool,
  type ColumnMetadata,
  type PresentationIntent,
  type QueryResult,
} from "@pa/semantic";
import { buildPieChart } from "../chart_config.ts";
import type { ChartSourceRow, ViewChart } from "../components/ViewModels.ts";
import { companionShareColumn, isAdditiveMeasure } from "./channels.ts";
import { toCell, toNumber } from "./format.ts";
import { resolveDimensionDisplay } from "./table_layout.ts";

export function compilePie(
  result: QueryResult,
  pool: ChannelPool,
  intent: PresentationIntent,
  columnByKey: Map<string, ColumnMetadata>,
  labelMap: Map<string, ColumnMetadata>,
  measures: ColumnMetadata[],
): { chart: ViewChart<"pie"> } | { fallback: string } {
  if (result.metadata.buckets.length > 1) {
    return { fallback: "饼图仅支持单个期间，多期间结果已切换为表格。" };
  }
  if (intent.y && intent.y.length > 1) {
    return { fallback: "饼图只能展示单个指标，已切换为表格。" };
  }
  const requestedMeasure = intent.y?.[0] ? columnByKey.get(intent.y[0]) : undefined;
  if (requestedMeasure && !isAdditiveMeasure(requestedMeasure)) {
    return { fallback: "饼图仅支持可加总的数量类指标，比率或均值类指标已切换为表格。" };
  }
  if (!requestedMeasure && !pool.measures.some((key) => pool.additive?.[key])) {
    return { fallback: "饼图仅支持可加总的数量类指标，当前无可加总指标，已切换为表格。" };
  }
  const channels = assignChannels("pie", pool, intent);
  if (!channels?.x) {
    return { fallback: "当前维度或指标结构不适合饼图，已切换为表格。" };
  }

  const xKey = channels.x;
  const yKey = channels.y[0];
  const measure = columnByKey.get(yKey);
  if (!measure) {
    return { fallback: "饼图所选指标不存在，已切换为表格。" };
  }
  if (!isAdditiveMeasure(measure)) {
    return { fallback: "饼图仅支持可加总的数量类指标，比率或均值类指标已切换为表格。" };
  }

  if (result.rows.length > PRESENTATION_LIMITS.maxPieSlices) {
    return {
      fallback: `饼图分类数（${result.rows.length} 项）超过可读上限（${PRESENTATION_LIMITS.maxPieSlices} 项），已切换为表格。`,
    };
  }

  const xLabelCol = labelMap.get(xKey);
  const shareCol = companionShareColumn(measures, measure);
  const seenKeys = new Set<string>();
  const rawSlices: { label: string; value: number | null; share: number | null }[] = [];
  const sourceRows: ChartSourceRow[] = [];

  for (let rowIndex = 0; rowIndex < result.rows.length; rowIndex += 1) {
    const row = result.rows[rowIndex];
    const resolved = resolveDimensionDisplay(row, xKey, xLabelCol);
    if (seenKeys.has(resolved.key)) {
      return { fallback: "同一分类包含多行数据，无法绘制饼图，已切换为表格。" };
    }
    seenKeys.add(resolved.key);
    const val = toNumber(toCell(row[yKey]));
    if (val !== null && val < 0) {
      return { fallback: "饼图不支持负数项，已切换为表格。" };
    }
    const backendShare = shareCol ? toNumber(toCell(row[shareCol.key])) : null;
    rawSlices.push({ label: resolved.label, value: val, share: backendShare });
    sourceRows.push(measure.drilldown_available === true && val !== null ? { row: rowIndex } : {});
  }

  const total = rawSlices.reduce((sum, item) => sum + (item.value ?? 0), 0);
  if (total <= 0) {
    return { fallback: "饼图需要至少一个大于零的数值，已切换为表格。" };
  }

  const rows = rawSlices.map((item) => ({
    label: item.label,
    value: item.value,
    share: item.share ?? (item.value === null ? null : item.value / total),
  }));

  return {
    chart: buildPieChart({
      seriesName: measure.title,
      ...(measure.drilldown_available === true ? { column: yKey } : {}),
      format: measure.format ?? "number",
      ...(measure.decimals !== undefined ? { decimals: measure.decimals } : {}),
      total,
      rows,
      sourceRows,
    }),
  };
}
