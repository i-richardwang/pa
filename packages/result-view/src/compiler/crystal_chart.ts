import {
  type CrystalBoxPayload,
  HIDDEN_LABEL,
  type KernelCell,
  type OutputColumn,
  QUANTITY_LABEL,
} from "@pa/kernel/protocol";
import { CHART_CHROME, CHART_SERIES } from "../design_tokens.ts";
import type {
  ChartAxis,
  ChartCategory,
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
  /** The column the categories are values of. */
  categoryColumn: string;
  /**
   * Why the readings do not make a drawing. The pickers stay, so the reader can choose others; the
   * table stands in meanwhile.
   */
  undrawable?: "no_readings" | "one_clock";
  measureOptions: OutputColumn[];
  activeMeasureKey?: string;
  /** Set when one dimension is compared: whether differences are shown instead of paired bars. */
  deltaOnly?: boolean;
  /** Differences are ranked by size because the view sets no order of its own. */
  rankedByDelta?: boolean;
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
  columns: ChartCategory[];
  rows: {
    category: ChartCategory;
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

/**
 * Identity of the group a dimension cell names: its typed value, or the row itself when the cell
 * is hidden. Hidden cells all read alike, yet no two of them are known to be the same group.
 */
function groupIdOf(cell: KernelCell | undefined, rowIndex: number): string {
  if (cell?.suppressed) return `row:${rowIndex}`;
  const value = cell?.value ?? null;
  return `${typeof value}:${value}`;
}

const UNGROUPED_LABEL = "未分类";

function labelOf(cell: KernelCell | undefined): string {
  if (cell?.suppressed) return HIDDEN_LABEL;
  if (!cell || cell.value === null || cell.value === undefined) return UNGROUPED_LABEL;
  if (typeof cell.value === "boolean") return cell.value ? "是" : "否";
  return String(cell.value);
}

function categoryOf(cell: KernelCell | undefined, rowIndex: number): ChartCategory {
  return {
    key: groupIdOf(cell, rowIndex),
    label: labelOf(cell),
    raw: cell?.suppressed ? null : (cell?.value ?? null),
    ...(cell?.suppressed && { suppressed: true }),
  };
}

const clockCategory = (label: string): ChartCategory => ({ key: label, label, raw: label });

/** High to low, with absent figures last. */
const descending = (a: number | null | undefined, b: number | null | undefined) =>
  a == null || b == null ? Number(a == null) - Number(b == null) : b - a;

const byLabel = (a: ChartCategory, b: ChartCategory) => a.label.localeCompare(b.label, "zh-CN");

/** Declared order of an ordinal column; a value outside it, like a hidden one, comes last. */
function byDeclared({ ordered_values: declared = [] }: OutputColumn) {
  const rank = ({ label }: ChartCategory) => {
    const at = declared.indexOf(label);
    return at >= 0 ? at : declared.length;
  };
  return (a: ChartCategory, b: ChartCategory) => rank(a) - rank(b);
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

/** Caption of each value axis: the one measure read along it, else the unit its measures share. */
function axesOf(drafts: readonly Draft[]): ChartAxis[] {
  const dual = drafts.some((d) => d.axis === 1);
  return (dual ? [0, 1] : [0]).map((axis) => {
    const on = drafts.flatMap((draft, i) => (draft.axis === axis ? [{ draft, i }] : []));
    const quantity = on.find(({ draft }) => draft.column.quantity)?.draft.column.quantity;
    const [column, ...others] = new Map(
      on.map(({ draft }) => [draft.column.key, draft.column]),
    ).values();
    const title =
      column && others.length === 0 ? column.title : quantity ? QUANTITY_LABEL[quantity] : "数值";
    return {
      title: `${title}${quantity === "rate" ? "（%）" : ""}`,
      quantity,
      ...(dual && on.length === 1 && { color: seriesColorAt(on[0]!.i) }),
    };
  });
}

function plot(
  payload: CrystalBoxPayload,
  categories: ChartCategory[],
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
  const immature = new Set(
    payload.meta.censored_counts.filter((c) => c.count || c.suppressed).map((c) => c.clock_label),
  );
  const censored = temporal
    ? categories.flatMap(({ label }) => (immature.has(label) ? [label] : []))
    : [];
  // One series without a value there still leaves the latest point of the others to mark.
  const latestIndex = temporal
    ? categories.findLastIndex(
        ({ label }, i) => !immature.has(label) && series.some((s) => s.values[i] != null),
      )
    : -1;
  const all = [...series, ...references];
  return {
    form: series.every((s) => s.mark === "bar") || !temporal ? "bar" : "line",
    layout: "cartesian",
    ...(temporal && { temporal }),
    categories,
    series: all,
    axes: axesOf(drafts),
    ...(references.length > 0 &&
      comparison && {
        comparison: { current: comparison.current_label, reference: comparison.reference_label },
      }),
    ...(latestIndex >= 0 && {
      latest: { index: latestIndex, label: categories[latestIndex]!.label },
    }),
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

/**
 * The overall level a ranking is read against: a figure of its own for additive measures, else a
 * benchmark. It covers every group, so it is the bars' sum only when `complete`: none is left out.
 */
function overallOf(
  payload: CrystalBoxPayload,
  measure: OutputColumn,
  complete: boolean,
): ChartModel["total"] {
  const value = numericOf(payload.overall_row?.[measure.key]);
  if (value === null) return undefined;
  return measure.quantity === "stock" || measure.quantity === "flow"
    ? { value, label: complete ? "合计" : "整体", kind: "sum" }
    : { value, label: "整体基准", kind: "benchmark" };
}

/** A trend needs readings at two clocks. */
function trendGap(clocks: number): Pick<CompiledCrystalChart, "undrawable"> {
  return clocks >= 2 ? {} : { undrawable: clocks === 0 ? "no_readings" : "one_clock" };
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
  const populated = rows.filter(
    (r) => r !== undefined && picked.some((m) => numericOf(payload.rows[r]![m.key]) !== null),
  ).length;
  if (populated < 2 && picked.length === measures.length) return null;
  return {
    categoryColumn: clockKey,
    ...trendGap(populated),
    chart: plot(
      payload,
      clocks.map(clockCategory),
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
  const rawGroups = new Map<string, ChartCategory>();
  const latestByGroup = new Map<string, { clockPos: number; value: number }>();
  const positions = payload.rows.map((row, r) => {
    const group = categoryOf(row[dim.key], r);
    const id = group.key;
    if (!rawGroups.has(id)) rawGroups.set(id, group);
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
    ? unordered.toSorted(byDeclared(dim))
    : unordered.length > MAX_TREND_SERIES
      ? unordered.toSorted(
          (a, b) =>
            descending(latestByGroup.get(a.key)?.value, latestByGroup.get(b.key)?.value) ||
            byLabel(a, b),
        )
      : unordered;

  // A crowded trend is picked by name, so only groups that have one of their own are offered.
  const crowded = allGroups.length > MAX_TREND_SERIES;
  const named = allGroups.filter((g) => !g.suppressed);
  let groups = allGroups;
  if (crowded) {
    const byName = new Map(named.map((g) => [g.label, g]));
    const picked = [...new Set(selectedSeries)]
      .flatMap((name) => byName.get(name) ?? [])
      .slice(0, MAX_TREND_SERIES);
    groups = picked.length > 0 ? picked : named.slice(0, DEFAULT_TREND_SERIES);
  }
  const groupIndex = new Map(groups.map((g, i) => [g.key, i]));
  const rows = groups.map(() => clocks.map((): number | undefined => undefined));
  const populated = new Set<number>();
  positions.forEach(({ id, clockPos, value }, r) => {
    const g = groupIndex.get(id);
    if (g === undefined || clockPos === undefined) return;
    rows[g]![clockPos] = r;
    if (value !== null) populated.add(clockPos);
  });
  if (populated.size < 2 && measures.length === 1 && !crowded) return null;

  return {
    categoryColumn: clockKey,
    ...trendGap(populated.size),
    chart: {
      ...plot(
        payload,
        clocks.map(clockCategory),
        groups.map(({ label }, i) => ({
          name: label,
          column: active,
          axis: 0,
          mark: seriesMark("trend", active.quantity, 0),
          rows: rows[i]!,
        })),
        true,
      ),
      ...(!dim.ordered_values?.length && { ranked: true }),
    },
    measureOptions: measures.length > 1 ? measures : [],
    activeMeasureKey: active.key,
    ...(crowded && {
      allSeriesNames: named.map((g) => g.label),
      selectedSeriesNames: groups.map((g) => g.label),
    }),
  };
}

function compileCategorical(
  payload: CrystalBoxPayload,
  dim: OutputColumn,
  measures: OutputColumn[],
  options: CompileCrystalChartOptions,
): CompiledCrystalChart | null {
  const active = measures.find((m) => m.key === options.measureKey) ?? measures[0]!;
  const arrived = payload.rows.map((row, r) => ({ row: r, category: categoryOf(row[dim.key], r) }));
  if (new Set(arrived.map((e) => e.category.key)).size < arrived.length) return null;

  const lookup = comparisonLookup(payload);
  const reading = (r: number, m = active) => numericOf(payload.rows[r]![m.key]);
  const diffs = payload.rows.map((row) =>
    payload.comparison?.comparable ? (lookup(row, active.key)?.diff ?? null) : null,
  );
  const compared = diffs.some((diff) => diff !== null);
  const form = categoricalForm({
    categories: arrived.length,
    measures,
    compared,
    deltaOnly: options.deltaOnly,
  });

  const rankedByDelta = form === "delta_rank" && !payload.view_spec.sort?.length;
  const size = (r: number) => (diffs[r] == null ? null : Math.abs(diffs[r]));
  const entries = payload.view_spec.sort?.length
    ? arrived
    : arrived.toSorted((a, b) =>
        rankedByDelta
          ? descending(size(a.row), size(b.row)) ||
            descending(diffs[a.row], diffs[b.row]) ||
            byLabel(a.category, b.category)
          : dim.ordered_values?.length
            ? byDeclared(dim)(a.category, b.category)
            : descending(reading(a.row), reading(b.row)) || byLabel(a.category, b.category),
      );

  if (form === "grouped_bars") {
    const axes = assignAxes(measures);
    const readings = measures.flatMap((m) => entries.filter((e) => reading(e.row, m) !== null));
    if (readings.length < 2) return null;
    return {
      categoryColumn: dim.key,
      chart: plot(
        payload,
        entries.map((e) => e.category),
        measures.map((m, i) => ({
          name: m.title,
          column: m,
          axis: axes[i]!,
          mark: seriesMark("categorical", m.quantity, axes[i]!),
          rows: entries.map((e) => e.row),
        })),
        false,
      ),
      measureOptions: [],
    };
  }

  const truncated = !options.showAllCategories && entries.length > DEFAULT_TOP_CATEGORIES;
  const shown = truncated ? entries.slice(0, DEFAULT_TOP_CATEGORIES) : entries;
  const categories = shown.map((e) => e.category);
  const blank = shown.every((e) => reading(e.row) === null);
  if (blank && measures.length === 1) return null;
  const chart = plot(
    payload,
    categories,
    [
      {
        name: active.title,
        column: active,
        axis: 0,
        mark: "bar",
        rows: shown.map((e) => e.row),
      },
    ],
    false,
  );
  const picker = {
    categoryColumn: dim.key,
    ...(blank && { undrawable: "no_readings" as const }),
    measureOptions: measures.length > 1 ? measures : [],
    activeMeasureKey: active.key,
    ...(compared && { deltaOnly: form === "delta_rank" }),
    ...(rankedByDelta && { rankedByDelta }),
    ...(entries.length > DEFAULT_TOP_CATEGORIES && {
      totalCategories: entries.length,
      shownCategories: shown.length,
    }),
  };
  if (form === "comparison_bars") return { chart, ...picker };

  const lead = chart.series[0]!;
  const complete = !truncated && payload.view_spec.limit === undefined;
  const overall = compared ? undefined : overallOf(payload, active, complete);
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

  const rowGroups = new Map<string, ChartCategory>();
  const colGroups = new Map<string, ChartCategory>();
  const cells = new Map<string, { cell: KernelCell | undefined; rowIndex: number }>();
  const rowSums = new Map<string, number>();
  const address = (row: ChartCategory, col: ChartCategory) => JSON.stringify([row.key, col.key]);

  for (const [i, row] of payload.rows.entries()) {
    const rowGroup = categoryOf(row[rowDim.key], i);
    const colGroup = categoryOf(row[colDim.key], i);
    const at = address(rowGroup, colGroup);
    if (cells.has(at)) return null;
    rowGroups.set(rowGroup.key, rowGroup);
    colGroups.set(colGroup.key, colGroup);
    const cell = row[activeMeasure.key];
    cells.set(at, { cell, rowIndex: i });
    const value = numericOf(cell);
    if (value !== null) rowSums.set(rowGroup.key, (rowSums.get(rowGroup.key) ?? 0) + value);
  }

  if (colGroups.size < 2 || colGroups.size > MAX_MATRIX_COLUMNS) return null;
  // Where the groups of one dimension each belong to a single group of the other, nothing crosses.
  const nested = cells.size === colGroups.size || cells.size === rowGroups.size;
  if (rowGroups.size > 1 && nested) return null;

  const columns = colDim.ordered_values?.length
    ? [...colGroups.values()].toSorted(byDeclared(colDim))
    : [...colGroups.values()];
  const rows = payload.view_spec.sort?.length
    ? [...rowGroups.values()]
    : rowDim.ordered_values?.length
      ? [...rowGroups.values()].toSorted(byDeclared(rowDim))
      : [...rowGroups.values()].toSorted(
          (a, b) => descending(rowSums.get(a.key), rowSums.get(b.key)) || byLabel(a, b),
        );

  return {
    rowDim,
    colDim,
    measureOptions: measures.length > 1 ? measures : [],
    activeMeasure,
    columns,
    rows: rows.map((category) => ({
      category,
      cells: columns.map(
        (col) => cells.get(address(category, col)) ?? { cell: undefined, rowIndex: -1 },
      ),
    })),
  };
}
