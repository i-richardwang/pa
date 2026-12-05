import {
  PRESENTATION_LIMITS,
  type Bucket,
  type ColumnMetadata,
  type PresentationIntent,
  type QueryResult,
  type ResultRow,
  type TableShadingPreferences,
} from "@pa/semantic";
import type {
  Cell,
  ColumnFormat,
  TableColumn,
  TableHeaderPart,
  TableModel,
} from "../components/ViewModels.ts";
import { cellLabel, isBlankCell, periodLabel, toCell } from "./format.ts";
import { compileTableShading, type ShadingScale, shadingDataScale } from "./table_shading.ts";

export type TableAxis =
  | { kind: "metrics" }
  | { kind: "time"; level: "bucket" | "year" | "month" }
  | { kind: "field"; column: string };

export type TableLayoutStatus =
  | {
      state: "applied";
      leafColumns: number;
    }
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

export type TableCompilation = {
  table: TableModel;
  layout: TableLayoutStatus;
};

type AxisValue = {
  key: string;
  label: string;
  cell: Cell;
  measure?: ColumnMetadata;
};

type ResolvedAxis = {
  axis: TableAxis;
  title: string;
  formatKey: string;
  values: AxisValue[];
  valueOf: (row: ResultRow, measure?: ColumnMetadata) => AxisValue | null;
};

const YEAR_MONTH_PATTERN = /^\d{4}-\d{2}$/;

function isMonthlyBucket(bucket: Bucket): boolean {
  return (
    bucket.from === bucket.to &&
    YEAR_MONTH_PATTERN.test(bucket.from) &&
    !bucket.observation?.occurrence
  );
}

function isFullYearBucket(bucket: Bucket): boolean {
  return (
    YEAR_MONTH_PATTERN.test(bucket.from) &&
    YEAR_MONTH_PATTERN.test(bucket.to) &&
    bucket.from.slice(0, 4) === bucket.to.slice(0, 4) &&
    bucket.from.endsWith("-01") &&
    bucket.to.endsWith("-12") &&
    !bucket.observation?.occurrence
  );
}

function cellKey(value: Cell): string {
  return isBlankCell(value) ? '"blank"' : JSON.stringify([typeof value, value]);
}

function uniqueAxisValues(values: AxisValue[]): AxisValue[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    if (seen.has(value.key)) return false;
    seen.add(value.key);
    return true;
  });
}

function cartesian<T>(sets: T[][]): T[][] {
  return sets.reduce<T[][]>(
    (rows, values) => rows.flatMap((row) => values.map((value) => [...row, value])),
    [[]],
  );
}

export function buildLabelColumnMap(result: QueryResult): Map<string, ColumnMetadata> {
  const map = new Map<string, ColumnMetadata>();
  for (const column of result.columns) {
    if (column.role === "dimension" && column.label_for) {
      map.set(column.label_for, column);
    }
  }
  return map;
}

export function resolveDimensionDisplay(
  row: ResultRow,
  dimKey: string,
  labelCol?: ColumnMetadata,
): { raw: Cell; display: Cell; key: string; label: string } {
  const raw = toCell(row[dimKey]);
  const labelCell = labelCol ? toCell(row[labelCol.key]) : null;
  const display = !isBlankCell(labelCell) ? labelCell : raw;
  return {
    raw,
    display,
    key: cellKey(raw),
    label: cellLabel(display),
  };
}

export function rowBucketIndex(row: ResultRow, bucketCount: number): number | null {
  const raw = row.bucket_idx;
  const idx =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== ""
        ? Number(raw)
        : Number.NaN;
  return Number.isInteger(idx) && idx >= 0 && idx < bucketCount ? idx : null;
}

export function formatBucketLabels(buckets: readonly Bucket[]): string[] {
  const waveCounts = new Map<string, number>();
  for (const bucket of buckets) {
    const occ = bucket.observation?.occurrence;
    if (occ) {
      const name = occ.title || occ.date;
      waveCounts.set(name, (waveCounts.get(name) ?? 0) + 1);
    }
  }

  const baseLabels = buckets.map((bucket) => {
    const occ = bucket.observation?.occurrence;
    let label: string;
    if (occ) {
      const name = occ.title || occ.date;
      label = (waveCounts.get(name) ?? 0) > 1 ? `${name} · ${occ.date}` : name;
    } else if (isFullYearBucket(bucket)) {
      label = `${bucket.from.slice(0, 4)}年`;
    } else {
      label = periodLabel(bucket);
    }
    if (bucket.observation?.status === "no_release" && !occ) {
      label = `${label}（未投放）`;
    } else if (bucket.observation?.status === "not_observed") {
      label = `${label}（未观测）`;
    }
    return label;
  });

  const labelCounts = new Map<string, number>();
  for (const label of baseLabels) {
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }
  return baseLabels.map((label, index) => {
    if ((labelCounts.get(label) ?? 0) > 1 && buckets[index]?.kind === "comparison") {
      return `${label}（对照）`;
    }
    return label;
  });
}

function chronologicalBucketIndices(buckets: readonly Bucket[]): number[] {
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

function buildFlatTable(
  result: QueryResult,
  dimensions: ColumnMetadata[],
  measures: ColumnMetadata[],
  labelMap: Map<string, ColumnMetadata>,
  hasTime: boolean,
  bucketLabels: string[],
): TableModel {
  const columns: TableColumn[] = [];
  if (hasTime) {
    columns.push({
      label: "期间",
      formatKey: "bucket_idx",
      numeric: false,
      drillable: false,
      headerPath: [{ key: "time:bucket", label: "期间" }],
    });
  }
  for (const dim of dimensions) {
    columns.push({
      label: dim.title,
      formatKey: dim.key,
      numeric: false,
      drillable: false,
      headerPath: [{ key: `field:${dim.key}`, label: dim.title }],
    });
  }
  for (const measure of measures) {
    columns.push({
      label: measure.title,
      formatKey: measure.key,
      ...(measure.format ? { format: measure.format } : {}),
      ...(measure.decimals !== undefined ? { decimals: measure.decimals } : {}),
      numeric: true,
      drillable: measure.drilldown_available === true,
      headerPath: [{ key: `metric:${measure.key}`, label: measure.title }],
    });
  }

  const timeOffset = hasTime ? 1 : 0;
  const dimOffset = timeOffset + dimensions.length;

  const rows: Cell[][] = result.rows.map((row) => {
    const out: Cell[] = [];
    if (hasTime) {
      const idx = rowBucketIndex(row, bucketLabels.length);
      out.push(idx !== null ? bucketLabels[idx] : null);
    }
    for (const dim of dimensions) {
      out.push(resolveDimensionDisplay(row, dim.key, labelMap.get(dim.key)).display);
    }
    for (const measure of measures) {
      out.push(toCell(row[measure.key]));
    }
    return out;
  });

  const sourceRows: (number | null)[][] = result.rows.map((row, rowIndex) => {
    const out: (number | null)[] = Array.from<number | null>({ length: dimOffset }).fill(null);
    for (const measure of measures) {
      const value = toCell(row[measure.key]);
      out.push(measure.drilldown_available === true && value !== null ? rowIndex : null);
    }
    return out;
  });

  let summaryRows: Cell[][] | undefined;
  if (result.summary_rows.length > 0) {
    summaryRows = result.summary_rows.map((row) => {
      const out: Cell[] = [];
      if (hasTime) {
        const idx = rowBucketIndex(row, bucketLabels.length);
        out.push(idx !== null ? bucketLabels[idx] : "总计");
      }
      dimensions.forEach((_, index) => {
        out.push(index === 0 ? "总计" : null);
      });
      for (const measure of measures) {
        out.push(toCell(row[measure.key]));
      }
      return out;
    });
  }

  return {
    columns,
    rows,
    sourceRows,
    ...(summaryRows ? { summaryRows } : {}),
  };
}

function resolveAxis(
  result: QueryResult,
  dimensions: ColumnMetadata[],
  measures: ColumnMetadata[],
  labelMap: Map<string, ColumnMetadata>,
  bucketLabels: string[],
  axis: TableAxis,
): ResolvedAxis | null {
  if (axis.kind === "metrics") {
    const values: AxisValue[] = [];
    const byKey = new Map<string, AxisValue>();
    for (const measure of measures) {
      const item: AxisValue = {
        key: `metric:${measure.key}`,
        label: measure.title,
        cell: measure.title,
        measure,
      };
      values.push(item);
      byKey.set(measure.key, item);
    }
    return {
      axis,
      title: "指标",
      formatKey: "metrics",
      values,
      valueOf: (_row, measure) => (measure ? (byKey.get(measure.key) ?? null) : null),
    };
  }

  if (axis.kind === "field") {
    const dim = dimensions.find((candidate) => candidate.key === axis.column);
    if (!dim) return null;
    const labelCol = labelMap.get(dim.key);
    const values = uniqueAxisValues(
      result.rows.map((row): AxisValue => {
        const resolved = resolveDimensionDisplay(row, dim.key, labelCol);
        return {
          key: `field:${dim.key}:${resolved.key}`,
          label: resolved.label,
          cell: resolved.display,
        };
      }),
    );
    return {
      axis,
      title: dim.title,
      formatKey: dim.key,
      values,
      valueOf: (row) => {
        const resolved = resolveDimensionDisplay(row, dim.key, labelCol);
        return {
          key: `field:${dim.key}:${resolved.key}`,
          label: resolved.label,
          cell: resolved.display,
        };
      },
    };
  }

  const buckets = result.metadata.buckets;
  if (buckets.length === 0) return null;

  if (axis.level === "year") {
    const years = [...new Set(buckets.map((bucket) => bucket.from.slice(0, 4)))].sort();
    const values: AxisValue[] = years.map((year) => ({
      key: `time:year:${year}`,
      label: year,
      cell: year,
    }));
    const byYear = new Map(values.map((item) => [item.label, item]));
    return {
      axis,
      title: "年份",
      formatKey: "year",
      values,
      valueOf: (row) => {
        const idx = rowBucketIndex(row, buckets.length);
        if (idx === null) return null;
        return byYear.get(buckets[idx].from.slice(0, 4)) ?? null;
      },
    };
  }

  if (axis.level === "month") {
    const months = [...new Set(buckets.map((bucket) => Number(bucket.from.slice(5, 7))))].sort(
      (left, right) => left - right,
    );
    const values: AxisValue[] = months.map((month) => ({
      key: `time:month:${String(month).padStart(2, "0")}`,
      label: `${month}月`,
      cell: `${month}月`,
    }));
    const byMonth = new Map(months.map((month, index) => [month, values[index]]));
    return {
      axis,
      title: "月份",
      formatKey: "month",
      values,
      valueOf: (row) => {
        const idx = rowBucketIndex(row, buckets.length);
        if (idx === null) return null;
        return byMonth.get(Number(buckets[idx].from.slice(5, 7))) ?? null;
      },
    };
  }

  const orderedIndices = chronologicalBucketIndices(buckets);
  const values: AxisValue[] = orderedIndices.map((bucketIdx) => ({
    key: `time:bucket:${bucketIdx}`,
    label: bucketLabels[bucketIdx],
    cell: bucketLabels[bucketIdx],
  }));
  const byIndex = new Map(orderedIndices.map((bucketIdx, pos) => [bucketIdx, values[pos]]));
  return {
    axis,
    title: "期间",
    formatKey: "bucket_idx",
    values,
    valueOf: (row) => {
      const idx = rowBucketIndex(row, buckets.length);
      return idx !== null ? (byIndex.get(idx) ?? null) : null;
    },
  };
}

function withShading(
  table: TableModel,
  measures: ColumnMetadata[],
  shading: TableShadingPreferences | undefined,
): TableModel {
  if (!shading || !table.columns.length) return table;
  // 总计行不参与热力刻度计算，也不着色（DataTable 仅对 tbody 明细行渲染 ShadeChip）。
  const measureKeys = new Set(measures.map((measure) => measure.key));
  const compiled = compileTableShading(shading, table.columns, table.rows, measureKeys);
  return { ...table, shading: compiled };
}

function limitExceeded(leafColumns: number): TableCompilation {
  const limit = PRESENTATION_LIMITS.maxTableLeafColumns;
  return {
    table: { columns: [], rows: [] },
    layout: {
      state: "error",
      leafColumns,
      limit,
      reason: "resource_limit",
      message: `表格列数（${leafColumns} 列）超过渲染上限（${limit} 列），请调整列轴或缩小查询范围。`,
    },
  };
}

function resolveAxes(
  dimensions: ColumnMetadata[],
  measures: ColumnMetadata[],
  hasTime: boolean,
  isMultiYearMonthly: boolean,
  hasSummary: boolean,
  declaredColumns?: PresentationIntent["columns"],
):
  | { kind: "flat" }
  | { kind: "pivot"; rowAxes: TableAxis[]; columnAxes: TableAxis[] }
  | {
      kind: "fallback";
      reason: "missing_axis" | "invalid_axis" | "summary_conflict";
      message: string;
    } {
  if (measures.length === 0) return { kind: "flat" };

  if (declaredColumns === undefined) {
    if (hasTime && dimensions.length > 0) {
      return {
        kind: "pivot",
        rowAxes: dimensions.map((dim): TableAxis => ({ kind: "field", column: dim.key })),
        columnAxes: [{ kind: "metrics" }, { kind: "time", level: "bucket" }],
      };
    }
    if (hasTime && dimensions.length === 0 && isMultiYearMonthly) {
      return {
        kind: "pivot",
        rowAxes: [{ kind: "time", level: "month" }],
        columnAxes: [{ kind: "metrics" }, { kind: "time", level: "year" }],
      };
    }
    return { kind: "flat" };
  }

  if (declaredColumns.length === 0) {
    return { kind: "flat" };
  }

  const filtered = declaredColumns.filter((axis) => axis !== "time" || hasTime);
  if (new Set(filtered).size !== filtered.length) {
    return {
      kind: "fallback",
      reason: "invalid_axis",
      message: "表格列轴不能重复，已回退为明细表。",
    };
  }

  const dimKeySet = new Set(dimensions.map((dim) => dim.key));
  for (const axis of filtered) {
    if (axis !== "time" && axis !== "metrics" && !dimKeySet.has(axis)) {
      return {
        kind: "fallback",
        reason: "missing_axis",
        message: `表格列轴引用了不存在的维度「${axis}」，已回退为明细表。`,
      };
    }
  }

  if (hasSummary && filtered.some((axis) => axis !== "time" && axis !== "metrics")) {
    return {
      kind: "fallback",
      reason: "summary_conflict",
      message: "开启总计时业务维度不能留在列轴，已回退为明细表。",
    };
  }

  if (filtered.length === 0) {
    return { kind: "flat" };
  }

  const columnAxes: TableAxis[] = filtered.map((axis): TableAxis => {
    if (axis === "metrics") return { kind: "metrics" };
    if (axis === "time") return { kind: "time", level: "bucket" };
    return { kind: "field", column: axis };
  });

  if (!columnAxes.some((axis) => axis.kind === "metrics")) {
    const timeIndex = columnAxes.findIndex((axis) => axis.kind === "time");
    columnAxes.splice(timeIndex < 0 ? columnAxes.length : timeIndex, 0, { kind: "metrics" });
  }

  const onColumns = new Set(
    columnAxes.map((axis) => (axis.kind === "field" ? `field:${axis.column}` : axis.kind)),
  );
  const rowAxes: TableAxis[] = dimensions
    .filter((dim) => !onColumns.has(`field:${dim.key}`))
    .map((dim): TableAxis => ({ kind: "field", column: dim.key }));
  if (hasTime && !onColumns.has("time")) {
    rowAxes.push({ kind: "time", level: "bucket" });
  }

  if (columnAxes.length === 1 && columnAxes[0].kind === "metrics") {
    return { kind: "flat" };
  }

  return { kind: "pivot", rowAxes, columnAxes };
}

export function compileTableLayout(
  result: QueryResult,
  declaredColumns?: PresentationIntent["columns"],
  shading?: TableShadingPreferences,
): TableCompilation {
  const labelMap = buildLabelColumnMap(result);
  const dimensions = result.columns.filter((col) => col.role === "dimension" && !col.label_for);
  const measures = result.columns.filter((col) => col.role === "measure");
  const buckets = result.metadata.buckets;
  const hasTime = buckets.length > 1;
  const bucketLabels = formatBucketLabels(buckets);
  const allMonthly = hasTime && buckets.every(isMonthlyBucket);
  const distinctYears = allMonthly
    ? [...new Set(buckets.map((bucket) => bucket.from.slice(0, 4)))]
    : [];
  const isMultiYearMonthly = allMonthly && distinctYears.length >= 2;
  const hasSummary = result.summary_rows.length > 0;

  const flat = () => buildFlatTable(result, dimensions, measures, labelMap, hasTime, bucketLabels);

  const plan = resolveAxes(
    dimensions,
    measures,
    hasTime,
    isMultiYearMonthly,
    hasSummary,
    declaredColumns,
  );

  if (plan.kind === "flat") {
    if (measures.length > PRESENTATION_LIMITS.maxTableLeafColumns) {
      return limitExceeded(measures.length);
    }
    return {
      table: withShading(flat(), measures, shading),
      layout: { state: "applied", leafColumns: measures.length },
    };
  }

  if (plan.kind === "fallback") {
    if (measures.length > PRESENTATION_LIMITS.maxTableLeafColumns) {
      return limitExceeded(measures.length);
    }
    return {
      table: withShading(flat(), measures, shading),
      layout: {
        state: "fallback",
        leafColumns: measures.length,
        reason: plan.reason,
        message: plan.message,
      },
    };
  }

  const resolvedRowAxes = plan.rowAxes.map((axis) =>
    resolveAxis(result, dimensions, measures, labelMap, bucketLabels, axis),
  );
  const resolvedColumnAxes = plan.columnAxes.map((axis) =>
    resolveAxis(result, dimensions, measures, labelMap, bucketLabels, axis),
  );
  if (resolvedRowAxes.some((axis) => !axis) || resolvedColumnAxes.some((axis) => !axis)) {
    return {
      table: withShading(flat(), measures, shading),
      layout: {
        state: "fallback",
        leafColumns: measures.length,
        reason: "missing_axis",
        message: "表格布局引用了当前结果中不存在的时间层级或分组维度，已回退为明细表。",
      },
    };
  }

  const rowAxes = resolvedRowAxes as ResolvedAxis[];
  const columnAxes = resolvedColumnAxes as ResolvedAxis[];

  // 空结果且列轴含业务维度时无列取值，直接输出空结构明细表。
  if (result.rows.length === 0 && columnAxes.some((axis) => axis.values.length === 0)) {
    return {
      table: flat(),
      layout: { state: "applied", leafColumns: measures.length },
    };
  }

  const leafColumns = columnAxes.reduce((product, axis) => product * axis.values.length, 1);
  if (leafColumns > PRESENTATION_LIMITS.maxTableLeafColumns) {
    return limitExceeded(leafColumns);
  }

  const columnCombos = cartesian(columnAxes.map((axis) => axis.values));
  const comboKey = (combo: AxisValue[]) => JSON.stringify(combo.map((value) => value.key));

  const rowCombos = new Map<string, AxisValue[]>();
  const cells = new Map<string, { value: Cell; source: number }>();

  for (let rowIndex = 0; rowIndex < result.rows.length; rowIndex += 1) {
    const row = result.rows[rowIndex];
    for (const measure of measures) {
      const rowValues = rowAxes.map((axis) => axis.valueOf(row, measure));
      const columnValues = columnAxes.map((axis) => axis.valueOf(row, measure));
      if (rowValues.some((value) => !value) || columnValues.some((value) => !value)) continue;
      const resolvedRows = rowValues as AxisValue[];
      const resolvedColumns = columnValues as AxisValue[];
      const rKey = comboKey(resolvedRows);
      const cKey = comboKey(resolvedColumns);
      const coordinate = JSON.stringify([rKey, cKey]);
      if (cells.has(coordinate)) {
        return {
          table: withShading(flat(), measures, shading),
          layout: {
            state: "fallback",
            leafColumns: measures.length,
            reason: "duplicate_coordinate",
            message:
              "同一行轴、列轴与指标坐标对应多条结果，无法在不聚合的前提下透视，已回退为明细表。",
          },
        };
      }
      if (!rowCombos.has(rKey)) rowCombos.set(rKey, resolvedRows);
      cells.set(coordinate, { value: toCell(row[measure.key]), source: rowIndex });
    }
  }

  // 月份行轴按 1—12 月自然序排列，避免跨年对照时因数据出现顺序导致月份乱序。
  const orderedRowEntries =
    rowAxes.length === 1 && rowAxes[0].axis.kind === "time"
      ? rowAxes[0].values
          .map((value): [string, AxisValue[]] => [comboKey([value]), [value]])
          .filter(([key]) => rowCombos.has(key))
      : [...rowCombos.entries()];

  const rowHeaderColumns: TableColumn[] = rowAxes.map((axis, index) => ({
    label: axis.title,
    formatKey: axis.formatKey,
    numeric: false,
    drillable: false,
    headerPath: [{ key: `row:${index}:${axis.formatKey}`, label: axis.title }],
  }));

  const valueColumns: TableColumn[] = columnCombos.map((combo) => {
    const metricPart = combo.find((part) => part.measure !== undefined);
    const measure = metricPart?.measure ?? measures[0];
    const headerPath: TableHeaderPart[] = combo.map((part) => ({
      key: part.key,
      label: part.label,
    }));
    return {
      label: combo.at(-1)?.label ?? measure.title,
      formatKey: measure.key,
      ...(measure.format ? { format: measure.format } : {}),
      ...(measure.decimals !== undefined ? { decimals: measure.decimals } : {}),
      numeric: true,
      drillable: measure.drilldown_available === true,
      headerPath,
    };
  });

  const rows: Cell[][] = orderedRowEntries.map(([rKey, rowValues]) => [
    ...rowValues.map((value) => value.cell),
    ...columnCombos.map(
      (combo) => cells.get(JSON.stringify([rKey, comboKey(combo)]))?.value ?? null,
    ),
  ]);

  const sourceRows: (number | null)[][] = orderedRowEntries.map(([rKey]) => [
    ...rowAxes.map(() => null),
    ...columnCombos.map((combo, colIdx) => {
      const entry = cells.get(JSON.stringify([rKey, comboKey(combo)]));
      if (!entry || entry.value === null) return null;
      return valueColumns[colIdx]?.drillable ? entry.source : null;
    }),
  ]);

  let summaryRows: Cell[][] | undefined;
  if (result.summary_rows.length > 0) {
    const summaryCells = new Map<string, Cell>();
    for (const row of result.summary_rows) {
      for (const measure of measures) {
        const columnValues = columnAxes.map((axis) => axis.valueOf(row, measure));
        if (columnValues.some((value) => !value)) continue;
        const cKey = comboKey(columnValues as AxisValue[]);
        if (summaryCells.has(cKey)) {
          return {
            table: withShading(flat(), measures, shading),
            layout: {
              state: "fallback",
              leafColumns: measures.length,
              reason: "duplicate_coordinate",
              message: "总计行在同一列轴与指标坐标上出现多条结果，已回退为明细表。",
            },
          };
        }
        summaryCells.set(cKey, toCell(row[measure.key]));
      }
    }
    summaryRows = [
      [
        ...rowAxes.map((_, index) => (index === 0 ? "总计" : null)),
        ...columnCombos.map((combo) => summaryCells.get(comboKey(combo)) ?? null),
      ],
    ];
  }

  const table: TableModel = {
    columns: [...rowHeaderColumns, ...valueColumns],
    rows,
    sourceRows,
    ...(summaryRows ? { summaryRows } : {}),
  };

  return {
    table: withShading(table, measures, shading),
    layout: { state: "applied", leafColumns },
  };
}

export type TableShadingDefaults = {
  scale: ShadingScale;
  format: ColumnFormat;
  decimals: number;
};

export function tableShadingDefaults(result: QueryResult): TableShadingDefaults | null {
  const measures = result.columns.filter((col) => col.role === "measure");
  if (!measures.length) return null;
  const cols = measures.map((measure) => ({ formatKey: measure.key }));
  const rows = result.rows.map((row) => measures.map((measure) => toCell(row[measure.key])));
  const scale = shadingDataScale(cols, rows, new Set(measures.map((measure) => measure.key)));
  if (!scale) return null;
  const formats = new Set<ColumnFormat>(measures.map((measure) => measure.format ?? "number"));
  const decimalValues = new Set(measures.map((measure) => measure.decimals ?? 1));
  return {
    scale,
    format: formats.size === 1 ? [...formats][0] : "number",
    decimals: decimalValues.size === 1 ? [...decimalValues][0] : 1,
  };
}
