import { ChevronRight, LockKeyhole } from "lucide-react";
import { RANK_ROW, themedColor } from "../chart_config.ts";
import { formatMeasureValue, formatMeasureDelta } from "../compiler/format.ts";
import type { ChartRecordPoint, ViewChart } from "./ViewModels.ts";
import { SUPPRESSED_TITLE } from "./ValueCell.tsx";

export function RankRows({
  chart,
  dark,
  maxHeight,
  onPointClick,
  canOpenPoint,
  onLabelClick,
  labelClickTitle,
}: {
  chart: ViewChart;
  dark: boolean;
  maxHeight: number | string;
  onPointClick?: (point: ChartRecordPoint) => void;
  canOpenPoint?: (point: ChartRecordPoint) => boolean;
  onLabelClick?: (label: string) => void;
  labelClickTitle?: string;
}) {
  const { categories, legend, total, categoryTitle, records } = chart.model;
  const lead = legend[0]!;
  const benchmark =
    lead.quantity === "rate" || lead.quantity === "duration" ? total?.value : undefined;
  const diverging =
    lead.deltaOnly || lead.values.some((v) => v !== null && v < 0) || (benchmark ?? 0) < 0;
  const extent =
    lead.values.reduce<number>(
      (max, v) => Math.max(max, Math.abs(v ?? 0)),
      Math.abs(benchmark ?? 0),
    ) || 1;
  const origin = diverging ? 50 : 0;
  const scale = (v: number) => (v / extent) * (100 - origin);
  const color = themedColor(lead.color, dark);
  return (
    <div className="overflow-y-auto" style={{ maxHeight }}>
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
          {categories.map((label, i) => {
            const point = records?.points[0]?.[i];
            const open =
              point && onPointClick && (canOpenPoint?.(point) ?? true)
                ? () => onPointClick(point)
                : undefined;
            const v = lead.values[i] ?? 0;
            const delta = lead.deltas?.[i];
            const value = delta
              ? formatMeasureDelta(delta).diff
              : formatMeasureValue(lead.values[i], lead);
            return (
              <tr
                key={label}
                className={`border-trans-10 border-t hover:bg-trans-2 ${open ? "cursor-pointer" : ""}`}
                onClick={open}
              >
                <td className="w-1 py-2.5 pr-3">
                  {onLabelClick && label !== "已隐藏" ? (
                    <button
                      type="button"
                      className="group flex cursor-pointer items-center text-left hover:text-interactive-strong pa-focus"
                      title={labelClickTitle ? `${labelClickTitle}：${label}` : label}
                      onClick={(e) => {
                        e.stopPropagation();
                        onLabelClick(label);
                      }}
                    >
                      <span className="max-w-[min(25vw,9rem)] truncate">{label}</span>
                      <ChevronRight className="size-3 opacity-0 group-hover:opacity-100" />
                    </button>
                  ) : (
                    <div className="max-w-[min(25vw,10rem)] truncate" title={label}>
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
                  {v !== 0 && (
                    <div
                      aria-hidden="true"
                      data-bar={v < 0 ? "negative" : "positive"}
                      className="absolute top-1/2 -translate-y-1/2"
                      style={{
                        background: v < 0 ? "var(--chart-negative)" : color,
                        borderRadius: RANK_ROW.radius,
                        height: RANK_ROW.bar,
                        left: `${origin + Math.min(0, scale(v))}%`,
                        width: `${Math.abs(scale(v))}%`,
                      }}
                    />
                  )}
                  {benchmark !== undefined && (
                    <span
                      title="整体基准"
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
                      已隐藏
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
            <tr className="border-trans-15 border-t font-book">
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
    </div>
  );
}
