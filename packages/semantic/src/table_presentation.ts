import { z } from "zod";
import { id } from "./primitives.ts";
import { yearMonth } from "./time_contract.ts";
import {
  chronologicalBucketIndices,
  comparisonPairs,
  resultDimensionKey,
  rowBucketIndex,
  type ComparisonPair,
} from "./result_coordinates.ts";
import type { Bucket, ColumnMetadata, QueryResult, ResultRow } from "./query_result.ts";

export const MAX_TABLE_LEAF_COLUMNS = 240;

export const tableAxis = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("metrics") }),
  z.strictObject({ kind: z.literal("time") }),
  z.strictObject({ kind: z.literal("dimension"), dimension: id }),
]);
export type TableAxis = z.infer<typeof tableAxis>;

export function tableAxisKey(axis: TableAxis): string {
  return axis.kind === "dimension" ? `dimension:${axis.dimension}` : axis.kind;
}

// 按年份分列的月度表把期间拆成年份与月份两个轴，只由自动布局生成。
type PivotAxis = TableAxis | { kind: "year" } | { kind: "month" };
const isTimeAxis = (axis: PivotAxis) =>
  axis.kind === "time" || axis.kind === "year" || axis.kind === "month";

export type TableAxisValue = {
  key: string;
  value: string | number;
  source?: number;
  measure?: ColumnMetadata;
};

export type TableComparisonGroup = {
  key: string;
  label: string;
  pairs: ReadonlyMap<number, ComparisonPair>;
};

type TableLeaf = {
  parts: TableAxisValue[];
  measure: ColumnMetadata;
  coordinate: string;
} & ({ kind: "value" } | { kind: "delta"; timeAxis: number; group: TableComparisonGroup });

export type TableLayoutStatus =
  | { state: "applied"; leafColumns: number }
  | {
      state: "fallback";
      leafColumns: number;
      reason: "duplicate_coordinate" | "missing_axis" | "invalid_axis" | "summary_conflict";
      message: string;
    }
  | {
      state: "error";
      leafColumns: number;
      limit: number;
      reason: "resource_limit";
      message: string;
    };

type TableStructure = {
  dimensions: ColumnMetadata[];
  measures: ColumnMetadata[];
  hasTime: boolean;
  columns?: TableAxis[];
  layout: TableLayoutStatus;
};

export type TablePresentationPlan = TableStructure &
  (
    | { kind: "flat" }
    | {
        kind: "pivot";
        rowAxes: PivotAxis[];
        columnAxes: PivotAxis[];
        leaves: TableLeaf[];
        detail: { parts: TableAxisValue[]; sources: ReadonlyMap<string, number> }[];
        summary: ReadonlyMap<string, number>;
      }
  );

export function isMonthlyYearPivotEligible(
  buckets: readonly Pick<Bucket, "from" | "to" | "observation">[],
): boolean {
  const months = new Set(buckets.map((bucket) => bucket.from));
  const years = new Set(buckets.map((bucket) => bucket.from.slice(0, 4)));
  return (
    years.size > 1 &&
    months.size === buckets.length &&
    buckets.every(
      (bucket) =>
        bucket.from === bucket.to &&
        yearMonth.safeParse(bucket.from).success &&
        !bucket.observation?.occurrence,
    )
  );
}

type ResolvedAxis = {
  values: TableAxisValue[];
  valueOf: (row: ResultRow, measure: ColumnMetadata) => TableAxisValue | undefined;
};

function resolveAxis(
  result: QueryResult,
  measures: ColumnMetadata[],
  axis: PivotAxis,
): ResolvedAxis {
  if (axis.kind === "metrics") {
    const values = measures.map((measure) => ({
      key: `metric:${measure.key}`,
      value: measure.title,
      measure,
    }));
    const byKey = new Map(values.map((value) => [value.measure.key, value]));
    return { values, valueOf: (_row, measure) => byKey.get(measure.key) };
  }
  if (axis.kind === "dimension") {
    const keyOf = (row: ResultRow) =>
      `field:${axis.dimension}:${resultDimensionKey(row[axis.dimension])}`;
    const byKey = new Map<string, TableAxisValue>();
    result.rows.forEach((row, source) => {
      const key = keyOf(row);
      if (!byKey.has(key)) byKey.set(key, { key, value: key, source });
    });
    return { values: [...byKey.values()], valueOf: (row) => byKey.get(keyOf(row)) };
  }
  const { buckets } = result.metadata;
  const byIndex = new Map<number, TableAxisValue>();
  const byKey = new Map<string, TableAxisValue>();
  const level = axis.kind === "time" ? "bucket" : axis.kind;
  for (const index of chronologicalBucketIndices(buckets)) {
    const month = buckets[index].from;
    const value =
      level === "year" ? month.slice(0, 4) : level === "month" ? month.slice(5, 7) : index;
    const key = `time:${level}:${value}`;
    const part = byKey.get(key) ?? { key, value };
    byKey.set(key, part);
    byIndex.set(index, part);
  }
  const values = [...byKey.values()];
  if (level !== "bucket") values.sort((a, b) => String(a.value).localeCompare(String(b.value)));
  return {
    values,
    valueOf: (row) => {
      const index = rowBucketIndex(row, buckets.length);
      return index === null ? undefined : byIndex.get(index);
    },
  };
}

function comparisonGroups(result: QueryResult, resolved: ResolvedAxis, measure: ColumnMetadata) {
  const groups = new Map<
    string,
    Map<string, { key: string; label: string; pairs: Map<number, ComparisonPair> }>
  >();
  for (const baselines of comparisonPairs(result).values()) {
    for (const pair of baselines.values()) {
      const primary = resolved.valueOf({ bucket_idx: pair.primary_bucket }, measure);
      const baseline = resolved.valueOf({ bucket_idx: pair.comparison_bucket }, measure);
      if (!primary || !baseline) continue;
      let byBaseline = groups.get(primary.key);
      if (!byBaseline) {
        byBaseline = new Map();
        groups.set(primary.key, byBaseline);
      }
      let group = byBaseline.get(baseline.key);
      if (!group) {
        group = {
          key: `delta:${primary.key}:${baseline.key}`,
          label: pair.label,
          pairs: new Map(),
        };
        byBaseline.set(baseline.key, group);
      } else if (group.label !== pair.label) {
        group.label = `较${baseline.value}年`;
      }
      group.pairs.set(pair.primary_bucket, pair);
    }
  }
  return groups;
}

function coordinates(axes: ResolvedAxis[], row: ResultRow, measure: ColumnMetadata) {
  const parts: TableAxisValue[] = [];
  for (const axis of axes) {
    const part = axis.valueOf(row, measure);
    if (!part) return null;
    parts.push(part);
  }
  return { parts, key: coordinateKey(parts) };
}

const coordinateKey = (parts: TableAxisValue[]) => JSON.stringify(parts.map((part) => part.key));

export function validateTableAxes(
  columns: readonly TableAxis[],
  dimensions: readonly string[],
  hasTime: boolean,
  includeTotals: boolean,
) {
  const axes = columns.filter((axis) => axis.kind !== "time" || hasTime);
  if (new Set(axes.map(tableAxisKey)).size !== axes.length) {
    return {
      valid: false,
      reason: "invalid_axis",
      message: "表格列轴不能重复",
    } as const;
  }
  for (const axis of axes) {
    if (axis.kind !== "dimension") continue;
    if (!dimensions.includes(axis.dimension)) {
      return {
        valid: false,
        reason: "missing_axis",
        message: `表格列轴引用了不存在的维度「${axis.dimension}」`,
      } as const;
    }
    if (includeTotals) {
      return {
        valid: false,
        reason: "summary_conflict",
        message: "开启总计时业务维度不能留在列轴",
      } as const;
    }
  }
  return { valid: true, columns: axes } as const;
}

export function resolveTablePresentation(
  result: QueryResult,
  columns?: readonly TableAxis[],
  includeTotals = result.summary_rows.length > 0,
): TablePresentationPlan {
  const dimensions = result.columns.filter((col) => col.role === "dimension" && !col.label_for);
  const measures = result.columns.filter((col) => col.role === "measure");
  const { buckets } = result.metadata;
  const hasTime = buckets.length > 1;
  const axes =
    columns &&
    validateTableAxes(
      columns,
      dimensions.map(({ key }) => key),
      hasTime,
      includeTotals,
    );
  const base = { dimensions, measures, hasTime, columns: axes?.valid ? axes.columns : undefined };
  const limit = MAX_TABLE_LEAF_COLUMNS;
  const overLimit = (leafColumns: number): TablePresentationPlan => ({
    kind: "flat",
    ...base,
    layout: {
      state: "error",
      leafColumns,
      limit,
      reason: "resource_limit",
      message: `表格列数（${leafColumns} 列）超过渲染上限（${limit} 列），请调整列轴或缩小查询范围。`,
    },
  });
  const flat = (): TablePresentationPlan => ({
    kind: "flat",
    ...base,
    layout: { state: "applied", leafColumns: measures.length },
  });
  const fallback = (
    reason: Extract<TableLayoutStatus, { state: "fallback" }>["reason"],
    cause: string,
  ): TablePresentationPlan => ({
    kind: "flat",
    ...base,
    layout: {
      state: "fallback",
      leafColumns: measures.length,
      reason,
      message: `${cause}，已回退为明细表。`,
    },
  });

  if (measures.length > limit) return overLimit(measures.length);

  const metricAxis: PivotAxis = { kind: "metrics" };
  const timeAxis: PivotAxis = { kind: "time" };
  let rowAxes: PivotAxis[];
  let columnAxes: PivotAxis[];

  if (!axes) {
    if (hasTime && !dimensions.length && isMonthlyYearPivotEligible(buckets)) {
      rowAxes = [{ kind: "month" }];
      columnAxes = [metricAxis, { kind: "year" }];
    } else if (hasTime && (dimensions.length || result.metadata.comparison_pairs?.length)) {
      rowAxes = dimensions.map(({ key }) => ({ kind: "dimension", dimension: key }));
      columnAxes = [metricAxis, timeAxis];
    } else {
      return flat();
    }
  } else {
    if (!axes.valid) return fallback(axes.reason, axes.message);
    const selected = axes.columns;
    columnAxes = [...selected];
    if (!selected.some((axis) => axis.kind === "metrics")) {
      const index = columnAxes.findIndex((axis) => axis.kind === "time");
      columnAxes.splice(index < 0 ? columnAxes.length : index, 0, metricAxis);
    }
    if (columnAxes.length === 1) return flat();
    rowAxes = dimensions.flatMap(({ key }): PivotAxis[] =>
      selected.some((axis) => axis.kind === "dimension" && axis.dimension === key)
        ? []
        : [{ kind: "dimension", dimension: key }],
    );
    if (hasTime && !selected.some((axis) => axis.kind === "time")) rowAxes.push(timeAxis);
  }

  if (!measures.length) return flat();
  const resolvedRows = rowAxes.map((axis) => resolveAxis(result, measures, axis));
  const resolvedColumns = columnAxes.map((axis) => resolveAxis(result, measures, axis));
  if (resolvedColumns.some((axis) => axis.values.length === 0)) return flat();
  const timeIndex = columnAxes.findIndex(isTimeAxis);
  const comparisons =
    timeIndex < 0 ? undefined : comparisonGroups(result, resolvedColumns[timeIndex], measures[0]);
  const valueSets = resolvedColumns.map((axis, index) =>
    axis.values.flatMap((part): { part: TableAxisValue; group?: TableComparisonGroup }[] => [
      { part },
      ...(index === timeIndex
        ? [...(comparisons?.get(part.key)?.values() ?? [])].map((group) => ({ part, group }))
        : []),
    ]),
  );
  const leafColumns = valueSets.reduce((count, values) => count * values.length, 1);
  if (leafColumns > limit) return overLimit(leafColumns);

  const combinations = valueSets.reduce<(typeof valueSets)[number][]>(
    (combos, values) => combos.flatMap((combo) => values.map((value) => [...combo, value])),
    [[]],
  );
  const leaves = combinations.map((combo): TableLeaf => {
    const parts = combo.map(({ part }) => part);
    const measure = parts.find((part) => part.measure)?.measure;
    if (!measure) throw new Error("表格列轴缺少指标");
    const base = { parts, measure, coordinate: coordinateKey(parts) };
    const group = combo[timeIndex]?.group;
    return group
      ? { ...base, kind: "delta", timeAxis: timeIndex, group }
      : { ...base, kind: "value" };
  });

  // Sources index the original result arrays, independently of display order.
  const detail = new Map<string, { parts: TableAxisValue[]; sources: Map<string, number> }>();
  for (const [source, row] of result.rows.entries()) {
    for (const measure of measures) {
      const rowCoordinate = coordinates(resolvedRows, row, measure);
      const columnCoordinate = coordinates(resolvedColumns, row, measure);
      if (!rowCoordinate || !columnCoordinate) continue;
      let entry = detail.get(rowCoordinate.key);
      if (!entry) {
        entry = { parts: rowCoordinate.parts, sources: new Map() };
        detail.set(rowCoordinate.key, entry);
      }
      if (entry.sources.has(columnCoordinate.key)) {
        return fallback(
          "duplicate_coordinate",
          "同一行轴、列轴与指标坐标对应多条结果，无法在不聚合的前提下透视",
        );
      }
      entry.sources.set(columnCoordinate.key, source);
    }
  }
  const summary = new Map<string, number>();
  for (const [source, row] of result.summary_rows.entries()) {
    for (const measure of measures) {
      const coordinate = coordinates(resolvedColumns, row, measure);
      if (!coordinate) continue;
      if (summary.has(coordinate.key)) {
        return fallback("duplicate_coordinate", "总计行在同一列轴与指标坐标上出现多条结果");
      }
      summary.set(coordinate.key, source);
    }
  }
  const orderedDetail =
    rowAxes.length === 1 && isTimeAxis(rowAxes[0])
      ? resolvedRows[0].values.flatMap((part) => {
          const entry = detail.get(coordinateKey([part]));
          return entry ? [entry] : [];
        })
      : [...detail.values()];
  return {
    kind: "pivot",
    ...base,
    rowAxes,
    columnAxes,
    leaves,
    detail: orderedDetail,
    summary,
    layout: { state: "applied", leafColumns },
  };
}
