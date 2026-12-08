import { monthRangeLabel } from "@pa/result-view";
import { type TimeSpec, withTimeCompare } from "@pa/semantic";
import { GitCompareArrowsIcon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";
import {
  Button,
  MonthPickerDialog,
  MonthRangePickerDialog,
  Popover,
  PopoverListPanel,
  PopoverListRow,
  PopoverPopup,
  PopoverTrigger,
  PopupTitle,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
} from "#/ui/index";
import {
  currentComparisonOption,
  defaultCustomComparisonRange,
  formatComparisonLabel,
} from "#/ui/kit/time_presentation";
import type { TimeCommit } from "./use_time_commit";

function ComparisonRow({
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

export function TimeComparisonPopover({
  value,
  anchor,
  reasonFor,
  commit,
}: TimeCommit & {
  value: TimeSpec;
  anchor: string;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [picker, setPicker] = useState<"month" | "range" | null>(null);
  const singleMonth = value.kind === "month" || value.kind === "latest_month";
  const option = currentComparisonOption(value);
  const customRange = defaultCustomComparisonRange(value, anchor, "prior_year");
  const choose = (next: TimeSpec) => {
    if (commit(next)) setOpen(false);
  };
  const commitCustom = (range: { from: string; to: string }) =>
    commit(withTimeCompare(value, { kind: "custom", ...range }));

  return (
    <>
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverTrigger
          render={<Button aria-label="同期比较" className="min-w-0" variant="secondary" />}
        >
          <GitCompareArrowsIcon aria-hidden="true" className="shrink-0" />
          <span className="truncate">{formatComparisonLabel(value)}</span>
        </PopoverTrigger>
        <PopoverPopup align="end" side="top" width="flexible">
          <PopoverListPanel>
            <PopupTitle>时间对比</PopupTitle>
            <ComparisonRow
              label="无对比"
              onSelect={() => choose(withTimeCompare(value, undefined))}
              selected={option === "none"}
            />
            <ComparisonRow
              disabledReason={
                value.kind === "ytd"
                  ? "年初至今的上一期会跨年，仅支持去年同期或自定义对比"
                  : reasonFor(withTimeCompare(value, "previous_period"))
              }
              label={singleMonth ? "上月" : "上一期间"}
              onSelect={() => choose(withTimeCompare(value, "previous_period"))}
              selected={option === "previous_period"}
            />
            <ComparisonRow
              disabledReason={reasonFor(withTimeCompare(value, "previous_year"))}
              label={singleMonth ? "去年同月" : "去年同期"}
              onSelect={() => choose(withTimeCompare(value, "previous_year"))}
              selected={option === "previous_year"}
            />
            <ComparisonRow
              detail={
                option === "custom" ? monthRangeLabel(customRange.from, customRange.to) : "选择基期"
              }
              disabledReason={reasonFor(withTimeCompare(value, { kind: "custom", ...customRange }))}
              label="自定义对比期间…"
              onSelect={() => {
                setOpen(false);
                setPicker(singleMonth ? "month" : "range");
              }}
              selected={option === "custom"}
            />
          </PopoverListPanel>
        </PopoverPopup>
      </Popover>

      <MonthPickerDialog
        current={anchor}
        label="选择对照月份"
        onOpenChange={(next) => {
          if (!next) setPicker(null);
        }}
        onValueChange={(month) => commitCustom({ from: month, to: month })}
        open={picker === "month"}
        value={customRange.from}
      />
      <MonthRangePickerDialog
        current={anchor}
        fromLabel="对照起始月份"
        label="选择对照月份区间"
        onOpenChange={(next) => {
          if (!next) setPicker(null);
        }}
        onValueChange={commitCustom}
        open={picker === "range"}
        toLabel="对照结束月份"
        value={customRange}
      />
    </>
  );
}
