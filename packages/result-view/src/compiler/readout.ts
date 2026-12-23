import type { ChartMark, ChartModel, ChartRecordPoint } from "../components/ViewModels.ts";
import { formatMeasureDelta, formatMeasureValue, HIDDEN_LABEL, type Sign } from "./format.ts";
import { periodText } from "./period.ts";

export type ReadoutRow = {
  series?: number;
  color?: string;
  mark?: ChartMark;
  name: string;
  value: string;
  /** Set on a compared reading: the reference value, the difference and its direction. */
  compared?: { reference: string; diff: string; change: string | null; sign: Sign };
  suppressed?: boolean;
  point?: ChartRecordPoint;
};
export type ReadoutModel = { header: string; rows: ReadoutRow[] };

/**
 * The current series in the order the legend and the readout list them. Colors follow the series,
 * not this order, so a group keeps its color when it moves up or down the list.
 */
export function listedSeries({ series, ranked }: ChartModel): number[] {
  const current = series.flatMap((item, i) => (item.pair === undefined ? [i] : []));
  if (!ranked) return current;
  const latest = (i: number) => series[i]!.values.findLast((value) => value !== null) ?? -Infinity;
  return current.toSorted((a, b) => (latest(b) > latest(a) ? 1 : latest(b) < latest(a) ? -1 : 0));
}

export function readoutModel(model: ChartModel, index: number): ReadoutModel {
  const label = model.categories[index]?.label ?? "";
  const rows = listedSeries(model).map((i) => {
    const item = model.series[i]!;
    const delta = item.deltas?.[index];
    const suppressed = item.suppressed?.[index];
    const point = model.records?.points[i]?.[index];
    const text = delta && formatMeasureDelta(delta);
    return {
      series: i,
      color: item.color,
      mark: item.mark,
      name: item.name,
      value: suppressed ? HIDDEN_LABEL : formatMeasureValue(item.values[index], item),
      ...(suppressed && { suppressed }),
      ...(item.deltas && {
        compared: {
          reference: delta ? formatMeasureValue(delta.reference_value, item) : "—",
          diff: text?.diff ?? "—",
          change: text?.change ?? null,
          sign: text?.sign ?? 0,
        },
      }),
      ...(point && !suppressed && { point }),
    };
  });
  const header = model.temporal ? periodText(label) : label;
  return {
    header: model.censored?.includes(label) ? `${header} · 含未满期样本（已排除）` : header,
    rows,
  };
}
