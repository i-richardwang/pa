import {
  analyzeResult,
  columnDrilldown,
  compositeCategoryKey,
  createDeltaIndex,
  type CrystalBoxPayload,
  DEFAULT_TOP_CATEGORIES,
  type DeltaRowIndex,
  HIDDEN_LABEL,
  type KernelCell,
  type KernelRow,
  measureTitle,
  observationExclusions,
  orderedMeasureCandidates,
  type OutputColumn,
  type PlotSpec,
  type ProjectedPlot,
  projectPlot,
  QUANTITY_LABEL,
  type QueryComparisonDelta,
  type ResolvedPlot,
  resolveChartDefault,
  resolvePresentation,
  type ResultProfile,
  unitLabel,
  validatePlot,
} from "@pa/kernel/protocol";
import type {
  ChartAxis,
  ChartCategory,
  ChartMark,
  ChartModel,
  ChartRecordPoint,
  ChartSeries,
} from "../components/ViewModels.ts";
import { CHART_CHROME, CHART_SERIES } from "../design_tokens.ts";
import { comparisonNames } from "./comparison.ts";

export interface CompileCrystalChartOptions {
  /** Declarative `PlotSpec` to validate, project and compile; omitted resolves the chart default. */
  plot?: PlotSpec;
  /** For large categorical series/rankings (> 15 rows), show every row instead of Top 15. */
  showAllCategories?: boolean;
  /** For multi-clock trends with > 8 groups, explicit selected group names or keys (capped at 8). */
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

function chartFormFromSeries(series: readonly ChartSeries[]): ChartModel["form"] {
  const marks = new Set(series.map((s) => s.mark));
  if (marks.size <= 1) return marks.has("line") ? "line" : "bar";
  return "combo";
}

function plotChart(
  payload: CrystalBoxPayload,
  categories: ChartCategory[],
  drafts: Draft[],
  temporal: boolean,
  deltaIndex: DeltaRowIndex<QueryComparisonDelta>,
): ChartModel {
  const comparison =
    payload.comparison?.comparable || payload.comparison?.reference_rows
      ? payload.comparison
      : undefined;
  const lookup = deltaIndex.lookup;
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
    const referenceValues = draft.rows.map((row, j) => {
      const cell =
        row === undefined ? undefined : comparison?.reference_rows?.[row]?.[draft.column.key];
      return cell ? numericOf(cell) : (deltas[j]?.reference_value ?? null);
    });
    const compared = referenceValues.some((v) => v !== null);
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
        values: referenceValues,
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
    form: chartFormFromSeries(series),
    layout: "cartesian",
    ...(temporal && { temporal }),
    categories,
    series: all,
    axes: axesOf(drafts),
    ...(references.length > 0 && { comparison: names }),
    ...(latestIndex >= 0 && {
      latest: { index: latestIndex, label: categories[latestIndex]!.label },
    }),
    records: {
      locate: [...points, ...references.map(() => categories.map(() => null))],
      points: [
        ...points.map((track, i) =>
          columnDrilldown(payload, drafts[i]!.column.key) ? track : track.map(() => null),
        ),
        ...references.map(() => categories.map(() => null)),
      ],
    },
    ...(censored.length > 0 && { censored }),
  };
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

function projectionUndrawable(
  reason: ProjectedPlot["undrawable"],
): CompiledCrystalChart["undrawable"] {
  return reason === "no_readings" || reason === "one_clock" ? reason : undefined;
}

/**
 * Core pure chart compiler consuming a protocol-validated `ResolvedPlot` and its precomputed
 * `ProjectedPlot` directly without duplicating sorting, truncation, or group selection.
 */
export function compileResolvedChart(
  payload: CrystalBoxPayload,
  plot: Exclude<ResolvedPlot, { kind: "matrix" }>,
  projection: Exclude<ProjectedPlot, { kind: "matrix" }>,
  providedProfile?: ResultProfile,
  providedDeltaIndex?: DeltaRowIndex<QueryComparisonDelta>,
): CompiledCrystalChart | null {
  const profile = providedProfile ?? analyzeResult(payload);
  const deltaIndex = providedDeltaIndex ?? createDeltaIndex<QueryComparisonDelta>(payload);
  const measures = orderedMeasureCandidates(profile, payload.primary_measure);
  if (measures.length === 0) return null;
  const colByKey = new Map(measures.map((m) => [m.key, m]));
  const undrawable = projectionUndrawable(projection.undrawable);

  if (projection.kind === "trend") {
    if (plot.kind !== "series" || !profile.clockColumn) return null;
    const picked = plot.layers.map((layer) => ({ layer, column: colByKey.get(layer.measure) }));
    if (picked.length === 0 || picked.some((p) => !p.column)) return null;

    return {
      plot,
      categoryColumn: profile.clockColumn.key,
      ...(undrawable && { undrawable }),
      chart: plotChart(
        payload,
        projection.clocks.map(clockCategory),
        picked.map(({ layer, column }) => ({
          name: measureTitle(column!),
          column: column!,
          axis: layer.axis,
          mark: layer.mark,
          rows: projection.rowByClock,
        })),
        true,
        deltaIndex,
      ),
      measureOptions: measures.length > 1 ? measures : [],
      ...(picked.length === 1 && { activeMeasureKey: picked[0]!.column!.key }),
      drawn: picked.map(({ column }) => column!.key),
    };
  }

  if (projection.kind === "grouped_trend") {
    if (plot.kind !== "series" || plot.layers.length !== 1 || !profile.clockColumn) return null;
    const dim = profile.dimensions[0];
    const layer = plot.layers[0]!;
    const active = colByKey.get(layer.measure);
    if (!dim || !active) return null;

    return {
      plot,
      categoryColumn: profile.clockColumn.key,
      ...(undrawable && { undrawable }),
      chart: {
        ...plotChart(
          payload,
          projection.clocks.map(clockCategory),
          projection.groups.map((group, i) => ({
            name: group.label,
            column: active,
            axis: 0,
            mark: layer.mark,
            rows: projection.rowsByGroup[i]!,
          })),
          true,
          deltaIndex,
        ),
        ...(!dim.ordered_values?.length && { ranked: true }),
      },
      measureOptions: measures.length > 1 ? measures : [],
      activeMeasureKey: active.key,
      drawn: [active.key],
      ...(projection.crowded && {
        allSeriesNames: projection.allSeriesOptions.map((o) => o.label),
        selectedSeriesNames: projection.groups.map((g) => g.label),
        allSeriesOptions: projection.allSeriesOptions,
        selectedSeriesKeys: projection.selectedSeriesKeys,
      }),
    };
  }

  // Categorical projection (`series` or `rank`)
  const dims = profile.dimensions;
  if (dims.length === 0) return null;
  const visible = projection.visibleIndices;
  const categories = visible.map((r) => categoryOf(payload.rows[r]!, dims, r));
  const categoryColumn = dims.length === 1 ? dims[0]!.key : dims.map((d) => d.key).join(" / ");
  const windowMeta =
    projection.totalCategories > DEFAULT_TOP_CATEGORIES
      ? { totalCategories: projection.totalCategories, shownCategories: projection.shownCategories }
      : {};

  if (plot.kind === "series") {
    const picked = plot.layers.map((layer) => ({ layer, column: colByKey.get(layer.measure) }));
    if (picked.length === 0 || picked.some((p) => !p.column)) return null;
    const single = picked.length === 1 ? picked[0]!.column! : undefined;

    return {
      plot,
      chart: plotChart(
        payload,
        categories,
        picked.map(({ layer, column }) => ({
          name: measureTitle(column!),
          column: column!,
          axis: layer.axis,
          mark: layer.mark,
          rows: visible,
        })),
        false,
        deltaIndex,
      ),
      categoryColumn,
      ...(undrawable && { undrawable }),
      measureOptions: measures.length > 1 ? measures : [],
      ...(single && { activeMeasureKey: single.key }),
      drawn: picked.map(({ column }) => column!.key),
      ...windowMeta,
    };
  }

  const active = colByKey.get(plot.measure);
  if (!active) return null;
  const compared = profile.compared && deltaIndex.hasReading(active.key);
  const isDelta = plot.value === "delta";

  const base = plotChart(
    payload,
    categories,
    [
      {
        name: measureTitle(active),
        column: active,
        axis: 0,
        mark: "bar",
        rows: visible,
      },
    ],
    false,
    deltaIndex,
  );
  const lead = base.series[0]!;
  const complete = !projection.truncated && payload.view_spec.limit === undefined;
  const overall = compared ? undefined : overallOf(payload, active, complete);
  const series: ChartSeries = isDelta
    ? {
        ...lead,
        name: `${lead.name} · 差值`,
        values: (lead.deltas ?? []).map((d) => d?.diff ?? null),
        deltaOnly: true,
      }
    : lead;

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
        ...(!isDelta
          ? { locate: [base.records!.locate![0]!] }
          : {
              locate: [
                visible.map((r, idx) =>
                  lead.deltas?.[idx]?.diff == null ? null : { row: r, column: active.key },
                ),
              ],
            }),
      },
    },
    categoryColumn,
    ...(undrawable && { undrawable }),
    measureOptions: measures.length > 1 ? measures : [],
    activeMeasureKey: active.key,
    drawn: [active.key],
    ...(projection.rankedByDelta && { rankedByDelta: true }),
    ...windowMeta,
  };
}

/**
 * Core pure matrix compiler consuming a protocol-validated matrix plot and projection.
 */
export function compileResolvedMatrix(
  payload: CrystalBoxPayload,
  plot: Extract<ResolvedPlot, { kind: "matrix" }>,
  projection: Extract<ProjectedPlot, { kind: "matrix" }>,
  providedProfile?: ResultProfile,
): CompiledCrystalMatrix | null {
  const profile = providedProfile ?? analyzeResult(payload);
  const measures = orderedMeasureCandidates(profile, payload.primary_measure);
  const activeMeasure = measures.find((m) => m.key === plot.measure);
  if (!activeMeasure) return null;

  const { rowDim, colDim } = projection;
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

/**
 * Convenience wrapper validating and projecting through `@pa/kernel/protocol` before compiling.
 * Never bypasses protocol validation.
 */
export function compileCrystalChart(
  payload: CrystalBoxPayload,
  options: CompileCrystalChartOptions = {},
): CompiledCrystalChart | null {
  const presOpts = {
    showAllCategories: options.showAllCategories,
    selectedSeries: options.selectedSeries,
  };
  if (options.plot) {
    const { verdict } = resolvePresentation(
      payload,
      { default_view: "chart", plot: options.plot },
      presOpts,
    );
    if (verdict.status === "ok" && verdict.mode === "chart") {
      if (verdict.plot.kind === "matrix" || verdict.projection.kind === "matrix") return null;
      return compileResolvedChart(payload, verdict.plot, verdict.projection);
    }
    if (
      verdict.status === "insufficient_data" &&
      verdict.reason !== "empty" &&
      verdict.plot &&
      verdict.projection &&
      verdict.plot.kind !== "matrix" &&
      verdict.projection.kind !== "matrix"
    ) {
      return compileResolvedChart(payload, verdict.plot, verdict.projection);
    }
    return null;
  }

  if (payload.rows.length < 2) return null;
  const { verdict } = resolveChartDefault(payload, presOpts);
  if (verdict.status === "ok" && verdict.mode === "chart") {
    if (verdict.plot.kind === "matrix" || verdict.projection.kind === "matrix") return null;
    return compileResolvedChart(payload, verdict.plot, verdict.projection);
  }
  if (
    verdict.status === "insufficient_data" &&
    verdict.reason !== "empty" &&
    verdict.plot &&
    verdict.projection &&
    verdict.plot.kind !== "matrix" &&
    verdict.projection.kind !== "matrix" &&
    ((options.selectedSeries?.length &&
      verdict.projection.kind === "grouped_trend" &&
      verdict.projection.crowded) ||
      (verdict.projection.kind === "categorical" && verdict.projection.hiddenReadings))
  ) {
    return compileResolvedChart(payload, verdict.plot, verdict.projection);
  }
  return null;
}

/** Compiles a single-clock 2-dimension cross result into an interactive 2D pivot matrix. */
export function compileCrystalMatrix(
  payload: CrystalBoxPayload,
  measureKey?: string,
): CompiledCrystalMatrix | null {
  const profile = analyzeResult(payload);
  if (!profile.supportsMatrix || profile.rowCount === 0) return null;
  const measures = orderedMeasureCandidates(profile, payload.primary_measure);
  if (measures.length === 0) return null;
  const preferred = measureKey ?? payload.primary_measure;
  const active = measures.find((m) => m.key === preferred) ?? measures[0]!;
  const validated = validatePlot(profile, { kind: "matrix", measure: active.key });
  if (!validated.ok || validated.plot.kind !== "matrix") return null;
  const projection = projectPlot(profile, payload, validated.plot);
  if (projection.kind !== "matrix") return null;
  return compileResolvedMatrix(payload, validated.plot, projection, profile);
}
