import { ChevronRight, LockKeyhole } from "lucide-react";
import type { CardHighlightCell } from "../card_host.ts";
import { RANK_ROW, themedColor } from "../chart_config.ts";
import { formatMeasureDelta, formatMeasureValue, HIDDEN_LABEL } from "../compiler/format.ts";
import { drillUnit } from "../view_edit.ts";
import { REVEALED, useRevealedCell } from "./revealed_cell.ts";
import { SUPPRESSED_TITLE } from "./ValueCell.tsx";
import type { ChartModel, ChartRecordPoint } from "./ViewModels.ts";

export function RankRows({
  chart,
  dark,
  onPointClick,
  onLabelClick,
  labelClickTitle,
  highlightedCell,
}: {
  chart: ChartModel;
  dark: boolean;
  onPointClick?: (point: ChartRecordPoint) => void;
  onLabelClick?: (value: string) => void;
  labelClickTitle?: string;
  highlightedCell?: CardHighlightCell;
}) {
  const revealed = useRevealedCell<HTMLTableRowElement>(highlightedCell);
  const { categories, series, total, categoryTitle, records } = chart;
  const lead = series[0]!;
  // The rows show one measure, and a figure of another one is not among them.
  const measure = records?.points[0]?.find((point) => point !== null)?.column;
  const cited = highlightedCell?.col_key === measure ? highlightedCell : undefined;
  const totalLit = cited !== undefined && cited.row_index === undefined;
  const benchmark = total?.kind === "benchmark" ? total.value : undefined;
  const diverging =
    lead.deltaOnly || lead.values.some((v) => v !== null && v < 0) || (benchmark ?? 0) < 0;
  const extent =
    lead.values.reduce<number>(
      (max, v) => Math.max(max, Math.abs(v ?? 0)),
      Math.abs(benchmark ?? 0),
    ) || 1;
  const origin = diverging ? 50 : 0;
  const scale = (v: number) => (v / extent) * (100 - origin);
  // A difference is read by its sign, so it takes the semantic pair instead of the series color.
  const color = lead.deltaOnly ? "var(--chart-positive)" : themedColor(lead.color, dark);
  return (
    <table className="w-full table-auto text-xs tabular-nums">
      <thead className="sticky top-0 z-10 bg-surface-primary text-secondary">
        <tr>
          <th className="pb-2 text-left font-normal">{categoryTitle}</th>
          <th className="relative font-normal">
            {diverging && <span className="absolute top-0 left-1/2 -translate-x-1/2">0</span>}
          </th>
          <th className="pb-2 pl-3 text-right font-normal whitespace-nowrap">{lead.name}</th>
        </tr>
      </thead>
      <tbody>
        {categories.map((category, i) => {
          const { label } = category;
          const unit = onLabelClick && drillUnit(category);
          const point = records?.points[0]?.[i];
          const open = point && onPointClick ? () => onPointClick(point) : undefined;
          const v = lead.values[i] ?? 0;
          const delta = lead.deltas?.[i];
          const change = delta && formatMeasureDelta(delta);
          const value = change ? change.diff : formatMeasureValue(lead.values[i], lead);
          const sign = lead.deltaOnly && change ? change.sign : Math.sign(v);
          const lit = !!point && point.row === cited?.row_index;
          return (
            <tr
              key={category.key}
              ref={lit ? revealed : undefined}
              data-highlighted-cell={lit || undefined}
              className={`border-trans-10 border-t ${lit ? `${REVEALED} bg-blue-weaker` : "hover:bg-trans-2"} ${open ? "cursor-pointer" : ""}`}
              onClick={open}
            >
              <td className="w-1 py-2.5 pr-3">
                {unit ? (
                  <button
                    type="button"
                    className="group flex cursor-pointer items-center text-left hover:text-interactive-strong pa-focus"
                    title={labelClickTitle ? `${labelClickTitle}：${label}` : label}
                    onClick={(e) => {
                      e.stopPropagation();
                      onLabelClick?.(unit);
                    }}
                  >
                    <span className="max-w-[min(25vw,9rem)] truncate">{label}</span>
                    <ChevronRight className="size-3 opacity-0 group-hover:opacity-100" />
                  </button>
                ) : (
                  <div
                    className="max-w-[min(25vw,10rem)] truncate"
                    title={category.suppressed ? SUPPRESSED_TITLE : label}
                  >
                    {label}
                  </div>
                )}
              </td>
              <td className="relative w-full min-w-16">
                {diverging && (
                  <span
                    data-axis="zero"
                    className="absolute inset-y-0 left-1/2 z-1 border-gray-weak border-l"
                  />
                )}
                {sign !== 0 && (
                  <div
                    aria-hidden="true"
                    data-bar={sign < 0 ? "negative" : "positive"}
                    className="absolute top-1/2 -translate-y-1/2"
                    style={{
                      background: sign < 0 ? "var(--chart-negative)" : color,
                      borderRadius: RANK_ROW.radius,
                      height: RANK_ROW.bar,
                      left: `${origin + Math.min(0, scale(v))}%`,
                      width: `${Math.abs(scale(v))}%`,
                    }}
                  />
                )}
                {benchmark !== undefined && (
                  <span
                    title={total?.label}
                    data-benchmark="true"
                    className="absolute inset-y-0 z-2 border-chart-benchmark border-l border-dashed"
                    style={{ left: `${origin + scale(benchmark)}%` }}
                  />
                )}
              </td>
              <td className="w-1 whitespace-nowrap pl-3 text-right">
                {lead.suppressed?.[i] ? (
                  <span
                    data-suppressed="true"
                    title={SUPPRESSED_TITLE}
                    className="inline-flex items-center gap-1 text-secondary"
                  >
                    <LockKeyhole className="size-3" />
                    {HIDDEN_LABEL}
                  </span>
                ) : open ? (
                  <button
                    type="button"
                    className="cursor-pointer pa-focus"
                    aria-label={`查看明细：${label} ${value}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      open();
                    }}
                  >
                    {value}
                  </button>
                ) : (
                  value
                )}
              </td>
            </tr>
          );
        })}
        {total && (
          <tr
            ref={totalLit ? revealed : undefined}
            data-highlighted-cell={totalLit || undefined}
            className={`border-trans-15 border-t font-book ${totalLit ? `${REVEALED} bg-blue-weaker` : ""}`}
          >
            <td colSpan={2} className="py-2">
              {benchmark !== undefined && (
                <span className="mr-2 inline-block w-4 border-chart-benchmark border-t border-dashed align-middle" />
              )}
              {total.label}
            </td>
            <td className="text-right">{formatMeasureValue(total.value, lead)}</td>
          </tr>
        )}
      </tbody>
    </table>
  );
}
