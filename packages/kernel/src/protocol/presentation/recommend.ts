import { own, type OutputColumn } from "../types.ts";
import { everyMeasureHasReading, type ResultProfile } from "./profile.ts";
import {
  assignAxes,
  MAX_GROUPED_BAR_CATEGORIES,
  MAX_MULTI_MEASURES,
  MAX_VALUE_AXES,
  plotsTogether,
  unitCount,
  type PlotSpec,
  type PresentationPayload,
  type ResolvedPlot,
  type ResolvedSeriesMark,
  type SeriesMark,
} from "./spec.ts";

export type OpeningRecommendation =
  | { kind: "empty" }
  | { kind: "kpi" }
  | { kind: "table" }
  | { kind: "chart"; plot: PlotSpec };

/** Default series mark given axis order, comparison mode, measure quantity kind and assigned axis. */
export function defaultSeriesMark(
  profile: Pick<ResultProfile, "isMultiClock" | "axisOrder" | "compared">,
  col: Pick<OutputColumn, "quantity">,
  axis: 0 | 1,
): ResolvedSeriesMark {
  if (profile.isMultiClock) {
    return col.quantity === "flow" ? "bar" : "line";
  }
  if (profile.compared) {
    return "bar";
  }
  if (profile.axisOrder === "date") {
    return col.quantity === "flow" ? "bar" : "line";
  }
  return axis === 0 ? "bar" : "point";
}

export function buildSeriesPlot(
  profile: Pick<ResultProfile, "isMultiClock" | "axisOrder" | "compared">,
  layers: readonly { measure: string; mark?: SeriesMark }[],
  cols: readonly OutputColumn[],
): Extract<ResolvedPlot, { kind: "series" }> {
  const axes = assignAxes(cols);
  return {
    kind: "series",
    layers: layers.map((layer, i) => ({
      measure: layer.measure,
      mark: layer.mark ?? defaultSeriesMark(profile, cols[i]!, axes[i]!),
      axis: axes[i]!,
    })),
  };
}

/**
 * Single source of truth for recommending a `PlotSpec` for a chosen set of measure keys.
 * Shared across automatic opening, switching from table to chart, and column-header plotting.
 */
export function recommendPlotForMeasures(
  profile: ResultProfile,
  measureKeys: readonly string[],
): PlotSpec | undefined {
  if (measureKeys.length === 0) return undefined;
  if (new Set(measureKeys).size !== measureKeys.length) return undefined;

  const cols: OutputColumn[] = [];
  for (const key of measureKeys) {
    const col = own(profile.colByKey, key);
    if (col?.role !== "measure" || col.scalar !== "number") return undefined;
    cols.push(col);
  }

  if (measureKeys.length > 1) {
    if (
      !profile.supportsSeries ||
      profile.singleMeasureOnly ||
      cols.length > MAX_MULTI_MEASURES ||
      unitCount(cols) > MAX_VALUE_AXES
    ) {
      return undefined;
    }
    return {
      kind: "series",
      layers: measureKeys.map((measure) => ({ measure })),
    };
  }

  const measure = measureKeys[0]!;
  if (profile.isMultiClock) {
    return profile.supportsSeries ? { kind: "series", layers: [{ measure }] } : undefined;
  }
  if (profile.supportsMatrix) {
    return { kind: "matrix", measure };
  }
  if (!profile.supportsRank && !profile.supportsSeries) {
    return undefined;
  }
  if (profile.deltaCapable && profile.deltaPairedKeys.has(measure)) {
    if (profile.compared && profile.rowCount > MAX_GROUPED_BAR_CATEGORIES) {
      return { kind: "rank", measure, value: "delta" };
    }
    if (profile.rowCount <= MAX_GROUPED_BAR_CATEGORIES) {
      return { kind: "series", layers: [{ measure }] };
    }
  }
  if (profile.axisOrder === "date" || profile.axisOrder === "ordered") {
    return { kind: "series", layers: [{ measure }] };
  }
  return { kind: "rank", measure };
}

/**
 * Automatic opening recommendation when no explicit presentation is declared.
 * Preserves the complete-by-default principle: only opens a chart when every measure fits cleanly
 * without silently hiding columns.
 */
export function recommendOpening(
  profile: ResultProfile,
  payload: PresentationPayload,
): OpeningRecommendation {
  if (profile.rowCount === 0)
    return payload.comparison?.reference_only?.length ? { kind: "table" } : { kind: "empty" };
  if (profile.allMeasures.length === 0) return { kind: "table" };
  if (profile.isPureKpi) return { kind: "kpi" };
  if (payload.view_spec.compare_to && !profile.isMultiClock && profile.dimensions.length)
    return { kind: "table" };
  if (
    profile.rowCount === 1 ||
    profile.numericMeasures.length === 0 ||
    profile.numericMeasures.length !== profile.allMeasures.length
  ) {
    return { kind: "table" };
  }

  if (profile.isMultiClock && profile.uniqueTrend && profile.clockColumn) {
    if (profile.dimensions.length === 0) {
      const keys = profile.numericMeasures.map((m) => m.key);
      const canDrawAll =
        profile.numericMeasures.length === 1 ||
        (plotsTogether(profile.numericMeasures, profile.deltaCapable) &&
          unitCount(profile.numericMeasures) === 1 &&
          everyMeasureHasReading(payload.rows, keys));
      if (canDrawAll) {
        const plot = recommendPlotForMeasures(profile, keys);
        if (plot) return { kind: "chart", plot };
      }
      return { kind: "table" };
    }
    if (profile.dimensions.length === 1 && profile.numericMeasures.length === 1) {
      const plot = recommendPlotForMeasures(profile, [profile.numericMeasures[0]!.key]);
      if (plot) return { kind: "chart", plot };
    }
    return { kind: "table" };
  }

  if (
    !profile.isMultiClock &&
    profile.dimensions.length === 1 &&
    profile.uniqueCategories &&
    profile.numericMeasures.length === 1
  ) {
    const plot = recommendPlotForMeasures(profile, [profile.numericMeasures[0]!.key]);
    if (plot) return { kind: "chart", plot };
  }

  if (profile.supportsMatrix && profile.numericMeasures.length === 1) {
    const plot = recommendPlotForMeasures(profile, [profile.numericMeasures[0]!.key]);
    if (plot) return { kind: "chart", plot };
  }

  return { kind: "table" };
}

/** Numeric measures ordered with `primaryMeasure` first when present. */
export function orderedMeasureCandidates(
  profile: ResultProfile,
  primaryMeasure?: string,
): OutputColumn[] {
  if (!primaryMeasure) return [...profile.numericMeasures];
  const primary = profile.numericMeasures.find((m) => m.key === primaryMeasure);
  if (!primary) return [...profile.numericMeasures];
  return [primary, ...profile.numericMeasures.filter((m) => m.key !== primaryMeasure)];
}
