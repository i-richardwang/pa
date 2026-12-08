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

export function RankRows({
  chart,
  dark,
  onPointClick,
  canOpenPoint,
}: {
  chart: ViewChart;
  dark: boolean;
  onPointClick?: (point: ChartRecordPoint) => void;
  canOpenPoint?: (point: ChartRecordPoint) => boolean;
}) {
  const rows = rankRows(chart);
  const lead = chart.model.legend[0];
  const format = lead?.format ?? "number";
  const decimals = lead?.decimals;
  const color = themedColor(lead?.color ?? "", dark);
  const widest = rows.reduce((max, row) => Math.max(max, Math.abs(row.value ?? 0)), 0);
  const points = chart.model.records?.points[0] ?? [];

  return (
    <div className="h-full overflow-y-auto px-4">
      {rows.map((row, i) => {
        const point = points[i];
        const openable = point && onPointClick && (canOpenPoint?.(point) ?? true);
        const value = row.value === null ? "—" : formatSeriesValue(row.value, format, decimals);
        return (
          <div
            className="flex items-center border-trans-10 border-t first:border-t-0"
            key={row.key}
            style={{ height: RANK_ROW.height }}
          >
            <span
              className="shrink-0 truncate pr-3 text-primary text-xs"
              style={{ width: RANK_ROW.labelColumn }}
              title={row.label}
            >
              {row.label}
            </span>
            <span className="min-w-0 flex-1">
              <span
                aria-hidden="true"
                className="block"
                style={{
                  background: color,
                  borderRadius: RANK_ROW.radius,
                  height: RANK_ROW.bar,
                  width: widest > 0 ? `${(Math.abs(row.value ?? 0) / widest) * 100}%` : 0,
                }}
              />
            </span>
            {openable && point ? (
              <button
                className="shrink-0 cursor-pointer rounded-sm border-0 bg-transparent pl-3 text-right text-primary text-xs tabular-nums underline-offset-2 hover:underline pa-focus"
                onClick={() => onPointClick?.(point)}
                style={{ width: RANK_ROW.valueColumn }}
                type="button"
              >
                {value}
              </button>
            ) : (
              <span
                className="shrink-0 pl-3 text-right text-secondary text-xs tabular-nums"
                style={{ width: RANK_ROW.valueColumn }}
              >
                {value}
              </span>
            )}
            {chart.model.legend[0]?.share ? (
              <span
                className="shrink-0 pl-2 text-right text-tertiary text-xs tabular-nums"
                style={{ width: RANK_ROW.shareColumn }}
              >
                {row.share === null ? "" : formatSeriesValue(row.share, "percent")}
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
