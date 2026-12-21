import type { ChartModel, ChartRecordPoint } from "../components/ViewModels.ts";
import { formatMeasureDelta, formatMeasureValue } from "./format.ts";

export type ReadoutRow = {
  series?: number;
  color?: string;
  name: string;
  value: string;
  /** Set on a compared reading: the reference value, the difference and its direction. */
  compared?: { reference: string; diff: string; change: string | null; sign: number };
  suppressed?: boolean;
  point?: ChartRecordPoint;
};
export type ReadoutModel = { header: string; rows: ReadoutRow[] };

export const HIDDEN_VALUE = "已隐藏";

export function readoutModel(model: ChartModel, index: number): ReadoutModel {
  const label = model.categories[index] ?? "";
  const rows = model.series.flatMap((item, i) => {
    if (item.pair !== undefined) return [];
    const delta = item.deltas?.[index];
    const suppressed = item.suppressed?.[index];
    const point = model.records?.points[i]?.[index];
    const text = delta && formatMeasureDelta(delta);
    return [
      {
        series: i,
        color: item.color,
        name: item.name,
        value: suppressed ? HIDDEN_VALUE : formatMeasureValue(item.values[index], item),
        ...(suppressed && { suppressed }),
        ...(item.deltas && {
          compared: {
            reference: delta ? formatMeasureValue(delta.reference_value, item) : "—",
            diff: text?.diff ?? "—",
            change: text?.change ?? null,
            sign: delta ? Math.sign(delta.diff) : 0,
          },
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
