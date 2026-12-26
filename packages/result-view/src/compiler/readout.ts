import {
  formatMeasureDelta,
  formatMeasureValue,
  HIDDEN_LABEL,
  type Sign,
  periodText,
} from "@pa/kernel/protocol";
import type { ChartMark, ChartModel, ChartRecordPoint } from "../components/ViewModels.ts";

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
  locate?: ChartRecordPoint;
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
  const shared = model.censored?.includes(label);
  const references = new Set(
    model.series.flatMap((s) =>
      s.pair !== undefined && s.censored?.includes(label) ? [s.pair] : [],
    ),
  );
  const rows = listedSeries(model).map((i) => {
    const item = model.series[i]!;
    const delta = item.deltas?.[index];
    const suppressed = item.suppressed?.[index];
    const point = model.records?.points[i]?.[index];
    const locate = model.records?.locate?.[i]?.[index];
    const text = delta && formatMeasureDelta(delta);
    const current = item.censored?.includes(label);
    const reference = references.has(i);
    const side = !item.deltas ? "" : reference ? (current ? "两侧" : "对照") : "当前";
    return {
      series: i,
      color: item.color,
      mark: item.mark,
      name:
        (current || reference) && !shared
          ? `${item.name}（${side}已排除未满观察期样本）`
          : item.name,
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
      ...(locate && !point && !suppressed && { locate }),
    };
  });
  const header = model.temporal ? periodText(label) : label;
  return {
    header: shared ? `${header} · 含未满观察期样本（已排除）` : header,
    rows,
  };
}
