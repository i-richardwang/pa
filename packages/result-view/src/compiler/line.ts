import {
  assignChannels,
  PRESENTATION_LIMITS,
  type Bucket,
  type ChannelPool,
  type ColumnMetadata,
  type PresentationIntent,
  type QueryResult,
  type ResultRow,
  type ViewPreferences,
} from "@pa/semantic";
import { buildCartesianChart } from "../chart_config.ts";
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
  materializePivotRows,
  seriesDisplayMap,
  type PivotCellEntry,
} from "./channels.ts";
import { monthRangeLabel, periodLabel, toCell, toNumber } from "./format.ts";
import { formatBucketLabels, resolveDimensionDisplay, rowBucketIndex } from "./table_layout.ts";

type IndexedBucket = { bucket: Bucket; index: number };
type LineResult = { chart: ViewChart<"line"> } | { fallback: string };

function chronologicalBucketOrder(buckets: readonly Bucket[]): number[] {
  return buckets
    .map((bucket, index) => ({
      index,
      sortKey: bucket.observation?.occurrence?.date ?? bucket.from,
      to: bucket.to,
    }))
    .sort(
      (left, right) =>
        left.sortKey.localeCompare(right.sortKey) ||
        left.to.localeCompare(right.to) ||
        left.index - right.index,
    )
    .map((item) => item.index);
}

function overlayPeriodTitle(group: IndexedBucket[]): string {
  const first = group[0].bucket;
  const last = group[group.length - 1].bucket;
  if (
    /^\d{4}-\d{2}$/.test(first.from) &&
    /^\d{4}-\d{2}$/.test(last.to) &&
    first.from.slice(0, 4) === last.to.slice(0, 4)
  ) {
    return `${first.from.slice(0, 4)}年`;
  }
  if (/^\d{4}-\d{2}$/.test(first.from) && /^\d{4}-\d{2}$/.test(last.to)) {
    return monthRangeLabel(first.from, last.to);
  }
  return periodLabel({ from: first.from, to: last.to });
}

function compileOverlayLine(
  result: QueryResult,
  yKey: string,
  primaryBuckets: IndexedBucket[],
  comparisonBuckets: IndexedBucket[],
  columnByKey: Map<string, ColumnMetadata>,
  valueLabels: ViewPreferences["value_labels"],
): LineResult {
  const periodGroups = [primaryBuckets];
  for (let offset = 0; offset < comparisonBuckets.length; offset += primaryBuckets.length) {
    periodGroups.push(comparisonBuckets.slice(offset, offset + primaryBuckets.length));
  }
  if (periodGroups.length > PRESENTATION_LIMITS.maxLineSeries) {
    return {
      fallback: `折线图系列数（${periodGroups.length} 条）超过可读上限（${PRESENTATION_LIMITS.maxLineSeries} 条），已切换为表格。`,
    };
  }
  const measure = columnByKey.get(yKey);
  if (!measure) return { fallback: "折线图所选指标不存在，已切换为表格。" };

  const rawNames = periodGroups.map(overlayPeriodTitle);
  const nameCounts = new Map<string, number>();
  for (const name of rawNames) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  const seriesNames = rawNames.map((name, idx) =>
    (nameCounts.get(name) ?? 0) > 1 && idx > 0 ? `${name}（对照${idx > 1 ? idx : ""}）` : name,
  );
  const series = buildSingleMeasureSeries(seriesNames, yKey, measure);

  const slotByBucket = new Map<number, { seriesKey: string; position: number }>();
  periodGroups.forEach((group, groupIndex) => {
    group.forEach((item, position) => {
      slotByBucket.set(item.index, { seriesKey: `s${groupIndex}`, position });
    });
  });

  const bucketCount = result.metadata.buckets.length;
  const cellMap = new Map<string, PivotCellEntry>();
  for (let rowIndex = 0; rowIndex < result.rows.length; rowIndex += 1) {
    const row = result.rows[rowIndex];
    const bucketIdx = rowBucketIndex(row, bucketCount);
    if (bucketIdx === null) continue;
    const slot = slotByBucket.get(bucketIdx);
    if (!slot) continue;
    const cellId = `${slot.position}|${slot.seriesKey}`;
    if (cellMap.has(cellId)) {
      return { fallback: "同一时间坐标包含多行数据，无法绘制折线图，已切换为表格。" };
    }
    cellMap.set(cellId, { value: toNumber(toCell(row[yKey])), source: rowIndex });
  }

  const categories = formatBucketLabels(primaryBuckets.map((item) => item.bucket));
  const { rows, sourceRows } = materializePivotRows(
    categories,
    "t",
    series,
    cellMap,
    measure.drilldown_available === true,
  );

  return {
    chart: buildCartesianChart({
      form: "line",
      categories,
      rows,
      sourceRows,
      series,
      valueLabels,
      markLatest: true,
    }),
  };
}

function compileGroupedLine(
  result: QueryResult,
  groupKey: string,
  yKey: string,
  categories: string[],
  posByBucket: Map<number, number>,
  columnByKey: Map<string, ColumnMetadata>,
  labelMap: Map<string, ColumnMetadata>,
  valueLabels: ViewPreferences["value_labels"],
): LineResult {
  const measure = columnByKey.get(yKey);
  if (!measure) return { fallback: "折线图所选指标不存在，已切换为表格。" };
  const groupLabelCol = labelMap.get(groupKey);
  const bucketCount = result.metadata.buckets.length;

  const groups: { key: string; label: string }[] = [];
  const groupIndexByKey = new Map<string, number>();
  const cellMap = new Map<string, PivotCellEntry>();

  for (let rowIndex = 0; rowIndex < result.rows.length; rowIndex += 1) {
    const row = result.rows[rowIndex];
    const bucketIdx = rowBucketIndex(row, bucketCount);
    if (bucketIdx === null) continue;
    const pos = posByBucket.get(bucketIdx);
    if (pos === undefined) continue;
    const resolved = resolveDimensionDisplay(row, groupKey, groupLabelCol);
    let gIdx = groupIndexByKey.get(resolved.key);
    if (gIdx === undefined) {
      gIdx = groups.length;
      groupIndexByKey.set(resolved.key, gIdx);
      groups.push({ key: resolved.key, label: resolved.label });
    }
    const coord = `${pos}|s${gIdx}`;
    if (cellMap.has(coord)) {
      return { fallback: "同一时间与拆分维度坐标包含多行数据，无法绘制折线图，已切换为表格。" };
    }
    cellMap.set(coord, { value: toNumber(toCell(row[yKey])), source: rowIndex });
  }

  if (groups.length > PRESENTATION_LIMITS.maxLineSeries) {
    return {
      fallback: `折线图系列数（${groups.length} 条）超过可读上限（${PRESENTATION_LIMITS.maxLineSeries} 条），已切换为表格。`,
    };
  }

  const series = buildSingleMeasureSeries(
    groups.map((group) => group.label),
    yKey,
    measure,
  );
  const { rows, sourceRows } = materializePivotRows(
    categories,
    "t",
    series,
    cellMap,
    measure.drilldown_available === true,
  );

  return {
    chart: buildCartesianChart({
      form: "line",
      categories,
      rows,
      sourceRows,
      series,
      valueLabels,
      markLatest: true,
    }),
  };
}

function compileMeasureLine(
  result: QueryResult,
  measureKeys: string[],
  y2Set: ReadonlySet<string>,
  categories: string[],
  posByBucket: Map<number, number>,
  columnByKey: Map<string, ColumnMetadata>,
  display: Record<string, SeriesDisplay> | undefined,
  valueLabels: ViewPreferences["value_labels"],
): LineResult {
  if (measureKeys.length > PRESENTATION_LIMITS.maxLineSeries) {
    return {
      fallback: `折线图系列数（${measureKeys.length} 条）超过可读上限（${PRESENTATION_LIMITS.maxLineSeries} 条），已切换为表格。`,
    };
  }
  const series: SeriesDef[] = [];
  for (let i = 0; i < measureKeys.length; i += 1) {
    const key = measureKeys[i];
    const measure = columnByKey.get(key);
    if (!measure) return { fallback: "折线图所选指标不存在，已切换为表格。" };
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

  const bucketCount = result.metadata.buckets.length;
  const rowByPos = new Map<number, { row: ResultRow; source: number }>();
  for (let rowIndex = 0; rowIndex < result.rows.length; rowIndex += 1) {
    const row = result.rows[rowIndex];
    const bucketIdx = rowBucketIndex(row, bucketCount);
    if (bucketIdx === null) continue;
    const pos = posByBucket.get(bucketIdx);
    if (pos === undefined) continue;
    if (rowByPos.has(pos)) {
      return { fallback: "同一时间坐标包含多行数据，无法绘制折线图，已切换为表格。" };
    }
    rowByPos.set(pos, { row, source: rowIndex });
  }

  const sourceRows: ChartSourceRow[] = [];
  const rows: ChartRow[] = categories.map((label, pos) => {
    const hit = rowByPos.get(pos);
    const chartRow: ChartRow = { t: label };
    const sources: Record<string, number> = {};
    series.forEach((item, index) => {
      const key = measureKeys[index];
      const measure = columnByKey.get(key);
      const val = hit ? toNumber(toCell(hit.row[key])) : null;
      chartRow[item.key] = val;
      if (hit && val !== null && measure?.drilldown_available === true) {
        sources[item.key] = hit.source;
      }
    });
    sourceRows.push(Object.keys(sources).length ? { series: sources } : {});
    return chartRow;
  });

  // buildCartesianChart 使用 series.column 匹配 display 偏好；同时仅对可下钻数据点填充 sourceRows，避免不可下钻指标产生伪下钻点。
  return {
    chart: buildCartesianChart({
      form: "line",
      categories,
      rows,
      sourceRows,
      series,
      display,
      valueLabels,
      markLatest: true,
    }),
  };
}

export function compileLine(
  result: QueryResult,
  pool: ChannelPool,
  intent: PresentationIntent,
  prefs: ViewPreferences,
  columnByKey: Map<string, ColumnMetadata>,
  labelMap: Map<string, ColumnMetadata>,
): LineResult {
  const buckets = result.metadata.buckets;
  if (buckets.length < 2) {
    return { fallback: "折线图需要多个期间，单期间结果已切换为表格。" };
  }
  const channels = assignChannels("line", pool, intent);
  if (!channels) {
    if (pool.dimensions.length > 1) {
      return { fallback: "折线图最多支持 1 个拆分维度，当前分组过多，已切换为表格。" };
    }
    if (intent.y2?.length && intent.groupBy) {
      return { fallback: "折线图使用拆分维度时不支持双轴，已切换为表格。" };
    }
    return { fallback: "当前维度、指标或单位与折线图不匹配，已切换为表格。" };
  }

  const display = channels.groupBy ? undefined : seriesDisplayMap(prefs);
  const valueLabels =
    channels.groupBy && prefs.value_labels === "main" ? undefined : prefs.value_labels;

  // 同指标主期间与对照期间等长时，使用同比叠加折线便于直接对比。
  const primaryBuckets = buckets
    .map((bucket, index) => ({ bucket, index }))
    .filter((item) => item.bucket.kind === "primary");
  const comparisonBuckets = buckets
    .map((bucket, index) => ({ bucket, index }))
    .filter((item) => item.bucket.kind === "comparison");

  if (
    !channels.groupBy &&
    channels.y.length === 1 &&
    !channels.y2?.length &&
    primaryBuckets.length >= 2 &&
    comparisonBuckets.length > 0 &&
    comparisonBuckets.length % primaryBuckets.length === 0
  ) {
    return compileOverlayLine(
      result,
      channels.y[0],
      primaryBuckets,
      comparisonBuckets,
      columnByKey,
      valueLabels,
    );
  }

  const orderedBucketIndices = chronologicalBucketOrder(buckets);
  const bucketLabels = formatBucketLabels(buckets);
  const categories = orderedBucketIndices.map((idx) => bucketLabels[idx]);
  const posByBucket = new Map(orderedBucketIndices.map((bucketIdx, pos) => [bucketIdx, pos]));

  if (channels.groupBy) {
    return compileGroupedLine(
      result,
      channels.groupBy,
      channels.y[0],
      categories,
      posByBucket,
      columnByKey,
      labelMap,
      valueLabels,
    );
  }

  return compileMeasureLine(
    result,
    [...channels.y, ...(channels.y2 ?? [])],
    new Set(channels.y2 ?? []),
    categories,
    posByBucket,
    columnByKey,
    display,
    valueLabels,
  );
}
