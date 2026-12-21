import {
  type CrystalBoxPayload,
  type KernelCell,
  type OutputColumn,
  QUANTITY_LABEL,
} from "@pa/kernel/protocol";
import { CHART_CHROME, CHART_SERIES } from "../design_tokens.ts";
import type {
  ChartAxis,
  ChartMark,
  ChartModel,
  ChartRecordPoint,
  ChartSeries,
} from "../components/ViewModels.ts";
import {
  assignAxes,
  categoricalForm,
  DEFAULT_TOP_CATEGORIES,
  DEFAULT_TREND_SERIES,
  decideStage,
  MAX_MATRIX_COLUMNS,
  MAX_TREND_SERIES,
  plotsTogether,
  resultShape,
  seriesMark,
} from "./chart_decision.ts";

export interface CompileCrystalChartOptions {
  /** Override active measure column key. */
  measureKey?: string;
  /** Compared categories as differences instead of paired bars; unset lets the result decide. */
  deltaOnly?: boolean;
  /** For large categorical rankings (> 15 rows), show every row instead of Top 15. */
  showAllCategories?: boolean;
  /** For multi-clock trends with > 8 groups, explicit selected group names (capped at 8). */
  selectedSeries?: readonly string[];
}

export interface CompiledCrystalChart {
  chart: ChartModel;
  measureOptions: OutputColumn[];
  activeMeasureKey?: string;
  /** Set when one dimension is compared: whether differences are shown instead of paired bars. */
  deltaOnly?: boolean;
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

export function seriesColorAt(index: number): string {
  return CHART_SERIES[index % CHART_SERIES.length]!.light;
}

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

export const HIDDEN_LABEL = "已隐藏";
export const UNGROUPED_LABEL = "未分类";

function labelOf(cell: KernelCell | undefined): string {
  if (cell?.suppressed) return HIDDEN_LABEL;
  if (!cell || cell.value === null || cell.value === undefined) return UNGROUPED_LABEL;
  if (typeof cell.value === "boolean") return cell.value ? "是" : "否";
  return String(cell.value);
}

function orderRank(orderedValues: readonly string[] | undefined, value: string): number {
  if (!orderedValues?.length) return -1;
  const idx = orderedValues.indexOf(value);
  return idx >= 0 ? idx : orderedValues.length;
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

/** One current series before its values are read: a measure over the payload row of each category. */
type Draft = {
  name: string;
  column: OutputColumn;
  axis: 0 | 1;
  mark: ChartMark;
  rows: (number | undefined)[];
};

/** Caption of each value axis: the unit every series on it shares. */
function axesOf(series: readonly ChartSeries[]): ChartAxis[] {
  const current = series.filter((s) => s.pair === undefined);
  const dual = current.some((s) => s.axis === 1);
  return (dual ? [0, 1] : [0]).map((axis) => {
    const on = current.filter((s) => s.axis === axis);
    const quantity = on.find((s) => s.quantity)?.quantity;
    const percent = quantity === "rate" ? "（%）" : "";
    if (on.length === 1)
      return {
        title: `${on[0]!.name}${percent}`,
        quantity,
        ...(dual && { color: on[0]!.color }),
      };
    return { title: `${quantity ? QUANTITY_LABEL[quantity] : "数值"}${percent}`, quantity };
  });
}

function plot(
  payload: CrystalBoxPayload,
  categories: string[],
  drafts: Draft[],
  temporal: boolean,
): ChartModel {
  const lookup = comparisonLookup(payload);
  const comparison = payload.comparison?.comparable ? payload.comparison : undefined;
  const series: ChartSeries[] = [];
  const references: ChartSeries[] = [];
  const points: (ChartRecordPoint | null)[][] = [];
  drafts.forEach((draft, i) => {
    const sources = draft.rows.map((r) => (r === undefined ? undefined : payload.rows[r]));
    const cells = sources.map((row) => row?.[draft.column.key]);
    const values = cells.map(numericOf);
    const color = seriesColorAt(i);
    const deltas = comparison ? sources.map((row) => row && lookup(row, draft.column.key)) : [];
    const compared = deltas.some(Boolean);
    series.push({
      name: draft.name,
      color,
      quantity: draft.column.quantity,
      values,
      axis: draft.axis,
      mark: draft.mark,
      ...(cells.some((c) => c?.suppressed) && { suppressed: cells.map((c) => !!c?.suppressed) }),
      ...(compared && { deltas }),
    });
    points.push(
      values.map((value, j) =>
        value === null ? null : { row: draft.rows[j]!, column: draft.column.key },
      ),
    );
    if (compared && comparison)
      references.push({
        name: drafts.length === 1 ? comparison.reference_label : `${draft.name} · 对照`,
        color: drafts.length === 1 ? CHART_CHROME.reference.light : color,
        quantity: draft.column.quantity,
        values: deltas.map((d) => d?.reference_value ?? null),
        axis: draft.axis,
        mark: draft.mark,
        pair: i,
      });
  });
  const censored = temporal
    ? [
        ...new Set(
          payload.meta.censored_counts
            .filter((c) => (c.count || c.suppressed) && categories.includes(c.clock_label))
            .map((c) => c.clock_label),
        ),
      ]
    : [];
  const latestIndex = temporal
    ? categories.findLastIndex(
        (label, i) => !censored.includes(label) && series.every((s) => s.values[i] != null),
      )
    : -1;
  const all = [...series, ...references];
  return {
    form: series.every((s) => s.mark === "bar") || !temporal ? "bar" : "line",
    layout: "cartesian",
    categories,
    series: all,
    axes: axesOf(all),
    ...(references.length > 0 &&
      comparison && {
        comparison: { current: comparison.current_label, reference: comparison.reference_label },
      }),
    ...(latestIndex >= 0 && { latest: { index: latestIndex, label: categories[latestIndex]! } }),
    records: { points: [...points, ...references.map(() => categories.map(() => null))] },
    ...(censored.length > 0 && { censored }),
  };
}

function orderedMeasures(payload: CrystalBoxPayload, preferred?: string) {
  const measures = payload.columns.filter((c) => c.role === "measure" && c.scalar === "number");
  return measures.toSorted((a, b) => Number(b.key === preferred) - Number(a.key === preferred));
}

function orderedClocks(payload: CrystalBoxPayload, clockKey: string): string[] {
  const present = new Set<string>();
  for (const row of payload.rows) {
    const raw = row[clockKey]?.value;
    if (typeof raw === "string") present.add(raw);
  }
  return [...new Set([...payload.meta.clock_points, ...present])].filter((c) => present.has(c));
}

/** The overall level a ranking is read against: a sum for additive measures, else a benchmark. */
function overallOf(payload: CrystalBoxPayload, measure: OutputColumn): ChartModel["total"] {
  const value = numericOf(payload.overall_row?.[measure.key]);
  if (value === null) return undefined;
  return measure.quantity === "stock" || measure.quantity === "flow"
    ? { value, label: "合计", kind: "sum" }
    : { value, label: "整体基准", kind: "benchmark" };
}

function compileTrend(
  payload: CrystalBoxPayload,
  clockKey: string,
  measures: OutputColumn[],
  measureKey?: string,
): CompiledCrystalChart | null {
  const clocks = orderedClocks(payload, clockKey);
  const clockIndex = new Map(clocks.map((c, i) => [c, i]));
  const together = plotsTogether(measures, !!payload.comparison?.comparable);
  const picked = together ? measures : [measures.find((m) => m.key === measureKey) ?? measures[0]!];
  const axes = assignAxes(picked);
  const rows: (number | undefined)[] = clocks.map(() => undefined);
  payload.rows.forEach((row, r) => {
    const clk = row[clockKey]?.value;
    const pos = typeof clk === "string" ? clockIndex.get(clk) : undefined;
    if (pos !== undefined) rows[pos] = r;
  });
  const readings = picked.flatMap((m) =>
    rows.filter((r) => r !== undefined && numericOf(payload.rows[r]![m.key]) !== null),
  );
  // A measure picked out of several stays reachable even when it has nothing to draw.
  if (picked.length === measures.length && new Set(readings).size < 2) return null;
  return {
    chart: plot(
      payload,
      clocks,
      picked.map((m, i) => ({
        name: m.title,
        column: m,
        axis: axes[i]!,
        mark: seriesMark("trend", m.quantity, axes[i]!),
        rows,
      })),
      true,
    ),
    measureOptions: together ? [] : measures.length > 1 ? measures : [],
    activeMeasureKey: picked[0]!.key,
  };
}

function compileGroupedTrend(
  payload: CrystalBoxPayload,
  clockKey: string,
  dim: OutputColumn,
  measures: OutputColumn[],
  measureKey?: string,
  selectedSeries?: readonly string[],
): CompiledCrystalChart | null {
  const clocks = orderedClocks(payload, clockKey);
  const clockIndex = new Map(clocks.map((c, i) => [c, i]));
  const active = measures.find((m) => m.key === measureKey) ?? measures[0]!;
  const rawGroups = new Map<string, TrendGroup>();
  const latestByGroup = new Map<string, { clockPos: number; value: number }>();
  const positions = payload.rows.map((row, r) => {
    const id = groupIdOf(row[dim.key], r);
    if (!rawGroups.has(id))
      rawGroups.set(id, { id, name: labelOf(row[dim.key]), hidden: !!row[dim.key]?.suppressed });
    const clk = row[clockKey]?.value;
    const clockPos = typeof clk === "string" ? clockIndex.get(clk) : undefined;
    const value = numericOf(row[active.key]);
    if (clockPos !== undefined && value !== null) {
      const prev = latestByGroup.get(id);
      if (!prev || clockPos >= prev.clockPos) latestByGroup.set(id, { clockPos, value });
    }
    return { id, clockPos, value };
  });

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
  let groups = allGroups;
  if (crowded) {
    const byName = new Map(named.map((g) => [g.name, g]));
    const picked = [...new Set(selectedSeries)]
      .flatMap((name) => byName.get(name) ?? [])
      .slice(0, MAX_TREND_SERIES);
    groups = picked.length > 0 ? picked : named.slice(0, DEFAULT_TREND_SERIES);
  }
  const groupIndex = new Map(groups.map((g, i) => [g.id, i]));
  const rows = groups.map(() => clocks.map((): number | undefined => undefined));
  const populated = new Set<number>();
  positions.forEach(({ id, clockPos, value }, r) => {
    const g = groupIndex.get(id);
    if (g === undefined || clockPos === undefined) return;
    rows[g]![clockPos] = r;
    if (value !== null) populated.add(clockPos);
  });
  if (populated.size < 2) return null;

  return {
    chart: plot(
      payload,
      clocks,
      groups.map(({ name }, i) => ({
        name,
        column: active,
        axis: 0,
        mark: seriesMark("trend", active.quantity, 0),
        rows: rows[i]!,
      })),
      true,
    ),
    measureOptions: measures.length > 1 ? measures : [],
    activeMeasureKey: active.key,
    ...(crowded && {
      allSeriesNames: named.map((g) => g.name),
      selectedSeriesNames: groups.map((g) => g.name),
    }),
  };
}

function categoryOrder(payload: CrystalBoxPayload, dim: OutputColumn, active: OutputColumn) {
  const label = (r: number) => labelOf(payload.rows[r]![dim.key]);
  const indices = payload.rows.map((_, i) => i);
  if (payload.view_spec.sort?.length) return indices;
  if (dim.ordered_values?.length)
    return indices.toSorted(
      (a, b) => orderRank(dim.ordered_values, label(a)) - orderRank(dim.ordered_values, label(b)),
    );
  return indices.toSorted((a, b) => {
    const va = numericOf(payload.rows[a]![active.key]);
    const vb = numericOf(payload.rows[b]![active.key]);
    if (va !== null && vb !== null && va !== vb) return vb - va;
    if ((va === null) !== (vb === null)) return va === null ? 1 : -1;
    return label(a).localeCompare(label(b), "zh-CN");
  });
}

function compileCategorical(
  payload: CrystalBoxPayload,
  dim: OutputColumn,
  measures: OutputColumn[],
  options: CompileCrystalChartOptions,
): CompiledCrystalChart | null {
  const active = measures.find((m) => m.key === options.measureKey) ?? measures[0]!;
  const indices = categoryOrder(payload, dim, active);
  const labels = indices.map((r) => labelOf(payload.rows[r]![dim.key]));
  if (new Set(labels).size < labels.length) return null;

  const lookup = comparisonLookup(payload);
  const compared =
    !!payload.comparison?.comparable &&
    indices.some((r) => lookup(payload.rows[r]!, active.key) !== undefined);
  const form = categoricalForm({
    categories: indices.length,
    measures,
    compared,
    deltaOnly: options.deltaOnly,
  });

  if (form === "grouped_bars") {
    const axes = assignAxes(measures);
    const readings = measures.flatMap((m) =>
      indices.filter((r) => numericOf(payload.rows[r]![m.key]) !== null),
    );
    if (readings.length < 2) return null;
    return {
      chart: plot(
        payload,
        labels,
        measures.map((m, i) => ({
          name: m.title,
          column: m,
          axis: axes[i]!,
          mark: seriesMark("categorical", m.quantity, axes[i]!),
          rows: indices,
        })),
        false,
      ),
      measureOptions: [],
    };
  }

  const truncated = !options.showAllCategories && indices.length > DEFAULT_TOP_CATEGORIES;
  const shown = truncated ? indices.slice(0, DEFAULT_TOP_CATEGORIES) : indices;
  const categories = shown.map((r) => labelOf(payload.rows[r]![dim.key]));
  if (measures.length === 1 && shown.every((r) => numericOf(payload.rows[r]![active.key]) === null))
    return null;
  const chart = plot(
    payload,
    categories,
    [{ name: active.title, column: active, axis: 0, mark: "bar", rows: shown }],
    false,
  );
  const picker = {
    measureOptions: measures.length > 1 ? measures : [],
    activeMeasureKey: active.key,
    ...(compared && { deltaOnly: form === "delta_rank" }),
    ...(indices.length > DEFAULT_TOP_CATEGORIES && {
      totalCategories: indices.length,
      shownCategories: shown.length,
    }),
  };
  if (form === "comparison_bars") return { chart, ...picker };

  const lead = chart.series[0]!;
  const overall = compared ? undefined : overallOf(payload, active);
  const series: ChartSeries =
    form === "delta_rank"
      ? {
          ...lead,
          name: `${active.title} · 差值`,
          values: (lead.deltas ?? []).map((d) => d?.diff ?? null),
          deltaOnly: true,
        }
      : lead;
  return {
    chart: {
      form: "bar",
      layout: "rank",
      categories,
      categoryTitle: dim.title,
      series: [series],
      axes: [],
      ...(chart.comparison && { comparison: chart.comparison }),
      ...(overall && { total: overall }),
      records: {
        points: [form === "delta_rank" ? categories.map(() => null) : chart.records!.points[0]!],
      },
    },
    ...picker,
  };
}

/** Compiles a `CrystalBoxPayload` into a chart model when its stage is a chart. */
export function compileCrystalChart(
  payload: CrystalBoxPayload,
  options: CompileCrystalChartOptions = {},
): CompiledCrystalChart | null {
  const stage = decideStage(resultShape(payload));
  const measures = orderedMeasures(payload, payload.primary_measure);
  const measureKey = options.measureKey ?? payload.primary_measure;
  const clock = payload.columns.find((c) => c.role === "clock");
  const dims = payload.columns.filter((c) => c.role === "dimension");
  if (stage === "trend" && clock) return compileTrend(payload, clock.key, measures, measureKey);
  if (stage === "grouped_trend" && clock)
    return compileGroupedTrend(
      payload,
      clock.key,
      dims[0]!,
      measures,
      measureKey,
      options.selectedSeries,
    );
  if (stage === "categorical")
    return compileCategorical(payload, dims[0]!, measures, { ...options, measureKey });
  return null;
}

/** Compiles a single-clock 2-dimension result into an interactive 2D pivot matrix. */
export function compileCrystalMatrix(
  payload: CrystalBoxPayload,
  measureKey?: string,
): CompiledCrystalMatrix | null {
  if (decideStage(resultShape(payload)) !== "matrix") return null;
  const measures = payload.columns.filter((c) => c.role === "measure" && c.scalar === "number");
  const [rowDim, colDim] = payload.columns.filter((c) => c.role === "dimension") as [
    OutputColumn,
    OutputColumn,
  ];
  const preferred = measureKey ?? payload.primary_measure;
  const activeMeasure = measures.find((m) => m.key === preferred) ?? measures[0]!;

  const rawRowLabels = new Set<string>();
  const rawColLabels = new Set<string>();
  const lookup = new Map<string, { cell: KernelCell | undefined; rowIndex: number }>();
  const rowSums = new Map<string, number>();

  for (let i = 0; i < payload.rows.length; i++) {
    const row = payload.rows[i]!;
    const rLabel = labelOf(row[rowDim.key]);
    const cLabel = labelOf(row[colDim.key]);
    const key = `${rLabel}\u0000${cLabel}`;
    if (lookup.has(key)) return null;
    rawRowLabels.add(rLabel);
    rawColLabels.add(cLabel);
    const cell = row[activeMeasure.key];
    lookup.set(key, { cell, rowIndex: i });
    const val = numericOf(cell);
    if (val !== null) rowSums.set(rLabel, (rowSums.get(rLabel) ?? 0) + val);
  }

  if (rawColLabels.size < 2 || rawColLabels.size > MAX_MATRIX_COLUMNS) return null;

  const colLabels = colDim.ordered_values?.length
    ? [...rawColLabels].toSorted(
        (a, b) => orderRank(colDim.ordered_values, a) - orderRank(colDim.ordered_values, b),
      )
    : [...rawColLabels];

  const rowLabels = payload.view_spec.sort?.length
    ? [...rawRowLabels]
    : rowDim.ordered_values?.length
      ? [...rawRowLabels].toSorted(
          (a, b) => orderRank(rowDim.ordered_values, a) - orderRank(rowDim.ordered_values, b),
        )
      : [...rawRowLabels].toSorted((a, b) => {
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
