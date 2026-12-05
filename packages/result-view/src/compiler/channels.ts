import {
  validateVisualPreferences,
  type ChannelPool,
  type ColumnMetadata,
  type Presentation,
  type PresentationIntent,
  type QueryResult,
  type ViewPreferences,
} from "@pa/semantic";
import type {
  ChartRow,
  ChartSourceRow,
  ColumnFormat,
  SeriesDef,
  SeriesDisplay,
} from "../components/ViewModels.ts";
import { isRateFormat, toCell } from "./format.ts";

export type PivotCellEntry = {
  value: number | null;
  source: number;
};

export function isAdditiveMeasure(column: ColumnMetadata): boolean {
  if (column.additive === false) return false;
  if (isRateFormat(column.format)) return false;
  if (column.additive === true) return true;
  if (column.provenance?.kind === "percent_of_total" || column.provenance?.kind === "calc") {
    return false;
  }
  return true;
}

export function isConstantEchoDimension(result: QueryResult, dim: ColumnMetadata): boolean {
  if (dim.locked_single_value === true) return true;
  if (result.rows.length <= 1) return false;
  const distinct = new Set<string>();
  for (const row of result.rows) {
    const val = toCell(row[dim.key]);
    distinct.add(val === null ? '"null"' : JSON.stringify([typeof val, val]));
    if (distinct.size > 1) return false;
  }
  return true;
}

export function companionShareColumn(
  measures: ColumnMetadata[],
  baseMeasure: ColumnMetadata,
): ColumnMetadata | undefined {
  const metricId = baseMeasure.provenance?.metric ?? baseMeasure.metric;
  if (!metricId) return undefined;
  return measures.find(
    (candidate) =>
      candidate.key !== baseMeasure.key &&
      candidate.provenance?.kind === "percent_of_total" &&
      candidate.provenance.metric === metricId,
  );
}

export function auxiliaryShareKeys(
  measures: ColumnMetadata[],
  explicitSelection: ReadonlySet<string>,
): Set<string> {
  const primaryMetricIds = new Set(
    measures.flatMap((measure) => {
      if (measure.provenance?.kind !== "metric") return [];
      const id = measure.provenance.metric ?? measure.metric;
      return id ? [id] : [];
    }),
  );
  const auxiliary = new Set<string>();
  for (const measure of measures) {
    if (
      measure.provenance?.kind === "percent_of_total" &&
      measure.provenance.metric &&
      primaryMetricIds.has(measure.provenance.metric) &&
      !explicitSelection.has(measure.key)
    ) {
      auxiliary.add(measure.key);
    }
  }
  return auxiliary;
}

export function channelPool(
  result: QueryResult,
  options: { includeLockedDimensions?: boolean; excludeMeasures?: ReadonlySet<string> } = {},
): ChannelPool {
  const dimensions = result.columns
    .filter(
      (col) =>
        col.role === "dimension" &&
        !col.label_for &&
        (options.includeLockedDimensions || !isConstantEchoDimension(result, col)),
    )
    .map((col) => col.key);
  const measures = result.columns.filter(
    (col) => col.role === "measure" && !options.excludeMeasures?.has(col.key),
  );
  return {
    dimensions,
    measures: measures.map((col) => col.key),
    scales: Object.fromEntries(measures.map((col) => [col.key, col.format ?? "number"])),
    additive: Object.fromEntries(measures.map((col) => [col.key, isAdditiveMeasure(col)])),
    hasTime: result.metadata.buckets.length > 1,
  };
}

function normalizedScale(format: ColumnFormat | undefined): string {
  if (!format || format === "integer" || format === "decimal") return "number";
  return format;
}

export function axesHaveDistinctUniformScales(series: SeriesDef[]): boolean {
  for (const axis of [0, 1] as const) {
    const onAxis = series.filter((item) => item.axis === axis);
    const scales = new Set(onAxis.map((item) => normalizedScale(item.format)));
    if (scales.size > 1) return false;
  }
  return true;
}

export function seriesDisplayMap(
  prefs: ViewPreferences,
): Record<string, SeriesDisplay> | undefined {
  if (!prefs.series) return undefined;
  const entries = Object.entries(prefs.series).map(([key, style]): [string, SeriesDisplay] => [
    key,
    {
      ...(style.color ? { color: style.color } : {}),
      ...(style.form ? { type: style.form } : {}),
    },
  ]);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

export function safeVisualPreferences(
  intent: PresentationIntent,
  raw: Presentation["preferences"],
): ViewPreferences {
  if (!raw) return {};
  try {
    return validateVisualPreferences(intent, raw);
  } catch {
    return {};
  }
}

export function buildSingleMeasureSeries(
  names: readonly string[],
  yKey: string,
  measure: ColumnMetadata,
): SeriesDef[] {
  return names.map((name, idx) => ({
    key: `s${idx}`,
    name,
    ...(measure.drilldown_available === true ? { column: yKey } : {}),
    format: measure.format ?? "number",
    ...(measure.decimals !== undefined ? { decimals: measure.decimals } : {}),
    axis: 0 as const,
  }));
}

export function materializePivotRows(
  categories: readonly string[],
  categoryField: "t" | "label",
  series: readonly SeriesDef[],
  cellMap: ReadonlyMap<string, PivotCellEntry>,
  drilldownAvailable: boolean,
): { rows: ChartRow[]; sourceRows: ChartSourceRow[] } {
  const sourceRows: ChartSourceRow[] = [];
  const rows: ChartRow[] = categories.map((label, pos) => {
    const chartRow: ChartRow = { [categoryField]: label };
    const sources: Record<string, number> = {};
    for (const item of series) {
      const entry = cellMap.get(`${pos}|${item.key}`);
      chartRow[item.key] = entry?.value ?? null;
      if (entry && entry.value !== null && drilldownAvailable) {
        sources[item.key] = entry.source;
      }
    }
    sourceRows.push(Object.keys(sources).length ? { series: sources } : {});
    return chartRow;
  });
  return { rows, sourceRows };
}
