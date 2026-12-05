import type { CalendarGrain, CatalogDto, SemanticQuery, TimeSpec, Wave } from "@pa/semantic";
import type * as React from "react";
import { useMemo, useState } from "react";
import { cn } from "#/lib/cn";
import { MonthPickerDialog, MonthRangePickerDialog, toastManager } from "#/ui/index";
import { sortWaves, timeOptionReason } from "./draft";
import { ObservationTimePopover } from "./ObservationTimePopover";
import { TimeComparisonPopover } from "./TimeComparisonPopover";
import {
  allowedGrainsFor,
  applyComparisonChange,
  defaultCustomComparisonRange,
  formatTimeSummary,
  isValidYearMonth,
  type PickerDialogMode,
  summarizeResolvedTime,
} from "./time_helpers";
import { TimeCalendarControls, TimeWindowPopover } from "./TimeWindowPopover";

export {
  allowedGrainsFor,
  applyComparisonChange,
  currentComparisonOption,
  defaultTimeForKind,
  formatComparisonLabel,
  formatTimeSummary,
  GRAIN_LABELS,
  OBSERVATION_MODE_LABELS,
  shiftYearMonth,
  summarizeResolvedTime,
  TRAILING_UNIT_LABELS,
  withCalendarGrain,
} from "./time_helpers";

export type TimeBarProps = {
  value: TimeSpec;
  onChange: (time: TimeSpec) => void;
  anchor: string;
  catalog?: CatalogDto;
  query?: SemanticQuery;
  waves?: readonly Wave[];
  single?: boolean;
  columnMetricId?: string;
  compact?: boolean;
};

export function TimeBar({
  value,
  onChange,
  anchor,
  catalog,
  query,
  waves,
  single = false,
  columnMetricId,
  compact = false,
}: TimeBarProps): React.ReactElement {
  const [windowOpen, setWindowOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [obsOpen, setObsOpen] = useState(false);
  const [picker, setPicker] = useState<PickerDialogMode>(null);

  const sortedWaves = useMemo(() => sortWaves(waves ?? []), [waves]);
  const safeAnchor = isValidYearMonth(anchor) ? anchor : "2026-01";
  const anchorYear = Number(safeAnchor.slice(0, 4));
  const yearOptions = useMemo(
    () => Array.from({ length: 10 }, (_, idx) => anchorYear - idx),
    [anchorYear],
  );

  const reasonFor = (candidate: TimeSpec): string | undefined => {
    if (!catalog || !query) return undefined;
    return timeOptionReason(catalog, query, candidate, {
      singleColumn: single,
      columnMetricId,
    });
  };

  const commit = (next: TimeSpec, closePopover?: () => void): boolean => {
    const issue = reasonFor(next);
    if (issue) {
      toastManager.add({ type: "info", title: `未应用时间变更：${issue}` });
      return false;
    }
    onChange(next);
    closePopover?.();
    return true;
  };

  const resolvedPreview = useMemo(
    () => summarizeResolvedTime(value, safeAnchor, sortedWaves),
    [value, safeAnchor, sortedWaves],
  );

  const summaryText = useMemo(
    () => formatTimeSummary(value, safeAnchor, sortedWaves),
    [value, safeAnchor, sortedWaves],
  );

  const grains = single ? [] : allowedGrainsFor(value);
  const activeGrain: CalendarGrain = "grain" in value && value.grain ? value.grain : "total";
  const isSingleMonthPrimary = value.kind === "latest_month" || value.kind === "month";
  const obsSelection = value.kind === "observation" ? value.selection : null;
  const customCompareRange = defaultCustomComparisonRange(value, safeAnchor);

  return (
    <div
      className={cn("flex min-w-0 flex-wrap items-center gap-1.5", compact && "gap-1")}
      data-slot="time-bar"
    >
      <TimeWindowPopover
        anchorYear={anchorYear}
        compact={compact}
        onCommit={commit}
        onOpenChange={setWindowOpen}
        onOpenPicker={setPicker}
        open={windowOpen}
        reasonFor={reasonFor}
        resolvedPreview={resolvedPreview}
        safeAnchor={safeAnchor}
        single={single}
        summaryText={summaryText}
        value={value}
        waveCount={sortedWaves.length}
      />

      <TimeCalendarControls
        activeGrain={activeGrain}
        grains={grains}
        onCommit={commit}
        reasonFor={reasonFor}
        single={single}
        value={value}
        yearOptions={yearOptions}
      />

      {!single && value.kind !== "observation" ? (
        <TimeComparisonPopover
          compact={compact}
          customCompareRange={customCompareRange}
          isSingleMonthPrimary={isSingleMonthPrimary}
          onCommit={commit}
          onOpenChange={setCompareOpen}
          onOpenPicker={setPicker}
          open={compareOpen}
          reasonFor={reasonFor}
          safeAnchor={safeAnchor}
          value={value}
        />
      ) : null}

      {value.kind === "observation" && obsSelection ? (
        <ObservationTimePopover
          compact={compact}
          onCommit={commit}
          onOpenChange={setObsOpen}
          open={obsOpen}
          safeAnchor={safeAnchor}
          selection={obsSelection}
          single={single}
          sortedWaves={sortedWaves}
        />
      ) : null}

      <MonthPickerDialog
        current={safeAnchor}
        label="选择月份"
        onOpenChange={(open) => {
          if (!open) setPicker(null);
        }}
        onValueChange={(month) => {
          const next: TimeSpec =
            value.kind === "month" ? { ...value, month } : { kind: "month", month };
          commit(next);
        }}
        open={picker?.kind === "primary_month"}
        value={value.kind === "month" ? value.month : safeAnchor}
      />

      <MonthRangePickerDialog
        current={safeAnchor}
        fromLabel="起始月份"
        label="选择月份区间"
        onOpenChange={(open) => {
          if (!open) setPicker(null);
        }}
        onValueChange={(range) => {
          const next: TimeSpec =
            value.kind === "range"
              ? { ...value, from: range.from, to: range.to }
              : {
                  kind: "range",
                  from: range.from,
                  to: range.to,
                  grain: single ? "total" : "month",
                };
          commit(next);
        }}
        open={picker?.kind === "primary_range"}
        toLabel="结束月份"
        value={
          value.kind === "range"
            ? { from: value.from, to: value.to }
            : { from: `${safeAnchor.slice(0, 4)}-01`, to: safeAnchor }
        }
      />

      <MonthPickerDialog
        current={safeAnchor}
        label="选择对照月份"
        onOpenChange={(open) => {
          if (!open) setPicker(null);
        }}
        onValueChange={(month) => {
          commit(
            applyComparisonChange(value, safeAnchor, {
              kind: "custom",
              from: month,
              to: month,
            }),
          );
        }}
        open={picker?.kind === "compare_month"}
        value={customCompareRange.from}
      />

      <MonthRangePickerDialog
        current={safeAnchor}
        fromLabel="对照起始月份"
        label="选择对照月份区间"
        onOpenChange={(open) => {
          if (!open) setPicker(null);
        }}
        onValueChange={(range) => {
          commit(
            applyComparisonChange(value, safeAnchor, {
              kind: "custom",
              from: range.from,
              to: range.to,
            }),
          );
        }}
        open={picker?.kind === "compare_range"}
        toLabel="对照结束月份"
        value={customCompareRange}
      />
    </div>
  );
}
