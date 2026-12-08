import { GRAIN_LABELS, TRAILING_UNIT_LABELS } from "#/ui/kit/time_presentation";
import { monthLabel, monthRangeLabel } from "@pa/result-view";
import { withCalendarGrain, type CalendarGrain, type TimeSpec } from "@pa/semantic";
import { CalendarIcon } from "lucide-react";
import type * as React from "react";
import {
  Button,
  Input,
  Popover,
  PopoverListPanel,
  PopoverListRow,
  PopoverPopup,
  PopoverTrigger,
  PopupSection,
  popoverListCheck,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
} from "#/ui/index";
import { defaultTimeForKind, type PickerDialogMode, TRAILING_PRESETS } from "./time_helpers";

export function TimeDisabledRow({
  label,
  detail,
  selected,
  disabledReason,
  onSelect,
}: {
  label: string;
  detail?: string;
  selected: boolean;
  disabledReason?: string;
  onSelect: () => void;
}): React.ReactElement {
  const row = (
    <PopoverListRow
      detail={detail}
      onClick={onSelect}
      selected={selected}
      trailing={popoverListCheck(selected)}
      unavailable={Boolean(disabledReason)}
    >
      {label}
    </PopoverListRow>
  );
  if (!disabledReason) return row;
  return (
    <Tooltip>
      <TooltipTrigger render={<div className="w-full" />}>{row}</TooltipTrigger>
      <TooltipPopup side="right">{disabledReason}</TooltipPopup>
    </Tooltip>
  );
}

export function TimeWindowPopover({
  open,
  onOpenChange,
  value,
  safeAnchor,
  anchorYear,
  summaryText,
  resolvedPreview,
  compact,
  single,
  waveCount,
  reasonFor,
  onCommit,
  onOpenPicker,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  value: TimeSpec;
  safeAnchor: string;
  anchorYear: number;
  summaryText: string;
  resolvedPreview: string;
  compact: boolean;
  single: boolean;
  waveCount: number;
  reasonFor: (candidate: TimeSpec) => string | undefined;
  onCommit: (next: TimeSpec, closePopover?: () => void) => boolean;
  onOpenPicker: (mode: Exclude<PickerDialogMode, null>) => void;
}): React.ReactElement {
  const close = () => onOpenChange(false);
  const latestMonth: TimeSpec = value.kind === "latest_month" ? value : { kind: "latest_month" };

  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <Tooltip disableHoverablePopup>
        <TooltipTrigger render={<span className="inline-flex min-w-0" />}>
          <PopoverTrigger
            render={
              <Button
                aria-label="选择时间范围"
                className="min-w-0"
                size={compact ? "compact" : "default"}
                variant="subtle"
              />
            }
          >
            <CalendarIcon aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="truncate">{summaryText}</span>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipPopup>
          <div className="flex flex-col gap-0.5 text-left">
            <span>{resolvedPreview}</span>
            <span className="opacity-75">数据截至 {monthLabel(safeAnchor)}</span>
          </div>
        </TooltipPopup>
      </Tooltip>
      <PopoverPopup align="start" side="top" width="list">
        <PopoverListPanel>
          <PopupSection label="日历期间">
            <TimeDisabledRow
              detail={monthLabel(safeAnchor)}
              disabledReason={reasonFor(latestMonth)}
              label="最新月份"
              onSelect={() => onCommit(latestMonth, close)}
              selected={value.kind === "latest_month"}
            />
            <TimeDisabledRow
              detail={value.kind === "month" ? monthLabel(value.month) : "选择单月"}
              disabledReason={reasonFor({ kind: "month", month: safeAnchor })}
              label="指定月份…"
              onSelect={() => {
                close();
                onOpenPicker({ kind: "primary_month" });
              }}
              selected={value.kind === "month"}
            />
            <TimeDisabledRow
              detail={
                value.kind === "range" ? monthRangeLabel(value.from, value.to) : "自定义起止月份"
              }
              disabledReason={reasonFor(defaultTimeForKind("range", safeAnchor, single))}
              label="月份区间…"
              onSelect={() => {
                close();
                onOpenPicker({ kind: "primary_range" });
              }}
              selected={value.kind === "range"}
            />
            <TimeDisabledRow
              detail={`${anchorYear}年1月 – ${monthLabel(safeAnchor)}`}
              disabledReason={reasonFor(defaultTimeForKind("ytd", safeAnchor, single))}
              label="年初至今（YTD）"
              onSelect={() => onCommit(defaultTimeForKind("ytd", safeAnchor, single), close)}
              selected={value.kind === "ytd"}
            />
            <TimeDisabledRow
              detail={`${anchorYear}年 Q${Math.ceil(Number(safeAnchor.slice(5, 7)) / 3)}`}
              disabledReason={reasonFor(defaultTimeForKind("quarter", safeAnchor, single))}
              label="自然季度"
              onSelect={() => onCommit(defaultTimeForKind("quarter", safeAnchor, single), close)}
              selected={value.kind === "quarter"}
            />
            <TimeDisabledRow
              detail={`${anchorYear}年`}
              disabledReason={reasonFor(defaultTimeForKind("year", safeAnchor, single))}
              label="自然年"
              onSelect={() => onCommit(defaultTimeForKind("year", safeAnchor, single), close)}
              selected={value.kind === "year"}
            />
          </PopupSection>

          <PopupSection label="最近时段">
            {TRAILING_PRESETS.map((preset) => {
              const candidate: TimeSpec = {
                kind: "trailing",
                count: preset.count,
                unit: preset.unit,
                grain: single ? "total" : preset.unit === "year" ? "year" : "month",
              };
              const isSelected =
                value.kind === "trailing" &&
                value.count === preset.count &&
                value.unit === preset.unit;
              return (
                <TimeDisabledRow
                  disabledReason={reasonFor(candidate)}
                  key={preset.label}
                  label={preset.label}
                  onSelect={() => onCommit(candidate, close)}
                  selected={isSelected}
                />
              );
            })}
          </PopupSection>

          <PopupSection label="观测期次">
            <TimeDisabledRow
              detail={waveCount > 0 ? `共 ${waveCount} 期` : "无期次"}
              disabledReason={reasonFor({
                kind: "observation",
                selection: { kind: "latest" },
              })}
              label="按观测期次查询"
              onSelect={() =>
                onCommit({ kind: "observation", selection: { kind: "latest" } }, close)
              }
              selected={value.kind === "observation"}
            />
          </PopupSection>
        </PopoverListPanel>
      </PopoverPopup>
    </Popover>
  );
}

export function TimeCalendarControls({
  value,
  yearOptions,
  single,
  grains,
  activeGrain,
  reasonFor,
  onCommit,
}: {
  value: TimeSpec;
  yearOptions: readonly number[];
  single: boolean;
  grains: readonly CalendarGrain[];
  activeGrain: CalendarGrain;
  reasonFor: (candidate: TimeSpec) => string | undefined;
  onCommit: (next: TimeSpec) => boolean;
}): React.ReactElement {
  return (
    <>
      {value.kind === "year" ? (
        <Select
          onValueChange={(next) => {
            if (typeof next === "string" && next) {
              onCommit({ ...value, year: Number(next) });
            }
          }}
          value={String(value.year)}
        >
          <SelectTrigger aria-label="选择年份" className="w-auto" size="sm" variant="ghost">
            <SelectValue>{value.year}年</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {yearOptions.map((y) => (
              <SelectItem key={y} value={String(y)}>
                {y}年
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}

      {value.kind === "quarter" ? (
        <>
          <Select
            onValueChange={(next) => {
              if (typeof next === "string" && next) {
                onCommit({ ...value, year: Number(next) });
              }
            }}
            value={String(value.year)}
          >
            <SelectTrigger aria-label="选择季度年份" className="w-auto" size="sm" variant="ghost">
              <SelectValue>{value.year}年</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {yearOptions.map((y) => (
                <SelectItem key={y} value={String(y)}>
                  {y}年
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Select
            onValueChange={(next) => {
              if (typeof next === "string" && next) {
                onCommit({ ...value, quarter: Number(next) });
              }
            }}
            value={String(value.quarter)}
          >
            <SelectTrigger aria-label="选择季度" className="w-auto" size="sm" variant="ghost">
              <SelectValue>Q{value.quarter}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {[1, 2, 3, 4].map((q) => (
                <SelectItem key={q} value={String(q)}>
                  第 {q} 季度（Q{q}）
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </>
      ) : null}

      {value.kind === "trailing" ? (
        <div className="flex items-center gap-1">
          <Input
            aria-label="最近期数"
            className="w-16"
            inputMode="numeric"
            max={120}
            min={1}
            onChange={(event) => {
              const parsed = Number.parseInt(event.target.value, 10);
              if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 120) {
                onCommit({ ...value, count: parsed });
              }
            }}
            size="sm"
            type="number"
            value={value.count}
          />
          <Select
            onValueChange={(next) => {
              if (next === "month" || next === "quarter" || next === "year") {
                onCommit({ ...value, unit: next });
              }
            }}
            value={value.unit}
          >
            <SelectTrigger aria-label="时段单位" className="w-auto" size="sm" variant="ghost">
              <SelectValue>{TRAILING_UNIT_LABELS[value.unit]}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {(["month", "quarter", "year"] as const).map((unit) => (
                <SelectItem key={unit} value={unit}>
                  {TRAILING_UNIT_LABELS[unit]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      ) : null}

      {!single && grains.length > 0 ? (
        <ToggleGroup
          aria-label="时间分桶粒度"
          bordered
          columns={grains.length}
          onValueChange={(values) => {
            const next = grains.find((grain) => grain === values[0]);
            if (!next) return;
            onCommit(withCalendarGrain(value, next));
          }}
          value={[activeGrain]}
        >
          {grains.map((grain) => {
            const candidate = withCalendarGrain(value, grain);
            const reason = reasonFor(candidate);
            const item = (
              <ToggleGroupItem
                className="h-7 px-2.5 text-2xs"
                disabled={Boolean(reason)}
                key={grain}
                value={grain}
              >
                {GRAIN_LABELS[grain]}
              </ToggleGroupItem>
            );
            if (!reason) return item;
            return (
              <Tooltip key={grain}>
                <TooltipTrigger render={<span className="inline-flex" />}>{item}</TooltipTrigger>
                <TooltipPopup>{reason}</TooltipPopup>
              </Tooltip>
            );
          })}
        </ToggleGroup>
      ) : null}
    </>
  );
}
