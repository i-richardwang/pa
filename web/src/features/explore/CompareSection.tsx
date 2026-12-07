import { monthRangeLabel } from "@pa/result-view";
import { type CatalogDto, type SemanticQuery, type TimeSpec, withTimeCompare } from "@pa/semantic";
import {
  CalendarClockIcon,
  CalendarRangeIcon,
  GitCompareArrowsIcon,
  MinusIcon,
} from "lucide-react";
import type * as React from "react";
import { useState } from "react";
import {
  Button,
  InspectorRow,
  InspectorSection,
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuTrigger,
  MonthPickerDialog,
  MonthRangePickerDialog,
} from "#/ui/index";
import { currentComparisonOption, defaultCustomComparisonRange } from "#/ui/kit/time_presentation";
import { useTimeCommit } from "./use_time_commit";

type CompareKey = "previous_period" | "previous_year" | "custom";

function compareLabels(time: TimeSpec): Record<CompareKey, string> {
  const singleMonth = time.kind === "month" || time.kind === "latest_month";
  return {
    previous_period: singleMonth ? "上月" : "上一期间",
    previous_year: singleMonth ? "去年同月" : "去年同期",
    custom: "自定义对比期间",
  };
}

// 对比分区：标题行打开时间对比菜单，已选对比显示为可移除的行。
export function CompareSection({
  catalog,
  query,
  onChangeTime,
}: {
  catalog: CatalogDto;
  query: SemanticQuery;
  onChangeTime: (time: TimeSpec) => void;
}): React.ReactElement {
  const value = query.time;
  const anchor = catalog.as_of_month;
  const { reasonFor, commit } = useTimeCommit({ catalog, query, onChange: onChangeTime });
  const [picker, setPicker] = useState<"month" | "range" | null>(null);
  const observation = value.kind === "observation";
  const singleMonth = value.kind === "month" || value.kind === "latest_month";
  const option = currentComparisonOption(value);
  const labels = compareLabels(value);
  const customRange = defaultCustomComparisonRange(value, anchor, "prior_year");
  const commitCustom = (range: { from: string; to: string }) =>
    commit(withTimeCompare(value, { kind: "custom", ...range }));

  const reasons: Record<CompareKey, string | undefined> = {
    previous_period:
      value.kind === "ytd"
        ? "年初至今的上一期会跨年，仅支持去年同期或自定义对比"
        : reasonFor(withTimeCompare(value, "previous_period")),
    previous_year: reasonFor(withTimeCompare(value, "previous_year")),
    custom: reasonFor(withTimeCompare(value, { kind: "custom", ...customRange })),
  };
  const toggle = (key: CompareKey, checked: boolean) => {
    if (!checked) {
      commit(withTimeCompare(value, undefined));
    } else if (key === "custom") {
      setPicker(singleMonth ? "month" : "range");
    } else {
      commit(withTimeCompare(value, key));
    }
  };
  const activeLabel =
    option === "none"
      ? null
      : option === "custom"
        ? `${labels.custom}：${monthRangeLabel(customRange.from, customRange.to)}`
        : labels[option];

  return (
    <>
      <InspectorSection
        blocked={observation ? "按观测期次查询时不支持时间对比" : undefined}
        icon={<GitCompareArrowsIcon />}
        title="对比"
        trigger={(button) => (
          <Menu>
            <MenuTrigger render={button} />
            <MenuPopup align="start" width="medium">
              <MenuGroup>
                <MenuGroupLabel>时间</MenuGroupLabel>
                {(["previous_period", "previous_year"] as const).map((key) => (
                  <MenuCheckboxItem
                    checked={option === key}
                    closeOnClick
                    disabled={Boolean(reasons[key])}
                    icon={<CalendarClockIcon />}
                    key={key}
                    onCheckedChange={(checked) => toggle(key, checked)}
                    title={reasons[key]}
                  >
                    {labels[key]}
                  </MenuCheckboxItem>
                ))}
                <MenuCheckboxItem
                  checked={option === "custom"}
                  closeOnClick
                  detail={
                    option === "custom"
                      ? monthRangeLabel(customRange.from, customRange.to)
                      : "选择基期"
                  }
                  disabled={Boolean(reasons.custom)}
                  icon={<CalendarRangeIcon />}
                  onCheckedChange={(checked) => toggle("custom", checked)}
                  title={reasons.custom}
                >
                  {labels.custom}…
                </MenuCheckboxItem>
              </MenuGroup>
            </MenuPopup>
          </Menu>
        )}
      >
        {activeLabel && !observation ? (
          <InspectorRow
            actions={
              <Button
                aria-label={`移除对比：${activeLabel}`}
                onClick={() => commit(withTimeCompare(value, undefined))}
                size="icon-sm"
                variant="tertiary-more-subtle"
              >
                <MinusIcon />
              </Button>
            }
            label={activeLabel}
            onClick={
              option === "custom" ? () => setPicker(singleMonth ? "month" : "range") : undefined
            }
          />
        ) : undefined}
      </InspectorSection>

      <MonthPickerDialog
        current={anchor}
        label="选择对照月份"
        onOpenChange={(open) => {
          if (!open) setPicker(null);
        }}
        onValueChange={(month) => commitCustom({ from: month, to: month })}
        open={picker === "month"}
        value={customRange.from}
      />
      <MonthRangePickerDialog
        current={anchor}
        fromLabel="对照起始月份"
        label="选择对照月份区间"
        onOpenChange={(open) => {
          if (!open) setPicker(null);
        }}
        onValueChange={commitCustom}
        open={picker === "range"}
        toLabel="对照结束月份"
        value={customRange}
      />
    </>
  );
}
