import type { TimeSpec, Wave } from "@pa/semantic";
import type * as React from "react";
import { useState } from "react";
import {
  MonthPickerDialog,
  MonthRangePickerDialog,
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  Stepper,
  StepperSelectTrigger,
} from "#/ui/index";
import { summarizeResolvedTime } from "#/ui/kit/time_presentation";
import {
  adoptWindow,
  type PeriodOption,
  periodKey,
  periodLabel,
  periodOptions,
  presetTime,
  stepTime,
  type TimePresetValue,
} from "./time_navigation";
import type { TimeCommit } from "./use_time_commit";

const CUSTOM_MONTH = "custom:month";
const CUSTOM_RANGE = "custom:range";
const ENTER_OBSERVATION = "mode:observation";
const ENTER_CALENDAR = "mode:calendar";

const OBSERVATION_LATEST: TimeSpec = { kind: "observation", selection: { kind: "latest" } };

function observationOptions(waves: readonly Wave[]): PeriodOption[] {
  const pinned = [...waves].reverse().map((wave) => {
    const time: TimeSpec = {
      kind: "observation",
      selection: { kind: "occurrence", id: wave.id },
    };
    return { key: periodKey(time), label: wave.title, time };
  });
  return [
    { key: periodKey(OBSERVATION_LATEST), label: "最新期次", time: OBSERVATION_LATEST },
    ...pinned,
  ];
}

function OptionItem({
  value,
  reason,
  children,
}: {
  value: string;
  reason?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <SelectItem disabled={Boolean(reason)} title={reason} value={value}>
      {children}
    </SelectItem>
  );
}

// 当前期间的前后步进与候选窗口下拉；自定义入口打开月份或区间选择。
export function TimePeriodStepper({
  value,
  anchor,
  waves,
  scope,
  single = false,
  reasonFor,
  commit,
}: TimeCommit & {
  value: TimeSpec;
  anchor: string;
  waves: readonly Wave[];
  scope: TimePresetValue | "all";
  single?: boolean;
}): React.ReactElement {
  const [picker, setPicker] = useState<"month" | "range" | null>(null);
  const observation = value.kind === "observation";
  const options = observation
    ? observationOptions(waves)
    : periodOptions(scope, value, anchor, single);
  const calendarEntry = single
    ? adoptWindow({ kind: "latest_month" }, value, true)
    : presetTime("1y", value);
  const previous = stepTime(value, -1, anchor, waves);
  const next = stepTime(value, 1, anchor, waves);
  const offerMonth = !observation && (scope === "1m" || scope === "all");
  const offerRange = !observation && scope !== "1m";
  const offerObservation = !observation && waves.length > 0;

  const handleSelect = (key: unknown) => {
    if (key === CUSTOM_MONTH) setPicker("month");
    else if (key === CUSTOM_RANGE) setPicker("range");
    else if (key === ENTER_OBSERVATION) commit(OBSERVATION_LATEST);
    else if (key === ENTER_CALENDAR) commit(calendarEntry);
    else {
      const option = options.find((entry) => entry.key === key);
      if (option) commit(option.time);
    }
  };

  const label = periodLabel(value, anchor, waves);
  const monthValue = value.kind === "month" ? value.month : anchor;
  const rangeValue =
    value.kind === "range"
      ? { from: value.from, to: value.to }
      : { from: `${anchor.slice(0, 4)}-01`, to: anchor };

  return (
    <>
      <Stepper
        nextDisabled={!next || Boolean(reasonFor(next))}
        nextLabel="下一期"
        onNext={() => next && commit(next)}
        onPrevious={() => previous && commit(previous)}
        previousDisabled={!previous || Boolean(reasonFor(previous))}
        previousLabel="上一期"
      >
        <Select onValueChange={handleSelect} value={periodKey(value)}>
          <StepperSelectTrigger
            aria-label="时间窗口"
            label={label}
            title={summarizeResolvedTime(value, anchor, waves)}
          />
          <SelectPopup align="center" width="flexible">
            <SelectGroup>
              {options.map((option) => (
                <OptionItem key={option.key} reason={reasonFor(option.time)} value={option.key}>
                  {option.label}
                </OptionItem>
              ))}
            </SelectGroup>
            {offerMonth || offerRange ? (
              <SelectGroup>
                <SelectSeparator />
                {offerMonth ? <SelectItem value={CUSTOM_MONTH}>指定月份…</SelectItem> : null}
                {offerRange ? <SelectItem value={CUSTOM_RANGE}>自定义区间…</SelectItem> : null}
              </SelectGroup>
            ) : null}
            {offerObservation ? (
              <SelectGroup>
                <SelectSeparator />
                <SelectGroupLabel>观测期次</SelectGroupLabel>
                <OptionItem reason={reasonFor(OBSERVATION_LATEST)} value={ENTER_OBSERVATION}>
                  按观测期次查询
                </OptionItem>
              </SelectGroup>
            ) : null}
            {observation ? (
              <SelectGroup>
                <SelectSeparator />
                <OptionItem reason={reasonFor(calendarEntry)} value={ENTER_CALENDAR}>
                  按日历期间查询
                </OptionItem>
              </SelectGroup>
            ) : null}
          </SelectPopup>
        </Select>
      </Stepper>

      <MonthPickerDialog
        current={anchor}
        label="选择月份"
        onOpenChange={(open) => {
          if (!open) setPicker(null);
        }}
        onValueChange={(month) => commit(adoptWindow({ kind: "month", month }, value, single))}
        open={picker === "month"}
        value={monthValue}
      />
      <MonthRangePickerDialog
        current={anchor}
        fromLabel="起始月份"
        label="选择月份区间"
        onOpenChange={(open) => {
          if (!open) setPicker(null);
        }}
        onValueChange={(range) =>
          commit(adoptWindow({ kind: "range", ...range, grain: "month" }, value, single))
        }
        open={picker === "range"}
        toLabel="结束月份"
        value={rangeValue}
      />
    </>
  );
}
