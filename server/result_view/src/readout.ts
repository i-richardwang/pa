import type { ChartModel, ViewChart } from "../../src/presentation_core/chart_config.js";
import { formatSeriesValue, formatSignedDelta } from "../../src/presentation_core/view_format.js";

export type ReadoutRow = {
  series?: number;
  color?: string;
  name: string;
  value: string;
  secondary?: string;
  delta?: string;
  point?: { row: number; column: string };
};

export type ReadoutModel = { header: string; rows: ReadoutRow[] };

function pointOf(model: ChartModel, unit: number, index: number) {
  const point = model.records?.points[unit]?.[index];
  return point ? { point } : {};
}

export function legendShares(model: ChartModel): (string | null)[] {
  return model.legend.map((item) =>
    item.share == null ? null : formatSeriesValue(item.share, "percent"),
  );
}

function sliceModel(model: ChartModel): ReadoutModel {
  const shares = legendShares(model);
  return {
    header: model.categories[0] ?? "",
    rows: model.legend.map((item, i) => {
      const value = item.values[0] ?? null;
      return {
        series: i,
        color: item.color,
        name: item.name,
        value: value === null ? "—" : formatSeriesValue(value, item.format, item.decimals),
        ...(shares[i] === null ? {} : { secondary: shares[i] as string }),
        ...pointOf(model, i, 0),
      };
    }),
  };
}

export function readoutModel(chart: ViewChart, index: number): ReadoutModel {
  const model = chart.model;
  if (model.pointer === "item") return sliceModel(model);

  const rows: ReadoutRow[] = model.legend.map((item, i) => {
    const value = item.values[index] ?? null;
    const comparison = item.comparison;
    const comparisonValue = comparison?.values[index] ?? null;
    return {
      series: i,
      color: item.color,
      name: item.name,
      value: value === null ? "—" : formatSeriesValue(value, item.format, item.decimals),
      ...(comparison && comparisonValue !== null
        ? {
            delta: formatSignedDelta(comparisonValue, comparison.format, comparison.decimals),
          }
        : {}),
      ...pointOf(model, i, index),
    };
  });

  const share = model.share?.values[index];
  if (model.share && share != null) {
    rows.push({ name: model.share.title, value: formatSeriesValue(share, "percent") });
  }
  return { header: model.categories[index] ?? "", rows };
}
