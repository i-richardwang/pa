import type { ColumnMetadata, QueryResult, ResultRow } from "@pa/semantic";
import { rowBucketIndex } from "./table_layout.ts";

export type DrilldownTarget = {
  /** 对应 `QueryResult.rows` 的下标；整段 KPI 下钻且非单行结果时为 `-1`。 */
  rowIndex: number;
  columnKey: string;
  metric?: string;
  dimensions: ResultRow;
  period?: { from: string; to: string; label?: string };
  bucketIdx?: number;
  summary?: boolean;
};

export type DrillCell = {
  column: string;
  metric?: string;
  cell_coordinates: ResultRow;
  bucket_idx: number;
  summary?: boolean;
};

export type DrillAction = (cell: DrillCell) => void;

export function resolveDrilldownTarget(
  result: QueryResult,
  rowIndex: number,
  columnKey: string,
  options: {
    period?: { from: string; to: string; label?: string };
    summary?: boolean;
  } = {},
): DrilldownTarget | null {
  const col = result.columns.find((candidate) => candidate.key === columnKey);
  if (col?.role !== "measure" || col.drilldown_available !== true) return null;

  const anchor = result.metadata.selection_scope.anchor_bucket;
  const fallbackBucketIdx = anchor >= 0 && anchor < result.metadata.buckets.length ? anchor : 0;

  if (options.summary) {
    const bucket = result.metadata.buckets[fallbackBucketIdx];
    const period = options.period ?? (bucket ? { from: bucket.from, to: bucket.to } : col.period);
    return {
      rowIndex,
      columnKey,
      ...(col.metric !== undefined ? { metric: col.metric } : {}),
      dimensions: {},
      ...(period ? { period } : {}),
      bucketIdx: fallbackBucketIdx,
      summary: true,
    };
  }

  const row = result.rows[rowIndex];
  if (!row || row[columnKey] == null) return null;

  const dimensions: ResultRow = {};
  for (const candidate of result.columns) {
    if (candidate.role === "dimension" && !candidate.label_for) {
      dimensions[candidate.key] = row[candidate.key] ?? null;
    }
  }
  const parsedIdx = rowBucketIndex(row, result.metadata.buckets.length);
  const bucketIdx = parsedIdx ?? fallbackBucketIdx;
  const colPeriod = col.periods?.[bucketIdx];
  const bucket = colPeriod ?? result.metadata.buckets[bucketIdx];
  const evaluated = colPeriod?.evaluated;
  const period =
    options.period ??
    (evaluated
      ? { from: evaluated.from, to: evaluated.to }
      : bucket
        ? { from: bucket.from, to: bucket.to }
        : col.period);

  return {
    rowIndex,
    columnKey,
    ...(col.metric !== undefined ? { metric: col.metric } : {}),
    dimensions,
    ...(period ? { period } : {}),
    bucketIdx,
  };
}

export function toDrillCell(target: DrilldownTarget): DrillCell {
  return {
    column: target.columnKey,
    ...(target.metric !== undefined ? { metric: target.metric } : {}),
    cell_coordinates: target.dimensions,
    bucket_idx: target.bucketIdx ?? 0,
    ...(target.summary ? { summary: true } : {}),
  };
}

export function drillCell(
  result: QueryResult,
  row: ResultRow,
  col: ColumnMetadata,
  summary = false,
): DrillCell | undefined {
  if (!col.drilldown_available || row[col.key] == null) return undefined;
  const coords: ResultRow = {};
  if (!summary) {
    for (const candidate of result.columns) {
      if (candidate.role === "dimension" && !candidate.label_for) {
        coords[candidate.key] = row[candidate.key] ?? null;
      }
    }
  }
  const parsedIdx = rowBucketIndex(row, result.metadata.buckets.length);
  return {
    column: col.key,
    ...(col.metric !== undefined ? { metric: col.metric } : {}),
    cell_coordinates: coords,
    bucket_idx: parsedIdx ?? 0,
    ...(summary ? { summary: true } : {}),
  };
}
