import type { PickerDialogMode } from "./time_helpers";
import { monthRangeLabel } from "@pa/result-view";
import { type TimeSpec, withTimeCompare } from "@pa/semantic";
import { GitCompareArrowsIcon } from "lucide-react";
import type * as React from "react";
import {
  Button,
  Popover,
  PopoverListPanel,
  PopoverPopup,
  PopoverTrigger,
  PopupTitle,
} from "#/ui/index";
import { currentComparisonOption, formatComparisonLabel } from "#/ui/kit/time_presentation";
import { TimeDisabledRow } from "./TimeWindowPopover";

export function TimeComparisonPopover({
  open,
  onOpenChange,
  value,
  compact,
  isSingleMonthPrimary,
  customCompareRange,
  reasonFor,
  onCommit,
  onOpenPicker,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  value: TimeSpec;
  compact: boolean;
  isSingleMonthPrimary: boolean;
  customCompareRange: { from: string; to: string };
  reasonFor: (candidate: TimeSpec) => string | undefined;
  onCommit: (next: TimeSpec, closePopover?: () => void) => boolean;
  onOpenPicker: (mode: Exclude<PickerDialogMode, null>) => void;
}): React.ReactElement {
  const close = () => onOpenChange(false);

  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label="同期比较"
            className="min-w-0"
            size={compact ? "xs" : "default"}
            variant="secondary"
          />
        }
      >
        <GitCompareArrowsIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="truncate">{formatComparisonLabel(value)}</span>
      </PopoverTrigger>
      <PopoverPopup align="start" side="top" width="flexible">
        <PopoverListPanel>
          <PopupTitle>时间对比</PopupTitle>
          <TimeDisabledRow
            label="无对比"
            onSelect={() => onCommit(withTimeCompare(value, undefined), close)}
            selected={currentComparisonOption(value) === "none"}
          />
          <TimeDisabledRow
            disabledReason={
              value.kind === "ytd"
                ? "年初至今的上一期会跨年，仅支持去年同期或自定义对比"
                : reasonFor(withTimeCompare(value, "previous_period"))
            }
            label={isSingleMonthPrimary ? "上月" : "上一期间"}
            onSelect={() => onCommit(withTimeCompare(value, "previous_period"), close)}
            selected={currentComparisonOption(value) === "previous_period"}
          />
          <TimeDisabledRow
            disabledReason={reasonFor(withTimeCompare(value, "previous_year"))}
            label={isSingleMonthPrimary ? "去年同月" : "去年同期"}
            onSelect={() => onCommit(withTimeCompare(value, "previous_year"), close)}
            selected={currentComparisonOption(value) === "previous_year"}
          />
          <TimeDisabledRow
            detail={
              currentComparisonOption(value) === "custom"
                ? monthRangeLabel(customCompareRange.from, customCompareRange.to)
                : "选择基期"
            }
            disabledReason={reasonFor(
              withTimeCompare(value, {
                kind: "custom",
                from: customCompareRange.from,
                to: customCompareRange.to,
              }),
            )}
            label="自定义对比期间…"
            onSelect={() => {
              close();
              onOpenPicker(
                isSingleMonthPrimary ? { kind: "compare_month" } : { kind: "compare_range" },
              );
            }}
            selected={currentComparisonOption(value) === "custom"}
          />
        </PopoverListPanel>
      </PopoverPopup>
    </Popover>
  );
}
