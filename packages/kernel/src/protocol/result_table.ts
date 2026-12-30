import { comparisonPair, type CrystalBoxPayload, type QueryComparisonDelta } from "./card.ts";
import { comparisonSides, currentColumns, deltasByRow } from "./comparison.ts";
import { escapeCsvFormula } from "./csv.ts";
import { contextualTitle } from "./result_context.ts";
import {
  isPercent,
  rawMeasureTitle,
  formatMeasureDelta,
  formatRelativeChange,
  type Sign,
  signOf,
  cellText,
} from "./format.ts";
import { hasAnyReading } from "./presentation/profile.ts";
import { periodText } from "./period.ts";
import type { KernelCell, KernelRow, OutputColumn, Scalar } from "./types.ts";

export type TableColumn = Omit<
  OutputColumn,
  "suppressible" | "drilldown" | "records_unavailable" | "record_basis"
>;
export interface ComparisonColumn {
  measure: OutputColumn;
  label: string;
  value: "reference" | "current" | "delta" | "pct_change";
}
export interface ResultTable {
  columns: TableColumn[];
  rows: KernelRow[];
  overall_row?: KernelRow;
  fields: Map<string, ComparisonColumn>;
}

export const compactNumber = (value: number) =>
  Number.isInteger(value) ? value : Number(value.toPrecision(12));

/** `name`, or the first of its `alternatives` still free; the one chosen is taken from then on. */
function claim(taken: Set<string>, name: string, alternative: (nth: number) => string): string {
  let free = name;
  // Compared as a file writes them: `=x` and `'=x` are one header there.
  for (let nth = 2; taken.has(escapeCsvFormula(free)); nth++) free = alternative(nth);
  taken.add(escapeCsvFormula(free));
  return free;
}

/** Missing or protected values and undeclared categories always follow ranked values. */
export function compareTableValues(
  a: Scalar,
  b: Scalar,
  direction: "asc" | "desc" = "asc",
  domain?: readonly string[],
): number {
  if (a === b) return 0;
  if (a === null || b === null) return a === null ? 1 : -1;
  const factor = direction === "asc" ? 1 : -1;
  if (typeof a === "number" && typeof b === "number") return factor * (a - b);
  if (domain?.length && typeof a === "string" && typeof b === "string") {
    const left = domain.indexOf(a),
      right = domain.indexOf(b);
    if (left < 0 || right < 0) {
      if (left !== right) return left < 0 ? 1 : -1;
    } else return factor * (left - right);
  }
  return factor * String(a).localeCompare(String(b), "zh-CN");
}

export function formatTableCell(
  cell: KernelCell | undefined,
  column: OutputColumn,
  field?: ComparisonColumn,
): { text: string; sign?: Sign } {
  if (!cell?.suppressed && (field?.value === "delta" || field?.value === "pct_change")) {
    if (typeof cell?.value !== "number") return { text: field.value === "delta" ? "未对比" : "—" };
    const text =
      field.value === "delta"
        ? formatMeasureDelta({ ...column, diff: cell.value, pct_change: null }).diff
        : formatRelativeChange(cell.value);
    return { text, sign: signOf(text) };
  }
  return { text: cellText(cell, column) };
}

/** One row per admitted group, with totals kept separate from the rankable rows. */
export function projectResultTable(payload: CrystalBoxPayload): ResultTable {
  const fields = new Map<string, ComparisonColumn>();
  const titles = new Set<string>();
  const current = currentColumns(payload);
  const keys = new Set(current.map((c) => c.key));
  const comparison = payload.comparison;
  const active =
    comparison?.measure_pairs.length && !comparison.structurally_incompatible
      ? comparison
      : undefined;
  const own = current.map(
    ({
      suppressible: _,
      drilldown: __,
      records_unavailable: _reason,
      record_basis: _basis,
      ...col
    }) => {
      const key = col.key;
      const title = rawMeasureTitle({
        ...col,
        title: contextualTitle(payload, col, { includeClock: !!active }),
      });
      return {
        ...col,
        title: claim(titles, title, (n) => `${title}（${key}${n > 2 ? ` ${n}` : ""}）`),
      };
    },
  );
  if (!active)
    return { columns: own, rows: payload.rows, overall_row: payload.overall_row, fields };
  const columns: TableColumn[] = [];
  const sides = comparisonSides(active);
  const refLabel =
    active.kind === "baseline" || active.labels_by_measure
      ? sides.reference
      : periodText(active.reference_label);
  const extra = (column: TableColumn) => {
    const title = rawMeasureTitle(column);
    const key = claim(keys, column.key, (n) => `${column.key}_${n}`);
    columns.push({ ...column, key, title: claim(titles, title, (n) => `${title}（${n}）`) });
    return key;
  };
  let refClock: string | undefined;
  for (const [i, column] of own.entries()) {
    const measure = current[i]!;
    const pair = comparisonPair(active, column.key);
    if (!pair) {
      if (column.role === "clock" && payload.meta.clock_points.length > 1)
        refClock = extra({ ...column, key: "__reference_clock_label", title: "对照时点" });
      columns.push(column);
      continue;
    }
    const key = column.key;
    const ref = extra({
      ...column,
      key: `${key}__reference`,
      title: `${pair.reference.title}（${refLabel}）`,
    });
    fields.set(ref, {
      measure,
      label:
        pair.reference.title === pair.current.title
          ? sides.reference
          : `对照 · ${pair.reference.title}`,
      value: "reference",
    });
    columns.push(column);
    fields.set(key, { measure, label: sides.current, value: "current" });
    const delta = extra({ ...column, key: `${key}__delta`, title: `${measure.title} 差值` });
    fields.set(delta, { measure, label: "差值", value: "delta" });
    if (!isPercent(measure)) {
      const pct = extra({
        key: `${key}__pct_change`,
        title: `${measure.title} 变化率`,
        role: "measure",
        scalar: "number",
        quantity: "rate",
        value_unit: "percent",
      });
      fields.set(pct, { measure, label: "变化率", value: "pct_change" });
    }
  }
  const clocks = new Map(active.point_pairs?.map((p) => [p.current_label, p.reference_label]));
  const lookup = deltasByRow(payload);
  const project = (
    row: KernelRow | undefined,
    reference: KernelRow | null | undefined,
    paired?: ReadonlyMap<string, QueryComparisonDelta>,
  ): KernelRow => {
    const result: KernelRow = { ...row };
    if (!row)
      for (const c of current)
        result[c.key] =
          c.role === "measure" ? { value: null } : (reference?.[c.key] ?? { value: null });
    if (refClock)
      result[refClock] = { value: clocks.get(String(result.__clock_label?.value)) ?? null };
    for (const [key, { measure, value }] of fields) {
      if (value === "current") continue;
      const delta = paired?.get(measure.key);
      const ref = reference?.[measure.key] ?? { value: delta?.reference_value ?? null };
      const n = value === "delta" ? delta?.diff : delta?.pct_change;
      result[key] =
        value === "reference"
          ? ref
          : row?.[measure.key]?.suppressed || ref.suppressed
            ? { value: null, suppressed: true }
            : { value: n == null ? null : compactNumber(n) };
    }
    return result;
  };
  const rows = payload.rows.map((row, i) => project(row, active.reference_rows?.[i], lookup(row)));
  for (const ref of active.reference_only ?? []) rows.push(project(undefined, ref));
  const overall_row =
    payload.overall_row || active.reference_overall
      ? project(
          payload.overall_row,
          active.reference_overall,
          new Map(active.overall_delta?.map((d) => [d.measure_key, d])),
        )
      : undefined;
  return { columns, rows, fields, overall_row };
}

/** Export covers the projected current and reference readings, including unmatched groups. */
export function canExportResult(payload: CrystalBoxPayload): boolean {
  return hasExportableReadings(projectResultTable(payload));
}

export function hasExportableReadings(table: ResultTable): boolean {
  const keys = table.columns
    .filter(({ key, role, scalar }) => {
      const field = table.fields.get(key);
      return (
        role === "measure" &&
        scalar === "number" &&
        (!field || field.value === "current" || field.value === "reference")
      );
    })
    .map(({ key }) => key);
  return hasAnyReading(table.rows, keys);
}
