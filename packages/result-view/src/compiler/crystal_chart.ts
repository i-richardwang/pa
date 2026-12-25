import {
  compositeCategoryKey,
  type CrystalBoxPayload,
  DEFAULT_TOP_CATEGORIES,
  HIDDEN_LABEL,
  isMultiClockStructure,
  type KernelCell,
  type KernelRow,
  MAX_GROUPED_BAR_CATEGORIES,
  MAX_MATRIX_COLUMNS,
  MAX_TREND_SERIES,
  measureTitle,
  observationExclusions,
  orderCategoryRowIndices,
  type OutputColumn,
  type PlotSpec,
  plottableMeasures,
  plotsTogether,
  QUANTITY_LABEL,
  type ResolvedPlot,
  resolvePresentation,
  selectTrendGroupKeys,
  semanticDimensions,
  unitLabel,
} from "@pa/kernel/protocol";
import { comparisonLookup, comparisonNames } from "./comparison.ts";
import { CHART_CHROME, CHART_SERIES } from "../design_tokens.ts";
import type {
  ChartAxis,
  ChartCategory,
  ChartMark,
  ChartModel,
  ChartRecordPoint,
  ChartSeries,
} from "../components/ViewModels.ts";

export interface CompileCrystalChartOptions {
  /** Resolved plot or PlotSpec to compile; omitted lets the payload resolve its default chart. */
  plot?: ResolvedPlot | PlotSpec;
  /** For large categorical series/rankings (> 15 rows), show every row instead of Top 15. */
  showAllCategories?: boolean;
  /** For multi-clock trends with > 8 groups, explicit selected group names (capped at 8). */
  selectedSeries?: readonly string[];
}

export interface CompiledCrystalChart {
  chart: ChartModel;
  /** The resolved plot declaration this chart was compiled from. */
  plot: Exclude<ResolvedPlot, { kind: "matrix" }>;
  /** The column the categories are values of (or joined keys for composite dimensions). */
  categoryColumn: string;
  /**
   * Why the readings do not make a drawing. The pickers stay, so the reader can choose others; the
   * table stands in meanwhile.
   */
  undrawable?: "no_readings" | "one_clock";
  /** The measures one of which can be drawn alone; empty when there is nothing to choose between. */
  measureOptions: OutputColumn[];
  /** The one measure drawn; unset while several are drawn together. */
  activeMeasureKey?: string;
  /** The measures drawn. */
  drawn: string[];
  /** All numeric measures fit one drawing together, so "all measures" is also offered. */
  together: boolean;
  /** Set when one dimension is compared: whether differences are shown instead of paired bars. */
  deltaOnly?: boolean;
  /** Differences are ranked by size because the view sets no order of its own. */
  rankedByDelta?: boolean;
  /** Total category count when categorical chart exceeds the default top window. */
  totalCategories?: number;
  /** Number of categories currently plotted. */
  shownCategories?: number;
  /** All available trend series names when multi-clock groups exceed the default cap. */
  allSeriesNames?: string[];
  /** Currently plotted trend series names. */
  selectedSeriesNames?: string[];
  /** Structured trend series options keyed by group identity to avoid colliding duplicate labels. */
  allSeriesOptions?: { key: string; label: string }[];
  /** Currently plotted structured group keys. */
  selectedSeriesKeys?: string[];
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

const UNGROUPED_LABEL = "未分类";

function labelOf(cell: KernelCell | undefined): string {
  if (cell?.suppressed) return HIDDEN_LABEL;
  if (!cell || cell.value === null || cell.value === undefined) return UNGROUPED_LABEL;
  if (typeof cell.value === "boolean") return cell.value ? "是" : "否";
  return String(cell.value);
}

function categoryOf(
  row: KernelRow,
  dims: readonly OutputColumn[],
  rowIndex: number,
): ChartCategory {
  if (dims.length === 1) {
    const cell = row[dims[0]!.key];
    return {
      key: compositeCategoryKey(row, dims, rowIndex),
      label: labelOf(cell),
      raw: cell?.suppressed ? null : (cell?.value ?? null),
      ...(cell?.suppressed && { suppressed: true }),
    };
  }
  return {
    key: compositeCategoryKey(row, dims, rowIndex),
    label: dims.map((d) => labelOf(row[d.key])).join(" / "),
    raw: null,
    ...(dims.some((d) => row[d.key]?.suppressed) && { suppressed: true }),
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

function isResolvedPlot(plot: ResolvedPlot | PlotSpec): plot is ResolvedPlot {
  if (plot.kind === "matrix") return true;
  if (plot.kind === "rank") return plot.value !== undefined;
  return plot.layers.every((l) => "axis" in l && l.mark !== undefined);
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
    const unit = column && unitLabel(column);
    const fallback = quantity ? QUANTITY_LABEL[quantity] : "数值";
    return {
      title:
        column && others.length === 0
          ? unit
            ? `${column.title}（${unit}）`
            : column.title
          : unit || fallback,
      quantity,
      ...(dual && on.length === 1 && { color: seriesColorAt(on[0]!.i) }),
    };
  });
}

function plotChart(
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
  const several = new Set(drafts.map(({ column }) => column.key)).size > 1;
  // A compared chart draws one measure, possibly for several groups.
  const names = comparison && comparisonNames(comparison, drafts[0]?.column.key);
  const exclusions = new Map<string, string[]>();
  if (temporal)
    for (const { column } of drafts) {
      if (exclusions.has(column.key)) continue;
      const times = new Set(
        observationExclusions(payload, column.key).flatMap((g) =>
          g.excluded.map(({ clock_label }) => clock_label),
        ),
      );
      exclusions.set(
        column.key,
        categories.flatMap(({ label }) => (times.has(label) ? [label] : [])),
      );
    }
  drafts.forEach((draft, i) => {
    const sources = draft.rows.map((r) => (r === undefined ? undefined : payload.rows[r]));
    const cells = sources.map((row) => row?.[draft.column.key]);
    const values = cells.map(numericOf);
    const color = seriesColorAt(i);
    const deltas = comparison ? sources.map((row) => row && lookup(row, draft.column.key)) : [];
    const compared = deltas.some(Boolean);
    const { quantity, value_unit } = draft.column;
    const reading = { quantity, value_unit, axis: draft.axis, mark: draft.mark };
    series.push({
      ...reading,
      name: draft.name,
      color,
      values,
      ...(several && { measure: draft.column.key }),
      ...((several || comparison) && { censored: exclusions.get(draft.column.key) }),
      ...(cells.some((c) => c?.suppressed) && { suppressed: cells.map((c) => !!c?.suppressed) }),
      ...(compared && { deltas }),
    });
    points.push(
      values.map((value, j) =>
        value === null ? null : { row: draft.rows[j]!, column: draft.column.key },
      ),
    );
    if (compared && names) {
      // Each reference point sits at the current period's x coordinate.
      const excluded = new Set(
        observationExclusions(payload, draft.column.key, "reference").flatMap((gate) =>
          gate.excluded.map((e) => e.clock_label),
        ),
      );
      references.push({
        ...reading,
        name: drafts.length === 1 ? names.reference : `${draft.name} · 对照`,
        color: drafts.length === 1 ? CHART_CHROME.reference.light : color,
        values: deltas.map((d) => d?.reference_value ?? null),
        pair: i,
        censored: deltas.flatMap((delta, j) =>
          delta?.reference_clock_label && excluded.has(delta.reference_clock_label)
            ? [categories[j]!.label]
            : [],
        ),
      });
    }
  });
  // A star on the shared time axis applies to every series on both sides.
  const clocks = [...exclusions.values(), ...references.map((s) => s.censored!)];
  const censored =
    clocks[0]?.filter((label) => clocks.every((labels) => labels.includes(label))) ?? [];
  const latestIndex = temporal
    ? categories.findLastIndex(({ label }, i) =>
        series.some((s) => s.values[i] != null && !(s.censored ?? censored).includes(label)),
      )
    : -1;
  const all = [...series, ...references];
  return {
    form: series.some((s) => s.mark === "line") ? "line" : "bar",
    layout: "cartesian",
    ...(temporal && { temporal }),
    categories,
    series: all,
    axes: axesOf(drafts),
    ...(references.length > 0 && { comparison: names }),
    ...(latestIndex >= 0 && {
      latest: { index: latestIndex, label: categories[latestIndex]!.label },
    }),
    records: { points: [...points, ...references.map(() => categories.map(() => null))] },
    ...(censored.length > 0 && { censored }),
  };
}

export function orderedMeasures(payload: CrystalBoxPayload, preferred?: string): OutputColumn[] {
  const measures = plottableMeasures(payload.columns);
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

/** "All" includes text and empty columns too, even though they would leave no mark. */
const canDrawAll = ({ columns, rows }: CrystalBoxPayload) =>
  columns.every(
    (c) =>
      c.role !== "measure" ||
      (c.scalar === "number" && rows.some((row) => numericOf(row[c.key]) !== null)),
  );

function compileTrend(
  payload: CrystalBoxPayload,
  clockKey: string,
  measures: OutputColumn[],
  plot: Extract<ResolvedPlot, { kind: "series" }>,
  explicit: boolean,
): CompiledCrystalChart | null {
  const colByKey = new Map(measures.map((m) => [m.key, m]));
  const picked = plot.layers.map((layer) => ({
    layer,
    column: colByKey.get(layer.measure),
  }));
  if (picked.length === 0 || picked.some((p) => !p.column)) return null;

  const clocks = orderedClocks(payload, clockKey);
  const clockIndex = new Map(clocks.map((c, i) => [c, i]));
  const rows: (number | undefined)[] = clocks.map(() => undefined);
  for (let r = 0; r < payload.rows.length; r++) {
    const clk = payload.rows[r]![clockKey]?.value;
    const pos = typeof clk === "string" ? clockIndex.get(clk) : undefined;
    if (pos === undefined) continue;
    // Duplicate clock coordinate: reject instead of silently overwriting an earlier row.
    if (rows[pos] !== undefined) return null;
    rows[pos] = r;
  }

  const populated = rows.filter(
    (r) =>
      r !== undefined &&
      picked.some(({ column }) => numericOf(payload.rows[r]![column!.key]) !== null),
  ).length;
  if (populated < 2 && !explicit && picked.length === measures.length) return null;

  const together = plotsTogether(measures, !!payload.comparison?.comparable) && canDrawAll(payload);
  return {
    plot,
    categoryColumn: clockKey,
    ...trendGap(populated),
    chart: plotChart(
      payload,
      clocks.map(clockCategory),
      picked.map(({ layer, column }) => ({
        name: measureTitle(column!),
        column: column!,
        axis: layer.axis,
        mark: layer.mark,
        rows,
      })),
      true,
    ),
    measureOptions: measures.length > 1 ? measures : [],
    ...(picked.length === 1 && { activeMeasureKey: picked[0]!.column!.key }),
    drawn: picked.map(({ column }) => column!.key),
    together,
  };
}

function compileGroupedTrend(
  payload: CrystalBoxPayload,
  clockKey: string,
  dim: OutputColumn,
  measures: OutputColumn[],
  plot: Extract<ResolvedPlot, { kind: "series" }>,
  selectedSeries: readonly string[] | undefined,
  explicit: boolean,
): CompiledCrystalChart | null {
  if (plot.layers.length !== 1) return null;
  const layer = plot.layers[0]!;
  const active = measures.find((m) => m.key === layer.measure);
  if (!active) return null;

  const clocks = orderedClocks(payload, clockKey);
  const clockIndex = new Map(clocks.map((c, i) => [c, i]));
  const rawGroups = new Map<string, ChartCategory>();
  const latestByGroup = new Map<string, { clockPos: number; value: number }>();
  const seenCells = new Set<string>();
  const positions: { id: string; clockPos: number | undefined; value: number | null }[] = [];

  for (let r = 0; r < payload.rows.length; r++) {
    const row = payload.rows[r]!;
    const group = categoryOf(row, [dim], r);
    const id = group.key;
    if (!rawGroups.has(id)) rawGroups.set(id, group);
    const clk = row[clockKey]?.value;
    const clockPos = typeof clk === "string" ? clockIndex.get(clk) : undefined;
    if (clockPos !== undefined) {
      const cellKey = JSON.stringify([id, clockPos]);
      // Duplicate (group, clock) coordinate: reject instead of silently overwriting.
      if (seenCells.has(cellKey)) return null;
      seenCells.add(cellKey);
    }
    const value = numericOf(row[active.key]);
    if (clockPos !== undefined && value !== null) {
      const prev = latestByGroup.get(id);
      if (!prev || clockPos >= prev.clockPos) latestByGroup.set(id, { clockPos, value });
    }
    positions.push({ id, clockPos, value });
  }

  const activeKeys = selectTrendGroupKeys(
    payload.rows,
    { key: clockKey },
    dim,
    active.key,
    payload.meta.clock_points,
    selectedSeries,
  );
  const groups = activeKeys.flatMap((key) => {
    const group = rawGroups.get(key);
    return group ? [group] : [];
  });

  // A crowded trend is picked by structured group key so colliding labels (e.g. "未分类" vs null) stay distinct.
  const crowded = rawGroups.size > MAX_TREND_SERIES;
  let named: ChartCategory[] = [];
  if (crowded) {
    const unordered = [...rawGroups.values()];
    const allGroups = dim.ordered_values?.length
      ? unordered.toSorted(byDeclared(dim))
      : unordered.toSorted(
          (a, b) =>
            descending(latestByGroup.get(a.key)?.value, latestByGroup.get(b.key)?.value) ||
            byLabel(a, b),
        );
    named = allGroups.filter((g) => !g.suppressed);
  }
  const hasWordedUnclassified = [...rawGroups.values()].some(
    (g) => !g.suppressed && g.raw === UNGROUPED_LABEL,
  );
  const displayLabel = (g: ChartCategory) =>
    hasWordedUnclassified && !g.suppressed && g.raw === null ? `${g.label}（空值）` : g.label;
  const groupIndex = new Map(groups.map((g, i) => [g.key, i]));
  const rows = groups.map(() => clocks.map((): number | undefined => undefined));
  const populated = new Set<number>();
  positions.forEach(({ id, clockPos, value }, r) => {
    const g = groupIndex.get(id);
    if (g === undefined || clockPos === undefined) return;
    rows[g]![clockPos] = r;
    if (value !== null) populated.add(clockPos);
  });
  if (populated.size < 2 && !explicit && measures.length === 1 && !crowded) return null;

  return {
    plot,
    categoryColumn: clockKey,
    ...trendGap(populated.size),
    chart: {
      ...plotChart(
        payload,
        clocks.map(clockCategory),
        groups.map((group, i) => ({
          name: displayLabel(group),
          column: active,
          axis: 0,
          mark: layer.mark,
          rows: rows[i]!,
        })),
        true,
      ),
      ...(!dim.ordered_values?.length && { ranked: true }),
    },
    measureOptions: measures.length > 1 ? measures : [],
    activeMeasureKey: active.key,
    drawn: [active.key],
    together: false,
    ...(crowded && {
      allSeriesNames: named.map((g) => g.label),
      selectedSeriesNames: groups.map((g) => g.label),
      allSeriesOptions: named.map((g) => ({ key: g.key, label: displayLabel(g) })),
      selectedSeriesKeys: groups.map((g) => g.key),
    }),
  };
}

function compileCategoricalSeries(
  payload: CrystalBoxPayload,
  dims: OutputColumn[],
  measures: OutputColumn[],
  plot: Extract<ResolvedPlot, { kind: "series" }>,
  options: CompileCrystalChartOptions,
  explicit: boolean,
): CompiledCrystalChart | null {
  if (dims.length === 0 || plot.layers.length === 0) return null;
  const colByKey = new Map(measures.map((m) => [m.key, m]));
  const picked = plot.layers.map((layer) => ({
    layer,
    column: colByKey.get(layer.measure),
  }));
  if (picked.some((p) => !p.column)) return null;
  if (picked.length > 1 && payload.comparison?.comparable) return null;

  const arrived = payload.rows.map((row, r) => ({
    row: r,
    category: categoryOf(row, dims, r),
  }));
  if (new Set(arrived.map((e) => e.category.key)).size < arrived.length) return null;

  const single = picked.length === 1 ? picked[0]!.column! : undefined;
  const reading = (r: number, col: OutputColumn) => numericOf(payload.rows[r]![col.key]);
  const lookup = comparisonLookup(payload);
  const compared =
    single !== undefined &&
    !!payload.comparison?.comparable &&
    payload.rows.some((row) => lookup(row, single.key)?.diff != null);

  const entries = orderCategoryRowIndices(payload, dims, plot).map((r) => arrived[r]!);

  const truncated = !options.showAllCategories && entries.length > DEFAULT_TOP_CATEGORIES;
  const shown = truncated ? entries.slice(0, DEFAULT_TOP_CATEGORIES) : entries;
  const blank = shown.every((e) => picked.every(({ column }) => reading(e.row, column!) === null));
  if (blank && !explicit && measures.length === 1) return null;

  const together =
    !payload.comparison?.comparable &&
    plotsTogether(measures, false) &&
    entries.length <= MAX_GROUPED_BAR_CATEGORIES &&
    canDrawAll(payload);

  const chart = plotChart(
    payload,
    shown.map((e) => e.category),
    picked.map(({ layer, column }) => ({
      name: measureTitle(column!),
      column: column!,
      axis: layer.axis,
      mark: layer.mark,
      rows: shown.map((e) => e.row),
    })),
    false,
  );
  return {
    plot,
    chart,
    categoryColumn: dims.length === 1 ? dims[0]!.key : dims.map((d) => d.key).join(" / "),
    ...(blank && { undrawable: "no_readings" as const }),
    measureOptions: measures.length > 1 ? measures : [],
    ...(single && { activeMeasureKey: single.key }),
    drawn: picked.map(({ column }) => column!.key),
    together,
    ...(compared && { deltaOnly: false }),
    ...(entries.length > DEFAULT_TOP_CATEGORIES && {
      totalCategories: entries.length,
      shownCategories: shown.length,
    }),
  };
}

function compileRank(
  payload: CrystalBoxPayload,
  dims: OutputColumn[],
  measures: OutputColumn[],
  plot: Extract<ResolvedPlot, { kind: "rank" }>,
  options: CompileCrystalChartOptions,
  explicit: boolean,
): CompiledCrystalChart | null {
  if (dims.length === 0) return null;
  const active = measures.find((m) => m.key === plot.measure);
  if (!active) return null;

  const arrived = payload.rows.map((row, r) => ({
    row: r,
    category: categoryOf(row, dims, r),
  }));
  if (new Set(arrived.map((e) => e.category.key)).size < arrived.length) return null;

  const lookup = comparisonLookup(payload);
  const reading = (r: number) => numericOf(payload.rows[r]![active.key]);
  const diffs = payload.rows.map((row) =>
    payload.comparison?.comparable ? (lookup(row, active.key)?.diff ?? null) : null,
  );
  const compared = diffs.some((diff) => diff !== null);
  const isDelta = plot.value === "delta";
  const rankedByDelta = isDelta && !payload.view_spec.sort?.length;
  const entries = orderCategoryRowIndices(payload, dims, plot).map((r) => arrived[r]!);

  const truncated = !options.showAllCategories && entries.length > DEFAULT_TOP_CATEGORIES;
  const shown = truncated ? entries.slice(0, DEFAULT_TOP_CATEGORIES) : entries;
  const categories = shown.map((e) => e.category);
  const blank = isDelta
    ? shown.every((e) => diffs[e.row] === null)
    : shown.every((e) => reading(e.row) === null);
  if (blank && !explicit && measures.length === 1) return null;

  const base = plotChart(
    payload,
    categories,
    [
      {
        name: measureTitle(active),
        column: active,
        axis: 0,
        mark: "bar",
        rows: shown.map((e) => e.row),
      },
    ],
    false,
  );
  const lead = base.series[0]!;
  const complete = !truncated && payload.view_spec.limit === undefined;
  const overall = compared ? undefined : overallOf(payload, active, complete);
  const series: ChartSeries = isDelta
    ? {
        ...lead,
        name: `${lead.name} · 差值`,
        values: (lead.deltas ?? []).map((d) => d?.diff ?? null),
        deltaOnly: true,
      }
    : lead;
  const together =
    !payload.comparison?.comparable &&
    plotsTogether(measures, false) &&
    entries.length <= MAX_GROUPED_BAR_CATEGORIES &&
    canDrawAll(payload);

  return {
    plot,
    chart: {
      form: "bar",
      layout: "rank",
      categories,
      categoryTitle: dims.map((d) => d.title).join(" / "),
      series: [series],
      axes: [],
      ...(base.comparison && { comparison: base.comparison }),
      ...(overall && { total: overall }),
      records: {
        points: [isDelta ? categories.map(() => null) : base.records!.points[0]!],
        ...(isDelta && {
          locate: [
            shown.map((e) => (diffs[e.row] === null ? null : { row: e.row, column: active.key })),
          ],
        }),
      },
    },
    categoryColumn: dims.length === 1 ? dims[0]!.key : dims.map((d) => d.key).join(" / "),
    ...(blank && { undrawable: "no_readings" as const }),
    measureOptions: measures.length > 1 ? measures : [],
    activeMeasureKey: active.key,
    drawn: [active.key],
    together,
    ...(compared && { deltaOnly: isDelta }),
    ...(rankedByDelta && { rankedByDelta }),
    ...(entries.length > DEFAULT_TOP_CATEGORIES && {
      totalCategories: entries.length,
      shownCategories: shown.length,
    }),
  };
}

/** Resolves a default chart plot when `compileCrystalChart` is called without an explicit plot. */
function defaultChartPlot(
  payload: CrystalBoxPayload,
  measures: OutputColumn[],
  options: CompileCrystalChartOptions,
): ResolvedPlot | null {
  if (payload.rows.length < 2 || measures.length === 0) return null;
  const presOpts = {
    showAllCategories: options.showAllCategories,
    selectedSeries: options.selectedSeries,
  };
  const auto = resolvePresentation(payload, {}, presOpts);
  if (auto.verdict.status === "ok" && auto.verdict.mode === "chart" && auto.verdict.plot) {
    return auto.verdict.plot.kind === "matrix" ? null : auto.verdict.plot;
  }
  const allChart = resolvePresentation(payload, { default_view: "chart" }, presOpts);
  if (
    allChart.verdict.status === "ok" &&
    allChart.verdict.mode === "chart" &&
    allChart.verdict.plot
  ) {
    return allChart.verdict.plot.kind === "matrix" ? null : allChart.verdict.plot;
  }
  if (
    options.selectedSeries?.length &&
    allChart.verdict.status === "insufficient_data" &&
    allChart.verdict.reason !== "empty" &&
    allChart.verdict.plot
  ) {
    return allChart.verdict.plot.kind === "matrix" ? null : allChart.verdict.plot;
  }
  // Multi-measure fallback: pick primary_measure (or first measure with readings).
  const preferred =
    measures.find((m) => payload.rows.some((r) => numericOf(r[m.key]) !== null)) ?? measures[0]!;
  const single = resolvePresentation(
    payload,
    { default_view: "chart", measure: preferred.key },
    presOpts,
  );
  if (single.verdict.status === "ok" && single.verdict.mode === "chart" && single.verdict.plot) {
    return single.verdict.plot.kind === "matrix" ? null : single.verdict.plot;
  }
  return null;
}

/** Compiles a `CrystalBoxPayload` into a chart model for the given or resolved `ResolvedPlot`. */
export function compileCrystalChart(
  payload: CrystalBoxPayload,
  options: CompileCrystalChartOptions = {},
): CompiledCrystalChart | null {
  const measures = orderedMeasures(payload, payload.primary_measure);
  if (measures.length === 0) return null;

  const explicit = options.plot !== undefined;
  let resolved: ResolvedPlot | null = null;
  if (options.plot) {
    if (isResolvedPlot(options.plot)) {
      resolved = options.plot;
    } else {
      const checked = resolvePresentation(
        payload,
        { default_view: "chart", plot: options.plot },
        { showAllCategories: options.showAllCategories, selectedSeries: options.selectedSeries },
      );
      if (checked.verdict.status === "invalid") return null;
      resolved =
        (checked.verdict.status === "ok" || checked.verdict.status === "insufficient_data") &&
        checked.verdict.plot
          ? checked.verdict.plot
          : null;
    }
  } else {
    resolved = defaultChartPlot(payload, measures, options);
  }
  if (!resolved || resolved.kind === "matrix") return null;

  const clock = payload.columns.find((c) => c.role === "clock");
  const dims = semanticDimensions(payload.columns, payload.rows);
  const multiClock = isMultiClockStructure(payload);

  if (resolved.kind === "series") {
    if (multiClock && clock) {
      if (dims.length === 0) return compileTrend(payload, clock.key, measures, resolved, explicit);
      if (dims.length === 1)
        return compileGroupedTrend(
          payload,
          clock.key,
          dims[0]!,
          measures,
          resolved,
          options.selectedSeries,
          explicit,
        );
      return null;
    }
    return compileCategoricalSeries(payload, dims, measures, resolved, options, explicit);
  }
  if (multiClock) return null;
  return compileRank(payload, dims, measures, resolved, options, explicit);
}

/** Compiles a single-clock 2-dimension cross result into an interactive 2D pivot matrix. */
export function compileCrystalMatrix(
  payload: CrystalBoxPayload,
  measureKey?: string,
): CompiledCrystalMatrix | null {
  const dims = semanticDimensions(payload.columns, payload.rows);
  if (isMultiClockStructure(payload) || dims.length !== 2) return null;
  const measures = orderedMeasures(payload, payload.primary_measure);
  if (measures.length === 0) return null;

  const [rowDim, colDim] = dims as [OutputColumn, OutputColumn];
  const preferred = measureKey ?? payload.primary_measure;
  const activeMeasure = measures.find((m) => m.key === preferred) ?? measures[0]!;

  const rowGroups = new Map<string, ChartCategory>();
  const colGroups = new Map<string, ChartCategory>();
  const cells = new Map<string, { cell: KernelCell | undefined; rowIndex: number }>();
  const rowSums = new Map<string, number>();
  const address = (row: ChartCategory, col: ChartCategory) => JSON.stringify([row.key, col.key]);

  for (const [i, row] of payload.rows.entries()) {
    const rowGroup = categoryOf(row, [rowDim], i);
    const colGroup = categoryOf(row, [colDim], i);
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
  const additive = activeMeasure.quantity === "stock" || activeMeasure.quantity === "flow";
  const rows = payload.view_spec.sort?.length
    ? [...rowGroups.values()]
    : rowDim.ordered_values?.length
      ? [...rowGroups.values()].toSorted(byDeclared(rowDim))
      : additive
        ? [...rowGroups.values()].toSorted(
            (a, b) => descending(rowSums.get(a.key), rowSums.get(b.key)) || byLabel(a, b),
          )
        : [...rowGroups.values()].toSorted(byLabel);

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
