import {
  resolveTablePresentation,
  rowBucketIndex,
  type ColumnMetadata,
  type QueryResult,
  type ResultRow,
  type TableAxisValue,
  type TableLayoutStatus,
  type TablePresentationPlan,
  type TableShadingPreferences,
} from "@pa/semantic";
import type { Cell, ColumnFormat, TableColumn, TableModel } from "../components/ViewModels.ts";
import { cellLabel, isRateFormat, toCell } from "./format.ts";
import {
  buildLabelColumnMap,
  comparisonDeltaIndex,
  formatBucketLabels,
  resolveDimensionDisplay,
} from "./result_coordinates.ts";
import { compileTableShading, type ShadingScale, shadingDataScale } from "./table_shading.ts";

export type { TableLayoutStatus } from "@pa/semantic";

type TableCompilation = { table: TableModel; layout: TableLayoutStatus };
type Pivot = Extract<TablePresentationPlan, { kind: "pivot" }>;
type Axis = Pivot["rowAxes"][number];
type Leaf = Pivot["leaves"][number];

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
      kind: "label",
      headerPath: [{ key: "time:bucket", label: "期间" }],
    });
  }
  for (const dim of dimensions) {
    columns.push({
      label: dim.title,
      formatKey: dim.key,
      numeric: false,
      kind: "label",
      headerPath: [{ key: `field:${dim.key}`, label: dim.title }],
    });
  }
  for (const measure of measures) {
    columns.push({
      label: measure.title,
      formatKey: measure.key,
      ...(measure.format ? { format: measure.format } : {}),
      ...(measure.decimals !== undefined ? { decimals: measure.decimals } : {}),
      kind: "value",
      numeric: true,
      drillable: measure.drilldown_available === true,
      headerPath: [{ key: `metric:${measure.key}`, label: measure.title }],
    });
  }

  const readRow = (row: ResultRow, summary: boolean): Cell[] => {
    const labels: Cell[] = [];
    if (hasTime) {
      const index = rowBucketIndex(row, bucketLabels.length);
      labels.push(index !== null ? bucketLabels[index] : summary ? "总计" : null);
    }
    dimensions.forEach((dim, index) => {
      const value = summary
        ? index === 0
          ? "总计"
          : null
        : resolveDimensionDisplay(row, dim.key, labelMap.get(dim.key)).display;
      labels.push(value);
    });
    return [...labels, ...measures.map((measure) => toCell(row[measure.key]))];
  };
  const rows = result.rows.map((row) => readRow(row, false));
  const sourceRows = rows.map((row, index) =>
    columns.map((column, position) =>
      column.kind === "value" && column.drillable && row[position] !== null ? index : null,
    ),
  );
  const summaryRows = result.summary_rows.length
    ? result.summary_rows.map((row) => readRow(row, true))
    : undefined;

  return {
    columns,
    rows,
    sourceRows,
    ...(summaryRows ? { summaryRows } : {}),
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

export function compileTableLayout(
  result: QueryResult,
  columns?: readonly string[],
  shading?: TableShadingPreferences,
): TableCompilation {
  return renderTablePlan(result, resolveTablePresentation(result, columns), shading);
}

export function renderTablePlan(
  result: QueryResult,
  plan: TablePresentationPlan,
  shading?: TableShadingPreferences,
): TableCompilation {
  const { dimensions, measures, hasTime, layout } = plan;
  if (layout.state === "error") return { table: { columns: [], rows: [] }, layout };
  const bucketLabels = formatBucketLabels(result.metadata.buckets);
  const labelMap = buildLabelColumnMap(result);
  if (plan.kind === "flat") {
    const table = buildFlatTable(result, dimensions, measures, labelMap, hasTime, bucketLabels);
    return { table: withShading(table, measures, shading), layout };
  }

  function axisCell(axis: Axis, part: TableAxisValue): Cell {
    if (axis.kind === "field" && part.source !== undefined) {
      return resolveDimensionDisplay(
        result.rows[part.source],
        axis.column.key,
        labelMap.get(axis.column.key),
      ).display;
    }
    if (axis.kind === "time") {
      if (axis.level === "month") return `${Number(part.value)}月`;
      if (axis.level === "bucket") return bucketLabels[Number(part.value)];
    }
    return part.value;
  }

  const deltas = comparisonDeltaIndex(result);
  const rowHeaders = plan.rowAxes.map((axis, index): TableColumn => {
    const field = axis.kind === "field" ? axis.column : undefined;
    const level = axis.kind === "time" ? axis.level : undefined;
    const label = field?.title ?? (level === "month" ? "月份" : level === "year" ? "年份" : "期间");
    const formatKey = field?.key ?? (level === "bucket" ? "bucket_idx" : (level ?? "metrics"));
    return {
      kind: "label",
      label,
      formatKey,
      numeric: false,
      headerPath: [{ key: `row:${index}:${formatKey}`, label }],
    };
  });
  const valueHeaders = plan.leaves.map((leaf): TableColumn => {
    const { measure } = leaf;
    const headerPath = leaf.parts.map((part, index) => ({
      key: part.key,
      label: cellLabel(axisCell(plan.columnAxes[index], part)),
    }));
    if (leaf.kind === "value")
      return {
        kind: "value",
        label: headerPath.at(-1)?.label ?? measure.title,
        formatKey: measure.key,
        format: measure.format,
        decimals: measure.decimals,
        numeric: true,
        drillable: measure.drilldown_available === true,
        headerPath,
      };
    const { group } = leaf;
    const format = deltas.format(group, measure.key);
    headerPath[leaf.timeAxis] = { key: group.key, label: group.label };
    return {
      kind: "delta",
      label: group.label,
      formatKey: measure.key,
      format: format?.format ?? (isRateFormat(measure.format) ? "percentage_point" : "percent"),
      decimals: format?.decimals,
      numeric: true,
      headerPath,
    };
  });
  function readLeaf(leaf: Leaf, sources: ReadonlyMap<string, number>, summary: boolean) {
    const source = sources.get(leaf.coordinate);
    if (source === undefined) return { value: null, source: null };
    const row = (summary ? result.summary_rows : result.rows)[source];
    if (leaf.kind === "delta") {
      const primary = rowBucketIndex(row, result.metadata.buckets.length);
      const pair = primary === null ? undefined : leaf.group.pairs.get(primary);
      const value = pair
        ? (deltas.at(pair, source, leaf.measure.key, summary)?.value ?? null)
        : null;
      return { value, source: null };
    }
    const value = toCell(row[leaf.measure.key]);
    return {
      value,
      source:
        !summary && value !== null && leaf.measure.drilldown_available === true ? source : null,
    };
  }

  const rows: Cell[][] = [];
  const sourceRows: (number | null)[][] = [];
  for (const { parts, sources } of plan.detail) {
    const entries = plan.leaves.map((leaf) => readLeaf(leaf, sources, false));
    rows.push([
      ...parts.map((part, index) => axisCell(plan.rowAxes[index], part)),
      ...entries.map(({ value }) => value),
    ]);
    sourceRows.push([...parts.map(() => null), ...entries.map(({ source }) => source)]);
  }
  const summaryRows = result.summary_rows.length
    ? [
        [
          ...plan.rowAxes.map((_, index) => (index === 0 ? "总计" : null)),
          ...plan.leaves.map((leaf) => readLeaf(leaf, plan.summary, true).value),
        ],
      ]
    : undefined;

  const table = withShading(
    { columns: [...rowHeaders, ...valueHeaders], rows, sourceRows, summaryRows },
    measures,
    shading,
  );
  return {
    table: table.shading && plan.columnAxes.length > 0 ? { ...table, layout: "matrix" } : table,
    layout,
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
