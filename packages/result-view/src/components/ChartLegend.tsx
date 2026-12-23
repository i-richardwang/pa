import { ChevronDown, ChevronUp } from "lucide-react";
import { type ReactNode, useState } from "react";
import { focusedColor, themedColor } from "../chart_config.ts";
import { inFocus } from "../compiler/chart_render.ts";
import { formatMeasureValue } from "../compiler/format.ts";
import { periodText } from "../compiler/period.ts";
import { listedSeries } from "../compiler/readout.ts";
import { CHART_CHROME } from "../design_tokens.ts";
import { Marker } from "./Marker.tsx";
import type { ChartModel } from "./ViewModels.ts";

const COLLAPSED_LEGEND_ITEMS = 8;

const legendEntry =
  "inline-flex max-w-52 min-w-0 items-center gap-1.5 text-secondary text-xs leading-5";

/**
 * One entry per current series. Comparison references are not listed one by one: a single neutral
 * key names what the dashed lines or outlined bars stand for, whichever series they belong to, and
 * a series lights up with its reference.
 */
export function ChartLegend({
  chart,
  latest,
  dark,
  focused,
  onFocus,
  picker,
}: {
  chart: ChartModel;
  /** Latest values the plot leaves for the legend to tell. */
  latest?: ReadonlyMap<number, number>;
  dark: boolean;
  focused: number | null;
  onFocus: (index: number | null) => void;
  picker?: ReactNode;
}) {
  // Opened for one chart; another one starts with its legend folded.
  const [expandedFor, setExpandedFor] = useState<ChartModel | null>(null);
  const expanded = expandedFor === chart;
  const { comparison } = chart;
  const items = listedSeries(chart).map((index) => ({ item: chart.series[index]!, index }));
  const reference = chart.series.find((item) => item.pair !== undefined);
  if (items.length < 2 && !reference && !picker) return null;

  const crowded = items.length > COLLAPSED_LEGEND_ITEMS;
  const visibleItems = !crowded || expanded ? items : items.slice(0, COLLAPSED_LEGEND_ITEMS);
  const hiddenCount = items.length - visibleItems.length;

  return (
    <div
      className={`flex shrink-0 flex-wrap items-center gap-x-3.5 gap-y-0.5 pb-2 pointer-coarse:gap-y-1.5 ${
        crowded && expanded ? "max-h-32 overflow-y-auto" : ""
      }`}
      data-slot="chart-legend"
    >
      {!!latest?.size && chart.latest && (
        <p className="text-secondary text-xs leading-5 pointer-coarse:w-full">
          {periodText(chart.latest.label)}
        </p>
      )}
      {reference && comparison && (
        <span className={legendEntry} data-legend="reference">
          <Marker
            color={themedColor(CHART_CHROME.reference.light, dark)}
            mark={reference.mark}
            reference
          />
          <span className="truncate">对照 {periodText(comparison.reference)}</span>
        </span>
      )}
      {visibleItems.map(({ item, index: i }) => (
        <button
          className={`${legendEntry} cursor-pointer rounded-xs border-0 bg-transparent p-0 hover:text-primary pa-focus ${focused === i ? "text-primary" : ""}`}
          key={i}
          onBlur={() => onFocus(null)}
          onFocus={() => onFocus(i)}
          onMouseEnter={() => onFocus(i)}
          onMouseLeave={() => onFocus(null)}
          type="button"
        >
          <Marker
            color={themedColor(focusedColor(item.color, inFocus(chart, i, focused)), dark)}
            mark={item.mark}
          />
          <span className="truncate">
            {items.length === 1 && comparison ? periodText(comparison.current) : item.name}
          </span>
          {latest?.has(i) && (
            <span className="font-book text-primary tabular-nums">
              {formatMeasureValue(latest.get(i)!, item)}
            </span>
          )}
        </button>
      ))}
      {crowded && (
        <button
          aria-expanded={expanded}
          className={`${legendEntry} cursor-pointer rounded-xs border-0 bg-transparent p-0 hover:text-primary pa-focus`}
          onClick={() => setExpandedFor(expanded ? null : chart)}
          type="button"
        >
          {expanded ? "收起图例" : `其余 ${hiddenCount} 项`}
          {expanded ? (
            <ChevronUp aria-hidden="true" className="size-3" />
          ) : (
            <ChevronDown aria-hidden="true" className="size-3" />
          )}
        </button>
      )}
      {picker}
    </div>
  );
}
