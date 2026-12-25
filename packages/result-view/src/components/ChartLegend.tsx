import { formatMeasureValue, periodText, type SeriesMark } from "@pa/kernel/protocol";
import { BarChart3, ChartLine, ChevronDown, ChevronUp } from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";
import { focusedColor, themedColor } from "../chart_config.ts";
import { inFocus } from "../compiler/chart_render.ts";
import { listedSeries } from "../compiler/readout.ts";
import { CHART_CHROME } from "../design_tokens.ts";
import { Marker } from "./Marker.tsx";
import type { ChartModel } from "./ViewModels.ts";

const COLLAPSED_LEGEND_ITEMS = 8;

/** Shows a legend entry that names a measure, given the measure's key. */
export type MeasureEntryRender = (
  measure: string,
  entry: { className: string; onPoint: (over: boolean) => void; children: ReactNode },
) => ReactNode;

const legendEntry = "inline-flex min-w-0 items-center gap-1.5 text-secondary text-xs leading-5";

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
  measureEntry,
  onToggleMark,
}: {
  chart: ChartModel;
  /** Latest values the plot leaves for the legend to tell. */
  latest?: ReadonlyMap<number, number>;
  dark: boolean;
  focused: number | null;
  onFocus: (index: number | null) => void;
  picker?: ReactNode;
  measureEntry?: MeasureEntryRender;
  /** Allows flipping a series layer between bar and line directly from the legend when permitted. */
  onToggleMark?: (measure: string, next: SeriesMark) => void;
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
        <span className={`${legendEntry} max-w-full`} data-legend="reference">
          <Marker
            color={themedColor(CHART_CHROME.reference.light, dark)}
            mark={reference.mark}
            reference
          />
          <span className="truncate" title={periodText(comparison.reference)}>
            对照 {periodText(comparison.reference)}
          </span>
        </span>
      )}
      {visibleItems.map(({ item, index: i }) => {
        const onPoint = (over: boolean) => onFocus(over ? i : null);
        const name = items.length === 1 && comparison ? periodText(comparison.current) : item.name;
        // Two measures of one metric differ by the values at the end of their names.
        const width = item.measure ? "max-w-full" : "max-w-52";
        const className = `${legendEntry} ${width} cursor-pointer rounded-xs border-0 bg-transparent p-0 hover:text-primary pa-focus ${focused === i ? "text-primary" : ""}`;
        const children = (
          <>
            <Marker
              color={themedColor(focusedColor(item.color, inFocus(chart, i, focused)), dark)}
              mark={item.mark}
            />
            <span className="truncate">{name}</span>
            {latest?.has(i) && (
              <span className="font-book text-primary tabular-nums">
                {formatMeasureValue(latest.get(i)!, item)}
              </span>
            )}
          </>
        );
        if (item.measure && measureEntry) {
          const measureKey = item.measure;
          const canFlip = Boolean(onToggleMark);
          const entry = measureEntry(measureKey, { className, onPoint, children });
          if (!canFlip) return <Fragment key={measureKey}>{entry}</Fragment>;
          const toggleClass =
            "grid size-4 shrink-0 cursor-pointer place-items-center rounded-xs text-tertiary opacity-0 transition-opacity hover:bg-trans-5 hover:text-primary group-hover/item:opacity-100 group-focus-within/item:opacity-100 pointer-coarse:opacity-100 pa-focus";
          if (item.mark === "point") {
            return (
              <span
                key={measureKey}
                className="group/item inline-flex min-w-0 items-center gap-0.5"
              >
                {entry}
                <button
                  type="button"
                  aria-label={`将「${name}」切换为柱状`}
                  title="切换为柱状"
                  onClick={() => onToggleMark?.(measureKey, "bar")}
                  className={toggleClass}
                >
                  <BarChart3 aria-hidden="true" className="size-3" />
                </button>
                <button
                  type="button"
                  aria-label={`将「${name}」切换为折线`}
                  title="切换为折线"
                  onClick={() => onToggleMark?.(measureKey, "line")}
                  className={toggleClass}
                >
                  <ChartLine aria-hidden="true" className="size-3" />
                </button>
              </span>
            );
          }
          const nextMark: SeriesMark = item.mark === "line" ? "bar" : "line";
          return (
            <span key={measureKey} className="group/item inline-flex min-w-0 items-center gap-0.5">
              {entry}
              <button
                type="button"
                aria-label={`将「${name}」切换为${nextMark === "line" ? "折线" : "柱状"}`}
                title={nextMark === "line" ? "切换为折线" : "切换为柱状"}
                onClick={() => onToggleMark?.(measureKey, nextMark)}
                className={toggleClass}
              >
                {nextMark === "line" ? (
                  <ChartLine aria-hidden="true" className="size-3" />
                ) : (
                  <BarChart3 aria-hidden="true" className="size-3" />
                )}
              </button>
            </span>
          );
        }
        return (
          <button
            className={className}
            key={i}
            onBlur={() => onPoint(false)}
            onFocus={() => onPoint(true)}
            onMouseEnter={() => onPoint(true)}
            onMouseLeave={() => onPoint(false)}
            type="button"
          >
            {children}
          </button>
        );
      })}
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
