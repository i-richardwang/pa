import {
  formatMeasureDelta,
  formatMeasureValue,
  HIDDEN_LABEL,
  sharedDecimals,
} from "@pa/kernel/protocol";
import { ChevronRight, LockKeyhole, Table2 } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { focusedColor, themedColor } from "../chart_config.ts";
import { drawingOrder, inFocus, labelWidth, referenceFill } from "../compiler/chart_render.ts";
import { scrollPane } from "../scene.ts";
import { observeElementSize } from "../theme/element_size.ts";
import { drillUnit, type DrillValue } from "../view_edit.ts";
import { DivergingBar } from "./DivergingBar.tsx";
import { DRILL_VALUE_CLASS, SUPPRESSED_TITLE } from "./ValueCell.tsx";
import {
  type ChartCategory,
  type ChartModel,
  type ChartRecordPoint,
  highlightedCategoryIndex,
} from "./ViewModels.ts";

/**
 * Heights a row can take. Between the bounds the rows share out the pane they are given; past the
 * upper one they would no longer read as one list, so the rest of the pane stays empty below them.
 */
const ROW = { min: 34, free: 40, narrow: 44, stacked: 50, max: 60 } as const;
/** A row of several bars: its name, a line for each bar with its figure, and the room around them. */
const LINES = { name: 26, line: 16, bar: 6 } as const;
const FOOTER = 40;
/** Below this width a name beside its bar would leave the bar no room. */
const NARROW = 380;

type Fit = {
  row: number;
  stacked: boolean;
  /** Height of the bar itself. */
  bar: number;
  /**
   * What the list asks for by itself. It must not follow from the height of the pane: a pane that
   * is only limited takes this height, and the rows are laid out by it in turn.
   */
  basis: number;
};

/** How the rows lie in a pane: names over their bars where there is height for it, else beside. */
export function rankFit(
  rows: number,
  pane: { width: number; height: number },
  footer: boolean,
  bars = 1,
): Fit {
  if (bars > 1) {
    const row = LINES.name + bars * LINES.line;
    return { row, stacked: true, bar: LINES.bar, basis: rows * row };
  }
  const narrow = pane.width > 0 && pane.width < NARROW;
  const closing = footer ? FOOTER : 0;
  const share = (pane.height - closing) / Math.max(1, rows);
  const least = narrow ? ROW.narrow : ROW.min;
  const own = narrow ? ROW.narrow : ROW.free;
  const row = pane.height > 0 ? Math.floor(Math.min(ROW.max, Math.max(least, share))) : own;
  const stacked = narrow || row >= ROW.stacked;
  return {
    row,
    stacked,
    bar: 6,
    basis: rows * own + closing,
  };
}

export function RankRows({
  chart,
  dark,
  fill = false,
  onPointClick,
  onLocatePoint,
  onLabelClick,
  canClickNullLabel = false,
  labelClickTitle,
  focused = null,
  highlighted = null,
}: {
  /** A ranking of one series, or categories with a bar for each of several. */
  chart: ChartModel;
  dark: boolean;
  /** The rows share out the height their container sets, or take their own under a limit. */
  fill?: boolean;
  onPointClick?: (point: ChartRecordPoint) => void;
  onLocatePoint?: (point: ChartRecordPoint) => void;
  onLabelClick?: (value: DrillValue | null) => void;
  canClickNullLabel?: boolean;
  labelClickTitle?: string | ((category: ChartCategory) => string);
  /** The series its legend entry lights up; the bars of the others fade. */
  focused?: number | null;
  /** Optional source row/cell to softly highlight in the ranking. */
  highlighted?: ChartRecordPoint | null;
}) {
  const pane = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (pane.current) return observeElementSize(pane.current, setSize);
  }, []);
  const { categories, series, total, categoryTitle, records } = chart;
  const highlightedIndex = highlightedCategoryIndex(chart, highlighted);
  const listed = chart.layout === "rank" ? [0] : drawingOrder(chart);
  const several = listed.length > 1;
  const summary = !several && total?.kind === "sum";
  const fit = rankFit(
    categories.length,
    fill ? size : { ...size, height: 0 },
    !!total,
    listed.length,
  );
  const benchmark = total?.kind === "benchmark" ? total.value : undefined;
  const tracks = listed.map((index) => {
    const own = series[index]!;
    // Bars of one unit share a scale, so any two of them can be held against each other.
    const along = listed.flatMap((i) => (series[i]!.axis === own.axis ? series[i]!.values : []));
    const shown = themedColor(focusedColor(own.color, inFocus(chart, index, focused)), dark);
    return {
      index,
      own,
      points: records?.points[index],
      locate: (records?.locate ?? records?.points)?.[index],
      reference: own.pair !== undefined,
      decimals: sharedDecimals([...along, total?.value], own),
      diverging: along.some((v) => v !== null && v < 0) || (benchmark ?? 0) < 0,
      extent:
        along.reduce<number>(
          (max, v) => Math.max(max, Math.abs(v ?? 0)),
          Math.abs(benchmark ?? 0),
        ) || 1,
      // A difference is read by its sign, so it takes the direction pair instead of the series color.
      color: own.deltaOnly ? "var(--chart-positive)" : shown,
    };
  });
  type Track = (typeof tracks)[number];
  const lead = tracks[0]!;
  const changeOf = ({ own }: Track, i: number) => {
    const delta = own.deltas?.[i];
    return own.deltaOnly && delta ? formatMeasureDelta(delta) : undefined;
  };
  const textOf = (track: Track, i: number) =>
    track.own.suppressed?.[i]
      ? HIDDEN_LABEL
      : (changeOf(track, i)?.diff ??
        formatMeasureValue(track.own.values[i], track.own, track.decimals));
  /**
   * Every row leaves its figures the same room, so that all bars start and end alike. Tabular
   * digits are wider than the labels the widths are known for.
   */
  const figures = several
    ? Math.max(
        ...tracks.flatMap((track) =>
          categories.map(
            (_, i) => labelWidth(textOf(track, i)) + (track.own.suppressed?.[i] ? 16 : 0),
          ),
        ),
      )
    : 0;
  return (
    <div
      ref={pane}
      className={`pa-fade-both w-full ${scrollPane(fill)}`}
      style={fill ? { flexBasis: fit.basis } : undefined}
    >
      <table className="w-full table-auto border-collapse text-primary text-xs tabular-nums">
        {summary && (
          <caption className="text-left" style={{ height: FOOTER }}>
            <span className="inline-flex items-baseline gap-2">
              <span className="text-2xl font-medium leading-9 tracking-tight">
                {formatMeasureValue(total.value, lead.own, lead.decimals)}
              </span>
              <span className="text-secondary">{total.label}</span>
            </span>
          </caption>
        )}
        <thead className="sr-only">
          <tr>
            <th>{categoryTitle}</th>
            {!fit.stacked && <th />}
            <th>{tracks.map(({ own }) => own.name).join("、")}</th>
          </tr>
        </thead>
        <tbody>
          {categories.map((category, i) => {
            const { label } = category;
            const unit = drillUnit(category);
            const clickable =
              onLabelClick !== undefined &&
              (unit !== undefined ||
                (canClickNullLabel && category.raw === null && !category.suppressed));
            const openOf = ({ points }: Track) => {
              const point = points?.[i];
              return point && onPointClick ? () => onPointClick(point) : undefined;
            };
            const nameTitle =
              typeof labelClickTitle === "function"
                ? labelClickTitle(category)
                : labelClickTitle
                  ? `${labelClickTitle}：${label}`
                  : label;
            const name = clickable ? (
              <button
                type="button"
                className="group/name flex min-w-0 max-w-full cursor-pointer items-center rounded-xs text-left hover:text-interactive-strong pa-focus"
                title={nameTitle}
                onClick={(e) => {
                  e.stopPropagation();
                  onLabelClick?.(unit ?? null);
                }}
              >
                <span className="truncate">{label}</span>
                {/* Hangs in the gutter: a row that stops answering must not move the bars. */}
                <ChevronRight className="-mr-3 size-3 shrink-0 text-tertiary opacity-0 group-hover/name:opacity-100 group-focus-visible/name:opacity-100" />
              </button>
            ) : (
              <span
                className="block truncate text-gray-stronger"
                title={category.suppressed ? SUPPRESSED_TITLE : label}
              >
                {label}
              </span>
            );
            const figureOf = (track: Track) => {
              const text = textOf(track, i);
              const open = openOf(track);
              if (track.own.suppressed?.[i])
                return (
                  <span
                    data-suppressed="true"
                    title={SUPPRESSED_TITLE}
                    className="inline-flex items-center gap-1 text-secondary"
                  >
                    <LockKeyhole className="size-3" />
                    {text}
                  </span>
                );
              if (!open) return text;
              return (
                <button
                  type="button"
                  className={DRILL_VALUE_CLASS}
                  title={`查看「${track.own.name}」构成记录`}
                  aria-label={`查看明细：${label} ${several ? `${track.own.name} ` : ""}${text}`}
                  data-drilldown-cell="true"
                  onClick={(e) => {
                    e.stopPropagation();
                    open();
                  }}
                >
                  {text}
                </button>
              );
            };
            const barOf = (track: Track) => {
              const { own, color, reference } = track;
              const v = own.values[i] ?? 0;
              const sign = changeOf(track, i)?.sign ?? Math.sign(v);
              // Where several colors name the series, a sign is told by the side of the bar alone.
              const shown = !several && sign < 0 ? "var(--chart-negative)" : color;
              return (
                <DivergingBar
                  value={sign === 0 ? 0 : v}
                  extent={track.extent}
                  diverging={track.diverging}
                  color={reference ? referenceFill(shown) : shown}
                  outline={reference ? shown : undefined}
                  thickness={fit.bar}
                  benchmark={benchmark}
                  benchmarkTitle={total?.label}
                />
              );
            };
            const locateButton = (track: Track) => {
              const locatePoint = track.locate?.[i];
              return (
                locatePoint &&
                onLocatePoint && (
                  <button
                    type="button"
                    aria-label={`在表中定位：${label}${several ? ` ${track.own.name}` : ""}`}
                    title="在表中定位"
                    onClick={(e) => {
                      e.stopPropagation();
                      onLocatePoint(locatePoint);
                    }}
                    className={`${several ? "ml-1" : "mr-1"} inline-grid size-5 shrink-0 cursor-pointer place-items-center rounded-sm text-tertiary opacity-0 transition-opacity hover:bg-trans-5 hover:text-primary group-hover/rank:opacity-100 group-focus-within/rank:opacity-100 pointer-coarse:opacity-100 pa-focus`}
                  >
                    <Table2 aria-hidden="true" className="size-3" />
                  </button>
                )
              );
            };
            return (
              <RankRow
                key={category.key}
                fit={fit}
                name={name}
                bar={several ? undefined : barOf(lead)}
                value={
                  several ? null : (
                    <span className="inline-flex items-center justify-end">
                      {locateButton(lead)}
                      {figureOf(lead)}
                    </span>
                  )
                }
                highlighted={highlightedIndex === i}
                onClick={several ? undefined : openOf(lead)}
              >
                {several && (
                  <div
                    className="relative grid items-center gap-x-3 text-xs leading-none"
                    style={{
                      gridTemplateColumns: `minmax(0, 1fr) ${Math.ceil(figures * 1.25) + (onLocatePoint ? 24 : 0)}px`,
                      gridAutoRows: LINES.line,
                    }}
                  >
                    {tracks.map((track) => (
                      <Fragment key={track.index}>
                        {barOf(track)}
                        <span
                          className={`whitespace-nowrap text-right ${track.reference ? "text-secondary" : "font-book"}`}
                        >
                          <span className="sr-only">{track.own.name} </span>
                          {figureOf(track)}
                          {locateButton(track)}
                        </span>
                      </Fragment>
                    ))}
                  </div>
                )}
              </RankRow>
            );
          })}
          {total && !summary && (
            <tr style={{ height: FOOTER }} className="border-trans-10 border-t text-secondary">
              <td colSpan={fit.stacked ? 2 : 3}>
                <span className="flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-2">
                    {benchmark !== undefined && (
                      <span className="inline-block h-3 border-chart-benchmark border-l border-dashed" />
                    )}
                    {total.label}
                  </span>
                  <span className="font-book text-primary">
                    {formatMeasureValue(total.value, lead.own, lead.decimals)}
                  </span>
                </span>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function RankRow({
  fit,
  name,
  bar,
  value,
  highlighted = false,
  onClick,
  children,
}: {
  fit: Fit;
  name: ReactNode;
  bar: ReactNode;
  value: ReactNode;
  highlighted?: boolean;
  onClick?: () => void;
  /** Several bars with their figures, under the name. */
  children?: ReactNode;
}) {
  return (
    <tr
      data-highlighted={highlighted ? "true" : undefined}
      className={`group/rank ${highlighted ? "bg-trans-blue" : "hover:bg-trans-2"} ${onClick ? "cursor-pointer" : ""}`}
      style={{ height: fit.row }}
      onClick={onClick}
    >
      {fit.stacked ? (
        <td colSpan={2} className="max-w-0">
          <div
            className={`flex items-baseline justify-between gap-3 ${children ? "pb-0.5" : "pb-1.5"}`}
          >
            <div className="min-w-0">{name}</div>
            <div className="shrink-0 whitespace-nowrap font-book">{value}</div>
          </div>
          {children || bar}
        </td>
      ) : (
        <>
          <td className="w-1 pr-4">
            <div className="max-w-[min(30vw,11rem)]">{name}</div>
          </td>
          <td>{bar}</td>
          <td className="w-1 whitespace-nowrap pl-4 text-right font-book">{value}</td>
        </>
      )}
    </tr>
  );
}
