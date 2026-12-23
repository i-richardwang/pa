import type { ChartCategory, ChartModel, ChartSeries } from "../src/components/ViewModels.ts";
import { CHART_SERIES } from "../src/design_tokens.ts";

/** The first two colours of the series palette, as the chart model carries them. */
export const [INK, SECOND_INK] = CHART_SERIES.map((pair) => pair.light) as [string, string];

export function series(
  name: string,
  values: (number | null)[],
  extra: Partial<ChartSeries> = {},
): ChartSeries {
  return { name, color: INK, values, axis: 0, mark: "line", ...extra };
}

/** Categories that each stand for the value they show. */
export const labelled = (...labels: string[]): ChartCategory[] =>
  labels.map((label) => ({ key: label, label, raw: label }));

/** A cartesian chart over clock points: one per value, and one axis per axis index in use. */
export function cartesian(items: ChartSeries[], extra: Partial<ChartModel> = {}): ChartModel {
  const dual = items.some((item) => item.axis === 1);
  return {
    form: items.every((item) => item.mark === "bar") ? "bar" : "line",
    layout: "cartesian",
    temporal: true,
    categories: labelled(
      ...(items[0]?.values ?? []).map((_, i) => `2026-${String(i + 1).padStart(2, "0")}`),
    ),
    series: items,
    axes: (dual ? [0, 1] : [0]).map((axis) => ({
      title: items.find((item) => item.axis === axis)?.name ?? "数值",
    })),
    ...extra,
  };
}
