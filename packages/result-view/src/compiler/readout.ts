import type { ChartRecordPoint, ViewChart } from "../components/ViewModels.ts";
import { formatMeasureValue, formatMeasureDelta } from "./format.ts";

export type ReadoutRow = {
  series?: number;
  color?: string;
  name: string;
  value: string;
  prior?: string;
  delta?: string;
  suppressed?: boolean;
  point?: ChartRecordPoint;
};
export type ReadoutModel = { header: string; rows: ReadoutRow[] };

export function readoutModel({ model }: ViewChart, index: number): ReadoutModel {
  const label = model.categories[index] ?? "";
  const rows = model.legend.flatMap((item, i) => {
    if (item.baseline) return [];
    const delta = item.deltas?.[index];
    const suppressed = item.suppressed?.[index];
    const point = model.records?.points[i]?.[index];
    return [
      {
        series: i,
        color: item.color,
        name: item.name,
        value: suppressed ? "已隐藏" : formatMeasureValue(item.values[index], item),
        ...(suppressed && { suppressed }),
        ...(item.deltas && {
          prior: delta ? formatMeasureValue(delta.reference_value, item) : "—",
          delta: delta ? formatMeasureDelta(delta).diff : "—",
        }),
        ...(point && !suppressed && { point }),
      },
    ];
  });
  return {
    header: model.censored?.includes(label) ? `${label} · 含未满期样本（已排除）` : label,
    rows,
  };
}
