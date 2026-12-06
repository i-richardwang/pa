import type { ChartModel, ChartRecordPoint, ViewChart } from "../components/ViewModels.ts";
import { formatSeriesValue, formatSignedDelta } from "./format.ts";

export type ReadoutRow = {
  series?: number;
  color?: string;
  name: string;
  value: string;
  secondary?: string;
  delta?: string;
  point?: ChartRecordPoint;
};

export type ReadoutModel = { header: string; rows: ReadoutRow[] };

function pointOf(model: ChartModel, unit: number, index: number) {
  const point = model.records?.points[unit]?.[index];
  return point ? { point } : {};
}

export function legendShares(model: ChartModel): (string | null)[] {
  return model.legend.map((item) => shareLabel(item.share?.values[0]));
}

function shareLabel(value: number | null | undefined): string | null {
  return value == null ? null : formatSeriesValue(value, "percent");
}

export function readoutModel(chart: ViewChart, activeIndex: number): ReadoutModel {
  const model = chart.model;
  const index = model.pointer === "item" ? 0 : activeIndex;

  const rows: ReadoutRow[] = model.legend.map((item, i) => {
    const value = item.values[index] ?? null;
    const comparison = item.comparison;
    const comparisonValue = comparison?.values[index] ?? null;
    const share = shareLabel(item.share?.values[index]);
    return {
      series: i,
      color: item.color,
      name: item.name,
      value: value === null ? "—" : formatSeriesValue(value, item.format, item.decimals),
      ...(share !== null && !item.share?.title ? { secondary: share } : {}),
      ...(comparison && comparisonValue !== null
        ? {
            delta: formatSignedDelta(comparisonValue, comparison.format, comparison.decimals),
          }
        : {}),
      ...pointOf(model, i, index),
    };
  });

  for (const item of model.legend) {
    const share = shareLabel(item.share?.values[index]);
    if (item.share?.title && share !== null) rows.push({ name: item.share.title, value: share });
  }
  return { header: model.categories[index] ?? "", rows };
}
