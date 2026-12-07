import { type CompiledView, ScopeBadge } from "@pa/result-view";
import {
  type CatalogDto,
  type SemanticQuery,
  type TimeSpec,
  timeGrainOf,
  type Wave,
  withCalendarGrain,
} from "@pa/semantic";
import { CalendarDaysIcon } from "lucide-react";
import type * as React from "react";
import { useMemo, useState } from "react";
import { sortWaves } from "#/lib/catalog_waves";
import {
  Badge,
  Button,
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTitle,
  MenuTrigger,
  MonthRangePickerDialog,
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
import { GRAIN_LABELS } from "#/ui/kit/time_presentation";
import { ObservationTimePopover } from "./ObservationTimePopover";
import { TimeComparisonPopover } from "./TimeComparisonPopover";
import { TimePeriodStepper } from "./TimePeriodStepper";
import {
  adoptWindow,
  grainChoices,
  presetOf,
  presetTime,
  TIME_PRESETS,
  type TimePresetValue,
} from "./time_navigation";
import { type TimeCommit, useTimeCommit } from "./use_time_commit";

const PRESET_OPTIONS: ReadonlyArray<{ value: TimePresetValue; label: string }> = [
  ...TIME_PRESETS,
  { value: "custom", label: "自定义" },
];

function TimePresetControl({
  preset,
  onPick,
}: {
  preset: TimePresetValue;
  onPick: (preset: TimePresetValue) => void;
}): React.ReactElement {
  const pick = (next: unknown) => {
    const option = PRESET_OPTIONS.find((entry) => entry.value === next);
    if (option) onPick(option.value);
  };
  return (
    <>
      <div className="@2xl/time-navigation:block hidden">
        <ToggleGroup
          aria-label="时间预设"
          onValueChange={(values) => pick(values[0] ?? (preset === "custom" ? "custom" : null))}
          surface
          value={[preset]}
        >
          {PRESET_OPTIONS.map((option) => (
            <ToggleGroupItem key={option.value} value={option.value}>
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <div className="@2xl/time-navigation:hidden block">
        <Select onValueChange={pick} value={preset}>
          <SelectTrigger aria-label="时间预设" className="w-auto">
            <SelectValue>
              {PRESET_OPTIONS.find((option) => option.value === preset)?.label}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {PRESET_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
    </>
  );
}

function TimeGrainMenu({
  value,
  reasonFor,
  commit,
}: TimeCommit & { value: TimeSpec }): React.ReactElement {
  const grains = grainChoices(value);
  if (grains.length === 0) {
    return (
      <Tooltip>
        <TooltipTrigger render={<span className="inline-flex" />}>
          <Button aria-label="时间粒度" disabled size="icon" variant="secondary">
            <CalendarDaysIcon aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipPopup>单月期间按合计展示</TooltipPopup>
      </Tooltip>
    );
  }
  return (
    <Menu>
      <MenuTrigger render={<Button aria-label="时间粒度" size="icon" variant="secondary" />}>
        <CalendarDaysIcon aria-hidden="true" />
      </MenuTrigger>
      <MenuPopup align="end" side="top" width="small">
        <MenuTitle>时间粒度</MenuTitle>
        <MenuRadioGroup
          onValueChange={(grain) => {
            const next = grains.find((entry) => entry === grain);
            if (next) commit(withCalendarGrain(value, next));
          }}
          value={timeGrainOf(value) ?? "total"}
        >
          {grains.map((grain) => {
            const reason = reasonFor(withCalendarGrain(value, grain));
            return (
              <MenuRadioItem disabled={Boolean(reason)} key={grain} title={reason} value={grain}>
                {GRAIN_LABELS[grain]}
              </MenuRadioItem>
            );
          })}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function ResultSummary({
  compiled,
  onOpenNotes,
}: {
  compiled: CompiledView;
  onOpenNotes: () => void;
}): React.ReactElement {
  const tabular = compiled.result.rows.length > 0 && compiled.block.type !== "kpi";
  return (
    <div className="flex min-w-0 shrink-0 items-center gap-2.5 font-book text-2xs text-secondary">
      <ScopeBadge compiled={compiled} />
      {tabular ? <span>共 {compiled.block.table.rows.length} 行</span> : null}
      {tabular && compiled.noticeModel.truncated ? (
        <Badge>{`结果超出上限，已展示前 ${compiled.noticeModel.rows.length} 行`}</Badge>
      ) : null}
      <Button onClick={onOpenNotes} size="xs" variant="tertiary-subtle">
        查看口径
      </Button>
    </div>
  );
}

// 探索页底栏：左侧时间预设，右侧期间步进、粒度与对比，其后是结果范围与口径入口。
export function WorkbenchFooter({
  catalog,
  query,
  waves,
  compiled,
  onChangeTime,
  onOpenNotes,
}: {
  catalog: CatalogDto;
  query: SemanticQuery;
  waves: readonly Wave[] | undefined;
  compiled: CompiledView | null;
  onChangeTime: (time: TimeSpec) => void;
  onOpenNotes: () => void;
}): React.ReactElement {
  const value = query.time;
  const anchor = catalog.as_of_month;
  const sortedWaves = useMemo(() => sortWaves(waves ?? []), [waves]);
  const time = useTimeCommit({ catalog, query, onChange: onChangeTime });
  const [customOpen, setCustomOpen] = useState(false);
  const preset = presetOf(value, anchor);

  const pickPreset = (next: TimePresetValue) => {
    if (next === "custom") setCustomOpen(true);
    else time.commit(presetTime(next, value));
  };

  return (
    <div
      className="@container/time-navigation flex items-center justify-between overflow-x-clip border-trans-10 border-t-0.5 px-3 py-3"
      data-slot="time-navigation"
    >
      {preset ? (
        <TimePresetControl onPick={pickPreset} preset={preset} />
      ) : value.kind === "observation" ? (
        <ObservationTimePopover
          anchor={anchor}
          commit={time.commit}
          selection={value.selection}
          sortedWaves={sortedWaves}
        />
      ) : null}
      <div className="flex flex-1 items-center justify-end gap-2.5">
        <TimePeriodStepper
          anchor={anchor}
          scope={preset ?? "all"}
          value={value}
          waves={sortedWaves}
          {...time}
        />
        {value.kind !== "observation" ? (
          <>
            <TimeGrainMenu value={value} {...time} />
            <TimeComparisonPopover anchor={anchor} value={value} {...time} />
          </>
        ) : null}
        {compiled ? <ResultSummary compiled={compiled} onOpenNotes={onOpenNotes} /> : null}
      </div>
      <MonthRangePickerDialog
        current={anchor}
        fromLabel="起始月份"
        label="选择月份区间"
        onOpenChange={setCustomOpen}
        onValueChange={(range) =>
          time.commit(adoptWindow({ kind: "range", ...range, grain: "month" }, value))
        }
        open={customOpen}
        toLabel="结束月份"
        value={
          value.kind === "range"
            ? { from: value.from, to: value.to }
            : { from: `${anchor.slice(0, 4)}-01`, to: anchor }
        }
      />
    </div>
  );
}
