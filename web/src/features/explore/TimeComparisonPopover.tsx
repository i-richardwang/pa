import { monthRangeLabel } from "@pa/result-view";
import type { TimeSpec } from "@pa/semantic";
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
import {
  applyComparisonChange,
  currentComparisonOption,
  formatComparisonLabel,
  type PickerDialogMode,
} from "./time_helpers";
import { TimeDisabledRow } from "./TimeWindowPopover";

export function TimeComparisonPopover({
  open,
  onOpenChange,
  value,
  safeAnchor,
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
  safeAnchor: string;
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
            size={compact ? "compact" : "default"}
            variant="subtle"
          />
        }
      >
        <GitCompareArrowsIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="truncate">{formatComparisonLabel(value)}</span>
      </PopoverTrigger>
      <PopoverPopup align="start" side="top" width="list">
        <PopoverListPanel>
          <PopupTitle>时间对比</PopupTitle>
          <TimeDisabledRow
            label="无对比"
            onSelect={() => onCommit(applyComparisonChange(value, safeAnchor, undefined), close)}
            selected={currentComparisonOption(value) === "none"}
          />
          <TimeDisabledRow
            disabledReason={
              value.kind === "ytd"
                ? "年初至今的上一期会跨年，仅支持去年同期或自定义对比"
                : reasonFor(applyComparisonChange(value, safeAnchor, "previous_period"))
            }
            label={isSingleMonthPrimary ? "上月" : "上一期间"}
            onSelect={() =>
              onCommit(applyComparisonChange(value, safeAnchor, "previous_period"), close)
            }
            selected={currentComparisonOption(value) === "previous_period"}
          />
          <TimeDisabledRow
            disabledReason={reasonFor(applyComparisonChange(value, safeAnchor, "previous_year"))}
            label={isSingleMonthPrimary ? "去年同月" : "去年同期"}
            onSelect={() =>
              onCommit(applyComparisonChange(value, safeAnchor, "previous_year"), close)
            }
            selected={currentComparisonOption(value) === "previous_year"}
          />
          <TimeDisabledRow
            detail={
              currentComparisonOption(value) === "custom"
                ? monthRangeLabel(customCompareRange.from, customCompareRange.to)
                : "选择基期"
            }
            disabledReason={reasonFor(
              applyComparisonChange(value, safeAnchor, {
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
