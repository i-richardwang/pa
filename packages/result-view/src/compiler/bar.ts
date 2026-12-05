import {
  assignChannels,
  PRESENTATION_LIMITS,
  type ChannelPool,
  type ColumnMetadata,
  type PresentationIntent,
  type QueryResult,
  type ViewPreferences,
} from "@pa/semantic";
import { buildCartesianChart, buildHorizontalBarChart } from "../chart_config.ts";
import type {
  ChartRow,
  ChartSourceRow,
  SeriesDef,
  SeriesDisplay,
  ViewChart,
} from "../components/ViewModels.ts";
import {
  axesHaveDistinctUniformScales,
  buildSingleMeasureSeries,
  companionShareColumn,
  isAdditiveMeasure,
  materializePivotRows,
  seriesDisplayMap,
  type PivotCellEntry,
} from "./channels.ts";
import { toCell, toNumber } from "./format.ts";
import { resolveDimensionDisplay } from "./table_layout.ts";

type BarResult = { chart: ViewChart<"bar"> } | { fallback: string };

function compileGroupedBar(
  result: QueryResult,
  xKey: string,
  groupKey: string,
  yKey: string,
  stacked: boolean,
  columnByKey: Map<string, ColumnMetadata>,
  labelMap: Map<string, ColumnMetadata>,
  valueLabels: ViewPreferences["value_labels"],
): BarResult {
  const measure = columnByKey.get(yKey);
  if (!measure) return { fallback: "柱状图所选指标不存在，已切换为表格。" };
  if (stacked && !isAdditiveMeasure(measure)) {
    return { fallback: "堆叠柱状图仅支持可加总的数量类指标，已切换为表格。" };
  }

  const xLabelCol = labelMap.get(xKey);
  const groupLabelCol = labelMap.get(groupKey);
  const categories: { key: string; label: string }[] = [];
  const catIndexByKey = new Map<string, number>();
  const groups: { key: string; label: string }[] = [];
  const groupIndexByKey = new Map<string, number>();
  const cellMap = new Map<string, PivotCellEntry>();

  for (let rowIndex = 0; rowIndex < result.rows.length; rowIndex += 1) {
    const row = result.rows[rowIndex];
    const cat = resolveDimensionDisplay(row, xKey, xLabelCol);
    let cIdx = catIndexByKey.get(cat.key);
    if (cIdx === undefined) {
      cIdx = categories.length;
      catIndexByKey.set(cat.key, cIdx);
      categories.push({ key: cat.key, label: cat.label });
    }
    const grp = resolveDimensionDisplay(row, groupKey, groupLabelCol);
    let gIdx = groupIndexByKey.get(grp.key);
    if (gIdx === undefined) {
      gIdx = groups.length;
      groupIndexByKey.set(grp.key, gIdx);
      groups.push({ key: grp.key, label: grp.label });
    }
    const coord = `${cIdx}|s${gIdx}`;
    if (cellMap.has(coord)) {
      return { fallback: "同一分类与拆分维度坐标包含多行数据，无法绘制柱状图，已切换为表格。" };
    }
    cellMap.set(coord, { value: toNumber(toCell(row[yKey])), source: rowIndex });
  }

  if (groups.length > PRESENTATION_LIMITS.maxLineSeries) {
    return {
      fallback: `柱状图拆分系列数（${groups.length} 组）超过可读上限（${PRESENTATION_LIMITS.maxLineSeries} 组），已切换为表格。`,
    };
  }
  if (categories.length > PRESENTATION_LIMITS.maxHorizontalCategories) {
    return {
      fallback: `柱状图分类数（${categories.length} 项）超过可读上限（${PRESENTATION_LIMITS.maxHorizontalCategories} 项），已切换为表格。`,
    };
  }

  const categoryLabels = categories.map((cat) => cat.label);
  const series = buildSingleMeasureSeries(
    groups.map((group) => group.label),
    yKey,
    measure,
  );
  const { rows, sourceRows } = materializePivotRows(
    categoryLabels,
    "label",
    series,
    cellMap,
    measure.drilldown_available === true,
  );

  return {
    chart: buildHorizontalBarChart({
      categories: categoryLabels,
      rows,
      sourceRows,
      series,
      format: measure.format ?? "number",
      stacked,
      valueLabels,
    }),
  };
}

function compileMeasureBar(
  result: QueryResult,
  xKey: string,
  measureKeys: string[],
  y2Set: ReadonlySet<string>,
  stacked: boolean,
  columnByKey: Map<string, ColumnMetadata>,
  labelMap: Map<string, ColumnMetadata>,
  allMeasures: ColumnMetadata[],
  display: Record<string, SeriesDisplay> | undefined,
  valueLabels: ViewPreferences["value_labels"],
): BarResult {
  if (stacked && y2Set.size > 0) {
    return { fallback: "堆叠柱状图不支持双轴，已切换为表格。" };
  }

  const series: SeriesDef[] = [];
  for (let i = 0; i < measureKeys.length; i += 1) {
    const key = measureKeys[i];
    const measure = columnByKey.get(key);
    if (!measure) return { fallback: "柱状图所选指标不存在，已切换为表格。" };
    if (stacked && !isAdditiveMeasure(measure)) {
      return { fallback: "堆叠柱状图仅支持可加总的数量类指标，已切换为表格。" };
    }
    series.push({
      key: `s${i}`,
      name: measure.title,
      column: key,
      format: measure.format ?? "number",
      ...(measure.decimals !== undefined ? { decimals: measure.decimals } : {}),
      axis: y2Set.has(key) ? (1 as const) : (0 as const),
    });
  }
  if (!axesHaveDistinctUniformScales(series)) {
    return { fallback: "同一坐标轴不能混用不同单位，已切换为表格。" };
  }

  const xLabelCol = labelMap.get(xKey);
  const seenCats = new Set<string>();
  const categories: string[] = [];
  const rows: ChartRow[] = [];
  const sourceRows: ChartSourceRow[] = [];

  const leadMeasure = columnByKey.get(measureKeys[0]);
  const shareCol =
    measureKeys.length === 1 && leadMeasure
      ? companionShareColumn(allMeasures, leadMeasure)
      : undefined;
  const shareValues: (number | null)[] = [];

  for (let rowIndex = 0; rowIndex < result.rows.length; rowIndex += 1) {
    const row = result.rows[rowIndex];
    const cat = resolveDimensionDisplay(row, xKey, xLabelCol);
    if (seenCats.has(cat.key)) {
      return { fallback: "同一分类包含多行数据，无法绘制柱状图，已切换为表格。" };
    }
    seenCats.add(cat.key);
    categories.push(cat.label);

    const chartRow: ChartRow = { label: cat.label };
    const sources: Record<string, number> = {};
    series.forEach((item, index) => {
      const key = measureKeys[index];
      const measure = columnByKey.get(key);
      const val = toNumber(toCell(row[key]));
      chartRow[item.key] = val;
      if (val !== null && measure?.drilldown_available === true) {
        sources[item.key] = rowIndex;
      }
    });
    rows.push(chartRow);
    sourceRows.push(Object.keys(sources).length ? { series: sources } : {});
    if (shareCol) {
      shareValues.push(toNumber(toCell(row[shareCol.key])));
    }
  }

  const share =
    shareCol && shareValues.some((value) => value !== null)
      ? { title: shareCol.title, values: shareValues }
      : undefined;

  const hasLineOverride = Boolean(
    display && measureKeys.some((key) => display[key]?.type === "line"),
  );
  const useVertical = y2Set.size > 0 || hasLineOverride;

  if (useVertical) {
    if (categories.length > PRESENTATION_LIMITS.maxVerticalCategories) {
      return {
        fallback: `柱状图分类数（${categories.length} 项）超过纵向可读上限（${PRESENTATION_LIMITS.maxVerticalCategories} 项），已切换为表格。`,
      };
    }
    return {
      chart: buildCartesianChart({
        form: "bar",
        categories,
        rows,
        sourceRows,
        series,
        display,
        valueLabels,
        share,
      }),
    };
  }

  if (categories.length > PRESENTATION_LIMITS.maxHorizontalCategories) {
    return {
      fallback: `柱状图分类数（${categories.length} 项）超过可读上限（${PRESENTATION_LIMITS.maxHorizontalCategories} 项），已切换为表格。`,
    };
  }

  return {
    chart: buildHorizontalBarChart({
      categories,
      rows,
      sourceRows,
      series,
      format: series[0]?.format ?? "number",
      stacked,
      display,
      valueLabels,
      share,
    }),
  };
}

export function compileBar(
  result: QueryResult,
  pool: ChannelPool,
  intent: PresentationIntent,
  prefs: ViewPreferences,
  columnByKey: Map<string, ColumnMetadata>,
  labelMap: Map<string, ColumnMetadata>,
  allMeasures: ColumnMetadata[],
): BarResult {
  if (result.metadata.buckets.length > 1) {
    return { fallback: "柱状图仅支持单个期间，多期间结果已切换为表格。" };
  }
  const channels = assignChannels("bar", pool, intent);
  if (!channels?.x) {
    if (pool.dimensions.length === 0) {
      return { fallback: "柱状图需要至少 1 个分类维度，已切换为表格。" };
    }
    if (pool.dimensions.length > 2) {
      return { fallback: "柱状图最多支持 2 个分类维度，当前分组过多，已切换为表格。" };
    }
    return { fallback: "当前维度、指标或单位与柱状图不匹配，已切换为表格。" };
  }

  const stacked = intent.stack === true;
  const display = channels.groupBy ? undefined : seriesDisplayMap(prefs);
  const valueLabels =
    channels.groupBy && prefs.value_labels === "main" ? undefined : prefs.value_labels;

  if (channels.groupBy) {
    return compileGroupedBar(
      result,
      channels.x,
      channels.groupBy,
      channels.y[0],
      stacked,
      columnByKey,
      labelMap,
      valueLabels,
    );
  }

  return compileMeasureBar(
    result,
    channels.x,
    [...channels.y, ...(channels.y2 ?? [])],
    new Set(channels.y2 ?? []),
    stacked,
    columnByKey,
    labelMap,
    allMeasures,
    display,
    valueLabels,
  );
}
