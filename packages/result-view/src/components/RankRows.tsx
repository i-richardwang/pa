import { ChevronRight } from "lucide-react";
import { RANK_ROW, themedColor } from "../chart_config.ts";
import { formatSeriesValue } from "../compiler/format.ts";
import type { ChartRecordPoint, ViewChart } from "./ViewModels.ts";

type RankRow = { key: string; label: string; value: number | null; share: number | null };

function rankRows(chart: ViewChart): RankRow[] {
  const { categories, legend } = chart.model;
  const share = legend[0]?.share;
  const seen = new Map<string, number>();
  return categories.map((label, i) => {
    const count = seen.get(label) ?? 0;
    seen.set(label, count + 1);
    return {
      key: count === 0 ? label : `${label}#${count}`,
      label,
      value: legend[0]?.values[i] ?? null,
      share: share?.values[i] ?? null,
    };
  });
}

const RANK_TOTAL_LABEL = "总计";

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
  maxHeight?: number;
  onPointClick?: (point: ChartRecordPoint) => void;
  canOpenPoint?: (point: ChartRecordPoint) => boolean;
  onLabelClick?: (label: string) => void;
  labelClickTitle?: string;
}) {
  const rows = rankRows(chart);
  const { categoryTitle, total } = chart.model;
  const lead = chart.model.legend[0];
  const format = lead?.format ?? "number";
  const decimals = lead?.decimals;
  const hasShare = Boolean(lead?.share);
  const color = themedColor(lead?.color ?? "", dark);
  const widest = rows.reduce((max, row) => Math.max(max, Math.abs(row.value ?? 0)), 0);
  const points = chart.model.records?.points[0] ?? [];
  const label = "w-1 py-2.5 pr-4";
  const number = "w-1 whitespace-nowrap pl-3 text-right tabular-nums";

  return (
    <div className="min-h-0 overflow-y-auto" style={{ maxHeight }}>
      {categoryTitle && <div className="w-full truncate pb-2 text-tertiary">{categoryTitle}</div>}
      <table className="w-full table-auto border-gray-weaker border-t text-xs">
        <tbody>
          {rows.map((row, i) => {
            const point = points[i];
            const open =
              point && onPointClick && (canOpenPoint?.(point) ?? true)
                ? () => onPointClick(point)
                : undefined;
            const value = row.value === null ? "—" : formatSeriesValue(row.value, format, decimals);
            return (
              // 整行点击只是鼠标的放大热区；键盘用户通过行内数值按钮打开同一明细。
              <tr
                className={`border-gray-weaker border-t hover:bg-trans-2 ${open ? "cursor-pointer" : ""}`.trim()}
                key={row.key}
                onClick={open}
              >
                <td className={label}>
                  {onLabelClick ? (
                    <button
                      type="button"
                      title={labelClickTitle ? `${labelClickTitle}：${row.label}` : row.label}
                      onClick={(event) => {
                        event.stopPropagation();
                        onLabelClick(row.label);
                      }}
                      className="group inline-flex cursor-pointer items-center gap-1 rounded-sm border-0 bg-transparent p-0 text-left text-primary hover:text-interactive-base pa-focus"
                      style={{ width: RANK_ROW.labelColumn }}
                    >
                      <span className="min-w-0 truncate">{row.label}</span>
                      <ChevronRight
                        aria-hidden="true"
                        className="size-3 shrink-0 text-tertiary opacity-0 transition-opacity group-hover:opacity-100"
                      />
                    </button>
                  ) : (
                    <div
                      className="truncate"
                      style={{ width: RANK_ROW.labelColumn }}
                      title={row.label}
                    >
                      {row.label}
                    </div>
                  )}
                </td>
                <td className="w-full py-2">
                  <div className="flex h-4">
                    <div
                      aria-hidden="true"
                      style={{
                        background: color,
                        borderRadius: RANK_ROW.radius,
                        height: RANK_ROW.bar,
                        width: widest > 0 ? `${(Math.abs(row.value ?? 0) / widest) * 100}%` : 0,
                      }}
                    />
                  </div>
                </td>
                <td className={`${number} text-secondary`}>
                  {open ? (
                    <button
                      aria-label={`查看明细：${row.label} ${value}`}
                      className="cursor-pointer rounded-sm border-0 bg-transparent p-0 text-right text-secondary tabular-nums pa-focus"
                      onClick={(event) => {
                        event.stopPropagation();
                        open();
                      }}
                      type="button"
                    >
                      {value}
                    </button>
                  ) : (
                    value
                  )}
                </td>
                {hasShare && (
                  <td className={`${number} pl-8 text-tertiary`}>
                    {row.share === null ? "" : formatSeriesValue(row.share, "percent")}
                  </td>
                )}
              </tr>
            );
          })}
          {total && (
            <tr className="border-gray-weaker border-t font-book">
              <td className={label}>{total.label ?? RANK_TOTAL_LABEL}</td>
              <td />
              <td className={number}>
                {formatSeriesValue(total.value, total.format, total.decimals)}
              </td>
              {hasShare && <td className={`${number} pl-8 text-tertiary`} />}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
