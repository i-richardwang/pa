import { z } from "zod";
import type { BusinessComparison } from "../business_comparison.ts";
import { canonical, IdentSchema, type OrderSpec, type ValueUnit } from "../schema_primitives.ts";
import {
  own,
  type ExecutionMeta,
  type KernelRow,
  type OutputColumn,
  type QuantityKind,
  type Scalar,
} from "../types.ts";

export const MAX_MULTI_MEASURES = 4;
export const MAX_VALUE_AXES = 2;
export const MAX_TREND_SERIES = 8;
export const DEFAULT_TREND_SERIES = 6;
export const DEFAULT_TOP_CATEGORIES = 15;
export const MAX_GROUPED_BAR_CATEGORIES = 12;
export const MAX_MATRIX_COLUMNS = 24;
export const KPI_GRID_ROWS = 12;

export const SeriesMarkSchema = z.enum(["bar", "line"]);
export type SeriesMark = z.infer<typeof SeriesMarkSchema>;

export const PlotLayerSchema = z.strictObject({
  measure: IdentSchema,
  mark: SeriesMarkSchema.optional(),
});
export type PlotLayer = z.infer<typeof PlotLayerSchema>;

export const PlotSpecSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("series"),
    layers: z
      .array(PlotLayerSchema)
      .min(1)
      .refine(
        (layers) => new Set(layers.map((l) => l.measure)).size === layers.length,
        "同一指标不能在同一图表中重复指定",
      ),
  }),
  z.strictObject({
    kind: z.literal("rank"),
    measure: IdentSchema,
    value: z.enum(["current", "delta"]).optional(),
  }),
  z.strictObject({
    kind: z.literal("matrix"),
    measure: IdentSchema,
  }),
]);
export type PlotSpec = z.infer<typeof PlotSpecSchema>;

export const DefaultViewSchema = z.enum(["auto", "chart", "table", "kpi"]);
export type DefaultView = z.infer<typeof DefaultViewSchema>;

/**
 * How a view asks to be shown; what it leaves out, the result decides. Display hints are advisory:
 * one this build does not know is dropped, never rejected.
 */
export const ViewPresentationSchema = z.object({
  default_view: DefaultViewSchema.optional(),
  plot: PlotSpecSchema.optional(),
});
export type ViewPresentation = z.infer<typeof ViewPresentationSchema>;

/** Strict request-side presentation schema: rejects unknown keys. */
export const PresentationInputSchema = z.strictObject({
  default_view: DefaultViewSchema.optional(),
  plot: PlotSpecSchema.optional(),
});
export type PresentationInput = z.infer<typeof PresentationInputSchema>;

export type PresentationMode = "table" | "kpi" | "chart";
export type ResolvedSeriesMark = "bar" | "line" | "point";

export interface ResolvedSeriesLayer {
  measure: string;
  mark: ResolvedSeriesMark;
  axis: 0 | 1;
}

export type ResolvedPlot =
  | { kind: "series"; layers: ResolvedSeriesLayer[] }
  | { kind: "rank"; measure: string; value: "current" | "delta" }
  | { kind: "matrix"; measure: string };

export type ChartForm = "rank" | "bar" | "line" | "combo" | "matrix";

export function chartFormOf(plot: ResolvedPlot): ChartForm {
  if (plot.kind === "rank") return "rank";
  if (plot.kind === "matrix") return "matrix";
  const marks = new Set(plot.layers.map((l) => l.mark));
  if (marks.size === 1) return marks.has("line") ? "line" : "bar";
  return "combo";
}

export interface PlottableMeasureInfo {
  key: string;
  title: string;
  quantity?: QuantityKind;
  value_unit?: ValueUnit;
}

export interface PresentationPayload {
  columns: readonly OutputColumn[];
  rows: readonly KernelRow[];
  meta: Pick<ExecutionMeta, "clock_points">;
  comparison?: {
    comparable: boolean;
    structurally_incompatible?: true;
    reference_run_id?: string;
    reference_row_count?: number;
    reference_only?: readonly KernelRow[];
    suppressed_delta_count?: number;
    unpaired_value_count?: number;
    unmatched_limited_count?: number;
    unmatched_current_count?: number;
    unmatched_reference_count?: number;
    ambiguous_key_count?: number;
    note?: string;
    measure_pairs: readonly {
      current: { key: string; title: string };
      reference: { key: string; title: string };
    }[];
    deltas?: readonly {
      measure_key: string;
      key_values?: Readonly<Record<string, Scalar>>;
      clock_label?: string;
      diff?: number;
    }[];
  };
  view_spec: {
    compare_to?: BusinessComparison;
    presentation?: ViewPresentation;
    limit?: number;
    sort?: readonly OrderSpec[];
  };
  primary_measure?: string;
}

export interface ResolvePresentationOptions {
  showAllCategories?: boolean;
  selectedSeries?: readonly string[];
}

/** What a view asks to open in; nothing where it leaves that to the result. */
export const openingView = ({ default_view = "auto", plot }: ViewPresentation = {}) =>
  default_view !== "auto" ? default_view : plot ? "chart" : undefined;

/** Measure column keys referenced by `presentation`, deduplicated in declared order. */
export function presentationMeasures(presentation?: ViewPresentation): string[] {
  if (!presentation?.plot) return [];
  const keys =
    presentation.plot.kind === "series"
      ? presentation.plot.layers.map((layer) => layer.measure)
      : [presentation.plot.measure];
  return [...new Set(keys)];
}

export function normalizePresentation(p?: ViewPresentation): ViewPresentation | undefined {
  if (!p) return undefined;
  const out: ViewPresentation = {};
  if (p.default_view && p.default_view !== "auto") out.default_view = p.default_view;
  if (p.plot) {
    if (p.plot.kind === "series") {
      out.plot = {
        kind: "series",
        layers: p.plot.layers.map((l) =>
          l.mark ? { measure: l.measure, mark: l.mark } : { measure: l.measure },
        ),
      };
    } else if (p.plot.kind === "rank") {
      out.plot =
        p.plot.value && p.plot.value !== "current"
          ? { kind: "rank", measure: p.plot.measure, value: p.plot.value }
          : { kind: "rank", measure: p.plot.measure };
    } else {
      out.plot = { kind: "matrix", measure: p.plot.measure };
    }
  }
  return Object.keys(out).length ? out : undefined;
}

export function samePresentation(a?: ViewPresentation, b?: ViewPresentation): boolean {
  return (
    canonical(normalizePresentation(a) ?? null) === canonical(normalizePresentation(b) ?? null)
  );
}

/** Converts a `ResolvedPlot` back to a persistable `PlotSpec` (`"point"` is auto-assigned, never serialized). */
export function plotSpecFromResolved(plot: ResolvedPlot, omitMarks = false): PlotSpec {
  if (plot.kind === "matrix") return { kind: "matrix", measure: plot.measure };
  if (plot.kind === "rank") {
    return plot.value === "delta"
      ? { kind: "rank", measure: plot.measure, value: "delta" }
      : { kind: "rank", measure: plot.measure };
  }
  return {
    kind: "series",
    layers: plot.layers.map((layer) =>
      omitMarks || layer.mark === "point"
        ? { measure: layer.measure }
        : { measure: layer.measure, mark: layer.mark },
    ),
  };
}

/** Human-readable summary of a declarative `PlotSpec` against column titles. */
export function summarizePlotSpec(
  columns: readonly Pick<OutputColumn, "key" | "title">[],
  plot: PlotSpec,
): string {
  const titleOf = (key: string) => columns.find((c) => c.key === key)?.title ?? key;
  if (plot.kind === "matrix") return `透视矩阵（${titleOf(plot.measure)}）`;
  if (plot.kind === "rank") {
    const name = titleOf(plot.measure);
    return plot.value === "delta" ? `排行条（${name} · 差值）` : `排行条（${name}）`;
  }
  const marks = new Set(plot.layers.map((l) => l.mark).filter(Boolean));
  const kind =
    marks.size === 1
      ? marks.has("line")
        ? "折线图"
        : "柱状图"
      : marks.has("bar") && marks.has("line")
        ? "柱线组合图"
        : "序列图";
  return `${kind}（${plot.layers.map((l) => titleOf(l.measure)).join("、")}）`;
}

export function quantitiesCompatible(a?: QuantityKind, b?: QuantityKind): boolean {
  if (a === b) return true;
  if (a && b) return false;
  const known = a ?? b;
  return known !== "rate" && known !== "duration" && known !== "ordinal";
}

export type AxisMeasure = Pick<OutputColumn, "quantity" | "value_unit">;

/**
 * A single tick formatter serves the whole axis. Within each unit and scale, an unknown quantity
 * can join the first compatible one, but must never connect two incompatible quantities.
 */
function measureUnits(measures: readonly AxisMeasure[]): string[] {
  const shared = new Map<string, QuantityKind>();
  const units = measures.map(({ value_unit: unit, quantity }) => {
    const key = canonical(unit ?? null);
    if (quantity && quantitiesCompatible(undefined, quantity) && !shared.has(key))
      shared.set(key, quantity);
    return key;
  });
  return units.map((key, i) => `${key}:${measures[i]!.quantity ?? shared.get(key)}`);
}

/** Axis of each measure, for at most two units: the first unit takes the primary axis. */
export function assignAxes(measures: readonly AxisMeasure[]): (0 | 1)[] {
  const units = measureUnits(measures);
  return units.map((unit) => (unit === units[0] ? 0 : 1));
}

/** Number of units that cannot share an axis; more than two cannot be drawn together. */
export function unitCount(measures: readonly AxisMeasure[]): number {
  return new Set(measureUnits(measures)).size;
}

/** Whether several measures are drawn together, or one at a time behind a measure picker. */
export function plotsTogether(measures: readonly AxisMeasure[], compared: boolean): boolean {
  return (
    !compared &&
    measures.length > 1 &&
    measures.length <= MAX_MULTI_MEASURES &&
    unitCount(measures) <= MAX_VALUE_AXES
  );
}

/** Whether appending `candidate` to `selected` stays within the multi-measure and axis limits. */
export function measureAxisCompatible(
  selected: readonly AxisMeasure[],
  candidate: AxisMeasure,
): boolean {
  const next = [...selected, candidate];
  return next.length <= MAX_MULTI_MEASURES && unitCount(next) <= MAX_VALUE_AXES;
}

/** Reason `candidate` cannot join `selected` on one chart, or `undefined` when allowed. */
export function measureSelectionIssue(
  singleMeasureOnly: boolean,
  selected: readonly AxisMeasure[],
  candidate: AxisMeasure,
): string | undefined {
  if (singleMeasureOnly && selected.length >= 1) {
    return "当前图表结构一次仅支持绘制 1 项指标";
  }
  if (selected.length >= MAX_MULTI_MEASURES) {
    return `最多同图 ${MAX_MULTI_MEASURES} 项指标`;
  }
  if (!measureAxisCompatible(selected, candidate)) {
    return "一张图最多两种量纲";
  }
  return undefined;
}

/** Canonical row key matching a current row against comparison deltas; `undefined` when any key or clock is missing or suppressed. */
export function comparisonRowKey(
  dimKeys: readonly string[],
  clockKey: string | undefined,
  row: KernelRow,
): string | undefined {
  const values: (Scalar | undefined)[] = [];
  for (const key of dimKeys) {
    const cell = own(row, key);
    if (!cell || cell.suppressed) return undefined;
    values.push(cell.value);
  }
  const point = clockKey ? own(row, clockKey) : undefined;
  if (clockKey && (!point || point.suppressed || point.value == null)) return undefined;
  values.push(point?.value);
  return JSON.stringify(values);
}

/** Canonical row key for a comparison delta entry, matching `comparisonRowKey`. */
export function comparisonDeltaKey(
  dimKeys: readonly string[],
  clockKey: string | undefined,
  keyValues: Readonly<Record<string, Scalar>>,
  clockLabel?: string,
): string {
  return JSON.stringify([
    ...dimKeys.map((key) => own(keyValues, key)),
    clockKey ? clockLabel : undefined,
  ]);
}

export function plottableMeasures(columns: readonly OutputColumn[]): OutputColumn[] {
  return columns.filter((c) => c.role === "measure" && c.scalar === "number");
}
