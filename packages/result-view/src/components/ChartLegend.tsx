import { formatMeasureValue, isPercent, periodText, unitLabel } from "@pa/kernel/protocol";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Table2 } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { focusedColor, themedColor } from "../chart_config.ts";
import { inFocus } from "../compiler/chart_render.ts";
import { listedSeries, readoutModel, type ReadoutRow } from "../compiler/readout.ts";
import { CHART_CHROME } from "../design_tokens.ts";
import { IconButton } from "./IconButton.tsx";
import { Marker } from "./Marker.tsx";
import { READOUT_LOCATE_ACTION, READOUT_RECORDS_ACTION } from "./ReadoutCard.tsx";
import { SIGN_TONE } from "./sign_tone.ts";
import type { ChartModel, ChartRecordPoint } from "./ViewModels.ts";

const COLLAPSED_LEGEND_ITEMS = 8;

export type MeasureEntryRender = (
  measure: string,
  entry: { className: string; onPoint: (over: boolean) => void; children: ReactNode },
) => ReactNode;

type Reading = {
  index: number;
  select: (index: number) => void;
  open?: (point: ChartRecordPoint) => void;
  locate?: (point: ChartRecordPoint) => void;
};

function PeriodControl({
  reading,
  header,
  count,
}: {
  reading: Reading;
  header: string;
  count: number;
}) {
  const { index, select } = reading;
  return (
    <div className="flex min-w-0 items-center text-xs text-secondary tabular-nums">
      <IconButton
        label="上一期"
        retainFocus
        disabled={index === 0}
        onClick={() => select(index - 1)}
      >
        <ChevronLeft />
      </IconButton>
      <div
        role="slider"
        tabIndex={0}
        aria-label="读数时点"
        aria-valuemin={1}
        aria-valuemax={count}
        aria-valuenow={index + 1}
        aria-valuetext={header}
        title={header}
        className="w-24 truncate rounded-xs text-center pa-focus in-[.pa-result-tile]:w-20"
        onKeyDown={(event) => {
          const next = {
            ArrowLeft: index - 1,
            ArrowDown: index - 1,
            ArrowRight: index + 1,
            ArrowUp: index + 1,
            Home: 0,
            End: count - 1,
          }[event.key];
          if (next === undefined) return;
          event.preventDefault();
          select(Math.min(count - 1, Math.max(0, next)));
        }}
      >
        {header}
      </div>
      <IconButton
        label="下一期"
        retainFocus
        disabled={index === count - 1}
        onClick={() => select(index + 1)}
      >
        <ChevronRight />
      </IconButton>
    </div>
  );
}

/** Reserve room for the widest period, including its unit and the table locator.
 * Moving along the time axis must not change how many columns fit. */
function readingWidth(chart: ChartModel, locate: boolean): number {
  let widest = 0;
  for (const series of chart.series) {
    if (series.pair !== undefined) continue;
    const unit = isPercent(series) ? "" : unitLabel(series);
    const unitWidth = [...unit].length;
    const seen = new Set<number>();
    for (const value of series.values) {
      if (value === null || seen.has(value)) continue;
      seen.add(value);
      const length = formatMeasureValue(value, series).length;
      widest = Math.max(widest, length * 0.65 + unitWidth);
    }
  }
  return widest + (locate ? 2.75 : 1);
}

function ReadingValue({ row, reading, unit }: { row: ReadoutRow; reading: Reading; unit: string }) {
  const { point, compared } = row;
  const address = row.locate ?? point;
  const value = row.value + (row.suppressed || row.value === "—" ? "" : unit);
  const delta = compared && `${compared.diff}${compared.change ? `（${compared.change}）` : ""}`;
  return (
    <>
      <div className="col-start-2 flex min-h-7 min-w-0 items-center tabular-nums">
        {point && reading.open ? (
          <button
            type="button"
            className="cursor-pointer wrap-anywhere rounded-xs text-left text-base font-medium text-primary underline decoration-dotted decoration-trans-25 underline-offset-4 hover:decoration-current pa-focus"
            title={`${READOUT_RECORDS_ACTION} · ${value}`}
            aria-label={`${READOUT_RECORDS_ACTION} · ${row.name} ${value}`}
            onClick={() => reading.open?.(point)}
          >
            {value}
          </button>
        ) : (
          <span className="wrap-anywhere font-medium text-base text-primary" title={value}>
            {value}
          </span>
        )}
        {address && reading.locate && (
          <span className="shrink-0 opacity-0 transition-opacity group-hover/reading:opacity-100 group-focus-within/reading:opacity-100 pointer-coarse:opacity-100">
            <IconButton
              label={`${READOUT_LOCATE_ACTION} · ${row.name}`}
              onClick={() => reading.locate?.(address)}
            >
              <Table2 />
            </IconButton>
          </span>
        )}
      </div>
      {compared && (
        <span
          className="col-start-2 flex flex-wrap gap-x-1 wrap-anywhere text-2xs text-secondary tabular-nums"
          title={`对照 ${compared.reference} · ${delta}`}
        >
          <span>对照 {compared.reference}</span>{" "}
          <span className={SIGN_TONE[compared.sign]}>{delta}</span>
        </span>
      )}
    </>
  );
}

export function ChartLegend({
  chart,
  dark,
  focused,
  onFocus,
  reading,
  measureEntry,
}: {
  chart: ChartModel;
  dark: boolean;
  focused: number | null;
  onFocus: (index: number | null) => void;
  reading?: Reading;
  measureEntry?: MeasureEntryRender;
}) {
  const [expandedFor, setExpandedFor] = useState<ChartModel | null>(null);
  const expanded = expandedFor === chart;
  const { comparison } = chart;
  const hasReadings = Boolean(reading);
  const locate = Boolean(reading?.locate);
  const width = useMemo(
    () => (hasReadings ? readingWidth(chart, locate) : 0),
    [chart, hasReadings, locate],
  );
  const model = reading && readoutModel(chart, reading.index);
  const items = model ? model.rows.map((row) => row.series!) : listedSeries(chart);
  const reference = chart.series.find((item) => item.pair !== undefined);
  if (items.length < 2 && !reference && !reading) return null;
  const visible = expanded ? items : items.slice(0, COLLAPSED_LEGEND_ITEMS);
  const legend = (
    <div
      data-slot="chart-legend"
      style={
        reading
          ? {
              gridTemplateColumns: `repeat(auto-fit,minmax(min(100%,${Math.max(width, comparison ? 10 : visible.length === 3 ? 4.75 : 7)}rem),1fr))`,
            }
          : undefined
      }
      className={
        reading
          ? "grid min-w-0 flex-1 gap-x-2 gap-y-2 in-[.pa-result-tile]:gap-x-1"
          : "flex flex-wrap items-center gap-x-3 gap-y-1 pb-2"
      }
    >
      {reference && comparison && (
        <span
          className="col-span-full inline-flex min-w-0 items-center gap-1.5 text-secondary text-xs"
          data-legend="reference"
        >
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
      {visible.map((i, pos) => {
        const item = chart.series[i]!;
        const row = model?.rows[pos];
        const active = inFocus(chart, i, focused);
        const color = themedColor(focusedColor(item.color, active), dark);
        const name =
          items.length === 1 && comparison
            ? periodText(comparison.current)
            : (row?.name ?? item.name);
        const onPoint = (over: boolean) => onFocus(over ? i : null);
        const className = `${reading ? "col-start-2 flex w-fit text-left in-[.pa-result-tile]:text-2xs in-[.pa-result-tile]:leading-4 no-underline! hover:underline!" : "inline-flex items-center gap-1.5"} max-w-full min-w-0 cursor-pointer rounded-xs border-0 bg-transparent p-0 text-gray-stronger text-xs leading-5 hover:text-primary pa-focus`;
        const children = (
          <>
            {!reading && <Marker color={color} mark={item.mark} />}
            <span
              className={reading ? "line-clamp-2 text-balance wrap-anywhere" : "truncate"}
              title={name}
            >
              {name}
            </span>
          </>
        );
        return (
          <fieldset
            key={i}
            className={`group/reading m-0 min-w-0 border-0 p-0 transition-opacity ${reading ? "grid grid-cols-[3px_minmax(0,1fr)] grid-rows-[1fr_auto_auto] gap-x-1.5 text-left" : "inline-flex max-w-full"} ${active ? "" : "opacity-50"}`}
            onMouseEnter={() => onFocus(i)}
            onMouseLeave={() => onFocus(null)}
            onFocus={() => onFocus(i)}
            onBlur={() => onFocus(null)}
          >
            {reading && (
              <span
                aria-hidden="true"
                className="row-span-3 rounded-full"
                style={{ backgroundColor: color }}
              />
            )}
            {item.measure && measureEntry ? (
              measureEntry(item.measure, { className, onPoint, children })
            ) : (
              <button className={className} type="button" onClick={() => onFocus(i)}>
                {children}
              </button>
            )}
            {reading && row && (
              <ReadingValue
                reading={reading}
                row={row}
                unit={isPercent(item) ? "" : unitLabel(item)}
              />
            )}
          </fieldset>
        );
      })}
      {items.length > COLLAPSED_LEGEND_ITEMS && (
        <button
          aria-expanded={expanded}
          type="button"
          className="inline-flex cursor-pointer items-center text-secondary text-xs hover:text-primary pa-focus"
          onClick={() => setExpandedFor(expanded ? null : chart)}
        >
          {expanded ? "收起图例" : `其余 ${items.length - visible.length} 项`}
          {expanded ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
        </button>
      )}
    </div>
  );
  if (!reading || !model) return <div className="max-h-32 shrink-0 overflow-y-auto">{legend}</div>;
  return (
    <div
      data-slot="chart-readings"
      className="flex max-h-44 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 overflow-y-auto py-2 in-[.pa-result-tile]:gap-x-2 in-[.pa-result-tile]:py-0"
    >
      <PeriodControl reading={reading} header={model.header} count={chart.categories.length} />
      <div
        className={
          !comparison && visible.length <= 3
            ? "min-w-0 flex-[1_1_20rem]"
            : "min-w-0 flex-[1_1_22rem]"
        }
      >
        {legend}
      </div>
    </div>
  );
}
