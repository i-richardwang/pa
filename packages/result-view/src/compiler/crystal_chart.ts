import { CHART_CHROME } from "../design_tokens.ts";
import type { CrystalBoxPayload, KernelCell, OutputColumn } from "@pa/kernel/protocol";
import { buildCartesianChart, buildHorizontalBarChart, seriesColorAt } from "../chart_config.ts";
import type { ChartRow, ChartSourceRow, SeriesDef, ViewChart } from "../components/ViewModels.ts";

export interface CompileCrystalChartOptions {
  /** Override active measure column key. */
  measureKey?: string;
  deltaOnly?: boolean;
  /** For large categorical rankings (> 15 rows), show every row instead of Top 15. */
  showAllCategories?: boolean;
  /** For multi-clock trends with > 8 groups, explicit selected group names (capped at 8). */
  selectedSeries?: readonly string[];
}

export interface CompiledCrystalChart {
  categoricalComparison?: boolean;
  chart: ViewChart<"line" | "bar">;
  measureOptions: OutputColumn[];
  activeMeasureKey?: string;
  /** Total category count when categorical ranking exceeds the default top window. */
  totalCategories?: number;
  /** Number of categories currently plotted. */
  shownCategories?: number;
  /** All available trend series names when multi-clock groups exceed the default cap. */
  allSeriesNames?: string[];
  /** Currently plotted trend series names. */
  selectedSeriesNames?: string[];
}

export interface CompiledCrystalMatrix {
  rowDim: OutputColumn;
  colDim: OutputColumn;
  measureOptions: OutputColumn[];
  activeMeasure: OutputColumn;
  colLabels: string[];
  rows: {
    label: string;
    cells: { cell: KernelCell | undefined; rowIndex: number }[];
  }[];
}

export const MAX_TREND_SERIES = 8;
export const DEFAULT_TREND_SERIES = 6;
export const DEFAULT_TOP_CATEGORIES = 15;
const MAX_GROUPED_BAR_CATEGORIES = 12;
const MAX_MULTI_MEASURES = 4;
const MAX_MATRIX_COLUMNS = 24;

function numericOf(cell: KernelCell | undefined): number | null {
  if (!cell || cell.suppressed || typeof cell.value !== "number" || !Number.isFinite(cell.value))
    return null;
  return cell.value;
}

interface TrendGroup {
  id: string;
  name: string;
  hidden: boolean;
}

/**
 * Identity of the group a dimension cell names: its typed value, or the row itself when the cell
 * is hidden. Hidden cells all read alike, yet no two of them are known to be the same group.
 */
function groupIdOf(cell: KernelCell | undefined, rowIndex: number): string {
  if (cell?.suppressed) return `row:${rowIndex}`;
  const value = cell?.value ?? null;
  return `${typeof value}:${value}`;
}

function labelOf(cell: KernelCell | undefined): string {
  if (cell?.suppressed) return "已隐藏";
  if (!cell || cell.value === null || cell.value === undefined) return "未分类";
  if (typeof cell.value === "boolean") return cell.value ? "是" : "否";
  return String(cell.value);
}

function orderRank(orderedValues: readonly string[] | undefined, value: string): number {
  if (!orderedValues?.length) return -1;
  const idx = orderedValues.indexOf(value);
  return idx >= 0 ? idx : orderedValues.length;
}

function assignAxes(measures: OutputColumn[]): (0 | 1)[] {
  return measures.map((m) => (m.quantity === measures[0]?.quantity ? 0 : 1));
}

export function comparisonLookup(payload: CrystalBoxPayload) {
  const dims = payload.columns.filter((c) => c.role === "dimension");
  const clock = payload.columns.find((c) => c.role === "clock");
  const entries = new Map(
    payload.comparison?.deltas.map((d) => [
      JSON.stringify([d.measure_key, d.clock_label, ...dims.map((c) => d.key_values[c.key])]),
      d,
    ]),
  );
  return (row: CrystalBoxPayload["rows"][number], key: string) => {
    if (row[key]?.suppressed || dims.some((c) => row[c.key]?.suppressed)) return undefined;
    return entries.get(
      JSON.stringify([
        key,
        clock ? row[clock.key]?.value : undefined,
        ...dims.map((c) => row[c.key]?.value),
      ]),
    );
  };
}

function cartesian(
  payload: CrystalBoxPayload,
  form: "line" | "bar",
  categories: string[],
  rows: ChartRow[],
  sourceRows: ChartSourceRow[],
  series: SeriesDef[],
) {
  const lookup = comparisonLookup(payload);
  const comparison = payload.comparison;
  const refs: SeriesDef[] = [];
  for (const item of series) {
    const sources = sourceRows.map((src) => {
      const i = src.series?.[item.key] ?? src.row;
      return i === undefined ? undefined : payload.rows[i];
    });
    item.suppressed = sources.map((row) => Boolean(row?.[item.column!]?.suppressed));
    if (
      !comparison?.comparable ||
      (form === "line" && comparison.kind !== "yoy" && comparison.kind !== "mom")
    )
      continue;
    const deltas = sources.map((row) => row && lookup(row, item.column!));
    if (!deltas.some(Boolean)) continue;
    item.deltas = deltas;
    const key = `ref_${item.key}`;
    rows.forEach((row, i) => {
      row[key] = deltas[i]?.reference_value ?? null;
    });
    refs.push({
      key,
      axis: item.axis,
      quantity: item.quantity,
      name: series.length === 1 ? comparison.reference_label : `${item.name} · 对照`,
      baseline: true,
      mark: form,
      color: series.length === 1 ? CHART_CHROME.reference.light : item.color,
    });
  }
  const censored =
    form === "line"
      ? [
          ...new Set(
            payload.meta.censored_counts
              .filter((c) => (c.count || c.suppressed) && categories.includes(c.clock_label))
              .map((c) => c.clock_label),
          ),
        ]
      : [];
  return buildCartesianChart({
    form,
    categories,
    rows,
    sourceRows,
    series: [...series, ...refs],
    markLatest: form === "line",
    censored,
  });
}

function orderedMeasures(payload: CrystalBoxPayload, preferred?: string) {
  const measures = payload.columns.filter((c) => c.role === "measure" && c.scalar === "number");
  return measures.toSorted((a, b) => Number(b.key === preferred) - Number(a.key === preferred));
}

function orderedClocks(payload: CrystalBoxPayload, clockKey: string): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const label of payload.meta.clock_points) {
    if (!seen.has(label)) {
      seen.add(label);
      ordered.push(label);
    }
  }
  const present = new Set<string>();
  for (const row of payload.rows) {
    const raw = row[clockKey]?.value;
    if (typeof raw === "string") {
      present.add(raw);
      if (!seen.has(raw)) {
        seen.add(raw);
        ordered.push(raw);
      }
    }
  }
  return ordered.filter((c) => present.has(c));
}

function overallBenchmark(
  payload: CrystalBoxPayload,
  measure: OutputColumn,
): { value: number; label: string } | undefined {
  const val = numericOf(payload.overall_row?.[measure.key]);
  if (val === null) return undefined;
  const label = measure.quantity === "stock" || measure.quantity === "flow" ? "合计" : "整体基准";
  return { value: val, label };
}

function compileMultiClock(
  payload: CrystalBoxPayload,
  clockKey: string,
  dims: OutputColumn[],
  measures: OutputColumn[],
  measureKey?: string,
  selectedSeries?: readonly string[],
): CompiledCrystalChart | null {
  const clocks = orderedClocks(payload, clockKey);
  if (clocks.length < 2) return null;
  const clockIndex = new Map(clocks.map((c, i) => [c, i]));

  if (dims.length === 0) {
    const kinds = new Set(measures.map((m) => m.quantity));
    const overflow = kinds.size > 2 || measures.length > MAX_MULTI_MEASURES;
    const picked =
      overflow || payload.comparison?.comparable
        ? [measures.find((m) => m.key === measureKey) ?? measures[0]!]
        : measures;
    const axes = assignAxes(picked);
    const rows: ChartRow[] = clocks.map(() => ({}));
    const sourceRows: ChartSourceRow[] = clocks.map(() => ({}));
    const populatedClocks = new Set<number>();
    let nonNull = 0;
    for (let r = 0; r < payload.rows.length; r++) {
      const row = payload.rows[r]!;
      const clk = row[clockKey]?.value;
      const pos = typeof clk === "string" ? clockIndex.get(clk) : undefined;
      if (pos === undefined) continue;
      sourceRows[pos]!.row = r;
      for (let s = 0; s < picked.length; s++) {
        const val = numericOf(row[picked[s]!.key]);
        rows[pos]![`s${s}`] = val;
        if (val !== null) {
          nonNull++;
          populatedClocks.add(pos);
        }
      }
    }
    if (picked.length === measures.length && (nonNull < 2 || populatedClocks.size < 2)) return null;
    const series: SeriesDef[] = picked.map((m, i) => ({
      key: `s${i}`,
      name: m.title,
      column: m.key,
      quantity: m.quantity,
      axis: axes[i]!,
      mark: picked.length > 1 && m.quantity === "flow" ? "bar" : "line",
      color: seriesColorAt(i),
    }));
    return {
      chart: cartesian(payload, "line", clocks, rows, sourceRows, series),
      measureOptions: picked.length < measures.length ? measures : [],
      activeMeasureKey: picked[0]!.key,
    };
  }

  if (dims.length !== 1) return null;
  const dim = dims[0]!;
  const active = measures.find((m) => m.key === measureKey) ?? measures[0]!;
  const rawGroups = new Map<string, TrendGroup>();
  const latestByGroup = new Map<string, { clockPos: number; value: number }>();
  for (let r = 0; r < payload.rows.length; r++) {
    const row = payload.rows[r]!;
    const id = groupIdOf(row[dim.key], r);
    if (!rawGroups.has(id))
      rawGroups.set(id, {
        id,
        name: labelOf(row[dim.key]),
        hidden: !!row[dim.key]?.suppressed,
      });
    const clk = row[clockKey]?.value;
    const cPos = typeof clk === "string" ? clockIndex.get(clk) : undefined;
    const val = numericOf(row[active.key]);
    if (cPos !== undefined && val !== null) {
      const prev = latestByGroup.get(id);
      if (!prev || cPos >= prev.clockPos) latestByGroup.set(id, { clockPos: cPos, value: val });
    }
  }
  if (rawGroups.size === 0) return null;

  const unordered = [...rawGroups.values()];
  const allGroups = dim.ordered_values?.length
    ? unordered.toSorted(
        (a, b) => orderRank(dim.ordered_values, a.name) - orderRank(dim.ordered_values, b.name),
      )
    : unordered.length > MAX_TREND_SERIES
      ? unordered.toSorted((a, b) => {
          const va = latestByGroup.get(a.id)?.value ?? Number.NEGATIVE_INFINITY;
          const vb = latestByGroup.get(b.id)?.value ?? Number.NEGATIVE_INFINITY;
          if (va !== vb) return vb - va;
          return a.name.localeCompare(b.name, "zh-CN");
        })
      : unordered;

  // A crowded trend is picked by name, so only groups that have one of their own are offered.
  const crowded = allGroups.length > MAX_TREND_SERIES;
  const named = allGroups.filter((g) => !g.hidden);
  let groups: TrendGroup[];
  if (crowded) {
    const byName = new Map(named.map((g) => [g.name, g]));
    const picked = [...new Set(selectedSeries)]
      .flatMap((name) => byName.get(name) ?? [])
      .slice(0, MAX_TREND_SERIES);
    groups = picked.length > 0 ? picked : named.slice(0, DEFAULT_TREND_SERIES);
  } else {
    groups = allGroups;
  }
  const groupIndex = new Map(groups.map((g, i) => [g.id, i]));

  const rows: ChartRow[] = clocks.map(() => ({}));
  const sourceRows: ChartSourceRow[] = clocks.map(() => ({ series: {} }));
  const populatedClocks = new Set<number>();
  let nonNull = 0;
  for (let r = 0; r < payload.rows.length; r++) {
    const row = payload.rows[r]!;
    const clk = row[clockKey]?.value;
    const cPos = typeof clk === "string" ? clockIndex.get(clk) : undefined;
    const gPos = groupIndex.get(groupIdOf(row[dim.key], r));
    if (cPos === undefined || gPos === undefined) continue;
    const key = `s${gPos}`;
    const val = numericOf(row[active.key]);
    rows[cPos]![key] = val;
    sourceRows[cPos]!.series![key] = r;
    if (val !== null) {
      nonNull++;
      populatedClocks.add(cPos);
    }
  }
  if (nonNull < 2 || populatedClocks.size < 2) return null;

  const series: SeriesDef[] = groups.map(({ name }, i) => ({
    key: `s${i}`,
    name,
    column: active.key,
    quantity: active.quantity,
    axis: 0,
    mark: "line",
    color: seriesColorAt(i),
  }));
  return {
    chart: cartesian(payload, "line", clocks, rows, sourceRows, series),
    measureOptions: measures.length > 1 ? measures : [],
    activeMeasureKey: active.key,
    ...(crowded && {
      allSeriesNames: named.map((g) => g.name),
      selectedSeriesNames: groups.map((g) => g.name),
    }),
  };
}

function compileCategorical(
  payload: CrystalBoxPayload,
  dim: OutputColumn,
  measures: OutputColumn[],
  measureKey?: string,
  showAllCategories = false,
  deltaOnly = false,
): CompiledCrystalChart | null {
  if (payload.rows.length < 2) return null;
  const active = measures.find((m) => m.key === measureKey) ?? measures[0]!;
  const singleMode =
    !!payload.comparison?.comparable ||
    new Set(measures.map((m) => m.quantity)).size > 2 ||
    measures.length === 1 ||
    measures.length > MAX_MULTI_MEASURES ||
    payload.rows.length > MAX_GROUPED_BAR_CATEGORIES;

  const rawIndices = payload.rows.map((_, i) => i);
  const indices = payload.view_spec?.sort?.length
    ? rawIndices
    : dim.ordered_values?.length
      ? rawIndices.toSorted(
          (a, b) =>
            orderRank(dim.ordered_values, labelOf(payload.rows[a]![dim.key])) -
            orderRank(dim.ordered_values, labelOf(payload.rows[b]![dim.key])),
        )
      : rawIndices.toSorted((a, b) => {
          const va = numericOf(payload.rows[a]![active.key]);
          const vb = numericOf(payload.rows[b]![active.key]);
          if (va === null && vb === null)
            return labelOf(payload.rows[a]![dim.key]).localeCompare(
              labelOf(payload.rows[b]![dim.key]),
              "zh-CN",
            );
          if (va === null) return 1;
          if (vb === null) return -1;
          if (va !== vb) return vb - va;
          return labelOf(payload.rows[a]![dim.key]).localeCompare(
            labelOf(payload.rows[b]![dim.key]),
            "zh-CN",
          );
        });

  const seen = new Set<string>();
  for (const r of indices) {
    const name = labelOf(payload.rows[r]![dim.key]);
    if (seen.has(name)) return null;
    seen.add(name);
  }

  if (singleMode) {
    const truncated = !showAllCategories && indices.length > DEFAULT_TOP_CATEGORIES;
    const visibleIndices = truncated ? indices.slice(0, DEFAULT_TOP_CATEGORIES) : indices;
    const categories: string[] = [];
    const rows: ChartRow[] = [];
    const sourceRows: ChartSourceRow[] = [];
    let nonNull = 0;
    for (const r of visibleIndices) {
      categories.push(labelOf(payload.rows[r]![dim.key]));
      const val = numericOf(payload.rows[r]![active.key]);
      if (val !== null) nonNull++;
      rows.push({ s0: val });
      sourceRows.push({ row: r });
    }
    if (!nonNull && measures.length === 1) return null;

    const lookup = comparisonLookup(payload);
    const deltas = visibleIndices.map((i) => lookup(payload.rows[i]!, active.key));
    const compare = payload.comparison?.comparable && deltas.some(Boolean);
    const item: SeriesDef = {
      key: "s0",
      name: active.title,
      column: active.key,
      quantity: active.quantity,
      axis: 0,
      mark: "bar",
      color: seriesColorAt(0),
      suppressed: visibleIndices.map((i) => !!payload.rows[i]![active.key]?.suppressed),
    };
    const options = {
      measureOptions: measures.length > 1 ? measures : [],
      activeMeasureKey: active.key,
      categoricalComparison: compare,
      ...(indices.length > DEFAULT_TOP_CATEGORIES && {
        totalCategories: indices.length,
        shownCategories: visibleIndices.length,
      }),
    };
    if (compare && !deltaOnly)
      return { ...options, chart: cartesian(payload, "bar", categories, rows, sourceRows, [item]) };
    if (compare) {
      item.deltaOnly = true;
      item.deltas = deltas;
      item.name += " · 差值";
      item.column = undefined;
      rows.forEach((row, i) => {
        row.s0 = deltas[i]?.diff ?? null;
      });
    }
    const overall = compare ? undefined : overallBenchmark(payload, active);
    return {
      chart: buildHorizontalBarChart({
        categories,
        rows,
        sourceRows,
        categoryTitle: dim.title,
        ...(overall && { total: overall.value, totalLabel: overall.label }),
        series: [item],
      }),
      ...options,
    };
  }
  const categories = indices.map((r) => labelOf(payload.rows[r]![dim.key]));
  const axes = assignAxes(measures);
  const rows: ChartRow[] = [];
  const sourceRows: ChartSourceRow[] = [];
  let nonNull = 0;
  for (const r of indices) {
    const entry: ChartRow = {};
    const src: ChartSourceRow = { series: {} };
    for (let s = 0; s < measures.length; s++) {
      const val = numericOf(payload.rows[r]![measures[s]!.key]);
      entry[`s${s}`] = val;
      src.series![`s${s}`] = r;
      if (val !== null) {
        nonNull++;
      }
    }
    rows.push(entry);
    sourceRows.push(src);
  }
  if (nonNull < 2) return null;
  const series: SeriesDef[] = measures.map((m, i) => ({
    key: `s${i}`,
    name: m.title,
    column: m.key,
    quantity: m.quantity,
    axis: axes[i]!,
    mark: "bar",
    color: seriesColorAt(i),
  }));
  return {
    chart: cartesian(payload, "bar", categories, rows, sourceRows, series),
    measureOptions: [],
  };
}

/** Compiles a `CrystalBoxPayload` into a native `@pa/result-view` chart when chart-worthy. */
export function compileCrystalChart(
  payload: CrystalBoxPayload,
  measureKeyOrOptions?: string | CompileCrystalChartOptions,
): CompiledCrystalChart | null {
  const options: CompileCrystalChartOptions =
    typeof measureKeyOrOptions === "string"
      ? { measureKey: measureKeyOrOptions }
      : (measureKeyOrOptions ?? {});
  const measures = orderedMeasures(payload, payload.primary_measure);
  if (payload.rows.length < 2 || measures.length === 0) return null;
  const preferredMeasure = options.measureKey ?? payload.primary_measure;
  const clockCol = payload.columns.find((c) => c.role === "clock");
  const dims = payload.columns.filter((c) => c.role === "dimension");
  if (clockCol) {
    const multi = compileMultiClock(
      payload,
      clockCol.key,
      dims,
      measures,
      preferredMeasure,
      options.selectedSeries,
    );
    if (multi) return multi;
    const clocks = orderedClocks(payload, clockCol.key);
    if (clocks.length > 1) return null;
  }
  if (dims.length === 1)
    return compileCategorical(
      payload,
      dims[0]!,
      measures,
      preferredMeasure,
      options.showAllCategories,
      options.deltaOnly,
    );
  return null;
}

/** Compiles a single-clock 2-dimension result into an interactive 2D pivot matrix. */
export function compileCrystalMatrix(
  payload: CrystalBoxPayload,
  measureKey?: string,
): CompiledCrystalMatrix | null {
  const measures = payload.columns.filter((c) => c.role === "measure" && c.scalar === "number");
  const dims = payload.columns.filter((c) => c.role === "dimension");
  if (payload.rows.length < 2 || dims.length !== 2 || measures.length === 0) return null;
  const clockCol = payload.columns.find((c) => c.role === "clock");
  if (clockCol && orderedClocks(payload, clockCol.key).length > 1) return null;

  const [rowDim, colDim] = dims as [OutputColumn, OutputColumn];
  const preferred = measureKey ?? payload.primary_measure;
  const activeMeasure = measures.find((m) => m.key === preferred) ?? measures[0]!;

  const rowSet = new Set<string>();
  const rawRowLabels: string[] = [];
  const colSet = new Set<string>();
  const rawColLabels: string[] = [];
  const lookup = new Map<string, { cell: KernelCell | undefined; rowIndex: number }>();
  const rowSums = new Map<string, number>();

  for (let i = 0; i < payload.rows.length; i++) {
    const row = payload.rows[i]!;
    const rLabel = labelOf(row[rowDim.key]);
    const cLabel = labelOf(row[colDim.key]);
    const key = `${rLabel}\u0000${cLabel}`;
    if (lookup.has(key)) return null;
    if (!rowSet.has(rLabel)) {
      rowSet.add(rLabel);
      rawRowLabels.push(rLabel);
    }
    if (!colSet.has(cLabel)) {
      colSet.add(cLabel);
      rawColLabels.push(cLabel);
    }
    const cell = row[activeMeasure.key];
    lookup.set(key, { cell, rowIndex: i });
    const val = numericOf(cell);
    if (val !== null) rowSums.set(rLabel, (rowSums.get(rLabel) ?? 0) + val);
  }

  if (rawColLabels.length < 2 || rawColLabels.length > MAX_MATRIX_COLUMNS) return null;

  const colLabels = colDim.ordered_values?.length
    ? rawColLabels.toSorted(
        (a, b) => orderRank(colDim.ordered_values, a) - orderRank(colDim.ordered_values, b),
      )
    : rawColLabels;

  const rowLabels = payload.view_spec?.sort?.length
    ? rawRowLabels
    : rowDim.ordered_values?.length
      ? rawRowLabels.toSorted(
          (a, b) => orderRank(rowDim.ordered_values, a) - orderRank(rowDim.ordered_values, b),
        )
      : rawRowLabels.toSorted((a, b) => {
          const sa = rowSums.get(a) ?? Number.NEGATIVE_INFINITY;
          const sb = rowSums.get(b) ?? Number.NEGATIVE_INFINITY;
          if (sa !== sb) return sb - sa;
          return a.localeCompare(b, "zh-CN");
        });

  return {
    rowDim,
    colDim,
    measureOptions: measures.length > 1 ? measures : [],
    activeMeasure,
    colLabels,
    rows: rowLabels.map((label) => ({
      label,
      cells: colLabels.map(
        (col) => lookup.get(`${label}\u0000${col}`) ?? { cell: undefined, rowIndex: -1 },
      ),
    })),
  };
}
